import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { paths, isLang, childEnv, entryFile, mainClass, type Lang } from './tools.ts';

const MAX_OUTPUT = 1_000_000;
const MAX_CODE = 200_000;
const MAX_STDIN = 100_000;

type Job = { stopped: boolean; child?: ChildProcess; timedOut: boolean; overflow: boolean };
const jobs = new Map<string, Job>();

export function killTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch {} }
  }
}

export async function removeDir(dir: string, attempt = 0): Promise<void> {
  try { await rm(dir, { recursive: true, force: true }); }
  catch { if (attempt < 10) setTimeout(() => void removeDir(dir, attempt + 1), 300).unref(); }
}

export function stopJob(id: string): boolean {
  const job = jobs.get(id);
  if (!job) return false;
  job.stopped = true;
  killTree(job.child?.pid);
  return true;
}

type Captured = { code: number | null; stdout: string; stderr: string; timedOut: boolean; overflow: boolean };

function spawnCaptured(command: string, args: string[], cwd: string, job: Job, timeoutMs: number, stdin?: string): Promise<Captured> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    job.child = child;
    let stdout = '', stderr = '', bytes = 0;
    const timer = setTimeout(() => { job.timedOut = true; killTree(child.pid); }, timeoutMs);
    const onData = (which: 'out' | 'err') => (d: Buffer) => {
      bytes += d.length;
      if (bytes > MAX_OUTPUT) { job.overflow = true; killTree(child.pid); return; }
      if (which === 'out') stdout += d.toString('utf8'); else stderr += d.toString('utf8');
    };
    child.stdout.on('data', onData('out'));
    child.stderr.on('data', onData('err'));
    child.stdin.on('error', () => {});
    if (stdin !== undefined) child.stdin.end(stdin); else child.stdin.end();
    child.on('error', (e) => { clearTimeout(timer); stderr += e.message; resolve({ code: null, stdout, stderr, timedOut: job.timedOut, overflow: job.overflow }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (job.stopped) killTree(child.pid);
      resolve({ code, stdout, stderr, timedOut: job.timedOut, overflow: job.overflow });
    });
  });
}

export type RunResult = {
  status: 'success' | 'compile_error' | 'runtime_error' | 'timeout' | 'stopped' | 'output_limit' | 'error';
  stage: 'compile' | 'run';
  stdout: string;
  stderr: string;
  exitCode: number | null;
  ms: number;
  message?: string;
};

export function validateRun(b: any): [string | null, { language: Lang; code: string; stdin: string; timeout: number } | null] {
  if (!b || typeof b !== 'object') return ['Invalid request', null];
  if (!isLang(b.language)) return ['Language must be one of: c, python, java, javascript', null];
  if (typeof b.code !== 'string') return ['Code must be a string', null];
  if (b.code.length > MAX_CODE) return ['Code is too large (limit 200 KB)', null];
  if (b.stdin !== undefined && (typeof b.stdin !== 'string' || b.stdin.length > MAX_STDIN)) return ['Standard input must be text up to 100 KB', null];
  const timeout = b.timeout === undefined ? 15 : b.timeout;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 60) return ['Timeout must be 1 to 60 seconds', null];
  return [null, { language: b.language, code: b.code, stdin: b.stdin ?? '', timeout }];
}

export async function runCode(body: any): Promise<[number, RunResult | { error: string }]> {
  if (typeof body?.id !== 'string' || !/^[\w-]{1,64}$/.test(body.id)) return [400, { error: 'Invalid id' }];
  const [problem, req] = validateRun(body);
  if (problem || !req) return [400, { error: problem ?? 'Invalid request' }];
  if (jobs.has(body.id)) return [400, { error: 'A run with this id is already active' }];
  if (jobs.size >= 4) return [429, { error: 'Too many programs running. Wait for one to finish.' }];

  const job: Job = { stopped: false, timedOut: false, overflow: false };
  jobs.set(body.id, job);
  const started = Date.now();
  let dir = '';
  try {
    dir = await mkdtemp(join(tmpdir(), 'uncode-run-'));
    const file = entryFile[req.language];
    await writeFile(join(dir, file), req.code);
    const timeoutMs = req.timeout * 1000;

    if (req.language === 'c') {
      const exe = process.platform === 'win32' ? 'main.exe' : 'main';
      const c = await spawnCaptured(paths.gcc, ['-Wall', '-O0', file, '-o', exe], dir, job, timeoutMs);
      if (c.code !== 0) {
        const status = job.stopped ? 'stopped' : c.timedOut ? 'timeout' : 'compile_error';
        return [200, { status, stage: 'compile', stdout: c.stdout.slice(0, MAX_OUTPUT), stderr: c.stderr.slice(0, MAX_OUTPUT), exitCode: c.code, ms: Date.now() - started }];
      }
      const r = await spawnCaptured(join(dir, exe), [], dir, job, timeoutMs, req.stdin);
      return [200, finalResult(r, 'run', started, job)];
    }
    if (req.language === 'java') {
      const c = await spawnCaptured(paths.javac, ['-g:none', '-d', 'out', file], dir, job, Math.max(timeoutMs, 20_000));
      if (c.code !== 0) {
        const status = job.stopped ? 'stopped' : c.timedOut ? 'timeout' : 'compile_error';
        return [200, { status, stage: 'compile', stdout: c.stdout.slice(0, MAX_OUTPUT), stderr: c.stderr.slice(0, MAX_OUTPUT), exitCode: c.code, ms: Date.now() - started }];
      }
      const r = await spawnCaptured(paths.java, ['-Xmx256m', '-XX:+UseSerialGC', '-XX:ActiveProcessorCount=1', '-cp', 'out', mainClass], dir, job, timeoutMs, req.stdin);
      return [200, finalResult(r, 'run', started, job)];
    }
    if (req.language === 'python') {
      const r = await spawnCaptured(paths.python, ['-u', '-B', file], dir, job, timeoutMs, req.stdin);
      return [200, finalResult(r, 'run', started, job)];
    }
    const r = await spawnCaptured(paths.node, [file], dir, job, timeoutMs, req.stdin);
    return [200, finalResult(r, 'run', started, job)];
  } catch (e: any) {
    return [200, { status: 'error', stage: 'run', stdout: '', stderr: '', exitCode: null, ms: Date.now() - started, message: String(e?.message ?? e) }];
  } finally {
    jobs.delete(body.id);
    if (dir) void removeDir(dir);
  }
}

function finalResult(r: Captured, stage: 'run', started: number, job: Job): RunResult {
  const base = { stage, stdout: r.stdout.slice(0, MAX_OUTPUT), stderr: r.stderr.slice(0, MAX_OUTPUT), exitCode: r.code, ms: Date.now() - started };
  if (job.stopped) return { ...base, status: 'stopped' };
  if (job.timedOut) return { ...base, status: 'timeout' };
  if (job.overflow) return { ...base, status: 'output_limit' };
  return { ...base, status: r.code === 0 ? 'success' : 'runtime_error' };
}
