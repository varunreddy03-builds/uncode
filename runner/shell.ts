import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, writeFile, rm, chmod, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { projects } from './projects.ts';

// Windows can refuse a delete while the container's bind mount is still being released; retry briefly.
const rmDir = (d: string, n = 0): void => {
  rm(d, { recursive: true, force: true }).then(() => {}, () => { if (n < 8) setTimeout(() => rmDir(d, n + 1), 400).unref(); });
};

// Isolated project shell: a real bash session on a private PTY inside a throwaway Docker container.
// The host only exchanges JSON control frames (stdin) and JSON events (stderr) with ptybroker.py;
// the terminal byte stream is raw PTY output. Nothing runs on the host.
export const SHELL_LIMITS = {
  maxSessions: 4,
  maxOutputBytes: 1_000_000,
  maxInputBytes: 1_000_000,
  maxInputChunk: 65_536,
  minCols: 20, maxCols: 300, minRows: 5, maxRows: 120,
  defaultIdleSeconds: 900, minIdleSeconds: 5, maxIdleSeconds: 3600,
  defaultMaxSeconds: 3600, minMaxSeconds: 10, maxMaxSeconds: 3600,
  memory: '512m', cpus: 1, pidsLimit: 64, tmpfs: '/tmp:size=64m,exec', fsize: 10_000_000,
};

export const SHELL_COMMANDS = {
  shell: ['bash', 'sh'],
  coreutils: ['ls', 'cat', 'cp', 'mv', 'rm', 'mkdir', 'rmdir', 'touch', 'chmod', 'stat', 'pwd', 'echo', 'printf', 'head', 'tail', 'sort', 'uniq', 'wc', 'cut', 'tr', 'tee', 'sleep', 'date', 'env', 'whoami', 'id', 'uname', 'seq', 'nl', 'base64', 'sha256sum', 'find', 'xargs', 'diff', 'timeout', 'dd', 'mktemp', 'realpath', 'readlink', 'dirname', 'basename', 'ps', 'kill', 'pkill', 'more'],
  text: ['grep', 'sed', 'awk', 'tar', 'gzip', 'which', 'man'],
  compilers: ['gcc', 'g++', 'clang', 'clang++', 'ld', 'as', 'objdump', 'nm', 'strings', 'gdb', 'clangd'],
  runtimes: ['python3', 'pylsp', 'node', 'npm', 'npx', 'tsc', 'typescript-language-server', 'java', 'javac', 'javap', 'jar'],
};
export const SHELL_UNAVAILABLE = ['make', 'git', 'pip3', 'zip', 'unzip', 'vim', 'nano', 'less', 'strace', 'sudo', 'ssh', 'htop', 'killall', 'file'];
// curl and wget are installed in the image but the container has no network interface, so they cannot reach anything.
export const SHELL_NETWORK_BLOCKED = ['curl', 'wget'];
export const SHELL_DOC = {
  environment: 'Isolated project terminal: bash inside a throwaway Docker container (image uncode-worker), not your computer\'s terminal.',
  user: 'nobody (uid 65534), no sudo, no capabilities, no privilege escalation, no Docker socket',
  network: 'none (--network=none); curl and wget are installed but cannot connect anywhere',
  filesystem: '/w is a private writable copy of the project files (changes are discarded when the session ends and are never written back to the saved project); the rest of the root filesystem is read-only; /tmp is a 64 MB in-memory scratch area; host files and credentials are not mounted',
  process: 'each session is one container with its own shell, process table, working directory and environment variables; Ctrl+C signals, Ctrl+D ends the shell',
  limits: '1 CPU, 512 MB memory, 64 processes, 10 MB maximum file size, 1 MB of terminal output per session, 1 MB of input per session, idle and total session timeouts, at most 4 concurrent sessions',
  resizing: 'changing the terminal size sends TIOCSWINSZ to the container PTY (20-300 columns, 5-120 rows); full-screen curses apps still work, but no host TTY is allocated by Docker',
  notSupported: 'network access, package installation, host file access, background processes surviving the session, or syncing edits back to the project',
};

const terms = new Map<string, Shell>();
let starting = 0;
const uid = process.getuid?.() || 65534;
const BROKER = fileURLToPath(new URL('./ptybroker.py', import.meta.url));

type ShellEvent = { kind: 'output'; text: string } | { kind: 'exit'; code: number | null; reason: string };
type Shell = {
  id: string; name: string; p: ChildProcessWithoutNullStreams; workDir: string;
  projectId: string; projectName: string;
  events: ShellEvent[]; read: number; bytes: number; inputBytes: number;
  done: boolean; exitCode: number | null; reason: string; exitSeen: boolean;
  stopped: boolean; timedOut: boolean; idleOut: boolean; limitHit: boolean; killedByLimit: boolean;
  cwd: string; pid: number | null; tty: string | null; cols: number; rows: number;
  started: number; lastSeen: number; idleSeconds: number; maxSeconds: number;
  killing?: NodeJS.Timeout; idleTimer?: NodeJS.Timeout; maxTimer?: NodeJS.Timeout; errBuf: string; spawnError?: string;
};

const clamp = (v: unknown, lo: number, hi: number, dflt: number) => (Number.isInteger(v) ? Math.max(lo, Math.min(hi, v as number)) : dflt);

function meta(s: Shell) {
  return {
    id: s.id, name: s.name, projectId: s.projectId, projectName: s.projectName,
    cwd: s.cwd, pid: s.pid, tty: s.tty, cols: s.cols, rows: s.rows, started: s.started,
    status: s.done ? 'exited' : 'running', exitCode: s.exitCode, reason: s.done ? s.reason : null,
    idleSeconds: s.idleSeconds, maxSeconds: s.maxSeconds, outputLimitBytes: SHELL_LIMITS.maxOutputBytes,
  };
}

function kill(s: Shell) {
  if (s.killing) return;
  if (s.done) { execFile('docker', ['kill', s.name], () => {}); return; }
  // Retry: a stop can arrive before the container exists.
  const killOnce = () => { if (!s.done) execFile('docker', ['kill', s.name], () => {}); };
  killOnce();
  s.killing = setInterval(killOnce, 500).unref();
}

function send(s: Shell, obj: unknown) {
  if (s.done) return;
  try { s.p.stdin.write(JSON.stringify(obj) + '\n'); } catch {}
}

function push(s: Shell, text: string) {
  if (!text) return;
  const room = SHELL_LIMITS.maxOutputBytes - s.bytes;
  if (room <= 0) return;
  const cut = text.slice(0, room);
  s.bytes += cut.length;
  const prev = s.events[s.events.length - 1];
  if (prev && prev.kind === 'output' && s.events.length > s.read) prev.text += cut; else s.events.push({ kind: 'output', text: cut });
  if (s.bytes >= SHELL_LIMITS.maxOutputBytes && !s.limitHit) { s.limitHit = true; kill(s); }
}

function onBrokerEvent(s: Shell, line: string) {
  let e: any;
  try { e = JSON.parse(line); } catch { return; }
  if (!e || typeof e !== 'object') return;
  if (e.event === 'started') { s.pid = Number.isInteger(e.pid) ? e.pid : null; s.tty = typeof e.tty === 'string' ? e.tty : null; }
  else if (e.event === 'cwd' && typeof e.cwd === 'string') s.cwd = e.cwd;
  else if (e.event === 'resized' && Number.isInteger(e.cols) && Number.isInteger(e.rows)) { s.cols = e.cols; s.rows = e.rows; }
  else if (e.event === 'exit') { s.exitCode = Number.isInteger(e.code) ? e.code : null; s.exitSeen = true; }
}

function finish(s: Shell, code: number | null) {
  if (s.done) return;
  s.done = true;
  clearInterval(s.killing); clearInterval(s.idleTimer); clearTimeout(s.maxTimer);
  try { s.p.stdin.end(); } catch {}
  const exitCode = s.exitCode ?? (s.exitSeen ? null : code);
  const reason = s.stopped ? 'stopped' : s.timedOut ? 'timeout' : s.idleOut ? 'idle' : s.limitHit ? 'output_limit' : s.spawnError ? 'error' : 'exited';
  s.reason = reason;
  if (s.spawnError) s.events.push({ kind: 'output', text: `\r\n[terminal error] ${s.spawnError}\r\n` });
  s.events.push({ kind: 'exit', code: exitCode, reason });
  rmDir(s.workDir);
  setTimeout(() => terms.delete(s.id), 60_000).unref();
}

async function start(b: any): Promise<[number, unknown]> {
  if (typeof b.projectId !== 'string' || !/^[\w-]{1,64}$/.test(b.projectId)) return [400, { error: 'Open a project before starting a terminal' }];
  if (b.cols !== undefined && !Number.isInteger(b.cols)) return [400, { error: 'Invalid terminal size' }];
  if (b.rows !== undefined && !Number.isInteger(b.rows)) return [400, { error: 'Invalid terminal size' }];
  const L = SHELL_LIMITS;
  let maxSeconds = L.defaultMaxSeconds, idleSeconds = L.defaultIdleSeconds;
  if (b.maxSeconds !== undefined) {
    if (!Number.isInteger(b.maxSeconds) || b.maxSeconds < L.minMaxSeconds || b.maxSeconds > L.maxMaxSeconds) return [400, { error: `Session limit must be ${L.minMaxSeconds} to ${L.maxMaxSeconds} seconds` }];
    maxSeconds = b.maxSeconds;
  }
  if (b.idleSeconds !== undefined) {
    if (!Number.isInteger(b.idleSeconds) || b.idleSeconds < L.minIdleSeconds || b.idleSeconds > L.maxIdleSeconds) return [400, { error: `Idle timeout must be ${L.minIdleSeconds} to ${L.maxIdleSeconds} seconds` }];
    idleSeconds = b.idleSeconds;
  }
  idleSeconds = Math.min(idleSeconds, maxSeconds);
  const cols = clamp(b.cols, L.minCols, L.maxCols, 100), rows = clamp(b.rows, L.minRows, L.maxRows, 30);
  const [pcode, proj] = projects('open', { id: b.projectId }) as [number, any];
  if (pcode !== 200) return [pcode, { error: proj?.error ?? 'Project not found' }];
  if ([...terms.values()].filter(t => !t.done).length + starting >= L.maxSessions) return [429, { error: `Too many terminal sessions (limit ${L.maxSessions})` }];
  starting++;
  let workDir = '';
  try {
    workDir = await mkdtemp(join(tmpdir(), 'uncode-sh-'));
    await chmod(workDir, process.getuid?.() === 0 ? 0o777 : 0o755);
    const files = proj.files as Record<string, string>;
    for (const [name, content] of Object.entries(files)) {
      const to = join(workDir, name);
      if (name.includes('/')) await mkdir(dirname(to), { recursive: true });
      await writeFile(to, content);
    }
    for (const d of proj.dirs as string[]) await mkdir(join(workDir, d), { recursive: true });
    const id = randomUUID(), name = 'uncode-shell-' + randomUUID();
    const p = spawn('docker', ['run', '--rm', '-i', '--init', '--pull=never', '--name', name, '--label', 'uncode.role=shell', `--label`, `uncode.session=${id}`,
      '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', `--user=${uid}:${uid}`,
      `--memory=${L.memory}`, `--memory-swap=${L.memory}`, `--cpus=${L.cpus}`, '--pids-limit', String(L.pidsLimit),
      '--ulimit', `fsize=${L.fsize}`, '--tmpfs', L.tmpfs,
      '--mount', `type=bind,src=${BROKER},dst=/opt/uncode/ptybroker.py,readonly`,
      '--mount', `type=bind,src=${workDir},dst=/w`, '-w', '/w',
      '-e', 'TERM=xterm-256color', '-e', 'LANG=C.UTF-8', '-e', 'HOME=/tmp',
      'uncode-worker', 'python3', '-I', '/opt/uncode/ptybroker.py', String(cols), String(rows)]);
    const now = Date.now();
    const s: Shell = {
      id, name, p, workDir, projectId: proj.id, projectName: proj.name,
      events: [], read: 0, bytes: 0, inputBytes: 0,
      done: false, exitCode: null, reason: '', exitSeen: false,
      stopped: false, timedOut: false, idleOut: false, limitHit: false, killedByLimit: false,
      cwd: '/w', pid: null, tty: null, cols, rows, started: now, lastSeen: now, idleSeconds, maxSeconds, errBuf: '',
    };
    terms.set(id, s);
    p.stdout.setEncoding('utf8').on('data', (d: string) => push(s, d));
    p.stderr.setEncoding('utf8').on('data', (d: string) => {
      s.errBuf += d;
      let nl: number;
      while ((nl = s.errBuf.indexOf('\n')) >= 0) {
        const line = s.errBuf.slice(0, nl).trim();
        s.errBuf = s.errBuf.slice(nl + 1);
        if (line) onBrokerEvent(s, line);
      }
      if (s.errBuf.length > 8192) { s.errBuf = ''; }
    });
    p.stdin.on('error', () => {});
    // Only user input counts as activity; polling for output must not keep an idle session alive.
    s.idleTimer = setInterval(() => { if (!s.done && Date.now() - s.lastSeen > s.idleSeconds * 1000) { s.idleOut = true; kill(s); } }, 1000).unref();
    s.maxTimer = setTimeout(() => { if (!s.done) { s.timedOut = true; kill(s); } }, maxSeconds * 1000).unref();
    p.on('error', (e: any) => { s.spawnError = `Docker is not available: ${e.message}`; finish(s, null); });
    p.on('close', (code: number | null) => finish(s, code));
    return [200, { session: meta(s) }];
  } catch (e) {
    if (workDir) rmDir(workDir);
    return [500, { error: String(e) }];
  } finally { starting--; }
}

export async function shell(action: string, b: any): Promise<[number, unknown]> {
  if (action === 'info') {
    return [200, {
      environment: SHELL_DOC.environment, user: SHELL_DOC.user, network: SHELL_DOC.network, filesystem: SHELL_DOC.filesystem,
      process: SHELL_DOC.process, limits: SHELL_DOC.limits, resizing: SHELL_DOC.resizing, notSupported: SHELL_DOC.notSupported,
      commands: SHELL_COMMANDS, unavailable: SHELL_UNAVAILABLE, networkBlocked: SHELL_NETWORK_BLOCKED, image: 'uncode-worker', limitsValues: SHELL_LIMITS,
    }];
  }
  if (action === 'start') return start(b ?? {});
  const s = b && typeof b.id === 'string' ? terms.get(b.id) : undefined;
  if (!s) return [404, { error: 'Terminal session not found or already cleaned up' }];
  if (action === 'poll') {
    const from = Math.max(0, Math.min(s.events.length, Number(b.after) || 0));
    s.read = Math.max(s.read, s.events.length);
    return [200, { events: s.events.slice(from), session: meta(s) }];
  }
  if (action === 'input') {
    if (s.done) return [400, { error: 'Session ended' }];
    if (typeof b.data !== 'string' || b.data.length > SHELL_LIMITS.maxInputChunk) return [400, { error: 'Invalid input' }];
    const size = Buffer.byteLength(b.data);
    if ((s.inputBytes += size) > SHELL_LIMITS.maxInputBytes) return [400, { error: 'Input limit reached' }];
    s.lastSeen = Date.now();
    send(s, { t: 'in', d: b.data });
    return [200, { session: meta(s) }];
  }
  if (action === 'resize') {
    if (s.done) return [400, { error: 'Session ended' }];
    if (!Number.isInteger(b.cols) || !Number.isInteger(b.rows)) return [400, { error: 'Invalid terminal size' }];
    const cols = clamp(b.cols, SHELL_LIMITS.minCols, SHELL_LIMITS.maxCols, s.cols), rows = clamp(b.rows, SHELL_LIMITS.minRows, SHELL_LIMITS.maxRows, s.rows);
    send(s, { t: 'resize', cols, rows });
    return [200, { cols, rows }];
  }
  if (action === 'signal') {
    if (s.done) return [400, { error: 'Session ended' }];
    if (!['INT', 'TERM'].includes(b.signal)) return [400, { error: 'Invalid signal' }];
    send(s, { t: 'signal', sig: b.signal });
    return [200, {}];
  }
  if (action === 'stop' || action === 'close') {
    if (!s.done) { s.stopped = true; kill(s); }
    return [200, { session: meta(s) }];
  }
  return [400, { error: 'Invalid command' }];
}

/** Test/teardown helper: stop every live shell session. */
export function stopAllShells() {
  for (const s of terms.values()) if (!s.done) { s.stopped = true; kill(s); }
}
