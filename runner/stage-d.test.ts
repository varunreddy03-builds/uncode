import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.UNCODE_DB = ':memory:';
const { projects } = await import('./projects.ts');
const { validate, run } = await import('./runner.ts');
const { checkOptions, OPTION_SPECS } = await import('./languages.ts');

const ok = (action: string, body: unknown) => {
  const [code, out] = projects(action, body);
  assert.equal(code, 200, `${action}: ${JSON.stringify(out)}`);
  return out as any;
};
const err = (action: string, body: unknown, code = 400) => {
  const [got, out] = projects(action, body);
  assert.equal(got, code, `${action} ${JSON.stringify(body).slice(0, 80)}: ${JSON.stringify(out)}`);
  return (out as any).error as string;
};
const once = (name: string, content: string, language: string) => ({ language, entry: name, files: [{ name, content }] });

test('compiler options are whitelisted per language', () => {
  assert.deepEqual(OPTION_SPECS.c.standards, ['c11', 'c17']);
  assert.deepEqual(OPTION_SPECS.cpp.standards, ['c++17', 'c++20']);
  assert.deepEqual(OPTION_SPECS.python, { standards: [], optimizations: [], warnings: [] });
  assert.deepEqual(OPTION_SPECS.javascript, { standards: [], optimizations: [], warnings: [] });

  assert.deepEqual(checkOptions('c', { standard: 'c17', optimization: 'O2', warnings: 'extra' }).options, { standard: 'c17', optimization: 'O2', warnings: 'extra' });
  assert.deepEqual(checkOptions('c', { standard: '', optimization: '  ', warnings: 'default' }).options, { warnings: 'default' });
  assert.deepEqual(checkOptions('c', {}).options, {});
  assert.deepEqual(checkOptions('java', { warnings: 'all' }).options, { warnings: 'all' });

  for (const bad of [{ standard: 'c++17' }, { standard: 'c99' }, { optimization: 'O3' }, { warnings: 'pedantic' }, { extra: 'x' }, { standard: 5 }, 'c17', ['c17']]) {
    assert.ok(checkOptions('c', bad).error, `c accepts ${JSON.stringify(bad)}`);
  }
  assert.ok(checkOptions('java', { standard: 'c17' }).error);
  assert.ok(checkOptions('java', { optimization: 'O2' }).error);
  assert.ok(checkOptions('python', { warnings: 'default' }).error);
  assert.ok(checkOptions('javascript', { optimization: 'O1' }).error);

  const py = once('main.py', 'print(1)\n', 'python');
  assert.equal(validate({ ...py, options: {} }), null);
  assert.equal(validate({ ...py, options: { standard: 'c17' } }), 'Unsupported standard "c17" for python');
  assert.match(String(validate({ ...once('main.c', 'int main(){return 0;}\n', 'c'), options: { optimization: 'O9' } })), /Unsupported optimization/);
  assert.equal(validate({ ...once('main.c', 'int main(){return 0;}\n', 'c'), options: { standard: 'c17', optimization: 'O1', warnings: 'extra' } }), null);
  assert.equal(validate({ ...once('main.c', 'int main(){return 0;}\n', 'c'), options: { standard: 'c17', optimization: 'O1', warnings: 'extra' } }), null);
  assert.match(String(validate({ ...once('main.c', 'int main(){return 0;}\n', 'c'), options: 'fast' })), /Invalid compiler options/);
});

test('C standard, optimization and warning levels really change the compiler invocation', async () => {
  const std = '#include <stdio.h>\nint main(void) {\n  printf("%ld\\n", (long)__STDC_VERSION__);\n  return 0;\n}\n';
  const r11 = await run({ ...once('main.c', std, 'c'), options: { standard: 'c11' } });
  assert.equal(r11.status, 'success', JSON.stringify(r11));
  assert.equal(r11.stdout.trim(), '201112');
  const r17 = await run({ ...once('main.c', std, 'c'), options: { standard: 'c17' } });
  assert.equal(r17.status, 'success', JSON.stringify(r17));
  assert.equal(r17.stdout.trim(), '201710');

  const opt = '#include <stdio.h>\nint main(void) {\n#ifdef __OPTIMIZE__\n  printf("optimized\\n");\n#else\n  printf("debug\\n");\n#endif\n  return 0;\n}\n';
  assert.equal((await run(once('main.c', opt, 'c'))).stdout, 'debug\n');
  assert.equal((await run({ ...once('main.c', opt, 'c'), options: { optimization: 'O0' } })).stdout, 'debug\n');
  assert.equal((await run({ ...once('main.c', opt, 'c'), options: { optimization: 'O2' } })).stdout, 'optimized\n');

  const warn = '#include <stdio.h>\nint helper(int unused) { return 1; }\nint main(void) { printf("%d\\n", helper(0)); return 0; }\n';
  const extra = await run({ ...once('main.c', warn, 'c'), options: { warnings: 'extra' } });
  assert.equal(extra.status, 'success');
  assert.equal(extra.stdout, '1\n');
  assert.match(extra.stderr, /unused parameter/);
  const def = await run(once('main.c', warn, 'c'));
  assert.equal(def.status, 'success');
  assert.doesNotMatch(def.stderr, /unused parameter/);
  const none = await run({ ...once('main.c', warn, 'c'), options: { warnings: 'none' } });
  assert.equal(none.status, 'success');
  assert.equal(none.stderr.trim(), '');
});

test('C++ standard and warnings options, and Java lint warnings, take effect', async () => {
  const cpp = '#include <iostream>\nint main() {\n  std::cout << __cplusplus << "\\n";\n  return 0;\n}\n';
  const r17 = await run(once('main.cpp', cpp, 'cpp'));
  assert.equal(r17.status, 'success', JSON.stringify(r17));
  assert.equal(r17.stdout.trim(), '201703');
  const r20 = await run({ ...once('main.cpp', cpp, 'cpp'), options: { standard: 'c++20', optimization: 'O1', warnings: 'none' } });
  assert.equal(r20.status, 'success', JSON.stringify(r20));
  assert.equal(r20.stdout.trim(), '202002');

  const java = 'public class Main {\n  public static void main(String[] args) {\n    String s = (String) "hello";\n    System.out.println(s);\n  }\n}\n';
  const def = await run(once('Main.java', java, 'java'));
  assert.equal(def.status, 'success', JSON.stringify(def));
  assert.equal(def.stdout.trim(), 'hello');
  assert.equal(def.stderr.trim(), '');
  const lint = await run({ ...once('Main.java', java, 'java'), options: { warnings: 'all' } });
  assert.equal(lint.status, 'success', JSON.stringify(lint));
  assert.equal(lint.stdout.trim(), 'hello');
  assert.match(lint.stderr, /warning: \[cast\]/);

  const py = await run({ ...once('main.py', 'print("ok")\n', 'python'), options: {} });
  assert.equal(py.status, 'success');
  assert.equal(py.stdout, 'ok\n');
  const js = await run({ ...once('main.js', 'console.log("ok")\n', 'javascript'), options: {} });
  assert.equal(js.status, 'success');
  assert.equal(js.stdout, 'ok\n');
});

test('project settings are validated and persisted', () => {
  const p = ok('create', { name: 'settings-app', language: 'cpp' });
  assert.deepEqual(p.settings, {});
  assert.deepEqual(ok('open', { id: p.id }).settings, {});

  const settings = {
    compiler: { cpp: { standard: 'c++20', optimization: 'O2', warnings: 'extra' }, c: { standard: 'c11' }, python: {} },
    debugger: { stopOnEntry: true, idleTimeoutSeconds: 120, maxDurationSeconds: 900 },
  };
  const saved = ok('settings', { id: p.id, settings });
  assert.deepEqual(saved.settings, { compiler: { cpp: { standard: 'c++20', optimization: 'O2', warnings: 'extra' }, c: { standard: 'c11' } }, debugger: settings.debugger });
  assert.deepEqual(ok('open', { id: p.id }).settings, saved.settings);

  // Saving files afterwards must not clobber settings.
  ok('save', { id: p.id, files: { 'main.cpp': 'int main(){return 0;}\n' } });
  assert.deepEqual(ok('open', { id: p.id }).settings, saved.settings);

  const cases: [any, string][] = [
    ['settings', 'Invalid project settings'],
    [[], 'Invalid project settings'],
    [{ unknown: 1 }, 'Unknown project setting'],
    [{ compiler: 'fast' }, 'Invalid compiler settings'],
    [{ compiler: { ruby: {} } }, 'Unsupported language in compiler settings'],
    [{ compiler: { cpp: { standard: 'c11' } } }, 'Unsupported standard "c11" for cpp'],
    [{ compiler: { python: { warnings: 'default' } } }, 'Unsupported warnings "default" for python'],
    [{ debugger: 5 }, 'Invalid debugger settings'],
    [{ debugger: { stopOnEntry: 'yes' } }, 'Invalid stop-on-entry setting'],
    [{ debugger: { idleTimeoutSeconds: 4 } }, 'Idle timeout must be 5 to 600 seconds'],
    [{ debugger: { idleTimeoutSeconds: 601 } }, 'Idle timeout must be 5 to 600 seconds'],
    [{ debugger: { idleTimeoutSeconds: 10.5 } }, 'Idle timeout must be 5 to 600 seconds'],
    [{ debugger: { maxDurationSeconds: 9 } }, 'Session limit must be 10 to 3600 seconds'],
    [{ debugger: { maxDurationSeconds: 3601 } }, 'Session limit must be 10 to 3600 seconds'],
    [{ debugger: { threads: 4 } }, 'Unknown debugger setting'],
  ];
  for (const [bad, message] of cases) assert.equal(err('settings', { id: p.id, settings: bad }), message, JSON.stringify(bad));
  assert.deepEqual(ok('open', { id: p.id }).settings, saved.settings);
  assert.equal(err('settings', { id: 'missing', settings: {} }, 404), 'Project not found');

  ok('settings', { id: p.id, settings: {} });
  assert.deepEqual(ok('open', { id: p.id }).settings, {});
});

test('file history records saved versions, restores them and recovers deleted files', () => {
  const p = ok('create', { name: 'history-app', language: 'python', files: { 'main.py': 'print("v1")\n', 'pkg/util.py': 'def f():\n    return 1\n' } });
  let hist = ok('history', { id: p.id });
  assert.deepEqual(hist.files.map((f: any) => f.file).sort(), ['main.py', 'pkg/util.py']);
  const mainVersions = () => ok('history', { id: p.id }).files.find((f: any) => f.file === 'main.py').versions;
  assert.equal(mainVersions().length, 1);

  // Saving identical content does not create a new version.
  ok('save', { id: p.id, files: { 'main.py': 'print("v1")\n', 'pkg/util.py': 'def f():\n    return 1\n' } });
  assert.equal(mainVersions().length, 1);

  ok('save', { id: p.id, files: { 'main.py': 'print("v2")\n', 'pkg/util.py': 'def f():\n    return 1\n' } });
  ok('save', { id: p.id, files: { 'main.py': 'print("v3")\n', 'pkg/util.py': 'def f():\n    return 1\n' } });
  const versions = mainVersions();
  assert.equal(versions.length, 3);
  assert.ok(versions[0].rev > versions[1].rev && versions[1].rev > versions[2].rev);
  assert.equal(versions[0].size, 'print("v3")\n'.length);
  assert.equal(typeof versions[0].at, 'number');

  const oldest = versions[2];
  const got = ok('historyGet', { id: p.id, file: 'main.py', rev: oldest.rev });
  assert.equal(got.content, 'print("v1")\n');
  assert.equal(got.rev, oldest.rev);
  assert.equal(err('historyGet', { id: p.id, file: 'pkg/util.py', rev: oldest.rev }, 404), 'Version not found');
  assert.equal(err('historyGet', { id: p.id, file: '../main.py', rev: oldest.rev }), 'Invalid history request');
  assert.equal(err('historyGet', { id: p.id, file: 'main.py', rev: 'x' }), 'Invalid history request');
  assert.equal(err('historyGet', { id: 'missing', file: 'main.py', rev: 1 }, 404), 'Project not found');

  const restored = ok('restoreFile', { id: p.id, file: 'main.py', rev: oldest.rev });
  assert.equal(restored.files['main.py'], 'print("v1")\n');
  assert.deepEqual(restored.dirs, ['pkg']);
  assert.equal(ok('open', { id: p.id }).files['main.py'], 'print("v1")\n');
  assert.equal(mainVersions().length, 4);
  assert.equal(err('restoreFile', { id: p.id, file: 'main.py', rev: 999999 }, 404), 'Version not found');

  // Deleting a file keeps its versions, so it can be recovered from history.
  ok('save', { id: p.id, files: { 'main.py': 'print("v1")\n' } });
  assert.equal(ok('open', { id: p.id }).files['pkg/util.py'], undefined);
  const utilVersions = ok('history', { id: p.id }).files.find((f: any) => f.file === 'pkg/util.py').versions;
  assert.equal(utilVersions.length, 1);
  const recovered = ok('restoreFile', { id: p.id, file: 'pkg/util.py', rev: utilVersions[0].rev });
  assert.equal(recovered.files['pkg/util.py'], 'def f():\n    return 1\n');
  assert.equal(ok('open', { id: p.id }).files['pkg/util.py'], 'def f():\n    return 1\n');

  // Version count per file is capped at 10.
  for (let i = 0; i < 12; i++) ok('save', { id: p.id, files: { 'main.py': `print("n${i}")\n` } });
  const capped = mainVersions();
  assert.equal(capped.length, 10);
  assert.equal(ok('historyGet', { id: p.id, file: 'main.py', rev: capped[0].rev }).content, 'print("n11")\n');

  ok('delete', { id: p.id });
  assert.equal(err('history', { id: p.id }, 404), 'Project not found');
  const other = ok('create', { name: 'history-fresh', language: 'python' });
  assert.equal(ok('history', { id: other.id }).files.length, 1);
});

test('cross-project content search returns file and line hits with a cap', () => {
  const a = ok('create', { name: 'search-alpha', language: 'python', files: { 'main.py': 'def unique_marker():\n    return 1\n', 'pkg/lib.py': 'UNIQUE_MARKER = 2\n' } });
  const b = ok('create', { name: 'search-beta', language: 'c', files: { 'main.c': '#include <stdio.h>\nint main(void) {\n  printf("unique_marker\\n");\n  return 0;\n}\n' } });
  const r = ok('search', { q: 'unique_marker' });
  assert.equal(r.truncated, false);
  const hits = r.hits.filter((h: any) => h.projectId === a.id || h.projectId === b.id);
  const key = (h: any) => `${h.projectName}:${h.file}:${h.line}`;
  assert.deepEqual(hits.map(key).sort(), ['search-alpha:main.py:1', 'search-alpha:pkg/lib.py:1', 'search-beta:main.c:3']);
  const lib = hits.find((h: any) => h.file === 'pkg/lib.py');
  assert.equal(lib.text, 'UNIQUE_MARKER = 2');
  assert.equal(hits.find((h: any) => h.projectId === b.id).language, 'c');
  assert.equal(ok('search', { q: 'UNIQUE_MARKER' }).hits.filter((h: any) => h.projectId === a.id).length, 2);
  assert.deepEqual(ok('search', { q: 'zzz-no-such-text-zzz' }).hits, []);
  assert.equal(err('search', { q: '' }), 'Search text must be 1 to 100 characters');
  assert.equal(err('search', { q: '   ' }), 'Search text must be 1 to 100 characters');
  assert.equal(err('search', { q: 'x'.repeat(101) }), 'Search text must be 1 to 100 characters');
  assert.equal(err('search', { q: 5 }), 'Search text must be 1 to 100 characters');

  const big = Array.from({ length: 215 }, (_, i) => `needle_line_${i}`).join('\n') + '\n';
  const c = ok('create', { name: 'search-big', language: 'python', files: { 'main.py': big } });
  const capped = ok('search', { q: 'needle_line_' });
  assert.equal(capped.hits.length, 200);
  assert.equal(capped.truncated, true);
  assert.ok(capped.hits.every((h: any) => h.projectId === c.id));
  ok('delete', { id: c.id });
  assert.equal(ok('search', { q: 'needle_line_' }).truncated, false);
});
