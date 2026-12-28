import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4400 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), 'uncode-server-test-'));
let server: ChildProcess, logs = '';

async function post(path: string, body: unknown, token?: string, raw = false) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: raw ? String(body) : JSON.stringify(body),
  });
  return { code: r.status, body: await r.json() as any };
}
const runJob = (id: string, content: string, extra: Record<string, unknown> = {}, token?: string) =>
  post('/run', { id, language: 'python', entry: 'main.py', files: [{ name: 'main.py', content }], ...extra }, token);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

before(async () => {
  server = spawn(process.execPath, ['server.ts'], {
    cwd: import.meta.dirname,
    env: { ...process.env, UNCODE_PORT: String(PORT), UNCODE_DB: join(dir, 'test.db') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout!.on('data', d => { logs += d; });
  server.stderr!.on('data', d => { logs += d; });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(BASE + '/health')).ok) return; } catch {}
    await sleep(100);
  }
  throw new Error('server did not start: ' + logs);
});
after(() => { server?.kill(); try { rmSync(dir, { recursive: true, force: true }); } catch {} });

test('health endpoint and request validation', async () => {
  const h = await fetch(BASE + '/health');
  assert.equal(h.status, 200);
  assert.deepEqual(await h.json(), { ok: true });
  assert.equal((await fetch(BASE + '/nope')).status, 404);
  const text = await fetch(BASE + '/run', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(text.status, 404);
  assert.equal((await post('/run', '{bad', undefined, true)).code, 400);
  assert.equal((await post('/run', '[]', undefined, true)).code, 400);
  assert.equal((await post('/run', 'null', undefined, true)).code, 400);
  assert.equal((await post('/run', {})).code, 400);
  assert.equal((await post('/run', { id: 'x 1', language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: '' }] })).code, 400);
  assert.equal((await post('/run', { id: 'x1', language: 'python', entry: '../a.py', files: [{ name: '../a.py', content: '' }] })).code, 400);
  assert.equal((await post('/unknown', {})).code, 404);
});

test('run, stop and duplicate ids', async () => {
  const r = await runJob('hello', 'print("hi")', { stdin: '' });
  assert.equal(r.code, 200);
  assert.equal(r.body.status, 'success');
  assert.equal(r.body.stage, 'run');
  assert.equal(r.body.stdout.trim(), 'hi');
  assert.equal(typeof r.body.ms, 'number');

  const pending = runJob('dup', 'import time\ntime.sleep(5)\nprint("done")');
  await sleep(400);
  assert.equal((await runJob('dup', 'print(1)')).code, 400);
  assert.equal((await post('/stop', { id: 'dup' })).code, 200);
  const stopped = await pending;
  assert.equal(stopped.body.status, 'stopped');
  assert.equal((await post('/stop', { id: 'never-existed' })).code, 200);
});

test('compile endpoint checks without running', async () => {
  const ok = await post('/compile', { id: 'c1', language: 'c', entry: 'main.c', files: [{ name: 'main.c', content: '#include <stdio.h>\nint main(void){puts("x");return 0;}\n' }] });
  assert.equal(ok.code, 200);
  assert.equal(ok.body.status, 'success');
  assert.equal(ok.body.stage, 'compile');
  assert.equal(ok.body.stdout, '');
  const bad = await post('/compile', { id: 'c2', language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'def (' }] });
  assert.equal(bad.code, 200);
  assert.equal(bad.body.status, 'compile_error');
  assert.equal(bad.body.stage, 'compile');
  const java = await post('/compile', { id: 'c3', language: 'java', entry: 'Main.java', files: [{ name: 'Main.java', content: 'public class Main{public static void main(String[] a){System.out.print("ok");}}' }] });
  assert.equal(java.body.status, 'success');
});

test('concurrency is capped at 4 and the queue rejects overflow', async () => {
  const started = Date.now();
  const results = await Promise.all(Array.from({ length: 25 }, (_, i) => runJob(`q${i}`, 'print(1)')));
  const codes = results.map(r => r.code);
  assert.equal(codes.filter(c => c === 429).length, 1, JSON.stringify(codes));
  assert.equal(codes.filter(c => c === 200).length, 24);
  assert.ok(results.filter(r => r.code === 200).every(r => r.body.status === 'success' && r.body.stdout.trim() === '1'));
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 2500, `25 jobs completed in ${elapsed}ms, concurrency cap may not be working`);
});

test('accounts, projects and run history over HTTP', async () => {
  assert.equal((await post('/account/register', { name: 'alice', password: 'long-password-1' })).code, 200);
  const reg = await post('/account/register', { name: 'bobby', password: 'long-password-1' });
  const token = reg.body.token as string;
  assert.equal(typeof token, 'string');
  assert.equal((await post('/account/list', {}, 'forged-token')).code, 401);
  assert.equal((await post('/account/login', { name: 'alice', password: 'wrong-password' })).code, 401);
  assert.equal((await post('/account/login', { name: 'alice', password: 'long-password-1' })).code, 200);
  assert.equal((await post('/account/save', { name: 'proj', files: { 'main.py': 'print(1)' } }, token)).code, 200);
  const list = await post('/account/list', {}, token);
  assert.equal(list.body.projects.length, 1);
  assert.equal(list.body.projects[0].name, 'proj');

  const run = await runJob('hist', 'print("recorded")', {}, token);
  assert.equal(run.body.status, 'success');
  await post('/compile', { id: 'hist-c', language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'print(1)' }] }, token);
  const afterRun = await post('/account/list', {}, token);
  assert.equal(afterRun.body.history.length, 1);
  assert.equal(afterRun.body.history[0].stdout.trim(), 'recorded');
  assert.equal(afterRun.body.history[0].language, 'python');
  assert.equal(afterRun.body.history[0].status, 'success');
});

test('debug endpoints', async () => {
  const entry = 'main.py';
  const content = 'x = 5\nprint(x + 1)\n';
  assert.equal((await post('/debug/start', { language: 'ruby', entry: 'main.rb', files: [{ name: 'main.rb', content: '1' }] })).code, 400);
  const started = await post('/debug/start', { language: 'python', entry, files: [{ name: entry, content }], breakpoints: { [entry]: [2] }, watches: ['x'] });
  assert.equal(started.code, 200);
  const id = started.body.id as string;
  let seen: any[] = [], stopped: any = null;
  for (let i = 0; i < 100 && !stopped; i++) {
    const p = await post('/debug/poll', { id, after: seen.length });
    seen = seen.concat(p.body.events);
    stopped = seen.find(e => e.event === 'stopped');
    if (!stopped) await sleep(100);
  }
  assert.ok(stopped, 'debugger never stopped: ' + JSON.stringify(seen));
  assert.equal(stopped.stack[0].line, 2);
  assert.equal(stopped.watches[0].value, '5');
  assert.equal((await post('/debug/cmd', { id, cmd: 'fly' })).code, 400);
  assert.equal((await post('/debug/cmd', { id, cmd: 'continue', breakpoints: { [entry]: [2] }, watches: [] })).code, 200);
  let exit: any = null;
  for (let i = 0; i < 100 && !exit; i++) {
    const p = await post('/debug/poll', { id, after: seen.length });
    seen = seen.concat(p.body.events);
    exit = seen.find(e => e.event === 'exit');
    if (!exit) await sleep(100);
  }
  assert.equal(exit?.code, 0);
  assert.equal((await post('/debug/poll', { id: 'missing', after: 0 })).code, 404);
  assert.equal((await post('/debug/stop', { id })).code, 200);
});

test('lsp endpoints over HTTP', async () => {
  const files = [{ name: 'main.py', content: 'def add(a, b):\n    return a + b\n\nprint(add(1, 2))\n' }];
  assert.equal((await post('/lsp/start', { language: 'ruby', files })).code, 400);
  assert.equal((await post('/lsp/stop', { id: 'nope' })).code, 404);
  const started = await post('/lsp/start', { language: 'python', files });
  assert.equal(started.code, 200, JSON.stringify(started.body));
  const id = started.body.id as string;
  assert.equal(started.body.server, 'pylsp');
  assert.equal(started.body.capabilities.hover, true);
  assert.equal(started.body.capabilities.workspaceSymbol, false);
  const bogus = await post('/lsp/bogus', { id });
  assert.equal(bogus.code, 400);
  assert.match(bogus.body.error, /Unknown action/);
  assert.equal((await post('/lsp/request', { id, method: 'textDocument/didOpen', params: { file: 'main.py', text: files[0].content } })).code, 200);
  const hover = await post('/lsp/request', { id, method: 'textDocument/hover', params: { file: 'main.py', line: 0, character: 5 } });
  assert.equal(hover.code, 200);
  assert.match(hover.body.result.text, /add/);
  const ws = await post('/lsp/request', { id, method: 'workspace/symbol', params: { query: 'add' } });
  assert.equal(ws.code, 400);
  assert.equal(ws.body.unsupported, true);
  const poll = await post('/lsp/poll', { id });
  assert.equal(poll.code, 200);
  assert.equal(poll.body.alive, true);
  assert.equal(poll.body.language, 'python');
  assert.equal((await post('/lsp/stop', { id })).code, 200);
  assert.equal((await post('/lsp/poll', { id })).code, 404);
});

test('compilers endpoint performs real dependency checks', async () => {
  const r = await fetch(BASE + '/compilers');
  assert.equal(r.status, 200);
  const body = await r.json() as any;
  assert.equal(body.workerImage, 'uncode-worker');
  assert.ok(!Number.isNaN(Date.parse(body.checkedAt)));
  assert.equal(body.checks.length, 17);
  for (const c of body.checks) {
    assert.equal(c.installed, true, `${c.id}: ${c.detail}`);
    assert.equal(c.verified, true, `${c.id}: ${c.detail}`);
    assert.ok(c.version, `${c.id} version`);
    assert.equal(c.platform, 'Linux worker container');
  }
  const byId = Object.fromEntries(body.checks.map((c: any) => [c.id, c]));
  assert.match(byId.gdb.version, /gdb/i);
  assert.match(byId.python.version, /Python 3/);
  assert.equal(byId.pydbg.version, 'bdb (stdlib)');
  assert.equal(byId.jdi.version, 'JDI (JavaDbg)');
  assert.match(byId.cppdbg.version, /gdb/i);
  assert.equal(byId.cppdbg.name, 'GDB (C++ debugger)');
  assert.match(byId.nodeinsp.version, /Node inspector \(v22/);
  assert.ok(body.checks.filter((c: any) => c.kind === 'debugger').length === 5);
  assert.equal(body.checks.filter((c: any) => c.kind === 'compiler').length, 8);
  assert.equal(body.checks.filter((c: any) => c.kind === 'language-server').length, 4);
  assert.match(byId.clang.version, /clang version/);
  assert.equal(byId.clang.name, 'Clang');
  assert.match(byId.clangpp.version, /clang version/);
  assert.equal(byId.clangpp.name, 'Clang++');
  assert.match(byId.jdk25.version, /25\./);
  assert.equal(byId.jdk25.name, 'OpenJDK 25');
  // Compiler & runtime manager payload: worker image metadata plus verified toolchain paths.
  assert.equal(body.toolchains.worker.image, 'uncode-worker');
  assert.match(body.toolchains.worker.id, /^sha256:[0-9a-f]{64}$/);
  assert.ok(body.toolchains.worker.sizeBytes > 500_000_000);
  assert.deepEqual(body.toolchains.groups.map((g: any) => g.id), ['c', 'cpp', 'python', 'java', 'javascript']);
  assert.equal(body.toolchains.tools.length, 8);
  const tool = (id: string) => body.toolchains.tools.find((t: any) => t.id === id);
  for (const id of ['gcc', 'clang', 'gpp', 'clangpp', 'python3', 'jdk21', 'jdk25', 'node']) {
    assert.equal(tool(id).installed, true, `${id}: ${tool(id).detail}`);
    assert.equal(tool(id).verified, true, `${id}: ${tool(id).detail}`);
    assert.ok(tool(id).paths.every((p: any) => p.path.startsWith('/')), `${id} paths`);
  }
  assert.equal(tool('gcc').path, '/usr/bin/gcc');
  assert.equal(tool('clang').path, '/usr/bin/clang');
  assert.deepEqual(tool('jdk25').paths.map((p: any) => p.path), ['/usr/lib/jvm/java-25-openjdk-amd64/bin/javac', '/usr/lib/jvm/java-25-openjdk-amd64/bin/java']);
  assert.equal(tool('jdk21').paths[1].path, '/opt/java/openjdk/bin/java');
  assert.match(body.toolchains.policy, /never used/);
  assert.match(byId.clangd.version, /clangd/i);
  assert.match(byId.pylsp.version, /^\d+\.\d+/);
  assert.match(byId.jdtls.version, /1\.64/);
  assert.match(byId.tsserver.version, /\d+\.\d+/);
}, { timeout: 240_000 });

test('local projects over HTTP', async () => {
  const created = await post('/projects/create', { name: 'http-proj', language: 'cpp' });
  assert.equal(created.code, 200);
  const id = created.body.id as string;
  assert.ok(created.body.files['main.cpp'].includes('std::cout'));
  assert.equal((await post('/projects/open', { id })).body.name, 'http-proj');
  assert.equal((await post('/projects/save', { id, files: { 'main.cpp': 'int main(){return 0;}\n', 'src/util.h': '#pragma once\n' } })).code, 200);
  const list = await post('/projects/list', { q: 'http-' });
  assert.equal(list.body.projects[0].id, id);
  assert.equal(list.body.projects[0].fileCount, 2);
  const saved = await post('/projects/open', { id });
  assert.deepEqual(saved.body.dirs, ['src']);
  assert.equal((await post('/projects/rename', { id, name: 'renamed' })).body.name, 'renamed');
  assert.equal((await post('/projects/save', { id, files: { '../escape.py': 'x' } })).code, 400);
  assert.equal((await post('/projects/open', { id: 'missing' })).code, 404);
  assert.equal((await post('/projects/delete', { id })).code, 200);
  assert.equal((await post('/projects/open', { id })).code, 404);
});

test('interactive terminal over HTTP', async () => {
  const started = await post('/term/start', { language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'name = input("who? ")\nprint("hi " + name)\n' }] });
  assert.equal(started.code, 200);
  const id = started.body.id as string;
  let seen: any[] = [];
  const poll = async (pred: (e: any[]) => boolean) => {
    for (let i = 0; i < 200; i++) {
      const p = await post('/term/poll', { id, after: seen.length });
      assert.equal(p.code, 200);
      seen = seen.concat(p.body.events);
      if (pred(seen)) return true;
      await sleep(100);
    }
    return false;
  };
  const text = () => seen.filter(e => e.kind === 'stdout').map(e => e.text).join('');
  assert.ok(await poll(s => text().includes('who? ')), JSON.stringify(seen));
  assert.equal((await post('/term/input', { id, data: 'ada\n' })).code, 200);
  assert.ok(await poll(s => s.some(e => e.kind === 'exit')), JSON.stringify(seen));
  const exit = seen.find(e => e.kind === 'exit');
  assert.equal(exit.code, 0);
  assert.equal(exit.reason, 'exited');
  assert.equal(text(), 'who? hi ada\n');
  assert.equal((await post('/term/input', { id, data: 'late\n' })).code, 400);
  assert.equal((await post('/term/poll', { id: 'missing', after: 0 })).code, 404);
  assert.equal((await post('/term/start', { language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: '1' }], timeout: 1 })).code, 400);
});
