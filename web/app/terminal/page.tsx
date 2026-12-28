'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Header from '../components/Header';
import { RUNNER_DOWN, postJson } from '../lib';
import '@xterm/xterm/css/xterm.css';

type SessionMeta = {
  id: string; name: string; projectId: string; projectName: string; cwd: string;
  pid: number | null; tty: string | null; cols: number; rows: number; started: number;
  status: 'running' | 'exited'; exitCode: number | null; reason: string | null;
  idleSeconds: number; maxSeconds: number; outputLimitBytes: number;
};
type Info = {
  environment: string; user: string; network: string; filesystem: string; process: string;
  limits: string; resizing: string; notSupported: string;
  commands: Record<string, string[]>; unavailable: string[]; networkBlocked: string[];
  image: string; limitsValues: Record<string, number | string>;
};
type Project = { id: string; name: string };
type TermHandle = { clear: () => void };
type ExitEvent = { code: number | null; reason: string };

const btn = 'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45';
const btnPrimary = `${btn} border-emerald-600 bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500`;
const btnDark = `${btn} border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800`;
const input = 'rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950';

const GROUPS: [string, string][] = [
  ['shell', 'Shells'],
  ['coreutils', 'Core utilities & process tools'],
  ['text', 'Text processing & archives'],
  ['compilers', 'Compilers, binutils & debuggers'],
  ['runtimes', 'Language runtimes & servers'],
];

function reasonText(s: { exitCode: number | null; reason: string | null; idleSeconds?: number; maxSeconds?: number }): string {
  switch (s.reason) {
    case 'exited': return `Exited with code ${s.exitCode ?? '?'}`;
    case 'stopped': return `Stopped by user (exit code ${s.exitCode ?? '?'})`;
    case 'timeout': return `Session time limit${s.maxSeconds ? ` of ${s.maxSeconds}s` : ''} reached (exit code ${s.exitCode ?? '?'})`;
    case 'idle': return `Closed after ${s.idleSeconds ?? '?'}s without input (exit code ${s.exitCode ?? '?'})`;
    case 'output_limit': return 'Closed: output limit of 1 MB reached';
    case 'error': return 'Terminal could not start';
    default: return `Ended (exit code ${s.exitCode ?? '?'})`;
  }
}

function fmtElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60), s = total % 60;
  return m ? `${m}m ${s}s` : `${s}s`;
}

function SessionView({ id, active, onMeta, onExit, onError, register }: {
  id: string; active: boolean;
  onMeta: (m: SessionMeta) => void;
  onExit: (id: string, m: SessionMeta | null, ev: ExitEvent) => void;
  onError: (msg: string) => void;
  register: (id: string, h: TermHandle | null) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<any>(null);
  const fitRef = useRef<any>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  // Latest callbacks without restarting the xterm/poll effect on every parent render.
  const cb = useRef({ onMeta, onExit, onError });
  cb.current = { onMeta, onExit, onError };

  useEffect(() => {
    let disposed = false;
    let alive = true;
    let term: any = null;
    let fit: any = null;
    let ro: ResizeObserver | null = null;
    const host = hostRef.current;
    if (!host) return;
    let onWinResize: (() => void) | null = null;
    const doFit = () => {
      if (disposed || !fit || !term || !activeRef.current) return;
      if (host.clientWidth < 40 || host.clientHeight < 40) return;
      try { fit.fit(); } catch { /* container is mid-layout */ }
    };
    (async () => {
      try {
        const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
        if (disposed) return;
        term = new Terminal({
          cursorBlink: true, fontSize: 13, scrollback: 2000,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
          theme: { background: '#0b1220', foreground: '#e2e8f0', cursor: '#38bdf8', cursorAccent: '#0b1220', selectionBackground: '#1e40af' },
        });
        fit = new FitAddon();
        term.loadAddon(fit);
        term.open(host);
        termRef.current = term;
        fitRef.current = fit;
        register(id, { clear: () => { try { term.clear(); } catch { /* disposed */ } } });
        let lastCols = 0, lastRows = 0;
        term.onResize(({ cols, rows }: { cols: number; rows: number }) => {
          if (cols === lastCols && rows === lastRows) return;
          lastCols = cols; lastRows = rows;
          postJson('shell/resize', { id, cols, rows }).then(({ code, data }) => {
            if (code === 404 || (code === 400 && data?.error === 'Session ended')) return;
            if (code !== 200) cb.current.onError(data?.error ?? `Resize failed (HTTP ${code}).`);
          }).catch(() => {});
        });
        let typing = Promise.resolve();
        term.onData((d: string) => {
          typing = typing.then(async () => {
            try {
              const { code, data } = await postJson('shell/input', { id, data: d });
              if (code !== 200 && code !== 404) cb.current.onError(data?.error ?? `Input was not accepted (HTTP ${code}).`);
            } catch { cb.current.onError(RUNNER_DOWN); }
          });
        });
        doFit();
        try { term.focus(); } catch { /* not focusable yet */ }
        ro = new ResizeObserver(() => { doFit(); });
        ro.observe(host);
        onWinResize = () => doFit();
        window.addEventListener('resize', onWinResize);

        let after = 0;
        while (alive && !disposed) {
          try {
            const { code, data } = await postJson('shell/poll', { id, after });
            if (!alive || disposed) break;
            if (code !== 200 || data?.error) {
              term.write(`\r\n\x1b[31m[terminal] ${data?.error ?? `HTTP ${code}`}\x1b[0m\r\n`);
              cb.current.onExit(id, null, { code: null, reason: 'error' });
              break;
            }
            const evs = (data.events ?? []) as ({ kind: 'output'; text: string } | ({ kind: 'exit' } & ExitEvent))[];
            let exitEv: ExitEvent | null = null;
            for (const e of evs) {
              if (e.kind === 'output') term.write(e.text);
              else if (e.kind === 'exit') exitEv = { code: e.code, reason: e.reason };
            }
            if (evs.length) after += evs.length;
            const meta = data.session as SessionMeta | undefined;
            if (meta) cb.current.onMeta(meta);
            if (exitEv) {
              term.write(`\r\n\x1b[2m[${reasonText({ exitCode: exitEv.code, reason: exitEv.reason, idleSeconds: meta?.idleSeconds, maxSeconds: meta?.maxSeconds })}]\x1b[0m\r\n`);
              cb.current.onExit(id, meta ?? null, exitEv);
              break;
            }
          } catch { /* runner hiccup: keep polling */ }
          await new Promise(r => setTimeout(r, 120));
        }
      } catch (e) {
        if (!disposed) cb.current.onError(`Could not load the terminal renderer: ${String(e)}`);
      }
    })();
    return () => {
      disposed = true; alive = false;
      if (onWinResize) window.removeEventListener('resize', onWinResize);
      ro?.disconnect();
      register(id, null);
      try { fit?.dispose(); } catch { /* already disposed */ }
      try { term?.dispose(); } catch { /* already disposed */ }
      termRef.current = null;
      fitRef.current = null;
    };
  }, [id, register]);

  useEffect(() => {
    if (!active) return;
    const raf = requestAnimationFrame(() => {
      const h = hostRef.current, term = termRef.current, fit = fitRef.current;
      if (!h || !term || !fit || h.clientWidth < 40 || h.clientHeight < 40) return;
      try { fit.fit(); } catch { /* container is mid-layout */ }
      try { term.focus(); } catch { /* not focusable yet */ }
    });
    return () => cancelAnimationFrame(raf);
  }, [active]);

  return <div ref={hostRef} data-session={id} aria-hidden={!active || undefined}
    className={`absolute inset-0 px-2 py-1 ${active ? '' : 'invisible pointer-events-none'}`} />;
}

export default function TerminalPage() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectId, setProjectId] = useState('');
  const [info, setInfo] = useState<Info | null>(null);
  const [infoError, setInfoError] = useState('');
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [activeId, setActiveId] = useState('');
  const [notice, setNotice] = useState('');
  const [starting, setStarting] = useState(false);
  const [idleMinutes, setIdleMinutes] = useState(15);
  const [maxMinutes, setMaxMinutes] = useState(60);
  const [now, setNow] = useState(0);
  const handles = useRef(new Map<string, TermHandle>());
  const sessionsRef = useRef<SessionMeta[]>([]);
  const activeRef = useRef('');
  sessionsRef.current = sessions;
  activeRef.current = activeId;

  const active = sessions.find(s => s.id === activeId) ?? null;
  const maxSessions = Number(info?.limitsValues?.maxSessions ?? 4);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [listRes, infoRes] = await Promise.all([
          postJson('projects/list', { q: '' }),
          postJson('shell/info', {}).catch(() => null),
        ]);
        if (cancelled) return;
        const { code, data } = listRes;
        if (code === 200 && Array.isArray(data.projects)) {
          const list = data.projects as Project[];
          setProjects(list);
          let want = '';
          try { want = new URLSearchParams(location.search).get('project') ?? ''; } catch { /* no search */ }
          let saved = '';
          try { saved = localStorage.getItem('uncode-project') ?? ''; } catch { /* storage blocked */ }
          const pick = list.find(p => p.id === want) ?? list.find(p => p.id === saved) ?? list[0];
          if (pick) setProjectId(pick.id);
        } else {
          setProjects([]);
          setNotice(data.error ?? `Could not load projects (HTTP ${code}).`);
        }
        if (infoRes) {
          if (infoRes.code === 200 && !infoRes.data.error) setInfo(infoRes.data as Info);
          else setInfoError(infoRes.data?.error ?? `Could not load terminal documentation (HTTP ${infoRes.code}).`);
        } else {
          setInfoError(RUNNER_DOWN);
        }
      } catch {
        if (cancelled) return;
        setProjects([]);
        setNotice(RUNNER_DOWN);
        setInfoError(RUNNER_DOWN);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const stopAll = () => {
      for (const s of sessionsRef.current) {
        if (s.status !== 'running') continue;
        try {
          fetch('/api/shell/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: s.id }), keepalive: true }).catch(() => {});
        } catch { /* best effort on teardown */ }
      }
    };
    window.addEventListener('beforeunload', stopAll);
    window.addEventListener('pagehide', stopAll);
    return () => {
      window.removeEventListener('beforeunload', stopAll);
      window.removeEventListener('pagehide', stopAll);
      stopAll();
    };
  }, []);

  useEffect(() => {
    if (!sessions.some(s => s.status === 'running')) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [sessions]);

  const register = useCallback((id: string, h: TermHandle | null) => {
    if (h) handles.current.set(id, h); else handles.current.delete(id);
  }, []);

  const onMeta = useCallback((m: SessionMeta) => {
    setSessions(list => {
      const i = list.findIndex(s => s.id === m.id);
      if (i < 0) return list;
      const cur = list[i];
      if (cur.cwd === m.cwd && cur.cols === m.cols && cur.rows === m.rows && cur.status === m.status && cur.exitCode === m.exitCode && cur.reason === m.reason && cur.pid === m.pid && cur.tty === m.tty) return list;
      const next = list.slice();
      next[i] = { ...cur, ...m };
      return next;
    });
  }, []);

  const onExit = useCallback((id: string, m: SessionMeta | null, ev: ExitEvent) => {
    setSessions(list => list.map(s => s.id === id ? { ...s, ...(m ?? {}), id: s.id, status: 'exited', exitCode: ev.code, reason: ev.reason } : s));
  }, []);

  const onError = useCallback((msg: string) => setNotice(msg), []);

  async function startSession() {
    if (!projectId || starting) return;
    setStarting(true); setNotice('');
    try {
      const { code, data } = await postJson('shell/start', { projectId, idleSeconds: idleMinutes * 60, maxSeconds: maxMinutes * 60 });
      if (code !== 200 || !data.session?.id) { setNotice(data.error ?? `Could not start the terminal (HTTP ${code}).`); return; }
      const meta = data.session as SessionMeta;
      setSessions(list => [...list, meta]);
      setActiveId(meta.id);
      setNow(Date.now());
    } catch { setNotice(RUNNER_DOWN); } finally { setStarting(false); }
  }

  async function closeSession(id: string) {
    try { await postJson('shell/stop', { id }); } catch { /* session may already be gone */ }
    setSessions(list => {
      const idx = list.findIndex(s => s.id === id);
      const next = list.filter(s => s.id !== id);
      if (activeRef.current === id) setActiveId(next.length ? next[Math.min(Math.max(idx, 0), next.length - 1)].id : '');
      return next;
    });
  }

  async function stopSession(id: string) {
    try {
      const { code, data } = await postJson('shell/stop', { id });
      if (code !== 200) setNotice(data.error ?? `Stop failed (HTTP ${code}).`);
    } catch { setNotice(RUNNER_DOWN); }
  }

  async function sendInterrupt() {
    if (!active || active.status !== 'running') return;
    try {
      const { code, data } = await postJson('shell/signal', { id: active.id, signal: 'INT' });
      if (code !== 200) setNotice(data.error ?? 'Signal was not accepted.');
    } catch { setNotice(RUNNER_DOWN); }
  }

  return (
    <div className="flex h-screen flex-col">
      <Header />
      <main className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
        <section aria-label="Terminal environment" className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-4 py-3">
          <h1 className="text-lg font-semibold text-slate-900 dark:text-white">Project terminal</h1>
          <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">
            <strong>Isolated project terminal</strong> — a real <code>bash</code> session running inside a throwaway Docker container built from the <code>uncode-worker</code> image, <strong>not your computer&apos;s terminal</strong>. It has no network, no access to host files, credentials or the Docker socket, runs as <code>nobody</code> on a read-only root filesystem, and works on a private copy of the selected project&apos;s files in <code>/w</code> that is discarded when the session ends.
          </p>
        </section>

        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
            Project
            <select aria-label="Terminal project" value={projectId} onChange={e => setProjectId(e.target.value)} className={input} disabled={!projects || projects.length === 0}>
              {projects === null && <option value="">Loading…</option>}
              {projects !== null && projects.length === 0 && <option value="">No projects yet</option>}
              {(projects ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
            Idle timeout
            <select aria-label="Idle timeout" value={idleMinutes} onChange={e => setIdleMinutes(Number(e.target.value))} className={input}>
              {[5, 15, 30, 60].map(m => <option key={m} value={m}>{m} minutes</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
            Session time limit
            <select aria-label="Session time limit" value={maxMinutes} onChange={e => setMaxMinutes(Number(e.target.value))} className={input}>
              {[10, 30, 60].map(m => <option key={m} value={m}>{m} minutes</option>)}
            </select>
          </label>
          <button type="button" className={btnPrimary} onClick={startSession} disabled={!projectId || starting || sessions.length >= maxSessions}
            title={!projectId ? 'Select a project first' : sessions.length >= maxSessions ? `At most ${maxSessions} sessions can run at once` : 'Start an isolated bash session in a container'}>
            {starting ? 'Starting…' : 'Start terminal'}
          </button>
          <span className="pb-1.5 text-xs text-slate-500 dark:text-slate-400">{sessions.length} / {maxSessions} sessions</span>
        </div>
        {maxMinutes < idleMinutes && <p className="-mt-1 text-xs text-amber-600 dark:text-amber-400">The session time limit ({maxMinutes} minutes) applies before the idle timeout ({idleMinutes} minutes).</p>}
        {projects !== null && projects.length === 0 && (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            No projects exist yet. <Link href="/" className="font-medium text-sky-600 underline dark:text-sky-400">Create a project on the Dashboard</Link> and it will appear here as a terminal workspace.
          </p>
        )}
        {notice && <div role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-700 dark:text-rose-300">{notice}</div>}

        <div className="flex h-[52vh] min-h-[320px] shrink-0 flex-col overflow-hidden rounded-lg border border-slate-800 bg-[#0b1220] shadow-sm">
          <div className="flex flex-wrap items-center gap-1 border-b border-slate-800 bg-slate-900 px-2 py-1.5">
            <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Shell sessions">
              {sessions.map((s, i) => (
                <span key={s.id} className={`inline-flex items-center rounded-md border text-xs ${s.id === activeId
                  ? 'border-sky-400/60 bg-sky-500/15 text-sky-200'
                  : 'border-slate-700 text-slate-300'}`}>
                  <button type="button" role="tab" aria-selected={s.id === activeId} title={`${s.projectName} · ${s.cwd}`} onClick={() => setActiveId(s.id)} className="inline-flex items-center gap-1.5 px-2 py-1 font-mono">
                    <span className={`inline-block h-1.5 w-1.5 rounded-full ${s.status === 'running' ? 'bg-emerald-400' : 'bg-slate-500'}`} aria-hidden />
                    Terminal {i + 1} · {s.projectName}
                  </button>
                  <button type="button" aria-label={`Close terminal ${i + 1}`} onClick={() => closeSession(s.id)} className="px-1.5 text-slate-400 hover:text-rose-400">×</button>
                </span>
              ))}
            </div>
            <div className="ml-auto flex items-center gap-1.5">
              <button type="button" className={btnDark} onClick={() => handles.current.get(activeId)?.clear()} disabled={!active} title="Clear the visible terminal output (scrollback)">Clear</button>
              <button type="button" className={btnDark} onClick={sendInterrupt} disabled={!active || active.status !== 'running'} title="Send SIGINT (Ctrl+C) to the foreground process">Ctrl+C</button>
              <button type="button" className={btnDark} onClick={() => active && stopSession(active.id)} disabled={!active || active.status !== 'running'} title="End the session and remove its container">Stop</button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-800 bg-slate-900/60 px-3 py-1 text-xs text-slate-400" role="status">
            {active ? (
              <>
                <span className={`inline-block h-2 w-2 rounded-full ${active.status === 'running' ? 'bg-emerald-400' : 'bg-slate-500'}`} aria-hidden />
                <span className={active.status === 'running' ? 'text-emerald-300' : 'text-slate-300'}>{active.status === 'running' ? 'Running' : reasonText(active)}</span>
                <span>cwd <code className="text-slate-200">{active.cwd}</code></span>
                {active.pid !== null && <span>pid {active.pid}</span>}
                <span>{active.cols}×{active.rows}</span>
                {active.status === 'running'
                  ? <span>elapsed {fmtElapsed(now - active.started)} · idle timeout {active.idleSeconds}s · session limit {active.maxSeconds}s</span>
                  : <span>project {active.projectName}</span>}
              </>
            ) : 'No terminal session'}
          </div>
          <div className="relative min-h-0 flex-1">
            {sessions.length === 0 && (
              <p className="px-4 py-6 text-sm text-slate-400">
                No terminal session yet. Pick a project and choose <strong className="text-slate-200">Start terminal</strong> to get an isolated bash prompt in a private copy of that project. Each tab is its own container with its own shell, working directory and environment.
              </p>
            )}
            {sessions.map(s => (
              <SessionView key={s.id} id={s.id} active={s.id === activeId} onMeta={onMeta} onExit={onExit} onError={onError} register={register} />
            ))}
          </div>
        </div>

        <section aria-label="Terminal environment documentation" className="rounded-lg border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">What is available in this terminal</h2>
          {infoError && <p role="alert" className="mt-2 text-rose-600 dark:text-rose-400">{infoError}</p>}
          {!info && !infoError && <p className="mt-2 text-slate-500 dark:text-slate-400">Loading terminal environment details…</p>}
          {info && (
            <>
              <dl className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-[11rem_1fr]">
                {([
                  ['Environment', info.environment],
                  ['User & privileges', info.user],
                  ['Network', info.network],
                  ['Filesystem', info.filesystem],
                  ['Processes & state', info.process],
                  ['Resource limits', info.limits],
                  ['Resizing', info.resizing],
                  ['Not available', info.notSupported],
                ] as [string, string][]).map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="font-medium text-slate-500 dark:text-slate-400">{k}</dt>
                    <dd className="text-slate-700 dark:text-slate-200">{v}</dd>
                  </div>
                ))}
              </dl>
              <h3 className="mt-5 font-semibold text-slate-900 dark:text-white">Available commands (exact list)</h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Everything listed below is installed in the {info.image} image and usable in this terminal. Commands that are not listed are not available here.</p>
              <div className="mt-2 grid gap-3 md:grid-cols-2">
                {GROUPS.filter(([key]) => Array.isArray(info.commands[key])).map(([key, label]) => (
                  <div key={key}>
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</h4>
                    <div className="mt-1 flex flex-wrap gap-1" data-command-group={key}>
                      {info.commands[key].map(c => <code key={c} className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-200">{c}</code>)}
                    </div>
                  </div>
                ))}
              </div>
              <h3 className="mt-4 font-semibold text-slate-900 dark:text-white">Not installed in the image</h3>
              <div className="mt-1 flex flex-wrap gap-1" data-command-group="unavailable">
                {info.unavailable.map(c => <code key={c} className="rounded bg-rose-500/10 px-1.5 py-0.5 text-xs text-rose-700 line-through dark:text-rose-300">{c}</code>)}
              </div>
              <h3 className="mt-4 font-semibold text-slate-900 dark:text-white">Installed but blocked by network isolation</h3>
              <div className="mt-1 flex flex-wrap gap-1" data-command-group="network-blocked">
                {info.networkBlocked.map(c => <code key={c} className="rounded bg-amber-500/10 px-1.5 py-0.5 text-xs text-amber-700 dark:text-amber-300">{c}</code>)}
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">The container has no network interface, so these tools are present but cannot connect anywhere.</p>
              <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
                Enforced by the runner: at most {String(info.limitsValues.maxSessions)} concurrent sessions, {String(info.limitsValues.maxOutputBytes)} bytes of output and {String(info.limitsValues.maxInputBytes)} bytes of input per session, {String(info.limitsValues.minCols)}–{String(info.limitsValues.maxCols)} columns × {String(info.limitsValues.minRows)}–{String(info.limitsValues.maxRows)} rows, idle timeout {String(info.limitsValues.minIdleSeconds)}–{String(info.limitsValues.maxIdleSeconds)} s (default {String(info.limitsValues.defaultIdleSeconds)} s), session time limit {String(info.limitsValues.minMaxSeconds)}–{String(info.limitsValues.maxMaxSeconds)} s (default {String(info.limitsValues.defaultMaxSeconds)} s), {String(info.limitsValues.memory)} memory, {String(info.limitsValues.cpus)} CPU, {String(info.limitsValues.pidsLimit)} processes, {String(info.limitsValues.fsize)} bytes maximum file size.
              </p>
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                This project terminal is separate from the <Link href="/editor" className="underline">program console</Link> in the editor (a single program with captured output in the editor&apos;s Terminal tab) and from <Link href="/debug" className="underline">debugger</Link> sessions. Edits made in the terminal live only in <code>/w</code> for that session and are never written back to the saved project.
              </p>
            </>
          )}
        </section>
      </main>
    </div>
  );
}
