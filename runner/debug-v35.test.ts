import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { debug } from './debug.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const dbgContainers = () => sh('docker', ['ps', '-a', '--filter', 'name=uncode-dbg-', '--format', '{{.Names}}']).trim().split('\n').filter(Boolean);
async function waitFor<T>(fn: () => T | Promise<T>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await sleep(100);
  }
}
type Seen = { n: number; log: any[] };
const seen = (): Seen => ({ n: 0, log: [] });
async function start(body: any) {
  const [code, out] = await debug('start', body);
  assert.equal(code, 200, JSON.stringify(out));
  return (out as any).id as string;
}
async function nextEvent(id: string, s: Seen, match: (e: any) => boolean, ms = 25_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const [, r] = await debug('poll', { id, after: s.n }) as [number, any];
    if (r.error) throw new Error('poll error: ' + r.error);
    for (const e of r.events) {
      s.n++; s.log.push(e);
      if (match(e)) return e;
      if (e.event === 'closed') throw new Error('session closed unexpectedly: ' + JSON.stringify(s.log.slice(-3)));
    }
    await sleep(80);
  }
  throw new Error('timed out waiting for event: ' + JSON.stringify(s.log.slice(-4)));
}
const nextStop = (id: string, s: Seen, ms?: number) => nextEvent(id, s, e => e.event === 'stopped', ms);
const nextExit = (id: string, s: Seen, ms?: number) => nextEvent(id, s, e => e.event === 'exit', ms);
async function untilClosed(id: string) {
  for (let i = 0; i < 100; i++) {
    const [, r] = await debug('poll', { id, after: 0 }) as [number, any];
    if (r.error || r.events?.some((e: any) => e.event === 'closed')) return;
    await sleep(100);
  }
  throw new Error('session did not close');
}
const text = (s: Seen, event: string) => s.log.filter(e => e.event === event).map(e => e.text).join('');
const v = (obj: any, name: string) => (obj.vars || obj.children || []).find((x: any) => x.name === name);
const w = (stop: any, name: string) => stop.watches.find((x: any) => x.name === name);

test('cpp: locals, globals, arrays, pointers, references, std::vector, watches and step into/over/out', async () => {
  const entry = 'main.cpp';
  const lines = [
    '#include <iostream>',           // 1
    '#include <vector>',             // 2
    'int g = 7;',                    // 3
    'int add(int a, int b) {',       // 4
    '  int total = a + b;',          // 5
    '  return total;',               // 6
    '}',                             // 7
    'int main() {',                  // 8
    '  int x = 10, n = 5;',          // 9
    '  int arr[3] = {1, 2, 3};',     // 10
    '  int *p = &x;',                // 11
    '  int &r = x;',                 // 12
    '  std::vector<int> v = {4, 5, 6};', // 13
    '  int sum = add(x, n);',        // 14
    '  std::cout << sum << " " << v[1] << " " << g << " " << r << std::endl;', // 15
    '  return 0;',                   // 16
    '}',                             // 17
    '',
  ];
  const bps = { [entry]: [14] };
  const watches = ['*p', 'g', 'arr[2]', 'r', 'v[1]', 'x + n'];
  const id = await start({ language: 'cpp', entry, files: [{ name: entry, content: lines.join('\n') }], breakpoints: bps, watches });
  const s = seen();
  let e = await nextStop(id, s);
  assert.equal(e.reason, 'breakpoint');
  assert.equal(e.stack[0].name, 'main');
  assert.equal(e.stack[0].line, 14);
  assert.equal(v(e.stack[0], 'x').value, '10');
  assert.equal(v(e.stack[0], 'n').value, '5');
  assert.deepEqual(v(e.stack[0], 'arr').children.map((k: any) => [k.name, k.value]), [['0', '1'], ['1', '2'], ['2', '3']]);
  assert.deepEqual(v(e.stack[0], 'p').children.map((k: any) => [k.name, k.value]), [['*p', '10']]);
  assert.equal(v(e.stack[0], 'r').type, 'int');
  assert.equal(v(e.stack[0], 'r').value, '10');
  const vec = v(e.stack[0], 'v');
  assert.match(vec.type, /std::vector/);
  assert.match(vec.value, /std::vector of length 3/);
  assert.deepEqual(vec.children.map((k: any) => [k.name, k.value]), [['[0]', '4'], ['[1]', '5'], ['[2]', '6']]);
  assert.equal(v(e.stack[0], 'g').value, '7');
  assert.equal(v(e.stack[0], 'g').scope, 'global');
  assert.deepEqual(e.watches.map((x: any) => [x.name, x.value]), [['*p', '10'], ['g', '7'], ['arr[2]', '3'], ['r', '10'], ['v[1]', '5'], ['x + n', '15']]);

  await debug('cmd', { id, cmd: 'step', breakpoints: bps, watches });
  e = await nextStop(id, s);
  assert.equal(e.stack[0].name, 'add');
  assert.ok([4, 5].includes(e.stack[0].line), `line ${e.stack[0].line}`);
  assert.deepEqual(e.stack.slice(0, 2).map((f: any) => `${f.name}:${f.file}`), ['add:main.cpp', 'main:main.cpp']);
  if (e.stack[0].line === 4) {
    await debug('cmd', { id, cmd: 'next', breakpoints: bps, watches });
    e = await nextStop(id, s);
  }
  assert.equal(e.stack[0].line, 5);
  assert.equal(v(e.stack[0], 'a').value, '10');
  assert.equal(v(e.stack[0], 'b').value, '5');

  await debug('cmd', { id, cmd: 'next', breakpoints: bps, watches });
  e = await nextStop(id, s);
  assert.equal(e.stack[0].name, 'add');
  assert.equal(e.stack[0].line, 6);
  assert.equal(v(e.stack[0], 'total').value, '15');

  // GDB finish stops at the call site in main; one more step completes the assignment.
  await debug('cmd', { id, cmd: 'out', breakpoints: bps, watches });
  e = await nextStop(id, s);
  assert.equal(e.stack[0].name, 'main');
  assert.equal(e.stack[0].line, 14);
  await debug('cmd', { id, cmd: 'next', breakpoints: bps, watches });
  e = await nextStop(id, s);
  assert.equal(e.stack[0].line, 15);
  assert.equal(v(e.stack[0], 'sum').value, '15');

  await debug('cmd', { id, cmd: 'continue', breakpoints: bps, watches });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(text(s, 'stdout'), '15 5 7 10\n');
  await untilClosed(id);
});

test('cpp: nested multi-file project breakpoints and stack paths', async () => {
  const mainCpp = ['#include <cstdio>', 'int add(int a, int b);', 'int main() {', '  int total = add(3, 4);', '  printf("%d\\n", total);', '  return 0;', '}', ''].join('\n');
  const helperCpp = ['int add(int a, int b) {', '  int s = a + b;', '  return s;', '}', ''].join('\n');
  const bps = { 'src/helper.cpp': [2], '../escape.cpp': [1] };
  const id = await start({ language: 'cpp', entry: 'src/main.cpp', files: [{ name: 'src/main.cpp', content: mainCpp }, { name: 'src/helper.cpp', content: helperCpp }], breakpoints: bps, watches: ['a + b'] });
  const s = seen();
  let e = await nextStop(id, s);
  assert.equal(e.reason, 'breakpoint');
  assert.deepEqual({ name: e.stack[0].name, file: e.stack[0].file, line: e.stack[0].line }, { name: 'add', file: 'src/helper.cpp', line: 2 });
  assert.equal(v(e.stack[0], 'a').value, '3');
  assert.equal(v(e.stack[0], 'b').value, '4');
  assert.deepEqual({ name: e.stack[1].name, file: e.stack[1].file, line: e.stack[1].line }, { name: 'main', file: 'src/main.cpp', line: 4 });
  assert.equal(w(e, 'a + b').value, '7');

  await debug('cmd', { id, cmd: 'next', breakpoints: bps, watches: ['a + b'] });
  e = await nextStop(id, s);
  assert.equal(e.stack[0].line, 3);
  assert.equal(v(e.stack[0], 's').value, '7');
  await debug('cmd', { id, cmd: 'continue', breakpoints: bps, watches: [] });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(text(s, 'stdout'), '7\n');
});

test('cpp: runtime errors stop on SIGSEGV and SIGABRT with inspection', async () => {
  {
    const entry = 'main.cpp';
    const content = ['#include <cstdio>', 'int main() {', '  int *p = nullptr;', '  printf("before\\n");', '  *p = 1;', '  return 0;', '}', ''].join('\n');
    const id = await start({ language: 'cpp', entry, files: [{ name: entry, content }], breakpoints: {}, watches: ['*p'] });
    const s = seen();
    const hit = await nextStop(id, s);
    assert.equal(hit.reason, 'signal SIGSEGV');
    assert.equal(hit.stack[0].name, 'main');
    assert.equal(hit.stack[0].file, entry);
    assert.equal(hit.stack[0].line, 5);
    assert.match(hit.watches[0].value, /Cannot access memory|address/i);
    await debug('cmd', { id, cmd: 'continue', breakpoints: {}, watches: [] });
    assert.equal((await nextExit(id, s)).code, 139);
    assert.equal(text(s, 'stdout'), 'before\n');
  }
  {
    const entry = 'main.cpp';
    const content = [
      '#include <stdexcept>',       // 1
      'void fail() {',               // 2
      '  throw std::runtime_error("boom");', // 3
      '}',                           // 4
      'int main() {',                // 5
      '  fail();',                   // 6
      '  return 0;',                 // 7
      '}',                           // 8
      '',
    ].join('\n');
    const id = await start({ language: 'cpp', entry, files: [{ name: entry, content }], breakpoints: {}, watches: [] });
    const s = seen();
    const hit = await nextStop(id, s);
    assert.equal(hit.reason, 'signal SIGABRT');
    const frames = hit.stack.map((f: any) => `${f.name}@${f.file}:${f.line}`);
    assert.ok(frames.some((f: string) => f.startsWith('fail@main.cpp:')), frames.join(', '));
    assert.ok(frames.some((f: string) => f.startsWith('main@main.cpp:')), frames.join(', '));
    assert.match(text(s, 'stderr'), /std::runtime_error|terminate called/);
    await debug('cmd', { id, cmd: 'continue', breakpoints: {}, watches: [] });
    assert.equal((await nextExit(id, s)).code, 134);
  }
});

test('cpp: pause a running loop, continue hits a breakpoint, stop cleans up', async () => {
  const entry = 'main.cpp';
  const content = ['int main() {', '  volatile long i = 0;', '  while (true) {', '    i++;', '  }', '  return 0;', '}', ''].join('\n');
  const id = await start({ language: 'cpp', entry, files: [{ name: entry, content }], breakpoints: {}, watches: ['i'] });
  const s = seen();
  await sleep(900);
  await debug('cmd', { id, cmd: 'pause' });
  let e = await nextStop(id, s, 6000);
  assert.equal(e.reason, 'paused');
  assert.equal(e.stack[0].name, 'main');
  assert.ok([3, 4].includes(e.stack[0].line), `line ${e.stack[0].line}`);
  assert.match(w(e, 'i').value, /^\d+$/);
  await debug('cmd', { id, cmd: 'continue', breakpoints: { [entry]: [4] }, watches: ['i'] });
  e = await nextStop(id, s, 6000);
  assert.equal(e.reason, 'breakpoint');
  assert.equal(e.stack[0].line, 4);
  await debug('stop', { id });
  await untilClosed(id);
  await waitFor(() => dbgContainers().length === 0);
});

const jsScopeProgram = [
  'function compute(a) {',                                        // 1
  '  const list = [1, 2, 3];',                                    // 2
  '  const info = { name: "dev", ok: true, nested: { deep: 9 } };', // 3
  '  const x = a + list[1];',                                     // 4
  '  return x;',                                                  // 5
  '}',                                                            // 6
  'function once(mult) {',                                        // 7
  '  const scale = mult;',                                        // 8
  '  function inner(step) {',                                     // 9
  '    const next = scale * step;',                               // 10
  '    return next;',                                             // 11
  '  }',                                                          // 12
  '  return inner(4);',                                           // 13
  '}',                                                            // 14
  'const computed = compute(10);',                                // 15
  'const scaled = once(3);',                                      // 16
  'console.log(computed, scaled);',                               // 17
  '',
].join('\n');

test('javascript: locals, scopes, objects, arrays and watches', async () => {
  const entry = 'main.js';
  const bps = { [entry]: [4, 10] };
  const watches = ['a + 1', 'list[1]', 'bogus', 'scale * 2'];
  const id = await start({ language: 'javascript', entry, files: [{ name: entry, content: jsScopeProgram }], breakpoints: bps, watches });
  const s = seen();
  let e = await nextStop(id, s);
  assert.equal(e.reason, 'breakpoint');
  assert.deepEqual({ name: e.stack[0].name, file: e.stack[0].file, line: e.stack[0].line }, { name: 'compute', file: entry, line: 4 });
  assert.equal(v(e.stack[0], 'a').value, '10');
  const list = v(e.stack[0], 'list');
  assert.equal(list.type, 'array');
  assert.deepEqual(list.children.map((k: any) => [k.name, k.value]), [['0', '1'], ['1', '2'], ['2', '3']]);
  const info = v(e.stack[0], 'info');
  assert.equal(info.type, 'object');
  assert.deepEqual(info.children.map((k: any) => k.name), ['name', 'ok', 'nested']);
  assert.equal(v(info, 'name').value, '"dev"');
  assert.equal(v(info, 'ok').value, 'true');
  assert.equal(v(v(info, 'nested'), 'deep').value, '9');
  assert.equal(w(e, 'a + 1').value, '11');
  assert.equal(w(e, 'list[1]').value, '2');
  assert.match(w(e, 'bogus').value, /ReferenceError/);
  assert.match(w(e, 'scale * 2').value, /ReferenceError/);

  // Re-evaluating the watches on demand re-emits the current stop.
  await debug('cmd', { id, cmd: 'evaluate', breakpoints: bps, watches });
  e = await nextStop(id, s);
  assert.equal(e.stack[0].line, 4);
  assert.equal(w(e, 'list[1]').value, '2');

  await debug('cmd', { id, cmd: 'continue', breakpoints: bps, watches });
  e = await nextStop(id, s);
  assert.equal(e.reason, 'breakpoint');
  assert.deepEqual({ name: e.stack[0].name, file: e.stack[0].file, line: e.stack[0].line }, { name: 'inner', file: entry, line: 10 });
  assert.equal(v(e.stack[0], 'step').value, '4');
  assert.equal(v(e.stack[0], 'step').scope, 'local');
  const scale = v(e.stack[0], 'scale');
  assert.equal(scale.value, '3');
  assert.equal(scale.scope, 'closure');
  assert.deepEqual({ name: e.stack[1].name, line: e.stack[1].line }, { name: 'once', line: 13 });
  assert.equal(v(e.stack[1], 'mult').value, '3');
  assert.ok(e.stack.slice(1).some((f: any) => f.file === entry && f.line === 16), JSON.stringify(e.stack.map((f: any) => `${f.name}:${f.line}`)));
  assert.equal(w(e, 'scale * 2').value, '6');
  assert.match(w(e, 'a + 1').value, /ReferenceError/);

  await debug('cmd', { id, cmd: 'continue', breakpoints: bps, watches });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(text(s, 'stdout'), '12 12\n');
});

test('javascript: step into, step over and step out with call stack', async () => {
  const entry = 'main.js';
  const content = [
    'function add(a, b) {',
    '  const total = a + b;',
    '  return total;',
    '}',
    'function main() {',
    '  const x = 10;',
    '  const y = add(x, 5);',
    '  console.log(y);',
    '}',
    'main();',
    '',
  ].join('\n');
  const bps = { [entry]: [7] };
  const watches = ['x'];
  const id = await start({ language: 'javascript', entry, files: [{ name: entry, content }], breakpoints: bps, watches });
  const s = seen();
  let e = await nextStop(id, s);
  assert.deepEqual({ name: e.stack[0].name, line: e.stack[0].line }, { name: 'main', line: 7 });
  assert.equal(v(e.stack[0], 'x').value, '10');
  assert.equal(w(e, 'x').value, '10');

  await debug('cmd', { id, cmd: 'step', breakpoints: bps, watches });
  e = await nextStop(id, s);
  assert.equal(e.reason, 'step');
  assert.deepEqual(e.stack.slice(0, 2).map((f: any) => `${f.name}:${f.line}`), ['add:2', 'main:7']);
  assert.equal(v(e.stack[0], 'a').value, '10');
  assert.equal(v(e.stack[0], 'b').value, '5');
  assert.match(w(e, 'x').value, /ReferenceError/);

  await debug('cmd', { id, cmd: 'next', breakpoints: bps, watches });
  e = await nextStop(id, s);
  assert.deepEqual({ name: e.stack[0].name, line: e.stack[0].line }, { name: 'add', line: 3 });
  assert.equal(v(e.stack[0], 'total').value, '15');

  await debug('cmd', { id, cmd: 'out', breakpoints: bps, watches });
  e = await nextStop(id, s);
  assert.equal(e.stack[0].name, 'main');
  assert.ok([7, 8].includes(e.stack[0].line), `line ${e.stack[0].line}`);
  if (e.stack[0].line === 7) {
    await debug('cmd', { id, cmd: 'next', breakpoints: bps, watches });
    e = await nextStop(id, s);
  }
  assert.equal(e.stack[0].line, 8);
  assert.equal(v(e.stack[0], 'y').value, '15');

  await debug('cmd', { id, cmd: 'continue', breakpoints: bps, watches });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(text(s, 'stdout'), '15\n');
});

test('javascript: exception breakpoints for uncaught, all and none', async () => {
  const entry = 'main.js';
  const uncaught = [
    'function fail() {',
    '  throw new TypeError("bad");',
    '}',
    'function handled() {',
    '  try {',
    '    throw new Error("ignored");',
    '  } catch (e) {',
    '    console.log("caught " + e.message);',
    '  }',
    '}',
    'handled();',
    'fail();',
    '',
  ].join('\n');
  const handledOnly = [
    'try {',
    '  throw new Error("caught-one");',
    '} catch (e) {',
    '  console.log("handled " + e.message);',
    '}',
    'console.log("done");',
    '',
  ].join('\n');
  {
    // uncaught: the handled error is skipped, the uncaught one pauses.
    const id = await start({ language: 'javascript', entry, files: [{ name: entry, content: uncaught }], breakpoints: {}, watches: [], exceptionPause: 'uncaught' });
    const s = seen();
    const hit = await nextStop(id, s);
    assert.equal(hit.reason, 'exception: TypeError: bad');
    assert.equal(hit.stack[0].file, entry);
    assert.equal(hit.stack[0].line, 2);
    assert.ok(hit.stack.some((f: any) => f.file === entry && f.line === 12), JSON.stringify(hit.stack));
    assert.equal(text(s, 'stdout'), 'caught ignored\n');
    await debug('cmd', { id, cmd: 'continue', breakpoints: {}, watches: [], exceptionPause: 'uncaught' });
    assert.equal((await nextExit(id, s)).code, 1);
    assert.match(text(s, 'stderr'), /TypeError: bad/);
  }
  {
    // all: a caught exception pauses too.
    const id = await start({ language: 'javascript', entry, files: [{ name: entry, content: handledOnly }], breakpoints: {}, watches: [], exceptionPause: 'all' });
    const s = seen();
    const hit = await nextStop(id, s);
    assert.equal(hit.reason, 'exception: Error: caught-one');
    assert.equal(hit.stack[0].file, entry);
    assert.equal(hit.stack[0].line, 2);
    assert.equal(text(s, 'stdout'), '');
    await debug('cmd', { id, cmd: 'continue', breakpoints: {}, watches: [], exceptionPause: 'all' });
    assert.equal((await nextExit(id, s)).code, 0);
    assert.equal(text(s, 'stdout'), 'handled caught-one\ndone\n');
  }
  {
    // uncaught mode lets a caught exception run through without pausing.
    const id = await start({ language: 'javascript', entry, files: [{ name: entry, content: handledOnly }], breakpoints: {}, watches: [], exceptionPause: 'uncaught' });
    const s = seen();
    assert.equal((await nextExit(id, s)).code, 0);
    assert.equal(s.log.filter(e => e.event === 'stopped').length, 0);
    assert.equal(text(s, 'stdout'), 'handled caught-one\ndone\n');
  }
  {
    // none: even an uncaught exception does not pause.
    const id = await start({ language: 'javascript', entry, files: [{ name: entry, content: uncaught }], breakpoints: {}, watches: [], exceptionPause: 'none' });
    const s = seen();
    assert.equal((await nextExit(id, s)).code, 1);
    assert.equal(s.log.filter(e => e.event === 'stopped').length, 0);
    assert.match(text(s, 'stderr'), /TypeError: bad/);
    assert.equal(text(s, 'stdout'), 'caught ignored\n');
  }
});

test('javascript: pause during a loop, continue hits a breakpoint, stop terminates the session', async () => {
  const entry = 'main.js';
  const content = 'function spin() {\n  let i = 0;\n  while (true) {\n    i += 1;\n  }\n}\nspin();\n';
  const id = await start({ language: 'javascript', entry, files: [{ name: entry, content }], breakpoints: {}, watches: ['i'] });
  const s = seen();
  await sleep(700);
  await debug('cmd', { id, cmd: 'pause', watches: ['i'] });
  let e = await nextStop(id, s, 8000);
  assert.equal(e.reason, 'paused');
  assert.equal(e.stack[0].file, entry);
  assert.equal(e.stack[0].name, 'spin');
  assert.ok([3, 4].includes(e.stack[0].line), `line ${e.stack[0].line}`);
  const i = v(e.stack[0], 'i');
  assert.equal(i.type, 'number');
  assert.ok(Number(i.value) > 0, `i=${i.value}`);
  assert.ok(Number(w(e, 'i').value) > 0, `watch=${w(e, 'i').value}`);

  await debug('cmd', { id, cmd: 'continue', breakpoints: { [entry]: [4] }, watches: ['i'] });
  e = await nextStop(id, s, 8000);
  assert.equal(e.reason, 'breakpoint');
  assert.equal(e.stack[0].name, 'spin');
  assert.equal(e.stack[0].line, 4);

  await debug('stop', { id });
  await untilClosed(id);
  await waitFor(() => dbgContainers().length === 0);
});

test('javascript: nested require breakpoints and stack paths', async () => {
  const mainJs = 'const lib = require("./src/lib.js");\nconst out = lib.double(21);\nconsole.log(out);\n';
  const libJs = ['function double(n) {', '  const r = n * 2;', '  return r;', '}', 'module.exports = { double };', ''].join('\n');
  const bps = { 'src/lib.js': [2] };
  const watches = ['n * 2'];
  const id = await start({ language: 'javascript', entry: 'main.js', files: [{ name: 'main.js', content: mainJs }, { name: 'src/lib.js', content: libJs }], breakpoints: bps, watches });
  const s = seen();
  let e = await nextStop(id, s);
  assert.equal(e.reason, 'breakpoint');
  assert.deepEqual({ name: e.stack[0].name, file: e.stack[0].file, line: e.stack[0].line }, { name: 'double', file: 'src/lib.js', line: 2 });
  assert.equal(v(e.stack[0], 'n').value, '21');
  assert.ok(e.stack.slice(1).some((f: any) => f.file === 'main.js' && f.line === 2), JSON.stringify(e.stack.map((f: any) => `${f.name}@${f.file}:${f.line}`)));
  assert.equal(w(e, 'n * 2').value, '42');

  await debug('cmd', { id, cmd: 'next', breakpoints: bps, watches });
  e = await nextStop(id, s);
  assert.equal(e.stack[0].line, 3);
  assert.equal(v(e.stack[0], 'r').value, '42');
  await debug('cmd', { id, cmd: 'continue', breakpoints: bps, watches: [] });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(text(s, 'stdout'), '42\n');
});

test('javascript: the inspector listens on container loopback only and no port is published', async () => {
  const entry = 'main.js';
  const content = 'function check() {\n  const secret = 123;\n  return secret;\n}\nconsole.log(check());\n';
  const bps = { [entry]: [3] };
  const id = await start({ language: 'javascript', entry, files: [{ name: entry, content }], breakpoints: bps, watches: ['secret'] });
  const s = seen();
  try {
    const stop = await nextStop(id, s);
    assert.equal(stop.stack[0].line, 3);
    const name = await waitFor(() => dbgContainers()[0]);
    const c = JSON.parse(sh('docker', ['inspect', name]))[0];
    assert.equal(c.HostConfig.NetworkMode, 'none');
    assert.equal(Object.keys(c.HostConfig.PortBindings || {}).length, 0);
    assert.equal(Object.keys(c.NetworkSettings.Ports || {}).length, 0);
    assert.equal(Object.keys(c.Config.ExposedPorts || {}).length, 0);
    assert.equal(sh('docker', ['port', name]).trim(), '');
    const tcp = sh('docker', ['exec', name, 'cat', '/proc/net/tcp']);
    const listeners = tcp.split('\n').slice(1).map(l => l.trim().split(/\s+/)).filter(cols => cols[3] === '0A');
    assert.ok(listeners.length > 0, tcp);
    const port = ':' + (9229).toString(16).toUpperCase().padStart(4, '0');
    const inspector = listeners.filter(cols => cols[1].endsWith(port));
    assert.ok(inspector.length > 0, 'inspector is not listening inside the container: ' + tcp);
    assert.ok(inspector.every(cols => cols[1] === '0100007F' + port), 'inspector must bind 127.0.0.1 only: ' + tcp);
    await assert.rejects(fetch('http://127.0.0.1:9229/json/list', { signal: AbortSignal.timeout(3000) }), 'inspector port must not be reachable from the host');
  } finally {
    await debug('cmd', { id, cmd: 'continue', breakpoints: bps, watches: ['secret'] });
  }
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(text(s, 'stdout'), '123\n');
  await untilClosed(id);
  await waitFor(() => dbgContainers().length === 0);
});

test('mixed languages: concurrent cpp, javascript and python sessions stay separate and respect the cap', async () => {
  const cppId = await start({ language: 'cpp', entry: 'main.cpp', files: [{ name: 'main.cpp', content: 'int main() {\n  int a = 11;\n  return a - 11;\n}\n' }], breakpoints: { 'main.cpp': [3] }, watches: ['a'] });
  const jsId = await start({ language: 'javascript', entry: 'main.js', files: [{ name: 'main.js', content: 'const b = 22;\nconsole.log(b);\n' }], breakpoints: { 'main.js': [2] }, watches: ['b'] });
  const pyId = await start({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'c = 33\nprint(c)\n' }], breakpoints: { 'main.py': [2] }, watches: ['c'] });
  const sessions = [cppId, jsId, pyId].map(id => ({ id, s: seen() }));
  try {
    const [c1, c2, c3] = await Promise.all(sessions.map(x => nextStop(x.id, x.s)));
    assert.equal(w(c1, 'a').value, '11');
    assert.equal(w(c2, 'b').value, '22');
    assert.equal(w(c3, 'c').value, '33');

    const [capCode, capOut] = await debug('start', { language: 'javascript', entry: 'main.js', files: [{ name: 'main.js', content: '1' }], breakpoints: {}, watches: [] });
    assert.equal(capCode, 429);
    assert.match((capOut as any).error, /Too many debug sessions/);

    // Stopping one session does not affect the others and frees a slot.
    await debug('stop', { id: cppId });
    await untilClosed(cppId);
    const extraId = await start({ language: 'javascript', entry: 'main.js', files: [{ name: 'main.js', content: 'const d = 44;\nconsole.log(d);\n' }], breakpoints: { 'main.js': [2] }, watches: ['d'] });
    const extra = { id: extraId, s: seen() };
    assert.equal(w(await nextStop(extra.id, extra.s), 'd').value, '44');

    // The remaining original sessions continue independently.
    await debug('cmd', { id: jsId, cmd: 'continue', breakpoints: {}, watches: [] });
    await debug('cmd', { id: pyId, cmd: 'continue', breakpoints: {}, watches: [] });
    await debug('cmd', { id: extraId, cmd: 'continue', breakpoints: {}, watches: [] });
    assert.equal((await nextExit(jsId, sessions[1].s)).code, 0);
    assert.equal((await nextExit(pyId, sessions[2].s)).code, 0);
    assert.equal((await nextExit(extraId, extra.s)).code, 0);
    assert.equal(text(sessions[1].s, 'stdout'), '22\n');
    assert.equal(text(sessions[2].s, 'stdout'), '33\n');
    assert.equal(text(extra.s, 'stdout'), '44\n');
  } finally {
    for (const id of [cppId, jsId, pyId]) { try { await debug('stop', { id }); } catch {} }
  }
  await waitFor(() => dbgContainers().length === 0);
});
