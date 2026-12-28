import { spawn, execFile } from 'node:child_process';
import { mkdtemp, writeFile, rm, chmod, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

import { languages, checkOptions, type CompileOptions } from './languages.ts';
import { goodPath } from './paths.ts';
export type Lang = string;
export type Job = { language: Lang; entry: string; files: { name: string; content: string }[]; stdin?: string; compileOnly?: boolean; options?: CompileOptions };
export type Result = { status: string; stage: 'compile' | 'run'; exitCode: number | null; stdout: string; stderr: string; ms: number };
export type Control = { stopped: boolean; kill?: () => void };
export const WORKER_IMAGE = 'uncode-worker';
const MAX_OUT = 1_000_000;
const uid = process.getuid?.() || 65534;

export function validate(j: any): string | null {
  if (!j || typeof j !== 'object' || Array.isArray(j) || !Object.hasOwn(languages, j.language)) return 'Unsupported language';
  if (!Array.isArray(j.files) || !j.files.length || j.files.length > 20) return 'Send 1 to 20 files';
  if (j.compileOnly !== undefined && typeof j.compileOnly !== 'boolean') return 'Invalid compile option';
  let size = 0; const seen = new Set();
  for (const f of j.files) {
    if (typeof f?.content !== 'string' || !goodPath(f?.name) || seen.has(f.name)) return 'Invalid or duplicate file name';
    seen.add(f.name); size += Buffer.byteLength(f.content);
  }
  const ext = languages[j.language].ext;
  if (size > 200_000) return 'Source is larger than 200 KB';
  if (!seen.has(j.entry) || !j.entry.endsWith(ext)) return `Open a ${ext} file and run it`;
  if (j.stdin !== undefined && (typeof j.stdin !== 'string' || j.stdin.length > 65_536)) return 'Input is too large';
  if (j.options !== undefined) { const o = checkOptions(j.language, j.options); if (o.error) return o.error; }
  return null;
}

function sandbox(dir: string, cmd: string[], o: { seconds: number; write?: boolean; stdin?: string; image: string }, ctl: Control) {
  return new Promise<Omit<Result, 'stage'>>(resolve => {
    const name = 'uncode-' + randomUUID(), start = Date.now();
    const p = spawn('docker', ['run', '--rm', '-i', '--init', '--pull=never', '--name', name,
      '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--label', 'uncode.role=run',
      `--user=${uid}:${uid}`, '--memory=512m', '--memory-swap=512m', '--cpus=1', '--pids-limit=64',
      '--ulimit', 'fsize=10000000', '--tmpfs', '/tmp:size=64m,exec',
      '--mount', `type=bind,src=${dir},dst=/w${o.write ? '' : ',readonly'}`, '-w', '/w',
      o.image, 'timeout', '-s', 'KILL', String(o.seconds + 2), ...cmd]);
    const out: Buffer[] = [], err: Buffer[] = [];
    let bytes = 0, reason = '', retry: NodeJS.Timeout | undefined;
    const kill = (why: string) => {
      if (reason) return;
      reason = why;
      // Retry: a Stop can arrive before the container exists.
      const end = () => execFile('docker', ['kill', name], () => {});
      end();
      retry = setInterval(end, 500);
    };
    const timer = setTimeout(() => kill('timeout'), o.seconds * 1000);
    ctl.kill = () => kill('stopped');
    const collect = (to: Buffer[]) => (d: Buffer) => {
      const room = MAX_OUT - bytes;
      if (room > 0) to.push(d.subarray(0, room));
      bytes += d.length;
      if (bytes > MAX_OUT) kill('output_limit');
    };
    p.stdout.on('data', collect(out));
    p.stderr.on('data', collect(err));
    p.stdin.on('error', () => {});
    p.stdin.end(o.stdin ?? '');
    const done = (code: number | null, fail?: string) => {
      clearTimeout(timer);
      clearInterval(retry);
      const stderr = fail ?? Buffer.concat(err).toString();
      const broken = fail !== undefined
        || (code === 125 && /^docker:/m.test(stderr))
        || ((code === 126 || code === 127) && /^timeout: failed to (?:run command|execute process)/m.test(stderr));
      const status = reason || (broken ? 'system_error' : code === 0 ? 'success' : code === 137 ? 'memory_limit' : 'error');
      resolve({ status, exitCode: code, stdout: Buffer.concat(out).toString(), stderr, ms: Date.now() - start });
    };
    p.on('error', e => done(null, `Docker is not available: ${e.message}`));
    p.on('close', code => done(code));
  });
}

export async function toolVersion(binary: string, args: string[] = ['--version'], image = WORKER_IMAGE): Promise<{ ok: boolean; version: string; detail: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'uncode-'));
  try {
    const r = await sandbox(dir, [binary, ...args], { seconds: 15, image }, { stopped: false });
    const text = (r.stdout + r.stderr).trim();
    return { ok: r.status === 'success', version: text.split('\n')[0]?.trim() ?? '', detail: r.status === 'success' ? '' : text || r.status };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function run(job: Job, ctl: Control = { stopped: false }, image = WORKER_IMAGE): Promise<Result> {
  const started = Date.now();
  const dir = await mkdtemp(join(tmpdir(), 'uncode-'));
  try {
    await chmod(dir, process.getuid?.() === 0 ? 0o777 : 0o755);
    for (const f of job.files) { const to = join(dir, f.name); if (f.name.includes('/')) await mkdir(dirname(to), { recursive: true }); await writeFile(to, f.content); }
    const plugin = languages[job.language];
    if (ctl.stopped) return { status: 'stopped', stage: 'run', exitCode: null, stdout: '', stderr: '', ms: 0 };
    const options = checkOptions(job.language, job.options).options ?? {};
    const compile = plugin.compile?.(job.files.map(f => f.name).filter(n => n.endsWith(plugin.ext)), job.entry, options);
    let warnings = '';
    if (compile) {
      const r = await sandbox(dir, compile, { seconds: 20, write: true, image }, ctl);
      if (r.status !== 'success') return { ...r, stage: 'compile', status: r.status === 'error' ? 'compile_error' : r.status };
      warnings = r.stderr;
    }
    if (job.compileOnly) return { status: 'success', stage: 'compile', exitCode: 0, stdout: '', stderr: warnings, ms: Date.now() - started };
    if (ctl.stopped) return { status: 'stopped', stage: 'run', exitCode: null, stdout: '', stderr: '', ms: Date.now() - started };
    const cmd = plugin.run(job.entry);
    const r = await sandbox(dir, cmd, { seconds: 10, stdin: job.stdin, image }, ctl);
    return { ...r, stage: 'run', stderr: warnings + r.stderr, status: r.status === 'error' ? 'runtime_error' : r.status };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Run a fixed shell script in a throwaway read-only worker container (used by the compiler manager's detection step).
export async function inspectWorker(script: string, seconds = 20): Promise<{ ok: boolean; status: string; stdout: string; stderr: string; exitCode: number | null }> {
  const dir = await mkdtemp(join(tmpdir(), 'uncode-'));
  try {
    const r = await sandbox(dir, ['sh', '-c', script], { seconds, image: WORKER_IMAGE }, { stopped: false });
    return { ok: r.status === 'success', status: r.status, stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Compile and run a probe program in separate worker containers to verify a toolchain really works.
export async function toolchainProbe(spec: { files: { name: string; content: string }[]; compile: string[]; run: string[] }): Promise<{ ok: boolean; stage: 'compile' | 'run'; stdout: string; stderr: string; exitCode: number | null }> {
  const dir = await mkdtemp(join(tmpdir(), 'uncode-'));
  try {
    await chmod(dir, process.getuid?.() === 0 ? 0o777 : 0o755);
    for (const f of spec.files) { const to = join(dir, f.name); if (f.name.includes('/')) await mkdir(dirname(to), { recursive: true }); await writeFile(to, f.content); }
    const c = await sandbox(dir, spec.compile, { seconds: 25, write: true, image: WORKER_IMAGE }, { stopped: false });
    if (c.status !== 'success') return { ok: false, stage: 'compile', stdout: c.stdout, stderr: c.stderr, exitCode: c.exitCode };
    const r = await sandbox(dir, spec.run, { seconds: 10, image: WORKER_IMAGE }, { stopped: false });
    return { ok: r.status === 'success', stage: 'run', stdout: r.stdout, stderr: c.stderr + r.stderr, exitCode: r.exitCode };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
