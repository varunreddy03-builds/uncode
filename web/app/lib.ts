export type Lang = 'c' | 'cpp' | 'python' | 'java' | 'javascript';

export const LANGS: Lang[] = ['c', 'cpp', 'python', 'java', 'javascript'];
export const LANG_LABEL: Record<Lang, string> = { c: 'C', cpp: 'C++', python: 'Python', java: 'Java', javascript: 'JavaScript' };
export const LANG_EXT: Record<Lang, string> = { c: '.c', cpp: '.cpp', python: '.py', java: '.java', javascript: '.js' };
export const LANG_TAGLINE: Record<Lang, string> = {
  c: 'C11 · GCC',
  cpp: 'C++17 · G++ and GDB',
  python: 'Python 3 · bdb debugger',
  java: 'Java 21 · JDI debugger',
  javascript: 'Node.js · V8 inspector',
};
export const LANG_BLURB: Record<Lang, string> = {
  c: 'A minimal C program built with GCC and run in the Docker worker.',
  cpp: 'A C++17 starter built with G++ and debuggable with GDB.',
  python: 'A Python 3 script with a bdb debugger and interactive terminal.',
  java: 'A Java 21 class compiled with javac and debuggable with JDI.',
  javascript: 'A Node.js script with V8 inspector debugging and an interactive terminal.',
};

export const TEMPLATES: Record<Lang, { name: string; content: string }> = {
  c: { name: 'main.c', content: '#include <stdio.h>\n\nint main(void) {\n    printf("Hello World\\n");\n    return 0;\n}\n' },
  cpp: { name: 'main.cpp', content: '#include <iostream>\n\nint main() {\n    std::cout << "Hello World\\n";\n    return 0;\n}\n' },
  python: { name: 'main.py', content: 'print("Hello World")\n' },
  java: { name: 'Main.java', content: 'public class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello World");\n    }\n}\n' },
  javascript: { name: 'main.js', content: 'console.log("Hello World");\n' },
};

// Project paths mirror runner/paths.ts: relative POSIX paths, each segment starts with a letter or _,
// up to 5 segments for files (4 folders + file) and 5 for folders.
const SEG = '[A-Za-z_][\\w-]{0,40}';
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export const MAX_PATH = 100;
export const FILE_RE = new RegExp(`^${SEG}(?:/${SEG}){0,4}\\.(c|h|cpp|hpp|py|java|js|txt)$`);
export const DIR_RE = new RegExp(`^${SEG}(?:/${SEG}){0,4}$`);
export const MAX_FILES = 20;
export const MAX_FILE_SIZE = 200_000;

const reserved = (p: string) => p.split('/').some(s => RESERVED.test(s.split('.')[0]));
export function validFile(name: string): boolean {
  return name.length <= MAX_PATH && FILE_RE.test(name) && !reserved(name);
}
export function validDir(dir: string): boolean {
  return dir.length <= MAX_PATH && DIR_RE.test(dir) && !reserved(dir);
}
export function validProjectName(name: string): boolean {
  const n = name.trim();
  return n.length > 0 && n.length <= 80 && !/[\x00-\x1f]/.test(name);
}
/** Ancestor folders of a file path ("a/b/c.c" -> ["a", "a/b"]). */
export function parentsOf(file: string): string[] {
  const parts = file.split('/');
  parts.pop();
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}
/** All folders visible in the explorer: implicit file parents plus explicitly created (possibly empty) folders. */
export function allDirs(files: Record<string, string>, dirs: string[]): string[] {
  const set = new Set<string>();
  for (const d of dirs) { for (const p of parentsOf(d + '/x')) set.add(p); set.add(d); }
  for (const f of Object.keys(files)) for (const p of parentsOf(f)) set.add(p);
  return [...set].sort();
}
export const baseName = (p: string) => p.split('/').pop() ?? p;

export function langOf(name: string): Lang | null {
  if (name.endsWith('.py')) return 'python';
  if (name.endsWith('.java')) return 'java';
  if (name.endsWith('.js')) return 'javascript';
  if (/\.(cpp|hpp)$/.test(name)) return 'cpp';
  if (/\.(c|h)$/.test(name)) return 'c';
  return null;
}

export function monacoLanguage(name: string): string {
  const lang = langOf(name);
  return lang ?? 'plaintext';
}

/** Language a file can be executed or debugged as (its extension matches the language entry extension). */
export function entryLanguage(name: string): Lang | null {
  for (const lang of LANGS) if (name.endsWith(LANG_EXT[lang])) return lang;
  return null;
}

export const DEBUG_LABEL: Record<string, string> = { c: 'GDB', cpp: 'GDB', python: 'bdb', java: 'JDI', javascript: 'Node inspector' };

/** Every supported entry language has a debugger: GDB (C/C++), bdb, JDI and the Node.js inspector. */
export function debugLanguage(name: string): Lang | null {
  return entryLanguage(name);
}

export function authHeaders(): Record<string, string> {
  let token = '';
  try { token = localStorage.getItem('uncode-token') ?? ''; } catch {}
  return { 'content-type': 'application/json', authorization: token };
}

export async function postJson(path: string, body: unknown): Promise<{ code: number; data: any }> {
  const r = await fetch('/api/' + path, { method: 'POST', headers: authHeaders(), body: JSON.stringify(body) });
  const text = await r.text();
  try {
    return { code: r.status, data: JSON.parse(text) };
  } catch {
    return { code: r.status, data: { error: `Unexpected response from runner (HTTP ${r.status})` } };
  }
}

export const RUNNER_DOWN = 'Cannot reach the UNCODE runner. Start it with start.ps1 / start.sh, or run "npm start" in the runner folder.';

export function loadEditorFiles(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem('uncode') ?? 'null');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const files = Object.fromEntries(Object.entries(raw).filter(([n, c]) => typeof c === 'string' && validFile(n)));
      if (Object.keys(files).length) return files as Record<string, string>;
    }
  } catch {}
  return { [TEMPLATES.python.name]: TEMPLATES.python.content };
}

// ---- Compiler options (mirror of OPTION_SPECS in runner/languages.ts) ----
export type OptionSpec = { standards: string[]; optimizations: string[]; warnings: string[] };
export type CompileOptions = { standard?: string; optimization?: string; warnings?: string };
export const COMPILE_OPTIONS: Record<Lang, OptionSpec> = {
  c: { standards: ['c11', 'c17'], optimizations: ['O0', 'O1', 'O2'], warnings: ['default', 'extra', 'none'] },
  cpp: { standards: ['c++17', 'c++20'], optimizations: ['O0', 'O1', 'O2'], warnings: ['default', 'extra', 'none'] },
  java: { standards: [], optimizations: [], warnings: ['default', 'all'] },
  python: { standards: [], optimizations: [], warnings: [] },
  javascript: { standards: [], optimizations: [], warnings: [] },
};

// ---- Project settings stored by the runner (projects/settings) ----
export type ProjectSettings = {
  compiler?: Partial<Record<Lang, CompileOptions>>;
  debugger?: { stopOnEntry?: boolean; idleTimeoutSeconds?: number; maxDurationSeconds?: number };
};

// ---- Cross-page jump target (e.g. dashboard content search -> editor) ----
export const JUMP_KEY = 'uncode-jump';
export type JumpTarget = { projectId: string | null; file: string; line: number; column: number };
/** Validates a stored jump target; it only applies to the project (or scratch) that is being opened. */
export function validJump(raw: unknown, projectId: string | null): JumpTarget | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.file !== 'string' || !validFile(r.file)) return null;
  if (typeof r.line !== 'number' || !Number.isInteger(r.line) || r.line < 1 || r.line > 10_000_000) return null;
  const column = typeof r.column === 'number' && Number.isInteger(r.column) && r.column >= 1 && r.column <= 100_000 ? r.column : 1;
  const pid = typeof r.projectId === 'string' ? r.projectId : null;
  if ((projectId ?? null) !== pid) return null;
  return { projectId: pid, file: r.file, line: r.line, column };
}

export type MoveResult = { files: Record<string, string>; dirs: string[]; target: string } | { error: string };
/**
 * Moves a project file or folder (with its contents) into `destDir` ('' = project root).
 * Pure helper: returns the new files/dirs/target path, or an error message. Paths are validated
 * against the same rules as the runner so a move can never escape the project.
 */
export function moveEntry(files: Record<string, string>, dirs: string[], src: string, destDir: string): MoveResult {
  if (typeof src !== 'string' || !src) return { error: 'Nothing to move.' };
  if (destDir !== '' && (typeof destDir !== 'string' || !validDir(destDir))) return { error: 'Invalid destination folder.' };
  const knownDirs = allDirs(files, dirs);
  if (destDir !== '' && !knownDirs.includes(destDir)) return { error: `Folder "${destDir}" does not exist.` };
  const isFile = Object.hasOwn(files, src);
  const isDir = knownDirs.includes(src);
  if (!isFile && !isDir) return { error: `"${src}" was not found.` };
  const target = destDir ? `${destDir}/${baseName(src)}` : baseName(src);
  if (target === src) return { error: 'The item is already in that folder.' };
  if (isFile) {
    if (!validFile(target)) return { error: `Invalid destination path "${target}".` };
    if (Object.hasOwn(files, target)) return { error: `"${target}" already exists.` };
    const nextFiles: Record<string, string> = {};
    for (const [k, v] of Object.entries(files)) nextFiles[k === src ? target : k] = v;
    return { files: nextFiles, dirs: allDirs(nextFiles, dirs), target };
  }
  if (destDir === src || destDir.startsWith(src + '/')) return { error: 'A folder cannot be moved inside itself.' };
  if (!validDir(target)) return { error: `Invalid destination path "${target}".` };
  if (knownDirs.includes(target) || Object.hasOwn(files, target)) return { error: `"${target}" already exists.` };
  const clash = Object.keys(files).find(f => f.startsWith(target + '/') && !f.startsWith(src + '/'));
  if (clash) return { error: `"${target}" already contains files.` };
  const map = (p: string) => (p === src ? target : p.startsWith(src + '/') ? target + p.slice(src.length) : p);
  const nextFiles: Record<string, string> = {};
  for (const [k, v] of Object.entries(files)) {
    const nk = map(k);
    if (!validFile(nk)) return { error: `Moving "${src}" here would create an invalid path "${nk}".` };
    nextFiles[nk] = v;
  }
  return { files: nextFiles, dirs: allDirs(nextFiles, dirs.map(map)), target };
}

// ---- Editor settings (localStorage) ----
export type EditorTheme = 'auto' | 'vs' | 'vs-dark' | 'hc-black' | 'hc-light';
export type LayoutMode = 'default' | 'focus' | 'split';
export const EDITOR_THEMES: EditorTheme[] = ['auto', 'vs', 'vs-dark', 'hc-black', 'hc-light'];
export const LAYOUT_MODES: LayoutMode[] = ['default', 'focus', 'split'];
export type EditorSettings = {
  fontSize: number; tabSize: number; minimap: boolean; wordWrap: boolean; autoSave: boolean;
  editorTheme: EditorTheme; folding: boolean; bracketMatching: boolean; autoIndent: boolean; layout: LayoutMode;
};
export const DEFAULT_SETTINGS: EditorSettings = {
  fontSize: 14, tabSize: 4, minimap: false, wordWrap: false, autoSave: false,
  editorTheme: 'auto', folding: true, bracketMatching: true, autoIndent: true, layout: 'default',
};
/** Monaco theme name for the chosen editor theme ('auto' follows the app light/dark mode). */
export function resolveTheme(theme: EditorTheme, dark: boolean): string {
  if (theme === 'auto') return dark ? 'vs-dark' : 'vs';
  return theme;
}
export function loadSettings(): EditorSettings {
  try {
    const raw = JSON.parse(localStorage.getItem('uncode-settings') ?? 'null');
    if (raw && typeof raw === 'object') {
      return {
        fontSize: Number.isInteger(raw.fontSize) && raw.fontSize >= 10 && raw.fontSize <= 28 ? raw.fontSize : DEFAULT_SETTINGS.fontSize,
        tabSize: [2, 4, 8].includes(raw.tabSize) ? raw.tabSize : DEFAULT_SETTINGS.tabSize,
        minimap: raw.minimap === true,
        wordWrap: raw.wordWrap === true,
        autoSave: raw.autoSave === true,
        editorTheme: EDITOR_THEMES.includes(raw.editorTheme) ? raw.editorTheme : DEFAULT_SETTINGS.editorTheme,
        folding: typeof raw.folding === 'boolean' ? raw.folding : DEFAULT_SETTINGS.folding,
        bracketMatching: typeof raw.bracketMatching === 'boolean' ? raw.bracketMatching : DEFAULT_SETTINGS.bracketMatching,
        autoIndent: typeof raw.autoIndent === 'boolean' ? raw.autoIndent : DEFAULT_SETTINGS.autoIndent,
        layout: LAYOUT_MODES.includes(raw.layout) ? raw.layout : DEFAULT_SETTINGS.layout,
      };
    }
  } catch {}
  return { ...DEFAULT_SETTINGS };
}
export function saveSettings(s: EditorSettings) {
  try { localStorage.setItem('uncode-settings', JSON.stringify(s)); } catch {}
}

// ---- Per-project editor state stored in localStorage; the key is the project id or "scratch" ----
export const SCRATCH = 'scratch';
export type Draft = { files: Record<string, string>; dirs: string[]; tabs: string[]; active: string; at: number };
export const draftKey = (project: string) => `uncode-draft-${project}`;
export const savedKey = (project: string) => `uncode-saved-${project}`;
export const tabsKey = (project: string) => `uncode-tabs-${project}`;
export function readJson<T>(key: string): T | null {
  try { const v = JSON.parse(localStorage.getItem(key) ?? 'null'); return v && typeof v === 'object' ? v as T : null; } catch { return null; }
}
export function readString(key: string): string | null {
  try { const v = JSON.parse(localStorage.getItem(key) ?? 'null'); return typeof v === 'string' ? v : null; } catch { return null; }
}
export function writeJson(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}
export function removeKey(key: string) {
  try { localStorage.removeItem(key); } catch {}
}
export function sameFiles(a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(k => Object.hasOwn(b, k) && a[k] === b[k]);
}
export function sameDirs(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((d, i) => d === b[i]);
}
export function formatWhen(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  const diff = Date.now() - ts;
  if (diff >= 0 && diff < 60_000) return 'just now';
  if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  if (diff >= 0 && diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} h ago`;
  return d.toLocaleString();
}

export type RunResult = {
  error?: string;
  status?: string;
  stage?: 'compile' | 'run';
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  ms?: number;
};

export const STATUS_STYLE: Record<string, string> = {
  success: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40',
  compile_error: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/40',
  runtime_error: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/40',
  timeout: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40',
  output_limit: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40',
  memory_limit: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40',
  stopped: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/40',
  system_error: 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/40',
};

export function statusLabel(status: string): string {
  return status.replace(/_/g, ' ');
}
