import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, writeFile, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { paths, isLang, childEnv, entryFile, mainClass, ensureJavaDbg, type Lang } from './tools.ts';
import { killTree, removeDir } from './run.ts';

const MAX_CODE = 200_000;
const MAX_STDIN = 100_000;
const MAX_WATCHES = 10;
const MAX_POINTS = 100;
const MAX_OUTPUT = 2_000_000;
const MAX_SESSION_MS = 10 * 60_000;

type Kind = 'gdb' | 'bdb' | 'jdi' | 'node';
type Point = { file: string; line: number; condition: string; temporary: boolean };
type Config = { points: Point[]; watches: string[]; stopOnEntry: boolean };
type Session = {
  id: string;
  kind: Kind;
  language: Lang;
  dir: string;
  p: ChildProcessWithoutNullStreams;
  events: any[];
  done: boolean;
  started: number;
  encode: (cmd: string, cfg: Config) => string;
  write: (cmd: string, cfg: Config) => void;
};

const sessions = new Map<string, Session>();

function activeSession(): Session | undefined {
  for (const s of sessions.values()) if (!s.done) return s;
  return undefined;
}

function cleanConfig(b: any, language: Lang): [string | null, Config | null] {
  const file = entryFile[language];
  const points: Point[] = [];
  const seen = new Set<number>();
  if (b.breakpoints !== undefined && !Array.isArray(b.breakpoints)) return ['Breakpoints must be a list of line numbers', null];
  for (const n of Array.isArray(b.breakpoints) ? b.breakpoints : []) {
    if (!Number.isInteger(n) || n < 1 || n > 100_000) continue;
    if (seen.has(n)) continue;
    seen.add(n);
    if (points.length >= MAX_POINTS) break;
    points.push({ file, line: n, condition: '', temporary: false });
  }
  if (b.watches !== undefined && !Array.isArray(b.watches)) return ['Watch expressions must be a list', null];
  const watches: string[] = [];
  for (const w of Array.isArray(b.watches) ? b.watches : []) {
    if (typeof w !== 'string') return ['Watch expressions must be text', null];
    const t = w.trim();
    if (!t) continue;
    if (t.length > 200 || /[\x00-\x1f\x7f]/.test(t)) return ['Watch expressions must be at most 200 characters and single-line', null];
    if (!watches.includes(t)) watches.push(t);
    if (watches.length > MAX_WATCHES) return [`At most ${MAX_WATCHES} watch expressions are allowed`, null];
  }
  const stopOnEntry = b.stopOnEntry === true;
  return [null, { points, watches, stopOnEntry }];
}

const encodeJSON = (cmd: string, cfg: Config) => JSON.stringify({ cmd, ...cfg, exceptionPause: 'uncaught' }) + '\n';
const encodeJDI = (cmd: string, cfg: Config) => [
  cmd,
  cfg.points.map(p => `${p.file}:${p.line}`).join(';'),
  cfg.watches.join('\x1f'),
  '',
  cfg.stopOnEntry ? '1' : '',
].join('\t') + '\n';

function fail(dir: string, code: number, error: string): [number, { error: string }] {
  if (dir) void removeDir(dir);
  return [code, { error }];
}

async function start(b: any): Promise<[number, unknown]> {
  if (!b || typeof b !== 'object') return [400, { error: 'Invalid request' }];
  if (!isLang(b.language)) return [400, { error: 'Language must be one of: c, python, java, javascript' }];
  if (typeof b.code !== 'string') return [400, { error: 'Code must be a string' }];
  if (b.code.length > MAX_CODE) return [400, { error: 'Code is too large (limit 200 KB)' }];
  if (b.stdin !== undefined && (typeof b.stdin !== 'string' || b.stdin.length > MAX_STDIN)) return [400, { error: 'Standard input must be text up to 100 KB' }];
  const language = b.language as Lang;
  const [problem, cfg] = cleanConfig(b, language);
  if (problem || !cfg) return [400, { error: problem ?? 'Invalid debug configuration' }];
  const running = activeSession();
  if (running) {
    // A previous session may still be shutting down right after Stop; give it a moment.
    const until = Date.now() + 1500;
    while (activeSession() && Date.now() < until) await new Promise(r => setTimeout(r, 50));
    if (activeSession()) return [409, { error: 'A debug session is already running. Stop it before starting another.' }];
  }

  const kind: Kind = language === 'c' ? 'gdb' : language === 'python' ? 'bdb' : language === 'java' ? 'jdi' : 'node';
  let dir = '';
  try {
    dir = await mkdtemp(join(tmpdir(), 'uncode-dbg-'));
    const file = entryFile[language];
    await writeFile(join(dir, file), b.code);
    await writeFile(join(dir, 'stdin.txt'), b.stdin ?? '');

    let command: string;
    let args: string[];
    let env = childEnv();
    const cwd = dir;

    if (kind === 'gdb') {
      const exe = process.platform === 'win32' ? 'main.exe' : 'main';
      const built = await compile(paths.gcc, ['-g', '-O0', file, '-o', exe], dir);
      if (built) return fail(dir, 400, `Compile failed:\n${built}`);
      await copyFile(join(paths.drivers, 'gdbdrv.py'), join(dir, '_gdbdrv.py'));
      command = paths.gdb;
      args = ['-q', '-nx', '--batch', '-x', '_gdbdrv.py', join(dir, exe)];
      env = childEnv({ gdb: true });
    } else if (kind === 'bdb') {
      await copyFile(join(paths.drivers, 'pydbg.py'), join(dir, '_pydbg.py'));
      command = paths.python;
      args = ['-u', '-B', '_pydbg.py', file];
    } else if (kind === 'node') {
      await copyFile(join(paths.drivers, 'jsdbg.mjs'), join(dir, '_jsdbg.mjs'));
      command = paths.node;
      args = ['_jsdbg.mjs', file];
    } else {
      const jdi = ensureJavaDbg();
      if (!jdi.ok) return fail(dir, 500, `Java debugger unavailable: ${jdi.detail}`);
      const built = await compile(paths.javac, ['-g', '-d', 'out', file], dir);
      if (built) return fail(dir, 400, `Compile failed:\n${built}`);
      command = paths.java;
      args = ['-Xmx128m', '-XX:+UseSerialGC', '-XX:ActiveProcessorCount=1', '-cp', paths.javaDbg, 'JavaDbg', mainClass, 'out'];
    }

    const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    const id = randomUUID();
    const encode = kind === 'jdi' ? encodeJDI : encodeJSON;
    const s: Session = {
      id, kind, language, dir, p: child, events: [], done: false, started: Date.now(), encode,
      write(cmd, c) { try { if (!s.done) child.stdin.write(encode(cmd, c)); } catch {} },
    };
    sessions.set(id, s);
    let buffer = '', bytes = 0;
    const output = (event: string, text: string) => { if (text) s.events.push({ event, text }); };
    const stop = () => { if (!s.done) killTree(child.pid); };
    const limit = (d: Buffer) => { if ((bytes += d.length) > MAX_OUTPUT) stop(); };
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      limit(Buffer.from(d));
      buffer += d;
      for (;;) {
        const mark = buffer.indexOf('\x1e');
        if (mark < 0) { output('stdout', buffer); buffer = ''; return; }
        output('stdout', buffer.slice(0, mark));
        const end = buffer.indexOf('\n', mark);
        if (end < 0) { buffer = buffer.slice(mark); return; }
        try { s.events.push(JSON.parse(buffer.slice(mark + 1, end))); } catch {}
        buffer = buffer.slice(end + 1);
      }
    });
    child.stderr.on('data', (d: Buffer) => { limit(d); output('stderr', d.toString('utf8')); });
    child.stdin.on('error', () => {});
    const maxTimer = setTimeout(stop, MAX_SESSION_MS);
    maxTimer.unref();
    const end = () => {
      if (s.done) return;
      s.done = true;
      clearTimeout(maxTimer);
      if (buffer) { output('stdout', buffer); buffer = ''; }
      s.events.push({ event: 'closed' });
      removeDir(dir);
      setTimeout(() => sessions.delete(id), 60_000).unref();
    };
    child.on('close', end);
    child.on('error', (e) => { output('stderr', e.message); end(); });
    s.write('start', cfg);
    return [200, { id }];
  } catch (e: any) {
    return fail(dir, 500, String(e?.message ?? e));
  }
}

function compile(bin: string, args: string[], cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    const c = spawn(bin, args, { cwd, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    c.stdout.on('data', d => { out += d; });
    c.stderr.on('data', d => { out += d; });
    c.on('error', e => resolve(e.message));
    c.on('close', (code) => resolve(code === 0 ? null : out.trim().slice(0, 2000) || `exited with code ${code}`));
  });
}

export async function debug(action: string, b: any): Promise<[number, unknown]> {
  if (action === 'start') return start(b);
  const s = b && typeof b.id === 'string' ? sessions.get(b.id) : undefined;
  if (!s) return [404, { error: 'Debug session not found' }];
  if (action === 'poll') return [200, { events: s.events.slice(Math.max(0, Number(b.after) || 0)), done: s.done }];
  if (action === 'stop') {
    if (!s.done) killTree(s.p.pid);
    return [200, {}];
  }
  if (action === 'cmd') {
    if (s.done) return [200, {}];
    if (!['continue', 'step', 'next', 'out', 'evaluate'].includes(b.cmd)) return [400, { error: 'Invalid debug command' }];
    const [problem, cfg] = cleanConfig(b, s.language);
    if (problem || !cfg) return [400, { error: problem ?? 'Invalid debug configuration' }];
    s.write(b.cmd, cfg);
    return [200, {}];
  }
  return [400, { error: 'Unknown debug action' }];
}

export function stopAllDebug() {
  for (const s of sessions.values()) if (!s.done) killTree(s.p.pid);
}
