'use client';
import { useEffect, useState } from 'react';
import Header from '../components/Header';
import { matches, type Mode } from '../compare';
import { LANGS, LANG_LABEL, TEMPLATES, entryLanguage, postJson, removeKey, validFile, type Lang } from '../lib';

const btn = 'inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45';
const btnNeutral = `${btn} border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800`;
const btnPrimary = `${btn} border-sky-600 bg-sky-600 text-white hover:bg-sky-500`;
const input = 'rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950';
const card = 'rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900';

const currentFiles = (): Record<string, string> => {
  try {
    const raw = JSON.parse(localStorage.getItem('uncode') ?? 'null');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  } catch {}
  return {};
};
const openFiles = (files: Record<string, string>) => {
  if (!files || !Object.keys(files).length) return;
  if (Object.keys(currentFiles()).length && !confirm('Replace the files currently open in the editor?')) return;
  localStorage.setItem('uncode', JSON.stringify(files));
  removeKey('uncode-project');
  location.href = '/editor';
};

export default function Workspace() {
  const [data, setData] = useState<any>(null);
  const [checking, setChecking] = useState(true);
  const [message, setMessage] = useState('');
  const [form, setForm] = useState({ name: '', password: '' });
  const [entry, setEntry] = useState('');
  const [names, setNames] = useState<string[]>([]);
  const [mode, setMode] = useState<Mode>('trim');
  const [cases, setCases] = useState<{ input: string; expected: string; actual?: string; pass?: boolean }[]>([{ input: '', expected: '' }]);
  const [busy, setBusy] = useState(false);
  const [accountBusy, setAccountBusy] = useState(false);
  const [newProject, setNewProject] = useState<{ name: string; lang: Lang }>({ name: '', lang: 'c' });
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [user, setUser] = useState('');

  async function refresh() {
    try {
      const { code, data: r } = await postJson('account/list', {});
      if (code === 200 && !r.error) setData(r); else setData(null);
    } catch { setData(null); }
    setChecking(false);
  }
  useEffect(() => {
    const files = currentFiles();
    const n = Object.keys(files).filter(f => entryLanguage(f));
    setNames(n);
    setEntry(n[0] ?? '');
    let name = '';
    try {
      const hash = new URLSearchParams(location.hash.slice(1));
      const token = hash.get('token');
      if (token) {
        name = hash.get('name') || '';
        localStorage.setItem('uncode-token', token);
        localStorage.setItem('uncode-user', name);
        history.replaceState(null, '', location.pathname + location.search);
        setMessage(name ? `Signed in as "${name}" with Google.` : 'Signed in with Google.');
      } else if (hash.has('login_error')) {
        setMessage(hash.get('login_error') || 'Google sign-in failed');
        history.replaceState(null, '', location.pathname + location.search);
      }
    } catch {}
    try { if (!name) name = localStorage.getItem('uncode-user') ?? ''; } catch {}
    setUser(name);
    refresh();
  }, []);

  async function act(action: string, body: object = {}) {
    setAccountBusy(true);
    try {
      const { data: r } = await postJson('account/' + action, body);
      if (r.token) {
        try {
          localStorage.setItem('uncode-token', r.token);
          localStorage.setItem('uncode-user', form.name.trim());
        } catch {}
        setUser(form.name.trim());
        setForm(f => ({ ...f, password: '' }));
        setMessage(action === 'register' ? `Account "${form.name.trim()}" created. You are signed in.` : `Signed in as "${form.name.trim()}".`);
      } else if (action === 'logout') {
        try { localStorage.removeItem('uncode-token'); localStorage.removeItem('uncode-user'); } catch {}
        setUser(''); setData(null); setMessage('Signed out.');
      } else if (action === 'delete') {
        try { localStorage.removeItem('uncode-token'); localStorage.removeItem('uncode-user'); } catch {}
        setUser(''); setData(null); setMessage('Account deleted.');
      } else {
        setMessage(r.error ?? (action === 'save' ? 'Project saved.' : ''));
      }
      if (action !== 'logout' && action !== 'delete') await refresh();
    } catch {
      setMessage('Cannot reach the UNCODE runner. Start it with start.ps1 / start.sh.');
    }
    setAccountBusy(false);
  }

  function createProject() {
    const name = newProject.name.trim();
    if (!name) { setMessage('Enter a project name first.'); return; }
    const t = TEMPLATES[newProject.lang];
    const files = { [t.name]: t.content };
    if (Object.keys(currentFiles()).length && !confirm(`Create "${name}" and replace the editor files with the ${LANG_LABEL[newProject.lang]} template?`)) return;
    localStorage.setItem('uncode', JSON.stringify(files));
    removeKey('uncode-project');
    setNames([t.name]);
    setEntry(t.name);
    if (data) {
      postJson('account/save', { name, files }).then(() => { location.href = '/editor'; }).catch(() => { location.href = '/editor'; });
      return;
    }
    location.href = '/editor';
  }

  async function runTests() {
    const language = entry ? entryLanguage(entry) : null;
    if (!language) { setMessage('No runnable file (.c, .cpp, .py, .java or .js) is open in the editor.'); return; }
    setBusy(true); setMessage('');
    const files = Object.entries(currentFiles()).map(([name, content]) => ({ name, content }));
    const next = [...cases];
    for (let i = 0; i < next.length; i++) {
      let d: any;
      try {
        d = (await postJson('run', { id: crypto.randomUUID(), language, entry, files, stdin: next[i].input })).data;
      } catch {
        d = { status: 'system_error', stderr: 'Cannot reach the UNCODE runner.' };
      }
      next[i] = {
        ...next[i],
        actual: d.error ?? (d.stdout ?? '') + (d.status === 'success' ? '' : `\n[${d.status}]\n${d.stderr ?? ''}`),
        pass: d.status === 'success' && matches(next[i].expected, d.stdout ?? '', mode),
      };
      setCases([...next]);
    }
    setBusy(false);
    refresh();
  }

  function exportProject() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(currentFiles())], { type: 'application/json' }));
    a.download = 'project.json';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const passed = cases.filter(c => c.pass).length;

  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main className="mx-auto w-full max-w-4xl flex-1 space-y-5 p-4">
        <h1 className="text-2xl font-bold tracking-tight">Workspace</h1>
        {message && <p role="status" className="rounded-md border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-sm text-sky-800 dark:text-sky-300">{message}</p>}

        <section className={card} aria-labelledby="new-project">
          <h2 id="new-project" className="text-lg font-semibold">New project</h2>
          <p className="mb-3 mt-0.5 text-sm text-slate-500 dark:text-slate-400">
            Creates a starter file in the editor, ready to compile, run and debug{data ? ', and saves it to your account' : ''}.
          </p>
          <form className="flex flex-col gap-2 sm:flex-row sm:items-center" onSubmit={e => { e.preventDefault(); createProject(); }}>
            <input aria-label="Project name" placeholder="Project name" value={newProject.name} onChange={e => setNewProject({ ...newProject, name: e.target.value })} className={`${input} sm:flex-1`} />
            <select aria-label="Template language" value={newProject.lang} onChange={e => setNewProject({ ...newProject, lang: e.target.value as Lang })} className={input}>
              {LANGS.map(l => <option key={l} value={l}>{LANG_LABEL[l]} — {TEMPLATES[l].name}</option>)}
            </select>
            <button type="submit" className={btnPrimary}>Create project</button>
          </form>
        </section>

        <section className={card} aria-labelledby="tests">
          <h2 id="tests" className="text-lg font-semibold">Test cases</h2>
          <p className="mb-3 mt-0.5 text-sm text-slate-500 dark:text-slate-400">Run the file currently open in the editor against stdin/expected-output pairs.</p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-sm text-slate-600 dark:text-slate-300" htmlFor="test-file">File</label>
            <select id="test-file" aria-label="File to test" value={entry} onChange={e => setEntry(e.target.value)} className={input}>
              {names.length === 0 && <option value="">No runnable files</option>}
              {names.map(n => <option key={n}>{n}</option>)}
            </select>
            <label className="text-sm text-slate-600 dark:text-slate-300" htmlFor="ws-mode">Compare</label>
            <select id="ws-mode" aria-label="Whitespace comparison" value={mode} onChange={e => setMode(e.target.value as Mode)} className={input}>
              <option value="trim">Ignore trailing space</option>
              <option value="ignore">Ignore all spacing</option>
              <option value="exact">Exact</option>
            </select>
            <button type="button" className={btnNeutral} onClick={() => setCases([...cases, { input: '', expected: '' }])}>Add case</button>
            <button type="button" className={btnPrimary} onClick={runTests} disabled={busy || !entry}>{busy ? 'Running…' : 'Run tests'}</button>
            <span className="text-sm text-slate-500 dark:text-slate-400">{passed} of {cases.length} passed</span>
          </div>
          <div className="mt-3 space-y-3">
            {cases.map((c, i) => (
              <div key={i} className="grid gap-2 border-t border-slate-200 pt-3 dark:border-slate-800 md:grid-cols-3">
                {(['input', 'expected'] as const).map(k => (
                  <label key={k} className="flex flex-col text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    {k === 'input' ? 'Standard input' : 'Expected output'}
                    <textarea aria-label={k} placeholder={k} spellCheck={false} className={`${input} mt-1 h-24 resize-y font-mono text-[13px] font-normal normal-case`} value={c[k]}
                      onChange={e => setCases(cases.map((x, j) => j === i ? { ...x, [k]: e.target.value, pass: undefined, actual: undefined } : x))} />
                  </label>
                ))}
                <div className="flex flex-col text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Result
                  <pre className={`mt-1 h-24 overflow-auto whitespace-pre-wrap rounded-md border p-2 font-mono text-[13px] font-normal normal-case ${c.pass === true ? 'border-emerald-500/40 bg-emerald-500/5 text-emerald-800 dark:text-emerald-300' : c.pass === false ? 'border-rose-500/40 bg-rose-500/5 text-rose-800 dark:text-rose-300' : 'border-slate-300 bg-slate-50 text-slate-500 dark:border-slate-700 dark:bg-slate-950'}`}>
                    {c.pass === undefined ? 'Not run' : c.pass ? `Passed\n${c.actual}` : `Failed\n${c.actual}`}
                  </pre>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className={card} aria-labelledby="projects">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="projects" className="text-lg font-semibold">Projects</h2>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btnNeutral} onClick={exportProject}>Export editor files</button>
              <label className={`${btnNeutral} cursor-pointer`}>
                Import
                <input type="file" hidden accept=".json" onChange={async e => {
                  try {
                    const f = JSON.parse(await e.target.files![0].text());
                    if (!f || typeof f !== 'object' || Array.isArray(f) || !Object.keys(f).length || !Object.entries(f).every(([n, c]) => validFile(n) && typeof c === 'string')) throw 0;
                    openFiles(f);
                  } catch { setMessage('That file is not an UNCODE project.'); }
                  e.target.value = '';
                }} />
              </label>
            </div>
          </div>
          {checking ? (
            <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">Loading your projects…</p>
          ) : data ? (
            <>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button type="button" className={btnNeutral} disabled={accountBusy} onClick={() => act('logout')}>Log out</button>
                <button type="button" className={`${btn} border-rose-500/50 text-rose-700 hover:bg-rose-500/10 dark:text-rose-300`} disabled={accountBusy}
                  onClick={() => confirm('Delete your account, projects and history?') && act('delete')}>Delete account</button>
                <span className="text-sm text-slate-500 dark:text-slate-400">Signed in{user ? ` as ${user}` : ''}. Use “New project” above to save the editor files as a project.</span>
              </div>
              {data.projects.length === 0 ? (
                <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">No saved projects yet.</p>
              ) : (
                <ul className="mt-3 divide-y divide-slate-200 dark:divide-slate-800">
                  {data.projects.map((p: any) => (
                    <li key={p.id} className="flex flex-wrap items-center gap-2 py-2">
                      {renaming?.id === p.id ? (
                        <>
                          <input aria-label="New project name" value={renaming.name} onChange={e => setRenaming({ ...renaming, name: e.target.value })} className={`${input} min-w-40 flex-1`} />
                          <button type="button" className={btnPrimary} onClick={async () => { await act('rename', { id: p.id, name: renaming.name }); setRenaming(null); }}>Save name</button>
                          <button type="button" className={btnNeutral} onClick={() => setRenaming(null)}>Cancel</button>
                        </>
                      ) : (
                        <>
                          <span className="min-w-32 flex-1 font-medium">{p.name}</span>
                          <button type="button" className={btnNeutral} onClick={async () => openFiles((await postJson('account/open', { id: p.id })).data.files)}>Open</button>
                          <button type="button" className={btnNeutral} disabled={accountBusy} onClick={() => confirm(`Overwrite "${p.name}" with the editor files?`) && act('update', { id: p.id, files: currentFiles() })}>Save</button>
                          <button type="button" className={btnNeutral} onClick={() => setRenaming({ id: p.id, name: p.name })}>Rename</button>
                          <button type="button" className={`${btn} border-rose-500/50 text-rose-700 hover:bg-rose-500/10 dark:text-rose-300`} disabled={accountBusy} onClick={() => confirm(`Delete "${p.name}"?`) && act('remove', { id: p.id })}>Delete</button>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <h3 className="mt-5 text-base font-semibold">Execution history</h3>
              {data.history.length === 0 ? (
                <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">Runs started from the Editor while signed in appear here.</p>
              ) : data.history.map((h: any) => (
                <details key={h.id} className="mt-2 rounded-md border border-slate-200 p-2 text-sm dark:border-slate-800">
                  <summary className="cursor-pointer">
                    {new Date(h.at).toLocaleString()} — <span className="font-mono">{h.name}</span> ({h.language}) · {String(h.status).replace(/_/g, ' ')} · {h.ms} ms
                  </summary>
                  <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 font-mono text-xs dark:bg-slate-950">{h.stdout}{h.stderr}</pre>
                  <button type="button" className={`${btnNeutral} mt-2`} onClick={() => openFiles(Object.fromEntries(h.files.map((f: any) => [f.name, f.content])))}>Reopen code</button>
                </details>
              ))}
            </>
          ) : (
            <form className="mt-3" onSubmit={e => { e.preventDefault(); }}>
              <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
                Sign in to save projects and execution history. Accounts are optional — the editor and runner work without one. Passwords are hashed with scrypt.
              </p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input aria-label="Name" autoComplete="username" placeholder="Name (3–30 letters or digits)" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className={`${input} sm:flex-1`} />
                <input aria-label="Password" autoComplete="current-password" type="password" placeholder="Password (at least 10 characters)" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} className={`${input} sm:flex-1`} />
                <button type="button" className={btnPrimary} disabled={accountBusy} onClick={() => act('login', form)}>Log in</button>
                <button type="button" className={btnNeutral} disabled={accountBusy} onClick={() => act('register', form)}>Register</button>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <a className={btnNeutral} href="/api/account/google/start">Sign in with Google</a>
                <span className="text-xs text-slate-500 dark:text-slate-400">Uses your Gmail address through Google sign-in. Available when the runner is configured with Google OAuth credentials.</span>
              </div>
            </form>
          )}
        </section>
      </main>
    </div>
  );
}
