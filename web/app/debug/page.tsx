'use client';
import { useEffect, useRef, useState } from 'react';
import Header from '../components/Header';
import CodeEditor from '../components/CodeEditor';
import { useTheme } from '../components/theme';
import { LANG_LABEL, debugLanguage, entryLanguage, loadEditorFiles, monacoLanguage, postJson, readString, type ProjectSettings } from '../lib';

const btn = 'inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45';
const btnNeutral = `${btn} border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800`;
const btnPrimary = `${btn} border-sky-600 bg-sky-600 text-white hover:bg-sky-500`;

type Status = 'idle' | 'starting' | 'running' | 'paused' | 'ended';
type Point = { file: string; line: number; condition: string; temporary: boolean };
type Watchpoint = { expr: string; type: 'write' | 'read' | 'access' };

const pointKey = (p: { file: string; line: number }) => `${p.file}:${p.line}`;
const reasonText = (e: any) => (e?.reason === 'watchpoint' && e.detail ? `watchpoint on ${e.detail}` : e?.reason === 'entry' ? 'stop on entry' : e?.reason ?? '');

function Var({ v, depth = 0 }: { v: any; depth?: number }) {
  const tag = v.scope && v.scope !== 'local' ? v.scope : null;
  const line = (
    <span className="break-all font-mono text-[13px] leading-6">
      <span className="font-semibold text-sky-700 dark:text-sky-300">{v.name}</span>
      {v.type ? <span className="text-slate-500 dark:text-slate-400"> : {v.type}</span> : null}
      <span className="text-slate-400"> = </span>
      <span className="whitespace-pre-wrap text-emerald-700 dark:text-emerald-300">{String(v.value)}</span>
      {tag ? <span className="ml-1.5 rounded bg-amber-500/15 px-1 py-px align-middle text-[10px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">{tag}</span> : null}
    </span>
  );
  if (!v.children?.length) return <div className="py-0.5 pl-2">{line}</div>;
  return (
    <details className="py-0.5 pl-2">
      <summary className="cursor-pointer select-none marker:text-slate-400">{line}</summary>
      <div className="ml-1 border-l border-slate-300/70 pl-3 dark:border-slate-700">
        {v.children.map((c: any, i: number) => <Var key={i} v={c} depth={depth + 1} />)}
      </div>
    </details>
  );
}

export default function Debug() {
  const { dark } = useTheme();
  const [files, setFiles] = useState<Record<string, string>>({});
  const [active, setActive] = useState('');
  const [points, setPoints] = useState<Point[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [watches, setWatches] = useState<string[]>([]);
  const [watchpoints, setWatchpoints] = useState<Watchpoint[]>([]);
  const [watchInput, setWatchInput] = useState('');
  const [wpInput, setWpInput] = useState('');
  const [wpType, setWpType] = useState<Watchpoint['type']>('write');
  const [threadSel, setThreadSel] = useState('');
  const [stdin, setStdin] = useState('');
  const [id, setId] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [pauseRequested, setPauseRequested] = useState(false);
  const [log, setLog] = useState<any[]>([]);
  const [stop, setStop] = useState<any>(null);
  const [frame, setFrame] = useState(0);
  const [note, setNote] = useState('');
  const [exceptionPause, setExceptionPause] = useState<'uncaught' | 'all' | 'none'>('uncaught');
  const [projectSettings, setProjectSettings] = useState<ProjectSettings>({});
  const [mounted, setMounted] = useState(0);

  const editorRef = useRef<any>(null);
  const marksRef = useRef<any>(null);
  const consoleRef = useRef<HTMLDivElement>(null);
  const skipStopped = useRef(0);
  const fileRef = useRef('');
  const filesRef = useRef<Record<string, string>>({});
  const pointsRef = useRef<Point[]>([]);
  const watchesRef = useRef<string[]>([]);
  const watchpointsRef = useRef<Watchpoint[]>([]);
  const threadSelRef = useRef('');
  fileRef.current = active;
  filesRef.current = files;
  pointsRef.current = points;
  watchesRef.current = watches;
  watchpointsRef.current = watchpoints;
  threadSelRef.current = threadSel;

  useEffect(() => {
    const f = loadEditorFiles();
    const keys = Object.keys(f);
    setFiles(f);
    setActive(keys.find(k => debugLanguage(k)) ?? keys[0]);
  }, []);

  // Project-level debugger and compiler settings saved from the Editor's "Project settings" dialog.
  useEffect(() => {
    let alive = true;
    (async () => {
      const pid = readString('uncode-project');
      if (typeof pid !== 'string' || !/^[\w-]{1,64}$/.test(pid)) return;
      try {
        const { code, data } = await postJson('projects/open', { id: pid });
        if (alive && code === 200 && data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)) setProjectSettings(data.settings as ProjectSettings);
      } catch {}
    })();
    return () => { alive = false; };
  }, []);

  const language = active ? debugLanguage(active) : null;
  const supported = !!language;
  const gdb = language === 'c' || language === 'cpp';
  const dbgCfg = projectSettings.debugger ?? {};
  const compCfg = language ? projectSettings.compiler?.[language] : undefined;
  const hasDbgSettings = supported && (dbgCfg.stopOnEntry !== undefined || dbgCfg.idleTimeoutSeconds !== undefined || dbgCfg.maxDurationSeconds !== undefined || (compCfg !== undefined && Object.keys(compCfg).length > 0));
  const filteredPoints = () => pointsRef.current.filter(p => p.file in filesRef.current).map(p => ({ ...p, condition: p.condition.trim() }));
  const gdbWatchpoints = () => (gdb ? watchpointsRef.current : []);

  useEffect(() => {
    if (!id) return;
    let after = 0, live = true;
    (async () => {
      while (live) {
        try {
          const { data: r } = await postJson('debug/poll', { id, after });
          if (!live) return;
          if (r.error) {
            setLog(l => [...l, { event: 'system', text: r.error }]);
            setStop(null); setId(''); setStatus('idle'); setPauseRequested(false);
            return;
          }
          after += r.events.length;
          if (r.events.length) {
            const toLog: any[] = [];
            for (const e of r.events) {
              if (e.event === 'ready') continue;
              if (e.event === 'stopped') {
                setStop(e);
                setPauseRequested(false);
                if (Array.isArray(e.threads)) setThreadSel(e.thread != null ? String(e.thread) : '');
                if (skipStopped.current > 0) { skipStopped.current--; continue; }
                setFrame(0);
                setStatus('paused');
                const f = e.stack?.[0]?.file;
                if (f && f in filesRef.current) setActive(f);
              } else if (e.event === 'exit') {
                setStop(null); setStatus('ended');
              } else if (e.event === 'closed') {
                setStop(null); setStatus('idle'); setId(''); setPauseRequested(false);
              }
              toLog.push(e);
            }
            if (toLog.length) setLog(l => [...l, ...toLog]);
          }
        } catch {} // connection hiccup: keep polling with the same cursor
        await new Promise(f => setTimeout(f, 300));
      }
    })();
    return () => { live = false; };
  }, [id]);

  useEffect(() => {
    const el = consoleRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [log]);

  const clampedFrame = stop?.stack?.length ? Math.min(frame, stop.stack.length - 1) : 0;
  const at = stop?.stack?.[clampedFrame] ?? null;
  useEffect(() => {
    if (!marksRef.current) return;
    marksRef.current.set([
      ...points.filter(p => p.file === active).sort((a, b) => a.line - b.line).map(p => ({
        range: { startLineNumber: p.line, startColumn: 1, endLineNumber: p.line, endColumn: 1 },
        options: { glyphMarginClassName: `bp${p.condition.trim() ? ' bp-cond' : ''}${p.temporary ? ' bp-temp' : ''}` },
      })),
      ...(at?.file === active ? [{
        range: { startLineNumber: at.line, startColumn: 1, endLineNumber: at.line, endColumn: 1 },
        options: { isWholeLine: true, className: stop.reason?.startsWith('breakpoint') || stop.reason === 'step' || stop.reason === 'paused' || stop.reason === 'watchpoint' || stop.reason === 'entry' ? 'now' : 'fault' },
      }] : []),
    ]);
  }, [points, stop, clampedFrame, active, mounted, at]);

  const toggle = (name: string, n: number) => {
    if (!name) return;
    const key = `${name}:${n}`;
    const next = pointsRef.current.some(p => pointKey(p) === key)
      ? pointsRef.current.filter(p => pointKey(p) !== key)
      : [...pointsRef.current, { file: name, line: n, condition: '', temporary: false }].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    setPoints(next);
    if (editing === key) setEditing(null);
    setNote('');
  };

  function updatePoint(file: string, line: number, patch: Partial<Point>) {
    const next = pointsRef.current.map(p => (p.file === file && p.line === line ? { ...p, ...patch } : p));
    setPoints(next);
    if (stop && id) send('evaluate', watchesRef.current, threadSelRef.current, next.map(p => ({ ...p, condition: p.condition.trim() })).filter(p => p.file in filesRef.current));
  }

  function changeWatchpoints(next: Watchpoint[]) {
    setWatchpoints(next);
    watchpointsRef.current = next;
    if (stop && id) send('evaluate', watchesRef.current, threadSelRef.current);
  }

  function addWatchpoint() {
    const expr = wpInput.trim();
    if (!gdb || !expr || watchpoints.some(w => w.expr === expr && w.type === wpType) || watchpoints.length >= 8) return;
    changeWatchpoints([...watchpoints, { expr, type: wpType }]);
    setWpInput('');
  }

  async function start() {
    if (!active || !language) return;
    if (id) { try { await postJson('debug/stop', { id }); } catch {} }
    skipStopped.current = 0;
    setId(''); setLog([]); setStop(null); setFrame(0); setNote(''); setPauseRequested(false); setThreadSel('');
    setStatus('starting');
    try {
      const dbg = projectSettings.debugger ?? {};
      const compOpts = projectSettings.compiler?.[language];
      const { data } = await postJson('debug/start', {
        language,
        entry: active,
        stdin,
        points: filteredPoints(),
        watches: watchesRef.current,
        watchpoints: gdbWatchpoints(),
        exceptionPause,
        stopOnEntry: dbg.stopOnEntry === true,
        ...(dbg.idleTimeoutSeconds !== undefined ? { idleTimeoutSeconds: dbg.idleTimeoutSeconds } : {}),
        ...(dbg.maxDurationSeconds !== undefined ? { maxDurationSeconds: dbg.maxDurationSeconds } : {}),
        ...(compOpts && Object.keys(compOpts).length ? { options: compOpts } : {}),
        files: Object.entries(filesRef.current).map(([name, content]) => ({ name, content })),
      });
      if (data.id) { setId(data.id); setStatus('running'); }
      else { setStatus('idle'); setNote(data.error ?? 'Could not start the debugger.'); }
    } catch {
      setStatus('idle');
      setNote('Cannot reach the UNCODE runner. Start it with start.ps1 / start.sh, or run "npm start" in the runner folder.');
    }
  }

  function send(cmd: string, w = watchesRef.current, thread = threadSelRef.current, pts = filteredPoints()) {
    if (!id) return;
    if (cmd === 'evaluate' || cmd === 'thread') skipStopped.current++;
    else { setStop(null); setStatus('running'); }
    if (cmd === 'pause') setPauseRequested(true);
    postJson('debug/cmd', { id, cmd, points: pts, watches: w, watchpoints: gdbWatchpoints(), exceptionPause, thread })
      .then(({ data }) => { if (data?.error) { setNote(data.error); setPauseRequested(false); } })
      .catch(() => { setNote('Cannot reach the UNCODE runner.'); setPauseRequested(false); });
  }

  async function stopSession() {
    if (!id) return;
    try { await postJson('debug/stop', { id }); } catch { setNote('Cannot reach the UNCODE runner.'); }
  }

  function changeWatches(w: string[]) {
    setWatches(w);
    if (stop && id) send('evaluate', w);
  }

  function addWatch() {
    const w = watchInput.trim();
    if (!w || watches.includes(w) || watches.length >= 10) return;
    changeWatches([...watches, w]);
    setWatchInput('');
  }

  const statusText = status === 'starting' ? 'Starting…'
    : pauseRequested ? 'Pausing…'
    : status === 'running' ? 'Running'
    : status === 'paused' && stop ? `Paused: ${reasonText(stop)}`
    : status === 'ended' ? 'Finished'
    : 'Not debugging';
  const dot = status === 'paused' && stop ? 'bg-sky-500' : id ? 'bg-amber-400 animate-pulse' : 'bg-slate-400';

  return (
    <div className="flex min-h-dvh flex-col lg:h-dvh">
      <Header />
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-4 py-2 dark:border-slate-800 dark:bg-slate-900">
        <button type="button" onClick={start} disabled={!supported || status === 'starting'} className={btnPrimary}>{id ? 'Restart debugging' : 'Start debugging'}</button>
        <button type="button" onClick={() => send('continue')} disabled={!stop} className={btnNeutral}>Continue</button>
        <button type="button" onClick={() => send('next')} disabled={!stop} className={btnNeutral}>Step over</button>
        <button type="button" onClick={() => send('step')} disabled={!stop} className={btnNeutral}>Step into</button>
        <button type="button" onClick={() => send('out')} disabled={!stop} className={btnNeutral}>Step out</button>
        <button type="button" onClick={() => send('pause')} disabled={!id || !!stop || status !== 'running'}
          title={language === 'javascript' ? 'Interrupt the running program at the next function call or loop back-edge' : language === 'java' ? 'Suspend the running JVM (JDI vm.suspend)' : 'Interrupt the running program'} className={btnNeutral}>
          {pauseRequested ? 'Pausing…' : 'Pause'}
        </button>
        <button type="button" onClick={stopSession} disabled={!id} className={btnNeutral}>Stop</button>
        <span className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300" role="status">
          <span className={`h-2 w-2 rounded-full ${dot}`} aria-hidden />{statusText}
        </span>
      </div>
      {hasDbgSettings && language && (
        <div className="shrink-0 border-b border-slate-200 bg-slate-50 px-4 py-1.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300" aria-label="Project debugger settings">
          Project settings for this {LANG_LABEL[language]} project:
          {' '}stop on entry {dbgCfg.stopOnEntry ? 'on' : 'off'}
          {' · '}idle timeout {dbgCfg.idleTimeoutSeconds !== undefined ? `${dbgCfg.idleTimeoutSeconds} s` : 'default 60 s'}
          {' · '}session limit {dbgCfg.maxDurationSeconds !== undefined ? `${dbgCfg.maxDurationSeconds} s` : 'default 600 s'}
          {compCfg && Object.keys(compCfg).length > 0 ? ` · compiler ${[compCfg.standard, compCfg.optimization ? `-${compCfg.optimization}` : '', compCfg.warnings ? `warnings ${compCfg.warnings}` : ''].filter(Boolean).join(' ')}` : ''}
        </div>
      )}
      {!supported && (
        <div className="shrink-0 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm text-amber-800 dark:text-amber-300">
          Debugging is available for C (.c), C++ (.cpp), Python (.py), Java (.java) and JavaScript (.js) entry files only{active ? <> — <span className="font-mono">{active}</span> cannot be debugged</> : ''}.
          {' '}<a href="/editor" className="underline">Open a debuggable file in the Editor</a>.
        </div>
      )}
      {note && <div role="alert" className="shrink-0 border-b border-rose-500/40 bg-rose-500/10 px-4 py-2 text-sm text-rose-700 dark:text-rose-300">{note}</div>}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside className="flex shrink-0 flex-col border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:w-48 lg:border-b-0 lg:border-r">
          <div className="px-3 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Files</div>
          <ul className="flex max-h-24 flex-wrap gap-1 overflow-auto px-2 pb-2 lg:max-h-none lg:flex-1 lg:flex-col lg:flex-nowrap">
            {Object.keys(files).map(n => (
              <li key={n}>
                <button type="button" onClick={() => setActive(n)} aria-current={n === active ? 'true' : undefined} title={n}
                  className={`w-full truncate rounded-md px-2 py-1.5 text-left font-mono text-[13px] ${n === active
                    ? 'bg-sky-600/10 font-semibold text-sky-700 dark:bg-sky-400/15 dark:text-sky-300'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
                  {n}
                </button>
              </li>
            ))}
          </ul>
          <a href="/editor" className="border-t border-slate-200 px-3 py-2 text-xs text-slate-500 underline hover:text-slate-800 dark:border-slate-800 dark:hover:text-slate-200">Edit code in Editor</a>
        </aside>
        <main className="flex min-w-0 flex-1 flex-col lg:min-h-0">
          <div className="h-[45vh] shrink-0 lg:h-auto lg:min-h-[12rem] lg:flex-1 lg:shrink">
            {active ? (
              <CodeEditor
                path={active}
                language={monacoLanguage(active)}
                theme={dark ? 'vs-dark' : 'light'}
                value={files[active] ?? ''}
                readOnly
                options={{ glyphMargin: true }}
                onMount={(e, monaco) => {
                  editorRef.current = e;
                  marksRef.current = e.createDecorationsCollection();
                  setMounted(1);
                  e.onMouseDown(ev => {
                    const t = ev.target.type;
                    if ((t === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || t === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS) && ev.target.position) {
                      toggle(fileRef.current, ev.target.position.lineNumber);
                    }
                  });
                }}
              />
            ) : <div className="p-4 text-sm text-slate-500">No files yet. Create one in the Editor.</div>}
          </div>
          <section className="flex h-56 shrink-0 flex-col border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 md:flex-row" aria-label="Program input and debugger console">
            <label className="flex shrink-0 flex-col border-b border-slate-200 dark:border-slate-800 md:w-52 md:border-b-0 md:border-r">
              <span className="px-3 pt-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Standard input (stdin)</span>
              <textarea aria-label="Standard input" placeholder="Input passed to the program…" spellCheck={false} value={stdin} onChange={e => setStdin(e.target.value)}
                className="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-[13px] outline-none placeholder:text-slate-400" />
            </label>
            <div ref={consoleRef} className="min-h-0 flex-1 overflow-auto p-3 font-mono text-[13px]" aria-live="polite" aria-label="Debugger console">
              {log.length === 0 ? (
                <p className="font-sans text-sm text-slate-500 dark:text-slate-400">
                  {supported ? 'Click the gutter beside a line number to add a breakpoint, then press Start debugging.' : 'Open a C, C++, Python, Java or JavaScript file to debug it.'}
                </p>
              ) : log.map((e, i) => {
                if (e.event === 'stdout') return <span key={i} className="whitespace-pre-wrap">{e.text}</span>;
                if (e.event === 'stderr') return <span key={i} className="whitespace-pre-wrap text-rose-600 dark:text-rose-400">{e.text}</span>;
                if (e.event === 'stopped') return <div key={i} className="my-1 border-l-2 border-sky-500 pl-2 text-sky-700 dark:text-sky-300">Stopped ({reasonText(e)}){e.stack?.[0] ? <> at {e.stack[0].file}:{e.stack[0].line} in {e.stack[0].name}()</> : null}</div>;
                if (e.event === 'exit') return <div key={i} className="my-1 border-l-2 border-slate-400 pl-2 text-slate-500 dark:text-slate-400">Program exited with code {e.code}</div>;
                if (e.event === 'closed') return <div key={i} className="my-1 border-l-2 border-slate-400 pl-2 text-slate-500 dark:text-slate-400">Session closed</div>;
                return <div key={i} className="my-1 border-l-2 border-amber-500 pl-2 text-amber-700 dark:text-amber-300">{e.text ?? e.event}</div>;
              })}
            </div>
          </section>
        </main>
        <aside className="shrink-0 border-t border-slate-200 bg-white p-3 text-sm dark:border-slate-800 dark:bg-slate-900 lg:min-h-0 lg:w-80 lg:overflow-auto lg:border-l lg:border-t-0" aria-label="Debugger state">
          <section aria-label="Variables">
            <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Variables {at ? <span className="font-normal normal-case text-slate-400">— {at.name}()</span> : null}
            </h2>
            {at?.vars?.length
              ? at.vars.map((v: any, i: number) => <Var key={i} v={v} />)
              : <p className="text-xs text-slate-500 dark:text-slate-400">{stop ? 'No variables in this frame.' : 'Pause at a breakpoint to inspect variables.'}</p>}
          </section>

          <section aria-label="Call stack" className="mt-4">
            <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Call stack</h2>
            {stop?.stack?.length
              ? stop.stack.map((f: any, i: number) => (
                <button key={i} type="button" onClick={() => { setFrame(i); if (f.file in filesRef.current) setActive(f.file); }}
                  className={`block w-full rounded-md px-2 py-1.5 text-left font-mono text-xs ${i === clampedFrame
                    ? 'bg-sky-600/10 font-semibold text-sky-700 dark:bg-sky-400/15 dark:text-sky-300'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
                  {f.name}() <span className="font-normal text-slate-400">· {f.file}:{f.line}</span>
                  {f.async ? <span title="Async continuation from the promise/await chain" className="ml-1.5 rounded bg-violet-500/15 px-1 py-px font-sans text-[10px] font-semibold text-violet-700 dark:text-violet-300">{f.asyncLabel || 'async'}</span> : null}
                </button>
              ))
              : <p className="text-xs text-slate-500 dark:text-slate-400">Not paused.</p>}
          </section>

          {Array.isArray(stop?.threads) && stop.threads.length > 0 && (
            <section aria-label="Threads" className="mt-4">
              <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Threads <span className="font-normal normal-case text-slate-400">({stop.threads.length})</span></h2>
              {stop.threads.map((t: any) => {
                const current = t.id === stop.thread;
                return (
                  <button key={t.id} type="button" aria-label={`Inspect thread ${t.name}`} disabled={!t.suspended} onClick={() => send('thread', watchesRef.current, String(t.id))}
                    className={`block w-full rounded-md px-2 py-1.5 text-left font-mono text-xs disabled:cursor-not-allowed disabled:opacity-60 ${current
                      ? 'bg-sky-600/10 font-semibold text-sky-700 dark:bg-sky-400/15 dark:text-sky-300'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
                    {t.name} <span className="font-normal text-slate-400">#{t.id}</span>
                    {current ? <span className="ml-1.5 rounded bg-sky-500/15 px-1 py-px font-sans text-[10px] font-semibold uppercase text-sky-700 dark:text-sky-300">current</span> : null}
                    {!t.suspended ? <span className="ml-1.5 rounded bg-slate-500/15 px-1 py-px font-sans text-[10px] font-semibold uppercase text-slate-600 dark:text-slate-300">running</span> : null}
                  </button>
                );
              })}
            </section>
          )}

          <section aria-label="Watches" className="mt-4">
            <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Watches <span className="font-normal normal-case text-slate-400">(top frame)</span></h2>
            {watches.length === 0 && <p className="text-xs text-slate-500 dark:text-slate-400">No watches yet.</p>}
            {watches.map((w, i) => {
              const wv = stop?.watches?.[i];
              const bad = wv && /^(Cannot |No symbol|No such |There is no member|[A-Za-z]*Error)/.test(String(wv.value));
              return (
                <div key={w} className="flex items-start gap-1 rounded-md px-2 py-1 hover:bg-slate-100 dark:hover:bg-slate-800">
                  <div className="min-w-0 flex-1 break-all font-mono text-[13px]">
                    <span className="text-sky-700 dark:text-sky-300">{w}</span>
                    <span className="text-slate-400"> = </span>
                    {wv ? <span className={bad ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-300'}>{wv.value}</span> : <span className="text-slate-400">not paused</span>}
                  </div>
                  <button type="button" aria-label={`Remove watch ${w}`} onClick={() => changeWatches(watches.filter(x => x !== w))}
                    className="rounded px-1 text-slate-400 hover:text-rose-500">×</button>
                </div>
              );
            })}
            <form className="mt-1 flex gap-1" onSubmit={e => { e.preventDefault(); addWatch(); }}>
              <input aria-label="Add watch expression" value={watchInput} onChange={e => setWatchInput(e.target.value)} disabled={watches.length >= 10}
                placeholder={language === 'java' ? 'this.base + arr[1]' : language === 'javascript' ? 'e.g. n * 2, list[1], typeof x' : 'e.g. x + n, *p, arr[1]'}
                className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-[13px] dark:border-slate-700 dark:bg-slate-950" />
              <button type="submit" className={btnNeutral} disabled={!watchInput.trim() || watches.length >= 10}>Add</button>
            </form>
            {language === 'java'
              ? (
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Java watches evaluate a safe expression subset on the top frame: literals, local/static/instance names, this.field, arr[i], arr.length, arithmetic, comparisons, &amp;&amp; / || / !, ternary and string + concatenation.
                  Method calls are not supported and are shown as “Cannot evaluate”. == on strings compares their contents.
                </p>
              )
              : <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Expressions are evaluated in the top frame when paused.</p>}
          </section>

          {gdb && (
            <section aria-label="Watchpoints" className="mt-4">
              <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Watchpoints <span className="font-normal normal-case text-slate-400">(hardware, GDB)</span></h2>
              {watchpoints.length === 0 && <p className="text-xs text-slate-500 dark:text-slate-400">No watchpoints yet.</p>}
              {watchpoints.map(wp => (
                <div key={`${wp.type}:${wp.expr}`} className="flex items-center gap-1 rounded-md px-2 py-1 font-mono text-[13px] hover:bg-slate-100 dark:hover:bg-slate-800">
                  <span className="min-w-0 flex-1 break-all text-sky-700 dark:text-sky-300">{wp.expr}</span>
                  <span className="rounded bg-amber-500/15 px-1 py-px text-[10px] font-semibold uppercase text-amber-700 dark:text-amber-300">{wp.type}</span>
                  <button type="button" aria-label={`Remove watchpoint ${wp.expr}`} onClick={() => changeWatchpoints(watchpoints.filter(x => !(x.expr === wp.expr && x.type === wp.type)))}
                    className="rounded px-1 text-slate-400 hover:text-rose-500">×</button>
                </div>
              ))}
              <form className="mt-1 flex gap-1" onSubmit={e => { e.preventDefault(); addWatchpoint(); }}>
                <select aria-label="Watchpoint type" value={wpType} onChange={e => setWpType(e.target.value as Watchpoint['type'])}
                  className="rounded-md border border-slate-300 bg-white px-1.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950">
                  <option value="write">Write</option>
                  <option value="read">Read</option>
                  <option value="access">Read/write</option>
                </select>
                <input aria-label="Add watchpoint expression" value={wpInput} onChange={e => setWpInput(e.target.value)} disabled={watchpoints.length >= 8}
                  placeholder="e.g. x or *p" className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-[13px] dark:border-slate-700 dark:bg-slate-950" />
                <button type="submit" className={btnNeutral} disabled={!wpInput.trim() || watchpoints.length >= 8}>Add</button>
              </form>
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Hardware watchpoints make GDB stop when the expression is written, read or accessed. They are armed at the next stop (for example a breakpoint), because the expression must be resolved in the stopped frame.
              </p>
            </section>
          )}

          <section aria-label="Breakpoints" className="mt-4">
            <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Breakpoints</h2>
            {id && !stop && points.length > 0 && (
              <p className="mb-1 text-[11px] text-slate-500 dark:text-slate-400">Breakpoint edits are sent to the program while it is paused.</p>
            )}
            {points.filter(p => p.file in files).length === 0 && (
              <p className="text-xs text-slate-500 dark:text-slate-400">No breakpoints. Click the gutter left of a line number in the editor to toggle one.</p>
            )}
            {points.filter(p => p.file in files).map(p => {
              const key = pointKey(p);
              const cond = p.condition.trim();
              return (
                <div key={key}>
                  <div className="flex items-center gap-1 rounded-md px-2 py-1 font-mono text-xs hover:bg-slate-100 dark:hover:bg-slate-800">
                    <button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => { if (p.file in files) setActive(p.file); }}>{p.file}:{p.line}</button>
                    {cond ? <span title={`Condition: ${cond}`} className="max-w-[6.5rem] truncate rounded bg-sky-500/15 px-1 py-px font-sans text-[10px] font-semibold text-sky-700 dark:text-sky-300">if {cond}</span> : null}
                    {p.temporary ? <span title="Temporary breakpoint: removed after the first hit" className="rounded bg-amber-500/15 px-1 py-px font-sans text-[10px] font-semibold uppercase text-amber-700 dark:text-amber-300">once</span> : null}
                    <button type="button" aria-label={`Edit breakpoint ${p.file}:${p.line}`} aria-expanded={editing === key} onClick={() => setEditing(editing === key ? null : key)}
                      className="rounded px-1 font-sans text-[10px] font-semibold uppercase text-slate-500 hover:text-sky-600 dark:text-slate-400">{editing === key ? 'Done' : 'Edit'}</button>
                    <button type="button" aria-label={`Remove breakpoint ${p.file}:${p.line}`} onClick={() => toggle(p.file, p.line)} className="rounded px-1 text-slate-400 hover:text-rose-500">×</button>
                  </div>
                  {editing === key && (
                    <div className="mb-1 ml-2 mr-2 rounded-md border border-slate-200 bg-slate-50 p-2 dark:border-slate-800 dark:bg-slate-950">
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                        Condition
                        <input aria-label={`Condition for ${p.file}:${p.line}`} value={p.condition} maxLength={200} spellCheck={false} placeholder="e.g. i == 3 (empty stops every time)"
                          onChange={e => updatePoint(p.file, p.line, { condition: e.target.value })}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-[13px] text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100" />
                      </label>
                      <label className="mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                        <input type="checkbox" aria-label={`Temporary breakpoint ${p.file}:${p.line}`} checked={p.temporary}
                          onChange={e => updatePoint(p.file, p.line, { temporary: e.target.checked })} />
                        Temporary — remove after the first hit
                      </label>
                    </div>
                  )}
                </div>
              );
            })}
          </section>

          {language === 'javascript' && (
            <label className="mt-4 flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 p-2 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
              <span>Pause on exceptions <span className="text-slate-400">(takes effect immediately)</span></span>
              <select aria-label="Pause on exceptions" value={exceptionPause}
                onChange={e => { const v = e.target.value as 'uncaught' | 'all' | 'none'; setExceptionPause(v); if (id) postJson('debug/cmd', { id, cmd: 'evaluate', breakpoints: filteredPoints(), watches: watchesRef.current, exceptionPause: v }).catch(() => {}); }}
                className="rounded-md border border-slate-300 bg-white px-1.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950">
                <option value="uncaught">Uncaught exceptions</option>
                <option value="all">All exceptions</option>
                <option value="none">Never</option>
              </select>
            </label>
          )}
          {language === 'java' && (
            <p className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-2 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
              Java runs on OpenJDK inside a network-isolated container and is debugged over JDI. Pause suspends the JVM (vm.suspend) and you can inspect any suspended thread from the Threads list.
              Conditional and temporary breakpoints use the same safe expression subset as watches (literals, names, this.field, static fields, arr[i], arr.length, arithmetic, comparisons, &amp;&amp; / || / !, ternary, string +); method calls are not supported and non-evaluable watch expressions are reported as “Cannot evaluate”.
            </p>
          )}
          {(language === 'c' || language === 'cpp') && (
            <p className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-2 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
              {language === 'c' ? 'C' : 'C++'} programs are compiled with -g -O0 (debug symbols, no optimisation) and debugged with GDB.
              Conditional and temporary breakpoints (Edit on a breakpoint) and hardware watchpoints (write, read, access) are supported.
              {language === 'cpp' ? ' std::string, vector, nested containers, map, set and unique_ptr are pretty-printed; class, inherited and template fields are listed as children.' : ''}
            </p>
          )}
          {language === 'python' && (
            <p className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-2 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
              Python programs are debugged with the standard-library bdb tracer. Conditional and temporary breakpoints are supported. Uncaught exceptions pause the debugger so you can inspect variables.
            </p>
          )}
          {language === 'javascript' && (
            <p className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-2 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
              JavaScript runs under Node.js with the V8 Inspector Protocol inside a network-isolated container; the inspector port is never published.
              Conditional and temporary breakpoints are supported, and async/await callers appear in the call stack as async frames.
              Pause interrupts at function calls and loop back-edges (it cannot break a tight synchronous top-level loop; Stop or the session timeout ends it). Global-scope variables appear in the frame under scope “global”.
            </p>
          )}
        </aside>
      </div>
    </div>
  );
}
