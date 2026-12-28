import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
process.env.UNCODE_DB = ':memory:';
const { projects } = await import('./projects.ts');
const { PROJECT_TEMPLATES } = await import('./templates.ts');
const { goodPath, goodDir, parents } = await import('./paths.ts');
const { validate, run } = await import('./runner.ts');

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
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

test('templates: create projects for all five languages', () => {
  assert.deepEqual(Object.keys(PROJECT_TEMPLATES).sort(), ['c', 'cpp', 'java', 'javascript', 'python']);
  for (const [lang, t] of Object.entries(PROJECT_TEMPLATES)) {
    assert.ok(goodPath(t.name), t.name);
    const p = ok('create', { name: `tmpl-${lang}`, language: lang });
    assert.equal(p.language, lang);
    assert.deepEqual(p.files, { [t.name]: t.content });
    assert.deepEqual(p.dirs, []);
    assert.match(p.id, /^[\w-]{1,64}$/);
    for (const k of ['created', 'updated', 'opened']) assert.equal(typeof p[k], 'number');
    assert.equal(validate({ language: lang, entry: t.name, files: [{ name: t.name, content: t.content }] }), null);
  }
});

test('templates compile and run in Docker workers', async () => {
  for (const [lang, t] of Object.entries(PROJECT_TEMPLATES)) {
    const r = await run({ language: lang as any, entry: t.name, files: [{ name: t.name, content: t.content }] });
    assert.equal(r.status, 'success', `${lang}: ${JSON.stringify(r)}`);
    assert.equal(r.stdout, 'Hello World\n', lang);
  }
});

test('create validates names, languages and file maps', () => {
  for (const name of ['', '   ', 'x'.repeat(81), 'bad\nname', 'tab\tname', 5, null, undefined, ['a']]) {
    assert.equal(err('create', { name, language: 'python' }), 'Invalid project', `name ${JSON.stringify(name)}`);
  }
  for (const language of ['ruby', 'go', '', 'constructor', 'toString', '__proto__', null, undefined, 7]) {
    assert.equal(err('create', { name: 'p', language }), 'Invalid project', `language ${String(language)}`);
  }
  const trimmed = ok('create', { name: '  spaced name  ', language: 'python' });
  assert.equal(trimmed.name, 'spaced name');
  const unicode = ok('create', { name: 'Café ☕ プロジェクト', language: 'python' });
  assert.equal(unicode.name, 'Café ☕ プロジェクト');
  const longest = ok('create', { name: 'y'.repeat(80), language: 'c' });
  assert.equal(longest.name.length, 80);

  assert.equal(err('create', { name: 'p', language: 'python', files: {} }), 'Invalid project files');
  assert.equal(err('create', { name: 'p', language: 'python', files: [] }), 'Invalid project files');
  assert.equal(err('create', { name: 'p', language: 'python', files: 'x' }), 'Invalid project files');
  assert.equal(err('create', { name: 'p', language: 'python', files: { 'main.py': 5 } }), 'Invalid project files');
  assert.equal(err('create', { name: 'p', language: 'python', files: { 'main.py': 'x', '../evil.py': 'y' } }), 'Invalid project files');
});

test('nested files and folders are normalized and saved', () => {
  const files = { 'main.cpp': 'int main(){return 0;}\n', 'src/util/math.cpp': 'int add(int a,int b){return a+b;}\n', 'include/math.hpp': 'int add(int,int);\n' };
  const p = ok('create', { name: 'nested', language: 'cpp', files, dirs: ['include', 'src/util'] });
  assert.deepEqual(p.dirs, ['include', 'src', 'src/util']);
  const saved = ok('save', { id: p.id, files: { ...files, 'src/util/math.cpp': 'int add(int a,int b){return a+b+0;}\n' } });
  assert.deepEqual(saved.dirs, ['include', 'src', 'src/util']);
  const reopened = ok('open', { id: p.id });
  assert.equal(reopened.files['src/util/math.cpp'], 'int add(int a,int b){return a+b+0;}\n');
  assert.deepEqual(reopened.dirs, ['include', 'src', 'src/util']);

  // Explicit empty folders are persisted when passed, and kept when omitted on save.
  const withDocs = ok('save', { id: p.id, files: { 'main.cpp': 'int main(){return 0;}\n' }, dirs: ['docs'] });
  assert.deepEqual(withDocs.dirs, ['docs']);
  const kept = ok('save', { id: p.id, files: { 'main.cpp': 'int main(){return 1;}\n' } });
  assert.deepEqual(kept.dirs, ['docs']);
  assert.deepEqual(ok('open', { id: p.id }).dirs, ['docs']);

  // Missing parent folders are implied by the file path itself.
  const implied = ok('create', { name: 'implied', language: 'python', files: { 'a/b/c/d/e.py': 'print(1)\n' } });
  assert.deepEqual(implied.dirs, ['a', 'a/b', 'a/b/c', 'a/b/c/d']);
  assert.deepEqual(parents('a/b/c/d/e.py'), ['a', 'a/b', 'a/b/c', 'a/b/c/d']);
});

test('paths cannot escape the workspace', () => {
  const bad = ['../evil.py', 'src/../../x.py', '/abs.py', 'a\\b.py', 'a//b.py', './main.py', 'a/./b.py', '.hidden.py', '-flag.py',
    'CON.py', 'nul.txt', 'con.c', 'a/con.txt', 'file.exe', 'noext', 'a.b.c', 'x'.repeat(100) + '.py', 'a/b/c/d/e/f.py', 'dir../x.py',
    'main.py/', ' main.py', 'main.py ', 'main\n.py', 'C:/x.py', 'src/x.PY', '', 'src/', '..', 'main.py/..'];
  const longPath = 'a'.repeat(41) + '/' + 'b'.repeat(41) + '/' + 'c'.repeat(41) + '/m.py';
  assert.ok(longPath.length > 100);
  for (const p of bad.concat([longPath])) assert.equal(goodPath(p), false, `goodPath(${JSON.stringify(p)})`);
  for (const p of ['src/util/math.hpp', 'a/b/c/d/e.js', '_private_1.py', 'dot-name_1.txt', 'con1.txt', 'console.py', 'x'.repeat(41) + '.java']) assert.equal(goodPath(p), true, `goodPath(${JSON.stringify(p)})`);

  const badDirs = ['', '../a', '/a', 'a/', 'a//b', 'a\\b', '.x', '-x', 'a/b/c/d/e/f', 'CON', 'nul', 'x'.repeat(101), 'a/con', 'a.b'];
  for (const d of badDirs) assert.equal(goodDir(d), false, `goodDir(${JSON.stringify(d)})`);
  for (const d of ['src', 'src/util', 'a/b/c/d/e', '_x', 'my-dir']) assert.equal(goodDir(d), true, `goodDir(${JSON.stringify(d)})`);

  const base = { name: 'v', language: 'python' };
  assert.equal(err('create', { ...base, files: { '../escape.py': 'x' } }), 'Invalid project files');
  assert.equal(err('create', { ...base, files: { 'a\\b.py': 'x' } }), 'Invalid project files');
  const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`f${i}.py`, 'x']));
  assert.equal(err('create', { ...base, files: many }), 'Invalid project files');
  const big = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`f${i}.py`, 'x'.repeat(80_000)]));
  assert.equal(err('create', { ...base, files: big }), 'Invalid project files');
  assert.equal(err('create', { ...base, files: { 'main.py': 'x' }, dirs: ['../up'] }), 'Invalid folders');
  assert.equal(err('create', { ...base, files: { 'main.py': 'x' }, dirs: 'src' }), 'Invalid folders');
  const manyDirs = Array.from({ length: 51 }, (_, i) => `d${i}`);
  assert.equal(err('create', { ...base, files: { 'main.py': 'x' }, dirs: manyDirs }), 'Invalid folders');

  const p = ok('create', { ...base, files: { 'main.py': 'print(1)\n' } });
  assert.equal(err('save', { id: p.id, files: { '../escape.py': 'x' } }), 'Invalid project files');
  assert.equal(err('save', { id: p.id, files: { 'src/../../x.py': 'x' } }), 'Invalid project files');
  assert.equal(err('save', { id: p.id, files: { '/etc/passwd.py': 'x' } }), 'Invalid project files');
  assert.equal(err('save', { id: p.id, files: { 'main.py': 'x' }, dirs: ['a/../b'] }), 'Invalid folders');
  assert.equal(ok('open', { id: p.id }).files['main.py'], 'print(1)\n');

  // The same rules apply to run/compile/debug/terminal requests.
  assert.match(String(validate({ language: 'python' as any, entry: '../main.py', files: [{ name: '../main.py', content: 'x' }] }) ?? ''), /./);
  assert.match(String(validate({ language: 'python' as any, entry: 'a/../../b.py', files: [{ name: 'a/../../b.py', content: 'x' }] }) ?? ''), /./);
  assert.match(String(validate({ language: 'python' as any, entry: 'a\\b.py', files: [{ name: 'a\\b.py', content: 'x' }] }) ?? ''), /./);
  assert.equal(validate({ language: 'python' as any, entry: 'src/lib/main.py', files: [{ name: 'src/lib/main.py', content: 'print(1)\n' }] }), null);
});

test('open, rename, delete, search and recency ordering', async () => {
  const a = ok('create', { name: 'Alpha App', language: 'python' });
  await sleep(5);
  const b = ok('create', { name: 'Beta Tool', language: 'cpp' });
  await sleep(5);
  const opened = ok('open', { id: a.id });
  assert.ok(opened.opened > b.opened);

  let list = ok('list', {}).projects;
  assert.deepEqual(list.slice(0, 2).map((x: any) => x.id), [a.id, b.id]);
  assert.equal(list[0].name, 'Alpha App');
  assert.equal(list[0].fileCount, 1);
  assert.equal(list.find((x: any) => x.id === a.id).files, undefined);

  assert.deepEqual(ok('list', { q: 'beta' }).projects.map((x: any) => x.id), [b.id]);
  assert.deepEqual(ok('list', { q: 'ALPHA' }).projects.map((x: any) => x.id), [a.id]);
  assert.ok(ok('list', { q: 'python' }).projects.some((x: any) => x.id === a.id));
  assert.ok(ok('list', { q: 'cpp' }).projects.some((x: any) => x.id === b.id));
  assert.deepEqual(ok('list', { q: 'zzz-no-match' }).projects, []);
  assert.deepEqual(ok('list', { q: '   ' }).projects.map((x: any) => x.id), list.map((x: any) => x.id));

  assert.equal(ok('rename', { id: b.id, name: '  Gamma  ' }).name, 'Gamma');
  assert.equal(ok('open', { id: b.id }).name, 'Gamma');
  assert.equal(err('rename', { id: b.id, name: '' }), 'Invalid project name');
  assert.equal(err('rename', { id: 'missing', name: 'ok' }, 404), 'Project not found');
  assert.equal(err('open', { id: 'missing' }, 404), 'Project not found');
  assert.equal(err('open', { id: '../x' }, 404), 'Project not found');
  assert.equal(err('open', { id: 123 }, 404), 'Project not found');
  assert.equal(err('open', {}, 404), 'Project not found');
  assert.equal(err('save', { id: 'missing', files: { 'main.py': 'x' } }, 404), 'Project not found');
  assert.equal(err('nope', {}, 404), 'Not found');
  assert.equal(err('nope', { id: a.id }, 404), 'Not found');

  ok('delete', { id: b.id });
  assert.ok(!ok('list', {}).projects.some((x: any) => x.id === b.id));
  assert.equal(err('open', { id: b.id }, 404), 'Project not found');
  assert.equal(err('delete', { id: b.id }, 404), 'Project not found');
});

test('at most 200 projects can be stored', () => {
  const before = ok('list', {}).projects.length;
  for (let i = before; i < 200; i++) ok('create', { name: `bulk-${i}`, language: 'python' });
  assert.equal(ok('list', {}).projects.length, 200);
  assert.equal(err('create', { name: 'one-too-many', language: 'python' }), 'Limit of 200 projects');
  assert.equal(ok('list', {}).projects.length, 200);
});

test('projects persist across runner restarts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'uncode-projects-test-'));
  const db = join(dir, 'projects.db');
  const mod = pathToFileURL(join(import.meta.dirname, 'projects.ts')).href;
  const child = (action: string, body: unknown) => {
    const script = `import { projects } from ${JSON.stringify(mod)}; const [c, o] = projects(${JSON.stringify(action)}, JSON.parse(process.env.UNCODE_BODY)); console.log(JSON.stringify({ c, o }));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: import.meta.dirname, env: { ...process.env, UNCODE_DB: db, UNCODE_BODY: JSON.stringify(body) }, encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split('\n').pop()!);
  };
  try {
    const created = child('create', { name: 'persisted', language: 'python', files: { 'main.py': 'print("v1")\n', 'pkg/util.py': 'def f():\n    return 1\n' } });
    assert.equal(created.c, 200);
    const id = created.o.id as string;
    const listed = child('list', {});
    assert.equal(listed.c, 200);
    assert.ok(listed.o.projects.some((p: any) => p.id === id && p.name === 'persisted' && p.fileCount === 2));
    const opened = child('open', { id });
    assert.equal(opened.o.files['pkg/util.py'], 'def f():\n    return 1\n');
    assert.deepEqual(opened.o.dirs, ['pkg']);
    const saved = child('save', { id, files: { 'main.py': 'print("v2")\n', 'pkg/util.py': 'def f():\n    return 2\n' } });
    assert.equal(saved.c, 200);
    const reopened = child('open', { id });
    assert.equal(reopened.o.files['main.py'], 'print("v2")\n');
    assert.equal(reopened.o.files['pkg/util.py'], 'def f():\n    return 2\n');
    assert.deepEqual(reopened.o.dirs, ['pkg']);
    const renamed = child('rename', { id, name: 'persisted-2' });
    assert.equal(renamed.o.name, 'persisted-2');
    const deleted = child('delete', { id });
    assert.equal(deleted.c, 200);
    assert.deepEqual(child('list', {}).o.projects, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
