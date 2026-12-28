import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, validate, toolVersion, type Lang } from './runner.ts';

const file: Record<string, string> = { c: 'main.c', python: 'main.py', java: 'Main.java', cpp: 'main.cpp', javascript: 'main.js' };
const go = (language: Lang, content: string, stdin = '', extra: { files?: { name: string; content: string }[]; compileOnly?: boolean } = {}) =>
  run({ language, entry: file[language], files: extra.files ?? [{ name: file[language], content }], stdin, compileOnly: extra.compileOnly });
const C = (body: string) => `#include <stdio.h>\nint sq(int x){return x*x;}\nint main(){${body}}`;
const J = (body: string) => `public class Main{static int sq(int x){return x*x;}public static void main(String[] a){${body}}}`;
const CPP = (body: string) => `#include <iostream>\nint sq(int x){return x*x;}\nint main(){${body}}`;

// [language, source, stdin, status, stage, output match]
const cases: [Lang, string, string, string, string, RegExp][] = [
  // Hello world, arithmetic, functions and loops
  ['c', C('puts("Hello World");'), '', 'success', 'run', /Hello World/],
  ['c', C('int n,s=0;scanf("%d",&n);for(int i=1;i<=n;i++)s+=sq(i);printf("%d",s);'), '3', 'success', 'run', /^14$/],
  ['c', C('oops'), '', 'compile_error', 'compile', /error/],
  ['c', C('return 3;'), '', 'runtime_error', 'run', /^/],
  ['c', C('for(;;);'), '', 'timeout', 'run', /^/],
  ['c', C('for(;;)puts("xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx");'), '', 'output_limit', 'run', /x/],
  ['c', C('int *p=0;*p=1;return 0;'), '', 'runtime_error', 'run', /^/],
  ['c', C('int n;scanf("%d",&n);printf("%d\\n",n*2);fprintf(stderr,"warn\\n");return 0;'), '21', 'success', 'run', /^42\nwarn/],

  ['cpp', CPP('std::cout<<"Hello World\\n";'), '', 'success', 'run', /Hello World/],
  ['cpp', CPP('int n,s=0;std::cin>>n;for(int i=1;i<=n;i++)s+=sq(i);std::cout<<s;std::cerr<<"e";'), '3', 'success', 'run', /^14e$/],
  ['cpp', CPP('oops'), '', 'compile_error', 'compile', /error/],
  ['cpp', CPP('throw std::runtime_error("boom");'), '', 'runtime_error', 'run', /boom/],
  ['cpp', CPP('return 4;'), '', 'runtime_error', 'run', /^/],
  ['cpp', CPP('for(;;);'), '', 'timeout', 'run', /^/],
  ['cpp', CPP('for(;;)std::cout<<"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"<<std::flush;'), '', 'output_limit', 'run', /x/],

  ['python', 'print("Hello World")', '', 'success', 'run', /Hello World/],
  ['python', 'def sq(x): return x*x\nprint(sum(sq(i) for i in range(1,int(input())+1)))', '3', 'success', 'run', /^14\n?$/],
  ['python', 'def (', '', 'compile_error', 'compile', /SyntaxError/],
  ['python', '1/0', '', 'runtime_error', 'run', /ZeroDivisionError/],
  ['python', 'import sys; sys.exit(5)', '', 'runtime_error', 'run', /^/],
  ['python', 'while True: pass', '', 'timeout', 'run', /^/],
  ['python', 'while True: print("x"*1000)', '', 'output_limit', 'run', /x/],

  ['java', J('System.out.print("Hello World");'), '', 'success', 'run', /Hello World/],
  ['java', J('int n=new java.util.Scanner(System.in).nextInt(),s=0;for(int i=1;i<=n;i++)s+=sq(i);System.out.print(s);'), '3', 'success', 'run', /^14$/],
  ['java', J('oops'), '', 'compile_error', 'compile', /error/],
  ['java', J('throw new RuntimeException("boom");'), '', 'runtime_error', 'run', /boom/],
  ['java', J('System.exit(6);'), '', 'runtime_error', 'run', /^/],
  ['java', J('while(true){}'), '', 'timeout', 'run', /^/],
  ['java', J('while(true)System.out.println("xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx");'), '', 'output_limit', 'run', /x/],

  ['javascript', 'console.log("Hello World")', '', 'success', 'run', /Hello World/],
  ['javascript', 'const n=Number(require("fs").readFileSync(0,"utf8"));function sq(x){return x*x}let s=0;for(let i=1;i<=n;i++)s+=sq(i);console.log(s);console.error("e")', '3', 'success', 'run', /^14\ne\n?$/],
  ['javascript', 'oops(', '', 'compile_error', 'compile', /SyntaxError|Unexpected/],
  ['javascript', 'throw new Error("boom")', '', 'runtime_error', 'run', /boom/],
  ['javascript', 'process.exit(7)', '', 'runtime_error', 'run', /^/],
  ['javascript', 'while(true){}', '', 'timeout', 'run', /^/],
  // writeSync blocks on the container's stdout pipe; console.log buffers in the JS heap for a non-yielding loop and can hit the 512 MB V8 heap limit before 1 MB is streamed.
  ['javascript', 'while(true)require("fs").writeSync(1,"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx")', '', 'output_limit', 'run', /x/],
];
cases.forEach(([lang, code, stdin, status, stage, text], i) => test(`${lang} #${i} ${status}`, async () => {
  const r = await go(lang, code, stdin);
  assert.equal(r.status, status, r.stderr);
  assert.equal(r.stage, stage);
  assert.match(r.stdout + r.stderr, text);
}));

const exits: [Lang, string, number][] = [
  ['c', C('return 3;'), 3],
  ['cpp', CPP('return 4;'), 4],
  ['python', 'import sys; sys.exit(5)', 5],
  ['java', J('System.exit(6);'), 6],
  ['javascript', 'process.exit(7)', 7],
];
for (const [lang, code, codeExit] of exits) test(`${lang} exit code ${codeExit} is passed through`, async () => {
  const r = await go(lang, code);
  assert.equal(r.status, 'runtime_error');
  assert.equal(r.exitCode, codeExit);
});

test('compile only succeeds without running the program', async () => {
  const r = await go('c', C('puts("should not run");'), '', { compileOnly: true });
  assert.equal(r.status, 'success');
  assert.equal(r.stage, 'compile');
  assert.equal(r.stdout, '');
});
test('compile only surfaces warnings', async () => {
  const r = await go('c', C('int unused = 1; puts("ok");'), '', { compileOnly: true });
  assert.equal(r.status, 'success');
  assert.match(r.stderr, /unused/);
});
for (const [lang, code] of [
  ['c', C('oops')],
  ['python', 'def ('],
  ['java', J('oops')],
  ['javascript', 'oops('],
] as [Lang, string][]) test(`${lang} compile only reports errors`, async () => {
  const r = await go(lang, code, '', { compileOnly: true });
  assert.equal(r.status, 'compile_error');
  assert.equal(r.stage, 'compile');
});
test('multi-file C project compiles and runs', async () => {
  const r = await go('c', '', '', { files: [{ name: 'main.c', content: '#include <stdio.h>\nint twice(int);\nint main(){printf("%d", twice(21));}' }, { name: 'util.c', content: 'int twice(int x){return x*2;}' }] });
  assert.equal(r.status, 'success');
  assert.equal(r.stdout, '42');
});
test('python syntax error is reported at compile stage', async () => {
  const r = await go('python', 'x = (\n');
  assert.equal(r.status, 'compile_error');
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /SyntaxError/);
  assert.doesNotMatch(r.stderr, /_pydbg|File "<string>"/);
});
test('concurrent runs stay separate', async () => {
  const r = await Promise.all([1, 2, 3, 4, 5].map(n => go('python', `import time\ntime.sleep(0.2)\nprint(${n})`)));
  assert.deepEqual(r.map(x => x.stdout.trim()), ['1', '2', '3', '4', '5']);
  assert.ok(r.every(x => x.status === 'success'));
});
test('missing worker image is reported as a system error', async () => {
  const r = await run({ language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: '' }] }, undefined, 'uncode-absent');
  assert.equal(r.status, 'system_error');
  assert.match(r.stderr, /docker/i);
});
test('tool versions are read from the worker image', async () => {
  for (const [bin, args, re] of [
    ['gcc', ['--version'], /gcc/],
    ['g++', ['--version'], /g\+\+/],
    ['gdb', ['--version'], /gdb/i],
    ['python3', ['--version'], /Python 3/],
    ['javac', ['-version'], /javac/],
    ['java', ['-version'], /version/],
    ['node', ['--version'], /^v\d+/],
  ] as [string, string[], RegExp][]) {
    const r = await toolVersion(bin, args);
    assert.equal(r.ok, true, `${bin}: ${r.detail}`);
    assert.match(r.version, re, bin);
  }
});
test('missing binary is reported as a system error', async () => {
  const r = await toolVersion('definitely-not-a-binary');
  assert.equal(r.ok, false);
});
test('validation rejects bad requests', () => {
  const good = { language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: '' }] };
  assert.equal(validate(good), null);
  assert.ok(validate(null));
  assert.ok(validate([]));
  assert.ok(validate({ ...good, language: 'constructor' }));
  assert.ok(validate({ ...good, files: [] }));
  assert.ok(validate({ ...good, files: Array.from({ length: 21 }, (_, i) => ({ name: `f${i}.py`, content: '' })) }));
  assert.ok(validate({ ...good, files: [{ name: 'main.py', content: 'x'.repeat(200_001) }] }));
  assert.ok(validate({ ...good, files: [{ name: 'main.py', content: '' }, { name: 'main.py', content: '' }] }));
  assert.ok(validate({ ...good, entry: 'main.c' }));
  assert.ok(validate({ ...good, stdin: 'x'.repeat(65_537) }));
  assert.ok(validate({ ...good, compileOnly: 'yes' }));
  for (const name of ['../x.py', '/etc/x.py', '-o.py', 'a;rm.py', 'a.exe']) assert.ok(validate({ ...good, entry: name, files: [{ name, content: '' }] }), name);
});
