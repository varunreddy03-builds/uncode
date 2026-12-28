import { randomUUID } from 'node:crypto';
import { db } from './store.ts';
import { goodPath, goodDir, parents } from './paths.ts';
import { PROJECT_TEMPLATES } from './templates.ts';
import { languages, checkOptions, type CompileOptions } from './languages.ts';

db.exec(`CREATE TABLE IF NOT EXISTS local_projects(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, language TEXT NOT NULL, files TEXT NOT NULL, dirs TEXT NOT NULL DEFAULT '[]',
  created INTEGER NOT NULL, updated INTEGER NOT NULL, opened INTEGER NOT NULL, settings TEXT NOT NULL DEFAULT '{}')`);
try { db.exec(`ALTER TABLE local_projects ADD COLUMN settings TEXT NOT NULL DEFAULT '{}'`); } catch {}
db.exec(`CREATE TABLE IF NOT EXISTS file_history(
  hid INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, file TEXT NOT NULL, content TEXT NOT NULL, at INTEGER NOT NULL, size INTEGER NOT NULL)`);
db.exec(`CREATE INDEX IF NOT EXISTS file_history_lookup ON file_history(project_id, file, hid)`);
const sql = (q: string) => db.prepare(q);

const MAX_HISTORY_PER_FILE = 10, MAX_HISTORY_ROWS = 2000, MAX_HISTORY_BYTES = 16_000_000;

const goodName = (n: unknown): n is string => typeof n === 'string' && n.trim().length > 0 && n.trim().length <= 80 && !/[\x00-\x1f]/.test(n);
const goodId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);

function goodFiles(f: any): f is Record<string, string> {
  if (!f || typeof f !== 'object' || Array.isArray(f)) return false;
  const keys = Object.keys(f);
  if (!keys.length || keys.length > 20 || JSON.stringify(f).length > 300_000) return false;
  return keys.every(k => goodPath(k) && typeof f[k] === 'string');
}

/** Validates explicit folders and adds every implicit parent of files and folders. */
function normalizeDirs(files: Record<string, string>, dirs: unknown): string[] | null {
  if (dirs !== undefined && (!Array.isArray(dirs) || dirs.length > 50 || !dirs.every(d => goodDir(d)))) return null;
  const all = new Set<string>();
  for (const d of (dirs as string[] | undefined) ?? []) { for (const p of parents(d + '/x')) all.add(p); all.add(d); }
  for (const f of Object.keys(files)) for (const p of parents(f)) all.add(p);
  if (all.size > 50) return null;
  return [...all].sort();
}

export type ProjectSettings = {
  compiler?: Record<string, CompileOptions>;
  debugger?: { stopOnEntry?: boolean; idleTimeoutSeconds?: number; maxDurationSeconds?: number };
};

/** Server-side whitelist validation for project compiler and debugger settings. */
export function goodSettings(raw: any): { value?: ProjectSettings; error?: string } {
  if (raw === undefined) return { value: {} };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Invalid project settings' };
  for (const k of Object.keys(raw)) if (k !== 'compiler' && k !== 'debugger') return { error: 'Unknown project setting' };
  const out: ProjectSettings = {};
  if (raw.compiler !== undefined) {
    const c = raw.compiler;
    if (!c || typeof c !== 'object' || Array.isArray(c)) return { error: 'Invalid compiler settings' };
    const compiler: Record<string, CompileOptions> = {};
    for (const [lang, opts] of Object.entries(c)) {
      if (!Object.hasOwn(languages, lang)) return { error: 'Unsupported language in compiler settings' };
      const checked = checkOptions(lang, opts);
      if (checked.error) return { error: checked.error };
      if (Object.keys(checked.options).length) compiler[lang] = checked.options;
    }
    if (Object.keys(compiler).length) out.compiler = compiler;
  }
  if (raw.debugger !== undefined) {
    const d = raw.debugger;
    if (!d || typeof d !== 'object' || Array.isArray(d)) return { error: 'Invalid debugger settings' };
    const dbg: NonNullable<ProjectSettings['debugger']> = {};
    for (const k of Object.keys(d)) {
      const v = d[k];
      if (k === 'stopOnEntry') {
        if (typeof v !== 'boolean') return { error: 'Invalid stop-on-entry setting' };
        dbg.stopOnEntry = v;
      } else if (k === 'idleTimeoutSeconds') {
        if (!Number.isInteger(v) || v < 5 || v > 600) return { error: 'Idle timeout must be 5 to 600 seconds' };
        dbg.idleTimeoutSeconds = v;
      } else if (k === 'maxDurationSeconds') {
        if (!Number.isInteger(v) || v < 10 || v > 3600) return { error: 'Session limit must be 10 to 3600 seconds' };
        dbg.maxDurationSeconds = v;
      } else return { error: 'Unknown debugger setting' };
    }
    if (Object.keys(dbg).length) out.debugger = dbg;
  }
  return { value: out };
}

/** Records a saved version of a file, keeping the newest versions per file and a bounded global history. */
function addHistory(projectId: string, file: string, content: string, at: number) {
  const lastRow = sql('SELECT content FROM file_history WHERE project_id=? AND file=? ORDER BY hid DESC LIMIT 1').get(projectId, file) as { content: string } | undefined;
  if (lastRow && lastRow.content === content) return;
  sql('INSERT INTO file_history(project_id, file, content, at, size) VALUES(?,?,?,?,?)').run(projectId, file, content, at, Buffer.byteLength(content));
  for (const s of sql('SELECT hid FROM file_history WHERE project_id=? AND file=? ORDER BY hid DESC LIMIT -1 OFFSET ?').all(projectId, file, MAX_HISTORY_PER_FILE) as { hid: number }[]) {
    sql('DELETE FROM file_history WHERE hid=?').run(s.hid);
  }
  for (const e of sql('SELECT hid FROM file_history ORDER BY hid DESC LIMIT -1 OFFSET ?').all(MAX_HISTORY_ROWS) as { hid: number }[]) {
    sql('DELETE FROM file_history WHERE hid=?').run(e.hid);
  }
  let total = (sql('SELECT COALESCE(sum(size),0) AS s FROM file_history').get() as { s: number }).s;
  while (total > MAX_HISTORY_BYTES) {
    const oldest = sql('SELECT hid, size FROM file_history ORDER BY hid ASC LIMIT 1').get() as { hid: number; size: number } | undefined;
    if (!oldest) break;
    sql('DELETE FROM file_history WHERE hid=?').run(oldest.hid);
    total -= oldest.size;
  }
}

type Row = { id: string; name: string; language: string; files: string; dirs: string; created: number; updated: number; opened: number; settings: string };
const full = (r: Row) => ({
  id: r.id, name: r.name, language: r.language, files: JSON.parse(r.files), dirs: JSON.parse(r.dirs),
  settings: JSON.parse(r.settings || '{}'), created: r.created, updated: r.updated, opened: r.opened,
});
const row = (id: unknown) => (goodId(id) ? sql('SELECT * FROM local_projects WHERE id=?').get(id) as Row | undefined : undefined);
const historyRow = (b: any, projectId: string) => {
  if (!goodPath(b.file) || !Number.isInteger(b.rev)) return undefined;
  return sql('SELECT hid, file, content, at, size FROM file_history WHERE hid=? AND project_id=? AND file=?')
    .get(b.rev, projectId, b.file) as { hid: number; file: string; content: string; at: number; size: number } | undefined;
};

export function projects(action: string, b: any): [number, unknown] {
  if (action === 'list') {
    const q = typeof b.q === 'string' ? b.q.trim().toLowerCase() : '';
    const rows = sql('SELECT id,name,language,files,dirs,created,updated,opened FROM local_projects ORDER BY opened DESC').all() as Row[];
    const projects = rows
      .filter(r => !q || r.name.toLowerCase().includes(q) || r.language.toLowerCase().includes(q))
      .map(r => ({ id: r.id, name: r.name, language: r.language, fileCount: Object.keys(JSON.parse(r.files)).length, created: r.created, updated: r.updated, opened: r.opened }));
    return [200, { projects }];
  }
  if (action === 'search') {
    const q = typeof b.q === 'string' ? b.q.trim() : '';
    if (q.length < 1 || q.length > 100) return [400, { error: 'Search text must be 1 to 100 characters' }];
    const needle = q.toLowerCase();
    const rows = sql('SELECT id,name,language,files FROM local_projects ORDER BY opened DESC').all() as Row[];
    const hits: { projectId: string; projectName: string; language: string; file: string; line: number; text: string }[] = [];
    let truncated = false;
    outer: for (const r of rows) {
      const files = JSON.parse(r.files) as Record<string, string>;
      for (const [file, content] of Object.entries(files)) {
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (!lines[i].toLowerCase().includes(needle)) continue;
          if (hits.length >= 200) { truncated = true; break outer; }
          hits.push({ projectId: r.id, projectName: r.name, language: r.language, file, line: i + 1, text: lines[i].trim().slice(0, 160) });
        }
      }
    }
    return [200, { hits, truncated }];
  }
  if (action === 'create') {
    if (!goodName(b.name) || typeof b.language !== 'string' || !Object.hasOwn(PROJECT_TEMPLATES, b.language)) return [400, { error: 'Invalid project' }];
    let files: Record<string, string>;
    if (b.files === undefined) {
      const t = PROJECT_TEMPLATES[b.language];
      files = { [t.name]: t.content };
    } else {
      if (!goodFiles(b.files)) return [400, { error: 'Invalid project files' }];
      files = b.files;
    }
    const dirs = normalizeDirs(files, b.dirs);
    if (!dirs) return [400, { error: 'Invalid folders' }];
    if ((sql('SELECT count(*) n FROM local_projects').get() as any).n >= 200) return [400, { error: 'Limit of 200 projects' }];
    const id = randomUUID(), now = Date.now();
    sql('INSERT INTO local_projects(id,name,language,files,dirs,created,updated,opened,settings) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, b.name.trim(), b.language, JSON.stringify(files), JSON.stringify(dirs), now, now, now, '{}');
    for (const [f, content] of Object.entries(files)) addHistory(id, f, content, now);
    return [200, { id, name: b.name.trim(), language: b.language, files, dirs, settings: {}, created: now, updated: now, opened: now }];
  }
  if (action === 'open') {
    const r = row(b.id);
    if (!r) return [404, { error: 'Project not found' }];
    const now = Date.now();
    sql('UPDATE local_projects SET opened=? WHERE id=?').run(now, r.id);
    return [200, { ...full(r), opened: now }];
  }
  if (action === 'save') {
    const r = row(b.id);
    if (!r) return [404, { error: 'Project not found' }];
    if (!goodFiles(b.files)) return [400, { error: 'Invalid project files' }];
    const dirs = normalizeDirs(b.files, b.dirs === undefined ? JSON.parse(r.dirs) : b.dirs);
    if (!dirs) return [400, { error: 'Invalid folders' }];
    const now = Date.now();
    sql('UPDATE local_projects SET files=?, dirs=?, updated=? WHERE id=?').run(JSON.stringify(b.files), JSON.stringify(dirs), now, r.id);
    const prev = JSON.parse(r.files) as Record<string, string>;
    for (const [f, content] of Object.entries(b.files as Record<string, string>)) if (prev[f] !== content) addHistory(r.id, f, content, now);
    return [200, { updated: now, dirs }];
  }
  if (action === 'settings') {
    const r = row(b.id);
    if (!r) return [404, { error: 'Project not found' }];
    const checked = goodSettings(b.settings);
    if (checked.error) return [400, { error: checked.error }];
    sql('UPDATE local_projects SET settings=? WHERE id=?').run(JSON.stringify(checked.value), r.id);
    return [200, { settings: checked.value }];
  }
  if (action === 'history') {
    const r = row(b.id);
    if (!r) return [404, { error: 'Project not found' }];
    const rows = sql('SELECT hid, file, at, size FROM file_history WHERE project_id=? ORDER BY hid DESC').all(r.id) as { hid: number; file: string; at: number; size: number }[];
    const byFile = new Map<string, { rev: number; at: number; size: number }[]>();
    for (const h of rows) {
      const list = byFile.get(h.file);
      if (list) list.push({ rev: h.hid, at: h.at, size: h.size });
      else byFile.set(h.file, [{ rev: h.hid, at: h.at, size: h.size }]);
    }
    return [200, { files: [...byFile.entries()].map(([file, versions]) => ({ file, versions })) }];
  }
  if (action === 'historyGet') {
    const r = row(b.id);
    if (!r) return [404, { error: 'Project not found' }];
    if (!goodPath(b.file) || !Number.isInteger(b.rev)) return [400, { error: 'Invalid history request' }];
    const h = historyRow(b, r.id);
    if (!h) return [404, { error: 'Version not found' }];
    return [200, { file: h.file, rev: h.hid, at: h.at, content: h.content }];
  }
  if (action === 'restoreFile') {
    const r = row(b.id);
    if (!r) return [404, { error: 'Project not found' }];
    if (!goodPath(b.file) || !Number.isInteger(b.rev)) return [400, { error: 'Invalid history request' }];
    const h = historyRow(b, r.id);
    if (!h) return [404, { error: 'Version not found' }];
    const files = JSON.parse(r.files) as Record<string, string>;
    if (!Object.hasOwn(files, h.file) && Object.keys(files).length >= 20) return [400, { error: 'Limit of 20 files' }];
    files[h.file] = h.content;
    const dirs = normalizeDirs(files, JSON.parse(r.dirs));
    if (!dirs) return [400, { error: 'Invalid folders' }];
    const now = Date.now();
    sql('UPDATE local_projects SET files=?, dirs=?, updated=? WHERE id=?').run(JSON.stringify(files), JSON.stringify(dirs), now, r.id);
    addHistory(r.id, h.file, h.content, now);
    return [200, { files, dirs, updated: now, restored: { file: h.file, rev: h.hid } }];
  }
  if (action === 'rename') {
    const r = row(b.id);
    if (!r) return [404, { error: 'Project not found' }];
    if (!goodName(b.name)) return [400, { error: 'Invalid project name' }];
    sql('UPDATE local_projects SET name=?, updated=? WHERE id=?').run(b.name.trim(), Date.now(), r.id);
    return [200, { name: b.name.trim() }];
  }
  if (action === 'delete') {
    const r = row(b.id);
    if (!r) return [404, { error: 'Project not found' }];
    sql('DELETE FROM local_projects WHERE id=?').run(r.id);
    sql('DELETE FROM file_history WHERE project_id=?').run(r.id);
    return [200, {}];
  }
  return [404, { error: 'Not found' }];
}
