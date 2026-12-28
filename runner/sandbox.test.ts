import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './runner.ts';
import { debug } from './debug.ts';

const uid = process.getuid?.() || 65534;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const py = (content: string, stdin = '') => run({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content }], stdin });
const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const containers = (filter: string) => sh('docker', ['ps', '-a', '--filter', `name=${filter}`, '--format', '{{.Names}}']).trim().split('\n').filter(Boolean);
const inspect = (name: string) => JSON.parse(sh('docker', ['inspect', name]))[0];
const inspectSafe = (name: string) => { try { return inspect(name); } catch { return null; } };
async function waitFor<T>(fn: () => T | Promise<T>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await sleep(100);
  }
}
const uncodeDirs = () => readdirSync(tmpdir()).filter(n => n.startsWith('uncode-')).sort();

test('sandbox runs as non-root with no capabilities and read-only kernel limits', async () => {
  const r = await py([
    'import os',
    'print("uid", os.getuid(), os.geteuid())',
    'print("\\n".join(l.strip() for l in open("/proc/self/status") if l.startswith(("CapEff","CapBnd","NoNewPrivs"))))',
    'print("cg", open("/sys/fs/cgroup/memory.max").read().strip(), open("/sys/fs/cgroup/memory.swap.max").read().strip(), open("/sys/fs/cgroup/pids.max").read().strip(), open("/sys/fs/cgroup/cpu.max").read().strip())',
    'print("sock", os.path.exists("/var/run/docker.sock"))',
  ].join('\n'));
  assert.equal(r.status, 'success', r.stderr);
  assert.match(r.stdout, /uid 65534 65534/);
  assert.match(r.stdout, /CapEff:\t0000000000000000/);
  assert.match(r.stdout, /CapBnd:\t0000000000000000/);
  assert.match(r.stdout, /NoNewPrivs:\t1/);
  assert.match(r.stdout, /cg 536870912 0 64 100000 100000/);
  assert.match(r.stdout, /sock False/);
});

test('run container flags are enforced', async () => {
  const ctl = { stopped: false };
  const pending = run({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'import time\ntime.sleep(15)\n' }] }, ctl);
  try {
    // The compile stage mounts /w read-write; the run stage is the container with a read-only mount.
    const name = await waitFor(() => containers('uncode-').find(n => !n.startsWith('uncode-dbg-') && !n.startsWith('uncode-term-') && inspectSafe(n)?.Mounts?.[0]?.RW === false));
    const c = inspect(name);
    assert.equal(c.Config.User, `${uid}:${uid}`);
    assert.equal(c.HostConfig.Init, true);
    assert.equal(c.HostConfig.NetworkMode, 'none');
    assert.equal(c.HostConfig.ReadonlyRootfs, true);
    assert.deepEqual(c.HostConfig.CapDrop, ['ALL']);
    assert.ok(c.HostConfig.SecurityOpt.includes('no-new-privileges'));
    assert.equal(c.HostConfig.Memory, 512 * 1024 * 1024);
    assert.equal(c.HostConfig.MemorySwap, 512 * 1024 * 1024);
    assert.equal(c.HostConfig.NanoCpus, 1_000_000_000);
    assert.equal(c.HostConfig.PidsLimit, 64);
    assert.deepEqual(c.HostConfig.Ulimits, [{ Name: 'fsize', Hard: 10_000_000, Soft: 10_000_000 }]);
    assert.deepEqual(c.HostConfig.Tmpfs, { '/tmp': 'size=64m,exec' });
    assert.equal(c.Mounts.length, 1);
    assert.equal(c.Mounts[0].Destination, '/w');
    assert.equal(c.Mounts[0].RW, false);
    assert.ok(c.Config.Cmd.includes('timeout'));
  } finally {
    ctl.kill?.();
    assert.equal((await pending).status, 'stopped');
  }
  await waitFor(() => containers('uncode-').filter(n => !n.startsWith('uncode-dbg-') && !n.startsWith('uncode-term-')).length === 0);
});

test('network access is disabled', async () => {
  const r = await py([
    'import socket',
    'print("ifaces", [l.split(":")[0].strip() for l in list(open("/proc/net/dev"))[2:]] if True else [])',
    'try:',
    '    socket.create_connection(("1.1.1.1", 80), timeout=2)',
    '    print("net CONNECTED")',
    'except OSError as e:',
    '    print("net", type(e).__name__, e.errno)',
    'try:',
    '    socket.create_connection(("127.0.0.1", 4000), timeout=1)',
    '    print("local CONNECTED")',
    'except OSError as e:',
    '    print("local", type(e).__name__)',
  ].join('\n'));
  assert.equal(r.status, 'success', r.stderr);
  assert.match(r.stdout, /ifaces \['lo'\]/);
  assert.match(r.stdout, /net OSError 101/);
  assert.match(r.stdout, /local ConnectionRefusedError/);
});

test('root filesystem and /w are read-only while running', async () => {
  const r = await py([
    'for path in ["/etc/x", "out.txt", "/opt/x"]:',
    '    try:',
    '        open(path, "w").write("x")',
    '        print(path, "WRITABLE")',
    '    except OSError as e:',
    '        print(path, type(e).__name__, e.errno)',
  ].join('\n'));
  assert.equal(r.status, 'success', r.stderr);
  assert.match(r.stdout, /\/etc\/x OSError 30/);
  assert.match(r.stdout, /out\.txt OSError 30/);
  assert.match(r.stdout, /\/opt\/x OSError 30/);
  assert.doesNotMatch(r.stdout, /WRITABLE/);
});

test('compile stage can write build output into the workspace', async () => {
  const r = await run({ language: 'c', entry: 'main.c', files: [{ name: 'main.c', content: '#include <stdio.h>\nint main(void){puts("built");return 0;}\n' }], compileOnly: true });
  assert.equal(r.status, 'success', r.stderr);
  assert.equal(r.stage, 'compile');
});

test('memory limit kills a runaway allocation', async () => {
  const r = await py('x = bytearray(700 * 1024 * 1024)\nprint("allocated", len(x))');
  assert.equal(r.status, 'memory_limit');
  assert.equal(r.exitCode, 137);
});

test('process limit blocks a thread bomb', async () => {
  const r = await py([
    'import threading, time',
    'ts = []',
    'try:',
    '    for _ in range(200):',
    '        t = threading.Thread(target=lambda: time.sleep(3)); t.start(); ts.append(t)',
    '    print("started", len(ts))',
    'except RuntimeError as e:',
    '    print("limited", len(ts), "can\'t start new thread" in str(e))',
  ].join('\n'));
  assert.equal(r.status, 'success', r.stderr);
  assert.match(r.stdout, /limited \d+ True/);
  assert.doesNotMatch(r.stdout, /started 200/);
});

test('file size and /tmp size limits are enforced', async () => {
  const r = await py([
    'try:',
    '    open("/tmp/big", "wb").write(b"x" * 20_000_000)',
    '    print("fsize WRITTEN")',
    'except OSError as e:',
    '    print("fsize", type(e).__name__, e.errno)',
    'n = 0',
    'try:',
    '    for i in range(10):',
    '        with open(f"/tmp/f{i}", "wb") as f: f.write(b"x" * 9_500_000)',
    '        n += 1',
    '    print("tmpfs wrote all", n)',
    'except OSError as e:',
    '    print("tmpfs", n, type(e).__name__, e.errno)',
  ].join('\n'));
  assert.equal(r.status, 'success', r.stderr);
  assert.match(r.stdout, /fsize OSError 27/);
  assert.match(r.stdout, /tmpfs [1-7] OSError 28/);
  assert.doesNotMatch(r.stdout, /WRITTEN|wrote all/);
});

test('containers and temp directories are cleaned up after every outcome', async () => {
  const dirsBefore = uncodeDirs();
  const ok = await py('print("ok")');
  assert.equal(ok.status, 'success');
  const bad = await py('def (');
  assert.equal(bad.status, 'compile_error');
  const timedOut = await run({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'while True: pass\n' }] });
  assert.equal(timedOut.status, 'timeout');
  const ctl = { stopped: false };
  const pending = run({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'while True: pass\n' }] }, ctl);
  await waitFor(() => containers('uncode-').filter(n => !n.startsWith('uncode-dbg-') && !n.startsWith('uncode-term-')).length > 0);
  ctl.kill?.();
  assert.equal((await pending).status, 'stopped');
  await waitFor(() => containers('uncode-').filter(n => !n.startsWith('uncode-dbg-') && !n.startsWith('uncode-term-')).length === 0);
  await waitFor(() => JSON.stringify(uncodeDirs()) === JSON.stringify(dirsBefore));
  assert.deepEqual(uncodeDirs(), dirsBefore);
});

test('separate runs cannot see each other\'s temporary files', async () => {
  const first = await py('open("/tmp/leak", "w").write("secret")\nprint("wrote")');
  assert.equal(first.status, 'success', first.stderr);
  const second = await py('import os\nprint("exists", os.path.exists("/tmp/leak"))');
  assert.equal(second.status, 'success', second.stderr);
  assert.match(second.stdout, /exists False/);
});

async function debugContainerFlags(language: string, entry: string, content: string, line: number, expectedPids: number) {
  const [code, out] = await debug('start', { language, entry, files: [{ name: entry, content }], breakpoints: { [entry]: [line] }, watches: [] });
  assert.equal(code, 200);
  const id = (out as any).id;
  try {
    await waitFor(async () => {
      const [, r] = await debug('poll', { id, after: 0 }) as [number, any];
      return r.events?.some((e: any) => e.event === 'stopped');
    }, 25_000);
    const name = await waitFor(() => containers('uncode-dbg-')[0]);
    const c = inspect(name);
    assert.equal(c.Config.User, `${uid}:${uid}`);
    assert.equal(c.HostConfig.NetworkMode, 'none');
    assert.equal(c.HostConfig.ReadonlyRootfs, true);
    assert.deepEqual(c.HostConfig.CapDrop, ['ALL']);
    assert.equal(c.HostConfig.Memory, 512 * 1024 * 1024);
    assert.equal(c.HostConfig.PidsLimit, expectedPids);
    assert.deepEqual(c.HostConfig.Ulimits, [{ Name: 'fsize', Hard: 10_000_000, Soft: 10_000_000 }]);
    assert.deepEqual(c.HostConfig.Tmpfs, { '/tmp': 'size=64m,exec' });
    assert.equal(c.Mounts.length, 1);
    assert.equal(c.Mounts[0].Destination, '/w');
    assert.equal(c.Mounts[0].RW, false);
  } finally {
    await debug('stop', { id });
    await waitFor(async () => {
      const [, r] = await debug('poll', { id, after: 0 }) as [number, any];
      return r.error || r.events?.some((e: any) => e.event === 'closed');
    });
  }
  await waitFor(() => containers('uncode-dbg-').length === 0);
}
test('debug container flags are enforced for Python', () => debugContainerFlags('python', 'main.py', 'x = 1\nprint(x)\n', 2, 64));
test('debug container flags are enforced for Java', () => debugContainerFlags('java', 'Main.java', 'public class Main {\n  public static void main(String[] a) {\n    int x = 1;\n  }\n}\n', 3, 128));
test('debug container flags are enforced for C++', () => debugContainerFlags('cpp', 'main.cpp', '#include <iostream>\nint main() {\n  int x = 1;\n  std::cout << x << "\\n";\n  return 0;\n}\n', 4, 64));
test('debug container flags are enforced for JavaScript', () => debugContainerFlags('javascript', 'main.js', 'const x = 1;\nconsole.log(x);\n', 2, 64));

test('CPU quota limits a multi-process workload to one core', async () => {
  const r = await py([
    'import multiprocessing as mp, time',
    'def spin(q, target):',
    '    c0 = time.process_time()',
    '    x = 0',
    '    while time.process_time() - c0 < target:',
    '        x += 1',
    '    q.put((time.process_time() - c0, x))',
    'if __name__ == "__main__":',
    '    target = 1.5',
    '    q = mp.Queue()',
    '    ps = [mp.Process(target=spin, args=(q, target)) for _ in range(4)]',
    '    w0 = time.monotonic()',
    '    for p in ps: p.start()',
    '    res = [q.get() for _ in ps]',
    '    for p in ps: p.join()',
    '    wall = time.monotonic() - w0',
    '    cpu = sum(r[0] for r in res)',
    '    print(f"wall {wall:.2f} cpu {cpu:.2f} ratio {cpu / wall:.2f} procs {len(res)} busy {sum(1 for r in res if r[1] > 0)}")',
  ].join('\n'));
  assert.equal(r.status, 'success', r.stderr);
  const m = r.stdout.match(/wall ([\d.]+) cpu ([\d.]+) ratio ([\d.]+) procs (\d+) busy (\d+)/);
  assert.ok(m, r.stdout + r.stderr);
  const [wall, cpu, ratio, procs, busy] = m.slice(1).map(Number);
  assert.equal(procs, 4);
  assert.equal(busy, 4);
  assert.ok(cpu >= 5.6 && cpu <= 7.0, `total cpu ${cpu}s for 4 x 1.5s busy loops`);
  // Without a quota four busy processes would finish in ~1.5s wall (ratio ~4). With --cpus=1 the container gets one
  // core, so six CPU-seconds must take at least ~6 seconds of wall time.
  assert.ok(ratio >= 0.75 && ratio <= 1.35, `cpu/wall ratio ${ratio} (wall ${wall}s, cpu ${cpu}s)`);
  assert.ok(wall >= 5.0, `wall ${wall}s is too fast for a single-CPU quota`);
});

test('CPU quota holds under an 8-process stress loop while an uncapped control container finishes in parallel', async () => {
  const script = [
    'import multiprocessing as mp, time',
    'def spin(q, target):',
    '    c0 = time.process_time()',
    '    x = 0',
    '    while time.process_time() - c0 < target:',
    '        x += 1',
    '    q.put((time.process_time() - c0, x))',
    'if __name__ == "__main__":',
    '    n, target = 8, 1.0',
    '    q = mp.Queue()',
    '    ps = [mp.Process(target=spin, args=(q, target)) for _ in range(n)]',
    '    w0 = time.monotonic()',
    '    for p in ps: p.start()',
    '    res = [q.get() for _ in ps]',
    '    for p in ps: p.join()',
    '    wall = time.monotonic() - w0',
    '    cpu = sum(r[0] for r in res)',
    '    print(f"wall {wall:.2f} cpu {cpu:.2f} ratio {cpu / wall:.2f} procs {len(res)} busy {sum(1 for r in res if r[1] > 0)}")',
  ].join('\n');
  const parse = (out: string) => {
    const m = out.match(/wall ([\d.]+) cpu ([\d.]+) ratio ([\d.]+) procs (\d+) busy (\d+)/);
    assert.ok(m, out);
    const [wall, cpu, ratio, procs, busy] = m.slice(1).map(Number);
    assert.equal(procs, 8);
    assert.equal(busy, 8);
    assert.ok(cpu >= 7.4 && cpu <= 8.6, `total cpu ${cpu}s for 8 x 1.0s busy loops`);
    return { wall, cpu, ratio };
  };
  // Enforced path: the app's run container has --cpus=1, so 8 CPU-seconds need at least ~8 s of wall time.
  const capped = await py(script);
  assert.equal(capped.status, 'success', capped.stderr);
  const c = parse(capped.stdout);
  assert.ok(c.ratio >= 0.75 && c.ratio <= 1.35, `capped cpu/wall ratio ${c.ratio} (wall ${c.wall}s, cpu ${c.cpu}s)`);
  assert.ok(c.wall >= 6.8, `capped wall ${c.wall}s is too fast for a single-CPU quota`);
  // Control: the identical workload without the app's --cpus=1 quota (direct docker run with --cpus=4) proves the
  // quota, not the host or the workload, is what serialised the run above.
  const dir = mkdtempSync(join(tmpdir(), 'uncode-cpuctl-'));
  try {
    writeFileSync(join(dir, 'main.py'), script);
    chmodSync(dir, 0o755);
    const out = execFileSync('docker', ['run', '--rm', '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=65534:65534',
      '--memory=512m', '--memory-swap=512m', '--cpus=4', '--pids-limit=64', '--tmpfs', '/tmp:size=64m,exec',
      '--mount', `type=bind,src=${dir},dst=/w,readonly`, '-w', '/w', 'uncode-worker', 'python3', '-B', 'main.py'], { encoding: 'utf8', timeout: 120_000 });
    const u = parse(out);
    assert.ok(u.ratio >= 2.0, `uncapped control ratio ${u.ratio} (wall ${u.wall}s, cpu ${u.cpu}s) — expected parallel execution`);
    assert.ok(u.wall <= 5.0, `uncapped control wall ${u.wall}s is too slow`);
    assert.ok(u.wall < c.wall / 2, `capped ${c.wall}s vs uncapped ${u.wall}s`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, { timeout: 60_000 });
