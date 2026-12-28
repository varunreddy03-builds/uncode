import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const allRoleContainers = () => sh('docker', ['ps', '-a', '--filter', 'label=uncode.role', '--format', '{{.ID}}']).trim().split('\n').filter(Boolean);
const termDirs = () => readdirSync(tmpdir()).filter(n => n.startsWith('uncode-term-')).map(n => join(tmpdir(), n));
async function waitFor<T>(fn: () => T | Promise<T>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await sleep(100);
  }
}

type Srv = { proc: ChildProcess; base: string; logs: () => string; stop: () => Promise<void> };
const servers: Srv[] = [];
async function startServer(db: string): Promise<Srv> {
  const port = 4800 + Math.floor(Math.random() * 400);
  const base = `http://127.0.0.1:${port}`;
  let logs = '';
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: import.meta.dirname,
    env: { ...process.env, UNCODE_PORT: String(port), UNCODE_DB: db },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout!.on('data', d => { logs += d; });
  proc.stderr!.on('data', d => { logs += d; });
  const srv: Srv = { proc, base, logs: () => logs, stop: async () => {
    if (proc.exitCode === null) { proc.kill(); await new Promise<void>(r => { proc.once('exit', () => r()); setTimeout(r, 3000); }); }
  } };
  servers.push(srv);
  for (let i = 0; i < 150; i++) {
    try { if ((await fetch(base + '/health')).ok) return srv; } catch {}
    await sleep(100);
  }
  throw new Error('server did not start: ' + logs);
}
async function post(base: string, path: string, body: unknown) {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { code: r.status, body: await r.json() as any };
}

test('crash recovery: orphaned debug and terminal containers are removed on restart while projects survive', async () => {
  assert.deepEqual(allRoleContainers(), [], 'expected no worker containers before the test');
  const dir = mkdtempSync(join(tmpdir(), 'uncode-recovery-test-'));
  const db = join(dir, 'recovery.db');
  const dirsBefore = new Set(termDirs());
  try {
    const first = await startServer(db);
    const created = await post(first.base, '/projects/create', { name: 'survivor', language: 'python', files: { 'main.py': 'import time\nprint("tick", flush=True)\ntime.sleep(120)\n' } });
    assert.equal(created.code, 200);
    const id = created.body.id as string;

    // Terminal session running a loop inside the worker container.
    const term = await post(first.base, '/term/start', { language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'import time\nprint("up", flush=True)\nwhile True:\n    time.sleep(0.1)\n' }] });
    assert.equal(term.code, 200, JSON.stringify(term.body));

    // Debug session paused at a breakpoint inside another worker container.
    const dbg = await post(first.base, '/debug/start', { language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'a = 1\nb = 2\nprint(a + b)\n' }], breakpoints: { 'main.py': [2] }, watches: [] });
    assert.equal(dbg.code, 200, JSON.stringify(dbg.body));
    await waitFor(async () => {
      const p = await post(first.base, '/debug/poll', { id: dbg.body.id, after: 0 });
      return p.body.events?.some((e: any) => e.event === 'stopped');
    });

    // Two worker containers are alive: a terminal (uncode-term-*) and a debugger (uncode-dbg-*).
    await waitFor(() => allRoleContainers().length === 2);
    const roles = sh('docker', ['ps', '-a', '--filter', 'label=uncode.role', '--format', '{{.Names}}']).trim().split('\n').sort();
    assert.ok(roles.some(r => r.startsWith('uncode-term-')), roles.join());
    assert.ok(roles.some(r => r.startsWith('uncode-dbg-')), roles.join());

    // Simulate a hard crash of the runner process.
    await first.stop();
    // The paused debug driver reads its command stream from stdin and exits on EOF, so that container cleans up itself.
    // The terminal worker does not read stdin and is left behind as an orphan.
    await waitFor(() => allRoleContainers().length === 1, 10_000);
    const leftover = sh('docker', ['ps', '-a', '--filter', 'label=uncode.role', '--format', '{{.Names}}']).trim().split('\n').filter(Boolean);
    assert.equal(leftover.length, 1, leftover.join());
    assert.ok(leftover[0].startsWith('uncode-term-'), `orphan should be the terminal container, got ${leftover[0]}`);

    const second = await startServer(db);
    await waitFor(() => allRoleContainers().length === 0, 20_000);

    // The project written before the crash is intact and still editable.
    const list = await post(second.base, '/projects/list', {});
    assert.equal(list.code, 200);
    assert.deepEqual(list.body.projects.map((p: any) => [p.id, p.name, p.fileCount]), [[id, 'survivor', 1]]);
    const opened = await post(second.base, '/projects/open', { id });
    assert.equal(opened.code, 200);
    assert.match(opened.body.files['main.py'], /time\.sleep\(120\)/);
    const saved = await post(second.base, '/projects/save', { id, files: { 'main.py': 'print("after restart")\n' } });
    assert.equal(saved.code, 200);
    assert.equal((await post(second.base, '/projects/open', { id })).body.files['main.py'], 'print("after restart")\n');

    // A fresh terminal session works after recovery and cleans up normally.
    const term2 = await post(second.base, '/term/start', { language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'print("fresh", flush=True)\n' }] });
    assert.equal(term2.code, 200, JSON.stringify(term2.body));
    await waitFor(async () => {
      const p = await post(second.base, '/term/poll', { id: term2.body.id, after: 0 });
      return p.body.events?.some((e: any) => e.kind === 'exit');
    });
    const events = (await post(second.base, '/term/poll', { id: term2.body.id, after: 0 })).body.events;
    assert.ok(events.some((e: any) => e.kind === 'stdout' && e.text.includes('fresh')));
    assert.equal(events.find((e: any) => e.kind === 'exit').code, 0);
    await second.stop();
  } finally {
    for (const s of servers) await s.stop();
    for (const c of allRoleContainers()) { try { sh('docker', ['rm', '-f', c]); } catch {} }
    // Remove temp dirs created by this test's terminal sessions (the crashed runner cannot clean them up itself).
    for (const d of termDirs()) if (!dirsBefore.has(d)) { try { rmSync(d, { recursive: true, force: true }); } catch {} }
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

test('crash recovery: stale terminal temp directories are swept on startup, fresh ones kept', async () => {
  assert.deepEqual(allRoleContainers(), []);
  const stale = mkdtempSync(join(tmpdir(), 'uncode-term-stale-'));
  const fresh = mkdtempSync(join(tmpdir(), 'uncode-term-fresh-'));
  const old = new Date(Date.now() - 2 * 3_600_000);
  utimesSync(stale, old, old);
  const dir = mkdtempSync(join(tmpdir(), 'uncode-recovery-db-'));
  try {
    const srv = await startServer(join(dir, 'sweep.db'));
    await waitFor(() => !existsSync(stale), 10_000);
    assert.ok(existsSync(fresh), 'fresh session directories must not be removed');
    await srv.stop();
  } finally {
    for (const d of [stale, fresh, dir]) { try { rmSync(d, { recursive: true, force: true }); } catch {} }
  }
});
