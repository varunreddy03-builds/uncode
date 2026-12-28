// Unit tests for the pure browser-side modules (web/app/diagnostics.ts and web/app/lib.ts).
// They are plain TypeScript with no React or DOM dependency at import time, so Node can load them directly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { goodPath, goodDir, parents } from './paths.ts';

const web = new URL('../web/app/', import.meta.url);
const { parseDiagnostics } = await import(new URL('diagnostics.ts', web).href);
const lib = await import(new URL('lib.ts', web).href);

test('parseDiagnostics reads GCC C errors and warnings with columns', () => {
  const stderr = 'src/main.c: In function ‘main’:\n' +
    'src/main.c:4:3: error: expected ‘,’ or ‘;’ before ‘printf’\n' +
    '    4 |   printf("%d\\n", x);\n' +
    '      |   ^~~~~~\n' +
    'src/main.c:3:7: warning: unused variable ‘x’ [-Wunused-variable]\n' +
    '    3 |   int x = 1\n' +
    '      |       ^\n';
  const d = parseDiagnostics(stderr, ['src/main.c']);
  assert.deepEqual(d, [
    { file: 'src/main.c', line: 4, column: 3, severity: 'error', message: 'expected ‘,’ or ‘;’ before ‘printf’' },
    { file: 'src/main.c', line: 3, column: 7, severity: 'warning', message: 'unused variable ‘x’ [-Wunused-variable]' },
  ]);
});

test('parseDiagnostics reads G++ errors and ignores toolchain noise', () => {
  const stderr = 'src/main.cpp: In function ‘int main()’:\n' +
    'src/main.cpp:2:11: error: expected primary-expression before ‘;’ token\n' +
    '    2 |   int y = ;\n' +
    '      |           ^\n' +
    '/usr/include/c++/13/iostream:41:10: fatal error: missing header: No such file\n' +
    'src/other.cpp:9:1: error: file that is not part of the project\n';
  const d = parseDiagnostics(stderr, ['src/main.cpp']);
  assert.deepEqual(d, [{ file: 'src/main.cpp', line: 2, column: 11, severity: 'error', message: 'expected primary-expression before ‘;’ token' }]);
  assert.match(stderr, /fatal error/);
});

test('parseDiagnostics reads Python compile() SyntaxError output', () => {
  const stderr = '  File "src/main.py", line 2\n    def (\n        ^\nSyntaxError: invalid syntax\n';
  const d = parseDiagnostics(stderr, ['src/main.py']);
  assert.deepEqual(d, [{ file: 'src/main.py', line: 2, severity: 'error', message: 'SyntaxError: invalid syntax' }]);
});

test('parseDiagnostics reads javac errors without a column', () => {
  const stderr = 'src/Main.java:3: error: incompatible types: String cannot be converted to int\n    int x = "s";\n            ^\n1 error\n';
  const d = parseDiagnostics(stderr, ['src/Main.java']);
  assert.deepEqual(d, [{ file: 'src/Main.java', line: 3, severity: 'error', message: 'incompatible types: String cannot be converted to int' }]);
});

test('parseDiagnostics reads node --check SyntaxError output with caret column', () => {
  const stderr = '/w/src/main.js:2\nconst b = ;\n          ^\n\nSyntaxError: Unexpected token \';\'\n' +
    '    at wrapSafe (node:internal/modules/cjs/loader:1281:20)\n    at checkSyntax (node:internal/main/check_syntax:72:3)\n\nNode.js v22.22.1\n';
  const d = parseDiagnostics(stderr, ['src/main.js']);
  assert.equal(d.length, 1);
  assert.equal(d[0].file, 'src/main.js');
  assert.equal(d[0].line, 2);
  assert.equal(d[0].column, 11);
  assert.equal(d[0].severity, 'error');
  assert.equal(d[0].message, "SyntaxError: Unexpected token ';'");
});

test('parseDiagnostics handles empty, noise-only and adversarial input', () => {
  assert.deepEqual(parseDiagnostics('', ['src/main.c']), []);
  assert.deepEqual(parseDiagnostics('hello world\nnothing to see here\n', ['src/main.c']), []);
  assert.deepEqual(parseDiagnostics('src/main.c:0:1: error: line zero\n', ['src/main.c']), []);
  assert.deepEqual(parseDiagnostics('src/main.c:3:1: error: wrong file\n', ['src/lib.c']), []);
  // Path traversal / absolute paths never resolve to a project file even if they end with a known name.
  assert.deepEqual(parseDiagnostics('/etc/src/main.c:3:1: error: outside\n', ['src/main.c']), []);
  // Long messages are trimmed and the message fallback is used for empty text.
  const long = parseDiagnostics(`src/main.c:1:1: error: ${'x'.repeat(400)}\nsrc/main.c:2:1: warning: ${''}\n`, ['src/main.c']);
  assert.equal(long.length, 2);
  assert.equal(long[0].message.length, 300);
  assert.equal(long[1].message, 'Warning');
});

test('parseDiagnostics caps the number of diagnostics at 100', () => {
  const text = Array.from({ length: 150 }, (_, i) => `src/main.c:${i + 1}:1: warning: w${i}`).join('\n');
  const d = parseDiagnostics(text, ['src/main.c']);
  assert.equal(d.length, 100);
  assert.equal(d[99].line, 100);
});

const CORPUS_FILES = [
  'main.c', 'src/util/math.cpp', 'include/math.hpp', 'a/b/c/d/e.js', '_private_1.py', 'dot-name_1.txt',
  'con1.txt', 'console.py', `${'x'.repeat(41)}.java`, 'src/x.PY', 'file.exe', 'noext', 'a.b.c',
  '../evil.py', 'src/../../x.py', '/abs.py', 'src/x.py/x', 'a\\b.py', 'a//b.py', './main.py', 'a/./b.py',
  '.hidden.py', '-flag.py', 'CON.py', 'nul.txt', 'con.c', 'a/con.txt', 'dir../x.py', 'main.py/', ' main.py',
  'main.py ', 'main\n.py', 'C:/x.py', '', 'src/', '..', 'main.py/..', `${'x'.repeat(100)}.py`,
  `${'a'.repeat(41)}/${'b'.repeat(41)}/${'c'.repeat(41)}/m.py`, 'a/b/c/d/e/f.py', 'con1.py', 'lpt9.c', 'com0.txt',
];
const CORPUS_DIRS = [
  'src', 'src/util', 'a/b/c/d/e', '_x', 'my-dir', '', '../a', '/a', 'a/', 'a//b', 'a\\b', '.x', 'x-', '-x',
  'a/b/c/d/e/f', 'CON', 'nul', 'con1', 'console', 'a/con', 'a.b', `${'x'.repeat(101)}`, 'src/util/',
];

test('web/lib.ts path validation mirrors runner/paths.ts on a shared corpus', () => {
  for (const f of CORPUS_FILES) {
    assert.equal(lib.validFile(f), goodPath(f), `file ${JSON.stringify(f)}`);
    if (goodPath(f)) assert.deepEqual(lib.parentsOf(f), parents(f), `parents ${f}`);
  }
  for (const d of CORPUS_DIRS) {
    assert.equal(lib.validDir(d), goodDir(d), `dir ${JSON.stringify(d)}`);
  }
  // Spot-check that the corpus actually exercises both outcomes.
  assert.equal(CORPUS_FILES.filter(f => goodPath(f)).length > 5, true);
  assert.equal(CORPUS_FILES.filter(f => !goodPath(f)).length > 5, true);
  assert.equal(CORPUS_DIRS.filter(d => goodDir(d)).length > 5, true);
  assert.equal(CORPUS_DIRS.filter(d => !goodDir(d)).length > 5, true);
});

test('allDirs returns sorted implicit parents plus explicit (possibly empty) folders', () => {
  const dirs = lib.allDirs({ 'src/util/math.cpp': '', 'main.py': '' }, ['docs', 'assets/img']);
  assert.deepEqual(dirs, ['assets', 'assets/img', 'docs', 'src', 'src/util']);
  assert.deepEqual(lib.allDirs({}, []), []);
  assert.deepEqual(lib.allDirs({ 'a/b/c/d/e.py': '' }, []), ['a', 'a/b', 'a/b/c', 'a/b/c/d']);
});

test('project name, language detection and recency formatting', () => {
  assert.equal(lib.validProjectName('My Project'), true);
  assert.equal(lib.validProjectName('  padded  '), true);
  assert.equal(lib.validProjectName(''), false);
  assert.equal(lib.validProjectName('   '), false);
  assert.equal(lib.validProjectName('a'.repeat(80)), true);
  assert.equal(lib.validProjectName('a'.repeat(81)), false);
  assert.equal(lib.validProjectName('bad\nname'), false);
  assert.equal(lib.validProjectName('t\u0000x'), false);

  assert.equal(lib.langOf('src/main.cpp'), 'cpp');
  assert.equal(lib.langOf('include/math.hpp'), 'cpp');
  assert.equal(lib.langOf('main.c'), 'c');
  assert.equal(lib.langOf('util.h'), 'c');
  assert.equal(lib.langOf('main.py'), 'python');
  assert.equal(lib.langOf('Main.java'), 'java');
  assert.equal(lib.langOf('app.js'), 'javascript');
  assert.equal(lib.langOf('notes.txt'), null);
  assert.equal(lib.entryLanguage('notes.txt'), null);
  assert.equal(lib.entryLanguage('src/main.cpp'), 'cpp');
  assert.equal(lib.entryLanguage('include/math.hpp'), null);
  assert.equal(lib.debugLanguage('src/main.cpp'), 'cpp');
  assert.equal(lib.debugLanguage('app.js'), 'javascript');
  assert.equal(lib.debugLanguage('notes.txt'), null);
  assert.equal(lib.monacoLanguage('src/main.cpp'), 'cpp');
  assert.equal(lib.monacoLanguage('include/math.hpp'), 'cpp');
  assert.equal(lib.monacoLanguage('app.js'), 'javascript');
  assert.equal(lib.monacoLanguage('notes.txt'), 'plaintext');
  assert.deepEqual(lib.DEBUG_LABEL, { c: 'GDB', cpp: 'GDB', python: 'bdb', java: 'JDI', javascript: 'Node inspector' });
  for (const l of lib.LANGS) {
    assert.equal(lib.validFile(lib.TEMPLATES[l].name), true, `template ${l}`);
    assert.equal(lib.entryLanguage(lib.TEMPLATES[l].name), l, `template language ${l}`);
  }

  const now = Date.now();
  assert.equal(lib.formatWhen(now), 'just now');
  assert.match(lib.formatWhen(now - 5 * 60_000), /^5 min ago$/);
  assert.match(lib.formatWhen(now - 3 * 3600_000), /^3 h ago$/);
  assert.equal(typeof lib.formatWhen(now - 3 * 86400_000), 'string');
});

test('saved/draft comparison helpers detect edits, deletions and folder changes', () => {
  const a = { 'main.py': 'print(1)\n', 'src/u.py': 'x = 1\n' };
  assert.equal(lib.sameFiles(a, { ...a }), true);
  assert.equal(lib.sameFiles(a, { ...a, 'main.py': 'print(2)\n' }), false);
  assert.equal(lib.sameFiles(a, { 'main.py': 'print(1)\n' }), false);
  assert.equal(lib.sameFiles(a, { ...a, 'new.py': '' }), false);
  // Folder lists are always normalised with allDirs (sorted), so comparison is positional.
  assert.equal(lib.sameDirs(lib.allDirs({ 'b/x.py': '', 'a/y.py': '' }, []), lib.allDirs({ 'a/y.py': '', 'b/x.py': '' }, [])), true);
  assert.equal(lib.sameDirs(['a', 'b'], ['b', 'a']), false);
  assert.equal(lib.sameDirs(['a'], ['a', 'b']), false);
});

test('web COMPILE_OPTIONS mirrors the runner compiler option whitelist', async () => {
  const { OPTION_SPECS } = await import('./languages.ts');
  assert.deepEqual(Object.keys(OPTION_SPECS).sort(), [...lib.LANGS].sort());
  assert.deepEqual(lib.COMPILE_OPTIONS, OPTION_SPECS);
  for (const l of lib.LANGS) assert.deepEqual(lib.COMPILE_OPTIONS[l], OPTION_SPECS[l], l);
});

test('moveEntry moves files and folders and rejects unsafe or colliding moves', () => {
  const files: Record<string, string> = { 'main.c': 'm', 'src/util.c': 'u', 'src/deep/x.c': 'x', 'notes.txt': 'n', 'pkg/sub/a.py': 'a' };
  const dirs = lib.allDirs(files, ['docs']);
  const snapshot = JSON.stringify({ files, dirs });

  // File to the project root.
  let r: any = lib.moveEntry(files, dirs, 'src/util.c', '');
  assert.ok(!('error' in r));
  assert.equal(r.target, 'util.c');
  assert.equal(r.files['util.c'], 'u');
  assert.equal('src/util.c' in r.files, false);
  assert.equal(r.files['src/deep/x.c'], 'x');
  assert.deepEqual(r.dirs, ['docs', 'pkg', 'pkg/sub', 'src', 'src/deep']);

  // File into a folder (including an empty one).
  r = lib.moveEntry(files, dirs, 'main.c', 'docs');
  assert.ok(!('error' in r));
  assert.equal(r.target, 'docs/main.c');
  assert.deepEqual(Object.keys(r.files).sort(), ['docs/main.c', 'notes.txt', 'pkg/sub/a.py', 'src/deep/x.c', 'src/util.c']);
  r = lib.moveEntry(files, dirs, 'notes.txt', 'pkg/sub');
  assert.ok(!('error' in r));
  assert.equal(r.target, 'pkg/sub/notes.txt');
  assert.deepEqual(r.dirs, ['docs', 'pkg', 'pkg/sub', 'src', 'src/deep']);

  // Folder into another folder keeps its children and drops the old path.
  r = lib.moveEntry(files, dirs, 'src', 'docs');
  assert.ok(!('error' in r));
  assert.equal(r.target, 'docs/src');
  assert.deepEqual(Object.keys(r.files).sort(), ['docs/src/deep/x.c', 'docs/src/util.c', 'main.c', 'notes.txt', 'pkg/sub/a.py']);
  assert.deepEqual(r.dirs, ['docs', 'docs/src', 'docs/src/deep', 'pkg', 'pkg/sub']);

  // Nested folder to the root.
  r = lib.moveEntry(files, dirs, 'pkg/sub', '');
  assert.ok(!('error' in r));
  assert.equal(r.target, 'sub');
  assert.equal(r.files['sub/a.py'], 'a');
  assert.equal('pkg/sub/a.py' in r.files, false);
  assert.deepEqual(r.dirs, lib.allDirs(r.files, ['docs', 'pkg', 'sub', 'src', 'src/deep']));

  const err = (res: any) => res.error as string;
  assert.equal(err(lib.moveEntry(files, dirs, 'src/util.c', 'src')), 'The item is already in that folder.');
  assert.equal(err(lib.moveEntry(files, dirs, 'src', 'src/deep')), 'A folder cannot be moved inside itself.');
  assert.equal(err(lib.moveEntry(files, dirs, 'src', 'src')), 'A folder cannot be moved inside itself.');
  assert.equal(err(lib.moveEntry(files, dirs, 'src/deep', 'src')), 'The item is already in that folder.');
  assert.equal(err(lib.moveEntry(files, dirs, 'main.c', 'nope')), 'Folder "nope" does not exist.');
  assert.equal(err(lib.moveEntry(files, dirs, 'main.c', '../etc')), 'Invalid destination folder.');
  assert.equal(err(lib.moveEntry(files, dirs, 'main.c', 'src/util.c')), 'Invalid destination folder.');
  assert.equal(err(lib.moveEntry(files, dirs, 'ghost.c', '')), '"ghost.c" was not found.');
  assert.equal(err(lib.moveEntry(files, dirs, '../main.c', '')), '"../main.c" was not found.');
  assert.equal(err(lib.moveEntry(files, dirs, '', '')), 'Nothing to move.');
  assert.equal(err(lib.moveEntry({ 'a.c': '1', 'docs/a.c': '2' }, ['docs'], 'a.c', 'docs')), '"docs/a.c" already exists.');
  assert.equal(err(lib.moveEntry({ 'src/b.c': '1', 'docs/src/keep.txt': 'k' }, ['docs/src'], 'src', 'docs')), '"docs/src" already exists.');
  // Moving deep folders can exceed the maximum path depth.
  const deepFiles = { 'a/b/c/d/x.c': 'x' };
  const deepDirs = lib.allDirs(deepFiles, ['p/q/r']);
  assert.equal(err(lib.moveEntry(deepFiles, deepDirs, 'a/b/c', 'p/q/r')), 'Moving "a/b/c" here would create an invalid path "p/q/r/c/d/x.c".');
  // Inputs are never mutated.
  assert.equal(JSON.stringify({ files, dirs }), snapshot);
});

test('editor settings: new defaults, theme resolution and saved settings', () => {
  assert.deepEqual(lib.DEFAULT_SETTINGS, {
    fontSize: 14, tabSize: 4, minimap: false, wordWrap: false, autoSave: false,
    editorTheme: 'auto', folding: true, bracketMatching: true, autoIndent: true, layout: 'default',
  });
  assert.equal(lib.resolveTheme('auto', true), 'vs-dark');
  assert.equal(lib.resolveTheme('auto', false), 'vs');
  assert.equal(lib.resolveTheme('hc-black', false), 'hc-black');
  assert.equal(lib.resolveTheme('vs', true), 'vs');

  // Without a browser storage object the defaults are returned.
  assert.deepEqual(lib.loadSettings(), lib.DEFAULT_SETTINGS);

  const store: Record<string, string> = {};
  (globalThis as any).localStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = String(v); },
    removeItem: (k: string) => { delete store[k]; },
  };
  try {
    // Settings saved by the earlier editor (no theme/folding/layout fields) keep their values and gain defaults.
    store['uncode-settings'] = JSON.stringify({ fontSize: 16, tabSize: 2, minimap: true, wordWrap: true, autoSave: false });
    assert.deepEqual(lib.loadSettings(), { ...lib.DEFAULT_SETTINGS, fontSize: 16, tabSize: 2, minimap: true, wordWrap: true });

    // New settings round-trip through saveSettings/loadSettings.
    const full = { ...lib.DEFAULT_SETTINGS, editorTheme: 'hc-black' as const, folding: false, bracketMatching: false, autoIndent: false, layout: 'split' as const };
    lib.saveSettings(full);
    assert.deepEqual(lib.loadSettings(), full);

    // Invalid stored values fall back to defaults; boolean flags must be real booleans.
    store['uncode-settings'] = JSON.stringify({ fontSize: 99, tabSize: 3, editorTheme: 'neon', folding: 'yes', bracketMatching: 0, autoIndent: null, layout: 'grid' });
    assert.deepEqual(lib.loadSettings(), lib.DEFAULT_SETTINGS);
  } finally {
    delete (globalThis as any).localStorage;
  }
});

test('validJump accepts only well-formed jump targets for the current project', () => {
  assert.deepEqual(lib.validJump({ projectId: 'p1', file: 'src/main.c', line: 12, column: 4 }, 'p1'), { projectId: 'p1', file: 'src/main.c', line: 12, column: 4 });
  assert.deepEqual(lib.validJump({ projectId: 'p1', file: 'main.py', line: 3 }, 'p1'), { projectId: 'p1', file: 'main.py', line: 3, column: 1 });
  assert.deepEqual(lib.validJump({ projectId: null, file: 'main.py', line: 1, column: 0 }, null), { projectId: null, file: 'main.py', line: 1, column: 1 });
  for (const bad of [
    { projectId: 'other', file: 'main.py', line: 1 }, { projectId: null, file: 'main.py', line: 1 }, { file: 'main.py', line: 1 },
    { projectId: 'p1', file: '../x.py', line: 1 }, { projectId: 'p1', file: 'main.py', line: 0 }, { projectId: 'p1', file: 'main.py', line: 1.5 },
    { projectId: 'p1', file: 'main.py', line: '1' }, { projectId: 'p1', line: 1 }, 'main.py', null, [], { projectId: 'p1', file: 'main.py' },
  ]) assert.equal(lib.validJump(bad, 'p1'), null, JSON.stringify(bad));
  assert.equal(lib.validJump({ projectId: 'p1', file: 'main.py', line: 1 }, null), null);
  assert.equal(lib.validJump({ projectId: 'p1', file: 'main.py', line: 1 }, 'p2'), null);
});
