import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { debug } from './debug.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const dbgContainers = () => sh('docker', ['ps', '-a', '--filter', 'name=uncode-dbg-', '--format', '{{.Names}}']).trim().split('\n').filter(Boolean);
type Seen = { n: number; log: any[] };
const seen = (): Seen => ({ n: 0, log: [] });
async function start(body: any) {
  const [code, out] = await debug('start', body);
  assert.equal(code, 200, JSON.stringify(out));
  return (out as any).id as string;
}
async function nextEvent(id: string, s: Seen, match: (e: any) => boolean, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const [, r] = await debug('poll', { id, after: s.n }) as [number, any];
    if (r.error) throw new Error('poll error: ' + r.error);
    for (const e of r.events) {
      s.n++; s.log.push(e);
      if (match(e)) return e;
      if (e.event === 'closed' && !match({ event: 'closed' })) throw new Error('session closed unexpectedly: ' + JSON.stringify(s.log.slice(-3)));
    }
    await sleep(60);
  }
  throw new Error('timed out waiting for event: ' + JSON.stringify(s.log.slice(-4)));
}
const nextStop = (id: string, s: Seen, ms?: number) => nextEvent(id, s, e => e.event === 'stopped', ms);
const nextExit = (id: string, s: Seen, ms?: number) => nextEvent(id, s, e => e.event === 'exit', ms);
async function untilClosed(id: string) {
  for (let i = 0; i < 150; i++) {
    const [, r] = await debug('poll', { id, after: 0 }) as [number, any];
    if (r.error || r.events?.some((e: any) => e.event === 'closed')) return;
    await sleep(100);
  }
  throw new Error('session did not close');
}
const text = (s: Seen, event: string) => s.log.filter(e => e.event === event).map(e => e.text).join('');

test('debugger settings and compiler options are validated on start', async () => {
  const files = [{ name: 'main.js', content: 'console.log(1);\n' }];
  const base = { language: 'javascript', entry: 'main.js', files };
  for (const [extra, message] of [
    [{ stopOnEntry: 'yes' }, 'Invalid stop-on-entry setting'],
    [{ idleTimeoutSeconds: 4 }, 'Idle timeout must be 5 to 600 seconds'],
    [{ idleTimeoutSeconds: 601 }, 'Idle timeout must be 5 to 600 seconds'],
    [{ maxDurationSeconds: 9 }, 'Session limit must be 10 to 3600 seconds'],
    [{ maxDurationSeconds: 3601 }, 'Session limit must be 10 to 3600 seconds'],
    [{ options: { standard: 'c17' } }, 'Unsupported standard "c17" for javascript'],
    [{ options: { optimization: 'O2' } }, 'Unsupported optimization "O2" for javascript'],
    [{ options: 'fast' }, 'Invalid compiler options'],
  ] as [any, string][]) {
    const [code, out] = await debug('start', { ...base, ...extra });
    assert.equal(code, 400, JSON.stringify(out));
    assert.equal((out as any).error, message);
  }
  const [code, out] = await debug('start', { language: 'c', entry: 'main.c', files: [{ name: 'main.c', content: 'int main(void){return 0;}\n' }], options: { optimization: 'O9' } });
  assert.equal(code, 400);
  assert.match((out as any).error, /Unsupported optimization/);
});

test('c: stop on entry pauses at main and continues to exit', async () => {
  const entry = 'main.c';
  const src = '#include <stdio.h>\n\nint main(void) {\n    int x = 1;\n    printf("%d\\n", x);\n    return 0;\n}\n';
  const id = await start({ language: 'c', entry, files: [{ name: entry, content: src }], stopOnEntry: true, watches: ['x'] });
  const s = seen();
  const e = await nextStop(id, s);
  assert.equal(e.reason, 'entry');
  assert.equal(e.stack[0].name, 'main');
  assert.equal(e.stack[0].file, entry);
  assert.equal(e.stack[0].line, 4);
  await debug('cmd', { id, cmd: 'continue' });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(text(s, 'stdout'), '1\n');
  await untilClosed(id);
});

test('cpp: debug build honours the project C++ standard option', async () => {
  const entry = 'main.cpp';
  const src = '#include <iostream>\nint main() {\n  std::cout << __cplusplus << "\\n";\n  return 0;\n}\n';
  const id = await start({ language: 'cpp', entry, files: [{ name: entry, content: src }], options: { standard: 'c++20', warnings: 'extra' }, breakpoints: { [entry]: [3] } });
  const s = seen();
  const e = await nextStop(id, s);
  assert.equal(e.reason, 'breakpoint');
  assert.equal(e.stack[0].line, 3);
  await debug('cmd', { id, cmd: 'continue' });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(text(s, 'stdout'), '202002\n');
  await untilClosed(id);
});

test('python: stop on entry pauses at the first statement', async () => {
  const entry = 'main.py';
  const src = 'first = 1\nsecond = first + 1\nprint(second)\n';
  const id = await start({ language: 'python', entry, files: [{ name: entry, content: src }], stopOnEntry: true });
  const s = seen();
  const e = await nextStop(id, s);
  assert.equal(e.reason, 'entry');
  assert.equal(e.stack[0].file, entry);
  assert.equal(e.stack[0].line, 1);
  await debug('cmd', { id, cmd: 'continue' });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(text(s, 'stdout'), '2\n');
  await untilClosed(id);
});

test('javascript: stop on entry pauses before the first statement', async () => {
  const entry = 'main.js';
  const src = 'const first = 1;\nconst second = first + 1;\nconsole.log(second);\n';
  const id = await start({ language: 'javascript', entry, files: [{ name: entry, content: src }], stopOnEntry: true, watches: ['first'] });
  const s = seen();
  const e = await nextStop(id, s);
  assert.equal(e.reason, 'entry');
  assert.equal(e.stack[0].file, entry);
  assert.equal(e.stack[0].line, 1);
  await debug('cmd', { id, cmd: 'continue' });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(text(s, 'stdout'), '2\n');
  await untilClosed(id);
});

test('java: stop on entry pauses at the first line of main', async () => {
  const entry = 'Main.java';
  const src = 'public class Main {\n  public static void main(String[] args) {\n    int x = 1;\n    System.out.println(x);\n  }\n}\n';
  const id = await start({ language: 'java', entry, files: [{ name: entry, content: src }], stopOnEntry: true });
  const s = seen();
  const e = await nextStop(id, s);
  assert.equal(e.reason, 'entry');
  assert.equal(e.stack[0].file, entry);
  assert.equal(e.stack[0].line, 3);
  await debug('cmd', { id, cmd: 'continue' });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(text(s, 'stdout'), '1\n');
  await untilClosed(id);
});

test('debug sessions end after the configured idle timeout and maximum duration', async () => {
  const entry = 'main.js';
  const src = 'setInterval(() => {}, 1000);\n';
  // Idle timeout: stop polling after start so the session is considered idle.
  const idleId = await start({ language: 'javascript', entry, files: [{ name: entry, content: src }], idleTimeoutSeconds: 5 });
  await sleep(3000);
  const [, early] = await debug('poll', { id: idleId, after: 0 }) as [number, any];
  assert.ok(!early.error, 'session should still be alive before the idle timeout');
  // Stop polling for longer than the timeout: polling counts as activity, so the idle timer can only fire while quiet.
  await sleep(7000);
  let closedIdle = false;
  for (let i = 0; i < 20 && !closedIdle; i++) {
    const [, r] = await debug('poll', { id: idleId, after: 0 }) as [number, any];
    if (r.error || r.events?.some((e: any) => e.event === 'closed')) closedIdle = true;
    else await sleep(150);
  }
  assert.ok(closedIdle, 'idle session was not closed');
  await untilClosed(idleId);

  // Maximum duration: keep polling (so it never idles) and let the hard limit kill the container.
  const maxId = await start({ language: 'javascript', entry, files: [{ name: entry, content: src }], maxDurationSeconds: 10, idleTimeoutSeconds: 600 });
  const s = seen();
  const began = Date.now();
  await nextEvent(maxId, s, e => e.event === 'closed', 25_000);
  const elapsed = Date.now() - began;
  assert.ok(elapsed >= 8000, `session ended too early (${elapsed} ms)`);
  await untilClosed(maxId);
  assert.deepEqual(dbgContainers(), []);
});
