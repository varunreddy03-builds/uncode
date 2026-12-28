'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Header from './components/Header';
import {
  JUMP_KEY, LANGS, LANG_BLURB, LANG_LABEL, LANG_TAGLINE, TEMPLATES, RUNNER_DOWN, formatWhen, postJson,
  removeKey, validProjectName, writeJson, type Lang,
} from './lib';

const btn = 'inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45';
const btnNeutral = `${btn} border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800`;
const btnPrimary = `${btn} border-sky-600 bg-sky-600 text-white hover:bg-sky-500`;
const btnDanger = `${btn} border-rose-500/50 bg-white text-rose-700 hover:bg-rose-500/10 dark:bg-slate-900 dark:text-rose-300`;
const input = 'rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950';
const card = 'rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900';
const LANG_BADGE: Record<Lang, string> = {
  c: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  cpp: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
  python: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  java: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  javascript: 'bg-yellow-500/15 text-yellow-800 dark:text-yellow-300 border-yellow-500/30',
};

type Project = { id: string; name: string; language: string; fileCount: number; created: number; updated: number; opened: number };
type ContentHit = { projectId: string; projectName: string; language: string; file: string; line: number; text: string };

export default function Dashboard() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [form, setForm] = useState<{ name: string; language: Lang }>({ name: '', language: 'python' });
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [contentQuery, setContentQuery] = useState('');
  const [contentResults, setContentResults] = useState<{ hits: ContentHit[]; truncated: boolean } | null>(null);
  const [contentError, setContentError] = useState('');
  const [contentSearching, setContentSearching] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const live = useRef(true);

  const refresh = useCallback(async (q: string) => {
    try {
      const { code, data } = await postJson('projects/list', { q });
      if (!live.current) return;
      if (code === 200 && Array.isArray(data.projects)) { setProjects(data.projects); setError(''); }
      else setError(data.error ?? `The runner could not list projects (HTTP ${code}).`);
    } catch {
      if (live.current) { setError(RUNNER_DOWN); setProjects(null); }
    }
  }, []);

  useEffect(() => {
    live.current = true;
    refresh('');
    return () => { live.current = false; };
  }, [refresh]);

  useEffect(() => {
    const t = setTimeout(() => { refresh(query); }, 150);
    return () => clearTimeout(t);
  }, [query, refresh]);

  function openInEditor(id: string, files: Record<string, string>, jump?: { file: string; line: number; column?: number }) {
    writeJson('uncode-project', id);
    writeJson('uncode', files);
    if (jump) writeJson(JUMP_KEY, { projectId: id, file: jump.file, line: jump.line, column: jump.column ?? 1 });
    else removeKey(JUMP_KEY);
    location.href = '/editor';
  }

  async function openHit(h: ContentHit) {
    setBusy(true); setNotice('');
    try {
      const { code, data } = await postJson('projects/open', { id: h.projectId });
      if (code !== 200 || !data.files) { setNotice(data.error ?? 'Could not open the project.'); return; }
      openInEditor(h.projectId, data.files, { file: h.file, line: h.line, column: 1 });
    } catch { setNotice(RUNNER_DOWN); } finally { setBusy(false); }
  }

  async function searchContent(q: string) {
    const text = q.trim();
    if (!text) { setContentError('Enter text to search for.'); setContentResults(null); return; }
    setContentSearching(true); setContentError('');
    try {
      const { code, data } = await postJson('projects/search', { q: text });
      if (code === 200 && Array.isArray(data.hits)) setContentResults({ hits: data.hits as ContentHit[], truncated: data.truncated === true });
      else { setContentResults(null); setContentError(data.error ?? `The runner could not search project contents (HTTP ${code}).`); }
    } catch { setContentResults(null); setContentError(RUNNER_DOWN); }
    setContentSearching(false);
  }

  async function openProject(id: string) {
    setBusy(true); setNotice('');
    try {
      const { code, data } = await postJson('projects/open', { id });
      if (code !== 200 || !data.files) { setNotice(data.error ?? 'Could not open the project.'); return; }
      openInEditor(id, data.files);
    } catch { setNotice(RUNNER_DOWN); } finally { setBusy(false); }
  }

  async function create(name: string, language: Lang) {
    if (!validProjectName(name)) { setNotice('Enter a project name of 1 to 80 characters.'); return; }
    setBusy(true); setNotice('');
    try {
      const { code, data } = await postJson('projects/create', { name: name.trim(), language });
      if (code !== 200 || !data.id) { setNotice(data.error ?? 'Could not create the project.'); return; }
      openInEditor(data.id, data.files);
    } catch { setNotice(RUNNER_DOWN); } finally { setBusy(false); }
  }

  async function rename(id: string) {
    if (!renaming) return;
    if (!validProjectName(renaming.name)) { setNotice('Enter a project name of 1 to 80 characters.'); return; }
    setBusy(true); setNotice('');
    try {
      const { code, data } = await postJson('projects/rename', { id, name: renaming.name.trim() });
      if (code !== 200) { setNotice(data.error ?? 'Could not rename the project.'); return; }
      setRenaming(null);
      await refresh(query);
    } catch { setNotice(RUNNER_DOWN); } finally { setBusy(false); }
  }

  async function remove(p: Project) {
    if (!confirm(`Delete project "${p.name}"? This cannot be undone.`)) return;
    setBusy(true); setNotice('');
    try {
      const { code, data } = await postJson('projects/delete', { id: p.id });
      if (code !== 200) { setNotice(data.error ?? 'Could not delete the project.'); return; }
      try { if (readProjectId() === p.id) removeKey('uncode-project'); } catch {}
      await refresh(query);
    } catch { setNotice(RUNNER_DOWN); } finally { setBusy(false); }
  }

  const filtered = query.trim().length > 0;

  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main className="mx-auto w-full max-w-5xl flex-1 space-y-6 p-4 md:p-6">
        <section className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Projects</h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Local-first development workspace. Projects are stored on this machine and every run happens in an isolated Docker worker.
            </p>
          </div>
          <a href="/editor" className={btnNeutral} onClick={() => { removeKey('uncode-project'); }}>Open scratch editor</a>
        </section>

        {notice && <div role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">{notice}</div>}
        {error && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">
            <span>{error}</span>
            <button type="button" className={btnNeutral} onClick={() => refresh(query)}>Retry</button>
          </div>
        )}

        <section className={card} aria-labelledby="create-heading">
          <h2 id="create-heading" className="text-lg font-semibold">Create a new project</h2>
          <p className="mb-3 mt-0.5 text-sm text-slate-500 dark:text-slate-400">Pick a template, name it, and start editing. The starter file compiles and runs immediately.</p>
          <form className="flex flex-col gap-2 sm:flex-row sm:items-center" onSubmit={e => { e.preventDefault(); create(form.name, form.language); }}>
            <input ref={nameRef} aria-label="New project name" placeholder="Project name" value={form.name} maxLength={80}
              onChange={e => setForm({ ...form, name: e.target.value })} className={`${input} sm:flex-1`} />
            <select aria-label="Project template" value={form.language} onChange={e => setForm({ ...form, language: e.target.value as Lang })} className={input}>
              {LANGS.map(l => <option key={l} value={l}>{LANG_LABEL[l]} — {TEMPLATES[l].name}</option>)}
            </select>
            <button type="submit" className={btnPrimary} disabled={busy}>{busy ? 'Working…' : 'Create project'}</button>
          </form>
          <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5" aria-label="Project templates">
            {LANGS.map(l => (
              <li key={l} className="flex flex-col rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                <button type="button" onClick={() => { setForm(f => ({ ...f, language: l })); nameRef.current?.focus(); }} aria-label={`Select ${LANG_LABEL[l]} template`}
                  className="text-left">
                  <span className="block text-sm font-semibold">{LANG_LABEL[l]}</span>
                  <span className="mt-0.5 block text-[11px] text-slate-500 dark:text-slate-400">{LANG_TAGLINE[l]}</span>
                </button>
                <p className="mt-2 flex-1 text-xs text-slate-600 dark:text-slate-400">{LANG_BLURB[l]}</p>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">{TEMPLATES[l].name}</span>
                  <button type="button" title={`Create a new ${LANG_LABEL[l]} project from this template`} disabled={busy}
                    onClick={() => { setCreating(true); create(`My ${LANG_LABEL[l]} project`, l).finally(() => setCreating(false)); }}
                    className="rounded-md border border-sky-500/50 px-2 py-1 text-xs font-medium text-sky-700 hover:bg-sky-500/10 disabled:opacity-45 dark:text-sky-300">
                    {creating && form.language === l ? '…' : 'Use'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className={card} aria-labelledby="recent-heading">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="recent-heading" className="text-lg font-semibold">Recent projects <span className="ml-1 text-sm font-normal text-slate-500 dark:text-slate-400">{projects ? `(${projects.length})` : ''}</span></h2>
            <div className="relative">
              <input aria-label="Search projects" placeholder="Search projects by name or language…" value={query} onChange={e => setQuery(e.target.value)}
                className={`${input} w-64 max-w-full`} />
            </div>
          </div>
          {projects === null ? (
            error ? null : <p className="mt-3 text-sm text-slate-500 dark:text-slate-400" role="status">Loading projects…</p>
          ) : projects.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
              {filtered ? <>No projects match “{query.trim()}”.</> : 'No projects yet. Create one above or open a template.'}
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-200 dark:divide-slate-800" aria-label="Recent projects">
              {projects.map(p => (
                <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
                  {renaming?.id === p.id ? (
                    <>
                      <input aria-label="Rename project" value={renaming.name} autoFocus maxLength={80}
                        onChange={e => setRenaming({ ...renaming, name: e.target.value })}
                        onKeyDown={e => { if (e.key === 'Enter') rename(p.id); if (e.key === 'Escape') setRenaming(null); }}
                        className={`${input} min-w-48 flex-1`} />
                      <button type="button" className={btnPrimary} disabled={busy} onClick={() => rename(p.id)}>Save name</button>
                      <button type="button" className={btnNeutral} onClick={() => setRenaming(null)}>Cancel</button>
                    </>
                  ) : (
                    <>
                      <button type="button" onClick={() => openProject(p.id)} disabled={busy}
                        className="min-w-40 flex-1 truncate text-left font-semibold hover:text-sky-700 hover:underline disabled:opacity-60 dark:hover:text-sky-300" title={`Open ${p.name}`}>
                        {p.name}
                      </button>
                      <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${LANG_BADGE[p.language as Lang] ?? LANG_BADGE.python}`}>
                        {LANG_LABEL[p.language as Lang] ?? p.language}
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400">{p.fileCount} {p.fileCount === 1 ? 'file' : 'files'}</span>
                      <span className="text-xs text-slate-500 dark:text-slate-400" title={new Date(p.opened).toLocaleString()}>Opened {formatWhen(p.opened)}</span>
                      <div className="flex gap-1.5">
                        <button type="button" className={btnNeutral} disabled={busy} onClick={() => openProject(p.id)}>Open</button>
                        <button type="button" className={btnNeutral} disabled={busy} onClick={() => { setNotice(''); setRenaming({ id: p.id, name: p.name }); }}>Rename</button>
                        <button type="button" className={btnDanger} disabled={busy} onClick={() => remove(p)}>Delete</button>
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={card} aria-labelledby="content-search-heading">
          <h2 id="content-search-heading" className="text-lg font-semibold">Search file contents across projects</h2>
          <p className="mb-3 mt-0.5 text-sm text-slate-500 dark:text-slate-400">Find a line of code or text in every saved project. Select a match to open that project at the matching file and line.</p>
          <form className="flex flex-col gap-2 sm:flex-row sm:items-center" onSubmit={e => { e.preventDefault(); void searchContent(contentQuery); }}>
            <input aria-label="Search file contents across projects" placeholder="Text to find in all project files…" maxLength={100} value={contentQuery}
              onChange={e => setContentQuery(e.target.value)} className={`${input} sm:flex-1`} />
            <button type="submit" className={btnNeutral} disabled={contentSearching}>{contentSearching ? 'Searching…' : 'Search contents'}</button>
          </form>
          {contentError && <div role="alert" className="mt-2 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">{contentError}</div>}
          {contentResults && (
            <div className="mt-3">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {contentResults.hits.length === 0
                  ? `No project files contain “${contentQuery.trim()}”.`
                  : `${contentResults.hits.length}${contentResults.truncated ? '+' : ''} match${contentResults.hits.length === 1 ? '' : 'es'}${contentResults.truncated ? ' — showing the first 200, refine the search to narrow it down' : ''}`}
                <button type="button" className="ml-2 underline" onClick={() => { setContentResults(null); setContentQuery(''); setContentError(''); }}>Clear</button>
              </div>
              {contentResults.hits.length > 0 && (
                <ul className="mt-1 max-h-72 space-y-0.5 overflow-auto" aria-label="Content search results">
                  {contentResults.hits.map((h, i) => (
                    <li key={`${h.projectId}:${h.file}:${h.line}:${i}`}>
                      <button type="button" disabled={busy} onClick={() => void openHit(h)} title={`${h.projectName} · ${h.file}:${h.line}`}
                        className="block w-full truncate rounded px-2 py-1 text-left hover:bg-slate-100 disabled:opacity-60 dark:hover:bg-slate-800">
                        <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">{h.projectName}</span>
                        <span className="ml-1.5 font-mono text-[11px] text-sky-700 dark:text-sky-300">{h.file}:{h.line}</span>
                        <span className="ml-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">{h.text}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function readProjectId(): string {
  try {
    const raw = JSON.parse(localStorage.getItem('uncode-project') ?? 'null');
    return typeof raw === 'string' ? raw : '';
  } catch { return ''; }
}
