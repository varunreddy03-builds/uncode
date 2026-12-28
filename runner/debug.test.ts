import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { debug } from './debug.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function start(body: any) {
  const [code, out] = await debug('start', body);
  assert.equal(code, 200, JSON.stringify(out));
  return (out as any).id as string;
}
async function until(id: string, seen: { n: number; log: any[] }, kind: string, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const [, r] = await debug('poll', { id, after: seen.n }) as [number, any];
    for (const e of r.events) { seen.n++; seen.log.push(e); if (e.event === kind) return e; assert.notEqual(e.event, 'closed', 'session closed unexpectedly'); }
    await sleep(100);
  }
  throw new Error('no ' + kind);
}
async function untilClosed(id: string) {
  for (let i = 0; i < 100; i++) {
    const [, r] = await debug('poll', { id, after: 0 }) as [number, any];
    if (r.error || r.events?.some((e: any) => e.event === 'closed')) return;
    await sleep(100);
  }
  throw new Error('session did not close');
}
const dbgContainers = () => execFileSync('docker', ['ps', '-a', '--filter', 'name=uncode-dbg-', '--format', '{{.Names}}']).toString().trim();

const programs = {
  python: ['main.py', 'def fact(n):\n    if n < 2:\n        return 1\n    return n * fact(n - 1)\nx = [1, 2]\nprint(fact(3))\n', 3],
  c: ['main.c', '#include <stdio.h>\nint g = 5;\nint fact(int n) {\n  if (n < 2)\n    return 1;\n  return n * fact(n - 1);\n}\nint main(void) {\n  int x[2] = {1, 2};\n  printf("%d", fact(3));\n  return 0;\n}\n', 5],
  java: ['Main.java', 'public class Main {\n  static int fact(int n) {\n    if (n < 2)\n      return 1;\n    return n * fact(n - 1);\n  }\n  public static void main(String[] a) {\n    System.out.print(fact(3));\n  }\n}\n', 4],
  cpp: ['main.cpp', '#include <cstdio>\nint fact(int n) {\n  if (n < 2)\n    return 1;\n  return n * fact(n - 1);\n}\nint main() {\n  int x[2] = {1, 2};\n  printf("%d", fact(3));\n  return 0;\n}\n', 4],
  javascript: ['main.js', 'function fact(n) {\n  if (n < 2) {\n    return 1;\n  }\n  return n * fact(n - 1);\n}\nconst x = [1, 2];\nconsole.log(fact(3));\n', 3],
} as const;
for (const [language, [entry, content, line]] of Object.entries(programs)) {
  const launch = async () => start({ language, entry, files: [{ name: entry, content }], breakpoints: { [entry]: [line] }, watches: ['n'] });
  test(`${language}: breakpoint, recursion, watch, step out, exit`, async () => {
    const id = await launch(), seen = { n: 0, log: [] as any[] };
    const hit = await until(id, seen, 'stopped');
    assert.equal(hit.stack[0].line, line);
    assert.equal(hit.stack.filter((f: any) => f.name === 'fact').length, 3);
    assert.equal(hit.watches[0].value, '1');
    await debug('cmd', { id, cmd: 'out' });
    await until(id, seen, 'stopped');
    await debug('cmd', { id, cmd: 'continue' });
    assert.equal((await until(id, seen, 'exit')).code, 0);
  });
  test(`${language}: two sessions stay separate`, async () => {
    const ids = [await launch(), await launch()];
    assert.notEqual(ids[0], ids[1]);
    for (const id of ids) { await until(id, { n: 0, log: [] }, 'stopped'); await debug('stop', { id }); await untilClosed(id); }
  });
}

test('unknown languages cannot start debug sessions', async () => {
  for (const language of ['ruby', 'go']) assert.equal((await debug('start', { language, entry: 'main.js', files: [{ name: 'main.js', content: '1' }] }))[0], 400);
  assert.equal((await debug('poll', { id: 'nope', after: 0 }))[0], 404);
  assert.equal((await debug('cmd', { id: 'nope', cmd: 'continue' }))[0], 404);
});

test('c: step into/over/out with locals, globals, arrays, pointers and watches', async () => {
  const content = [
    '#include <stdio.h>',
    'int g = 7;',
    'int add(int a, int b) {',
    '  int total = a + b;',
    '  return total;',
    '}',
    'int main(void) {',
    '  int x = 10, n = 5;',
    '  int arr[3] = {1, 2, 3};',
    '  int *p = &x;',
    '  int sum = add(x, n);',
    '  printf("%d %d %d %d\\n", sum, g, arr[1], *p);',
    '  return 0;',
    '}',
    '',
  ].join('\n');
  const entry = 'main.c';
  const bps = { [entry]: [11] };
  const watches = ['*p', 'g', 'arr[1]', 'x + n'];
  const id = await start({ language: 'c', entry, files: [{ name: entry, content }], breakpoints: bps, watches });
  const seen = { n: 0, log: [] as any[] };
  let e = await until(id, seen, 'stopped');
  assert.equal(e.reason, 'breakpoint');
  assert.equal(e.stack[0].line, 11);
  assert.equal(e.stack[0].name, 'main');
  const top = (name: string) => e.stack[0].vars.find((v: any) => v.name === name);
  assert.equal(top('x').value, '10');
  assert.equal(top('n').value, '5');
  assert.deepEqual(top('arr').children.map((k: any) => [k.name, k.value]), [['0', '1'], ['1', '2'], ['2', '3']]);
  assert.equal(top('p').children[0].name, '*p');
  assert.equal(top('p').children[0].value, '10');
  assert.equal(top('g').value, '7');
  assert.equal(top('g').scope, 'global');
  assert.deepEqual(e.watches.map((w: any) => [w.name, w.value]), [['*p', '10'], ['g', '7'], ['arr[1]', '2'], ['x + n', '15']]);

  await debug('cmd', { id, cmd: 'step', breakpoints: bps, watches });
  e = await until(id, seen, 'stopped');
  assert.equal(e.stack[0].name, 'add');
  assert.ok([3, 4].includes(e.stack[0].line), `line ${e.stack[0].line}`);
  assert.deepEqual(e.stack.map((f: any) => f.name).slice(0, 2), ['add', 'main']);
  assert.equal(e.stack[0].vars.find((v: any) => v.name === 'a').value, '10');
  assert.equal(e.stack[0].vars.find((v: any) => v.name === 'b').value, '5');

  if (e.stack[0].line === 3) {
    await debug('cmd', { id, cmd: 'next', breakpoints: bps, watches });
    e = await until(id, seen, 'stopped');
  }
  await debug('cmd', { id, cmd: 'next', breakpoints: bps, watches });
  e = await until(id, seen, 'stopped');
  assert.equal(e.stack[0].name, 'add');
  assert.equal(e.stack[0].line, 5);
  assert.equal(e.stack[0].vars.find((v: any) => v.name === 'total').value, '15');

  // GDB finish stops at the call site in main; one more step completes the assignment.
  await debug('cmd', { id, cmd: 'out', breakpoints: bps, watches });
  e = await until(id, seen, 'stopped');
  assert.equal(e.stack[0].name, 'main');
  assert.equal(e.stack[0].line, 11);
  await debug('cmd', { id, cmd: 'next', breakpoints: bps, watches });
  e = await until(id, seen, 'stopped');
  assert.equal(e.stack[0].line, 12);
  assert.equal(e.stack[0].vars.find((v: any) => v.name === 'sum').value, '15');

  await debug('cmd', { id, cmd: 'continue', breakpoints: bps, watches });
  const exit = await until(id, seen, 'exit');
  assert.equal(exit.code, 0);
  assert.match(seen.log.filter((x: any) => x.event === 'stdout').map((x: any) => x.text).join(''), /15 7 2 10/);
});

test('c: stdin works while debugging', async () => {
  const content = '#include <stdio.h>\nint main(void) {\n  int n = 0;\n  scanf("%d", &n);\n  printf("%d\\n", n * 2);\n  return 0;\n}\n';
  const entry = 'main.c';
  const id = await start({ language: 'c', entry, files: [{ name: entry, content }], stdin: '21\n', breakpoints: { [entry]: [4] }, watches: ['n'] });
  const seen = { n: 0, log: [] as any[] };
  let e = await until(id, seen, 'stopped');
  assert.equal(e.stack[0].line, 4);
  assert.equal(e.stack[0].vars.find((v: any) => v.name === 'n').value, '0');
  await debug('cmd', { id, cmd: 'next', breakpoints: { [entry]: [4] }, watches: ['n'] });
  e = await until(id, seen, 'stopped');
  assert.equal(e.stack[0].line, 5);
  assert.equal(e.stack[0].vars.find((v: any) => v.name === 'n').value, '21');
  await debug('cmd', { id, cmd: 'continue', breakpoints: { [entry]: [4] }, watches: ['n'] });
  assert.equal((await until(id, seen, 'exit')).code, 0);
  assert.match(seen.log.filter((x: any) => x.event === 'stdout').map((x: any) => x.text).join(''), /^42\n/);
});

test('c: runtime crash stops on SIGSEGV and exits 139', async () => {
  const content = '#include <stdio.h>\nint main(void) {\n  int *p = NULL;\n  printf("before\\n");\n  *p = 1;\n  return 0;\n}\n';
  const entry = 'main.c';
  const id = await start({ language: 'c', entry, files: [{ name: entry, content }], breakpoints: {}, watches: ['*p'] });
  const seen = { n: 0, log: [] as any[] };
  const hit = await until(id, seen, 'stopped');
  assert.equal(hit.reason, 'signal SIGSEGV');
  assert.equal(hit.stack[0].line, 5);
  assert.match(hit.watches[0].value, /Cannot access memory|address/i);
  await debug('cmd', { id, cmd: 'continue', breakpoints: {}, watches: [] });
  assert.equal((await until(id, seen, 'exit')).code, 139);
  assert.match(seen.log.filter((x: any) => x.event === 'stdout').map((x: any) => x.text).join(''), /before/);
});

test('c: pause stops a running program, continue reaches a breakpoint, stop cleans up', async () => {
  const content = '#include <stdio.h>\nint main(void) {\n  volatile long i = 0;\n  while (1) {\n    i++;\n  }\n  return 0;\n}\n';
  const entry = 'main.c';
  const id = await start({ language: 'c', entry, files: [{ name: entry, content }], breakpoints: {}, watches: ['i'] });
  const seen = { n: 0, log: [] as any[] };
  await sleep(800);
  await debug('cmd', { id, cmd: 'pause' });
  let e = await until(id, seen, 'stopped', 5000);
  assert.equal(e.reason, 'paused');
  assert.equal(e.stack[0].name, 'main');
  assert.equal(e.stack[0].line, 5);
  await debug('cmd', { id, cmd: 'continue', breakpoints: { [entry]: [5] }, watches: [] });
  e = await until(id, seen, 'stopped', 5000);
  assert.equal(e.reason, 'breakpoint');
  assert.equal(e.stack[0].line, 5);
  await debug('stop', { id });
  await untilClosed(id);
  for (let i = 0; i < 50 && dbgContainers(); i++) await sleep(100);
  assert.equal(dbgContainers(), '');
});

test('python: step into/over/out with locals, globals, containers and watches', async () => {
  const content = [
    'GLOBAL = 99',
    'def add(a, b):',
    '    total = a + b',
    '    return total',
    'def main():',
    '    x = 10',
    '    data = [1, 2, 3]',
    '    n = int(input())',
    '    y = add(x, n)',
    '    print(y, GLOBAL)',
    '    return 0',
    'main()',
    '',
  ].join('\n');
  const entry = 'main.py';
  const bps = { [entry]: [9] };
  const watches = ['x + n', 'GLOBAL'];
  const id = await start({ language: 'python', entry, files: [{ name: entry, content }], stdin: '5\n', breakpoints: bps, watches });
  const seen = { n: 0, log: [] as any[] };
  let e = await until(id, seen, 'stopped');
  assert.equal(e.reason, 'breakpoint');
  assert.equal(e.stack[0].line, 9);
  assert.equal(e.stack[0].name, 'main');
  assert.deepEqual(e.stack.map((f: any) => `${f.name}:${f.line}`).slice(0, 2), ['main:9', '<module>:12']);
  const top = (name: string) => e.stack[0].vars.find((v: any) => v.name === name);
  assert.equal(top('x').value, '10');
  assert.equal(top('n').value, '5');
  assert.equal(top('data').type, 'list');
  assert.deepEqual(top('data').children.map((k: any) => k.value), ['1', '2', '3']);
  assert.equal(top('GLOBAL').value, '99');
  assert.equal(top('GLOBAL').scope, 'global');
  assert.deepEqual(e.watches.map((w: any) => [w.name, w.value]), [['x + n', '15'], ['GLOBAL', '99']]);

  await debug('cmd', { id, cmd: 'step', breakpoints: bps, watches });
  e = await until(id, seen, 'stopped');
  assert.equal(e.stack[0].name, 'add');
  assert.equal(e.stack[0].line, 3);
  assert.equal(e.stack[0].vars.find((v: any) => v.name === 'a').value, '10');

  await debug('cmd', { id, cmd: 'next', breakpoints: bps, watches });
  e = await until(id, seen, 'stopped');
  assert.equal(e.stack[0].name, 'add');
  assert.equal(e.stack[0].line, 4);
  assert.equal(e.stack[0].vars.find((v: any) => v.name === 'total').value, '15');

  await debug('cmd', { id, cmd: 'out', breakpoints: bps, watches });
  e = await until(id, seen, 'stopped');
  assert.equal(e.stack[0].name, 'main');
  assert.equal(e.stack[0].line, 10);
  assert.equal(e.stack[0].vars.find((v: any) => v.name === 'y').value, '15');

  await debug('cmd', { id, cmd: 'continue', breakpoints: bps, watches });
  assert.equal((await until(id, seen, 'exit')).code, 0);
  assert.match(seen.log.filter((x: any) => x.event === 'stdout').map((x: any) => x.text).join(''), /15 99\n/);
});

test('python: uncaught exception pauses with a clean traceback', async () => {
  const content = 'def divide(a, b):\n    return a // b\ndef main():\n    vals = [10, 0]\n    return divide(vals[0], vals[1])\nmain()\n';
  const entry = 'main.py';
  const id = await start({ language: 'python', entry, files: [{ name: entry, content }], breakpoints: {}, watches: ['vals', 'a'] });
  const seen = { n: 0, log: [] as any[] };
  const hit = await until(id, seen, 'stopped');
  assert.match(hit.reason, /^exception: ZeroDivisionError/);
  assert.deepEqual(hit.stack.map((f: any) => `${f.name}:${f.line}`), ['divide:2', 'main:5', '<module>:6']);
  assert.deepEqual(hit.stack[0].vars.filter((v: any) => ['a', 'b'].includes(v.name)).map((v: any) => [v.name, v.value]), [['a', '10'], ['b', '0']]);
  assert.match(hit.watches.find((w: any) => w.name === 'vals').value, /NameError/);
  assert.equal(hit.watches.find((w: any) => w.name === 'a').value, '10');
  const stderr = seen.log.filter((x: any) => x.event === 'stderr').map((x: any) => x.text).join('');
  assert.match(stderr, /ZeroDivisionError: division by zero/);
  assert.match(stderr, /File "\/w\/main\.py"/);
  assert.doesNotMatch(stderr, /_pydbg/);
  await debug('cmd', { id, cmd: 'continue', breakpoints: {}, watches: [] });
  assert.equal((await until(id, seen, 'exit')).code, 1);
});

test('python: pause -> continue hits breakpoint, SystemExit code and stdin', async () => {
  const entry = 'main.py';
  {
    const content = 'def spin(n):\n    total = 0\n    for i in range(n):\n        total += i\n    return total\nprint(spin(80000000))\n';
    const id = await start({ language: 'python', entry, files: [{ name: entry, content }], breakpoints: {}, watches: [] });
    const seen = { n: 0, log: [] as any[] };
    await sleep(1200);
    await debug('cmd', { id, cmd: 'pause' });
    let e = await until(id, seen, 'stopped', 5000);
    assert.equal(e.reason, 'paused');
    assert.equal(e.stack[0].name, 'spin');
    await debug('cmd', { id, cmd: 'continue', breakpoints: { [entry]: [5] }, watches: [] });
    e = await until(id, seen, 'stopped', 15_000);
    assert.equal(e.reason, 'breakpoint');
    assert.equal(e.stack[0].line, 5);
    await debug('stop', { id });
    await untilClosed(id);
  }
  {
    const id = await start({ language: 'python', entry, files: [{ name: entry, content: 'import sys\nprint("bye")\nsys.exit(4)\n' }], breakpoints: {}, watches: [] });
    const seen = { n: 0, log: [] as any[] };
    assert.equal((await until(id, seen, 'exit')).code, 4);
    assert.match(seen.log.filter((x: any) => x.event === 'stdout').map((x: any) => x.text).join(''), /bye/);
  }
  {
    const id = await start({ language: 'python', entry, files: [{ name: entry, content: 'n = int(input())\nprint(n * 2)\n' }], stdin: '21\n', breakpoints: { [entry]: [2] }, watches: ['n'] });
    const seen = { n: 0, log: [] as any[] };
    let e = await until(id, seen, 'stopped');
    assert.equal(e.stack[0].line, 2);
    assert.equal(e.stack[0].vars.find((v: any) => v.name === 'n').value, '21');
    await debug('cmd', { id, cmd: 'continue', breakpoints: { [entry]: [2] }, watches: [] });
    assert.equal((await until(id, seen, 'exit')).code, 0);
    assert.match(seen.log.filter((x: any) => x.event === 'stdout').map((x: any) => x.text).join(''), /42/);
  }
});

test('python: three session limit, stop closes session and removes container', async () => {
  const entry = 'main.py';
  const content = 'while True:\n    pass\n';
  const ids: string[] = [];
  try {
    for (let i = 0; i < 3; i++) ids.push(await start({ language: 'python', entry, files: [{ name: entry, content }], breakpoints: {}, watches: [] }));
    const [code, out] = await debug('start', { language: 'python', entry, files: [{ name: entry, content }], breakpoints: {}, watches: [] });
    assert.equal(code, 429);
    assert.match((out as any).error, /Too many debug sessions/);
  } finally {
    for (const id of ids) { await debug('stop', { id }); await untilClosed(id); }
  }
  for (let i = 0; i < 50 && dbgContainers(); i++) await sleep(100);
  assert.equal(dbgContainers(), '');
});

test('java: exception, locals and array watch', async () => {
  const content = 'public class Main {\n  public static void main(String[] a) {\n    int[] x = {4, 5};\n    x[2] = 1;\n  }\n}\n';
  const id = await start({ language: 'java', entry: 'Main.java', files: [{ name: 'Main.java', content }], watches: ['x[1]'] });
  const seen = { n: 0, log: [] as any[] };
  const hit = await until(id, seen, 'stopped');
  assert.match(hit.reason, /ArrayIndexOutOfBounds/);
  assert.equal(hit.watches[0].value, '5');
  await debug('cmd', { id, cmd: 'continue' });
  assert.equal((await until(id, seen, 'exit')).code, 1);
});

test('java: step into and step over', async () => {
  const [entry, content] = programs.java;
  const id = await start({ language: 'java', entry, files: [{ name: entry, content }], breakpoints: { [entry]: [8] } });
  const seen = { n: 0, log: [] as any[] };
  await until(id, seen, 'stopped');
  for (const [cmd, line] of [['step', 3], ['next', 5]] as const) {
    await debug('cmd', { id, cmd, breakpoints: { [entry]: [8] } });
    assert.equal((await until(id, seen, 'stopped')).stack[0].line, line);
  }
  await debug('stop', { id });
  await untilClosed(id);
});

test('java: statics, this, arrays and unsupported watch expressions', async () => {
  const content = [
    'public class Main {',
    '  static int counter = 5;',
    '  int base = 10;',
    '  int add(int x) {',
    '    return x + base;',
    '  }',
    '  public static void main(String[] args) {',
    '    Main m = new Main();',
    '    int[] arr = {1, 2, 3};',
    '    int r = m.add(7);',
    '    System.out.println(r + " " + counter + " " + arr.length);',
    '  }',
    '}',
    '',
  ].join('\n');
  const entry = 'Main.java';
  const bps = { [entry]: [5] };
  const watches = ['this.base', 'x', 'bogus', 'x + counter'];
  const id = await start({ language: 'java', entry, files: [{ name: entry, content }], breakpoints: bps, watches });
  const seen = { n: 0, log: [] as any[] };
  let e = await until(id, seen, 'stopped', 30_000);
  assert.equal(e.reason, 'breakpoint');
  assert.equal(e.stack[0].name, 'add');
  assert.equal(e.stack[0].line, 5);
  assert.deepEqual(e.stack.map((f: any) => `${f.name}:${f.line}`).slice(0, 2), ['add:5', 'main:10']);
  const top = (name: string) => e.stack[0].vars.find((v: any) => v.name === name);
  assert.equal(top('x').value, '7');
  assert.equal(top('counter').value, '5');
  assert.equal(top('counter').scope, 'static');
  assert.deepEqual(top('this').children.map((k: any) => [k.name, k.value]), [['base', '10']]);
  const caller = (name: string) => e.stack[1].vars.find((v: any) => v.name === name);
  assert.deepEqual(caller('arr').children.map((k: any) => k.value), ['1', '2', '3']);
  assert.equal(e.watches.find((w: any) => w.name === 'this.base').value, '10');
  assert.equal(e.watches.find((w: any) => w.name === 'x').value, '7');
  assert.match(e.watches.find((w: any) => w.name === 'bogus').value, /Cannot evaluate/);
  assert.equal(e.watches.find((w: any) => w.name === 'x + counter').value, '12');

  await debug('cmd', { id, cmd: 'next', breakpoints: bps, watches });
  e = await until(id, seen, 'stopped');
  assert.equal(e.stack[0].name, 'main');
  assert.equal(e.stack[0].line, 10);
  await debug('cmd', { id, cmd: 'continue', breakpoints: bps, watches });
  assert.equal((await until(id, seen, 'exit')).code, 0);
  assert.match(seen.log.filter((x: any) => x.event === 'stdout').map((x: any) => x.text).join(''), /17 5 3/);
});
