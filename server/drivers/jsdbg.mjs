// Node.js debug driver for UNCODE. Runs in the program's working directory (cwd = workdir).
// Spawns the user program with --inspect-brk bound to 127.0.0.1, drives it through the V8
// Inspector Protocol (CDP) and reports events on stdout as "\x1e<json>\n" lines. Raw program
// output is forwarded to stdout/stderr unchanged.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createReadStream, realpathSync, writeSync } from 'node:fs';
import { join, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.cwd();
const PORT = 9229;
const entry = process.argv[2];
const realOrSelf = (p) => { try { return realpathSync.native(p); } catch { return p; } };
const ROOT_REAL = realOrSelf(ROOT);
const urlRegexForFile = (file) => '/' + file.split('/').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/') + '$';
const fileForUrl = (url) => {
  if (!url.startsWith('file:')) return null;
  let p;
  try { p = fileURLToPath(url); } catch { return null; }
  // The inspector may report the short (8.3) or long form of the path; compare canonical paths.
  const real = realOrSelf(resolve(p));
  const rootPrefix = ROOT_REAL.endsWith(sep) ? ROOT_REAL : ROOT_REAL + sep;
  if (!real.toLowerCase().startsWith(rootPrefix.toLowerCase())) return null;
  const rel = relative(ROOT_REAL, real).split(sep).join('/');
  if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) return null;
  return rel;
};
const sleepCell = new Int32Array(new SharedArrayBuffer(4));
const sleep = (ms) => Atomics.wait(sleepCell, 0, 0, ms);
const write = (fd, text) => {
  const buf = Buffer.isBuffer(text) ? text : Buffer.from(text);
  for (let off = 0; off < buf.length;) {
    try { off += writeSync(fd, buf, off, buf.length - off); }
    catch (e) { if (e && e.code === 'EAGAIN') { sleep(2); continue; } throw e; }
  }
};
const emit = (o) => write(1, '\x1e' + JSON.stringify(o) + '\n');
const out = (d) => { if (d && d.length) write(1, d); };

let cfg = { breakpoints: {}, watches: [], exceptionPause: 'uncaught', stopOnEntry: false };
let cdp = null, phase = 'starting', started = false, pausing = false, lastCmd = '', currentReason = 'breakpoint', entryPaused = false;
let pausedParams = null, topId = null, bpIds = [], bpMeta = new Map(), firedTemp = new Set(), defaultCtx;
const scripts = new Map();
let chain = Promise.resolve();
const enqueue = (fn) => { chain = chain.then(fn).catch(e => emit({ event: 'message', text: String(e?.message ?? e) })); return chain; };

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', ev => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id !== undefined) {
        const p = this.pending.get(m.id); this.pending.delete(m.id);
        if (m.error) p?.reject(new Error(m.error.message)); else p?.resolve(m.result);
      } else if (m.method) onEvent(m.method, m.params || {});
    });
    ws.addEventListener('close', () => {
      for (const p of this.pending.values()) p.reject(new Error('Inspector connection closed'));
      this.pending.clear();
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState !== 1) return reject(new Error('Inspector connection closed'));
      const id = ++this.id; this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

function varOf(name, ro, scope, depth) {
  return (async () => {
    const type = ro.subtype === 'array' ? 'array' : ro.subtype === 'null' ? 'null' : (ro.subtype || ro.type);
    const res = { name, type, scope, value: '' };
    let value;
    if (ro.type === 'string') value = ro.value !== undefined ? JSON.stringify(ro.value) : (ro.description ?? '""');
    else if (ro.type === 'undefined') value = 'undefined';
    else if (ro.type === 'object' && ro.subtype === 'null') value = 'null';
    else value = ro.description !== undefined ? String(ro.description) : ro.value !== undefined ? String(ro.value) : ro.type;
    res.value = value.split('\n')[0].slice(0, 200);
    const plain = ro.type === 'object' && !['null', 'regexp', 'date', 'error', 'promise', 'map', 'set', 'weakmap', 'weakset', 'proxy'].includes(ro.subtype);
    if (depth > 0 && ro.objectId && (plain || ro.subtype === 'array')) {
      try {
        const props = (await cdp.send('Runtime.getProperties', { objectId: ro.objectId, ownProperties: true })).result || [];
        const kids = [];
        for (const pr of props) {
          if (kids.length >= 50) break;
          if (!pr.value || pr.name === '__proto__' || (ro.subtype === 'array' && pr.name === 'length')) continue;
          kids.push(await varOf(pr.name, pr.value, scope, depth - 1));
        }
        if (kids.length) res.children = kids;
      } catch {}
    }
    return res;
  })();
}

async function snapshot(p, reason) {
  const frames = [];
  topId = null;
  for (const f of p.callFrames || []) {
    if (frames.length >= 50) break;
    const url = scripts.get(String(f.location?.scriptId)) || '';
    const file = fileForUrl(url);
    if (!file) continue;
    if (!topId) topId = f.callFrameId;
    const vars = [];
    for (const sc of f.scopeChain || []) {
      if (!['local', 'closure', 'block', 'catch', 'script', 'module'].includes(sc.type)) continue;
      if (vars.length >= 100 || !sc.object?.objectId) continue;
      const label = sc.type === 'script' || sc.type === 'module' ? 'global' : sc.type === 'closure' ? 'closure' : 'local';
      let props;
      try { props = (await cdp.send('Runtime.getProperties', { objectId: sc.object.objectId, ownProperties: true, generatePreview: false })).result || []; } catch { continue; }
      for (const pr of props) {
        if (vars.length >= 100) break;
        if (!pr.value || pr.name === '__proto__') continue;
        if (label === 'local' && !f.functionName && /^(exports|require|module|__filename|__dirname)$/.test(pr.name)) continue;
        vars.push(await varOf(pr.name, pr.value, label, 2));
      }
    }
    if (topId === f.callFrameId && vars.length < 100) {
      try {
        const r = await cdp.send('Debugger.evaluateOnCallFrame', { callFrameId: topId, expression: 'this', silent: true });
        const t = r.result;
        if (t && t.type !== 'undefined' && t.subtype !== 'null' && t.className !== 'global' && t.description !== 'global') vars.unshift(await varOf('this', t, 'local', 1));
      } catch {}
    }
    frames.push({ name: f.functionName || '<anonymous>', file, line: (f.location?.lineNumber ?? 0) + 1, vars });
  }
  // Promise / async continuations: V8 reports the async "creation" stack separately when async stack tracking is on.
  for (let st = p.asyncStackTrace, guard = 0; st && guard < 20; guard++, st = st.parent) {
    for (const f of st.callFrames || []) {
      if (frames.length >= 60) break;
      const url = f.url || scripts.get(String(f.scriptId)) || '';
      const file = fileForUrl(url);
      if (!file) continue;
      frames.push({ name: f.functionName || '<anonymous>', file, line: (f.location?.lineNumber ?? f.lineNumber ?? 0) + 1, vars: [], async: true, asyncLabel: st.description || 'async' });
    }
  }
  const watches = [];
  for (const w of cfg.watches) {
    if (!topId) { watches.push({ name: w, value: 'Not paused in user code' }); continue; }
    try {
      const r = await cdp.send('Debugger.evaluateOnCallFrame', { callFrameId: topId, expression: w, silent: true, generatePreview: false });
      if (r.exceptionDetails) {
        const ex = r.exceptionDetails.exception;
        const text = (ex && (ex.description || ex.value)) || r.exceptionDetails.text || 'error';
        watches.push({ name: w, value: String(text).split('\n')[0].slice(0, 200) });
      } else if (r.result) watches.push(await varOf(w, r.result, 'watch', 2));
    } catch (e) { watches.push({ name: w, value: 'Cannot evaluate: ' + (e?.message ?? e) }); }
  }
  return { event: 'stopped', reason, stack: frames, watches };
}

function mapReason(p) {
  if (p.reason === 'exception' || p.reason === 'promiseRejection') {
    const d = p.data || {};
    let text = d.description ?? d.value ?? d.type ?? 'exception';
    if (typeof text !== 'string') text = JSON.stringify(text);
    return 'exception: ' + text.split('\n')[0].slice(0, 180);
  }
  if (p.hitBreakpoints && p.hitBreakpoints.length) { pausing = false; return 'breakpoint'; }
  if (pausing) { pausing = false; return 'paused'; }
  if (p.reason === 'debugCommand') return 'paused';
  if (p.reason === 'step' || ['step', 'next', 'out'].includes(lastCmd)) return 'step';
  return p.reason === 'other' ? 'breakpoint' : String(p.reason || 'paused');
}

async function onPaused(p) {
  if (!started && phase === 'starting') {
    started = true; phase = 'running';
    // --inspect-brk pauses before the first statement; resume so we only stop on real breakpoints/exceptions.
    // A breakpoint on the first statement makes the start pause report 'ambiguous' with the hit breakpoint.
    if (p.reason !== 'exception' && p.reason !== 'promiseRejection' && !(p.hitBreakpoints && p.hitBreakpoints.length)) {
      if (cfg.stopOnEntry) {
        // Stop-on-entry keeps the initial break-on-start pause and reports it as 'entry'.
        entryPaused = true;
      } else {
        try { await cdp.send('Debugger.resume'); } catch {}
        // A Pause request can arrive before the initial break-on-start is handled.
        if (pausing) { try { await cdp.send('Debugger.pause'); } catch {} }
        return;
      }
    }
  }
  started = true;
  phase = 'paused';
  pausedParams = p;
  currentReason = mapReason(p);
  if (entryPaused) { entryPaused = false; currentReason = 'entry'; }
  // Temporary breakpoints: remove them after the first hit (V8 has no temporary flag of its own).
  if (Array.isArray(p.hitBreakpoints) && p.hitBreakpoints.length) {
    const hitIds = new Set(p.hitBreakpoints);
    for (const id of [...bpMeta.keys()]) {
      if (!hitIds.has(id)) continue;
      const meta = bpMeta.get(id);
      // Only temporary breakpoints are dropped on hit; normal ones stay armed and must stay tracked so configure() can remove them.
      if (!meta.temporary) continue;
      bpMeta.delete(id);
      bpIds = bpIds.filter(x => x !== id);
      firedTemp.add(`${meta.file}:${meta.line}`);
      try { await cdp.send('Debugger.removeBreakpoint', { breakpointId: id }); } catch {}
    }
  }
  const ev = await snapshot(p, currentReason);
  if (phase === 'paused' && pausedParams === p) emit(ev);
}

async function configure(c) {
  if (Array.isArray(c.watches)) cfg.watches = c.watches.filter(w => typeof w === 'string' && w.length <= 200).slice(0, 10);
  if (['all', 'uncaught', 'none'].includes(c.exceptionPause)) cfg.exceptionPause = c.exceptionPause;
  if (typeof c.stopOnEntry === 'boolean') cfg.stopOnEntry = c.stopOnEntry;
  if (Array.isArray(c.points) || (c.breakpoints && typeof c.breakpoints === 'object')) {
    const points = Array.isArray(c.points) ? c.points
      : Object.entries(c.breakpoints || {}).flatMap(([file, lines]) => (Array.isArray(lines) ? lines : []).map(n => ({ file, line: n })));
    for (const id of bpIds) { try { await cdp.send('Debugger.removeBreakpoint', { breakpointId: id }); } catch {} }
    bpIds = [];
    bpMeta.clear();
    const tempKeys = new Set(points.filter(p => p.temporary).map(p => `${p.file}:${p.line}`));
    for (const key of [...firedTemp]) if (!tempKeys.has(key)) firedTemp.delete(key);
    const seen = new Set();
    for (const p of points) {
      if (typeof p?.file !== 'string' || !Number.isInteger(p.line) || p.line < 1) continue;
      const key = `${p.file}:${p.line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (p.temporary && firedTemp.has(key)) continue;
      const condition = typeof p.condition === 'string' && p.condition.trim() ? p.condition.trim() : undefined;
      try {
        const params = { urlRegex: urlRegexForFile(p.file), lineNumber: p.line - 1, columnNumber: 0 };
        if (condition) params.condition = condition;
        const r = await cdp.send('Debugger.setBreakpointByUrl', params);
        if (r.breakpointId) {
          bpIds.push(r.breakpointId);
          bpMeta.set(r.breakpointId, { file: p.file, line: p.line, temporary: !!p.temporary, condition: condition || '' });
        }
      } catch (e) { emit({ event: 'message', text: `Breakpoint ${p.file}:${p.line}: ${e.message}` }); }
    }
  }
  try { await cdp.send('Debugger.setPauseOnExceptions', { state: cfg.exceptionPause }); } catch {}
}

async function command(line) {
  let c; try { c = JSON.parse(line); } catch { return; }
  await configure(c);
  const cmd = c.cmd;
  if (cmd === 'start') return;
  if (cmd === 'evaluate') {
    if (phase === 'paused' && pausedParams) { const ev = await snapshot(pausedParams, currentReason); if (phase === 'paused') emit(ev); }
    return;
  }
  if (cmd === 'pause') {
    if (phase === 'paused' && pausedParams) { const ev = await snapshot(pausedParams, currentReason); if (phase === 'paused') emit(ev); return; }
    pausing = true;
    if (phase === 'running') { try { await cdp.send('Debugger.pause'); } catch {} }
    return;
  }
  if (!['continue', 'step', 'next', 'out'].includes(cmd)) { emit({ event: 'message', text: 'Unknown command: ' + cmd }); return; }
  if (phase !== 'paused') return;
  lastCmd = cmd;
  phase = 'running';
  pausedParams = null;
  try { await cdp.send({ continue: 'Debugger.resume', step: 'Debugger.stepInto', next: 'Debugger.stepOver', out: 'Debugger.stepOut' }[cmd]); }
  catch (e) { emit({ event: 'message', text: String(e?.message ?? e) }); }
}

function onEvent(method, params) {
  if (method === 'Debugger.scriptParsed') scripts.set(String(params.scriptId), params.url || '');
  else if (method === 'Runtime.executionContextCreated') { if (params.context?.auxData?.isDefault) defaultCtx = params.context.id; }
  else if (method === 'Runtime.executionContextDestroyed') {
    if (defaultCtx === undefined || params.executionContextId === defaultCtx) finish();
  } else if (method === 'Debugger.paused') enqueue(() => onPaused(params));
}

// Detaching the inspector lets Node exit; it must not suppress the exit event that finishSession reports.
let detached = false;
function finish() {
  phase = 'ended';
  // Node keeps the process alive until the inspector session disconnects.
  if (!detached) { detached = true; try { cdp?.ws?.close(); } catch {} }
}

const SIGNALS = { SIGINT: 2, SIGILL: 4, SIGABRT: 6, SIGFPE: 8, SIGKILL: 9, SIGSEGV: 11, SIGTERM: 15 };

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = rl[Symbol.asyncIterator]();
const first = await lines.next();
if (first.done) process.exit(0);
try {
  const c = JSON.parse(first.value);
  if (Array.isArray(c.watches)) cfg.watches = c.watches;
  if (['all', 'uncaught', 'none'].includes(c.exceptionPause)) cfg.exceptionPause = c.exceptionPause;
  if (typeof c.stopOnEntry === 'boolean') cfg.stopOnEntry = c.stopOnEntry;
  if (Array.isArray(c.points)) cfg.points = c.points;
  else if (c.breakpoints && typeof c.breakpoints === 'object') cfg.breakpoints = c.breakpoints;
} catch { process.exit(2); }

const child = spawn(process.execPath, [`--inspect-brk=127.0.0.1:${PORT}`, entry], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
child.stdout.on('data', d => out(d));
let errBuf = '';
const noise = /^(Debugger listening on ws:\/\/127\.0\.0\.1:\d+\/\S*|For help, see: https:\/\/nodejs\.org\/.*|Debugger attached\.?|Waiting for the debugger to disconnect\.\.\.)$/;
const err = (s) => { if (s) write(2, s); };
const errLine = (line) => { if (!noise.test(line.trim())) err(line); };
child.stderr.setEncoding('utf8').on('data', (d) => {
  errBuf += d;
  for (;;) {
    const i = errBuf.indexOf('\n');
    if (i < 0) { if (errBuf.length > 8192) { errBuf = ''; } return; }
    errLine(errBuf.slice(0, i + 1)); errBuf = errBuf.slice(i + 1);
  }
});
child.stdin.on('error', () => {});
createReadStream(join(ROOT, 'stdin.txt')).on('error', () => child.stdin.end()).pipe(child.stdin);
// Wait for stdio to drain ('close') so the program's last stderr lines are emitted before the exit event.
let exitInfo = null, exitTimer = null, sessionEnded = false;
const finishSession = () => {
  if (sessionEnded) return;
  const [code, signal] = exitInfo;
  if (errBuf) { errLine(errBuf); errBuf = ''; }
  sessionEnded = true; phase = 'ended';
  try { cdp?.ws?.close(); } catch {}
  const c = code !== null && code !== undefined ? code : (SIGNALS[signal] ?? 1);
  emit({ event: 'exit', code: c });
  setTimeout(() => process.exit(0), 50);
};
child.on('exit', (code, signal) => {
  if (exitInfo) return;
  exitInfo = [code, signal];
  // Fallback in case a grandchild keeps the pipes open after the debugged program exited.
  exitTimer = setTimeout(finishSession, 150);
});
child.on('close', (code, signal) => {
  if (!exitInfo) exitInfo = [code, signal];
  if (exitTimer) clearTimeout(exitTimer);
  finishSession();
});

let wsUrl = null;
for (let i = 0; i < 200 && !wsUrl && child.exitCode === null; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
    const list = await r.json();
    wsUrl = list?.[0]?.webSocketDebuggerUrl || null;
  } catch {}
  if (!wsUrl) await new Promise(r => setTimeout(r, 50));
}
if (!wsUrl) { emit({ event: 'message', text: 'Could not connect to the Node inspector' }); try { child.kill(); } catch {} }

if (wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('Inspector WebSocket failed')), { once: true });
  }).catch(e => emit({ event: 'message', text: String(e.message ?? e) }));
  if (ws.readyState === 1) {
    cdp = new CDP(ws);
    await cdp.send('Runtime.enable');
    await cdp.send('Debugger.enable');
    await cdp.send('Debugger.setAsyncCallStackDepth', { maxDepth: 32 }).catch(() => {});
    await configure(cfg.points ? { points: cfg.points, watches: cfg.watches, exceptionPause: cfg.exceptionPause, stopOnEntry: cfg.stopOnEntry }
      : { breakpoints: cfg.breakpoints, watches: cfg.watches, exceptionPause: cfg.exceptionPause, stopOnEntry: cfg.stopOnEntry });
    await cdp.send('Runtime.runIfWaitingForDebugger');
    emit({ event: 'ready' });
    (async () => { for await (const line of lines) enqueue(() => command(line)); })();
  }
}
