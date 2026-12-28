import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, writeFile, copyFile, rm, chmod, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validate } from './runner.ts';
import { checkOptions, warningFlags } from './languages.ts';
import { goodPath } from './paths.ts';

// Windows can refuse a delete while the container's bind mount is still being released; retry briefly.
const rmDir = (d: string, n = 0): void => {
  rm(d, { recursive: true, force: true }).then(() => {}, () => { if (n < 8) setTimeout(() => rmDir(d, n + 1), 400).unref(); });
};

type Kind = 'gdb' | 'bdb' | 'jdi' | 'node';
type Session = { p: ChildProcessWithoutNullStreams; name: string; kind: Kind; files: string[]; events: any[]; seen: number; done: boolean; exited?: boolean; ready?: boolean; pausing?: boolean; pausingTimer?: NodeJS.Timeout; killing?: NodeJS.Timeout; encode: (cmd: string, o: ReturnType<typeof options>) => string };
const sessions = new Map<string, Session>();
let starting = 0;
const uid = process.getuid?.() || 65534;
const DEBUGGABLE = ['c', 'cpp', 'python', 'java', 'javascript'];
const stop = (s: Session) => {
  if (s.done || s.killing) return;
  // Retry: a Stop can arrive before the container exists.
  const kill = () => { if (!s.done) execFile('docker', ['kill', s.name], () => {}); };
  kill();
  s.killing = setInterval(kill, 500);
};

function options(b: any) {
  const files = new Set<string>((Array.isArray(b.files) ? b.files : []).map((f: any) => (typeof f === 'string' ? f : f?.name)).filter(goodPath));
  const points: { file: string; line: number; condition: string; temporary: boolean }[] = [];
  const seen = new Set<string>();
  const addPoint = (file: unknown, line: unknown, condition: unknown, temporary: unknown) => {
    if (typeof file !== 'string' || !files.has(file) || !Number.isInteger(line) || (line as number) <= 0 || points.length >= 100) return;
    if (condition !== undefined && (typeof condition !== 'string' || condition.length > 200 || /[\x00-\x1f\x7f]/.test(condition))) return;
    const key = `${file}:${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    points.push({ file, line: line as number, condition: typeof condition === 'string' ? condition.trim() : '', temporary: temporary === true });
  };
  if (Array.isArray(b.points)) for (const p of b.points) addPoint(p?.file, p?.line, p?.condition, p?.temporary);
  for (const [f, lines] of Object.entries(b.breakpoints ?? {})) if (Array.isArray(lines)) for (const n of lines) addPoint(f, n, undefined, undefined);
  const breakpoints: Record<string, number[]> = {};
  for (const p of points) (breakpoints[p.file] ??= []).push(p.line);
  const watches = (Array.isArray(b.watches) ? b.watches : []).filter((w: unknown) => typeof w === 'string' && w.length <= 200 && !/[\t\r\n\x1f]/.test(w)).slice(0, 10);
  const watchpoints: { expr: string; type: string }[] = [];
  for (const w of Array.isArray(b.watchpoints) ? b.watchpoints : []) {
    if (!w || typeof w.expr !== 'string' || !w.expr.trim() || w.expr.length > 200 || /[\x00-\x1f\x7f]/.test(w.expr) || watchpoints.length >= 8) continue;
    const type = ['write', 'read', 'access'].includes(w.type) ? w.type : 'write';
    if (!watchpoints.some(x => x.expr === w.expr.trim() && x.type === type)) watchpoints.push({ expr: w.expr.trim(), type });
  }
  const exceptionPause = ['all', 'uncaught', 'none'].includes(b.exceptionPause) ? b.exceptionPause : 'uncaught';
  const thread = typeof b.thread === 'string' && /^\d{1,12}$/.test(b.thread) ? b.thread : '';
  const stopOnEntry = b.stopOnEntry === true;
  return { points, breakpoints, watches, watchpoints, exceptionPause, thread, stopOnEntry };
}

async function start(b: any): Promise<[number, unknown]> {
  const problem = validate(b) ?? (DEBUGGABLE.includes(b.language) ? null : 'Debugging is available for C, C++, Python, Java and JavaScript only');
  if (problem) return [400, { error: problem }];
  if (b.stopOnEntry !== undefined && typeof b.stopOnEntry !== 'boolean') return [400, { error: 'Invalid stop-on-entry setting' }];
  const co = checkOptions(b.language, b.options);
  if (co.error) return [400, { error: co.error }];
  const idleOk = (v: unknown) => Number.isInteger(v) && (v as number) >= 5 && (v as number) <= 600;
  const maxOk = (v: unknown) => Number.isInteger(v) && (v as number) >= 10 && (v as number) <= 3600;
  if (b.idleTimeoutSeconds !== undefined && !idleOk(b.idleTimeoutSeconds)) return [400, { error: 'Idle timeout must be 5 to 600 seconds' }];
  if (b.maxDurationSeconds !== undefined && !maxOk(b.maxDurationSeconds)) return [400, { error: 'Session limit must be 10 to 3600 seconds' }];
  const idleMs = ((idleOk(b.idleTimeoutSeconds) ? b.idleTimeoutSeconds : 60) as number) * 1000;
  const maxSeconds = (maxOk(b.maxDurationSeconds) ? b.maxDurationSeconds : 600) as number;
  const kind: Kind = b.language === 'c' || b.language === 'cpp' ? 'gdb' : b.language === 'java' ? 'jdi' : b.language === 'javascript' ? 'node' : 'bdb';
  const o = options(b);
  if (o.watchpoints.length && kind !== 'gdb') return [400, { error: 'Watchpoints are supported for C and C++ (GDB) only' }];
  if ([...sessions.values()].filter(s => !s.done && !s.exited).length + starting >= 3) return [429, { error: 'Too many debug sessions' }];
  starting++;
  try {
    const dir = await mkdtemp(join(tmpdir(), 'uncode-dbg-'));
    await chmod(dir, process.getuid?.() === 0 ? 0o777 : 0o755);
    for (const f of b.files) {
      const to = join(dir, f.name);
      if (f.name.includes('/')) await mkdir(dirname(to), { recursive: true });
      await writeFile(to, f.content);
    }
    await writeFile(join(dir, 'stdin.txt'), b.stdin ?? '');
    const names: string[] = b.files.map((f: any) => f.name);
    // Project compiler settings apply to debug builds too, except optimization: debug builds always use -O0 -g.
    const warn = warningFlags(b.language, co.options.warnings).join(' ');
    const std = b.language === 'c' ? (co.options.standard ? `-std=${co.options.standard}` : '') : `-std=${co.options.standard ?? 'c++17'}`;
    let command = `exec python3 -u -B _pydbg.py ${b.entry}`;
    if (kind === 'gdb') {
      await copyFile(join(import.meta.dirname, 'gdbdrv.py'), join(dir, '_gdbdrv.py'));
      const sources = names.filter(n => n.endsWith(b.language === 'c' ? '.c' : '.cpp')).join(' ');
      if (b.language === 'c') {
        await writeFile(join(dir, '_unbuf.c'), '#include <stdio.h>\n__attribute__((constructor)) static void u(void){setvbuf(stdout,0,_IONBF,0);}\n');
        command = `gcc -g -O0 ${std} ${warn} ${sources} _unbuf.c -o /tmp/a.out -lm && exec gdb -q -nx --batch -x _gdbdrv.py /tmp/a.out`;
      } else {
        await writeFile(join(dir, '_unbuf.cpp'), '#include <cstdio>\n__attribute__((constructor)) static void u(){setvbuf(stdout,0,_IONBF,0);}\n');
        command = `g++ -g -O0 ${std} ${warn} ${sources} _unbuf.cpp -o /tmp/a.out && exec gdb -q -nx --batch -x _gdbdrv.py /tmp/a.out`;
      }
    } else if (kind === 'bdb') {
      await copyFile(join(import.meta.dirname, 'pydbg.py'), join(dir, '_pydbg.py'));
    } else if (kind === 'node') {
      await copyFile(join(import.meta.dirname, 'jsdbg.mjs'), join(dir, '_jsdbg.mjs'));
      command = `exec node _jsdbg.mjs ${b.entry}`;
    }
    if (kind === 'jdi') {
      const sources = names.filter(n => n.endsWith('.java')).join(' ');
      const mainClass = b.entry.split('/').pop().slice(0, -5);
      command = `javac -J-Xmx256m ${warn ? warn + ' ' : ''}-g -d /tmp/out ${sources} && exec java -Xmx128m -XX:+UseSerialGC -XX:ActiveProcessorCount=1 -cp /opt/dbg JavaDbg ${mainClass} /tmp/out`;
    }
    const encode: Session['encode'] = kind !== 'jdi' ? (cmd, o) => JSON.stringify({ cmd, ...o }) + '\n'
      : (cmd, o) => [cmd, o.points.map(p => `${p.file}:${p.line}` + (p.condition || p.temporary
          ? '?' + [p.condition ? 'c=' + encodeURIComponent(p.condition) : '', p.temporary ? 't=1' : ''].filter(Boolean).join('&') : '')).join(';'),
        o.watches.map((w: string) => w.trim()).join('\x1f'), (o as any).thread ?? '', o.stopOnEntry ? '1' : ''].join('\t') + '\n';
    const name = 'uncode-dbg-' + randomUUID(), id = randomUUID();
    const p = spawn('docker', ['run', '--rm', '-i', '--init', '--pull=never', '--name', name, '--label', 'uncode.role=debug',
      '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', `--user=${uid}:${uid}`,
      '--memory=512m', '--memory-swap=512m', '--cpus=1', `--pids-limit=${kind === 'jdi' ? 128 : 64}`, '--ulimit', 'fsize=10000000',
      '--tmpfs', '/tmp:size=64m,exec', '--mount', `type=bind,src=${dir},dst=/w,readonly`, '-w', '/w',
      'uncode-worker', 'timeout', '-s', 'KILL', String(maxSeconds), 'sh', '-c', command]);
    const s: Session = { p, name, kind, files: names, events: [], seen: Date.now(), done: false, encode };
    sessions.set(id, s);
    let buffer = '', bytes = 0;
    const output = (event: string, text: string) => { if (text) s.events.push({ event, text }); };
    const limit = (d: Buffer) => { if ((bytes += d.length) > 2_000_000) stop(s); };
    p.stdout.setEncoding('utf8').on('data', (d: string) => {
      limit(Buffer.from(d));
      buffer += d;
      for (;;) {
        const mark = buffer.indexOf('\x1e');
        if (mark < 0) { output('stdout', buffer); buffer = ''; return; }
        output('stdout', buffer.slice(0, mark));
        const end = buffer.indexOf('\n', mark);
        if (end < 0) { buffer = buffer.slice(mark); return; }
        try {
          const ev = JSON.parse(buffer.slice(mark + 1, end));
          if (ev.event === 'ready') s.ready = true;
          if (ev.event === 'exit') s.exited = true;
          if (ev.event === 'stopped') {
            if (s.pausing && String(ev.reason).startsWith('signal SIGINT')) ev.reason = 'paused';
            s.pausing = false;
            clearInterval(s.pausingTimer);
            s.pausingTimer = undefined;
          }
          s.events.push(ev);
        } catch {}
        buffer = buffer.slice(end + 1);
      }
    });
    p.stderr.on('data', d => { limit(d); output('stderr', String(d)); });
    p.stdin.on('error', () => {});
    const idle = setInterval(() => { if (Date.now() - s.seen > idleMs) stop(s); }, Math.min(5000, Math.max(1000, Math.floor(idleMs / 4))));
    const end = () => {
      if (s.done) return;
      s.done = true;
      clearInterval(s.killing);
      clearInterval(s.pausingTimer);
      clearInterval(idle);
      s.events.push({ event: 'closed' });
      rmDir(dir);
      setTimeout(() => sessions.delete(id), 60_000).unref();
    };
    p.on('close', end);
    p.on('error', e => { output('stderr', e.message); end(); });
    try { p.stdin.write(s.encode('start', o)); } catch (e) { output('stderr', String(e)); }
    return [200, { id }];
  } finally { starting--; }
}

export async function debug(action: string, b: any): Promise<[number, unknown]> {
  if (action === 'start') return start(b);
  const s = b && typeof b.id === 'string' ? sessions.get(b.id) : undefined;
  if (!s) return [404, { error: 'Session ended' }];
  s.seen = Date.now();
  const o = options({ ...b, files: s.files });
  if (action === 'poll') return [200, { events: s.events.slice(Math.max(0, Number(b.after) || 0)) }];
  if (action === 'stop') stop(s);
  else if (action === 'cmd' && b.cmd === 'pause' && !s.done) {
    if (s.kind === 'node' || s.kind === 'jdi') {
      // Node driver pauses through the Inspector Protocol (Debugger.pause); Java through vm.suspend().
      try { s.p.stdin.write(s.encode('pause', o)); } catch {}
    } else {
      // The container may still be starting; repeat the interrupt until the driver reports a stop.
      s.pausing = true;
      clearInterval(s.pausingTimer);
      const interrupt = () => { if (!s.done && s.pausing && s.ready) execFile('docker', ['kill', '--signal=INT', s.name], () => {}); };
      interrupt();
      s.pausingTimer = setInterval(interrupt, 500);
    }
  }
  else if (action === 'cmd' && ['continue', 'step', 'next', 'out', 'evaluate', 'thread'].includes(b.cmd) && !s.done) {
    if (b.cmd === 'thread' && s.kind !== 'jdi') return [200, {}];
    if (o.watchpoints.length && s.kind !== 'gdb') return [400, { error: 'Watchpoints are supported for C and C++ (GDB) only' }];
    try { s.p.stdin.write(s.encode(b.cmd, o)); } catch {}
  } else return [400, { error: 'Invalid command' }];
  return [200, {}];
}
