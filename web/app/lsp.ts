'use client';
// Client half of the language-server subsystem (runner/lsp.ts). It runs one real language server
// session inside the Docker worker for the language of the active editor tab, keeps the project's
// files in sync with it, exposes diagnostics to the Problems panel, and registers Monaco providers
// that call the server through the runner. Nothing here fabricates results: when the server is
// unavailable or lacks a capability, the UI says so and the provider returns nothing.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LANGS, RUNNER_DOWN, langOf, postJson, type Lang } from './lib';

type Monaco = typeof import('monaco-editor');

// ---- Wire types (mirror runner/lsp.ts) ----
export type LspDiag = { line: number; col: number; endLine: number; endCol: number; severity: 'error' | 'warning' | 'info'; message: string; source: string; code: string };
/** Text edit; lines and characters are 1-based (Monaco range convention). */
export type LspEdit = { startLine: number; startCharacter: number; endLine: number; endCharacter: number; newText: string };
/** Location; line is 1-based, character is 0-based. */
export type LspLocation = { file: string; line: number; character: number };
export type LspCompletionItem = { label: string; kind: number; detail: string; documentation: string; insertText: string };
export type LspSignatureHelp = { signatures: { label: string; documentation: string; parameters: { label: string }[] }[]; activeSignature: number; activeParameter: number };
export type LspDocSymbol = { name: string; kind: number; detail: string; container: string; line: number; character: number; endLine: number };
export type LspWorkspaceSymbol = { name: string; kind: number; container: string; file: string; line: number; character: number };
export type LspCodeAction = { title: string; kind: string; preferred: boolean; changes: Record<string, LspEdit[]> };
export type LspCapability = 'hover' | 'completion' | 'definition' | 'references' | 'rename' | 'signatureHelp' | 'formatting' | 'documentSymbol' | 'workspaceSymbol' | 'codeAction';
export type LspCapabilities = Record<LspCapability, boolean>;
export type LspStatus = { state: 'off' | 'starting' | 'ready' | 'error'; language: Lang | null; server?: string; version?: string; capabilities?: LspCapabilities; message?: string };
export type LspProblem = LspDiag & { file: string };
export type LspRequestResult = { ok: boolean; status: number; result?: any; error?: string; unsupported?: boolean };

export const LSP_FEATURE_LABEL: Record<LspCapability, string> = {
  hover: 'hover', completion: 'autocomplete', definition: 'go to definition', references: 'find references', rename: 'rename',
  signatureHelp: 'signature help', formatting: 'formatting', documentSymbol: 'document symbols', workspaceSymbol: 'workspace symbol search', codeAction: 'code actions',
};

/** Project files a session for `lang` should know about. C++ sessions also carry C headers (.h). */
export function sessionFiles(files: Record<string, string>, lang: Lang): { name: string; content: string }[] {
  const out: { name: string; content: string }[] = [];
  for (const [name, content] of Object.entries(files)) {
    const l = langOf(name);
    if (l === lang || (lang === 'cpp' && l === 'c')) out.push({ name, content });
  }
  return out;
}

// ---- Applying WorkspaceEdit-style changes to project files ----
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}
function textOffset(starts: number[], len: number, line: number, character: number): number {
  const l = Math.min(Math.max(1, line), starts.length) - 1;
  const base = starts[l];
  const max = l + 1 < starts.length ? starts[l + 1] - 1 : len;
  return Math.min(Math.max(base, base + Math.max(0, character - 1)), max);
}
/** Applies LSP text edits (1-based line/character) to one file's text; overlapping edits are skipped. */
export function applyFileEdits(text: string, edits: LspEdit[]): string {
  const starts = lineStarts(text);
  const ranges = edits
    .filter(e => e && Number.isInteger(e.startLine) && Number.isInteger(e.startCharacter) && Number.isInteger(e.endLine) && Number.isInteger(e.endCharacter) && typeof e.newText === 'string')
    .map(e => ({ from: textOffset(starts, text.length, e.startLine, e.startCharacter), to: textOffset(starts, text.length, e.endLine, e.endCharacter), newText: e.newText }))
    .sort((a, b) => b.from - a.from || b.to - a.to);
  let out = text;
  let lastFrom = Infinity;
  for (const r of ranges) {
    if (r.to > lastFrom || r.to < r.from) continue;
    out = out.slice(0, r.from) + r.newText + out.slice(r.to);
    lastFrom = r.from;
  }
  return out;
}

/** Applies edits for many files; files that are not part of the project are ignored. */
export function applyChanges(files: Record<string, string>, changes: Record<string, LspEdit[]>): { files: Record<string, string>; changed: string[] } {
  const next = { ...files };
  const changed: string[] = [];
  for (const [file, edits] of Object.entries(changes ?? {})) {
    if (!Object.hasOwn(next, file) || !Array.isArray(edits) || !edits.length) continue;
    const updated = applyFileEdits(next[file], edits);
    if (updated !== next[file]) { next[file] = updated; changed.push(file); }
  }
  return { files: next, changed };
}

/** Project file name of a Monaco model / URI ("/app/Main.java" -> "app/Main.java"). */
export function fileOfModel(model: any): string {
  let p = String(model?.uri?.path ?? '');
  try { p = decodeURIComponent(p); } catch {}
  return p.replace(/^\/+/, '');
}

// ---- Session hook ----
type LiveSession = { id: string; language: Lang; server: string; version: string; capabilities: LspCapabilities; opened: Set<string>; sent: Map<string, string> };

export function useLanguageServer(opts: { loaded: boolean; files: Record<string, string>; active: string }) {
  const { loaded, files, active } = opts;
  const [status, setStatus] = useState<LspStatus>({ state: 'off', language: null });
  const [problems, setProblems] = useState<LspProblem[]>([]);
  const [retryKey, setRetryKey] = useState(0);
  const [readyGen, setReadyGen] = useState(0);
  const sessionRef = useRef<LiveSession | null>(null);
  const genRef = useRef(0);
  const lastDiagRef = useRef(-1);
  const filesRef = useRef(files);
  filesRef.current = files;

  const lang = active ? langOf(active) : null;
  const membersKey = useMemo(() => (lang ? sessionFiles(files, lang).map(f => f.name).sort().join('|') : ''), [files, lang]);

  // Start / restart when the active language or the set of project files it governs changes.
  useEffect(() => {
    if (!loaded) return;
    const gen = ++genRef.current;
    lastDiagRef.current = -1;
    setProblems([]);
    if (!lang) { setStatus({ state: 'off', language: null }); return; }
    setStatus({ state: 'starting', language: lang });
    const timer = setTimeout(async () => {
      if (gen !== genRef.current) return;
      let code = 0;
      let data: any = {};
      try {
        ({ code, data } = await postJson('lsp/start', { language: lang, files: sessionFiles(filesRef.current, lang) }));
      } catch { data = { error: RUNNER_DOWN }; }
      if (gen !== genRef.current) { if (code === 200 && data?.id) void postJson('lsp/stop', { id: data.id }); return; }
      if (code !== 200 || !data?.id) { setStatus({ state: 'error', language: lang, message: String(data?.error ?? `HTTP ${code}`) }); return; }
      const session: LiveSession = {
        id: data.id, language: lang, server: String(data.server ?? 'language server'), version: String(data.version ?? ''),
        capabilities: (data.capabilities ?? {}) as LspCapabilities, opened: new Set(), sent: new Map(),
      };
      sessionRef.current = session;
      for (const f of sessionFiles(filesRef.current, lang)) {
        const r = await postJson('lsp/request', { id: session.id, method: 'textDocument/didOpen', params: { file: f.name, text: f.content } }).catch(() => ({ code: 0, data: null as any }));
        if (gen !== genRef.current || sessionRef.current !== session) return;
        if (r.code === 200) { session.opened.add(f.name); session.sent.set(f.name, f.content); }
      }
      if (gen !== genRef.current || sessionRef.current !== session) return;
      setStatus({ state: 'ready', language: lang, server: session.server, version: session.version, capabilities: session.capabilities });
      setReadyGen(g => g + 1);
    }, 150);
    return () => {
      clearTimeout(timer);
      if (genRef.current === gen) genRef.current++;
      const cur = sessionRef.current;
      if (cur) { sessionRef.current = null; void postJson('lsp/stop', { id: cur.id }); }
    };
  }, [loaded, lang, membersKey, retryKey]);

  // Push document changes to the live session (debounced).
  useEffect(() => {
    if (!loaded) return;
    const s = sessionRef.current;
    if (!s) return;
    const timer = setTimeout(async () => {
      if (sessionRef.current !== s) return;
      for (const f of sessionFiles(filesRef.current, s.language)) {
        if (!s.opened.has(f.name)) {
          const r = await postJson('lsp/request', { id: s.id, method: 'textDocument/didOpen', params: { file: f.name, text: f.content } }).catch(() => ({ code: 0, data: null as any }));
          if (sessionRef.current !== s) return;
          if (r.code === 200) { s.opened.add(f.name); s.sent.set(f.name, f.content); }
        } else if (s.sent.get(f.name) !== f.content) {
          const r = await postJson('lsp/request', { id: s.id, method: 'textDocument/didChange', params: { file: f.name, text: f.content } }).catch(() => ({ code: 0, data: null as any }));
          if (sessionRef.current !== s) return;
          if (r.code === 200) s.sent.set(f.name, f.content);
        }
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [files, loaded, readyGen]);

  // Poll diagnostics while ready.
  useEffect(() => {
    if (status.state !== 'ready') return;
    let alive = true;
    const tick = async () => {
      const s = sessionRef.current;
      if (!s) return;
      try {
        const { code, data } = await postJson('lsp/poll', { id: s.id });
        if (!alive || sessionRef.current !== s) return;
        if (code !== 200 || data?.alive === false) {
          sessionRef.current = null;
          setStatus({ state: 'error', language: s.language, message: String(data?.error ?? 'The language server session ended.') });
          setProblems([]);
          return;
        }
        if (data.diagVersion !== lastDiagRef.current) {
          lastDiagRef.current = data.diagVersion;
          const list: LspProblem[] = [];
          for (const [file, diags] of Object.entries((data.diagnostics ?? {}) as Record<string, LspDiag[]>)) for (const d of diags) list.push({ ...d, file });
          list.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col);
          setProblems(list);
        }
      } catch { /* runner unreachable: try again on the next tick */ }
    };
    void tick();
    const t = setInterval(() => { void tick(); }, 1000);
    return () => { alive = false; clearInterval(t); };
  }, [status.state, readyGen]);

  // Stop the container when the page goes away.
  useEffect(() => {
    const unload = () => {
      const s = sessionRef.current;
      sessionRef.current = null;
      if (!s) return;
      try {
        fetch('/api/lsp/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: s.id }), keepalive: true }).catch(() => {});
      } catch {}
    };
    window.addEventListener('beforeunload', unload);
    return () => { window.removeEventListener('beforeunload', unload); unload(); };
  }, []);

  const request = useCallback(async (method: string, params: Record<string, unknown>): Promise<LspRequestResult> => {
    const s = sessionRef.current;
    if (!s) return { ok: false, status: 0, error: 'The language server is not running.' };
    try {
      const { code, data } = await postJson('lsp/request', { id: s.id, method, params });
      if (code === 200) return { ok: true, status: 200, result: data?.result !== undefined ? data.result : data };
      if (sessionRef.current === s && (code === 404 || data?.alive === false)) {
        sessionRef.current = null;
        setStatus({ state: 'error', language: s.language, message: String(data?.error ?? 'The language server stopped.') });
        setProblems([]);
      }
      return { ok: false, status: code, error: String(data?.error ?? `HTTP ${code}`), unsupported: data?.unsupported === true };
    } catch {
      return { ok: false, status: 0, error: RUNNER_DOWN };
    }
  }, []);
  const retry = useCallback(() => setRetryKey(k => k + 1), []);
  return { status, problems, request, retry };
}

// ---- Monaco integration ----
export type LspBridge = {
  request: (method: string, params: Record<string, unknown>) => Promise<LspRequestResult>;
  capabilities: () => LspCapabilities | null;
  /** Opens a project file at a 1-based line / column; returns false when the file is not in the project. */
  open: (file: string, line?: number, column?: number) => boolean;
  applyChanges: (changes: Record<string, LspEdit[]>) => void;
  note: (message: string) => void;
};

// LSP CompletionItemKind (1-25) -> Monaco CompletionItemKind.
const COMPLETION_KIND: Record<number, number> = {
  1: 18, 2: 0, 3: 1, 4: 2, 5: 3, 6: 4, 7: 5, 8: 7, 9: 8, 10: 9, 11: 12, 12: 13, 13: 15,
  14: 17, 15: 27, 16: 19, 17: 20, 18: 21, 19: 23, 20: 16, 21: 14, 22: 6, 23: 10, 24: 11, 25: 24,
};

function clampEditRange(monaco: Monaco, model: any, e: LspEdit) {
  const lc = model.getLineCount();
  const at = (line: number, ch: number) => {
    const l = Math.min(Math.max(1, line), lc);
    return { l, c: Math.min(Math.max(1, ch), model.getLineMaxColumn(l)) };
  };
  const a = at(e.startLine, e.startCharacter), b = at(e.endLine, e.endCharacter);
  return new monaco.Range(a.l, a.c, b.l, b.c);
}

export function lspMarker(monaco: Monaco, model: any, d: LspDiag) {
  const lc = model.getLineCount();
  const at = (line: number, col: number) => {
    const l = Math.min(Math.max(1, line), lc);
    return { l, c: Math.min(Math.max(1, col), model.getLineMaxColumn(l)) };
  };
  const a = at(d.line, d.col), b = at(d.endLine, d.endCol);
  const s = a.l < b.l || (a.l === b.l && a.c <= b.c) ? a : b;
  const z = s === a ? b : a;
  return {
    severity: d.severity === 'error' ? monaco.MarkerSeverity.Error : d.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Info,
    startLineNumber: s.l, startColumn: s.c, endLineNumber: z.l, endColumn: z.c,
    message: `${d.message}${d.source ? ` (${d.source})` : ''}`,
    source: d.source || 'language server',
    ...(d.code ? { code: d.code } : {}),
  };
}

export function registerLspProviders(monaco: Monaco, bridge: LspBridge): { dispose: () => void } {
  const disposables: { dispose(): void }[] = [];
  const reg = <T extends { dispose(): void }>(d: T): T => { disposables.push(d); return d; };
  const caps = () => bridge.capabilities();
  const at = (position: any) => ({ line: position.lineNumber - 1, character: position.column - 1 });

  monaco.editor.registerCommand('uncode.applyLspEdits', (_accessor: any, changes: Record<string, LspEdit[]>) => bridge.applyChanges(changes));

  // Cross-file go-to-definition: standalone Monaco only holds the active model, so we open the target tab ourselves.
  reg(monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, selectionOrPosition) {
      const file = fileOfModel({ uri: resource });
      const line = selectionOrPosition ? ('startLineNumber' in selectionOrPosition ? selectionOrPosition.startLineNumber : selectionOrPosition.lineNumber) : undefined;
      const column = selectionOrPosition ? ('startColumn' in selectionOrPosition ? selectionOrPosition.startColumn : selectionOrPosition.column) : undefined;
      return bridge.open(file, line, column ?? 1);
    },
  }));

  for (const lang of LANGS) {
    reg(monaco.languages.registerCompletionItemProvider(lang, {
      triggerCharacters: ['.', '/', '"', "'", '<', ':', '@', '-'],
      provideCompletionItems: async (model, position) => {
        if (!caps()?.completion) return { suggestions: [] };
        const r = await bridge.request('textDocument/completion', { file: fileOfModel(model), ...at(position) });
        if (!r.ok || !r.result?.items?.length) return { suggestions: [] };
        const word = model.getWordUntilPosition(position);
        const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
        return {
          suggestions: (r.result.items as LspCompletionItem[]).map(it => {
            const label = it.label.trim() || it.label;
            return {
              label, filterText: label, kind: COMPLETION_KIND[it.kind] ?? 18,
              detail: it.detail || undefined, documentation: it.documentation || undefined,
              insertText: it.insertText || label, range,
            };
          }),
        };
      },
    }));

    reg(monaco.languages.registerHoverProvider(lang, {
      provideHover: async (model, position) => {
        if (!caps()?.hover) return null;
        const r = await bridge.request('textDocument/hover', { file: fileOfModel(model), ...at(position) });
        const text = r.ok ? r.result?.text : '';
        return typeof text === 'string' && text.trim() ? { contents: [{ value: text }] } : null;
      },
    }));

    reg(monaco.languages.registerDefinitionProvider(lang, {
      provideDefinition: async (model, position) => {
        if (!caps()?.definition) return null;
        const r = await bridge.request('textDocument/definition', { file: fileOfModel(model), ...at(position) });
        const locs = r.ok ? (r.result?.locations as LspLocation[] | undefined) : undefined;
        if (!locs?.length) return null;
        return locs.map(l => ({ uri: monaco.Uri.parse(l.file), range: new monaco.Range(l.line, l.character + 1, l.line, l.character + 1) }));
      },
    }));

    reg(monaco.languages.registerReferenceProvider(lang, {
      provideReferences: async (model, position, context) => {
        if (!caps()?.references) return null;
        const r = await bridge.request('textDocument/references', { file: fileOfModel(model), ...at(position), includeDeclaration: context.includeDeclaration !== false });
        const locs = r.ok ? (r.result?.locations as LspLocation[] | undefined) : undefined;
        if (!locs?.length) return null;
        return locs.map(l => ({ uri: monaco.Uri.parse(l.file), range: new monaco.Range(l.line, l.character + 1, l.line, l.character + 1) }));
      },
    }));

    reg(monaco.languages.registerRenameProvider(lang, {
      provideRenameEdits: async (model, position, newName) => {
        const file = fileOfModel(model);
        const r = await bridge.request('textDocument/rename', { file, ...at(position), newName });
        if (!r.ok) { bridge.note(`Rename failed: ${r.error}`); return null; }
        const changes = (r.result?.changes ?? {}) as Record<string, LspEdit[]>;
        const total = Number(r.result?.total ?? 0);
        const mine = changes[file] ?? [];
        if (!total || !mine.length) { bridge.note(`The language server returned no rename edits for “${newName}”.`); return null; }
        // Edits for the active tab are applied natively by Monaco (keeps undo history and cursor);
        // edits for other project files are applied to the project state here.
        const others: Record<string, LspEdit[]> = {};
        for (const [f, edits] of Object.entries(changes)) if (f !== file) others[f] = edits;
        if (Object.keys(others).length) bridge.applyChanges(others);
        const nFiles = Object.keys(changes).length;
        bridge.note(`Renamed to “${newName}”: ${total} edit${total === 1 ? '' : 's'} in ${nFiles} file${nFiles === 1 ? '' : 's'}.`);
        return { edits: mine.map(e => ({ resource: model.uri, versionId: model.getVersionId(), textEdit: { range: clampEditRange(monaco, model, e), text: e.newText } })) };
      },
    }));

    reg(monaco.languages.registerSignatureHelpProvider(lang, {
      signatureHelpTriggerCharacters: ['(', ','],
      signatureHelpRetriggerCharacters: [','],
      provideSignatureHelp: async (model, position) => {
        if (!caps()?.signatureHelp) return null;
        const r = await bridge.request('textDocument/signatureHelp', { file: fileOfModel(model), ...at(position) });
        const help = r.ok ? (r.result as LspSignatureHelp | null) : null;
        if (!help?.signatures?.length) return null;
        return {
          value: {
            signatures: help.signatures.map(s => ({
              label: s.label,
              documentation: s.documentation || undefined,
              parameters: s.parameters.map(p => ({ label: p.label })),
            })),
            activeSignature: help.activeSignature,
            activeParameter: help.activeParameter,
          },
          dispose: () => {},
        };
      },
    }));

    reg(monaco.languages.registerDocumentFormattingEditProvider(lang, {
      displayName: 'UNCODE language server',
      provideDocumentFormattingEdits: async (model) => {
        if (!caps()?.formatting) return null;
        const o = model.getOptions();
        const r = await bridge.request('textDocument/formatting', { file: fileOfModel(model), tabSize: Math.min(8, Math.max(1, o.tabSize || 4)), insertSpaces: o.insertSpaces !== false });
        if (!r.ok) { bridge.note(`Formatting failed: ${r.error}`); return null; }
        const edits = (r.result?.edits ?? []) as LspEdit[];
        if (!edits.length) { bridge.note('The language server returned no formatting changes.'); return null; }
        return edits.map(e => ({ range: clampEditRange(monaco, model, e), text: e.newText }));
      },
    }));

    reg(monaco.languages.registerDocumentSymbolProvider(lang, {
      provideDocumentSymbols: async (model) => {
        if (!caps()?.documentSymbol) return [];
        const r = await bridge.request('textDocument/documentSymbol', { file: fileOfModel(model) });
        const syms = r.ok ? (r.result?.symbols as LspDocSymbol[] | undefined) : undefined;
        if (!syms?.length) return [];
        const lc = model.getLineCount();
        return syms.map(s => {
          const line = Math.min(Math.max(1, s.line), lc);
          const maxCol = model.getLineMaxColumn(line);
          const col = Math.min(Math.max(1, s.character + 1), maxCol);
          const endCol = Math.min(maxCol, col + Math.max(1, s.name.length));
          const range = new monaco.Range(line, col, line, endCol);
          return { name: s.name, detail: s.container || s.detail || '', kind: Math.max(0, Math.min(25, (s.kind || 1) - 1)), tags: [], range, selectionRange: range, children: [] };
        });
      },
    }));

    reg(monaco.languages.registerCodeActionProvider(lang, {
      provideCodeActions: async (model, range, context) => {
        const none = { actions: [], dispose: () => {} };
        if (!caps()?.codeAction) return none;
        const file = fileOfModel(model);
        const params: Record<string, unknown> = {
          file, startLine: range.startLineNumber - 1, startCharacter: range.startColumn - 1,
          endLine: range.endLineNumber - 1, endCharacter: range.endColumn - 1,
        };
        if (typeof context?.only === 'string' && context.only) params.only = [context.only.slice(0, 30)];
        const r = await bridge.request('textDocument/codeAction', params);
        const list = r.ok ? (r.result?.actions as LspCodeAction[] | undefined) : undefined;
        if (!list?.length) return none;
        const actions: any[] = [];
        for (const a of list) {
          const mine = (a.changes[file] ?? []).map(e => ({ range: new monaco.Range(e.startLine, e.startCharacter, e.endLine, e.endCharacter), text: e.newText }));
          const rest: Record<string, LspEdit[]> = {};
          for (const [f, edits] of Object.entries(a.changes)) if (f !== file) rest[f] = edits;
          const hasRest = Object.keys(rest).length > 0;
          if (!mine.length && !hasRest) continue;
          const action: any = { title: a.title, kind: a.kind || 'quickfix', isPreferred: a.preferred === true };
          // The active tab's edits are applied natively by Monaco; edits for other project files
          // are applied to the project state by the registered command right after that.
          if (mine.length) action.edit = { edits: mine.map(t => ({ resource: model.uri, versionId: model.getVersionId(), textEdit: t })) };
          if (hasRest) action.command = { id: 'uncode.applyLspEdits', title: a.title, arguments: [rest] };
          actions.push(action);
        }
        return { actions, dispose: () => {} };
      },
    }, { providedCodeActionKinds: ['quickfix', 'refactor', 'source', 'source.organizeImports', 'source.fixAll'] }));
  }

  return { dispose: () => { for (const d of disposables.splice(0)) { try { d.dispose(); } catch {} } } };
}
