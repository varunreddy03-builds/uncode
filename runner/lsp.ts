// Language-server sessions for UNCODE. Each session runs a real language server
// (clangd, pylsp, Eclipse JDT LS, typescript-language-server) inside the sandboxed
// uncode-worker container: no network, read-only root, non-root user, CPU/memory limits.
// The runner speaks LSP JSON-RPC over the container's stdin/stdout, whitelists the
// methods the editor may call, validates every path/position and normalises results.
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, writeFile, rename, rm, chmod, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { goodPath } from './paths.ts';
import { toolVersion } from './runner.ts';

type LangId = 'c' | 'cpp' | 'python' | 'java' | 'javascript';
type Severity = 'error' | 'warning' | 'info';
type Diag = { line: number; col: number; endLine: number; endCol: number; severity: Severity; message: string; source: string; code: string };
type Edit = { startLine: number; startCharacter: number; endLine: number; endCharacter: number; newText: string };
type Cap = 'hover' | 'completion' | 'definition' | 'references' | 'rename' | 'signatureHelp' | 'formatting' | 'documentSymbol' | 'workspaceSymbol' | 'codeAction';
type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };
type Session = {
  id: string; name: string; language: LangId; dir: string; proc: ChildProcessWithoutNullStreams;
  files: Set<string>; open: Map<string, number>; pending: Map<number, Pending>; nextId: number;
  buf: Buffer; log: string; messages: { type: number; text: string }[];
  server: string; serverVersion: string; capabilities: Record<Cap, boolean>;
  diagnostics: Record<string, Diag[]>; diagVersion: number;
  lastUsed: number; exited: boolean; stopping: boolean; stoppingDone: boolean; exitDetail: string;
  closeWaiters: (() => void)[]; killTimer?: NodeJS.Timeout; cleanupDone: boolean;
  queue: Promise<void>;
};

// Servers read files from the mounted workspace while they handle requests (e.g. import resolution).
// Replace files by rename so a concurrent reader never sees a truncated file.
async function writeAtomic(to: string, text: string): Promise<void> {
  const tmp = `${to}.uncode-tmp-${randomUUID().slice(0, 8)}`;
  await writeFile(tmp, text);
  await rename(tmp, to);
}

// Requests and document-sync notifications run one at a time per session. pylsp (jedi) resolves
// imported modules from disk; a request overlapping a file rewrite used to poison its module cache
// and left hover/definition empty until the next edit.
function serialize<T>(s: Session, fn: () => Promise<T>): Promise<T> {
  const run = s.queue.then(fn, fn);
  s.queue = run.then(() => {}, () => {});
  return run;
}

class RpcError extends Error {
  rpcCode: number;
  constructor(message: string, rpcCode = -32000) { super(message); this.rpcCode = rpcCode; }
}

const LANGUAGES: LangId[] = ['c', 'cpp', 'python', 'java', 'javascript'];
const MAX_SESSIONS = 2;
const HARD_LIFETIME = 1800;
const uid = process.getuid?.() || 65534;
const SERVER_NAME: Record<LangId, string> = {
  c: 'clangd', cpp: 'clangd', python: 'pylsp', java: 'Eclipse JDT LS', javascript: 'typescript-language-server',
};
const START_TIMEOUT: Record<LangId, number> = { c: 30_000, cpp: 30_000, python: 30_000, java: 90_000, javascript: 45_000 };
const REQ_TIMEOUT: Record<LangId, number> = { c: 20_000, cpp: 20_000, python: 25_000, java: 45_000, javascript: 30_000 };
const FEATURE: Record<Cap, string> = {
  hover: 'hover information', completion: 'autocomplete', definition: 'go to definition', references: 'find references',
  rename: 'rename', signatureHelp: 'signature help', formatting: 'formatting', documentSymbol: 'document symbols',
  workspaceSymbol: 'workspace symbol search', codeAction: 'code actions',
};
const REQUEST_CAPS: Record<string, Cap> = {
  'textDocument/hover': 'hover', 'textDocument/completion': 'completion', 'textDocument/definition': 'definition',
  'textDocument/references': 'references', 'textDocument/rename': 'rename', 'textDocument/signatureHelp': 'signatureHelp',
  'textDocument/formatting': 'formatting', 'textDocument/documentSymbol': 'documentSymbol',
  'workspace/symbol': 'workspaceSymbol', 'textDocument/codeAction': 'codeAction',
};
const SYMBOL_KINDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26];
const CAP_FLAGS: Record<Cap, string> = {
  hover: 'hoverProvider', completion: 'completionProvider', definition: 'definitionProvider', references: 'referencesProvider',
  rename: 'renameProvider', signatureHelp: 'signatureHelpProvider', formatting: 'documentFormattingProvider',
  documentSymbol: 'documentSymbolProvider', workspaceSymbol: 'workspaceSymbolProvider', codeAction: 'codeActionProvider',
};
const CLIENT_CAPS = {
  workspace: {
    workspaceFolders: true, configuration: true, applyEdit: false,
    workspaceEdit: { documentChanges: false },
    symbol: { symbolKind: { valueSet: SYMBOL_KINDS } },
  },
  textDocument: {
    synchronization: { dynamicRegistration: false, willSave: false, didSave: false },
    completion: {
      dynamicRegistration: false, contextSupport: true,
      completionItem: { snippetSupport: false, documentationFormat: ['markdown', 'plaintext'], insertReplaceSupport: false, labelDetailsSupport: false },
    },
    hover: { dynamicRegistration: false, contentFormat: ['markdown', 'plaintext'] },
    signatureHelp: {
      dynamicRegistration: false, contextSupport: true,
      signatureInformation: { documentationFormat: ['markdown', 'plaintext'], parameterInformation: { labelOffsetSupport: true } },
    },
    definition: { dynamicRegistration: false, linkSupport: false },
    references: { dynamicRegistration: false },
    rename: { dynamicRegistration: false, prepareSupport: false },
    formatting: { dynamicRegistration: false },
    documentSymbol: { dynamicRegistration: false, hierarchicalDocumentSymbolSupport: false, symbolKind: { valueSet: SYMBOL_KINDS } },
    codeAction: {
      dynamicRegistration: false, isPreferredSupport: true, dataSupport: false,
      codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix', 'refactor', 'source', 'rewrite'] } },
    },
    publishDiagnostics: { relatedInformation: false, versionSupport: false, codeDescriptionSupport: false, tagSupport: { valueSet: [1] } },
  },
};

const sessions = new Map<string, Session>();
let starting = 0;

const idleMs = () => {
  const n = Number(process.env.UNCODE_LSP_IDLE_MS);
  return Number.isFinite(n) && n >= 500 ? n : 300_000;
};

setInterval(() => {
  const now = Date.now();
  for (const s of [...sessions.values()]) {
    if (!s.exited && !s.stopping && now - s.lastUsed > idleMs()) void stopSession(s);
  }
}, 1000).unref();

// ---- Language server commands ----
const JAVA_CMD = 'exec /usr/lib/jvm/java-25-openjdk-amd64/bin/java -Xmx448m -XX:+UseSerialGC '
  + '-Declipse.application=org.eclipse.jdt.ls.core.id1 -Dosgi.bundles.defaultStartLevel=4 '
  + '-Declipse.product=org.eclipse.jdt.ls.core.product -Dosgi.checkConfiguration=true '
  + '-Dosgi.sharedConfiguration.area=file:///opt/jdtls/config_linux -Dosgi.sharedConfiguration.area.readOnly=true '
  + '-Dosgi.configuration.cascaded=true -jar /opt/jdtls/plugins/org.eclipse.equinox.launcher_*.jar '
  + '-configuration /tmp/jdtls-config -data /tmp/jdtlsws';

function serverCmd(language: LangId): string[] {
  switch (language) {
    case 'c': case 'cpp': return ['clangd', '--log=error'];
    case 'python': return ['pylsp'];
    case 'javascript': return ['typescript-language-server', '--stdio'];
    case 'java': return ['sh', '-c', JAVA_CMD];
  }
}

function dockerArgs(s: Session): string[] {
  const java = s.language === 'java';
  const mem = java ? '1g' : '768m';
  const tmpfs = java ? '/tmp:size=192m,exec' : '/tmp:size=64m,exec';
  return [
    'run', '--rm', '-i', '--init', '--pull=never', '--name', s.name, '--label', 'uncode.role=lsp',
    '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', `--user=${uid}:${uid}`,
    `--memory=${mem}`, `--memory-swap=${mem}`, '--cpus=1', `--pids-limit=${java ? 256 : 128}`,
    '--tmpfs', tmpfs, '--mount', `type=bind,src=${s.dir},dst=/w`, '-w', '/w', '-e', 'HOME=/tmp',
    'uncode-worker', 'timeout', '-s', 'KILL', String(HARD_LIFETIME), ...serverCmd(s.language),
  ];
}

// ---- Workspace preparation on the host side of the bind mount ----
async function prepareDir(language: LangId, files: { name: string; content: string }[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'uncode-lsp-'));
  await chmod(dir, uid === 0 ? 0o777 : 0o755);
  for (const f of files) {
    const to = join(dir, f.name);
    if (f.name.includes('/')) await mkdir(dirname(to), { recursive: true });
    await writeFile(to, f.content);
  }
  if (language === 'javascript') {
    // Without a project file TypeScript falls back to an isolated script and reports no semantic diagnostics.
    await writeFile(join(dir, 'jsconfig.json'), JSON.stringify({
      compilerOptions: { checkJs: true, allowJs: true, target: 'es2022', module: 'commonjs', moduleResolution: 'node' },
    }, null, 2));
  }
  if (language === 'java') {
    // Explicit Eclipse project so JDT LS resolves the JRE and package layout deterministically.
    const roots = new Set<string>();
    for (const f of files) {
      if (!f.name.endsWith('.java')) continue;
      const slash = f.name.lastIndexOf('/');
      const dirPart = slash >= 0 ? f.name.slice(0, slash) : '';
      const m = /^\s*package\s+([A-Za-z_][\w.]*)\s*;/m.exec(f.content);
      const pkgPath = m ? m[1].replace(/\./g, '/') : '';
      if (pkgPath && (dirPart === pkgPath || dirPart.endsWith('/' + pkgPath))) {
        roots.add(dirPart.slice(0, dirPart.length - pkgPath.length).replace(/\/$/, ''));
      } else {
        roots.add(dirPart);
      }
    }
    if (!roots.size) roots.add('');
    const cp = ['<?xml version="1.0" encoding="UTF-8"?>', '<classpath>'];
    for (const r of [...roots].sort()) cp.push(`\t<classpathentry kind="src" path="${r}"/>`);
    cp.push('\t<classpathentry kind="con" path="org.eclipse.jdt.launching.JRE_CONTAINER"/>', '\t<classpathentry kind="output" path="bin"/>', '</classpath>', '');
    await writeFile(join(dir, '.classpath'), cp.join('\n'));
    await writeFile(join(dir, '.project'), [
      '<?xml version="1.0" encoding="UTF-8"?>', '<projectDescription>', '\t<name>w</name>', '\t<comment></comment>', '\t<projects></projects>', '\t<buildSpec>',
      '\t\t<buildCommand>', '\t\t\t<name>org.eclipse.jdt.core.javabuilder</name>', '\t\t\t<arguments></arguments>', '\t\t</buildCommand>', '\t</buildSpec>',
      '\t<natures>', '\t\t<nature>org.eclipse.jdt.core.javanature</nature>', '\t</natures>', '</projectDescription>', '',
    ].join('\n'));
  }
  return dir;
}

function configFor(language: LangId): unknown {
  if (language === 'java') {
    // JDT LS disables signature help by default (Preferences.signatureHelpEnabled) and tries to contact Gradle unless disabled.
    return { java: { signatureHelp: { enabled: true }, configuration: { updateBuildConfiguration: 'disabled' } } };
  }
  if (language === 'python') {
    return { pylsp: { plugins: {
      pycodestyle: { enabled: true }, pyflakes: { enabled: true }, jedi_completion: { enabled: true }, jedi_definition: { enabled: true },
      jedi_hover: { enabled: true }, jedi_references: { enabled: true }, jedi_signature_help: { enabled: true }, jedi_rename: { enabled: true },
      autopep8: { enabled: true },
    } } };
  }
  return null;
}

function languageId(language: LangId, file: string): string {
  if (language === 'c' && file.endsWith('.h')) return 'c';
  if (language === 'cpp' && file.endsWith('.h')) return 'cpp';
  return language;
}

// ---- JSON-RPC framing ----
const toUri = (file: string) => 'file:///w/' + file.split('/').map(encodeURIComponent).join('/');

function fromUri(uri: unknown, s: Session): string | null {
  if (typeof uri !== 'string' || !uri.startsWith('file:///w/')) return null;
  let rel: string;
  try { rel = decodeURIComponent(uri.slice(10)); } catch { return null; }
  return goodPath(rel) && s.files.has(rel) ? rel : null;
}

function sendRaw(s: Session, msg: unknown): boolean {
  if (s.exited) return false;
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
  try { s.proc.stdin.write(Buffer.concat([header, body])); return true; } catch { return false; }
}

function notify(s: Session, method: string, params: unknown) {
  sendRaw(s, { jsonrpc: '2.0', method, params });
}

function request(s: Session, method: string, params: unknown, timeoutMs: number): Promise<any> {
  return new Promise((resolve, reject) => {
    if (s.exited) return reject(new RpcError(s.exitDetail || 'Language server is not running'));
    const id = s.nextId++;
    const timer = setTimeout(() => {
      if (s.pending.delete(id)) reject(new RpcError(`${method} timed out`, -32001));
    }, timeoutMs);
    s.pending.set(id, { resolve, reject, timer });
    if (!sendRaw(s, { jsonrpc: '2.0', id, method, params })) {
      clearTimeout(timer); s.pending.delete(id);
      reject(new RpcError(s.exitDetail || 'Language server is not running'));
    }
  });
}

function feed(s: Session) {
  for (;;) {
    let idx = s.buf.indexOf('\r\n\r\n');
    let sep = 4;
    if (idx < 0) { idx = s.buf.indexOf('\n\n'); sep = 2; }
    if (idx < 0) {
      if (s.buf.length > 16_384) s.buf = Buffer.alloc(0);
      return;
    }
    const header = s.buf.subarray(0, idx).toString('utf8');
    const m = /content-length:\s*(\d+)/i.exec(header);
    if (!m) { s.buf = s.buf.subarray(idx + sep); continue; }
    const len = Number(m[1]);
    if (!Number.isFinite(len) || len > 20_000_000) { s.buf = Buffer.alloc(0); return; }
    const total = idx + sep + len;
    if (s.buf.length < total) return;
    const body = s.buf.subarray(idx + sep, total).toString('utf8');
    s.buf = s.buf.subarray(total);
    let msg: any;
    try { msg = JSON.parse(body); } catch { continue; }
    handleMessage(s, msg);
  }
}

function handleMessage(s: Session, msg: any) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.id !== undefined && msg.method === undefined) {
    const p = s.pending.get(msg.id);
    if (!p) return;
    s.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new RpcError(String(msg.error.message ?? 'Language server error').slice(0, 300), Number(msg.error.code) || -32000));
    else p.resolve(msg.result ?? null);
    return;
  }
  if (msg.id !== undefined && typeof msg.method === 'string') {
    // Requests initiated by the server. UNCODE never lets a server edit files or fetch configuration.
    const name = msg.method;
    let result: unknown = null;
    if (name === 'workspace/configuration') {
      const items = Array.isArray(msg.params?.items) ? msg.params.items : [];
      result = items.map(() => null);
    } else if (name === 'workspace/workspaceFolders') {
      result = [{ uri: 'file:///w', name: 'w' }];
    } else if (name === 'workspace/applyEdit') {
      result = { applied: false };
    }
    sendRaw(s, { jsonrpc: '2.0', id: msg.id, result });
    return;
  }
  if (typeof msg.method !== 'string') return;
  if (msg.method === 'textDocument/publishDiagnostics') {
    publish(s, msg.params);
  } else if (msg.method === 'window/showMessage' || msg.method === 'window/logMessage') {
    const text = String(msg.params?.message ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!text) return;
    s.log = (s.log + '\n' + text).slice(-8192);
    if (msg.method === 'window/showMessage' && Number(msg.params?.type) >= 2) {
      s.messages.push({ type: Number(msg.params.type), text });
      if (s.messages.length > 10) s.messages.shift();
    }
  }
}

// ---- Result normalisation ----
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

function docText(v: unknown, max = 2000): string {
  if (typeof v === 'string') return v.slice(0, max);
  if (Array.isArray(v)) {
    return v.map(x => (typeof x === 'string' ? x : x && typeof x === 'object' && typeof (x as any).value === 'string' ? (x as any).value : '')).filter(Boolean).join('\n').slice(0, max);
  }
  if (v && typeof v === 'object' && typeof (v as any).value === 'string') return (v as any).value.slice(0, max);
  return '';
}

function normDiag(d: any): Diag | null {
  if (!d || typeof d !== 'object') return null;
  const sev = Number(d.severity);
  if (sev === 4) return null;
  const a = d.range?.start, b = d.range?.end;
  if (!Number.isInteger(a?.line) || !Number.isInteger(a?.character) || !Number.isInteger(b?.line) || !Number.isInteger(b?.character)) return null;
  if (a.line < 0 || a.character < 0 || b.line < 0 || b.character < 0) return null;
  const code = d.code && typeof d.code === 'object' ? d.code.value : d.code;
  return {
    line: a.line + 1, col: a.character + 1,
    endLine: Math.max(a.line, b.line) + 1, endCol: Math.max(a.character, b.character) + 1,
    severity: sev === 1 ? 'error' : sev === 2 ? 'warning' : 'info',
    message: String(d.message ?? '').slice(0, 500),
    source: str(d.source, 60),
    code: code !== undefined && code !== null ? String(code).slice(0, 60) : '',
  };
}

function publish(s: Session, params: any) {
  const file = fromUri(params?.uri, s);
  if (!file) return;
  const raw = Array.isArray(params?.diagnostics) ? params.diagnostics : [];
  const list: Diag[] = [];
  for (const d of raw) {
    if (list.length >= 100) break;
    const n = normDiag(d);
    if (n) list.push(n);
  }
  if (list.length) {
    let others = 0;
    for (const [k, l] of Object.entries(s.diagnostics)) if (k !== file) others += l.length;
    const room = Math.max(0, Math.min(100, 300 - others));
    if (list.length > room) list.length = room;
    if (list.length) s.diagnostics[file] = list; else delete s.diagnostics[file];
  } else {
    delete s.diagnostics[file];
  }
  s.diagVersion++;
}

function normCompletion(r: any) {
  const list: any[] = Array.isArray(r) ? r : Array.isArray(r?.items) ? r.items : [];
  const items: { label: string; kind: number; detail: string; documentation: string; insertText: string }[] = [];
  for (const it of list) {
    if (items.length >= 200) break;
    if (!it || typeof it.label !== 'string' || !it.label) continue;
    const raw = typeof it.insertText === 'string' ? it.insertText : typeof it.textEdit?.newText === 'string' ? it.textEdit.newText : it.label;
    items.push({
      label: it.label.slice(0, 150),
      kind: Number.isInteger(it.kind) ? it.kind : 0,
      detail: str(it.detail, 200),
      documentation: docText(it.documentation, 500),
      insertText: raw.slice(0, 500),
    });
  }
  return { items, incomplete: r && typeof r === 'object' && r.isIncomplete === true };
}

function normLocations(r: any, s: Session, cap: number) {
  const arr = Array.isArray(r) ? r : r ? [r] : [];
  const out: { file: string; line: number; character: number }[] = [];
  const seen = new Set<string>();
  for (const l of arr) {
    if (out.length >= cap) break;
    const file = fromUri(l?.uri ?? l?.targetUri, s);
    const range = l?.range ?? l?.targetSelectionRange ?? l?.targetRange;
    const line = range?.start?.line, character = range?.start?.character;
    if (!file || !Number.isInteger(line) || line < 0 || !Number.isInteger(character) || character < 0) continue;
    const key = `${file}:${line}:${character}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file, line: line + 1, character });
  }
  return out;
}

function normTextEdits(r: any, cap = 500): Edit[] {
  const arr = Array.isArray(r) ? r : [];
  const out: Edit[] = [];
  for (const e of arr) {
    if (out.length >= cap) break;
    const a = e?.range?.start, b = e?.range?.end, t = e?.newText;
    if (!Number.isInteger(a?.line) || !Number.isInteger(a?.character) || !Number.isInteger(b?.line) || !Number.isInteger(b?.character)) continue;
    if (a.line < 0 || a.character < 0 || b.line < 0 || b.character < 0 || typeof t !== 'string') continue;
    if (b.line < a.line || (b.line === a.line && b.character < a.character)) continue;
    out.push({ startLine: a.line + 1, startCharacter: a.character + 1, endLine: b.line + 1, endCharacter: b.character + 1, newText: t.slice(0, 200_000) });
  }
  return out;
}

function normRename(r: any, s: Session) {
  const changes: Record<string, Edit[]> = {};
  let total = 0;
  const add = (file: string, edits: Edit[]) => {
    if (!edits.length) return;
    const list = changes[file] ?? (changes[file] = []);
    for (const e of edits) {
      if (total >= 2000 || list.length >= 500) break;
      list.push(e); total++;
    }
  };
  if (Array.isArray(r?.documentChanges)) {
    for (const d of r.documentChanges) {
      if (!d?.textDocument?.uri || !Array.isArray(d.edits)) continue;
      const file = fromUri(d.textDocument.uri, s);
      if (!file) continue;
      // Resource operations (file create/rename/delete) are not applied by UNCODE; only text edits.
      add(file, normTextEdits(d.edits.filter((e: any) => e && e.range && typeof e.newText === 'string')));
    }
  }
  if (r?.changes && typeof r.changes === 'object') {
    for (const [uri, edits] of Object.entries(r.changes)) {
      const file = fromUri(uri, s);
      if (file) add(file, normTextEdits(edits));
    }
  }
  return { changes, total };
}

function normSignature(r: any) {
  if (!r || !Array.isArray(r.signatures)) return null;
  const signatures: { label: string; documentation: string; parameters: { label: string }[] }[] = [];
  for (const sig of r.signatures) {
    if (signatures.length >= 10) break;
    if (!sig || typeof sig.label !== 'string') continue;
    const label = sig.label.slice(0, 500);
    const parameters = Array.isArray(sig.parameters) ? sig.parameters.slice(0, 40).map((p: any) => {
      const pl = typeof p?.label === 'string' ? p.label : Array.isArray(p?.label) && p.label.length === 2 ? sig.label.slice(p.label[0], p.label[1]) : '';
      return { label: String(pl).slice(0, 100) };
    }) : [];
    signatures.push({ label, documentation: docText(sig.documentation, 1000), parameters });
  }
  if (!signatures.length) return null;
  const pick = (v: any, max: number) => (Number.isInteger(v) && v >= 0 && v < max ? v : 0);
  return {
    signatures,
    activeSignature: pick(r.activeSignature, signatures.length),
    activeParameter: Number.isInteger(r.activeParameter) && r.activeParameter >= 0 ? r.activeParameter : 0,
  };
}

function normDocumentSymbols(r: any) {
  const out: { name: string; kind: number; detail: string; container: string; line: number; character: number; endLine: number }[] = [];
  const add = (sym: any, container: string, depth: number) => {
    if (!sym || typeof sym.name !== 'string' || !sym.name || out.length >= 300 || depth > 6) return;
    const range = sym.selectionRange ?? sym.range ?? sym.location?.range;
    const line = range?.start?.line, character = range?.start?.character;
    if (!Number.isInteger(line) || line < 0 || !Number.isInteger(character) || character < 0) return;
    const endLine = sym.range?.end?.line;
    out.push({
      name: sym.name.slice(0, 200), kind: Number.isInteger(sym.kind) ? sym.kind : 0, detail: str(sym.detail, 200),
      container: (container || str(sym.containerName, 200)).slice(0, 200), line: line + 1, character,
      endLine: Number.isInteger(endLine) && endLine >= line ? endLine + 1 : line + 1,
    });
    if (Array.isArray(sym.children)) for (const c of sym.children) add(c, sym.name, depth + 1);
  };
  if (Array.isArray(r)) for (const sym of r) add(sym, '', 0);
  return out;
}

function normWorkspaceSymbols(r: any, s: Session) {
  const arr = Array.isArray(r) ? r : [];
  const symbols: { name: string; kind: number; container: string; file: string; line: number; character: number }[] = [];
  const seen = new Set<string>();
  for (const sym of arr) {
    if (symbols.length >= 100) break;
    if (!sym || typeof sym.name !== 'string') continue;
    const file = fromUri(sym.location?.uri, s);
    const line = sym.location?.range?.start?.line, character = sym.location?.range?.start?.character;
    if (!file || !Number.isInteger(line) || line < 0 || !Number.isInteger(character) || character < 0) continue;
    const key = `${file}:${line}:${character}:${sym.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    symbols.push({ name: sym.name.slice(0, 200), kind: Number.isInteger(sym.kind) ? sym.kind : 0, container: str(sym.containerName, 200), file, line: line + 1, character });
  }
  return { symbols };
}

function normCodeActions(r: any, s: Session) {
  const arr = Array.isArray(r) ? r : [];
  const actions: { title: string; kind: string; preferred: boolean; changes: Record<string, Edit[]> }[] = [];
  for (const a of arr) {
    if (actions.length >= 20) break;
    // Only actions that carry a WorkspaceEdit can be applied by UNCODE. Command-only actions are not executed.
    if (!a || typeof a.title !== 'string' || !a.edit || typeof a.edit !== 'object') continue;
    const changes: Record<string, Edit[]> = {};
    let count = 0;
    const addFile = (uri: unknown, edits: unknown) => {
      const file = fromUri(uri, s);
      if (!file) return;
      const list = normTextEdits(edits, 200);
      if (!list.length) return;
      const bucket = changes[file] ?? (changes[file] = []);
      for (const e of list) {
        if (count >= 500) break;
        bucket.push(e); count++;
      }
    };
    if (Array.isArray(a.edit.documentChanges)) {
      for (const d of a.edit.documentChanges) {
        if (d?.textDocument?.uri && Array.isArray(d.edits)) addFile(d.textDocument.uri, d.edits.filter((e: any) => e && e.range && typeof e.newText === 'string'));
      }
    }
    if (a.edit.changes && typeof a.edit.changes === 'object') {
      for (const [uri, edits] of Object.entries(a.edit.changes)) addFile(uri, edits);
    }
    if (!count) continue;
    actions.push({ title: a.title.slice(0, 200), kind: str(a.kind, 60), preferred: a.isPreferred === true, changes });
  }
  return { actions };
}

// ---- Session lifecycle ----
function markExited(s: Session, detail: string) {
  if (s.exited) return;
  s.exited = true;
  s.exitDetail = detail;
  clearInterval(s.killTimer);
  s.killTimer = undefined;
  for (const p of s.pending.values()) { clearTimeout(p.timer); p.reject(new RpcError(detail)); }
  s.pending.clear();
  for (const w of s.closeWaiters.splice(0)) w();
  if (!s.cleanupDone) {
    s.cleanupDone = true;
    const attempt = (n: number) => {
      rm(s.dir, { recursive: true, force: true }).then(() => {}, () => {
        if (n < 8) setTimeout(() => attempt(n + 1), 400).unref();
      });
    };
    attempt(0);
  }
}

function killContainer(s: Session) {
  if (s.killTimer || s.exited) return;
  const kill = () => { if (!s.exited) execFile('docker', ['kill', s.name], () => {}); };
  kill();
  s.killTimer = setInterval(kill, 500);
  s.killTimer.unref();
}

function liveSessions(): Session[] {
  const out: Session[] = [];
  for (const s of [...sessions.values()]) {
    if (s.exited) sessions.delete(s.id); else out.push(s);
  }
  return out;
}

async function stopSession(s: Session): Promise<void> {
  sessions.delete(s.id);
  if (s.exited) return;
  if (!s.stopping) {
    s.stopping = true;
    try {
      await Promise.race([request(s, 'shutdown', null, 1200).catch(() => {}), new Promise<void>(r => setTimeout(r, 1300))]);
      notify(s, 'exit', null);
      try { s.proc.stdin.end(); } catch {}
      await new Promise<void>(res => {
        if (s.exited) return res();
        const t = setTimeout(res, 500);
        t.unref();
        s.closeWaiters.push(() => { clearTimeout(t); res(); });
      });
    } catch {}
    killContainer(s);
  }
  if (!s.stoppingDone) {
    s.stoppingDone = true;
    await new Promise<void>(res => {
      if (s.exited) return res();
      const t = setTimeout(res, 5000);
      t.unref();
      s.closeWaiters.push(() => { clearTimeout(t); res(); });
    });
  }
  if (!s.exited) markExited(s, 'Language server did not stop cleanly');
}

async function abortStart(s: Session): Promise<void> {
  if (!s.exited) {
    killContainer(s);
    await new Promise<void>(res => {
      if (s.exited) return res();
      const t = setTimeout(res, 3000);
      t.unref();
      s.closeWaiters.push(() => { clearTimeout(t); res(); });
    });
    if (!s.exited) markExited(s, 'Language server did not exit');
  }
}

// typescript-language-server omits serverInfo.version; ask its CLI instead and cache the answer per runner process.
let jsVersion: Promise<string> | null = null;
function fallbackVersion(language: LangId): Promise<string> {
  if (language !== 'javascript') return Promise.resolve('');
  jsVersion ??= toolVersion('typescript-language-server', ['--version']).then(r => (r.ok ? r.version.slice(0, 80) : ''), () => '');
  return jsVersion;
}

function startFailure(s: Session, e: any): string {
  const base = e instanceof RpcError && e.rpcCode === -32001
    ? `${SERVER_NAME[s.language]} did not finish starting in ${Math.round(START_TIMEOUT[s.language] / 1000)} s`
    : String(e?.message ?? e).slice(0, 300);
  const tailLog = s.log.trim().split('\n').slice(-2).join(' | ').slice(-240);
  return `${base}${s.exitDetail && !base.includes(s.exitDetail) ? ` (${s.exitDetail.slice(0, 160)})` : ''}${tailLog ? ` — ${tailLog}` : ''}`;
}

async function start(b: any): Promise<[number, unknown]> {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return [400, { error: 'Invalid request' }];
  if (!LANGUAGES.includes(b.language)) return [400, { error: 'Language intelligence is available for C, C++, Python, Java and JavaScript only' }];
  const files = b.files;
  if (!Array.isArray(files) || !files.length || files.length > 20) return [400, { error: 'Send 1 to 20 files' }];
  let size = 0;
  const seen = new Set<string>();
  for (const f of files) {
    if (typeof f?.content !== 'string' || !goodPath(f?.name) || seen.has(f.name)) return [400, { error: 'Invalid or duplicate file name' }];
    seen.add(f.name);
    size += Buffer.byteLength(f.content);
  }
  if (size > 350_000) return [400, { error: 'Source is larger than 350 KB' }];
  const language = b.language as LangId;

  // Keep at most MAX_SESSIONS containers alive: evict the least recently used session first.
  while (liveSessions().length + starting >= MAX_SESSIONS) {
    let oldest: Session | undefined;
    for (const s of liveSessions()) if (!oldest || s.lastUsed < oldest.lastUsed) oldest = s;
    if (!oldest) return [429, { error: 'Too many language server sessions are starting' }];
    await stopSession(oldest);
  }

  starting++;
  let dir = '';
  try {
    dir = await prepareDir(language, files);
    const name = 'uncode-lsp-' + randomUUID();
    const s: Session = {
      id: randomUUID(), name, language, dir, proc: null as unknown as ChildProcessWithoutNullStreams,
      files: new Set(seen), open: new Map(), pending: new Map(), nextId: 1,
      buf: Buffer.alloc(0), log: '', messages: [],
      server: SERVER_NAME[language], serverVersion: '', capabilities: {
        hover: false, completion: false, definition: false, references: false, rename: false,
        signatureHelp: false, formatting: false, documentSymbol: false, workspaceSymbol: false, codeAction: false,
      },
      diagnostics: {}, diagVersion: 0, lastUsed: Date.now(), exited: false, stopping: false, stoppingDone: false,
      exitDetail: '', closeWaiters: [], cleanupDone: false, queue: Promise.resolve(),
    };
    const proc = spawn('docker', dockerArgs(s), { stdio: ['pipe', 'pipe', 'pipe'] });
    s.proc = proc;
    proc.stdout.on('data', (d: Buffer) => {
      if (s.exited) return;
      s.buf = s.buf.length ? Buffer.concat([s.buf, d]) : d;
      if (s.buf.length > 50_000_000) { markExited(s, 'Language server produced too much output'); killContainer(s); return; }
      try { feed(s); } catch (e) { markExited(s, `Language server protocol error: ${String(e).slice(0, 120)}`); killContainer(s); }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d: string) => { s.log = (s.log + d).slice(-8192); });
    proc.stdin.on('error', () => {});
    proc.on('error', e => markExited(s, `Docker is not available: ${e.message}`));
    proc.on('close', (code, signal) => markExited(s, `Language server exited (${code !== null ? `code ${code}` : signal ?? 'unknown'})`));

    try {
      const init = await request(s, 'initialize', {
        processId: null,
        clientInfo: { name: 'UNCODE', version: '3.6' },
        locale: 'en',
        rootPath: '/w',
        rootUri: 'file:///w',
        workspaceFolders: [{ uri: 'file:///w', name: 'w' }],
        capabilities: CLIENT_CAPS,
      }, START_TIMEOUT[language]);
      if (typeof init?.serverInfo?.name === 'string' && init.serverInfo.name) s.server = init.serverInfo.name.slice(0, 80);
      if (typeof init?.serverInfo?.version === 'string') s.serverVersion = init.serverInfo.version.slice(0, 80);
      if (!s.serverVersion) s.serverVersion = await fallbackVersion(language);
      // Servers may advertise capabilities in the initialise result; accept the common boolean/object forms.
      const c = init?.capabilities ?? {};
      for (const cap of Object.keys(CAP_FLAGS) as Cap[]) s.capabilities[cap] = !!c[CAP_FLAGS[cap]];
    } catch (e) {
      const message = startFailure(s, e);
      await abortStart(s);
      return [502, { error: `Language server for ${language} could not be started: ${message}` }];
    }
    notify(s, 'initialized', {});
    const cfg = configFor(language);
    if (cfg) notify(s, 'workspace/didChangeConfiguration', { settings: cfg });
    s.lastUsed = Date.now();
    sessions.set(s.id, s);
    return [200, { id: s.id, language, server: s.server, version: s.serverVersion, capabilities: s.capabilities }];
  } catch (e) {
    rm(dir, { recursive: true, force: true }).catch(() => {});
    return [500, { error: `Could not create the language server workspace: ${String((e as any)?.message ?? e).slice(0, 200)}` }];
  } finally {
    starting--;
  }
}

// ---- Request handling ----
function getPos(p: any, lineKey = 'line', charKey = 'character'): { line: number; character: number } | null {
  const line = p[lineKey], character = p[charKey];
  if (!Number.isInteger(line) || !Number.isInteger(character)) return null;
  if (line < 0 || line > 1_000_000 || character < 0 || character > 100_000) return null;
  return { line, character };
}

function fail(s: Session, method: string, e: any): [number, unknown] {
  const msg = String(e?.message ?? e).slice(0, 300);
  if (e instanceof RpcError) {
    if (e.rpcCode === -32001) return [504, { error: `${s.server} did not answer ${method} in time` }];
    if (e.rpcCode === -32601) return [400, { error: `${s.server} does not support ${method}`, unsupported: true }];
    if (s.exited) return [503, { error: s.exitDetail || 'Language server stopped', alive: false }];
    return [502, { error: `${s.server}: ${msg}` }];
  }
  return [502, { error: `${s.server}: ${msg}` }];
}

const BAD_POS: [number, unknown] = [400, { error: 'Invalid or missing position (0-based line and character)' }];

async function handleRequest(s: Session, b: any): Promise<[number, unknown]> {
  const method = typeof b.method === 'string' ? b.method : '';
  const p = b.params && typeof b.params === 'object' && !Array.isArray(b.params) ? b.params : {};

  // Document synchronisation notifications.
  if (method === 'textDocument/didOpen' || method === 'textDocument/didChange') {
    if (typeof p.file !== 'string' || !goodPath(p.file)) return [400, { error: 'Invalid file name' }];
    if (typeof p.text !== 'string' || Buffer.byteLength(p.text) > 350_000) return [400, { error: 'Invalid or oversized file content' }];
    const isOpen = s.open.has(p.file);
    if (method === 'textDocument/didChange' && !isOpen) return [400, { error: 'File is not open in the language server session' }];
    try {
      const to = join(s.dir, p.file);
      if (p.file.includes('/')) await mkdir(dirname(to), { recursive: true });
      await writeAtomic(to, p.text);
    } catch {
      return [500, { error: 'Could not sync the file into the language server workspace' }];
    }
    const version = (s.open.get(p.file) ?? 0) + 1;
    s.open.set(p.file, version);
    s.files.add(p.file);
    const uri = toUri(p.file);
    if (isOpen) {
      notify(s, 'textDocument/didChange', { textDocument: { uri, version }, contentChanges: [{ text: p.text }] });
    } else {
      notify(s, 'textDocument/didOpen', { textDocument: { uri, languageId: languageId(s.language, p.file), version, text: p.text } });
    }
    return [200, { ok: true, version }];
  }
  if (method === 'textDocument/didClose') {
    if (typeof p.file !== 'string' || !s.open.has(p.file)) return [400, { error: 'File is not open in the language server session' }];
    s.open.delete(p.file);
    delete s.diagnostics[p.file];
    s.diagVersion++;
    notify(s, 'textDocument/didClose', { textDocument: { uri: toUri(p.file) } });
    return [200, { ok: true }];
  }

  const cap = REQUEST_CAPS[method];
  if (!cap) return [400, { error: 'Unsupported language server method' }];
  if (!s.capabilities[cap]) return [400, { error: `${s.server} does not support ${FEATURE[cap]} for ${s.language}`, unsupported: true }];

  if (method === 'workspace/symbol') {
    const query = typeof p.query === 'string' ? p.query.trim().slice(0, 100) : '';
    // JDT LS does not answer empty workspace symbol queries in project mode.
    if (s.language === 'java' && !query) return [200, { result: { symbols: [] } }];
    try {
      const r = await request(s, method, { query }, REQ_TIMEOUT[s.language]);
      return [200, { result: normWorkspaceSymbols(r, s) }];
    } catch (e) { return fail(s, method, e); }
  }

  if (typeof p.file !== 'string' || !s.open.has(p.file)) return [400, { error: 'File is not open in the language server session' }];
  const uri = toUri(p.file);
  let params: any;
  let norm: (r: any) => any;
  switch (method) {
    case 'textDocument/hover': {
      const pos = getPos(p); if (!pos) return BAD_POS;
      params = { textDocument: { uri }, position: pos };
      norm = r => { const text = docText(r?.contents, 4000); return text.trim() ? { text } : null; };
      break;
    }
    case 'textDocument/completion': {
      const pos = getPos(p); if (!pos) return BAD_POS;
      params = { textDocument: { uri }, position: pos, context: { triggerKind: Number.isInteger(p.triggerKind) ? p.triggerKind : 1 } };
      norm = r => normCompletion(r);
      break;
    }
    case 'textDocument/definition': {
      const pos = getPos(p); if (!pos) return BAD_POS;
      params = { textDocument: { uri }, position: pos };
      norm = r => ({ locations: normLocations(r, s, 20) });
      break;
    }
    case 'textDocument/references': {
      const pos = getPos(p); if (!pos) return BAD_POS;
      params = { textDocument: { uri }, position: pos, context: { includeDeclaration: p.includeDeclaration !== false } };
      norm = r => ({ locations: normLocations(r, s, 200) });
      break;
    }
    case 'textDocument/rename': {
      const pos = getPos(p); if (!pos) return BAD_POS;
      const newName = p.newName;
      if (typeof newName !== 'string' || !newName.length || newName.length > 100 || /[\x00-\x1f\x7f]/.test(newName)) return [400, { error: 'Invalid new name' }];
      params = { textDocument: { uri }, position: pos, newName };
      norm = r => normRename(r, s);
      break;
    }
    case 'textDocument/signatureHelp': {
      const pos = getPos(p); if (!pos) return BAD_POS;
      params = { textDocument: { uri }, position: pos, context: { triggerKind: 1, isRetrigger: false } };
      norm = r => normSignature(r);
      break;
    }
    case 'textDocument/formatting': {
      params = {
        textDocument: { uri },
        options: { tabSize: Number.isInteger(p.tabSize) && p.tabSize >= 1 && p.tabSize <= 8 ? p.tabSize : 4, insertSpaces: p.insertSpaces !== false },
      };
      norm = r => ({ edits: normTextEdits(r, 500) });
      break;
    }
    case 'textDocument/documentSymbol': {
      params = { textDocument: { uri } };
      norm = r => ({ symbols: normDocumentSymbols(r) });
      break;
    }
    case 'textDocument/codeAction': {
      const a = getPos(p, 'startLine', 'startCharacter'), z = getPos(p, 'endLine', 'endCharacter');
      if (!a || !z) return [400, { error: 'Invalid or missing range' }];
      if (z.line < a.line || (z.line === a.line && z.character < a.character)) return [400, { error: 'Invalid range: end is before start' }];
      const stored = s.diagnostics[p.file] ?? [];
      const diagnostics = stored.filter(d => d.line - 1 <= z.line && d.endLine - 1 >= a.line).slice(0, 20).map(d => ({
        range: { start: { line: d.line - 1, character: Math.max(0, d.col - 1) }, end: { line: Math.max(d.line - 1, d.endLine - 1), character: Math.max(0, d.endCol - 1) } },
        severity: d.severity === 'error' ? 1 : d.severity === 'warning' ? 2 : 3,
        ...(d.code ? { code: d.code } : {}),
        ...(d.source ? { source: d.source } : {}),
        message: d.message,
      }));
      const context: any = { diagnostics, triggerKind: 1 };
      if (Array.isArray(p.only)) {
        const only = p.only.filter((x: unknown) => typeof x === 'string' && x.length > 0 && x.length <= 30).slice(0, 6);
        if (only.length) context.only = only;
      }
      params = { textDocument: { uri }, range: { start: a, end: z }, context };
      norm = r => normCodeActions(r, s);
      break;
    }
    default: return [400, { error: 'Unsupported language server method' }];
  }
  try {
    const r = await request(s, method, params, REQ_TIMEOUT[s.language]);
    return [200, { result: norm(r) }];
  } catch (e) { return fail(s, method, e); }
}

function snapshot(s: Session) {
  return {
    id: s.id, alive: !s.exited, language: s.language, server: s.server, serverVersion: s.serverVersion,
    capabilities: s.capabilities, diagnostics: s.diagnostics, diagVersion: s.diagVersion, messages: s.messages,
    ...(s.exited ? { error: s.exitDetail || 'Language server stopped' } : {}),
  };
}

export async function lsp(action: string, b: any): Promise<[number, unknown]> {
  if (action === 'start') return start(b);
  if (!b || typeof b !== 'object' || Array.isArray(b)) return [400, { error: 'Invalid request' }];
  const s = typeof b.id === 'string' ? sessions.get(b.id) : undefined;
  if (!s) return [404, { error: 'Language server session has ended' }];
  s.lastUsed = Date.now();
  if (action === 'stop') { await stopSession(s); return [200, { ok: true }]; }
  if (action === 'poll') {
    const snap = snapshot(s);
    if (s.exited) sessions.delete(s.id);
    return [200, snap];
  }
  if (s.exited) return [503, { error: s.exitDetail || 'Language server stopped', alive: false }];
  if (action === 'request') return serialize(s, () => handleRequest(s, b));
  return [400, { error: 'Unknown action' }];
}
