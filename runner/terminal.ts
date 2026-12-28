import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, writeFile, rm, chmod, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validate } from './runner.ts';

// Windows can refuse a delete while the container's bind mount is still being released; retry briefly.
const rmDir = (d: string, n = 0): void => {
  rm(d, { recursive: true, force: true }).then(() => {}, () => { if (n < 8) setTimeout(() => rmDir(d, n + 1), 400).unref(); });
};

type Term = {
  p: ChildProcessWithoutNullStreams; name: string; events: any[]; read: number; seen: number; done: boolean; exited: boolean;
  bytes: number; inputBytes: number; stopped: boolean; timedOut: boolean; limitHit: boolean; killing?: NodeJS.Timeout; timer?: NodeJS.Timeout;
};
const terms = new Map<string, Term>();
let starting = 0;
const uid = process.getuid?.() || 65534;
const MAX_OUT = 1_000_000, MAX_IN = 1_000_000, IDLE_MS = 120_000, MAX_SESSIONS = 4;

export const killTerm = (t: Term) => {
  if (t.done || t.killing) return;
  // Retry: a Stop can arrive before the container exists.
  const kill = () => { if (!t.done) execFile('docker', ['kill', t.name], () => {}); };
  kill();
  t.killing = setInterval(kill, 500);
};

function command(language: string, files: { name: string; content: string }[], entry: string): string {
  const names = files.map(f => f.name);
  const javaMain = entry.split('/').pop()!.slice(0, -5);
  if (language === 'c') return `gcc -Wall ${names.filter(n => n.endsWith('.c')).join(' ')} _unbuf.c -o /tmp/a.out -lm || exit 125; exec /tmp/a.out`;
  if (language === 'cpp') return `g++ -Wall -std=c++17 ${names.filter(n => n.endsWith('.cpp')).join(' ')} _unbuf.cpp -o /tmp/a.out || exit 125; exec /tmp/a.out`;
  if (language === 'java') return `javac -J-Xmx256m -d /tmp/out ${names.filter(n => n.endsWith('.java')).join(' ')} || exit 125; exec java -Xmx128m -cp /tmp/out ${javaMain}`;
  if (language === 'python') return `exec python3 -u -B ${entry}`;
  return `exec node --max-old-space-size=128 ${entry}`;
}

async function start(b: any): Promise<[number, unknown]> {
  const problem = validate(b);
  if (problem) return [400, { error: problem }];
  const timeout = b.timeout === undefined ? 300 : b.timeout;
  if (!Number.isInteger(timeout) || timeout < 5 || timeout > 600) return [400, { error: 'Timeout must be 5 to 600 seconds' }];
  if ([...terms.values()].filter(t => !t.done && !t.exited).length + starting >= MAX_SESSIONS) return [429, { error: 'Too many terminal sessions' }];
  starting++;
  try {
    const dir = await mkdtemp(join(tmpdir(), 'uncode-term-'));
    await chmod(dir, process.getuid?.() === 0 ? 0o777 : 0o755);
    for (const f of b.files) {
      const to = join(dir, f.name);
      if (f.name.includes('/')) await mkdir(dirname(to), { recursive: true });
      await writeFile(to, f.content);
    }
    if (b.language === 'c') await writeFile(join(dir, '_unbuf.c'), '#include <stdio.h>\n__attribute__((constructor)) static void u(void){setvbuf(stdout,0,_IONBF,0);}\n');
    if (b.language === 'cpp') await writeFile(join(dir, '_unbuf.cpp'), '#include <cstdio>\n__attribute__((constructor)) static void u(){setvbuf(stdout,0,_IONBF,0);}\n');
    const name = 'uncode-term-' + randomUUID(), id = randomUUID();
    const p = spawn('docker', ['run', '--rm', '-i', '--init', '--pull=never', '--name', name, '--label', 'uncode.role=terminal',
      '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', `--user=${uid}:${uid}`,
      '--memory=512m', '--memory-swap=512m', '--cpus=1', '--pids-limit=64', '--ulimit', 'fsize=10000000',
      '--tmpfs', '/tmp:size=64m,exec', '--mount', `type=bind,src=${dir},dst=/w,readonly`, '-w', '/w',
      'uncode-worker', 'timeout', '-s', 'KILL', String(timeout + 5), 'sh', '-c', command(b.language, b.files, b.entry)]);
    const t: Term = { p, name, events: [], read: 0, seen: Date.now(), done: false, exited: false, bytes: 0, inputBytes: 0, stopped: false, timedOut: false, limitHit: false };
    terms.set(id, t);
    const push = (kind: string, text: string) => {
      if (!text) return;
      const room = MAX_OUT - t.bytes;
      if (room <= 0) return;
      const cut = text.slice(0, room);
      t.bytes += cut.length;
      if (t.bytes >= MAX_OUT && !t.limitHit) { t.limitHit = true; killTerm(t); }
      // Coalesce consecutive chunks of the same stream, but never into an event a client has already polled.
      const prev = t.events[t.events.length - 1];
      if (prev && prev.kind === kind && t.events.length > t.read) prev.text += cut; else t.events.push({ kind, text: cut });
    };
    p.stdout.setEncoding('utf8').on('data', (d: string) => push('stdout', d));
    p.stderr.setEncoding('utf8').on('data', (d: string) => push('stderr', d));
    p.stdin.on('error', () => {});
    t.timer = setTimeout(() => { t.timedOut = true; killTerm(t); }, timeout * 1000);
    const idle = setInterval(() => { if (Date.now() - t.seen > IDLE_MS) { t.stopped = true; killTerm(t); } }, 5000);
    const end = (code: number | null) => {
      if (t.done) return;
      t.done = true;
      clearTimeout(t.timer);
      clearInterval(t.killing);
      clearInterval(idle);
      try { p.stdin.end(); } catch {}
      const reason = t.stopped ? 'stopped' : t.timedOut ? 'timeout' : t.limitHit ? 'output_limit' : code === 125 ? 'compile_error' : 'exited';
      t.exited = true;
      t.events.push({ kind: 'exit', code, reason });
      rmDir(dir);
      setTimeout(() => terms.delete(id), 60_000).unref();
    };
    p.on('close', code => end(code));
    p.on('error', e => { push('stderr', `Docker is not available: ${e.message}`); end(null); });
    return [200, { id }];
  } finally { starting--; }
}

export async function terminal(action: string, b: any): Promise<[number, unknown]> {
  if (action === 'start') return start(b);
  const t = b && typeof b.id === 'string' ? terms.get(b.id) : undefined;
  if (!t) return [404, { error: 'Session ended' }];
  t.seen = Date.now();
  if (action === 'poll') {
    const from = Math.max(0, Number(b.after) || 0);
    t.read = Math.max(t.read, t.events.length);
    return [200, { events: t.events.slice(from) }];
  }
  if (action === 'stop') { t.stopped = true; killTerm(t); }
  else if (action === 'input') {
    if (t.done) return [400, { error: 'Session ended' }];
    if (typeof b.data !== 'string' || b.data.length > 65_536) return [400, { error: 'Invalid input' }];
    if ((t.inputBytes += Buffer.byteLength(b.data)) > MAX_IN) return [400, { error: 'Input limit reached' }];
    try { t.p.stdin.write(b.data); } catch {}
  } else if (action === 'signal') {
    if (!['INT', 'TERM'].includes(b.signal) || t.done) return [400, { error: 'Invalid signal' }];
    execFile('docker', ['kill', '--signal=' + b.signal, t.name], () => {});
  } else return [400, { error: 'Invalid command' }];
  return [200, {}];
}
