'use client';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import Header from '../components/Header';
import CodeEditor from '../components/CodeEditor';
import OutputPanel from '../components/OutputPanel';
import TerminalPanel from '../components/TerminalPanel';
import { useTheme } from '../components/theme';
import { parseDiagnostics, type Diagnostic } from '../diagnostics';
import {
  LSP_FEATURE_LABEL, applyChanges, fileOfModel, lspMarker, registerLspProviders, useLanguageServer,
  type LspCapabilities, type LspCapability, type LspEdit, type LspLocation, type LspProblem, type LspWorkspaceSymbol,
} from '../lsp';
import {
  COMPILE_OPTIONS, DEBUG_LABEL, DEFAULT_SETTINGS, LANG_LABEL, LANGS, MAX_FILES, MAX_FILE_SIZE, RUNNER_DOWN, SCRATCH, JUMP_KEY, baseName,
  debugLanguage, draftKey, entryLanguage, formatWhen, allDirs, langOf, loadEditorFiles, loadSettings, monacoLanguage, moveEntry, parentsOf,
  postJson, readJson, readString, removeKey, resolveTheme, sameDirs, sameFiles, saveSettings, savedKey, tabsKey, validDir, validFile,
  validJump, writeJson,
  type CompileOptions, type Draft, type EditorSettings, type Lang, type LayoutMode, type ProjectSettings, type RunResult,
} from '../lib';

const btn = 'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45';
const btnNeutral = `${btn} border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800`;
const btnPrimary = `${btn} border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-500`;
const btnSmall = 'inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';
const input = 'rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-[13px] dark:border-slate-700 dark:bg-slate-950';

type TreeNode = { name: string; path: string; dir: boolean; children: TreeNode[] };

function buildTree(files: Record<string, string>, dirs: string[]): TreeNode[] {
  const root: TreeNode[] = [];
  const dirNodes = new Map<string, TreeNode>();
  const ensureDir = (path: string): TreeNode => {
    const found = dirNodes.get(path);
    if (found) return found;
    const parts = path.split('/');
    const node: TreeNode = { name: parts[parts.length - 1], path, dir: true, children: [] };
    dirNodes.set(path, node);
    const parentPath = parts.slice(0, -1).join('/');
    if (parentPath) ensureDir(parentPath).children.push(node); else root.push(node);
    return node;
  };
  for (const d of [...dirs].sort()) ensureDir(d);
  for (const f of Object.keys(files)) {
    const parts = f.split('/');
    const node: TreeNode = { name: parts[parts.length - 1], path: f, dir: false, children: [] };
    const parentPath = parts.slice(0, -1).join('/');
    if (parentPath) ensureDir(parentPath).children.push(node); else root.push(node);
  }
  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
    for (const n of nodes) if (n.dir) sortNodes(n.children);
  };
  sortNodes(root);
  return root;
}

function filterTree(nodes: TreeNode[], q: string): TreeNode[] {
  if (!q) return nodes;
  const out: TreeNode[] = [];
  for (const n of nodes) {
    if (n.dir) {
      const kids = filterTree(n.children, q);
      if (kids.length) out.push({ ...n, children: kids });
    } else if (n.path.toLowerCase().includes(q)) out.push(n);
  }
  return out;
}

function sanitizeDraft(raw: any): Draft | null {
  if (!raw || typeof raw !== 'object' || !raw.files || typeof raw.files !== 'object' || Array.isArray(raw.files)) return null;
  const files: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw.files)) if (typeof v === 'string' && validFile(k)) files[k] = v as string;
  const keys = Object.keys(files);
  if (!keys.length) return null;
  const dirs = Array.isArray(raw.dirs) ? raw.dirs.filter((d: any) => typeof d === 'string' && validDir(d)) as string[] : [];
  const tabs = Array.isArray(raw.tabs) ? (raw.tabs as unknown[]).filter((t): t is string => typeof t === 'string' && t in files) : [];
  const active = typeof raw.active === 'string' && raw.active in files ? raw.active : (tabs[0] ?? keys[0]);
  return { files, dirs, tabs: tabs.length ? tabs : [active], active, at: typeof raw.at === 'number' ? raw.at : Date.now() };
}

type SearchHit = { file: string; line: number; text: string };
type ProblemItem = { file: string; line: number; column?: number; severity: 'error' | 'warning' | 'info'; message: string; source: string };
type Overlay =
  | { kind: 'references'; loading: boolean; error: string; refs?: LspLocation[] }
  | { kind: 'symbols'; loading: boolean; error: string; searched?: boolean; symbols?: LspWorkspaceSymbol[] };
type HistVersion = { rev: number; at: number; size: number };
type HistFile = { file: string; versions: HistVersion[] };
type HistPreview = { file: string; rev: number; at: number; content: string };
const selectSm = 'rounded-md border border-slate-300 bg-white px-1.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950';
const numSm = 'w-24 rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-950';

export default function EditorPage() {
  const { dark } = useTheme();
  const [project, setProject] = useState<{ id: string | null; name: string }>({ id: null, name: 'Scratch' });
  const [files, setFiles] = useState<Record<string, string>>({});
  const [savedFiles, setSavedFiles] = useState<Record<string, string>>({});
  const [dirs, setDirs] = useState<string[]>([]);
  const [savedDirList, setSavedDirList] = useState<string[]>([]);
  const [tabs, setTabs] = useState<string[]>([]);
  const [active, setActive] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState('');
  const [flash, setFlash] = useState('');
  const [recovery, setRecovery] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  const [stdin, setStdin] = useState('');
  const [result, setResult] = useState<RunResult | null>(null);
  const [job, setJob] = useState<{ id: string; mode: 'run' | 'compile' } | null>(null);
  const [problems, setProblems] = useState<Diagnostic[]>([]);
  const [bottomTab, setBottomTab] = useState<'output' | 'problems' | 'terminal'>('output');

  const [settings, setSettings] = useState<EditorSettings>({ ...DEFAULT_SETTINGS });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [splitFile, setSplitFile] = useState('');
  const [projectSettings, setProjectSettings] = useState<ProjectSettings>({});
  const [psOpen, setPsOpen] = useState(false);
  const [psDraft, setPsDraft] = useState<{ compiler?: Partial<Record<Lang, CompileOptions>> }>({});
  const [psStop, setPsStop] = useState(false);
  const [psIdle, setPsIdle] = useState('');
  const [psMax, setPsMax] = useState('');
  const [psError, setPsError] = useState('');
  const [psSaving, setPsSaving] = useState(false);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyData, setHistoryData] = useState<{ loading: boolean; error: string; files: HistFile[] }>({ loading: false, error: '', files: [] });
  const [histPreview, setHistPreview] = useState<HistPreview | null>(null);
  const [histSel, setHistSel] = useState<{ file: string; rev: number } | null>(null);
  const [histBusy, setHistBusy] = useState(false);

  const [moveDest, setMoveDest] = useState('');
  const [dragging, setDragging] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const dragRef = useRef<string | null>(null);

  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState('');
  const [renameValue, setRenameValue] = useState<string | null>(null);
  const [newFile, setNewFile] = useState('');
  const [newFolder, setNewFolder] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchHit[] | null>(null);
  const [mounted, setMounted] = useState(0);
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [symbolQuery, setSymbolQuery] = useState('');

  const editorRef = useRef<any>(null);
  const monacoRef = useRef<any>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);
  const jumpRef = useRef<{ file: string; line: number; column: number } | null>(null);
  const saveAllRef = useRef<(auto?: boolean) => Promise<void>>(async () => {});
  const runRef = useRef<() => void>(() => {});
  const gotoProblemRef = useRef<(dir: 1 | -1) => void>(() => {});

  // Real language server in the Docker worker for the active file's language (runner/lsp.ts).
  const lsp = useLanguageServer({ loaded, files, active });
  const lspStatus = lsp.status;
  const lspProblems = lsp.problems;
  const lspCaps: LspCapabilities | null = lspStatus.state === 'ready' ? (lspStatus.capabilities ?? null) : null;
  const lspRequestRef = useRef(lsp.request);
  lspRequestRef.current = lsp.request;
  const lspCapsRef = useRef<LspCapabilities | null>(null);
  lspCapsRef.current = lspCaps;
  const lspProviderRef = useRef<{ dispose: () => void } | null>(null);
  const filesRef = useRef(files);
  filesRef.current = files;
  const activeRef = useRef(active);
  activeRef.current = active;

  // --- Load project (or scratch) ---
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setSettings(loadSettings());
      let id: string | null = null;
      let name = 'Scratch';
      let baseFiles: Record<string, string> | null = null;
      let baseDirs: string[] = [];
      let loadedSettings: ProjectSettings = {};
      const pid = readString('uncode-project');
      if (typeof pid === 'string' && /^[\w-]{1,64}$/.test(pid)) {
        try {
          const { code, data } = await postJson('projects/open', { id: pid });
          if (cancelled) return;
          if (code === 200 && data.files && typeof data.files === 'object' && !Array.isArray(data.files)) {
            id = pid;
            name = String(data.name ?? 'Project');
            baseFiles = data.files as Record<string, string>;
            baseDirs = Array.isArray(data.dirs) ? (data.dirs as unknown[]).filter((d): d is string => typeof d === 'string' && validDir(d)) : [];
            if (data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)) loadedSettings = data.settings as ProjectSettings;
          } else {
            removeKey('uncode-project');
            setNotice(`The last project could not be opened (${data.error ?? `HTTP ${code}`}). Opened the scratch editor instead.`);
          }
        } catch {
          if (cancelled) return;
          setNotice(RUNNER_DOWN);
        }
      }
      if (!baseFiles) {
        id = null;
        const saved = readJson<{ files?: unknown; dirs?: unknown }>(savedKey(SCRATCH));
        const savedOk = saved && saved.files && typeof saved.files === 'object' && !Array.isArray(saved.files);
        if (savedOk) {
          const f: Record<string, string> = {};
          for (const [k, v] of Object.entries(saved!.files as Record<string, unknown>)) if (typeof v === 'string' && validFile(k)) f[k] = v;
          baseFiles = Object.keys(f).length ? f : loadEditorFiles();
          baseDirs = Array.isArray(saved!.dirs) ? (saved!.dirs as unknown[]).filter((d): d is string => typeof d === 'string' && validDir(d)) : [];
        } else {
          baseFiles = loadEditorFiles();
        }
      }
      if (cancelled) return;
      const key = id ?? SCRATCH;
      const normalized = allDirs(baseFiles, baseDirs);
      setProject({ id, name });
      setProjectSettings(loadedSettings);
      setFiles(baseFiles);
      setDirs(normalized);
      setSavedFiles(baseFiles);
      setSavedDirList(normalized);

      const savedTabs = readJson<{ tabs?: unknown; active?: unknown }>(tabsKey(key));
      let nextTabs = Array.isArray(savedTabs?.tabs) ? (savedTabs!.tabs as unknown[]).filter((t): t is string => typeof t === 'string' && t in baseFiles) : [];
      let nextActive = typeof savedTabs?.active === 'string' && savedTabs.active in baseFiles ? savedTabs.active : '';
      const keys = Object.keys(baseFiles);
      if (!nextTabs.length) {
        nextActive = nextActive || keys.find(k => entryLanguage(k)) || keys[0] || '';
        nextTabs = nextActive ? [nextActive] : [];
      } else if (!nextActive) {
        nextActive = nextTabs[0];
      }
      if (nextActive && !nextTabs.includes(nextActive)) nextTabs.push(nextActive);
      setTabs(nextTabs);
      setActive(nextActive);

      const draft = sanitizeDraft(readJson<unknown>(draftKey(key)));
      if (draft && (!sameFiles(draft.files, baseFiles) || !sameDirs(allDirs(draft.files, draft.dirs), normalized))) setRecovery(draft);
      else removeKey(draftKey(key));
      // A jump target written by another page (e.g. dashboard content search) opens at that file and line.
      const jump = validJump(readJson<unknown>(JUMP_KEY), id);
      if (jump) {
        removeKey(JUMP_KEY);
        if (jump.file in baseFiles) {
          setTabs(t => (t.includes(jump.file) ? t : [...t, jump.file]));
          setActive(jump.file);
          setSelected(jump.file);
          jumpRef.current = { file: jump.file, line: jump.line, column: jump.column };
        }
      }
      setLoaded(true);
    })();
    return () => { cancelled = true; };
  }, []);

  const dirsNow = useMemo(() => allDirs(files, dirs), [files, dirs]);
  const savedDirsNow = useMemo(() => allDirs(savedFiles, savedDirList), [savedFiles, savedDirList]);
  const changedNames = useMemo(() => {
    const all = new Set([...Object.keys(files), ...Object.keys(savedFiles)]);
    return [...all].filter(k => files[k] !== savedFiles[k]);
  }, [files, savedFiles]);
  const dirty = changedNames.length > 0 || !sameDirs(dirsNow, savedDirsNow);
  const changeCount = changedNames.length || (sameDirs(dirsNow, savedDirsNow) ? 0 : 1);
  const dirtySet = useMemo(() => new Set(changedNames), [changedNames]);

  const runLang = active ? entryLanguage(active) : null;
  const dlang = active ? debugLanguage(active) : null;
  const tree = useMemo(() => buildTree(files, dirsNow), [files, dirsNow]);
  const shownTree = useMemo(() => filterTree(tree, filter.trim().toLowerCase()), [tree, filter]);

  // --- Persist editor state (draft, mirror for Debugger/Workspace pages, tabs) ---
  useEffect(() => {
    if (!loaded) return;
    writeJson('uncode', files);
  }, [files, loaded]);

  useEffect(() => {
    if (!loaded) return;
    const key = project.id ?? SCRATCH;
    const t = setTimeout(() => {
      writeJson(draftKey(key), { files, dirs: dirsNow, tabs, active, at: Date.now() } satisfies Draft);
      writeJson(tabsKey(key), { tabs, active });
    }, 250);
    return () => clearTimeout(t);
  }, [files, dirsNow, tabs, active, loaded, project.id]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // --- Saving ---
  const saveAll = useCallback(async (auto = false) => {
    if (!loaded || savingRef.current) return;
    if (!dirty && !auto) { setFlash('All changes are already saved.'); return; }
    if (!dirty && auto) return;
    const key = project.id ?? SCRATCH;
    const snapshotFiles = files;
    const snapshotDirs = dirsNow;
    if (!project.id) {
      writeJson(savedKey(SCRATCH), { files: snapshotFiles, dirs: snapshotDirs, at: Date.now() });
      setSavedFiles(snapshotFiles);
      setSavedDirList(snapshotDirs);
      setFlash(auto ? `Auto-saved at ${new Date().toLocaleTimeString()}.` : 'Saved to local storage (scratch editor).');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const { code, data } = await postJson('projects/save', { id: project.id, files: snapshotFiles, dirs: snapshotDirs });
      if (code === 200) {
        setSavedFiles(snapshotFiles);
        const normalized = Array.isArray(data.dirs) ? data.dirs as string[] : snapshotDirs;
        setSavedDirList(normalized);
        setFlash(auto ? `Auto-saved at ${new Date().toLocaleTimeString()}.` : 'Project saved.');
        setNotice('');
      } else setNotice(data.error ?? 'Could not save the project.');
    } catch { setNotice(RUNNER_DOWN); } finally { savingRef.current = false; setSaving(false); }
  }, [loaded, dirty, files, dirsNow, project.id]);
  saveAllRef.current = saveAll;

  useEffect(() => {
    if (!loaded || !settings.autoSave || !dirty || saving) return;
    const t = setTimeout(() => { void saveAllRef.current(true); }, 1500);
    return () => clearTimeout(t);
  }, [loaded, settings.autoSave, dirty, files, dirs, saving]);

  function updateSettings(patch: Partial<EditorSettings>) {
    setSettings(s => {
      const next = { ...s, ...patch };
      saveSettings(next);
      return next;
    });
  }
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    ed.updateOptions({
      fontSize: settings.fontSize, tabSize: settings.tabSize, detectIndentation: false,
      minimap: { enabled: settings.minimap }, wordWrap: settings.wordWrap ? 'on' : 'off',
      folding: settings.folding, matchBrackets: settings.bracketMatching ? 'always' : 'never',
      autoIndent: settings.autoIndent ? 'full' : 'none',
    });
  }, [settings, mounted]);

  // Split view: keep the secondary pane on a different, existing file.
  useEffect(() => {
    if (settings.layout !== 'split' || !loaded) return;
    setSplitFile(sf => (sf && sf in files && sf !== active ? sf : (Object.keys(files).find(f => f !== active) ?? '')));
  }, [settings.layout, files, active, loaded]);
  useEffect(() => { setMoveDest(''); }, [selected]);

  // --- Tabs ---
  function openFile(name: string) {
    if (!(name in files)) return;
    setTabs(t => (t.includes(name) ? t : [...t, name]));
    setActive(name);
    setSelected(name);
  }
  function closeTab(name: string) {
    setTabs(t => {
      const i = t.indexOf(name);
      const next = t.filter(x => x !== name);
      if (active === name) setActive(next[Math.min(i, next.length - 1)] ?? '');
      return next;
    });
  }
  function openAt(file: string, line?: number, column?: number) {
    if (!(file in files)) return;
    const col = Math.max(1, column ?? 1);
    jumpRef.current = line ? { file, line, column: col } : null;
    setTabs(t => (t.includes(file) ? t : [...t, file]));
    setSelected(file);
    if (file === active) {
      const ed = editorRef.current;
      if (ed && line) { ed.revealLineInCenter(line); ed.setPosition({ lineNumber: line, column: col }); ed.focus(); jumpRef.current = null; }
    } else setActive(file);
  }
  const openAtRef = useRef(openAt);
  openAtRef.current = openAt;
  const applyLspChanges = useCallback((changes: Record<string, LspEdit[]>) => {
    setFiles(f => {
      const { files: next, changed } = applyChanges(f, changes);
      return changed.length ? next : f;
    });
  }, []);
  const applyLspChangesRef = useRef(applyLspChanges);
  applyLspChangesRef.current = applyLspChanges;
  useEffect(() => {
    const j = jumpRef.current;
    const ed = editorRef.current;
    if (!j || !ed || j.file !== active) return;
    const id = requestAnimationFrame(() => {
      ed.revealLineInCenter(j.line);
      ed.setPosition({ lineNumber: j.line, column: j.column });
      ed.focus();
      jumpRef.current = null;
    });
    return () => cancelAnimationFrame(id);
  }, [active, mounted]);

  // --- Explorer operations ---
  function createFile() {
    const n = newFile.trim();
    if (!validFile(n)) { setNotice(`Invalid file path "${n}". Use letters, digits, _ or - with / between folders and one of: .c .h .cpp .hpp .py .java .js .txt (up to 20 files).`); return; }
    if (n in files) { setNotice(`"${n}" already exists.`); return; }
    if (Object.keys(files).length >= MAX_FILES) { setNotice(`A project can contain at most ${MAX_FILES} files.`); return; }
    setFiles(f => ({ ...f, [n]: '' }));
    setDirs(allDirs({ ...files, [n]: '' }, dirs));
    setTabs(t => (t.includes(n) ? t : [...t, n]));
    setActive(n); setSelected(n);
    setNewFile(''); setNotice(''); setFlash('');
  }
  function createFolder() {
    const d = newFolder.trim();
    if (!validDir(d)) { setNotice(`Invalid folder path "${d}". Use letters, digits, _ or - with / between folders (up to 5 levels).`); return; }
    if (dirsNow.includes(d) || d in files) { setNotice(`Folder "${d}" already exists.`); return; }
    setDirs([...dirsNow, d]);
    setNewFolder(''); setNotice(''); setSelected(d); setFlash('');
  }
  function commitRename() {
    if (renameValue === null || !selected) return;
    const old = selected, next = renameValue.trim();
    if (next === old) { setRenameValue(null); return; }
    const isDir = dirsNow.includes(old);
    if (isDir) {
      if (!validDir(next)) { setNotice(`Invalid folder path "${next}".`); return; }
      if (next.startsWith(old + '/')) { setNotice('A folder cannot be moved inside itself.'); return; }
      if (dirsNow.includes(next) || next in files) { setNotice(`"${next}" already exists.`); return; }
      const clash = Object.keys(files).find(f => f.startsWith(next + '/') && !f.startsWith(old + '/'));
      if (clash) { setNotice(`"${next}" already contains files.`); return; }
      const map = (p: string) => (p === old ? next : p.startsWith(old + '/') ? next + p.slice(old.length) : p);
      const nextFiles: Record<string, string> = {};
      for (const [k, v] of Object.entries(files)) nextFiles[map(k)] = v;
      setFiles(nextFiles);
      setDirs(allDirs(nextFiles, dirsNow.map(map).filter(d => d !== old)));
      setTabs(t => t.map(map));
      setActive(a => map(a));
      setSelected(next);
      setProblems([]); setSearchResults(null);
      setRenameValue(null); setNotice('');
    } else {
      if (!(old in files)) { setRenameValue(null); return; }
      if (!validFile(next)) { setNotice(`Invalid file path "${next}".`); return; }
      if (next in files) { setNotice(`"${next}" already exists.`); return; }
      const nextFiles: Record<string, string> = {};
      for (const [k, v] of Object.entries(files)) nextFiles[k === old ? next : k] = v;
      setFiles(nextFiles);
      setDirs(allDirs(nextFiles, dirsNow));
      setTabs(t => t.map(x => (x === old ? next : x)));
      setActive(a => (a === old ? next : a));
      setSelected(next);
      setProblems([]); setSearchResults(null);
      setRenameValue(null); setNotice('');
    }
  }
  function deleteSelected() {
    if (!selected) return;
    if (dirsNow.includes(selected)) {
      const prefix = selected + '/';
      const inside = Object.keys(files).filter(f => f.startsWith(prefix));
      if (inside.length >= Object.keys(files).length) { setNotice('A project needs at least one file. Create or move another file before deleting this folder.'); return; }
      if (!confirm(`Delete folder "${selected}"${inside.length ? ` and the ${inside.length} file(s) inside it` : ''}?`)) return;
      const nextFiles: Record<string, string> = {};
      for (const [k, v] of Object.entries(files)) if (!k.startsWith(prefix)) nextFiles[k] = v;
      setFiles(nextFiles);
      setDirs(allDirs(nextFiles, dirsNow.filter(d => d !== selected && !d.startsWith(prefix))));
      const nextTabs = tabs.filter(t => t in nextFiles);
      setTabs(nextTabs);
      if (active && !(active in nextFiles)) setActive(nextTabs[0] ?? '');
      setSelected(''); setRenameValue(null); setProblems([]); setSearchResults(null); setNotice('');
    } else if (selected in files) {
      if (Object.keys(files).length <= 1) { setNotice('A project needs at least one file.'); return; }
      const nextFiles = { ...files };
      delete nextFiles[selected];
      setFiles(nextFiles);
      const i = tabs.indexOf(selected);
      const nextTabs = tabs.filter(t => t !== selected);
      setTabs(nextTabs);
      if (active === selected) setActive(nextTabs[Math.min(i, nextTabs.length - 1)] ?? '');
      setSelected(''); setRenameValue(null); setProblems([]); setSearchResults(null); setNotice('');
    }
  }
  function removeActiveFile() {
    if (!active) return;
    setSelected(active);
    deleteFileByName(active);
  }
  function deleteFileByName(name: string) {
    if (Object.keys(files).length <= 1) { setNotice('A project needs at least one file.'); return; }
    const nextFiles = { ...files };
    delete nextFiles[name];
    setFiles(nextFiles);
    const i = tabs.indexOf(name);
    const nextTabs = tabs.filter(t => t !== name);
    setTabs(nextTabs);
    if (active === name) setActive(nextTabs[Math.min(i, nextTabs.length - 1)] ?? '');
    setSelected(''); setRenameValue(null); setProblems([]); setNotice('');
  }

  // --- Move files/folders (drag-and-drop and the Move control) ---
  function moveEntryTo(src: string, destDir: string) {
    const res = moveEntry(files, dirsNow, src, destDir);
    if ('error' in res) { setNotice(res.error); setFlash(''); return; }
    const map = (p: string) => (p === src ? res.target : p.startsWith(src + '/') ? res.target + p.slice(src.length) : p);
    setFiles(res.files);
    setDirs(res.dirs);
    setTabs(t => t.map(map));
    setActive(a => map(a));
    setSelected(res.target);
    setSplitFile(sf => (sf ? map(sf) : sf));
    setCollapsed(c => { const next: Record<string, boolean> = {}; for (const [k, v] of Object.entries(c)) next[map(k)] = v; return next; });
    setProblems([]); setSearchResults(null); setNotice('');
    setFlash(`Moved ${src} → ${destDir || 'project root'}.`);
  }
  function startDrag(e: ReactDragEvent, path: string) {
    dragRef.current = path;
    setDragging(path);
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', path); } catch {}
  }
  function endDrag() { dragRef.current = null; setDragging(null); setDragOver(null); }
  function dropOn(destDir: string, e: ReactDragEvent) {
    e.preventDefault();
    e.stopPropagation();
    const src = dragRef.current;
    endDrag();
    if (src) moveEntryTo(src, destDir);
  }
  function dragOverFolder(e: ReactDragEvent, folder: string) {
    const src = dragRef.current;
    if (!src || src === folder || folder.startsWith(src + '/')) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (dragOver !== folder) setDragOver(folder);
  }

  // --- File history: saved versions, preview and restore ---
  async function refreshHistory(id: string) {
    try {
      const { code, data } = await postJson('projects/history', { id });
      if (code === 200 && Array.isArray(data.files)) setHistoryData({ loading: false, error: '', files: data.files as HistFile[] });
      else setHistoryData({ loading: false, error: data.error ?? `Could not load history (HTTP ${code}).`, files: [] });
    } catch { setHistoryData({ loading: false, error: RUNNER_DOWN, files: [] }); }
  }
  function openHistory() {
    if (!project.id) return;
    setHistoryOpen(true); setHistPreview(null); setHistSel(null);
    setHistoryData({ loading: true, error: '', files: [] });
    void refreshHistory(project.id);
  }
  async function previewVersion(file: string, rev: number) {
    setHistSel({ file, rev });
    setHistBusy(true);
    try {
      const { code, data } = await postJson('projects/historyGet', { id: project.id, file, rev });
      if (code === 200) {
        setHistPreview({ file, rev, at: Number(data.at) || Date.now(), content: String(data.content ?? '') });
        setHistoryData(h => ({ ...h, error: '' }));
      } else setHistoryData(h => ({ ...h, error: data.error ?? `Could not load this version (HTTP ${code}).` }));
    } catch { setHistoryData(h => ({ ...h, error: RUNNER_DOWN })); }
    setHistBusy(false);
  }
  async function restoreVersion() {
    if (!project.id || !histPreview) return;
    setHistBusy(true);
    try {
      const { code, data } = await postJson('projects/restoreFile', { id: project.id, file: histPreview.file, rev: histPreview.rev });
      if (code !== 200 || !data.files) {
        setHistoryData(h => ({ ...h, error: data.error ?? `Could not restore this version (HTTP ${code}).` }));
        setHistBusy(false);
        return;
      }
      const restored = histPreview.file;
      const nextFiles = data.files as Record<string, string>;
      const nextDirs = allDirs(nextFiles, Array.isArray(data.dirs) ? (data.dirs as unknown[]).filter((d): d is string => typeof d === 'string' && validDir(d)) : []);
      setFiles(nextFiles); setDirs(nextDirs);
      setSavedFiles(nextFiles); setSavedDirList(nextDirs);
      setTabs(t => { const kept = t.filter(x => x in nextFiles); return kept.includes(restored) ? kept : [...kept, restored]; });
      setActive(restored); setSelected(restored);
      setProblems([]); setSearchResults(null); setRecovery(null); setNotice('');
      setFlash(`Restored ${restored} from ${formatWhen(histPreview.at)}. The saved project now contains this version.`);
      await refreshHistory(project.id);
      setHistoryOpen(false); setHistPreview(null); setHistSel(null);
    } catch { setHistoryData(h => ({ ...h, error: RUNNER_DOWN })); }
    setHistBusy(false);
  }

  // --- Project settings: compiler options and debugger behaviour (persisted by the runner) ---
  function openProjectSettings() {
    if (!project.id) return;
    const compiler: Partial<Record<Lang, CompileOptions>> = {};
    for (const [lang, opts] of Object.entries(projectSettings.compiler ?? {})) if (opts) compiler[lang as Lang] = { ...opts };
    setPsDraft({ compiler });
    setPsStop(projectSettings.debugger?.stopOnEntry === true);
    setPsIdle(projectSettings.debugger?.idleTimeoutSeconds !== undefined ? String(projectSettings.debugger.idleTimeoutSeconds) : '');
    setPsMax(projectSettings.debugger?.maxDurationSeconds !== undefined ? String(projectSettings.debugger.maxDurationSeconds) : '');
    setPsError('');
    setPsOpen(true);
  }
  function setDraftOpt(lang: Lang, key: keyof CompileOptions, value: string) {
    setPsDraft(d => {
      const compiler = { ...(d.compiler ?? {}) };
      const cur: CompileOptions = { ...(compiler[lang] ?? {}) };
      if (value) cur[key] = value; else delete cur[key];
      if (Object.keys(cur).length) compiler[lang] = cur; else delete compiler[lang];
      return { compiler };
    });
  }
  async function saveProjectSettings() {
    if (!project.id) return;
    setPsSaving(true); setPsError('');
    const settings: ProjectSettings = {};
    const compiler: Partial<Record<Lang, CompileOptions>> = {};
    for (const [lang, opts] of Object.entries(psDraft.compiler ?? {})) {
      const o: CompileOptions = {};
      if (opts?.standard) o.standard = opts.standard;
      if (opts?.optimization) o.optimization = opts.optimization;
      if (opts?.warnings) o.warnings = opts.warnings;
      if (Object.keys(o).length) compiler[lang as Lang] = o;
    }
    if (Object.keys(compiler).length) settings.compiler = compiler;
    const dbg: NonNullable<ProjectSettings['debugger']> = { stopOnEntry: psStop };
    if (psIdle.trim() !== '') dbg.idleTimeoutSeconds = Number(psIdle);
    if (psMax.trim() !== '') dbg.maxDurationSeconds = Number(psMax);
    settings.debugger = dbg;
    try {
      const { code, data } = await postJson('projects/settings', { id: project.id, settings });
      if (code === 200) {
        setProjectSettings((data.settings ?? {}) as ProjectSettings);
        setPsOpen(false); setNotice('');
        setFlash('Project settings saved.');
      } else setPsError(data.error ?? `Could not save the project settings (HTTP ${code}).`);
    } catch { setPsError(RUNNER_DOWN); }
    setPsSaving(false);
  }

  // --- Text search across the project ---
  function searchProject() {
    const q = searchQuery.trim().toLowerCase();
    if (!q) { setSearchResults(null); return; }
    const hits: SearchHit[] = [];
    for (const [file, content] of Object.entries(files)) {
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(q)) {
          hits.push({ file, line: i + 1, text: lines[i].trim().slice(0, 160) });
          if (hits.length >= 200) break;
        }
      }
      if (hits.length >= 200) break;
    }
    setSearchResults(hits);
  }

  // --- Upload / download ---
  async function upload(list: FileList | null) {
    if (!list) return;
    const skipped: string[] = [];
    let nextFiles = { ...files };
    let count = Object.keys(nextFiles).length;
    for (const f of Array.from(list)) {
      if (!validFile(f.name)) { skipped.push(`${f.name} (unsupported name)`); continue; }
      if (f.size > MAX_FILE_SIZE) { skipped.push(`${f.name} (larger than 200 KB)`); continue; }
      if (f.name in nextFiles) { skipped.push(`${f.name} (already exists)`); continue; }
      if (count >= MAX_FILES) { skipped.push(`${f.name} (project is limited to ${MAX_FILES} files)`); continue; }
      nextFiles = { ...nextFiles, [f.name]: await f.text() };
      count++;
    }
    setFiles(nextFiles);
    setDirs(allDirs(nextFiles, dirs));
    if (skipped.length) setNotice('Skipped: ' + skipped.join(', ')); else setNotice('');
  }
  function download() {
    if (!active) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([files[active] ?? ''], { type: 'text/plain' }));
    a.download = baseName(active);
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // --- Run / compile ---
  const execute = useCallback(async (mode: 'run' | 'compile') => {
    if (!active || !runLang || job) return;
    const id = crypto.randomUUID();
    setJob({ id, mode });
    setResult(null);
    setNotice('');
    setFlash('');
    try {
      const { data } = await postJson(mode === 'run' ? 'run' : 'compile', {
        id, language: runLang, entry: active, stdin,
        options: projectSettings.compiler?.[runLang],
        files: Object.entries(files).map(([name, content]) => ({ name, content })),
      });
      setResult(data);
      const diags = data.error ? [] : parseDiagnostics(String(data.stderr ?? ''), Object.keys(files));
      setProblems(diags);
      if (diags.length) setBottomTab('problems');
    } catch {
      setResult({ error: RUNNER_DOWN });
    }
    setJob(null);
  }, [active, runLang, job, stdin, files, projectSettings]);
  runRef.current = () => { void execute('run'); };

  async function stop() {
    if (!job) return;
    try { await postJson('stop', { id: job.id }); } catch {}
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F8') { e.preventDefault(); e.stopPropagation(); gotoProblemRef.current(e.shiftKey ? -1 : 1); return; }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 's') { e.preventDefault(); e.stopPropagation(); void saveAllRef.current(false); }
      else if (k === 'enter') { e.preventDefault(); e.stopPropagation(); runRef.current(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // --- Monaco markers: compiler diagnostics ('uncode') and language server diagnostics ('lsp') ---
  useEffect(() => {
    const monaco = monacoRef.current;
    if (!monaco) return;
    const byFile = new Map<string, Diagnostic[]>();
    for (const d of problems) {
      const list = byFile.get(d.file) ?? [];
      list.push(d);
      byFile.set(d.file, list);
    }
    const lspByFile = new Map<string, LspProblem[]>();
    for (const d of lspProblems) {
      const list = lspByFile.get(d.file) ?? [];
      list.push(d);
      lspByFile.set(d.file, list);
    }
    for (const model of monaco.editor.getModels()) {
      const file = fileOfModel(model);
      const list = byFile.get(file) ?? [];
      monaco.editor.setModelMarkers(model, 'uncode', list.map(d => ({
        severity: d.severity === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
        startLineNumber: d.line, startColumn: d.column ?? 1, endLineNumber: d.line, endColumn: (d.column ?? 1) + 1,
        message: d.message, source: 'UNCODE',
      })));
      monaco.editor.setModelMarkers(model, 'lsp', (lspByFile.get(file) ?? []).map(d => lspMarker(monaco, model, d)));
    }
  }, [problems, lspProblems, active, mounted]);

  // --- Problems panel: language server diagnostics + compiler diagnostics ---
  const allProblems: ProblemItem[] = useMemo(() => {
    const out: ProblemItem[] = [
      ...lspProblems.map(p => ({ file: p.file, line: p.line, column: p.col, severity: p.severity, message: p.message, source: p.source || 'language server' })),
      ...problems.map(d => ({ file: d.file, line: d.line, column: d.column, severity: d.severity as ProblemItem['severity'], message: d.message, source: 'compiler' })),
    ];
    out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || (a.column ?? 1) - (b.column ?? 1));
    return out;
  }, [lspProblems, problems]);

  function gotoProblem(dir: 1 | -1) {
    if (!allProblems.length) return;
    const ed = editorRef.current;
    const pos = ed?.getPosition();
    const cur = { file: activeRef.current, line: pos?.lineNumber ?? 1, column: pos?.column ?? 1 };
    const after = (p: ProblemItem) => p.file > cur.file || (p.file === cur.file && (p.line > cur.line || (p.line === cur.line && (p.column ?? 1) > cur.column)));
    const before = (p: ProblemItem) => p.file < cur.file || (p.file === cur.file && (p.line < cur.line || (p.line === cur.line && (p.column ?? 1) < cur.column)));
    const next = dir === 1 ? (allProblems.find(after) ?? allProblems[0]) : ([...allProblems].reverse().find(before) ?? allProblems[allProblems.length - 1]);
    if (next) openAt(next.file, next.line, next.column ?? 1);
  }
  gotoProblemRef.current = gotoProblem;

  // Dispose the Monaco providers on unmount; overlays only make sense while the server is ready.
  useEffect(() => () => { lspProviderRef.current?.dispose(); lspProviderRef.current = null; }, []);
  useEffect(() => { if (lspStatus.state !== 'ready') setOverlay(null); }, [lspStatus.state]);
  useEffect(() => {
    if (!overlay) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOverlay(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [overlay]);
  useEffect(() => {
    if (!historyOpen && !psOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setHistoryOpen(false); setPsOpen(false); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [historyOpen, psOpen]);

  function capReason(cap: LspCapability): string {
    if (!active) return 'Open a source file first.';
    if (lspStatus.state === 'starting') return 'The language server is still starting.';
    if (lspStatus.state === 'error') return 'The language server is unavailable.';
    if (lspStatus.state === 'off') return 'No language server handles this file type.';
    if (!lspCaps?.[cap]) return `${lspStatus.server ?? 'This language server'} does not support ${LSP_FEATURE_LABEL[cap]} for ${LANG_LABEL[lspStatus.language ?? 'c']}.`;
    return '';
  }

  async function findReferences() {
    const ed = editorRef.current;
    const pos = ed?.getPosition();
    const file = activeRef.current;
    if (!ed || !pos || !file) return;
    setOverlay({ kind: 'references', loading: true, error: '' });
    const r = await lspRequestRef.current('textDocument/references', { file, line: pos.lineNumber - 1, character: pos.column - 1, includeDeclaration: true });
    if (!r.ok) { setOverlay({ kind: 'references', loading: false, error: r.error ?? 'Reference search failed.' }); return; }
    setOverlay({ kind: 'references', loading: false, error: '', refs: (r.result?.locations ?? []) as LspLocation[] });
  }
  function openSymbols() {
    setSymbolQuery('');
    setOverlay({ kind: 'symbols', loading: false, error: '', searched: false });
  }
  async function runSymbolSearch() {
    const q = symbolQuery.trim();
    setOverlay({ kind: 'symbols', loading: true, error: '', searched: true });
    const r = await lspRequestRef.current('workspace/symbol', { query: q });
    setOverlay(o => {
      if (!o || o.kind !== 'symbols') return o;
      if (!r.ok) return { ...o, loading: false, error: r.error ?? 'Symbol search failed.' };
      return { ...o, loading: false, error: '', symbols: (r.result?.symbols ?? []) as LspWorkspaceSymbol[] };
    });
  }
  const lspUnsupported = lspCaps ? (Object.keys(LSP_FEATURE_LABEL) as LspCapability[]).filter(k => !lspCaps[k]).map(k => LSP_FEATURE_LABEL[k]) : [];
  const intelligenceButtons: [LspCapability, string, () => void, string][] = [
    ['definition', 'Go to definition', () => runAction('editor.action.revealDefinition'), 'Jump to the definition of the symbol at the cursor (F12)'],
    ['references', 'Find references', () => { void findReferences(); }, 'List every reference to the symbol at the cursor (Shift+F12)'],
    ['rename', 'Rename symbol', () => runAction('editor.action.rename'), 'Rename the symbol across the project (F2)'],
    ['codeAction', 'Quick fix', () => runAction('editor.action.quickFix'), 'Show code actions for the diagnostic at the cursor (Ctrl+.)'],
    ['formatting', 'Format document', () => runAction('editor.action.formatDocument'), 'Format the active file with the language server (Shift+Alt+F)'],
    ['documentSymbol', 'Outline', () => runAction('editor.action.quickOutline'), 'Browse the symbols of the active file (Ctrl+Shift+O)'],
    ['workspaceSymbol', 'Workspace symbols', openSymbols, 'Search symbols across every file of this language'],
  ];

  const runAction = (id: string) => {
    // Standalone Monaco only runs quick input actions while the editor owns focus.
    const ed = editorRef.current;
    if (!ed) return;
    ed.focus();
    const a = ed.getAction(id);
    if (a) { if (a.isSupported?.() !== false) a.run(); return; }
    // Actions registered with registerAction2 (e.g. Go to definition) are commands, not editor actions.
    ed.trigger('uncode', id, null);
  };

  function restoreDraft() {
    if (!recovery) return;
    setFiles(recovery.files);
    setDirs(allDirs(recovery.files, recovery.dirs));
    setTabs(recovery.tabs);
    setActive(recovery.active);
    setRecovery(null);
    setNotice('');
    setFlash('Unsaved changes restored from this browser. Save them to keep them.');
  }
  function discardDraft() {
    if (!recovery) return;
    removeKey(draftKey(project.id ?? SCRATCH));
    setRecovery(null);
  }

  const renderNodes = (nodes: TreeNode[], depth: number) => nodes.map(n => {
    if (n.dir) {
      const isCollapsed = !filter.trim() && !!collapsed[n.path];
      const over = dragOver === n.path;
      return (
        <li key={n.path}>
          <div draggable data-path={n.path} data-dir="true" onDragStart={e => startDrag(e, n.path)} onDragEnd={endDrag}
            onDragOver={e => dragOverFolder(e, n.path)} onDrop={e => { if (dragRef.current) dropOn(n.path, e); }}
            className={`flex items-center rounded-md pr-1 text-[13px] ${over ? 'bg-sky-500/15 ring-2 ring-sky-500/60' : selected === n.path ? 'bg-sky-600/10 text-sky-700 dark:bg-sky-400/15 dark:text-sky-300' : 'text-slate-700 dark:text-slate-300'} ${dragging === n.path ? 'opacity-50' : ''}`} style={{ paddingLeft: depth * 12 }}>
            <button type="button" aria-expanded={!isCollapsed} title={n.path} onClick={() => { setCollapsed(c => ({ ...c, [n.path]: !c[n.path] })); setSelected(n.path); }}
              className="flex min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800">
              <span aria-hidden className="inline-block w-3 text-center text-[10px] text-slate-400">{isCollapsed ? '▸' : '▾'}</span>
              <span aria-hidden className="text-amber-500">▮</span>
              <span className="truncate font-mono">{n.name}</span>
            </button>
          </div>
          {!isCollapsed && <ul className="space-y-0.5">{renderNodes(n.children, depth + 1)}</ul>}
        </li>
      );
    }
    return (
      <li key={n.path}>
        <div draggable data-path={n.path} onDragStart={e => startDrag(e, n.path)} onDragEnd={endDrag}
          className={`flex items-center rounded-md pr-1 text-[13px] ${active === n.path ? 'bg-sky-600/10 font-semibold text-sky-700 dark:bg-sky-400/15 dark:text-sky-300' : selected === n.path ? 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100' : 'text-slate-700 dark:text-slate-300'} ${dragging === n.path ? 'opacity-50' : ''}`} style={{ paddingLeft: depth * 12 }}>
          <button type="button" onClick={() => openFile(n.path)} aria-current={active === n.path ? 'true' : undefined} title={n.path}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800">
            <span aria-hidden className="inline-block w-3 text-[9px] text-slate-400">●</span>
            <span className="truncate font-mono">{n.name}</span>
            {dirtySet.has(n.path) && <span className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" title="Unsaved changes" aria-label="Unsaved changes" />}
          </button>
        </div>
      </li>
    );
  });

  const hasProjectOptions = Object.keys(projectSettings.compiler ?? {}).length > 0 || projectSettings.debugger !== undefined;
  const projectLangs = LANGS.filter(l => Object.keys(files).some(f => langOf(f) === l));
  const moveTarget = selected ? (moveDest ? `${moveDest}/${baseName(selected)}` : baseName(selected)) : '';
  const moveChoices = dirsNow.filter(d => !selected || !(d === selected || d.startsWith(selected + '/')));
  const editorTheme = resolveTheme(settings.editorTheme, dark);
  const editorOptions = {
    fontSize: settings.fontSize, tabSize: settings.tabSize, minimap: { enabled: settings.minimap }, wordWrap: settings.wordWrap ? 'on' : 'off',
    folding: settings.folding, matchBrackets: settings.bracketMatching ? 'always' : 'never', autoIndent: settings.autoIndent ? 'full' : 'none',
  };
  const split = settings.layout === 'split';
  const splitOptions = Object.keys(files).filter(f => f !== active);

  return (
    <div className="flex min-h-dvh flex-col md:h-dvh" data-layout={settings.layout}>
      <Header />
      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-4 py-2 dark:border-slate-800 dark:bg-slate-900">
        <a href="/" className="text-sm font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200" title="Back to the project dashboard">← Projects</a>
        <span className="h-5 w-px bg-slate-200 dark:bg-slate-700" aria-hidden />
        <span className="max-w-48 truncate text-sm font-semibold" title={project.id ?? 'Scratch editor'}>
          {project.name}{!project.id && <span className="ml-1.5 rounded bg-slate-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">scratch</span>}
        </span>
        <span className="h-5 w-px bg-slate-200 dark:bg-slate-700" aria-hidden />
        <button type="button" className={btnPrimary} onClick={() => execute('run')} disabled={!runLang || !!job} title="Run the active file in the Docker worker (Ctrl+Enter)">{job?.mode === 'run' ? 'Running…' : 'Run'}</button>
        <button type="button" className={btnNeutral} onClick={() => execute('compile')} disabled={!runLang || !!job} title="Compile the active file without running it">{job?.mode === 'compile' ? 'Compiling…' : 'Compile'}</button>
        <button type="button" className={btnNeutral} onClick={stop} disabled={!job}>Stop</button>
        <button type="button" className={btnNeutral} onClick={() => void saveAll(false)} disabled={saving || !dirty} title="Save every open file to the project (Ctrl+S)">
          {saving ? 'Saving…' : dirty ? `Save all (${changeCount})` : 'Saved'}
        </button>
        <span className="text-xs text-slate-500 dark:text-slate-400" role="status">
          {flash || (dirty ? `${changeCount} unsaved change${changeCount === 1 ? '' : 's'}` : 'All changes saved')}
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          {dlang && active && <a href="/debug" className={btnNeutral}>Debug in {DEBUG_LABEL[dlang]}</a>}
          <button type="button" className={btnNeutral} onClick={() => runAction('actions.find')} disabled={!active} title="Find in the active file (Ctrl+F)">Find</button>
          <button type="button" className={btnNeutral} onClick={() => runAction('editor.action.startFindReplaceAction')} disabled={!active} title="Find and replace (Ctrl+H)">Replace</button>
          <button type="button" className={btnNeutral} onClick={() => runAction('editor.action.gotoLine')} disabled={!active} title="Go to line (Ctrl+G)">Go to line</button>
          <button type="button" className={btnNeutral} onClick={openHistory} disabled={!project.id} title={project.id ? 'Browse saved versions of project files and restore an older version' : 'Save the editor as a project to keep file history'}>History</button>
          <button type="button" className={btnNeutral} onClick={openProjectSettings} disabled={!project.id} data-configured={hasProjectOptions ? 'true' : undefined} title={project.id ? 'Compiler options and debugger settings for this project' : 'Open or create a project to configure project settings'}>Project settings</button>
          <button type="button" className={btnNeutral} aria-pressed={settings.minimap} onClick={() => updateSettings({ minimap: !settings.minimap })} title="Toggle the code minimap">Minimap</button>
          <button type="button" className={btnNeutral} aria-expanded={settingsOpen} onClick={() => setSettingsOpen(o => !o)}>Settings</button>
        </span>
      </div>

      {settingsOpen && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-slate-200 bg-slate-50 px-4 py-2 text-sm dark:border-slate-800 dark:bg-slate-950/60" aria-label="Editor settings">
          <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            Font size
            <select aria-label="Font size" value={settings.fontSize} onChange={e => updateSettings({ fontSize: Number(e.target.value) })} className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950">
              {[12, 13, 14, 16, 18, 20, 22].map(n => <option key={n} value={n}>{n} px</option>)}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            Tab size
            <select aria-label="Tab size" value={settings.tabSize} onChange={e => updateSettings({ tabSize: Number(e.target.value) })} className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950">
              {[2, 4, 8].map(n => <option key={n} value={n}>{n} spaces</option>)}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <input type="checkbox" aria-label="Minimap" checked={settings.minimap} onChange={e => updateSettings({ minimap: e.target.checked })} /> Minimap
          </label>
          <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <input type="checkbox" aria-label="Word wrap" checked={settings.wordWrap} onChange={e => updateSettings({ wordWrap: e.target.checked })} /> Word wrap
          </label>
          <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <input type="checkbox" aria-label="Auto save" checked={settings.autoSave} onChange={e => updateSettings({ autoSave: e.target.checked })} /> Auto save
          </label>
          <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <input type="checkbox" aria-label="Folding" checked={settings.folding} onChange={e => updateSettings({ folding: e.target.checked })} /> Folding
          </label>
          <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <input type="checkbox" aria-label="Bracket matching" checked={settings.bracketMatching} onChange={e => updateSettings({ bracketMatching: e.target.checked })} /> Bracket matching
          </label>
          <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <input type="checkbox" aria-label="Auto indent" checked={settings.autoIndent} onChange={e => updateSettings({ autoIndent: e.target.checked })} /> Auto indent
          </label>
          <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            Editor theme
            <select aria-label="Editor theme" value={settings.editorTheme} onChange={e => updateSettings({ editorTheme: e.target.value as EditorSettings['editorTheme'] })} className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950">
              <option value="auto">Auto (follow app)</option>
              <option value="vs">Light (vs)</option>
              <option value="vs-dark">Dark (vs-dark)</option>
              <option value="hc-black">High contrast dark (hc-black)</option>
              <option value="hc-light">High contrast light (hc-light)</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            Layout
            <select aria-label="Editor layout" value={settings.layout} onChange={e => updateSettings({ layout: e.target.value as LayoutMode })} className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950">
              <option value="default">Default (explorer, editor, panel)</option>
              <option value="focus">Focus (editor only)</option>
              <option value="split">Split (two editors side by side)</option>
            </select>
          </label>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Shortcuts: Ctrl+S save all · Ctrl+Enter run · Ctrl+F find · Ctrl+H replace · Ctrl+G go to line · F8 / Shift+F8 next / previous problem
          </span>
        </div>
      )}

      {recovery && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm text-amber-900 dark:text-amber-200" role="alert">
          <span>Unsaved changes from this browser ({formatWhen(recovery.at)}) were found for this {project.id ? 'project' : 'scratch editor'}.</span>
          <button type="button" className={btnNeutral} onClick={restoreDraft}>Restore changes</button>
          <button type="button" className={btnNeutral} onClick={discardDraft}>Discard</button>
        </div>
      )}
      {notice && <div role="alert" className="shrink-0 border-b border-rose-500/40 bg-rose-500/10 px-4 py-2 text-sm text-rose-700 dark:text-rose-300">{notice}</div>}

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* Explorer + search */}
        {settings.layout !== 'focus' && (
        <aside className="flex max-h-[55vh] shrink-0 flex-col overflow-auto border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 md:max-h-none md:w-72 md:border-b-0 md:border-r" aria-label="Explorer">
          <div className="flex items-center justify-between px-3 pb-1 pt-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Explorer</span>
            <span className="text-[11px] text-slate-400">{Object.keys(files).length}/{MAX_FILES} files</span>
          </div>
          <div className="px-2 pb-2">
            <input aria-label="Filter files" placeholder="Filter files…" value={filter} onChange={e => setFilter(e.target.value)} className={`${input} w-full font-sans`} />
          </div>
          {shownTree.length === 0 ? (
            <p className="px-3 pb-2 text-xs text-slate-500 dark:text-slate-400">{filter.trim() ? `No files match “${filter.trim()}”.` : 'No files yet.'}</p>
          ) : (
            <ul className={`space-y-0.5 rounded-md px-2 pb-2 ${dragOver === '' && dragging ? 'bg-sky-500/10 ring-2 ring-sky-500/60' : ''}`} aria-label="Project files"
              onDragOver={e => { if (dragRef.current) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dragOver !== '') setDragOver(''); } }}
              onDragLeave={e => { if (e.target === e.currentTarget && dragOver === '') setDragOver(null); }}
              onDrop={e => { if (dragRef.current) dropOn('', e); }}>{renderNodes(shownTree, 0)}</ul>
          )}

          <div className="border-t border-slate-200 px-2 py-2 dark:border-slate-800">
            {selected && renameValue === null && (
              <div className="mb-2">
                <div className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400" title={selected}>Selected: {selected}</div>
                <div className="mt-1 flex gap-1">
                  <button type="button" className={btnSmall} onClick={() => { setRenameValue(selected); setNotice(''); }}>Rename</button>
                  <button type="button" className={`${btnSmall} text-rose-700 hover:bg-rose-500/10 dark:text-rose-300`} onClick={deleteSelected}>Delete</button>
                  <button type="button" className={btnSmall} onClick={() => setSelected('')}>Clear</button>
                </div>
                <div className="mt-1 flex items-center gap-1">
                  <select aria-label="Move selected to folder" value={moveDest} onChange={e => setMoveDest(e.target.value)} className={`${selectSm} min-w-0 flex-1`}>
                    <option value="">Project root</option>
                    {moveChoices.map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                  <button type="button" className={btnSmall} disabled={moveTarget === selected} onClick={() => moveEntryTo(selected, moveDest)} title={`Move ${selected} to ${moveDest || 'the project root'}`}>Move</button>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">Or drag a file or folder onto a folder (or onto the file list) to move it.</p>
              </div>
            )}
            {renameValue !== null && (
              <form className="mb-2 flex flex-col gap-1" onSubmit={e => { e.preventDefault(); commitRename(); }}>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">Renaming <span className="font-mono">{selected}</span></span>
                <input aria-label="Rename path" autoFocus value={renameValue} onChange={e => setRenameValue(e.target.value)} className={`${input} w-full`} spellCheck={false} />
                <div className="flex gap-1">
                  <button type="submit" className={btnSmall}>Apply rename</button>
                  <button type="button" className={btnSmall} onClick={() => setRenameValue(null)}>Cancel</button>
                </div>
              </form>
            )}
            <form className="flex gap-1" onSubmit={e => { e.preventDefault(); createFile(); }}>
              <input aria-label="New file path" placeholder="src/new_file.py" value={newFile} onChange={e => setNewFile(e.target.value)} className={`${input} min-w-0 flex-1`} spellCheck={false} />
              <button type="submit" className={btnSmall}>New file</button>
            </form>
            <form className="mt-1 flex gap-1" onSubmit={e => { e.preventDefault(); createFolder(); }}>
              <input aria-label="New folder path" placeholder="src/utils" value={newFolder} onChange={e => setNewFolder(e.target.value)} className={`${input} min-w-0 flex-1`} spellCheck={false} />
              <button type="submit" className={btnSmall}>New folder</button>
            </form>
            <div className="mt-2 flex flex-wrap gap-1">
              <button type="button" className={btnSmall} onClick={() => uploadRef.current?.click()}>Upload files</button>
              <input ref={uploadRef} type="file" multiple hidden accept=".c,.h,.cpp,.hpp,.py,.java,.js,.txt" onChange={async e => { await upload(e.target.files); e.target.value = ''; }} />
              <button type="button" className={btnSmall} onClick={download} disabled={!active}>Download {active ? baseName(active) : ''}</button>
            </div>
          </div>

          <div className="border-t border-slate-200 px-2 py-2 dark:border-slate-800">
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Search in project</div>
            <form className="mt-1 flex gap-1" onSubmit={e => { e.preventDefault(); searchProject(); }}>
              <input aria-label="Search in project" placeholder="Text to find in all files…" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} className={`${input} min-w-0 flex-1 font-sans`} />
              <button type="submit" className={btnSmall}>Search</button>
            </form>
            {searchResults !== null && (
              <div className="mt-1" aria-label="Search results">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {searchResults.length === 0 ? `No matches for “${searchQuery.trim()}”.` : `${searchResults.length}${searchResults.length >= 200 ? '+' : ''} match${searchResults.length === 1 ? '' : 'es'}`}
                  <button type="button" className="ml-2 underline" onClick={() => { setSearchResults(null); setSearchQuery(''); }}>Clear</button>
                </div>
                <ul className="mt-1 max-h-44 space-y-0.5 overflow-auto">
                  {searchResults.map((h, i) => (
                    <li key={i}>
                      <button type="button" onClick={() => openAt(h.file, h.line)} className="block w-full truncate rounded px-1 py-0.5 text-left font-mono text-[11px] hover:bg-slate-100 dark:hover:bg-slate-800" title={`${h.file}:${h.line}  ${h.text}`}>
                        <span className="text-sky-700 dark:text-sky-300">{baseName(h.file)}:{h.line}</span> <span className="text-slate-500 dark:text-slate-400">{h.text}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </aside>
        )}

        {/* Editor + bottom panel */}
        <main className="flex min-w-0 flex-1 flex-col md:min-h-0">
          <div className="flex shrink-0 items-stretch overflow-x-auto border-b border-slate-200 bg-slate-100 dark:border-slate-800 dark:bg-slate-900" role="tablist" aria-label="Open files">
            {tabs.map(name => (
              <div key={name} className={`flex items-center gap-1 border-r border-slate-200 text-[13px] dark:border-slate-800 ${name === active ? 'bg-white dark:bg-slate-950' : 'bg-transparent'}`}>
                <button type="button" role="tab" aria-selected={name === active} onClick={() => { setActive(name); setSelected(name); }} title={name}
                  className={`flex items-center gap-1.5 py-1.5 pl-3 pr-1 font-mono ${name === active ? 'font-semibold text-slate-900 dark:text-white' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'}`}>
                  {baseName(name)}
                  {dirtySet.has(name) && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" title="Unsaved changes" aria-label={`${name} has unsaved changes`} />}
                </button>
                <button type="button" aria-label={`Close ${name}`} onClick={() => closeTab(name)} className="px-1.5 py-1.5 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400">×</button>
              </div>
            ))}
            {tabs.length === 0 && <span className="px-3 py-1.5 text-xs text-slate-500 dark:text-slate-400">No open files</span>}
          </div>

          {!runLang && active && (
            <div className="shrink-0 border-b border-amber-500/40 bg-amber-500/10 px-4 py-1.5 text-sm text-amber-800 dark:text-amber-300">
              <span className="font-mono">{active}</span> is not directly runnable. Open an entry file (.c, .cpp, .py, .java or .js) to run or debug it.
            </div>
          )}

          {/* Language intelligence: backed by a real language server running in the Docker worker */}
          <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-950/60" aria-label="Code intelligence">
            <span role="status" data-lsp-state={lspStatus.state} className="inline-flex items-center gap-1.5 font-medium">
              {lspStatus.state === 'ready' ? (
                <>
                  <span aria-hidden className="h-2 w-2 rounded-full bg-emerald-500" />
                  <span className="text-emerald-700 dark:text-emerald-300" title={`${lspStatus.server} ${lspStatus.version} running in the Docker worker for this ${LANG_LABEL[lspStatus.language ?? 'c']} project`}>{lspStatus.server} {lspStatus.version} · {LANG_LABEL[lspStatus.language ?? 'c']}</span>
                  {lspUnsupported.length > 0 && <span className="font-normal text-slate-500 dark:text-slate-400">{' · '}Not supported by this server: {lspUnsupported.join(', ')}</span>}
                </>
              ) : lspStatus.state === 'starting' ? (
                <>
                  <span className="h-3 w-3 animate-spin rounded-full border-2 border-sky-500 border-t-transparent" aria-hidden />
                  <span className="text-slate-600 dark:text-slate-300">Starting {LANG_LABEL[lspStatus.language ?? 'c']} language server…</span>
                </>
              ) : lspStatus.state === 'error' ? (
                <>
                  <span className="text-rose-700 dark:text-rose-300">Language server unavailable for {LANG_LABEL[lspStatus.language ?? 'c']}: {lspStatus.message}</span>
                  <button type="button" onClick={lsp.retry} className={btnSmall} title="Try to start the language server again">Retry</button>
                </>
              ) : (
                <span className="text-slate-500 dark:text-slate-400">{active ? 'No language server for this file type.' : 'No file open.'}</span>
              )}
            </span>
            <span className="ml-auto flex flex-wrap items-center gap-1" aria-label="Language intelligence actions">
              {intelligenceButtons.map(([cap, label, onClick, desc]) => {
                const reason = capReason(cap);
                return (
                  <button key={cap} type="button" onClick={onClick} disabled={!!reason}
                    title={reason || `${desc} — served by ${lspStatus.server}`}
                    className={btnSmall}>
                    {label}
                  </button>
                );
              })}
            </span>
          </div>

          <div className="relative h-[48vh] shrink-0 md:h-auto md:min-h-0 md:flex-1 md:shrink">
            <div className="flex h-full w-full min-w-0">
              <div className={`h-full min-w-0 ${split ? 'flex-1' : 'w-full'}`}>
              {loaded && active ? (
                <CodeEditor
                  // Monaco 0.53 does not refresh its cursor config when autoIndent changes via updateOptions, so remount on that toggle.
                  key={`autoindent-${settings.autoIndent}`}
                  path={active}
                  keepCurrentModel
                  language={monacoLanguage(active)}
                  theme={editorTheme}
                  value={files[active] ?? ''}
                  options={editorOptions}
                  onMount={(e, monaco) => {
                    editorRef.current = e;
                    monacoRef.current = monaco;
                    lspProviderRef.current?.dispose();
                    lspProviderRef.current = registerLspProviders(monaco, {
                      request: (method, params) => lspRequestRef.current(method, params),
                      capabilities: () => lspCapsRef.current,
                      open: (file, line, column) => {
                        if (!(file in filesRef.current)) return false;
                        openAtRef.current(file, line, column);
                        return true;
                      },
                      applyChanges: changes => applyLspChangesRef.current(changes),
                      // Deferred so an edit applied by Monaco right after (e.g. rename) does not clear the note.
                      note: message => { setTimeout(() => setFlash(message), 0); },
                    });
                    setMounted(n => n + 1);
                  }}
                  onChange={v => {
                    if (!active) return;
                    setFiles(f => ({ ...f, [active]: v }));
                    if (problems.length) setProblems([]);
                    setFlash('');
                  }}
                />
              ) : loaded ? (
                <div className="flex h-full items-center justify-center p-4 text-sm text-slate-500 dark:text-slate-400">
                  {Object.keys(files).length ? 'No file is open. Choose a file in the explorer or create a new one.' : 'This project has no files. Create one in the explorer.'}
                </div>
              ) : (
                <div className="p-4 text-sm text-slate-500" role="status">Loading workspace…</div>
              )}
              </div>
              {split && (
                <div className="flex h-full min-w-0 flex-1 flex-col border-l border-slate-200 dark:border-slate-800" aria-label="Secondary editor">
                  <div className="flex shrink-0 items-center gap-1.5 border-b border-slate-200 bg-slate-50 px-2 py-1 text-xs dark:border-slate-800 dark:bg-slate-950/60">
                    <span className="font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Split view</span>
                    <select aria-label="Secondary editor file" value={splitFile} onChange={e => setSplitFile(e.target.value)} className={`${selectSm} min-w-0 flex-1 font-mono`}>
                      {splitOptions.length === 0 && <option value="">No other file in this project</option>}
                      {splitOptions.map(f => <option key={f} value={f}>{f}</option>)}
                    </select>
                  </div>
                  {loaded && splitFile && splitFile in files && splitFile !== active ? (
                    <div className="min-h-0 flex-1">
                      <CodeEditor
                        key={`autoindent-${settings.autoIndent}`}
                        path={splitFile}
                        keepCurrentModel
                        language={monacoLanguage(splitFile)}
                        theme={editorTheme}
                        value={files[splitFile] ?? ''}
                        options={editorOptions}
                        onChange={v => { setFiles(f => ({ ...f, [splitFile]: v })); setFlash(''); }}
                      />
                    </div>
                  ) : (
                    <div className="flex flex-1 items-center justify-center p-4 text-sm text-slate-500 dark:text-slate-400">
                      {splitOptions.length === 0 ? 'Add another file to the project to compare it side by side.' : 'Choose a file in the secondary pane to compare it side by side.'}
                    </div>
                  )}
                </div>
              )}
            </div>

            {overlay && (
              <div role="dialog" aria-label={overlay.kind === 'references' ? 'References' : 'Workspace symbols'}
                className="absolute right-3 top-3 z-30 flex max-h-[calc(100%-1.5rem)] w-96 max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-lg border border-slate-300 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900">
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 dark:border-slate-800">
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    {overlay.kind === 'references' ? `References${overlay.refs ? ` (${overlay.refs.length})` : ''}` : 'Workspace symbols'}
                  </span>
                  <button type="button" aria-label="Close overlay" onClick={() => setOverlay(null)} className="rounded px-1.5 text-base leading-none text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">×</button>
                </div>
                {overlay.kind === 'symbols' && (
                  <form className="flex shrink-0 gap-1 border-b border-slate-200 p-2 dark:border-slate-800" onSubmit={e => { e.preventDefault(); void runSymbolSearch(); }}>
                    <input aria-label="Workspace symbol query" autoFocus placeholder="Symbol name (empty lists all)" value={symbolQuery} onChange={e => setSymbolQuery(e.target.value)} className={`${input} min-w-0 flex-1`} spellCheck={false} />
                    <button type="submit" className={btnSmall} disabled={overlay.loading}>{overlay.loading ? 'Searching…' : 'Find symbols'}</button>
                  </form>
                )}
                <div className="min-h-0 flex-1 overflow-auto p-1.5 text-[13px]">
                  {overlay.kind === 'references' ? (
                    overlay.loading ? <p className="p-2 text-slate-500 dark:text-slate-400">Searching for references…</p>
                      : overlay.error ? <p className="p-2 text-rose-700 dark:text-rose-300">{overlay.error}</p>
                      : !overlay.refs?.length ? <p className="p-2 text-slate-500 dark:text-slate-400">No references found for the symbol at the cursor.</p>
                      : (
                        <ul className="space-y-0.5" aria-label="Reference results">
                          {overlay.refs.map((l, i) => (
                            <li key={i}>
                              <button type="button" onClick={() => { setOverlay(null); openAt(l.file, l.line, l.character + 1); }}
                                className="block w-full truncate rounded px-2 py-1 text-left font-mono text-xs hover:bg-slate-100 dark:hover:bg-slate-800" title={`${l.file}:${l.line}:${l.character + 1}`}>
                                <span className="text-sky-700 dark:text-sky-300">{l.file}:{l.line}</span>
                                <span className="text-slate-400">:{l.character + 1}</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )
                  ) : overlay.loading ? (
                    <p className="p-2 text-slate-500 dark:text-slate-400">Searching the workspace…</p>
                  ) : overlay.error ? (
                    <p className="p-2 text-rose-700 dark:text-rose-300">{overlay.error}</p>
                  ) : !overlay.searched ? (
                    <p className="p-2 text-slate-500 dark:text-slate-400">Type a symbol name and press Find symbols to search every file in this project.</p>
                  ) : !overlay.symbols?.length ? (
                    <p className="p-2 text-slate-500 dark:text-slate-400">No symbols found.</p>
                  ) : (
                    <ul className="space-y-0.5" aria-label="Workspace symbol results">
                      {overlay.symbols.map((s, i) => (
                        <li key={i}>
                          <button type="button" onClick={() => { setOverlay(null); openAt(s.file, s.line, s.character + 1); }}
                            className="block w-full rounded px-2 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800" title={`${s.file}:${s.line}`}>
                            <span className="font-semibold text-slate-800 dark:text-slate-100">{s.name}</span>
                            {s.container && <span className="text-slate-400"> · {s.container}</span>}
                            <span className="block truncate font-mono text-[11px] text-sky-700 dark:text-sky-300">{s.file}:{s.line}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </div>

          {settings.layout !== 'focus' && (
          <section className="flex h-72 shrink-0 flex-col border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 md:h-80" aria-label="Output, problems and terminal">
            <div className="flex shrink-0 items-center gap-1 border-b border-slate-200 px-2 pt-1 dark:border-slate-800" role="tablist" aria-label="Bottom panel">
              {([['output', 'Output'], ['problems', `Problems${allProblems.length ? ` (${allProblems.length})` : ''}`], ['terminal', 'Terminal']] as const).map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={bottomTab === id} onClick={() => setBottomTab(id)}
                  className={`rounded-t-md border-b-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide ${bottomTab === id
                    ? 'border-sky-500 text-sky-700 dark:text-sky-300'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'}`}>
                  {label}
                </button>
              ))}
              {bottomTab === 'problems' && (
                <span className="ml-auto mb-1 flex items-center gap-1">
                  <button type="button" aria-label="Previous problem" title="Jump to the previous problem (Shift+F8)" disabled={!allProblems.length} onClick={() => gotoProblem(-1)}
                    className={`${btnSmall} disabled:cursor-not-allowed disabled:opacity-45`}>Prev</button>
                  <button type="button" aria-label="Next problem" title="Jump to the next problem (F8)" disabled={!allProblems.length} onClick={() => gotoProblem(1)}
                    className={`${btnSmall} disabled:cursor-not-allowed disabled:opacity-45`}>Next</button>
                </span>
              )}
              {bottomTab === 'output' && active && (
                <button type="button" aria-label={`Remove ${active}`} onClick={removeActiveFile} className="ml-auto mb-1 rounded px-2 py-1 text-xs text-slate-400 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400" title={`Delete ${active}`}>Delete file</button>
              )}
            </div>
            {bottomTab === 'output' && (
              <div className="flex min-h-0 flex-1 flex-col md:flex-row">
                <label className="flex shrink-0 flex-col border-b border-slate-200 dark:border-slate-800 md:w-52 md:border-b-0 md:border-r">
                  <span className="px-3 pt-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Standard input (stdin)</span>
                  <textarea aria-label="Standard input" placeholder="Input for scanf / input() / Scanner / readFileSync(0)…" spellCheck={false}
                    value={stdin} onChange={e => setStdin(e.target.value)}
                    className="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-[13px] outline-none placeholder:text-slate-400" />
                </label>
                <div className="min-h-0 flex-1 overflow-auto p-3" aria-live="polite">
                  <OutputPanel result={result} busy={job?.mode ?? null} />
                </div>
              </div>
            )}
            {bottomTab === 'problems' && (
              <div className="min-h-0 flex-1 overflow-auto p-2" aria-label="Problems">
                {allProblems.length === 0 ? (
                  <p className="p-1 text-sm text-slate-500 dark:text-slate-400">
                    {lspStatus.state === 'ready'
                      ? `No problems. ${lspStatus.server} reports no diagnostics for this project, and Compile or Run adds real compiler output to this list.`
                      : 'No problems. Compile or Run checks the active file with the real compiler. Language server diagnostics appear here once a language server is running.'}
                  </p>
                ) : (
                  <ul className="space-y-0.5">
                    {allProblems.map((d, i) => (
                      <li key={i}>
                        <button type="button" onClick={() => openAt(d.file, d.line, d.column ?? 1)}
                          className="flex w-full flex-wrap items-baseline gap-x-2 rounded-md px-2 py-1 text-left font-mono text-[13px] hover:bg-slate-100 dark:hover:bg-slate-800">
                          <span className={`text-[11px] font-semibold uppercase ${d.severity === 'error' ? 'text-rose-600 dark:text-rose-400' : d.severity === 'warning' ? 'text-amber-600 dark:text-amber-400' : 'text-sky-600 dark:text-sky-400'}`}>{d.severity}</span>
                          <span className="text-sky-700 dark:text-sky-300">{d.file}:{d.line}{d.column ? `:${d.column}` : ''}</span>
                          <span className="min-w-0 flex-1 whitespace-pre-wrap break-words font-sans text-slate-700 dark:text-slate-300">{d.message}</span>
                          <span className="rounded bg-slate-500/10 px-1.5 py-0.5 font-sans text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400">{d.source}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {bottomTab === 'terminal' && (
              <div className="min-h-0 flex-1">
                <TerminalPanel files={files} activeFile={active} />
              </div>
            )}
          </section>
          )}
        </main>
      </div>

      {historyOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-4" role="presentation"
          onMouseDown={e => { if (e.target === e.currentTarget) setHistoryOpen(false); }}>
          <div role="dialog" aria-modal="true" aria-label="File history"
            className="flex max-h-[85vh] w-[56rem] max-w-full flex-col overflow-hidden rounded-xl border border-slate-300 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
              <h2 className="text-sm font-semibold">File history<span className="ml-1.5 font-normal text-slate-500 dark:text-slate-400">· {project.name}</span></h2>
              <button type="button" aria-label="Close history" onClick={() => setHistoryOpen(false)} className="rounded px-1.5 text-base leading-none text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">×</button>
            </div>
            {historyData.error && <div role="alert" className="shrink-0 border-b border-rose-500/40 bg-rose-500/10 px-4 py-2 text-sm text-rose-700 dark:text-rose-300">{historyData.error}</div>}
            <div className="flex min-h-0 flex-1 flex-col md:flex-row">
              <div className="max-h-56 w-full shrink-0 overflow-auto border-b border-slate-200 p-2 dark:border-slate-800 md:max-h-none md:w-72 md:border-b-0 md:border-r">
                {historyData.loading ? (
                  <p className="p-2 text-sm text-slate-500 dark:text-slate-400" role="status">Loading history…</p>
                ) : historyData.files.length === 0 ? (
                  <p className="p-2 text-sm text-slate-500 dark:text-slate-400">No saved versions yet. Save the project (Ctrl+S) to record a version of every file.</p>
                ) : historyData.files.map(f => (
                  <div key={f.file} className="mb-2">
                    <div className="truncate px-1 font-mono text-xs font-semibold text-slate-700 dark:text-slate-200" title={f.file}>{f.file}</div>
                    <ul className="mt-0.5 space-y-0.5" aria-label={`Versions of ${f.file}`}>
                      {f.versions.map((v, i) => {
                        const isSel = histSel?.file === f.file && histSel?.rev === v.rev;
                        return (
                          <li key={v.rev}>
                            <button type="button" aria-pressed={isSel} aria-label={`Preview version ${v.rev} of ${f.file}`} onClick={() => void previewVersion(f.file, v.rev)}
                              className={`block w-full rounded px-1.5 py-0.5 text-left text-[11px] ${isSel ? 'bg-sky-600/15 font-semibold text-sky-700 dark:bg-sky-400/15 dark:text-sky-300' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
                              {i === 0 ? 'Latest' : `Version ${f.versions.length - i}`} · {formatWhen(v.at)} · {v.size} B
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
                <p className="mt-2 px-1 text-[11px] text-slate-500 dark:text-slate-400">A version is recorded whenever you save the project. Up to 10 versions per file are kept, and versions of deleted files stay available here.</p>
              </div>
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                {histPreview ? (
                  <>
                    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-2 text-xs dark:border-slate-800">
                      <span className="font-mono font-semibold">{histPreview.file}</span>
                      <span className="text-slate-500 dark:text-slate-400">saved {formatWhen(histPreview.at)} · {histPreview.content.length} characters</span>
                      <button type="button" className={`${btnPrimary} ml-auto`} onClick={() => void restoreVersion()} disabled={histBusy}>{histBusy ? 'Working…' : 'Restore this version'}</button>
                    </div>
                    <pre aria-label="Version preview" className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words bg-slate-50 p-3 font-mono text-xs dark:bg-slate-950">{histPreview.content}</pre>
                    <p className="shrink-0 border-t border-slate-200 px-3 py-1.5 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      Restoring writes this version into the saved project (other files keep their saved content) and replaces unsaved edits in the editor.
                    </p>
                  </>
                ) : (
                  <p className="p-4 text-sm text-slate-500 dark:text-slate-400">Choose a version on the left to preview its contents.</p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {psOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-4" role="presentation"
          onMouseDown={e => { if (e.target === e.currentTarget) setPsOpen(false); }}>
          <div role="dialog" aria-modal="true" aria-label="Project settings"
            className="flex max-h-[85vh] w-[44rem] max-w-full flex-col overflow-hidden rounded-xl border border-slate-300 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
              <h2 className="text-sm font-semibold">Project settings<span className="ml-1.5 font-normal text-slate-500 dark:text-slate-400">· {project.name}</span></h2>
              <button type="button" aria-label="Close project settings" onClick={() => setPsOpen(false)} className="rounded px-1.5 text-base leading-none text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">×</button>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4 text-sm">
              {psError && <div role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-700 dark:text-rose-300">{psError}</div>}
              <section aria-label="Compiler options">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Compiler options</h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Applied to Run and Compile for the matching language in this project. The runner only accepts the values listed here.</p>
                <div className="mt-2 space-y-2">
                  {projectLangs.map(lang => {
                    const spec = COMPILE_OPTIONS[lang];
                    const cur = psDraft.compiler?.[lang] ?? {};
                    if (!spec.standards.length && !spec.optimizations.length && !spec.warnings.length) {
                      return (
                        <div key={lang} className="rounded-md border border-slate-200 p-2 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                          <span className="font-semibold text-slate-700 dark:text-slate-200">{LANG_LABEL[lang]}</span> has no compiler flags in UNCODE: {lang === 'python' ? 'files are syntax-checked with Python compile() and run directly with python3.' : 'files are syntax-checked with node --check and run directly with Node.js.'}
                        </div>
                      );
                    }
                    return (
                      <fieldset key={lang} className="rounded-md border border-slate-200 p-2 dark:border-slate-800">
                        <legend className="px-1 text-xs font-semibold">{LANG_LABEL[lang]}</legend>
                        <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-slate-600 dark:text-slate-300">
                          {spec.standards.length > 0 && (
                            <label className="flex items-center gap-1.5">Standard
                              <select aria-label={`${LANG_LABEL[lang]} standard`} value={cur.standard ?? ''} onChange={e => setDraftOpt(lang, 'standard', e.target.value)} className={selectSm}>
                                <option value="">Compiler default</option>
                                {spec.standards.map(v => <option key={v} value={v}>{lang === 'c' ? v.toUpperCase() : v === 'c++17' ? 'C++17' : 'C++20'}</option>)}
                              </select>
                            </label>
                          )}
                          {spec.optimizations.length > 0 && (
                            <label className="flex items-center gap-1.5">Optimization
                              <select aria-label={`${LANG_LABEL[lang]} optimization`} value={cur.optimization ?? ''} onChange={e => setDraftOpt(lang, 'optimization', e.target.value)} className={selectSm}>
                                <option value="">Default (-O0)</option>
                                {spec.optimizations.map(v => <option key={v} value={v}>{`-${v}`}</option>)}
                              </select>
                            </label>
                          )}
                          {spec.warnings.length > 0 && (
                            <label className="flex items-center gap-1.5">Warnings
                              <select aria-label={`${LANG_LABEL[lang]} warnings`} value={cur.warnings ?? ''} onChange={e => setDraftOpt(lang, 'warnings', e.target.value)} className={selectSm}>
                                <option value="">{lang === 'java' ? 'Default' : 'Default (-Wall)'}</option>
                                {spec.warnings.filter(w => w !== 'default').map(w => (
                                  <option key={w} value={w}>{lang === 'java' ? 'All warnings (-Xlint:all)' : w === 'extra' ? 'Extra (-Wall -Wextra)' : 'Off (-w)'}</option>
                                ))}
                              </select>
                            </label>
                          )}
                        </div>
                      </fieldset>
                    );
                  })}
                </div>
              </section>
              <section aria-label="Debugger settings">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Debugger</h3>
                <div className="mt-2 space-y-2 text-xs text-slate-600 dark:text-slate-300">
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" aria-label="Stop on entry" checked={psStop} onChange={e => setPsStop(e.target.checked)} />
                    Stop on entry — pause at the first line of the program when debugging starts
                  </label>
                  <label className="flex items-center gap-1.5">
                    Idle timeout (seconds)
                    <input aria-label="Idle timeout seconds" type="number" min={5} max={600} step={1} placeholder="60" value={psIdle} onChange={e => setPsIdle(e.target.value)} className={numSm} />
                    <span className="text-slate-500 dark:text-slate-400">5–600, default 60. A session that is not polled for this long closes.</span>
                  </label>
                  <label className="flex items-center gap-1.5">
                    Session limit (seconds)
                    <input aria-label="Session limit seconds" type="number" min={10} max={3600} step={1} placeholder="600" value={psMax} onChange={e => setPsMax(e.target.value)} className={numSm} />
                    <span className="text-slate-500 dark:text-slate-400">10–3600, default 600. The debug container is killed when this is reached.</span>
                  </label>
                  <p className="text-slate-500 dark:text-slate-400">
                    Debug builds always use -g -O0 (debug symbols, no optimisation) so variables stay inspectable; the C/C++ standard and warning options above also apply to debug builds. Python and JavaScript have no compiler flags.
                  </p>
                </div>
              </section>
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-200 px-4 py-2.5 dark:border-slate-800">
              <button type="button" className={btnNeutral} onClick={() => setPsOpen(false)} disabled={psSaving}>Cancel</button>
              <button type="button" className={btnPrimary} onClick={() => void saveProjectSettings()} disabled={psSaving}>{psSaving ? 'Saving…' : 'Save project settings'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
