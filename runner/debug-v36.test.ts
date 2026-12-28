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
    await sleep(60);
  }
  throw new Error('timed out waiting for event: ' + JSON.stringify(s.log.slice(-4)));
}
const nextStop = (id: string, s: Seen, ms?: number) => nextEvent(id, s, e => e.event === 'stopped', ms);
const nextExit = (id: string, s: Seen, ms?: number) => nextEvent(id, s, e => e.event === 'exit', ms);
async function untilClosed(id: string) {
  for (let i = 0; i < 120; i++) {
    const [, r] = await debug('poll', { id, after: 0 }) as [number, any];
    if (r.error || r.events?.some((e: any) => e.event === 'closed')) return;
    await sleep(100);
  }
  throw new Error('session did not close');
}
const text = (s: Seen, event: string) => s.log.filter(e => e.event === event).map(e => e.text).join('');
const v = (obj: any, name: string) => (obj.vars || obj.children || []).find((x: any) => x.name === name);
const w = (stop: any, name: string) => stop.watches.find((x: any) => x.name === name);
const kv = (kids: any[]) => kids.map((k: any) => [k.name, k.value]);

const C_LOOP = [
  '#include <stdio.h>',              // 1
  'int main(void) {',                // 2
  '  int sum = 0;',                  // 3
  '  for (int i = 0; i < 5; i++) {', // 4
  '    sum += i;',                   // 5
  '  }',                             // 6
  '  int done = sum;',               // 7
  '  printf("%d\\n", done);',        // 8
  '  return 0;',                     // 9
  '}',                               // 10
  '',
];

test('c: conditional breakpoints stop only when true, never-true falls through, invalid condition reported', async () => {
  const entry = 'main.c';
  const files = [{ name: entry, content: C_LOOP.join('\n') }];
  const points = [{ file: entry, line: 5, condition: 'i == 3' }];
  const id = await start({ language: 'c', entry, files, points, watches: ['i', 'sum'] });
  const s = seen();
  let e = await nextStop(id, s);
  assert.equal(e.reason, 'breakpoint');
  assert.equal(v(e.stack[0], 'i').value, '3');
  assert.equal(v(e.stack[0], 'sum').value, '3');
  assert.equal(w(e, 'i').value, '3');
  assert.equal(w(e, 'sum').value, '3');
  await debug('cmd', { id, cmd: 'continue', points, watches: ['i', 'sum'] });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(s.log.filter((x: any) => x.event === 'stopped').length, 1);
  assert.equal(text(s, 'stdout'), '10\n');
  await untilClosed(id);

  const id2 = await start({ language: 'c', entry, files, points: [{ file: entry, line: 5, condition: 'i == 99' }, { file: entry, line: 8 }] });
  const s2 = seen();
  e = await nextStop(id2, s2);
  assert.equal(e.stack[0].line, 8);
  assert.equal(v(e.stack[0], 'done').value, '10');
  await debug('cmd', { id: id2, cmd: 'continue' });
  assert.equal((await nextExit(id2, s2)).code, 0);
  await untilClosed(id2);

  const id3 = await start({ language: 'c', entry, files, points: [{ file: entry, line: 5, condition: 'i ==' }] });
  const s3 = seen();
  e = await nextStop(id3, s3);
  assert.equal(e.reason, 'breakpoint', 'condition errors stop conservatively');
  assert.ok(s3.log.some((x: any) => x.event === 'message' && /Breakpoint condition "i =="/.test(x.text)), JSON.stringify(s3.log));
  await debug('stop', { id: id3 });
  await untilClosed(id3);
});

test('c: temporary breakpoints stop once and are not re-armed while left in the list', async () => {
  const entry = 'main.c';
  const files = [{ name: entry, content: C_LOOP.join('\n') }];
  const points = [{ file: entry, line: 5, temporary: true }];
  const id = await start({ language: 'c', entry, files, points });
  const s = seen();
  const e = await nextStop(id, s);
  assert.equal(e.reason, 'breakpoint');
  assert.equal(v(e.stack[0], 'i').value, '0');
  await debug('cmd', { id, cmd: 'continue', points });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(s.log.filter((x: any) => x.event === 'stopped').length, 1);
  assert.equal(text(s, 'stdout'), '10\n');
  await untilClosed(id);
});

const C_WATCH = [
  '#include <stdio.h>',                // 1
  'int main(void) {',                  // 2
  '  int x = 1;',                      // 3
  '  int y = x + 1;',                  // 4
  '  x = 10;',                         // 5
  '  int z = x + 2;',                  // 6
  '  printf("%d %d %d\\n", x, y, z);', // 7
  '  return 0;',                       // 8
  '}',                                 // 9
  '',
];

test('c: hardware watchpoints (write, read, access) stop with the watched expression', async () => {
  const entry = 'main.c';
  const files = [{ name: entry, content: C_WATCH.join('\n') }];
  for (const kind of ['write', 'read', 'access'] as const) {
    const points = [{ file: entry, line: 4 }];
    const watchpoints = [{ expr: 'x', type: kind }];
    const id = await start({ language: 'c', entry, files, points, watchpoints });
    const s = seen();
    let e = await nextStop(id, s);
    assert.equal(e.reason, 'breakpoint');
    assert.equal(e.stack[0].line, 4);
    await debug('cmd', { id, cmd: 'continue', points, watchpoints });
    e = await nextStop(id, s);
    assert.equal(e.reason, 'watchpoint', `watchpoint kind ${kind}`);
    assert.equal(e.detail, 'x');
    if (kind === 'write') {
      assert.equal(v(e.stack[0], 'x').value, '10');
      // GDB may report the watchpoint once more while libc tears down the stack frame; keep going until exit.
      let exit: any = null;
      for (let i = 0; i < 5 && !exit; i++) {
        await debug('cmd', { id, cmd: 'continue', points, watchpoints });
        const ev = await nextEvent(id, s, x => x.event === 'exit' || x.event === 'stopped');
        if (ev.event === 'exit') exit = ev;
        else assert.ok(['watchpoint', 'breakpoint'].includes(ev.reason), JSON.stringify(ev));
      }
      assert.ok(exit, 'program exits after the watchpoint');
      assert.equal(exit.code, 0);
      assert.equal(text(s, 'stdout'), '10 2 12\n');
      await untilClosed(id);
    } else {
      await debug('stop', { id });
      await untilClosed(id);
    }
  }
});

const CPP_STL = [
  '#include <iostream>',                                        // 1
  '#include <vector>',                                          // 2
  '#include <map>',                                             // 3
  '#include <set>',                                             // 4
  '#include <string>',                                          // 5
  '#include <memory>',                                          // 6
  'struct Base { int b = 1; };',                                // 7
  'struct Der : Base { int d = 2; std::string name = "dev"; };', // 8
  'template <class T> struct Box { T value; };',                // 9
  'int main() {',                                               // 10
  '  std::string s = "hello";',                                 // 11
  '  std::vector<int> v = {4, 5, 6};',                          // 12
  '  std::vector<std::vector<int>> nested = {{1, 2}, {3}};',    // 13
  '  std::map<std::string, int> m = {{"a", 1}, {"b", 2}};',     // 14
  '  std::set<int> st = {7, 8};',                               // 15
  '  std::unique_ptr<Base> up = std::make_unique<Base>();',     // 16
  '  Der der;',                                                 // 17
  '  Box<int> box{42};',                                        // 18
  '  int arr[2] = {9, 10};',                                    // 19
  '  int *p = arr;',                                            // 20
  '  std::cout << s << v.size() << m.size() << st.size() << up->b << der.b << der.d << der.name << box.value << p[1] << std::endl;', // 21
  '  return 0;',                                                // 22
  '}',                                                          // 23
  '',
];

test('cpp: STL pretty children (string, vector, nested vector, map, set, unique_ptr), inheritance and templates', async () => {
  const entry = 'main.cpp';
  const points = [{ file: entry, line: 21 }];
  const watches = ['der.b + box.value', 'v[1]', 'up->b', 'p[1]'];
  const id = await start({ language: 'cpp', entry, files: [{ name: entry, content: CPP_STL.join('\n') }], points, watches });
  const s = seen();
  const e = await nextStop(id, s);
  assert.equal(e.reason, 'breakpoint');
  assert.equal(e.stack[0].line, 21);
  const top = e.stack[0];
  const get = (n: string) => v(top, n);

  assert.match(get('s').value, /"hello"/);

  const vec = get('v');
  assert.match(vec.type, /std::vector/);
  assert.match(vec.value, /std::vector of length 3/);
  assert.deepEqual(kv(vec.children), [['[0]', '4'], ['[1]', '5'], ['[2]', '6']]);

  const nested = get('nested');
  assert.equal(nested.children.length, 2);
  assert.match(nested.children[0].type, /std::vector<int/);
  assert.deepEqual(kv(nested.children[0].children), [['[0]', '1'], ['[1]', '2']]);
  assert.deepEqual(kv(nested.children[1].children), [['[0]', '3']]);

  const map = get('m');
  assert.deepEqual(kv(map.children), [['"a"', '1'], ['"b"', '2']]);

  const set = get('st');
  assert.deepEqual(kv(set.children), [['[0]', '7'], ['[1]', '8']]);

  const up = get('up');
  assert.equal(up.children[0].name, 'get()');
  assert.match(up.children[0].children[0].value, /b = 1/);
  assert.ok(!JSON.stringify(top).includes('_vptr'), 'compiler vtable pointers are filtered out');

  const der = get('der');
  const derNames = der.children.map((k: any) => k.name);
  assert.deepEqual(derNames, ['Base', 'd', 'name']);
  assert.deepEqual(kv(der.children[0].children), [['b', '1']]);
  assert.equal(der.children[1].value, '2');
  assert.match(der.children[2].value, /"dev"/);

  const box = get('box');
  assert.deepEqual(kv(box.children), [['value', '42']]);

  assert.deepEqual(kv(get('arr').children), [['0', '9'], ['1', '10']]);
  assert.deepEqual(kv(get('p').children), [['*p', '9']]);

  assert.deepEqual(e.watches.map((x: any) => [x.name, x.value]), [['der.b + box.value', '43'], ['v[1]', '5'], ['up->b', '1'], ['p[1]', '10']]);

  await debug('cmd', { id, cmd: 'continue', points, watches });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(text(s, 'stdout'), 'hello322112dev4210\n');
  await untilClosed(id);
});

const PY_LOOP = [
  'total = 0',                                        // 1
  'items = []',                                       // 2
  'for i in range(5):',                               // 3
  '    total += i',                                   // 4
  '    items.append(total)',                          // 5
  'node = {"v": total, "meta": {"name": "dev"}}',     // 6
  'print(total, items[-1], node["meta"]["name"])',    // 7
  '',
];

test('python: conditional and temporary breakpoints, nested containers and condition errors', async () => {
  const entry = 'main.py';
  const files = [{ name: entry, content: PY_LOOP.join('\n') }];

  const points = [{ file: entry, line: 4, condition: 'i == 3' }];
  const id = await start({ language: 'python', entry, files, points, watches: ['i', 'total'] });
  const s = seen();
  let e = await nextStop(id, s);
  assert.equal(e.reason, 'breakpoint');
  assert.equal(v(e.stack[0], 'i').value, '3');
  assert.equal(v(e.stack[0], 'total').value, '3');
  assert.equal(w(e, 'total').value, '3');
  await debug('cmd', { id, cmd: 'continue', points, watches: ['i', 'total'] });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(s.log.filter((x: any) => x.event === 'stopped').length, 1);
  assert.equal(text(s, 'stdout'), '10 10 dev\n');
  await untilClosed(id);

  // Temporary breakpoint: stops once, then continues to exit even though the point stays in the list.
  const tempPoints = [{ file: entry, line: 4, temporary: true }];
  const id2 = await start({ language: 'python', entry, files, points: tempPoints });
  const s2 = seen();
  e = await nextStop(id2, s2);
  assert.equal(v(e.stack[0], 'i').value, '0');
  await debug('cmd', { id: id2, cmd: 'continue', points: tempPoints });
  assert.equal((await nextExit(id2, s2)).code, 0);
  assert.equal(s2.log.filter((x: any) => x.event === 'stopped').length, 1);
  assert.equal(text(s2, 'stdout'), '10 10 dev\n');
  await untilClosed(id2);

  // Nested containers and watches at module level.
  const p3 = [{ file: entry, line: 7 }];
  const id3 = await start({ language: 'python', entry, files, points: p3, watches: ['total + i', 'node["meta"]["name"]'] });
  const s3 = seen();
  e = await nextStop(id3, s3);
  assert.equal(e.stack[0].line, 7);
  const node = v(e.stack[0], 'node');
  assert.deepEqual(kv(node.children), [['v', '10'], ['meta', "{'name': 'dev'}"]]);
  assert.deepEqual(kv(node.children[1].children), [['name', "'dev'"]]);
  assert.equal(w(e, 'total + i').value, '14');
  assert.equal(w(e, 'node["meta"]["name"]').value, "'dev'");
  await debug('cmd', { id: id3, cmd: 'continue', points: p3, watches: ['total + i', 'node["meta"]["name"]'] });
  assert.equal((await nextExit(id3, s3)).code, 0);
  await untilClosed(id3);

  // Invalid condition: Python reports the error and stops conservatively.
  const p4 = [{ file: entry, line: 4, condition: 'missing_name > 0' }];
  const id4 = await start({ language: 'python', entry, files, points: p4 });
  const s4 = seen();
  e = await nextStop(id4, s4);
  assert.equal(e.reason, 'breakpoint');
  assert.ok(s4.log.some((x: any) => x.event === 'message' && /Breakpoint condition "missing_name > 0": NameError/.test(x.text)), JSON.stringify(s4.log));
  await debug('stop', { id: id4 });
  await untilClosed(id4);
});

const JAVA_OBJ = [
  'public class Main {',                                        // 1
  '  static int counter = 5;',                                  // 2
  '  int base = 10;',                                           // 3
  '  int compute(int[] arr) {',                                 // 4
  '    int x = arr[1];',                                        // 5
  '    return x + base;',                                       // 6
  '  }',                                                        // 7
  '  public static void main(String[] args) {',                 // 8
  '    Main m = new Main();',                                   // 9
  '    int[] arr = {1, 2, 3};',                                 // 10
  '    Integer boxed = 42;',                                    // 11
  '    String name = "dev";',                                   // 12
  '    boolean ok = true;',                                     // 13
  '    int r = m.compute(arr);',                                // 14
  '    System.out.println(r + " " + counter + " " + boxed + " " + name + " " + ok);', // 15
  '  }',                                                        // 16
  '}',                                                          // 17
  '',
];

test('java: watch expression subset and boxed/array/object display', async () => {
  const entry = 'Main.java';
  const files = [{ name: entry, content: JAVA_OBJ.join('\n') }];
  const points = [{ file: entry, line: 6 }];
  const watches = ['this.base', 'x', 'x + counter', 'arr[0] + arr[2]', 'arr.length', 'x * 2 - 1', 'x >= 2 && x < 5',
    'x == 2 ? "yes" : "no"', 'this.base * 2', '"v=" + arr[1]'];
  const id = await start({ language: 'java', entry, files, points, watches });
  const s = seen();
  const e = await nextStop(id, s);
  assert.equal(e.reason, 'breakpoint');
  assert.equal(e.stack[0].name, 'compute');
  assert.equal(e.stack[0].line, 6);
  assert.equal(v(e.stack[0], 'x').value, '2');
  assert.deepEqual(kv(v(e.stack[0], 'this').children), [['base', '10']]);
  assert.equal(v(e.stack[0], 'counter').value, '5');
  assert.equal(v(e.stack[0], 'counter').scope, 'static');
  assert.deepEqual(kv(v(e.stack[0], 'arr').children), [['0', '1'], ['1', '2'], ['2', '3']]);
  assert.match(v(e.stack[0], 'arr').value, /int\[\] \{1, 2, 3\}/);
  assert.ok(Array.isArray(e.threads) && e.threads.length > 0, 'threads are reported');
  assert.equal(e.threads.find((t: any) => t.current).name, 'main');
  assert.equal(typeof e.thread, 'number');
  assert.equal(e.threads.find((t: any) => t.current).id, e.thread);

  const W = (name: string) => w(e, name).value;
  assert.equal(W('this.base'), '10');
  assert.equal(W('x'), '2');
  assert.equal(W('x + counter'), '7');
  assert.equal(W('arr[0] + arr[2]'), '4');
  assert.equal(W('arr.length'), '3');
  assert.equal(W('x * 2 - 1'), '3');
  assert.equal(W('x >= 2 && x < 5'), 'true');
  assert.equal(W('x == 2 ? "yes" : "no"'), '"yes"');
  assert.equal(W('this.base * 2'), '20');
  assert.equal(W('"v=" + arr[1]'), '"v=2"');

  await debug('cmd', { id, cmd: 'continue', points, watches });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(text(s, 'stdout'), '12 5 42 dev true\n');
  await untilClosed(id);

  // Watch expressions that cannot be evaluated report a clear error instead of failing the stop.
  const errWatches = ['bogus', 'x.toString()', 'x / 0', 'arr[5]', 'boxed', 'name'];
  const id2 = await start({ language: 'java', entry, files, points, watches: errWatches });
  const s2 = seen();
  const e2 = await nextStop(id2, s2);
  const E = (name: string) => w(e2, name).value;
  assert.equal(E('bogus'), "Cannot evaluate: Unknown name 'bogus'");
  assert.equal(E('x.toString()'), 'Cannot evaluate: Method calls are not supported');
  assert.equal(E('x / 0'), 'Cannot evaluate: Division by zero');
  assert.equal(E('arr[5]'), 'Cannot evaluate: Array index out of bounds: index 5 for length 3');
  assert.equal(E('boxed'), "Cannot evaluate: Unknown name 'boxed'");
  assert.equal(E('name'), "Cannot evaluate: Unknown name 'name'");
  await debug('stop', { id: id2 });
  await untilClosed(id2);

  // Main frame: boxed values, strings, booleans and object display.
  const mainPoints = [{ file: entry, line: 15 }];
  const mainWatches = ['boxed', 'name', 'ok', 'name + "!"', 'name == "dev"', 'ok ? "on" : "off"', 'boxed + 1', 'ok && arr.length == 3', 'arr.length', '"v=" + arr[1]'];
  const id3 = await start({ language: 'java', entry, files, points: mainPoints, watches: mainWatches });
  const s3 = seen();
  const e3 = await nextStop(id3, s3);
  assert.equal(e3.stack[0].name, 'main');
  assert.equal(e3.stack[0].line, 15);
  assert.equal(v(e3.stack[0], 'boxed').value, '42');
  assert.equal(v(e3.stack[0], 'boxed').type, 'java.lang.Integer');
  assert.equal(v(e3.stack[0], 'name').value, '"dev"');
  assert.equal(v(e3.stack[0], 'ok').value, 'true');
  assert.equal(v(e3.stack[0], 'm').value, 'Main{base=10}');
  assert.equal(v(e3.stack[0], 'r').value, '12');
  assert.match(v(e3.stack[0], 'arr').value, /\{1, 2, 3\}/);
  const M = (name: string) => w(e3, name).value;
  assert.equal(M('boxed'), '42');
  assert.equal(M('name'), '"dev"');
  assert.equal(M('ok'), 'true');
  assert.equal(M('name + "!"'), '"dev!"');
  assert.equal(M('name == "dev"'), 'true');
  assert.equal(M('ok ? "on" : "off"'), '"on"');
  assert.equal(M('boxed + 1'), '43');
  assert.equal(M('ok && arr.length == 3'), 'true');
  assert.equal(M('arr.length'), '3');
  assert.equal(M('"v=" + arr[1]'), '"v=2"');
  await debug('cmd', { id: id3, cmd: 'continue', points: mainPoints, watches: mainWatches });
  assert.equal((await nextExit(id3, s3)).code, 0);
  await untilClosed(id3);
});

const JAVA_LOOP = [
  'public class Main {',                        // 1
  '  public static void main(String[] args) {', // 2
  '    int sum = 0;',                           // 3
  '    for (int i = 0; i < 5; i++) {',          // 4
  '      sum += i;',                            // 5
  '    }',                                      // 6
  '    System.out.println(sum);',               // 7
  '  }',                                        // 8
  '}',                                          // 9
  '',
];

test('java: conditional and temporary breakpoints', async () => {
  const entry = 'Main.java';
  const files = [{ name: entry, content: JAVA_LOOP.join('\n') }];

  const points = [{ file: entry, line: 5, condition: 'i == 3' }];
  const id = await start({ language: 'java', entry, files, points, watches: ['i', 'sum'] });
  const s = seen();
  let e = await nextStop(id, s);
  assert.equal(e.reason, 'breakpoint');
  assert.equal(v(e.stack[0], 'i').value, '3');
  assert.equal(v(e.stack[0], 'sum').value, '3');
  assert.equal(w(e, 'i').value, '3');
  await debug('cmd', { id, cmd: 'continue', points, watches: ['i', 'sum'] });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(s.log.filter((x: any) => x.event === 'stopped').length, 1);
  assert.equal(text(s, 'stdout'), '10\n');
  await untilClosed(id);

  const tempPoints = [{ file: entry, line: 5, temporary: true }];
  const id2 = await start({ language: 'java', entry, files, points: tempPoints });
  const s2 = seen();
  e = await nextStop(id2, s2);
  assert.equal(v(e.stack[0], 'i').value, '0');
  await debug('cmd', { id: id2, cmd: 'continue', points: tempPoints });
  assert.equal((await nextExit(id2, s2)).code, 0);
  assert.equal(s2.log.filter((x: any) => x.event === 'stopped').length, 1);
  assert.equal(text(s2, 'stdout'), '10\n');
  await untilClosed(id2);

  // Invalid condition: reported and stops conservatively.
  const id3 = await start({ language: 'java', entry, files, points: [{ file: entry, line: 5, condition: 'i ==' }] });
  const s3 = seen();
  e = await nextStop(id3, s3);
  assert.equal(e.reason, 'breakpoint', 'condition errors stop conservatively');
  assert.ok(s3.log.some((x: any) => x.event === 'message' && /Breakpoint condition at Main\.java:5/.test(x.text)), JSON.stringify(s3.log));
  await debug('stop', { id: id3 });
  await untilClosed(id3);
});

const JAVA_THREADS = [
  'public class Main {',                                   // 1
  '  public static void main(String[] args) throws Exception {', // 2
  '    Thread worker = new Thread(() -> {',                // 3
  '      int w = 99;',                                     // 4
  '      while (true) {',                                  // 5
  '        w++;',                                          // 6
  '        if (w > 1000000) w = 99;',                      // 7
  '      }',                                               // 8
  '    }, "worker");',                                     // 9
  '    worker.start();',                                   // 10
  '    long x = 0;',                                       // 11
  '    while (true) {',                                    // 12
  '      x++;',                                            // 13
  '      Thread.sleep(1);',                                // 14
  '    }',                                                 // 15
  '  }',                                                   // 16
  '}',                                                     // 17
  '',
];

test('java: pause a running program, list and switch threads, continue and stop', async () => {
  const entry = 'Main.java';
  const files = [{ name: entry, content: JAVA_THREADS.join('\n') }];
  const id = await start({ language: 'java', entry, files });
  const s = seen();
  await sleep(1500);
  await debug('cmd', { id, cmd: 'pause' });
  let e = await nextStop(id, s, 15_000);
  assert.equal(e.reason, 'paused');
  assert.equal(e.stack[0].name, 'main');
  assert.ok([12, 13, 14].includes(e.stack[0].line), `line ${e.stack[0].line}`);
  assert.match(v(e.stack[0], 'x').value, /^\d+$/);
  const mainT = e.threads.find((t: any) => t.name === 'main');
  const workerT = e.threads.find((t: any) => t.name === 'worker');
  assert.ok(mainT && workerT, JSON.stringify(e.threads));
  assert.equal(workerT.current, false);
  assert.equal(workerT.suspended, true);
  assert.equal(e.thread, mainT.id);

  await debug('cmd', { id, cmd: 'thread', thread: String(workerT.id) });
  e = await nextStop(id, s, 15_000);
  assert.equal(e.reason, 'paused');
  assert.equal(e.thread, workerT.id);
  assert.match(e.stack[0].name, /lambda|main/);
  const wv = parseInt(v(e.stack[0], 'w').value, 10);
  assert.ok(wv >= 99 && wv <= 1000000, `w=${wv}`);
  assert.equal(e.threads.find((t: any) => t.current).name, 'worker');

  await debug('cmd', { id, cmd: 'continue', thread: String(workerT.id) });
  await sleep(300);
  await debug('cmd', { id, cmd: 'pause' });
  e = await nextStop(id, s, 15_000);
  assert.equal(e.reason, 'paused');
  await debug('stop', { id });
  await untilClosed(id);
  for (let i = 0; i < 50 && dbgContainers().length; i++) await sleep(100);
  assert.equal(dbgContainers().join(''), '');
});

const JS_LOOP = [
  'let total = 0;',                // 1
  'for (let i = 0; i < 5; i++) {', // 2
  '  total += i;',                 // 3
  '}',                             // 4
  'console.log(total);',           // 5
  '',
];

test('javascript: conditional and temporary breakpoints', async () => {
  const entry = 'main.js';
  const files = [{ name: entry, content: JS_LOOP.join('\n') }];

  const points = [{ file: entry, line: 3, condition: 'i === 3' }];
  const id = await start({ language: 'javascript', entry, files, points, watches: ['i', 'total'] });
  const s = seen();
  let e = await nextStop(id, s);
  assert.equal(e.reason, 'breakpoint');
  assert.equal(v(e.stack[0], 'i').value, '3');
  assert.equal(v(e.stack[0], 'total').value, '3');
  assert.equal(w(e, 'total').value, '3');
  await debug('cmd', { id, cmd: 'continue', points, watches: ['i', 'total'] });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(s.log.filter((x: any) => x.event === 'stopped').length, 1);
  assert.equal(text(s, 'stdout'), '10\n');
  await untilClosed(id);

  const tempPoints = [{ file: entry, line: 3, temporary: true }];
  const id2 = await start({ language: 'javascript', entry, files, points: tempPoints });
  const s2 = seen();
  e = await nextStop(id2, s2);
  assert.equal(v(e.stack[0], 'i').value, '0');
  await debug('cmd', { id: id2, cmd: 'continue', points: tempPoints });
  assert.equal((await nextExit(id2, s2)).code, 0);
  assert.equal(s2.log.filter((x: any) => x.event === 'stopped').length, 1);
  assert.equal(text(s2, 'stdout'), '10\n');
  await untilClosed(id2);

  // Never-true condition falls through to a later breakpoint.
  const p3 = [{ file: entry, line: 3, condition: 'i === 99' }, { file: entry, line: 5 }];
  const id3 = await start({ language: 'javascript', entry, files, points: p3 });
  const s3 = seen();
  e = await nextStop(id3, s3);
  assert.equal(e.stack[0].line, 5);
  assert.equal(v(e.stack[0], 'total').value, '10');
  await debug('cmd', { id: id3, cmd: 'continue', points: p3 });
  assert.equal((await nextExit(id3, s3)).code, 0);
  await untilClosed(id3);
});

const JS_ASYNC = [
  'function wait(ms) {',                               // 1
  '  return new Promise(r => setTimeout(r, ms));',     // 2
  '}',                                                 // 3
  'async function inner(x) {',                         // 4
  '  const doubled = await wait(10).then(() => x * 2);', // 5
  '  return doubled + 1;',                             // 6
  '}',                                                 // 7
  'async function main() {',                           // 8
  '  const result = await inner(5);',                  // 9
  '  console.log(result);',                            // 10
  '}',                                                 // 11
  'main();',                                           // 12
  '',
];

test('javascript: async/await debugging shows awaited callers as async stack frames', async () => {
  const entry = 'main.js';
  const points = [{ file: entry, line: 6 }];
  const id = await start({ language: 'javascript', entry, files: [{ name: entry, content: JS_ASYNC.join('\n') }], points });
  const s = seen();
  const e = await nextStop(id, s);
  assert.equal(e.reason, 'breakpoint');
  assert.equal(e.stack[0].name, 'inner');
  assert.equal(e.stack[0].line, 6);
  assert.equal(v(e.stack[0], 'doubled').value, '10');
  assert.equal(v(e.stack[0], 'x').value, '5');
  const asyncFrames = e.stack.filter((f: any) => f.async === true);
  assert.ok(asyncFrames.length >= 1, JSON.stringify(e.stack));
  const caller = asyncFrames.find((f: any) => f.name === 'main' && f.line === 9);
  assert.ok(caller, JSON.stringify(asyncFrames));
  assert.equal(caller.file, entry);
  assert.match(caller.asyncLabel, /await/i);
  await debug('cmd', { id, cmd: 'continue', points });
  assert.equal((await nextExit(id, s)).code, 0);
  assert.equal(text(s, 'stdout'), '11\n');
  await untilClosed(id);
});

test('javascript: unhandled promise rejection pauses with the error and exits non-zero', async () => {
  const entry = 'main.js';
  const content = ['async function fail() {', "  throw new Error('boom');", '}', 'fail();', ''].join('\n');
  const id = await start({ language: 'javascript', entry, files: [{ name: entry, content }] });
  const s = seen();
  const e = await nextStop(id, s);
  assert.match(e.reason, /^exception: .*boom/);
  assert.equal(e.stack[0].name, 'fail');
  assert.equal(e.stack[0].line, 2);
  await debug('cmd', { id, cmd: 'continue' });
  assert.equal((await nextExit(id, s)).code, 1);
  await untilClosed(id);
});

test('javascript: pause inside a function loop works; stop terminates a tight top-level loop', async () => {
  const entry = 'main.js';
  const spin = ['function spin() {', '  let n = 0;', '  while (true) { n++; }', '}', 'spin();', ''].join('\n');
  const id = await start({ language: 'javascript', entry, files: [{ name: entry, content: spin }] });
  const s = seen();
  await sleep(400);
  await debug('cmd', { id, cmd: 'pause' });
  let e = await nextStop(id, s, 10_000);
  assert.equal(e.reason, 'paused');
  assert.equal(e.stack[0].name, 'spin');
  assert.match(v(e.stack[0], 'n').value, /^\d+$/);
  await debug('cmd', { id, cmd: 'continue' });
  await sleep(200);
  await debug('stop', { id });
  await untilClosed(id);

  // Known V8 limitation: Debugger.pause cannot interrupt a tight top-level loop (no interrupt check in the compiled script loop).
  const tight = ['let i = 0;', 'while (true) { i++; }', ''].join('\n');
  const id2 = await start({ language: 'javascript', entry, files: [{ name: entry, content: tight }] });
  const s2 = seen();
  await sleep(500);
  await debug('cmd', { id: id2, cmd: 'pause' });
  await sleep(2500);
  const [, r] = await debug('poll', { id: id2, after: s2.n }) as [number, any];
  for (const ev of r.events || []) { s2.n++; s2.log.push(ev); }
  assert.ok(!s2.log.some((x: any) => x.event === 'stopped'), 'tight top-level loop cannot be paused by V8: ' + JSON.stringify(s2.log));
  await debug('stop', { id: id2 });
  await untilClosed(id2);
});

test('watchpoints are rejected for languages without hardware watchpoint support', async () => {
  for (const [language, entry, content] of [['python', 'main.py', 'x = 1\n'], ['java', 'Main.java', 'public class Main { public static void main(String[] a) { int x = 1; } }\n'], ['javascript', 'main.js', 'let x = 1;\n']] as const) {
    const [code, out] = await debug('start', { language, entry, files: [{ name: entry, content }], watchpoints: [{ expr: 'x', type: 'write' }] });
    assert.equal(code, 400, language);
    assert.match((out as any).error, /Watchpoints are supported for C and C\+\+ \(GDB\) only/);
  }
});

test('invalid points and conditions are dropped instead of reaching the debugger', async () => {
  const entry = 'main.c';
  const [code, out] = await debug('start', {
    language: 'c', entry, files: [{ name: entry, content: 'int main(void) { return 0; }\n' }],
    points: [{ file: entry, line: 0 }, { file: '../main.c', line: 1 }, { file: entry, line: 1, condition: 'a\nb' }, { file: entry, line: 1, condition: 'x'.repeat(201) }],
    watches: ['x'.repeat(201), 'a\tb'],
    watchpoints: [{ expr: 'bad\nexpr', type: 'write' }],
  });
  assert.equal(code, 200, JSON.stringify(out));
  const id = (out as any).id as string;
  const s = seen();
  const exit = await nextExit(id, s);
  assert.equal(exit.code, 0);
  assert.equal(s.log.filter((x: any) => x.event === 'stopped').length, 0);
  await untilClosed(id);
});

test('debug containers are cleaned up', async () => {
  for (let i = 0; i < 50 && dbgContainers().length; i++) await sleep(100);
  assert.equal(dbgContainers().join(''), '');
});
