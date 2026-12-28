import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { terminal } from './terminal.ts';

const uid = process.getuid?.() || 65534;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const termContainers = () => sh('docker', ['ps', '-a', '--filter', 'name=uncode-term-', '--format', '{{.Names}}']).trim().split('\n').filter(Boolean);
const termDirs = () => readdirSync(tmpdir()).filter(n => n.startsWith('uncode-term-'));
async function waitFor<T>(fn: () => T | Promise<T>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await sleep(100);
  }
}
async function start(body: any) {
  const [code, out] = await terminal('start', body);
  assert.equal(code, 200, JSON.stringify(out));
  return (out as any).id as string;
}
type Seen = { n: number; log: any[] };
const seen = (): Seen => ({ n: 0, log: [] });
async function pump(id: string, s: Seen, match: (s: Seen) => boolean, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const [, r] = await terminal('poll', { id, after: s.n }) as [number, any];
    if (r.error) throw new Error('poll error: ' + r.error);
    for (const e of r.events) { s.n++; s.log.push(e); }
    if (match(s)) return;
    if (Date.now() > end) throw new Error('timed out; events: ' + JSON.stringify(s.log).slice(-800));
    await sleep(60);
  }
}
const out = (s: Seen) => s.log.filter(e => e.kind === 'stdout').map(e => e.text).join('');
const err = (s: Seen) => s.log.filter(e => e.kind === 'stderr').map(e => e.text).join('');
const exit = (s: Seen) => s.log.find(e => e.kind === 'exit');
const exited = (s: Seen) => s.log.some(e => e.kind === 'exit');

test('python: interactive stdin with live stdout and clean exit', async () => {
  const id = await start({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'print("name?", flush=True)\nname = input()\nprint("hello " + name, flush=True)\n' }] });
  const s = seen();
  try {
    await pump(id, s, x => out(x).includes('name?'));
    assert.equal(exited(s), false, 'the program should still be waiting for input');
    assert.equal((await terminal('input', { id, data: 'world\n' }))[0], 200);
    await pump(id, s, exited);
    assert.equal(out(s), 'name?\nhello world\n');
    assert.deepEqual({ code: exit(s).code, reason: exit(s).reason }, { code: 0, reason: 'exited' });
    assert.equal((await terminal('input', { id, data: 'late\n' }))[0], 400);
  } finally { await terminal('stop', { id }); }
});

test('python: live stderr and non-zero exit code', async () => {
  const id = await start({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'import sys\nprint("out", flush=True)\nsys.stderr.write("err line\\n"); sys.stderr.flush()\nsys.exit(3)\n' }] });
  const s = seen();
  await pump(id, s, exited);
  assert.equal(out(s), 'out\n');
  assert.equal(err(s), 'err line\n');
  assert.deepEqual({ code: exit(s).code, reason: exit(s).reason }, { code: 3, reason: 'exited' });
});

test('c: unbuffered prompt and two scanf inputs', async () => {
  const content = '#include <stdio.h>\nint main(void) {\n  int a = 0, b = 0;\n  printf("a? ");\n  scanf("%d", &a);\n  printf("b? ");\n  scanf("%d", &b);\n  printf("sum=%d\\n", a + b);\n  return 0;\n}\n';
  const id = await start({ language: 'c', entry: 'main.c', files: [{ name: 'main.c', content }] });
  const s = seen();
  await pump(id, s, x => out(x).includes('a? '));
  await terminal('input', { id, data: '20\n' });
  await pump(id, s, x => out(x).includes('b? '));
  await terminal('input', { id, data: '22\n' });
  await pump(id, s, exited);
  assert.deepEqual({ code: exit(s).code, reason: exit(s).reason }, { code: 0, reason: 'exited' });
  assert.equal(out(s), 'a? b? sum=42\n');
});

test('javascript: interactive prompt over stdin', async () => {
  const content = 'const readline = require("node:readline");\nconst rl = readline.createInterface({ input: process.stdin });\nprocess.stdout.write("js? ");\nrl.once("line", (l) => { rl.close(); process.stdout.write("got " + l.trim() + "\\n", () => process.exit(0)); });\n';
  const id = await start({ language: 'javascript', entry: 'main.js', files: [{ name: 'main.js', content }] });
  const s = seen();
  try {
    await pump(id, s, x => out(x).includes('js? '));
    assert.equal(exited(s), false);
    await terminal('input', { id, data: 'node\n' });
    await pump(id, s, exited);
    assert.deepEqual({ code: exit(s).code, reason: exit(s).reason }, { code: 0, reason: 'exited' });
    assert.equal(out(s), 'js? got node\n');
  } finally { await terminal('stop', { id }); }
});

test('stop kills the process, cleans up the container and temp directory', async () => {
  const id = await start({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'import time\nprint("started", flush=True)\nwhile True:\n    time.sleep(0.1)\n' }] });
  const s = seen();
  await pump(id, s, x => out(x).includes('started'));
  await waitFor(() => termContainers().length === 1);
  assert.equal((await terminal('stop', { id }))[0], 200);
  await pump(id, s, exited, 10_000);
  assert.equal(exit(s).reason, 'stopped');
  assert.notEqual(exit(s).code, 0);
  await waitFor(() => termContainers().length === 0);
  await waitFor(() => termDirs().length === 0);
  assert.equal((await terminal('input', { id, data: 'x' }))[0], 400);
});

test('execution timeout ends the session', async () => {
  const id = await start({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'import time\nprint("tick", flush=True)\ntime.sleep(60)\n' }], timeout: 5 });
  const s = seen();
  const t0 = Date.now();
  await pump(id, s, exited, 20_000);
  const elapsed = Date.now() - t0;
  assert.equal(exit(s).reason, 'timeout');
  assert.equal(exit(s).code, 137);
  assert.ok(elapsed >= 4500 && elapsed < 15_000, `elapsed ${elapsed}ms`);
  assert.equal(out(s), 'tick\n');
});

test('output limit stops a flooding program', async () => {
  const id = await start({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'import sys\nchunk = "x" * 4096\nwhile True:\n    sys.stdout.write(chunk)\n    sys.stdout.flush()\n' }] });
  const s = seen();
  await pump(id, s, exited, 20_000);
  assert.equal(exit(s).reason, 'output_limit');
  const len = out(s).length;
  assert.ok(len <= 1_000_000 && len >= 500_000, `stdout length ${len}`);
});

test('compile errors end the session with exit code 125', async () => {
  const id = await start({ language: 'cpp', entry: 'main.cpp', files: [{ name: 'main.cpp', content: 'int main() { return }\n' }] });
  const s = seen();
  await pump(id, s, exited);
  assert.deepEqual({ code: exit(s).code, reason: exit(s).reason }, { code: 125, reason: 'compile_error' });
  assert.match(err(s), /error/);
  assert.doesNotMatch(out(s), /x/);
});

test('signals reach the running program', async () => {
  const program = (sig: string) => [
    'import signal, sys, time',
    'def handler(s, f):',
    `    print("got ${sig}", flush=True)`,
    '    sys.exit(0)',
    `signal.signal(signal.SIG${sig}, handler)`,
    'print("ready", flush=True)',
    'while True:',
    '    time.sleep(0.1)',
    '',
  ].join('\n');
  for (const sig of ['INT', 'TERM']) {
    const id = await start({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: program(sig) }] });
    const s = seen();
    try {
      await pump(id, s, x => out(x).includes('ready'));
      assert.equal((await terminal('signal', { id, signal: 'KILL' }))[0], 400);
      assert.equal((await terminal('signal', { id, signal: sig }))[0], 200);
      await pump(id, s, exited, 10_000);
      assert.equal(out(s), `ready\ngot ${sig}\n`);
      // GNU timeout forwards the signal and reports 128+signal, like a shell does for a killed foreground job.
      assert.deepEqual({ code: exit(s).code, reason: exit(s).reason }, { code: sig === 'INT' ? 130 : 143, reason: 'exited' });
    } finally {
      await terminal('stop', { id });
    }
  }
});

test('validation, unknown sessions and invalid commands', async () => {
  const base = { language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'print(1)\n' }] };
  assert.equal((await terminal('start', { ...base, language: 'ruby' }))[0], 400);
  assert.equal((await terminal('start', { ...base, entry: 'other.py' }))[0], 400);
  assert.equal((await terminal('start', { ...base, entry: '../main.py', files: [{ name: '../main.py', content: '' }] }))[0], 400);
  assert.equal((await terminal('start', { ...base, files: [] }))[0], 400);
  for (const timeout of [4, 601, 1.5, '60', null]) assert.equal((await terminal('start', { ...base, timeout }))[0], 400, `timeout ${timeout}`);
  assert.equal((await terminal('poll', { id: 'missing', after: 0 }))[0], 404);
  assert.equal((await terminal('input', { id: 'missing', data: 'x' }))[0], 404);
  assert.equal((await terminal('stop', { id: 'missing' }))[0], 404);

  const id = await start({ ...base, files: [{ name: 'main.py', content: 'import time\ntime.sleep(30)\n' }], timeout: 30 });
  const s = seen();
  try {
    assert.equal((await terminal('nope', { id }))[0], 400);
    assert.equal((await terminal('input', { id, data: 123 }))[0], 400);
    assert.equal((await terminal('input', { id, data: 'x'.repeat(65_537) }))[0], 400);
    for (let i = 0; i < 15; i++) assert.equal((await terminal('input', { id, data: 'y'.repeat(65_536) }))[0], 200, `chunk ${i}`);
    const [limitCode, limitOut] = await terminal('input', { id, data: 'y'.repeat(65_536) });
    assert.equal(limitCode, 400);
    assert.match((limitOut as any).error, /Input limit reached/);
    assert.equal((await terminal('input', { id, data: 'z' }))[0], 400);
  } finally {
    await terminal('stop', { id });
    await pump(id, s, exited, 10_000);
  }
});

test('multiple concurrent sessions are isolated and capped at four', async () => {
  const quiet = { language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'first = input()\nprint("echo:" + first, flush=True)\n' }] };
  const echo = (tag: string) => ({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: `tag = "${tag}"\nprint("start " + tag, flush=True)\nline = input()\nprint("done " + tag + " " + line, flush=True)\n` }] });
  const a = { id: await start(echo('A')), s: seen() };
  const b = { id: await start(echo('B')), s: seen() };
  try {
    await Promise.all([pump(a.id, a.s, x => out(x).includes('start A')), pump(b.id, b.s, x => out(x).includes('start B'))]);
    assert.doesNotMatch(out(a.s), /start B|done B/);
    assert.equal(out(b.s), 'start B\n');
    await terminal('input', { id: b.id, data: 'from-b\n' });
    await pump(b.id, b.s, exited);
    assert.equal(out(b.s), 'start B\ndone B from-b\n');
    assert.equal(out(a.s), 'start A\n');
    await terminal('input', { id: a.id, data: 'from-a\n' });
    await pump(a.id, a.s, exited);
    assert.equal(out(a.s), 'start A\ndone A from-a\n');
  } finally {
    await terminal('stop', { id: a.id });
    await terminal('stop', { id: b.id });
  }
  assert.equal(quiet.files[0].name, 'main.py');

  const sleepers: { id: string; s: Seen }[] = [];
  try {
    for (let i = 0; i < 4; i++) sleepers.push({ id: await start({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'import time\nprint("up", flush=True)\ntime.sleep(120)\n' }] }), s: seen() });
    const [code, body] = await terminal('start', { language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: '1' }] });
    assert.equal(code, 429);
    assert.match((body as any).error, /Too many terminal sessions/);
  } finally {
    for (const x of sleepers) await terminal('stop', { id: x.id });
  }
  for (const x of sleepers) await pump(x.id, x.s, exited, 10_000);
  assert.ok(sleepers.every(x => exit(x.s).reason === 'stopped'));
  await waitFor(() => termContainers().length === 0);
  await waitFor(() => termDirs().length === 0);
});

test('terminal container flags are enforced', async () => {
  const id = await start({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'import time\nprint("up", flush=True)\ntime.sleep(60)\n' }] });
  const s = seen();
  try {
    await pump(id, s, x => out(x).includes('up'));
    const name = await waitFor(() => termContainers()[0]);
    const c = JSON.parse(sh('docker', ['inspect', name]))[0];
    assert.equal(c.Config.User, `${uid}:${uid}`);
    assert.equal(c.Config.OpenStdin, true);
    assert.equal(c.Config.AttachStdin, true);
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
    assert.equal(Object.keys(c.HostConfig.PortBindings || {}).length, 0);
    assert.equal(Object.keys(c.NetworkSettings.Ports || {}).length, 0);
    assert.equal(Object.keys(c.Config.ExposedPorts || {}).length, 0);
    assert.ok(c.Config.Cmd.includes('timeout'));
    assert.ok(c.Config.Cmd.includes('sh'));
    assert.ok(c.Config.Labels['uncode.role'] === 'terminal');
  } finally {
    await terminal('stop', { id });
    await pump(id, s, exited, 10_000);
  }
  await waitFor(() => termContainers().length === 0);
});
