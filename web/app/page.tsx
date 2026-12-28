'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CodeEditor from './components/CodeEditor';

type Lang = 'c' | 'python' | 'java' | 'javascript';

const LANGS: { id: Lang; label: string; monaco: string; file: string; debugger: string }[] = [
  { id: 'c', label: 'C', monaco: 'c', file: 'main.c', debugger: 'GDB' },
  { id: 'python', label: 'Python', monaco: 'python', file: 'main.py', debugger: 'bdb' },
  { id: 'java', label: 'Java', monaco: 'java', file: 'Main.java', debugger: 'JDI' },
  { id: 'javascript', label: 'JavaScript', monaco: 'javascript', file: 'main.js', debugger: 'Node inspector' },
];

const STARTER: Record<Lang, string> = {
  c: `#include <stdio.h>

int main(void) {
    int a = 5, b;
    printf("Enter a number: ");
    scanf("%d", &b);
    int sum = a + b;
    printf("sum = %d\\n", sum);
    return 0;
}
`,
  python: `a = 5
b = int(input("Enter a number: "))
total = a + b
print(f"sum = {total}")
`,
  java: `import java.util.Scanner;

public class Main {
    public static void main(String[] args) {
        int a = 5;
        System.out.print("Enter a number: ");
        Scanner sc = new Scanner(System.in);
        int b = sc.nextInt();
        int sum = a + b;
        System.out.println("sum = " + sum);
    }
}
`,
  javascript: `const fs = require('node:fs');
process.stdout.write('Enter a number: ');
const answer = fs.readFileSync(0, 'utf8').trim();
const a = 5;
const b = Number(answer);
const sum = a + b;
console.log('sum = ' + sum);
`,
};

const STORE_KEY = 'uncode-ide-v2';

type LogLine = { kind: 'out' | 'err' | 'sys' | 'ok' | 'bad'; text: string };
type Var = { name: string; type?: string; value: string; scope?: string; children?: Var[] };
type Frame = { name: string; file?: string; line?: number; vars: Var[] };
type WatchVal = { name: string; value: string; type?: string };
type StopInfo = { reason: string; stack: Frame[]; watches: WatchVal[] };
type ToolInfo = { id: Lang; label: string; available: boolean; version: string; detail: string };

async function post(path: string, body: unknown): Promise<{ ok: boolean; status: number; data: any }> {
  try {
    const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const text = await r.text();
    let data: any;
    try { data = JSON.parse(text); } catch { data = { error: `Unexpected response from the UNCODE engine (HTTP ${r.status}).` }; }
    return { ok: r.ok, status: r.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: 'Cannot reach the UNCODE engine. Make sure the app is still running and reload the page.' } };
  }
}

const btn = 'inline-flex items-center justify-center rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40';
const btnNeutral = `${btn} border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800`;
const btnPrimary = `${btn} border-sky-500 bg-sky-600 text-white hover:bg-sky-500`;
const btnGo = `${btn} border-emerald-500 bg-emerald-600 text-white hover:bg-emerald-500`;
const btnDanger = `${btn} border-rose-500 bg-rose-600 text-white hover:bg-rose-500`;
const inputCls = 'rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100 placeholder:text-slate-600';

function VarTree({ v, depth = 0 }: { v: Var; depth?: number }) {
  const [open, setOpen] = useState(depth < 1);
  const kids = v.children ?? [];
  return (
    <div>
      <div className="flex items-start gap-1 py-px font-mono text-xs leading-5" style={{ paddingLeft: depth * 12 }}>
        {kids.length ? (
          <button type="button" aria-label={open ? `Collapse ${v.name}` : `Expand ${v.name}`} onClick={() => setOpen(o => !o)} className="w-3 shrink-0 text-slate-400 hover:text-slate-200">
            {open ? '▾' : '▸'}
          </button>
        ) : <span className="w-3 shrink-0" />}
        <span className="text-sky-300">{v.name}</span>
        {v.type ? <span className="text-violet-400">{v.type}</span> : null}
        <span className="break-all text-amber-200">{v.value}</span>
      </div>
      {open && kids.map((c, i) => <VarTree key={`${c.name}-${i}`} v={c} depth={depth + 1} />)}
    </div>
  );
}

export default function Page() {
  const [lang, setLang] = useState<Lang>('c');
  const [code, setCode] = useState<Record<Lang, string>>(() => ({ ...STARTER }));
  const [bps, setBps] = useState<Record<Lang, number[]>>(() => ({ c: [], python: [], java: [], javascript: [] }));
  const [stdin, setStdin] = useState('');
  const [watches, setWatches] = useState<string[]>([]);
  const [watchInput, setWatchInput] = useState('');
  const [stopOnEntry, setStopOnEntry] = useState(false);
  const [dock, setDock] = useState<'output' | 'terminal'>('output');
  const [tools, setTools] = useState<ToolInfo[] | null>(null);
  const [toolError, setToolError] = useState('');
  const [root, setRoot] = useState('');

  const [output, setOutput] = useState<LogLine[]>([]);
  const [running, setRunning] = useState(false);

  const [dbgId, setDbgId] = useState<string | null>(null);
  const [dbgPaused, setDbgPaused] = useState(false);
  const [dbgStop, setDbgStop] = useState<StopInfo | null>(null);
  const [selectedFrame, setSelectedFrame] = useState(0);
  const [stoppedLine, setStoppedLine] = useState<number | null>(null);

  const [termLines, setTermLines] = useState<{ kind: 'cmd' | 'out' | 'err' | 'sys'; text: string }[]>([]);
  const [termCwd, setTermCwd] = useState('');
  const [termInput, setTermInput] = useState('');
  const [termRunning, setTermRunning] = useState(false);

  const langRef = useRef<Lang>(lang);
  const codeRef = useRef(code);
  const bpsRef = useRef(bps);
  const watchesRef = useRef(watches);
  const stopOnEntryRef = useRef(stopOnEntry);
  const stdinRef = useRef(stdin);
  const runIdRef = useRef<string | null>(null);
  const dbgIdRef = useRef<string | null>(null);
  const termIdRef = useRef<string | null>(null);
  const termCwdRef = useRef('');
  const historyRef = useRef<string[]>([]);
  const historyPos = useRef(-1);
  const outRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<HTMLDivElement>(null);
  const termInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<any>(null);
  const monacoRef = useRef<any>(null);
  const decoIds = useRef<string[]>([]);
  const decoModel = useRef<any>(null);
  const [editorTick, setEditorTick] = useState(0);

  langRef.current = lang;
  codeRef.current = code;
  bpsRef.current = bps;
  watchesRef.current = watches;
  stopOnEntryRef.current = stopOnEntry;
  stdinRef.current = stdin;
  termCwdRef.current = termCwd;

  const info = LANGS.find(l => l.id === lang)!;
  const tool = tools?.find(t => t.id === lang) ?? null;

  // Restore saved work and load bundled toolchain status.
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null');
      if (saved && typeof saved === 'object') {
        if (saved.code && typeof saved.code === 'object') {
          setCode(prev => {
            const next = { ...prev };
            for (const l of LANGS) if (typeof saved.code[l.id] === 'string') next[l.id] = saved.code[l.id];
            return next;
          });
        }
        if (saved.bps && typeof saved.bps === 'object') {
          setBps(prev => {
            const next = { ...prev };
            for (const l of LANGS) if (Array.isArray(saved.bps[l.id])) next[l.id] = saved.bps[l.id].filter((n: unknown) => Number.isInteger(n) && (n as number) > 0);
            return next;
          });
        }
        if (typeof saved.stdin === 'string') setStdin(saved.stdin);
        if (Array.isArray(saved.watches)) setWatches(saved.watches.filter((w: unknown) => typeof w === 'string'));
        if (typeof saved.stopOnEntry === 'boolean') setStopOnEntry(saved.stopOnEntry);
        if (typeof saved.lang === 'string' && LANGS.some(l => l.id === saved.lang)) setLang(saved.lang as Lang);
      }
    } catch {}
    fetch('/api/tools')
      .then(r => r.json())
      .then(d => {
        if (Array.isArray(d.tools)) setTools(d.tools);
        if (typeof d.root === 'string') { setRoot(d.root); setTermCwd(prev => prev || d.root); }
      })
      .catch(() => setToolError('Cannot reach the UNCODE engine.'));
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ lang, code, bps, stdin, watches, stopOnEntry }));
    } catch {}
  }, [lang, code, bps, stdin, watches, stopOnEntry]);

  useEffect(() => {
    const el = outRef.current;
    if (el && dock === 'output') el.scrollTop = el.scrollHeight;
  }, [output, dock, dbgStop]);

  useEffect(() => {
    const el = termRef.current;
    if (el && dock === 'terminal') el.scrollTop = el.scrollHeight;
  }, [termLines, dock]);

  const appendOut = useCallback((text: string, kind: LogLine['kind'] = 'out') => {
    setOutput(prev => [...prev, { kind, text }]);
  }, []);

  // ---- editor decorations (breakpoints and current debug line) ----
  const applyDecorations = useCallback(() => {
    const ed = editorRef.current, monaco = monacoRef.current;
    if (!ed || !monaco) return;
    const model = ed.getModel();
    if (!model) return;
    if (decoModel.current !== model) { decoModel.current = model; decoIds.current = []; }
    const decos: any[] = [];
    for (const line of bpsRef.current[langRef.current] ?? []) {
      decos.push({
        range: new monaco.Range(line, 1, line, 1),
        options: { glyphMarginClassName: 'bp', stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
      });
    }
    if (stoppedLine) {
      decos.push({ range: new monaco.Range(stoppedLine, 1, stoppedLine, 1), options: { isWholeLine: true, className: 'now' } });
    }
    decoIds.current = ed.deltaDecorations(decoIds.current, decos);
  }, [stoppedLine]);

  useEffect(() => { applyDecorations(); }, [applyDecorations, lang, bps, editorTick]);

  const toggleBp = useCallback((line: number) => {
    const l = langRef.current;
    setBps(prev => {
      const cur = prev[l] ?? [];
      const next = cur.includes(line) ? cur.filter(n => n !== line) : [...cur, line].sort((a, b) => a - b);
      bpsRef.current = { ...prev, [l]: next };
      return bpsRef.current;
    });
  }, []);

  const onEditorMount = useCallback((editor: any, monaco: any) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    setEditorTick(t => t + 1);
    editor.onMouseDown((e: any) => {
      const t = e.target?.type;
      const line = e.target?.position?.lineNumber;
      if (!line) return;
      if (t === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || t === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS) {
        toggleBp(line);
      }
    });
  }, [toggleBp]);

  // ---- run ----
  async function run() {
    if (running) return;
    if (dbgIdRef.current) await post('/api/debug/stop', { id: dbgIdRef.current });
    const id = 'r-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    runIdRef.current = id;
    setRunning(true);
    setDock('output');
    setOutput([{ kind: 'sys', text: `Running ${info.file}…\n` }]);
    const r = await post('/api/run', { id, language: lang, code: codeRef.current[lang], stdin: stdinRef.current, timeout: 15 });
    if (runIdRef.current === id) { runIdRef.current = null; setRunning(false); }
    if (r.status === 0 || r.status >= 500 && !r.data?.status) {
      setOutput(prev => [...prev, { kind: 'bad', text: (r.data?.error ?? 'Run failed') + '\n' }]);
      return;
    }
    const d = r.data;
    const lines: LogLine[] = [];
    if (d.stdout) lines.push({ kind: 'out', text: d.stdout });
    if (d.stderr) lines.push({ kind: 'err', text: d.stderr });
    if (!d.stdout && !d.stderr && !d.message) lines.push({ kind: 'sys', text: '(no output)\n' });
    if (d.message) lines.push({ kind: 'bad', text: d.message + '\n' });
    const ms = typeof d.ms === 'number' ? ` in ${d.ms} ms` : '';
    switch (d.status) {
      case 'success': lines.push({ kind: 'ok', text: `\n[Program exited with code 0${ms}]\n` }); break;
      case 'compile_error': lines.push({ kind: 'bad', text: `\n[Compilation failed${ms}]\n` }); break;
      case 'runtime_error': lines.push({ kind: 'bad', text: `\n[Program exited with code ${d.exitCode}${ms}]\n` }); break;
      case 'timeout': lines.push({ kind: 'bad', text: `\n[Stopped: time limit of 15 s reached]\n` }); break;
      case 'stopped': lines.push({ kind: 'sys', text: `\n[Stopped by user${ms}]\n` }); break;
      case 'output_limit': lines.push({ kind: 'bad', text: '\n[Stopped: output limit of 1 MB reached]\n' }); break;
      default: lines.push({ kind: 'bad', text: `\n[Run ended: ${d.status ?? 'error'}${ms}]\n` });
    }
    setOutput(prev => [...prev, ...lines]);
  }

  async function stopRun() {
    if (runIdRef.current) await post('/api/stop', { id: runIdRef.current });
  }

  // ---- debug ----
  const handleEvents = useCallback((id: string, events: any[]) => {
    for (const ev of events) {
      if (ev.event === 'stdout' && ev.text) appendOut(ev.text, 'out');
      else if (ev.event === 'stderr' && ev.text) appendOut(ev.text, 'err');
      else if (ev.event === 'message' && ev.text) appendOut(`[debugger] ${ev.text}\n`, 'sys');
      else if (ev.event === 'stopped') {
        const stack: Frame[] = Array.isArray(ev.stack) ? ev.stack : [];
        const ws: WatchVal[] = Array.isArray(ev.watches) ? ev.watches : [];
        setDbgPaused(true);
        setDbgStop({ reason: String(ev.reason ?? 'paused'), stack, watches: ws });
        setSelectedFrame(0);
        const line = stack[0]?.line;
        setStoppedLine(typeof line === 'number' && line > 0 ? line : null);
        if (typeof line === 'number' && line > 0) {
          try { editorRef.current?.revealLineInCenterIfOutsideViewport(line); } catch {}
        }
      } else if (ev.event === 'exit') {
        appendOut(`\n[Program exited with code ${ev.code}]\n`, 'sys');
      } else if (ev.event === 'closed') {
        if (dbgIdRef.current === id) {
          dbgIdRef.current = null;
          setDbgId(null);
          setDbgPaused(false);
          setDbgStop(null);
          setStoppedLine(null);
        }
      }
    }
  }, [appendOut]);

  const pollLoop = useCallback(async (id: string) => {
    let after = 0;
    while (dbgIdRef.current === id) {
      const r = await post('/api/debug/poll', { id, after });
      if (dbgIdRef.current !== id) return;
      if (!r.ok) {
        appendOut(`[debugger] ${r.data?.error ?? 'Debug session lost.'}\n`, 'bad');
        if (dbgIdRef.current === id) { dbgIdRef.current = null; setDbgId(null); setDbgPaused(false); setDbgStop(null); setStoppedLine(null); }
        return;
      }
      const events: any[] = Array.isArray(r.data.events) ? r.data.events : [];
      if (events.length) {
        after += events.length;
        handleEvents(id, events);
      }
      if (events.some(e => e.event === 'closed')) return;
      await new Promise(res => setTimeout(res, 120));
    }
  }, [appendOut, handleEvents]);

  async function startDebug() {
    if (running) return;
    if (dbgIdRef.current) await post('/api/debug/stop', { id: dbgIdRef.current });
    if (dbgIdRef.current) { dbgIdRef.current = null; setDbgId(null); }
    setDock('output');
    setDbgPaused(false);
    setDbgStop(null);
    setStoppedLine(null);
    setOutput([{ kind: 'sys', text: `Debugging ${info.file} with ${info.debugger}…\n` }]);
    const r = await post('/api/debug/start', {
      language: lang, code: codeRef.current[lang], breakpoints: bpsRef.current[lang] ?? [],
      watches: watchesRef.current, stopOnEntry: stopOnEntryRef.current, stdin: stdinRef.current,
    });
    if (!r.ok || !r.data?.id) {
      setOutput(prev => [...prev, { kind: 'bad', text: (r.data?.error ?? 'Could not start the debugger.') + '\n' }]);
      return;
    }
    dbgIdRef.current = r.data.id;
    setDbgId(r.data.id);
    void pollLoop(r.data.id);
  }

  async function debugCmd(cmd: string, extraWatches?: string[]) {
    const id = dbgIdRef.current;
    if (!id) return;
    const ws = extraWatches ?? watchesRef.current;
    if (cmd !== 'evaluate') {
      setDbgPaused(false);
      setDbgStop(null);
      setStoppedLine(null);
    }
    const r = await post('/api/debug/cmd', { id, cmd, breakpoints: bpsRef.current[langRef.current] ?? [], watches: ws, stopOnEntry: stopOnEntryRef.current });
    if (!r.ok) appendOut(`[debugger] ${r.data?.error ?? 'Command failed.'}\n`, 'bad');
  }

  async function stopDebug() {
    const id = dbgIdRef.current;
    if (!id) return;
    await post('/api/debug/stop', { id });
    setDbgPaused(false);
  }

  function addWatch() {
    const w = watchInput.trim();
    if (!w) return;
    if (w.length > 200) return;
    if (watchesRef.current.includes(w)) { setWatchInput(''); return; }
    if (watchesRef.current.length >= 10) return;
    const next = [...watchesRef.current, w];
    watchesRef.current = next;
    setWatches(next);
    setWatchInput('');
    if (dbgIdRef.current && dbgPaused) void debugCmd('evaluate', next);
  }

  function removeWatch(w: string) {
    const next = watchesRef.current.filter(x => x !== w);
    watchesRef.current = next;
    setWatches(next);
    if (dbgIdRef.current && dbgPaused) void debugCmd('evaluate', next);
  }

  function switchLang(next: Lang) {
    if (next === lang) return;
    if (dbgIdRef.current) void stopDebug();
    setLang(next);
    setStoppedLine(null);
    setDbgStop(null);
    setDbgPaused(false);
  }

  // ---- terminal ----
  async function execTerm(command?: string) {
    const cmd = (command ?? termInput).trim();
    if (!cmd || termRunning) return;
    const id = 't-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    termIdRef.current = id;
    setTermRunning(true);
    setTermInput('');
    historyRef.current = [...historyRef.current.filter(h => h !== cmd), cmd].slice(-50);
    historyPos.current = -1;
    setTermLines(prev => [...prev, { kind: 'cmd', text: `PS ${termCwdRef.current || '>'}> ${cmd}\n` }]);
    try {
      const r = await fetch('/api/term/exec', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, command: cmd, cwd: termCwdRef.current || root || undefined }),
      });
      if (!r.ok) {
        let data: any = {};
        try { data = await r.json(); } catch {}
        setTermLines(prev => [...prev, { kind: 'err', text: (data?.error ?? `Command failed (HTTP ${r.status})`) + '\n' }]);
        return;
      }
      const reader = r.body?.getReader();
      if (!reader) {
        setTermLines(prev => [...prev, { kind: 'err', text: 'The terminal response could not be read.\n' }]);
        return;
      }
      const dec = new TextDecoder();
      let buf = '';
      const handleLine = (line: string) => {
        if (!line.trim()) return;
        let msg: any;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.type === 'chunk') {
          const text = typeof msg.text === 'string' ? msg.text : '';
          if (!text) return;
          const kind = msg.stream === 'err' ? 'err' : 'out';
          setTermLines(prev => {
            const next = [...prev];
            const last = next[next.length - 1];
            if (last && last.kind === kind) { next[next.length - 1] = { ...last, text: last.text + text }; return next; }
            return [...next, { kind, text }];
          });
        } else if (msg.type === 'done') {
          if (typeof msg.cwd === 'string') setTermCwd(msg.cwd);
          const add: { kind: 'cmd' | 'out' | 'err' | 'sys'; text: string }[] = [];
          if (msg.timedOut) add.push({ kind: 'sys', text: '[Stopped: command time limit of 60 s reached]\n' });
          else if (msg.stopped) add.push({ kind: 'sys', text: '[Stopped by user]\n' });
          else if (msg.overflow) add.push({ kind: 'sys', text: '[Stopped: output limit of 1 MB reached]\n' });
          else if (msg.exitCode !== 0 && msg.exitCode !== null && !msg.stderr) add.push({ kind: 'sys', text: `[Exit code ${msg.exitCode}]\n` });
          if (add.length) setTermLines(prev => [...prev, ...add]);
        } else if (msg.type === 'error') {
          setTermLines(prev => [...prev, { kind: 'err', text: String(msg.error ?? 'Command failed') + '\n' }]);
        }
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          handleLine(line);
        }
      }
      buf += dec.decode();
      if (buf) handleLine(buf);
    } catch {
      if (termIdRef.current === id) {
        setTermLines(prev => [...prev, { kind: 'err', text: 'Cannot reach the UNCODE engine. Make sure the app is still running and reload the page.\n' }]);
      }
    } finally {
      if (termIdRef.current === id) { termIdRef.current = null; setTermRunning(false); }
    }
  }

  async function stopTerm() {
    if (termIdRef.current) await post('/api/term/stop', { id: termIdRef.current });
  }

  function openTerminal() {
    setDock('terminal');
    setTimeout(() => termInputRef.current?.focus(), 0);
  }

  function onTermKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const h = historyRef.current;
      if (!h.length) return;
      historyPos.current = historyPos.current < 0 ? h.length - 1 : Math.max(0, historyPos.current - 1);
      setTermInput(h[historyPos.current] ?? '');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const h = historyRef.current;
      if (historyPos.current < 0) return;
      historyPos.current = Math.min(h.length, historyPos.current + 1);
      setTermInput(historyPos.current >= h.length ? '' : h[historyPos.current] ?? '');
    }
  }

  const busy = running || dbgId !== null;
  const lineBps = useMemo(() => [...(bps[lang] ?? [])].sort((a, b) => a - b), [bps, lang]);
  const frame = dbgStop && dbgStop.stack.length ? dbgStop.stack[Math.min(selectedFrame, dbgStop.stack.length - 1)] : null;
  const watchValue = (name: string) => dbgStop?.watches.find(w => w.name === name)?.value ?? '—';

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <header className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900 px-2 py-1.5 sm:px-4 sm:py-2">
        <span className="font-mono text-sm font-bold tracking-[0.2em] text-sky-400">UNCODE</span>
        <select aria-label="Language" value={lang} onChange={e => switchLang(e.target.value as Lang)} className={`${inputCls} py-1.5 text-sm`}>
          {LANGS.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
        </select>
        <span className="font-mono text-xs text-slate-400">{info.file}</span>
        <span className="hidden truncate text-xs text-slate-500 sm:inline" title={tool?.version || toolError || undefined}>
          {tool ? (tool.available ? `${tool.version || 'ready'} · debugger: ${info.debugger}` : tool.detail) : (toolError || 'checking tools…')}
        </span>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5 sm:gap-2">
          <label className="flex items-center gap-1 text-xs text-slate-400" title="Pause on the first line when debugging starts">
            <input type="checkbox" checked={stopOnEntry} onChange={e => setStopOnEntry(e.target.checked)} disabled={!!dbgId} />
            Stop on entry
          </label>
          <button type="button" className={btnGo} onClick={run} disabled={busy || (tool !== null && !tool.available)} title="Run the program (Ctrl+Enter)">
            {running ? 'Running…' : '▶ Run'}
          </button>
          <button type="button" className={btnPrimary} onClick={startDebug} disabled={busy || (tool !== null && !tool.available)} title="Start debugging">
            {'\u{1F41E}'} Debug
          </button>
          <button type="button" className={btnNeutral} onClick={openTerminal} title="Open the terminal">
            Terminal
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            <CodeEditor
              language={info.monaco}
              path={info.file}
              keepCurrentModel
              theme="vs-dark"
              value={code[lang]}
              onChange={v => setCode(prev => ({ ...prev, [lang]: v }))}
              onMount={onEditorMount}
              options={{ glyphMargin: true, fontSize: 14, lineNumbersMinChars: 3 }}
            />
          </div>

          <section className="flex h-[42%] min-h-[150px] flex-col border-t border-slate-800 sm:min-h-[190px]">
            <div className="flex items-center gap-1 border-b border-slate-800 bg-slate-900 px-2 py-1">
              <button type="button" onClick={() => setDock('output')} className={`rounded px-2 py-1 text-xs font-medium ${dock === 'output' ? 'bg-slate-800 text-sky-300' : 'text-slate-400 hover:text-slate-200'}`}>
                Output
              </button>
              <button type="button" onClick={() => setDock('terminal')} className={`rounded px-2 py-1 text-xs font-medium ${dock === 'terminal' ? 'bg-slate-800 text-sky-300' : 'text-slate-400 hover:text-slate-200'}`}>
                Terminal
              </button>
              <span className="ml-auto text-[11px] text-slate-500">
                {info.label} · {info.file}{dbgId ? ` · debugging (${info.debugger})` : ''}
              </span>
            </div>

            {dock === 'output' ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex items-start gap-2 border-b border-slate-800 px-3 py-1.5">
                  <label htmlFor="stdin" className="pt-1.5 font-mono text-[11px] uppercase tracking-wide text-slate-500">Stdin</label>
                  <textarea
                    id="stdin"
                    value={stdin}
                    onChange={e => setStdin(e.target.value)}
                    rows={2}
                    spellCheck={false}
                    placeholder="Text sent to the program's standard input (e.g. 7)"
                    className="min-h-[36px] flex-1 resize-y rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100 placeholder:text-slate-600"
                  />
                  {(running || dbgId) && (
                    <button type="button" className={btnDanger} onClick={() => { void stopRun(); void stopDebug(); }}>
                      ■ Stop
                    </button>
                  )}
                </div>
                <div ref={outRef} role="log" aria-label="Program output" className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words bg-slate-950 px-3 py-2 font-mono text-[13px] leading-5">
                  {output.length === 0 && (
                    <span className="font-sans text-xs text-slate-500">
                      Press Run to execute {info.file} with the built-in {info.label} toolchain, or Debug to set breakpoints by clicking in the gutter next to a line number.
                    </span>
                  )}
                  {output.map((l, i) => l.kind === 'out'
                    ? <span key={i}>{l.text}</span>
                    : l.kind === 'err'
                      ? <span key={i} className="text-rose-400">{l.text}</span>
                      : <div key={i} className={l.kind === 'ok' ? 'text-emerald-400' : l.kind === 'bad' ? 'text-rose-400' : 'text-slate-400'}>{l.text}</div>)}
                </div>
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="border-b border-slate-800 bg-amber-500/5 px-3 py-1 text-[11px] text-amber-300/80">
                  Commands run on this computer with your own user account (not sandboxed). Interactive prompts are not supported; run one command at a time.
                </div>
                <div ref={termRef} role="log" aria-label="Terminal output" className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words bg-slate-950 px-3 py-2 font-mono text-[13px] leading-5">
                  {termLines.length === 0 && (
                    <span className="font-sans text-xs text-slate-500">
                      Type a command below and press Enter. Try <span className="font-mono">gcc --version</span>, <span className="font-mono">python --version</span>, <span className="font-mono">java -version</span> or <span className="font-mono">dir</span>. Use <span className="font-mono">cd</span> to change folder.
                    </span>
                  )}
                  {termLines.map((l, i) => l.kind === 'cmd'
                    ? <div key={i} className="text-sky-300">{l.text}</div>
                    : l.kind === 'err'
                      ? <span key={i} className="text-rose-400">{l.text}</span>
                      : l.kind === 'sys'
                        ? <div key={i} className="text-slate-400">{l.text}</div>
                        : <span key={i}>{l.text}</span>)}
                </div>
                <form className="flex items-center gap-1.5 border-t border-slate-800 px-3 py-1.5" onSubmit={e => { e.preventDefault(); void execTerm(); }}>
                  <span className="max-w-[100px] truncate font-mono text-xs text-emerald-400 sm:max-w-[220px]" title={termCwd}>{termCwd ? `PS ${termCwd}>` : 'PS>'}</span>
                  <input
                    ref={termInputRef}
                    aria-label="Terminal command"
                    value={termInput}
                    onChange={e => setTermInput(e.target.value)}
                    onKeyDown={onTermKey}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder={termRunning ? 'Command running…' : 'Type a command and press Enter'}
                    className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100 placeholder:text-slate-600"
                  />
                  <button type="submit" className={btnNeutral} disabled={termRunning || !termInput.trim()}>Run</button>
                  {termRunning && <button type="button" className={btnDanger} onClick={() => void stopTerm()}>Stop</button>}
                  <button type="button" className={btnNeutral} onClick={() => setTermLines([])}>Clear</button>
                </form>
              </div>
            )}
          </section>
        </main>

        {dbgId && (
          <aside className="flex h-[45%] w-full shrink-0 flex-col border-t border-slate-800 bg-slate-900 md:h-auto md:w-[340px] md:max-w-[45vw] md:border-l md:border-t-0">
            <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-300">Debugger</span>
              <span className="truncate text-xs text-slate-400" role="status">
                {dbgPaused ? (dbgStop?.reason === 'entry' ? 'Paused at entry' : dbgStop?.reason === 'breakpoint' ? 'Paused at breakpoint' : dbgStop?.reason === 'step' ? 'Paused (step)' : dbgStop?.reason?.startsWith('exception') ? dbgStop.reason : `Paused (${dbgStop?.reason ?? 'stop'})`) : 'Running…'}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5 border-b border-slate-800 px-3 py-2">
              <button type="button" className={btnPrimary} onClick={() => void debugCmd('continue')} disabled={!dbgPaused}>▶ Continue</button>
              <button type="button" className={btnNeutral} onClick={() => void debugCmd('next')} disabled={!dbgPaused} title="Step over">Step over</button>
              <button type="button" className={btnNeutral} onClick={() => void debugCmd('step')} disabled={!dbgPaused} title="Step into">Step into</button>
              <button type="button" className={btnNeutral} onClick={() => void debugCmd('out')} disabled={!dbgPaused} title="Step out">Step out</button>
              <button type="button" className={btnDanger} onClick={() => void stopDebug()}>■ Stop</button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
              <div className="mb-3">
                <p className="mb-1.5 text-[11px] leading-4 text-slate-500">Click in the gutter beside a line number to add or remove a breakpoint.</p>
                {lineBps.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {lineBps.map(n => (
                      <button key={n} type="button" onClick={() => toggleBp(n)} title={`Remove breakpoint on line ${n}`} className="rounded border border-rose-500/40 bg-rose-500/10 px-1.5 py-0.5 font-mono text-[11px] text-rose-300 hover:bg-rose-500/20">
                        ● line {n} ×
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="mb-3">
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Call stack</div>
                {frame ? (
                  <div className="space-y-0.5">
                    {dbgStop!.stack.map((f, i) => (
                      <button key={i} type="button" onClick={() => setSelectedFrame(i)} className={`block w-full truncate rounded px-1.5 py-0.5 text-left font-mono text-xs ${i === selectedFrame ? 'bg-sky-500/15 text-sky-300' : 'text-slate-300 hover:bg-slate-800'}`}>
                        {f.name} <span className="text-slate-500">{f.file}:{f.line}</span>
                      </button>
                    ))}
                  </div>
                ) : <div className="text-xs text-slate-500">Not paused</div>}
              </div>

              <div className="mb-3">
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Variables{frame ? ` · ${frame.name}` : ''}</div>
                {frame && frame.vars.length ? (
                  <div className="rounded border border-slate-800 bg-slate-950 px-1.5 py-1">
                    {frame.vars.map((v, i) => <VarTree key={`${frame.name}-${selectedFrame}-${v.name}-${i}`} v={v} />)}
                  </div>
                ) : <div className="text-xs text-slate-500">{frame ? 'No variables in this frame' : 'Pause at a breakpoint to inspect variables'}</div>}
              </div>

              <div className="mb-3">
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Watches</div>
                <form className="mb-1.5 flex gap-1" onSubmit={e => { e.preventDefault(); addWatch(); }}>
                  <input aria-label="Watch expression" value={watchInput} onChange={e => setWatchInput(e.target.value)} placeholder="e.g. sum + 1" spellCheck={false} className={`${inputCls} min-w-0 flex-1`} />
                  <button type="submit" className={btnNeutral} disabled={!watchInput.trim()}>Add</button>
                </form>
                {watches.length === 0 ? <div className="text-xs text-slate-500">No watches yet</div> : (
                  <div className="space-y-1">
                    {watches.map(w => (
                      <div key={w} className="flex items-start gap-1 rounded border border-slate-800 bg-slate-950 px-1.5 py-1 font-mono text-xs">
                        <span className="text-sky-300">{w}</span>
                        <span className="text-slate-500">=</span>
                        <span className="min-w-0 flex-1 break-all text-amber-200">{watchValue(w)}</span>
                        <button type="button" aria-label={`Remove watch ${w}`} onClick={() => removeWatch(w)} className="text-slate-500 hover:text-rose-400">×</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
