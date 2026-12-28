'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RUNNER_DOWN, entryLanguage, postJson, type Lang } from '../lib';

type TermEvent = { kind: 'stdout' | 'stderr' | 'exit'; text?: string; code?: number | null; reason?: string };
type Session = {
  id: string; label: string; language: Lang; entry: string; timeout: number; started: number;
  events: TermEvent[]; exited: boolean; exitCode?: number | null; reason?: string;
};

const btn = 'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45';
const btnNeutral = `${btn} border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800`;
const input = 'rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-[13px] dark:border-slate-700 dark:bg-slate-950';

function reasonText(s: Session): string {
  switch (s.reason) {
    case 'exited': return `Exited with code ${s.exitCode ?? '?'}`;
    case 'stopped': return `Stopped by user (exit code ${s.exitCode ?? '?'})`;
    case 'timeout': return `Timed out after ${s.timeout}s (exit code ${s.exitCode ?? '?'})`;
    case 'output_limit': return 'Stopped: output limit of 1 MB reached';
    case 'compile_error': return 'Compile failed (exit code 125)';
    default: return `Ended (code ${s.exitCode ?? '?'})`;
  }
}

export default function TerminalPanel({ files, activeFile }: { files: Record<string, string>; activeFile: string }) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeId, setActiveId] = useState('');
  const [line, setLine] = useState('');
  const [notice, setNotice] = useState('');
  const [timeout, setTimeoutSec] = useState(300);
  const [starting, setStarting] = useState(false);
  const [now, setNow] = useState(Date.now());
  const liveRef = useRef(new Map<string, { alive: boolean }>());
  const sessionsRef = useRef<Session[]>([]);
  const activeRef = useRef('');
  const outRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const countRef = useRef(0);
  sessionsRef.current = sessions;
  activeRef.current = activeId;

  const active = sessions.find(s => s.id === activeId) ?? null;
  const runLang = activeFile ? entryLanguage(activeFile) : null;

  useEffect(() => {
    const map = liveRef.current;
    const unload = () => {
      for (const s of sessionsRef.current) {
        if (!s.exited) {
          try { fetch('/api/term/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: s.id }), keepalive: true }).catch(() => {}); } catch {}
        }
      }
    };
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener('beforeunload', unload);
      for (const live of map.values()) live.alive = false;
      unload();
      map.clear();
    };
  }, []);

  useEffect(() => {
    if (!sessions.some(s => !s.exited)) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [sessions]);

  useEffect(() => {
    const el = outRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [sessions, activeId]);

  const pollLoop = useCallback(async (id: string, live: { alive: boolean }) => {
    let after = 0;
    while (live.alive) {
      try {
        const { code, data } = await postJson('term/poll', { id, after });
        if (!live.alive) break;
        if (code !== 200 || data.error) {
          setSessions(list => list.map(s => s.id === id ? { ...s, exited: true, reason: 'stopped', exitCode: null } : s));
          break;
        }
        const evs = data.events as TermEvent[];
        if (evs.length) {
          after += evs.length;
          const last = evs.find(e => e.kind === 'exit');
          setSessions(list => list.map(s => {
            if (s.id !== id) return s;
            const next: Session = { ...s, events: [...s.events, ...evs] };
            if (last) { next.exited = true; next.exitCode = last.code; next.reason = last.reason; }
            return next;
          }));
          if (last) break;
        }
      } catch { /* runner hiccup: keep polling */ }
      await new Promise(r => setTimeout(r, 180));
    }
    live.alive = false;
  }, []);

  async function start() {
    if (!runLang || starting) return;
    setStarting(true); setNotice('');
    try {
      const { code, data } = await postJson('term/start', {
        language: runLang, entry: activeFile, timeout,
        files: Object.entries(files).map(([name, content]) => ({ name, content })),
      });
      if (code !== 200 || !data.id) { setNotice(data.error ?? `Could not start the terminal (HTTP ${code}).`); return; }
      const n = ++countRef.current;
      const s: Session = { id: data.id, label: `#${n} ${runLang} ${activeFile}`, language: runLang, entry: activeFile, timeout, started: Date.now(), events: [], exited: false };
      const live = { alive: true };
      liveRef.current.set(data.id, live);
      setSessions(list => [...list, s]);
      setActiveId(data.id);
      setNow(Date.now());
      void pollLoop(data.id, live);
      setTimeout(() => inputRef.current?.focus(), 0);
    } catch { setNotice(RUNNER_DOWN); } finally { setStarting(false); }
  }

  async function sendInput() {
    if (!active || active.exited) return;
    const data = line + '\n';
    setLine('');
    try {
      const { code, data: r } = await postJson('term/input', { id: active.id, data });
      if (code !== 200) setNotice(r.error ?? 'Input was not accepted.');
      else setNotice('');
    } catch { setNotice(RUNNER_DOWN); }
  }

  async function stop() {
    if (!active) return;
    try { await postJson('term/stop', { id: active.id }); } catch { setNotice(RUNNER_DOWN); }
  }

  async function signal() {
    if (!active || active.exited) return;
    try {
      const { code, data } = await postJson('term/signal', { id: active.id, signal: 'INT' });
      if (code !== 200) setNotice(data.error ?? 'Signal was not accepted.');
    } catch { setNotice(RUNNER_DOWN); }
  }

  async function closeSession(id: string) {
    const live = liveRef.current.get(id);
    if (live) live.alive = false;
    liveRef.current.delete(id);
    try { await postJson('term/stop', { id }); } catch {}
    setSessions(list => {
      const next = list.filter(s => s.id !== id);
      if (activeRef.current === id) setActiveId(next.length ? next[next.length - 1].id : '');
      return next;
    });
  }

  function clearOutput() {
    if (!activeId) return;
    setSessions(list => list.map(s => s.id === activeId ? { ...s, events: [] } : s));
  }

  const elapsed = active ? Math.max(0, (now - active.started) / 1000) : 0;

  return (
    <div className="flex h-full min-h-0 flex-col text-sm">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-1.5 dark:border-slate-800">
        <button type="button" className={`${btn} border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-500`} onClick={start} disabled={!runLang || starting}
          title={runLang ? `Start an interactive session running ${activeFile}` : 'Open a runnable entry file (.c, .cpp, .py, .java or .js) first'}>
          {starting ? 'Starting…' : `Start terminal${runLang ? ` (${activeFile})` : ''}`}
        </button>
        <label className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
          Timeout
          <select aria-label="Terminal timeout" value={timeout} onChange={e => setTimeoutSec(Number(e.target.value))} className={`${input} py-1`}>
            <option value={60}>60 s</option>
            <option value={300}>300 s</option>
            <option value={600}>600 s</option>
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Terminal sessions">
          {sessions.map(s => (
            <span key={s.id} className={`inline-flex items-center rounded-md border text-xs ${s.id === activeId
              ? 'border-sky-500/50 bg-sky-500/10 text-sky-700 dark:text-sky-300'
              : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'}`}>
              <button type="button" role="tab" aria-selected={s.id === activeId} onClick={() => setActiveId(s.id)} className="px-2 py-1 font-mono">
                <span className={`mr-1 inline-block h-1.5 w-1.5 rounded-full ${s.exited ? 'bg-slate-400' : 'bg-emerald-500'}`} aria-hidden />
                {s.label}
              </button>
              <button type="button" aria-label={`Close session ${s.label}`} onClick={() => closeSession(s.id)} className="px-1.5 text-slate-400 hover:text-rose-500">×</button>
            </span>
          ))}
        </div>
        <span className="ml-auto text-xs text-slate-500 dark:text-slate-400" role="status">
          {active ? (active.exited ? reasonText(active) : `Running · ${elapsed.toFixed(1)} s · timeout ${active.timeout} s`) : 'No session'}
        </span>
      </div>
      {notice && <div role="alert" className="border-b border-rose-500/40 bg-rose-500/10 px-3 py-1 text-xs text-rose-700 dark:text-rose-300">{notice}</div>}
      <div ref={outRef} role="log" aria-label="Terminal output" className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words bg-slate-50 px-3 py-2 font-mono text-[13px] dark:bg-slate-950">
        {!active ? (
          <p className="font-sans text-slate-500 dark:text-slate-400">
            Start a terminal to run the active file in a Docker worker with live stdin and stdout. Each session gets its own isolated container with no network access; this is a program console, not a host shell.
          </p>
        ) : active.events.length === 0 ? (
          <span className="text-slate-500 dark:text-slate-400">{active.exited ? reasonText(active) : 'Waiting for output…'}</span>
        ) : active.events.map((e, i) => {
          if (e.kind === 'exit') return <span key={i} className="mt-1 block border-t border-slate-200 pt-1 font-sans text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">[{reasonText({ ...active, code: e.code, reason: e.reason, exitCode: e.code } as Session)}]</span>;
          if (e.kind === 'stderr') return <span key={i} className="text-rose-600 dark:text-rose-400">{e.text}</span>;
          return <span key={i}>{e.text}</span>;
        })}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-200 px-3 py-1.5 dark:border-slate-800">
        <form className="flex min-w-48 flex-1 gap-1" onSubmit={e => { e.preventDefault(); sendInput(); }}>
          <input ref={inputRef} aria-label="Terminal input" placeholder={active?.exited ? 'Session ended' : active ? 'Type input and press Enter…' : 'Start a terminal first'} value={line}
            disabled={!active || active.exited} onChange={e => setLine(e.target.value)}
            className={`${input} min-w-0 flex-1 disabled:opacity-50`} spellCheck={false} autoComplete="off" />
          <button type="submit" className={btnNeutral} disabled={!active || active.exited}>Send</button>
        </form>
        <button type="button" className={btnNeutral} onClick={signal} disabled={!active || active.exited} title="Send SIGINT to the running program">Ctrl+C</button>
        <button type="button" className={btnNeutral} onClick={stop} disabled={!active || active.exited}>Stop</button>
        <button type="button" className={btnNeutral} onClick={clearOutput} disabled={!active}>Clear</button>
      </div>
    </div>
  );
}
