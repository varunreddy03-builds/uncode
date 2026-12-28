import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { lsp } from './lsp.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const lspContainers = () => sh('docker', ['ps', '-aq', '--filter', 'label=uncode.role=lsp']).trim().split('\n').filter(Boolean);
const lspDirs = () => readdirSync(tmpdir()).filter(n => n.startsWith('uncode-lsp-'));
type Files = { name: string; content: string }[];
type Session = { id: string; language: string; server: string; version: string; capabilities: Record<string, boolean> };

async function startSession(language: string, files: Files): Promise<Session> {
  const [code, out] = await lsp('start', { language, files });
  assert.equal(code, 200, JSON.stringify(out));
  return out as Session;
}
const req = (id: string, method: string, params: Record<string, unknown>) => lsp('request', { id, method, params }) as Promise<[number, any]>;
async function ok(id: string, method: string, params: Record<string, unknown>) {
  const [code, out] = await req(id, method, params);
  assert.equal(code, 200, `${method}: ${JSON.stringify(out)}`);
  return out.result;
}
async function openAll(id: string, files: Files) {
  for (const f of files) assert.equal((await req(id, 'textDocument/didOpen', { file: f.name, text: f.content }))[0], 200, `didOpen ${f.name}`);
}
async function poll(id: string) {
  const [code, out] = await lsp('poll', { id }) as [number, any];
  assert.equal(code, 200, JSON.stringify(out));
  return out;
}
async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms: number, what: string | (() => string)): Promise<T> {
  const end = Date.now() + ms;
  let last = '';
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { last = ` (${String((e as Error)?.message ?? e)})`; }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${typeof what === 'function' ? what() : what}${last}`);
}
async function waitDiagnostics(id: string, file: string, pred: (d: any[]) => boolean, ms = 15_000) {
  return waitFor(async () => {
    const p = await poll(id);
    if (!p.alive) throw new Error(`session died: ${p.error ?? 'exited'}`);
    const list: any[] = p.diagnostics[file] ?? [];
    return pred(list) ? list : null;
  }, ms, `diagnostics for ${file}`);
}
const waitGone = (ms = 12_000) => waitFor(async () => (lspContainers().length === 0 && lspDirs().length === 0 ? true : null), ms,
  () => `containers/dirs cleanup (containers=${lspContainers().join(',') || 'none'} dirs=${lspDirs().join(',') || 'none'})`);
const range = (d: any) => ({ startLine: d.line - 1, startCharacter: d.col - 1, endLine: d.endLine - 1, endCharacter: d.endCol - 1 });

test('c: real clangd session covers diagnostics, hover, completion, definition, references, signature help, code actions, rename, formatting and symbols', async () => {
  const files: Files = [
    { name: 'util.h', content: 'int add(int a, int b);\n' },
    { name: 'util.c', content: '#include "util.h"\n\nint add(int a, int b) {\n  return a + b;\n}\n' },
    { name: 'main.c', content: '#include <stdio.h>\n#include "util.h"\n\nint main(void) {\n  int x = add(2, 3)\n  printf("%d\\n", x);\n  return 0;\n}\n' },
    { name: 'fmt.c', content: 'int   twice( int x ){return x*2;}\n' },
  ];
  const s = await startSession('c', files);
  assert.match(s.server, /clangd/i);
  assert.match(s.version, /clangd/i);
  for (const cap of ['hover', 'completion', 'definition', 'references', 'rename', 'signatureHelp', 'formatting', 'documentSymbol', 'workspaceSymbol', 'codeAction']) {
    assert.equal(s.capabilities[cap], true, `capability ${cap}`);
  }
  try {
    await openAll(s.id, files);
    const diags = await waitDiagnostics(s.id, 'main.c', list => list.some(d => d.severity === 'error'));
    const err = diags.find(d => d.severity === 'error' && d.message.includes("';'"));
    assert.ok(err, `missing-semicolon diagnostic: ${JSON.stringify(diags)}`);
    assert.equal(err.source, 'clang');

    // Code action (quick fix) for the real diagnostic.
    const ca = await ok(s.id, 'textDocument/codeAction', { file: 'main.c', ...range(err) });
    const fix = ca.actions.find((a: any) => a.changes['main.c']?.some((e: any) => e.newText.includes(';')));
    assert.ok(fix, `expected a quick fix inserting ';': ${JSON.stringify(ca)}`);
    assert.equal(fix.kind, 'quickfix');

    // Fix the file through didChange: the error must disappear.
    const fixed = files[2].content.replace('add(2, 3)', 'add(2, 3);');
    const before = (await poll(s.id)).diagVersion;
    assert.equal((await req(s.id, 'textDocument/didChange', { file: 'main.c', text: fixed }))[0], 200);
    await waitFor(async () => {
      const p = await poll(s.id);
      return p.diagVersion > before && !(p.diagnostics['main.c'] ?? []).some((d: any) => d.severity === 'error') ? true : null;
    }, 10_000, 'diagnostics to clear after didChange');

    const hover = await ok(s.id, 'textDocument/hover', { file: 'main.c', line: 4, character: 11 });
    assert.match(hover.text, /add/);

    const comp = await ok(s.id, 'textDocument/completion', { file: 'util.c', line: 3, character: 12 });
    assert.ok(comp.items.length > 0);
    assert.ok(comp.items.some((i: any) => i.label.trim() === 'a' || i.label.trim() === 'b'), `locals offered: ${comp.items.slice(0, 10).map((i: any) => i.label).join(',')}`);
    assert.ok(comp.items.every((i: any) => typeof i.label === 'string' && i.label.length > 0 && i.label.length <= 150));

    const def = await ok(s.id, 'textDocument/definition', { file: 'main.c', line: 4, character: 11 });
    assert.ok(def.locations.length >= 1, JSON.stringify(def));
    assert.ok(def.locations.every((l: any) => files.some(f => f.name === l.file) && l.line >= 1));
    assert.ok(def.locations.some((l: any) => l.file === 'util.c' || l.file === 'util.h'), JSON.stringify(def));

    const refs = await ok(s.id, 'textDocument/references', { file: 'util.c', line: 2, character: 5 });
    assert.ok(refs.locations.some((l: any) => l.file === 'main.c' && l.line === 5), JSON.stringify(refs));
    assert.ok(refs.locations.some((l: any) => l.file === 'util.c' && l.line === 3), JSON.stringify(refs));

    const sig = await ok(s.id, 'textDocument/signatureHelp', { file: 'main.c', line: 4, character: 16 });
    assert.ok(sig && sig.signatures.length >= 1, JSON.stringify(sig));
    assert.match(sig.signatures[0].label, /add\(int a, int b\)/);
    assert.equal(sig.signatures[0].parameters.length, 2);

    const fmt = await ok(s.id, 'textDocument/formatting', { file: 'fmt.c', tabSize: 2, insertSpaces: true });
    assert.ok(fmt.edits.length >= 1, JSON.stringify(fmt));

    const syms = await ok(s.id, 'textDocument/documentSymbol', { file: 'util.c' });
    assert.ok(syms.symbols.some((x: any) => x.name === 'add' && x.line === 3), JSON.stringify(syms));

    const ws = await ok(s.id, 'workspace/symbol', { query: 'add' });
    assert.ok(ws.symbols.length >= 1);
    assert.ok(ws.symbols.some((x: any) => x.name.includes('add') && files.some(f => f.name === x.file)), JSON.stringify(ws.symbols));
  } finally {
    assert.equal((await lsp('stop', { id: s.id }))[0], 200);
  }
  await waitGone();
  assert.equal((await lsp('poll', { id: s.id }))[0], 404);
  assert.equal((await req(s.id, 'textDocument/hover', { file: 'main.c', line: 0, character: 0 }))[0], 404);
});

test('cpp: real clangd session analyses C++ files', async () => {
  const files: Files = [
    { name: 'helper.hpp', content: '#pragma once\ninline int square(int x) { return x * x; }\n' },
    { name: 'main.cpp', content: '#include <iostream>\n#include "helper.hpp"\n\nint main() {\n    std::cout << square(4) << "\\n";\n    return 0;\n}\n' },
  ];
  const s = await startSession('cpp', files);
  assert.match(s.server, /clangd/i);
  try {
    await openAll(s.id, files);
    const hover = await ok(s.id, 'textDocument/hover', { file: 'main.cpp', line: 4, character: 21 });
    assert.match(hover.text, /square/);
    const def = await ok(s.id, 'textDocument/definition', { file: 'main.cpp', line: 4, character: 21 });
    assert.ok(def.locations.some((l: any) => l.file === 'helper.hpp' && l.line === 2), JSON.stringify(def));
    const syms = await ok(s.id, 'textDocument/documentSymbol', { file: 'helper.hpp' });
    assert.ok(syms.symbols.some((x: any) => x.name === 'square'), JSON.stringify(syms));
  } finally {
    assert.equal((await lsp('stop', { id: s.id }))[0], 200);
  }
  await waitGone();
});

test('python: real pylsp session covers diagnostics, hover, completion, definition, references, signature help, formatting, rename and symbols; workspace symbols are reported unsupported', async () => {
  const files: Files = [
    { name: 'main.py', content: 'def add(a, b):\n    return a + b\n\ndef main():\n    value = add(1, 2) + undefined_var\n    print(value)\n\nif __name__ == "__main__":\n    main()\n' },
    { name: 'util.py', content: 'def mul(x, y):\n    return x * y\n' },
  ];
  const s = await startSession('python', files);
  assert.match(s.server, /pylsp/i);
  assert.equal(s.capabilities.workspaceSymbol, false);
  assert.equal(s.capabilities.hover, true);
  try {
    await openAll(s.id, files);
    const diags = await waitDiagnostics(s.id, 'main.py', list => list.some(d => d.severity === 'error'), 20_000);
    const err = diags.find((d: any) => d.severity === 'error');
    assert.match(err.message, /undefined name 'undefined_var'/);
    assert.equal(err.source, 'pyflakes');
    assert.equal(err.line, 5);
    assert.ok(diags.some((d: any) => d.severity === 'warning' && d.source === 'pycodestyle'), JSON.stringify(diags));

    const hover = await ok(s.id, 'textDocument/hover', { file: 'main.py', line: 0, character: 5 });
    assert.match(hover.text, /add/);

    const comp = await ok(s.id, 'textDocument/completion', { file: 'main.py', line: 4, character: 26 });
    assert.ok(comp.items.length > 0);
    assert.ok(comp.items.every((i: any) => typeof i.label === 'string' && i.label.length > 0));

    const def = await ok(s.id, 'textDocument/definition', { file: 'main.py', line: 4, character: 13 });
    assert.ok(def.locations.some((l: any) => l.file === 'main.py' && l.line === 1), JSON.stringify(def));

    const refs = await ok(s.id, 'textDocument/references', { file: 'main.py', line: 0, character: 5 });
    assert.ok(refs.locations.some((l: any) => l.file === 'main.py' && l.line === 5), JSON.stringify(refs));

    const sig = await ok(s.id, 'textDocument/signatureHelp', { file: 'main.py', line: 4, character: 17 });
    assert.ok(sig && sig.signatures.length >= 1, JSON.stringify(sig));
    assert.match(sig.signatures[0].label, /add\(a, b\)/);
    assert.deepEqual(sig.signatures[0].parameters.map((p: any) => p.label), ['a', 'b']);

    const fmt = await ok(s.id, 'textDocument/formatting', { file: 'main.py', tabSize: 4, insertSpaces: true });
    assert.ok(fmt.edits.length >= 1, JSON.stringify(fmt));

    const syms = await ok(s.id, 'textDocument/documentSymbol', { file: 'main.py' });
    const names = syms.symbols.map((x: any) => x.name);
    assert.ok(names.includes('add') && names.includes('main'), JSON.stringify(names));

    const ren = await ok(s.id, 'textDocument/rename', { file: 'main.py', line: 0, character: 5, newName: 'sum2' });
    // pylsp (jedi) returns one full-document replacement edit rather than per-occurrence edits.
    const renText = ren.changes['main.py'].map((e: any) => e.newText).join('\n');
    assert.ok(ren.total >= 1 && renText.includes('def sum2(') && renText.includes('value = sum2(1, 2)'), JSON.stringify(ren));

    const [wsCode, wsOut] = await req(s.id, 'workspace/symbol', { query: 'add' });
    assert.equal(wsCode, 400);
    assert.equal(wsOut.unsupported, true);
    assert.match(wsOut.error, /pylsp does not support workspace symbol search/);
  } finally {
    assert.equal((await lsp('stop', { id: s.id }))[0], 200);
  }
  await waitGone();
});

test('javascript: real TypeScript language server covers diagnostics, hover, completion, definition, references, signature help, code actions, rename, formatting and workspace symbols', async () => {
  const files: Files = [
    { name: 'main.js', content: 'function add(a, b) {\n  return a + b;\n}\n\nconst value = add(1, 2) + y;\nconsole.log(value);\n' },
    { name: 'util.js', content: 'function mul(x, y) {\n  return x * y;\n}\nmodule.exports = { mul };\n' },
    { name: 'fmt.js', content: 'function   twice( x ){return x*2;}\nmodule.exports = twice;\n' },
  ];
  const s = await startSession('javascript', files);
  assert.match(s.server, /typescript/i);
  assert.equal(s.capabilities.workspaceSymbol, true);
  try {
    await openAll(s.id, files);
    const diags = await waitDiagnostics(s.id, 'main.js', list => list.some(d => d.severity === 'error'), 25_000);
    const err = diags.find((d: any) => d.severity === 'error');
    assert.match(err.message, /Cannot find name 'y'/);
    assert.equal(err.source, 'typescript');
    assert.equal(err.severity, 'error');
    assert.ok(diags.every((d: any) => d.severity !== 'info'), 'suggestion/hint diagnostics are filtered out');

    const hover = await ok(s.id, 'textDocument/hover', { file: 'main.js', line: 0, character: 11 });
    assert.match(hover.text, /function add/);

    const comp = await ok(s.id, 'textDocument/completion', { file: 'main.js', line: 4, character: 25 });
    assert.ok(comp.items.length > 0);
    assert.ok(comp.items.some((i: any) => i.label === 'add'), `add offered: ${comp.items.map((i: any) => i.label).slice(0, 15).join(',')}`);

    const def = await ok(s.id, 'textDocument/definition', { file: 'main.js', line: 4, character: 15 });
    assert.deepEqual(def.locations[0], { file: 'main.js', line: 1, character: 9 });

    const refs = await ok(s.id, 'textDocument/references', { file: 'main.js', line: 0, character: 11 });
    assert.ok(refs.locations.some((l: any) => l.file === 'main.js' && l.line === 5), JSON.stringify(refs));
    assert.ok(refs.locations.some((l: any) => l.file === 'main.js' && l.line === 1), JSON.stringify(refs));

    const sig = await ok(s.id, 'textDocument/signatureHelp', { file: 'main.js', line: 4, character: 21 });
    assert.ok(sig && sig.signatures.length >= 1, JSON.stringify(sig));
    assert.match(sig.signatures[0].label, /add\(a: any, b: any\)/);

    const ca = await ok(s.id, 'textDocument/codeAction', { file: 'main.js', ...range(err) });
    assert.ok(ca.actions.length >= 1, JSON.stringify(ca));
    assert.ok(ca.actions.every((a: any) => Object.keys(a.changes).length > 0 && Object.keys(a.changes).every(f => files.some(x => x.name === f))), JSON.stringify(ca));

    const fmt = await ok(s.id, 'textDocument/formatting', { file: 'fmt.js', tabSize: 2, insertSpaces: true });
    assert.ok(fmt.edits.length >= 1, JSON.stringify(fmt));

    const syms = await ok(s.id, 'textDocument/documentSymbol', { file: 'main.js' });
    assert.ok(syms.symbols.some((x: any) => x.name === 'add' && x.line === 1), JSON.stringify(syms));

    const ws = await ok(s.id, 'workspace/symbol', { query: 'add' });
    assert.ok(ws.symbols.some((x: any) => x.name === 'add' && x.file === 'main.js'), JSON.stringify(ws.symbols));

    const ren = await ok(s.id, 'textDocument/rename', { file: 'main.js', line: 0, character: 11, newName: 'sum' });
    assert.ok(ren.total >= 2, JSON.stringify(ren));
    assert.ok(ren.changes['main.js'].every((e: any) => e.newText === 'sum'), JSON.stringify(ren));
  } finally {
    assert.equal((await lsp('stop', { id: s.id }))[0], 200);
  }
  await waitGone();
});

test('java: real Eclipse JDT LS session resolves packages and covers diagnostics, hover, completion, definition, references, signature help, code actions, rename, formatting and symbols', async () => {
  const files: Files = [
    { name: 'app/Main.java', content: 'package app;\n\npublic class Main {\n    public static void main(String[] args) {\n        int value = Util.add(1, 2);\n        int bad = undefinedVar;\n        System.out.println(value + bad);\n    }\n}\n' },
    { name: 'app/Util.java', content: 'package app;\n\npublic class Util {\n    public static int add(int a, int b) {\n        return a + b;\n    }\n}\n' },
    { name: 'app/Fmt.java', content: 'package app;\npublic class Fmt{public static int  f( int x ){return x+1;}}\n' },
  ];
  const s = await startSession('java', files);
  assert.match(s.server, /JDT/i);
  assert.equal(s.capabilities.signatureHelp, true);
  try {
    await openAll(s.id, files);
    const diags = await waitDiagnostics(s.id, 'app/Main.java', list => list.some(d => d.severity === 'error'), 45_000);
    const err = diags.find((d: any) => d.severity === 'error');
    assert.match(err.message, /undefinedVar/);
    assert.equal(err.line, 6);
    // No bogus package/JRE errors: the generated Eclipse project resolved sources and the JRE container.
    assert.ok(diags.every((d: any) => !/declared package|JRE|String cannot be resolved/i.test(d.message)), JSON.stringify(diags));

    const hover = await ok(s.id, 'textDocument/hover', { file: 'app/Main.java', line: 4, character: 26 });
    assert.match(hover.text, /add/);

    const comp = await ok(s.id, 'textDocument/completion', { file: 'app/Main.java', line: 4, character: 25 });
    assert.ok(comp.items.length > 0, JSON.stringify(comp));
    assert.ok(comp.items.some((i: any) => /add/.test(i.label)), `add offered: ${comp.items.map((i: any) => i.label).slice(0, 10).join(',')}`);

    const def = await ok(s.id, 'textDocument/definition', { file: 'app/Main.java', line: 4, character: 26 });
    assert.ok(def.locations.some((l: any) => l.file === 'app/Util.java' && l.line === 4), JSON.stringify(def));

    const refs = await ok(s.id, 'textDocument/references', { file: 'app/Util.java', line: 3, character: 25 });
    assert.ok(refs.locations.some((l: any) => l.file === 'app/Main.java' && l.line === 5), JSON.stringify(refs));
    assert.ok(refs.locations.some((l: any) => l.file === 'app/Util.java' && l.line === 4), JSON.stringify(refs));

    const sig = await ok(s.id, 'textDocument/signatureHelp', { file: 'app/Main.java', line: 4, character: 30 });
    assert.ok(sig && sig.signatures.length >= 1, JSON.stringify(sig));
    assert.match(sig.signatures[0].label, /add\(int a, int b\)/);
    assert.deepEqual(sig.signatures[0].parameters.map((p: any) => p.label), ['int a', 'int b']);

    const ca = await ok(s.id, 'textDocument/codeAction', { file: 'app/Main.java', ...range(err) });
    assert.ok(ca.actions.length >= 1, JSON.stringify(ca));
    assert.ok(ca.actions.every((a: any) => a.changes['app/Main.java']?.length > 0), JSON.stringify(ca));

    const ren = await ok(s.id, 'textDocument/rename', { file: 'app/Util.java', line: 3, character: 25, newName: 'sum' });
    assert.ok(ren.changes['app/Main.java']?.some((e: any) => e.newText.includes('sum')), JSON.stringify(ren));
    assert.ok(ren.changes['app/Util.java']?.some((e: any) => e.newText.includes('sum')), JSON.stringify(ren));

    const fmt = await ok(s.id, 'textDocument/formatting', { file: 'app/Fmt.java', tabSize: 4, insertSpaces: true });
    assert.ok(fmt.edits.length >= 1, JSON.stringify(fmt));

    const syms = await ok(s.id, 'textDocument/documentSymbol', { file: 'app/Main.java' });
    assert.ok(syms.symbols.some((x: any) => x.name.includes('Main')), JSON.stringify(syms));

    const ws = await ok(s.id, 'workspace/symbol', { query: 'Util' });
    assert.ok(ws.symbols.some((x: any) => x.name === 'Util' && x.file === 'app/Util.java'), JSON.stringify(ws.symbols));
    assert.deepEqual((await ok(s.id, 'workspace/symbol', { query: '' })).symbols, []);
  } finally {
    assert.equal((await lsp('stop', { id: s.id }))[0], 200);
  }
  await waitGone();
});

test('validation, whitelisted methods and error paths', async () => {
  const good: Files = [{ name: 'main.c', content: 'int main(void) { return 0; }\n' }];
  for (const [body, what] of [
    [{ language: 'rust', files: good }, 'unsupported language'],
    [{ language: 'c', files: [] }, 'empty files'],
    [{ language: 'c', files: [{ name: 'main.c', content: 'x' }, { name: 'main.c', content: 'y' }] }, 'duplicate names'],
    [{ language: 'c', files: [{ name: '../evil.c', content: 'x' }] }, 'path traversal'],
    [{ language: 'c', files: [{ name: 'main.c', content: 'x'.repeat(350_001) }] }, 'oversized source'],
    [{ language: 'c', files: [{ name: '-flag.c', content: 'x' }] }, 'option injection'],
  ] as const) {
    const [code, out] = await lsp('start', body);
    assert.equal(code, 400, `${what}: ${JSON.stringify(out)}`);
  }
  assert.equal((await lsp('poll', { id: 'nope' }))[0], 404);
  assert.equal((await lsp('stop', { id: 'nope' }))[0], 404);

  const s = await startSession('c', good);
  try {
    assert.equal((await req(s.id, 'textDocument/hover', { file: 'main.c', line: 0, character: 4 }))[0], 400, 'not open');
    assert.equal((await req(s.id, 'textDocument/didChange', { file: 'main.c', text: 'x' }))[0], 400, 'didChange on closed file');
    assert.equal((await req(s.id, 'textDocument/didOpen', { file: '../x.c', text: 'x' }))[0], 400, 'didOpen traversal');
    assert.equal((await req(s.id, 'textDocument/didOpen', { file: 'main.c', text: 'x'.repeat(350_001) }))[0], 400, 'didOpen oversized');
    const [, opened] = await req(s.id, 'textDocument/didOpen', { file: 'main.c', text: good[0].content });
    assert.equal(opened.ok, true);
    assert.equal((await req(s.id, 'textDocument/hover', { file: 'main.c', line: -1, character: 0 }))[0], 400);
    assert.equal((await req(s.id, 'textDocument/hover', { file: 'main.c', line: '0', character: 0 }))[0], 400);
    assert.equal((await req(s.id, 'textDocument/hover', { file: 'main.c', line: 0, character: 1e9 }))[0], 400);
    assert.equal((await req(s.id, 'textDocument/rename', { file: 'main.c', line: 0, character: 4, newName: '' }))[0], 400);
    assert.equal((await req(s.id, 'textDocument/rename', { file: 'main.c', line: 0, character: 4, newName: 'a\nb' }))[0], 400);
    assert.equal((await req(s.id, 'textDocument/rename', { file: 'main.c', line: 0, character: 4, newName: 'x'.repeat(101) }))[0], 400);
    assert.equal((await req(s.id, 'textDocument/codeAction', { file: 'main.c', startLine: 2, startCharacter: 0, endLine: 1, endCharacter: 0 }))[0], 400);
    assert.equal((await req(s.id, 'textDocument/hover', { file: 'other.c', line: 0, character: 0 }))[0], 400, 'unknown file');
    assert.equal((await req(s.id, 'workspace/executeCommand', { command: 'rm -rf /' }))[0], 400, 'unlisted method');
    assert.equal((await req(s.id, 'shutdown', {}))[0], 400, 'shutdown is not exposed');
    assert.equal((await req(s.id, 'window/showMessage', {}))[0], 400, 'notifications are not exposed');
    assert.equal((await req(s.id, 'textDocument/didChange', { file: 'main.c', text: 'int main(void) { return 1; }\n' }))[0], 200);
    assert.equal((await ok(s.id, 'textDocument/hover', { file: 'main.c', line: 0, character: 5 })).text.includes('main'), true);
    assert.equal((await req(s.id, 'textDocument/didClose', { file: 'main.c' }))[0], 200);
    assert.equal((await req(s.id, 'textDocument/didClose', { file: 'main.c' }))[0], 400);
  } finally {
    await lsp('stop', { id: s.id });
  }
  assert.equal((await lsp('stop', { id: s.id }))[0], 404);
  assert.equal((await lsp('poll', { id: s.id }))[0], 404);
  assert.equal((await req(s.id, 'textDocument/hover', { file: 'main.c', line: 0, character: 4 }))[0], 404);
  await waitGone();
});

test('session cap evicts the least recently used language server and idle sessions are stopped automatically', async () => {
  const py = await startSession('python', [{ name: 'main.py', content: 'print(1)\n' }]);
  await sleep(30);
  const c1 = await startSession('c', [{ name: 'main.c', content: 'int main(void) { return 0; }\n' }]);
  await sleep(30);
  await poll(c1.id); // c1 is the most recently used
  const c2 = await startSession('python', [{ name: 'main.py', content: 'print(2)\n' }]);
  assert.equal((await lsp('poll', { id: py.id }))[0], 404, 'oldest session evicted');
  assert.equal((await poll(c1.id)).alive, true);
  assert.equal((await poll(c2.id)).alive, true);
  assert.equal(lspContainers().length, 2);
  assert.equal((await lsp('stop', { id: c1.id }))[0], 200);
  assert.equal((await lsp('stop', { id: c2.id }))[0], 200);
  await waitGone();

  process.env.UNCODE_LSP_IDLE_MS = '1500';
  try {
    const s = await startSession('python', [{ name: 'main.py', content: 'print(3)\n' }]);
    assert.equal(lspContainers().length, 1);
    await sleep(3800);
    const [code] = await lsp('poll', { id: s.id });
    assert.equal(code, 404, 'idle session was stopped');
  } finally {
    delete process.env.UNCODE_LSP_IDLE_MS;
  }
  await waitGone();
});

test('language server containers run sandboxed: no network, read-only root, non-root user, CPU/memory/PID limits', async () => {
  const s = await startSession('python', [{ name: 'main.py', content: 'print(1)\n' }]);
  try {
    const ids = lspContainers();
    assert.equal(ids.length, 1);
    const info = JSON.parse(sh('docker', ['inspect', ids[0]]))[0];
    assert.equal(info.Config.Labels['uncode.role'], 'lsp');
    assert.equal(info.Config.Image, 'uncode-worker');
    assert.equal(info.HostConfig.NetworkMode, 'none');
    assert.equal(info.HostConfig.ReadonlyRootfs, true);
    assert.equal(info.HostConfig.Memory, 768 * 1024 * 1024);
    assert.equal(info.HostConfig.MemorySwap, 768 * 1024 * 1024);
    assert.equal(info.HostConfig.NanoCpus, 1_000_000_000);
    assert.equal(info.HostConfig.PidsLimit, 128);
    assert.deepEqual(info.HostConfig.CapDrop, ['ALL']);
    assert.ok(info.HostConfig.SecurityOpt.some((x: string) => String(x).includes('no-new-privileges')), JSON.stringify(info.HostConfig.SecurityOpt));
    assert.ok(info.Config.User && !/^0(:|$)/.test(info.Config.User), `runs as non-root: ${info.Config.User}`);
    assert.ok(info.HostConfig.Tmpfs && '/tmp' in info.HostConfig.Tmpfs, JSON.stringify(info.HostConfig.Tmpfs));
    const mount = info.Mounts.find((m: any) => m.Destination === '/w');
    assert.ok(mount && mount.RW === true, 'workspace bind mount is writable inside the container');
    assert.match(mount.Source, /uncode-lsp-/);
  } finally {
    assert.equal((await lsp('stop', { id: s.id }))[0], 200);
  }
  await waitGone();
});
