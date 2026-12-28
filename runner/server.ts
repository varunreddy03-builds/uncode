import { createServer, type ServerResponse } from 'node:http';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdir, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, validate, toolVersion, type Control, type Job, type Lang } from './runner.ts';
import { account, oauthLogin, record, sessionUser } from './store.ts';
import { googleAuthUrl, googleConfig, googleConfigured, googleUser } from './google.ts';
import { debug } from './debug.ts';
import { lsp } from './lsp.ts';
import { projects } from './projects.ts';
import { terminal } from './terminal.ts';
import { shell } from './shell.ts';
import { compilerManager } from './toolchains.ts';

const PORT = Number(process.env.UNCODE_PORT) || 4000;
const jobs = new Map<string, Control>();
let active = 0;
const queue: (() => void)[] = [];
const probes: Record<Lang, [string, string, string]> = {
  c: ['GCC', 'main.c', '#include <stdio.h>\n#include <features.h>\nint main(){printf("gcc %s",__VERSION__);}'],
  cpp: ['G++', 'main.cpp', '#include <cstdio>\nint main(){printf("g++ %s",__VERSION__);}'],
  python: ['CPython', 'main.py', 'import sys;print("Python",sys.version.split()[0])'],
  java: ['OpenJDK', 'Main.java', 'public class Main{public static void main(String[] a){System.out.print("Java "+System.getProperty("java.version"));}}'],
  javascript: ['Node.js', 'main.js', 'process.stdout.write("Node "+process.version)'],
};
const debugProbes = [
  { id: 'pydbg', name: 'Python debugger (bdb)', language: 'python', entry: 'probe.py', line: 2, version: 'bdb (stdlib)',
    code: 'answer = 42\nprint(answer)\n' },
  { id: 'jdi', name: 'Java debugger (JDI)', language: 'java', entry: 'Probe.java', line: 3, version: 'JDI (JavaDbg)',
    code: 'public class Probe {\n  public static void main(String[] args) {\n    int answer = 42;\n    System.out.println(answer);\n  }\n}\n' },
];
const lspProbes: { id: string; name: string; language: Lang; file: string; code: string; line: number; character: number; expect: string; bin: string; args: string[] }[] = [
  { id: 'clangd', name: 'clangd (C / C++ language server)', language: 'c', file: 'probe.c', line: 2, character: 5, expect: 'answer', bin: 'clangd', args: ['--version'],
    code: '#include <stdio.h>\n\nint answer(void) {\n  return 42;\n}\n\nint main(void) {\n  printf("%d\\n", answer());\n  return 0;\n}\n' },
  { id: 'pylsp', name: 'pylsp (Python language server)', language: 'python', file: 'probe.py', line: 0, character: 5, expect: 'answer', bin: 'pylsp', args: ['--version'],
    code: 'def answer():\n    return 42\n\nprint(answer())\n' },
  { id: 'jdtls', name: 'Eclipse JDT LS (Java language server)', language: 'java', file: 'Probe.java', line: 1, character: 24, expect: 'answer', bin: '', args: [],
    code: 'public class Probe {\n    public static int answer() {\n        return 42;\n    }\n}\n' },
  { id: 'tsserver', name: 'TypeScript language server (JavaScript)', language: 'javascript', file: 'probe.js', line: 0, character: 11, expect: 'answer', bin: 'typescript-language-server', args: ['--version'],
    code: 'function answer() {\n  return 42;\n}\nconsole.log(answer());\n' },
];

async function lspCheck(p: typeof lspProbes[number]): Promise<{ installed: boolean; verified: boolean; version: string | null; detail: string }> {
  const [status, out] = await lsp('start', { language: p.language, files: [{ name: p.file, content: p.code }] });
  if (status !== 200) return { installed: false, verified: false, version: null, detail: String((out as any)?.error ?? 'Could not start the language server') };
  const { id, version: reported } = out as { id: string; version?: string };
  let version: string | null = reported || null;
  try {
    if (!version && p.bin) version = (await toolVersion(p.bin, p.args)).version || null;
    const [, opened] = await lsp('request', { id, method: 'textDocument/didOpen', params: { file: p.file, text: p.code } }) as [number, any];
    if (opened?.error) return { installed: true, verified: false, version, detail: String(opened.error) };
    const [rstatus, r] = await lsp('request', { id, method: 'textDocument/hover', params: { file: p.file, line: p.line, character: p.character } }) as [number, any];
    const text = r?.result?.text;
    if (rstatus === 200 && typeof text === 'string' && text.includes(p.expect)) {
      const first = text.split('\n').map((l: string) => l.replace(/[#`*]/g, '').trim()).find(Boolean) ?? '';
      return { installed: true, verified: true, version, detail: `Real session: hover at ${p.file}:${p.line + 1} returned "${first.slice(0, 80)}"` };
    }
    return { installed: true, verified: false, version, detail: String(r?.error ?? 'Hover returned no information for the probe symbol') };
  } finally {
    await lsp('stop', { id });
  }
}

async function sessionCheck(language: string, entry: string, line: number, code: string): Promise<{ verified: boolean; detail: string }> {
  const [status, out] = await debug('start', { language, entry, files: [{ name: entry, content: code }], breakpoints: { [entry]: [line] }, watches: [] });
  if (status !== 200) return { verified: false, detail: String((out as any)?.error ?? 'Could not start debug session') };
  const id = (out as any).id as string;
  try {
    let after = 0;
    for (let i = 0; i < 200; i++) {
      const [, r] = await debug('poll', { id, after }) as [number, any];
      if (r.error) return { verified: false, detail: r.error };
      after += r.events.length;
      for (const e of r.events) {
        if (e.event === 'stopped') {
          const got = e.stack?.[0]?.line;
          return got === line && String(e.reason).startsWith('breakpoint')
            ? { verified: true, detail: `Real debug session stopped at ${entry}:${got}` }
            : { verified: false, detail: `Stopped at unexpected location (${e.reason} line ${got})` };
        }
        if (e.event === 'closed') return { verified: false, detail: 'Session closed before hitting the breakpoint' };
      }
      await new Promise(r => setTimeout(r, 100));
    }
    return { verified: false, detail: 'Timed out waiting for the debugger' };
  } finally {
    await debug('stop', { id });
    for (let i = 0; i < 30; i++) {
      const [, r] = await debug('poll', { id, after: 0 }) as [number, any];
      if (r.error || r.events?.some((e: any) => e.event === 'closed')) break;
      await new Promise(r => setTimeout(r, 100));
    }
  }
}

async function dependencyChecks() {
  const checks: any[] = [];
  // The compiler manager (worker image info + toolchain detect/verify probes) runs alongside the other checks.
  const managerPromise = compilerManager();
  for (const [language, [name, file, code]] of Object.entries(probes)) {
    const r = await run({ language: language as Lang, entry: file, files: [{ name: file, content: code }] });
    const ok = r.status === 'success';
    checks.push({ id: language, kind: 'compiler', name, version: ok ? r.stdout.trim() : null, installed: ok, verified: ok,
      detail: ok ? (r.stderr.trim() || '') : (r.stderr.trim() || r.status), platform: 'Linux worker container' });
  }
  const gdb = await toolVersion('gdb', ['--version']);
  const cProbe = await sessionCheck('c', 'probe.c', 3, '#include <stdio.h>\nint main(void) {\n  int answer = 42;\n  printf("%d\\n", answer);\n  return 0;\n}\n');
  checks.push({ id: 'gdb', kind: 'debugger', name: 'GDB (C debugger)', version: gdb.ok ? gdb.version : null, installed: gdb.ok && gdb.version.length > 0,
    verified: gdb.ok && cProbe.verified, detail: cProbe.verified ? cProbe.detail : (cProbe.detail || gdb.detail), platform: 'Linux worker container' });
  const cppProbe = await sessionCheck('cpp', 'probe.cpp', 4, '#include <iostream>\nint main() {\n  int answer = 42;\n  std::cout << answer << "\\n";\n  return 0;\n}\n');
  checks.push({ id: 'cppdbg', kind: 'debugger', name: 'GDB (C++ debugger)', version: gdb.ok ? gdb.version : null, installed: gdb.ok && gdb.version.length > 0,
    verified: gdb.ok && cppProbe.verified, detail: cppProbe.verified ? cppProbe.detail : (cppProbe.detail || gdb.detail), platform: 'Linux worker container' });
  const nodeVersion = await toolVersion('node', ['--version']);
  const jsProbe = await sessionCheck('javascript', 'probe.js', 2, 'const answer = 42;\nconst doubled = answer * 2;\nconsole.log(doubled);\n');
  checks.push({ id: 'nodeinsp', kind: 'debugger', name: 'JavaScript debugger (Node inspector)', version: jsProbe.verified ? `Node inspector (${nodeVersion.version})` : null,
    installed: jsProbe.verified, verified: jsProbe.verified, detail: jsProbe.detail, platform: 'Linux worker container' });
  for (const p of debugProbes) {
    const r = await sessionCheck(p.language, p.entry, p.line, p.code);
    checks.push({ id: p.id, kind: 'debugger', name: p.name, version: r.verified ? p.version : null, installed: r.verified, verified: r.verified,
      detail: r.detail, platform: 'Linux worker container' });
  }
  for (const p of lspProbes) {
    const r = await lspCheck(p);
    checks.push({ id: p.id, kind: 'language-server', name: p.name, version: r.installed ? r.version : null, installed: r.installed, verified: r.verified,
      detail: r.detail, platform: 'Linux worker container' });
  }
  const manager = await managerPromise;
  for (const [id, name] of [['clang', 'Clang'], ['clangpp', 'Clang++'], ['jdk25', 'OpenJDK 25']] as [string, string][]) {
    const t = manager.tools.find(x => x.id === id);
    checks.push({ id, kind: 'compiler', name, version: t?.version ?? null, installed: !!t?.installed, verified: !!t?.verified,
      detail: t?.detail ?? 'Toolchain was not reported by the compiler manager', platform: 'Linux worker container' });
  }
  return { checkedAt: new Date().toISOString(), workerImage: 'uncode-worker', checks,
    toolchains: { checkedAt: manager.checkedAt, worker: manager.worker, tools: manager.tools, groups: manager.groups, policy: manager.policy } };
}

// Crash recovery: sessions left behind by a runner that was killed are removed on startup.
function sweepOrphans() {
  execFile('docker', ['ps', '-aq', '--filter', 'label=uncode.role'], (err, out) => {
    const ids = String(out || '').trim().split(/\s+/).filter(Boolean);
    if (ids.length) execFile('docker', ['rm', '-f', ...ids], () => {});
  });
  readdir(tmpdir()).then(async names => {
    for (const n of names) {
      if (!/^uncode-(?:dbg|term|lsp|sh)-/.test(n)) continue;
      try {
        const st = await stat(join(tmpdir(), n));
        if (Date.now() - st.mtimeMs > 3_600_000) await rm(join(tmpdir(), n), { recursive: true, force: true });
      } catch {}
    }
  }).catch(() => {});
}
sweepOrphans();

const googleCfg = googleConfig();
const requireAuth = /^(1|true|yes)$/i.test(process.env.UNCODE_REQUIRE_AUTH ?? '');
const oauthStates = new Map<string, number>();
const OAUTH_STATE_MS = 10 * 60_000;
const redirect = (res: ServerResponse, location: string) => res.writeHead(302, { location }).end();

function googleStart(res: ServerResponse) {
  if (!googleConfigured(googleCfg)) {
    return redirect(res, `${googleCfg.publicUrl}/workspace#login_error=` + encodeURIComponent('Google login is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the runner.'));
  }
  const now = Date.now();
  for (const [k, v] of oauthStates) if (v < now) oauthStates.delete(k);
  const state = randomBytes(16).toString('hex');
  oauthStates.set(state, now + OAUTH_STATE_MS);
  redirect(res, googleAuthUrl(googleCfg, state));
}

async function googleCallback(url: URL, res: ServerResponse) {
  const back = (hash: string) => redirect(res, `${googleCfg.publicUrl}/workspace#${hash}`);
  const err = (msg: string) => back('login_error=' + encodeURIComponent(msg));
  if (url.searchParams.get('error')) return err('Google sign-in was cancelled');
  const state = url.searchParams.get('state') ?? '';
  const expires = oauthStates.get(state);
  oauthStates.delete(state);
  if (!expires || expires < Date.now()) return err('Google sign-in expired. Try again.');
  const code = url.searchParams.get('code') ?? '';
  if (!code) return err('Google did not return an authorization code');
  try {
    const g = await googleUser(googleCfg, code);
    const [status, out] = oauthLogin('google', g.sub, g.email, g.name);
    if (status !== 200) return err('Sign-in failed');
    return back('token=' + encodeURIComponent(out.token) + '&name=' + encodeURIComponent(out.name));
  } catch (e) {
    return err(String((e as Error)?.message ?? e).slice(0, 160));
  }
}

createServer(async (req, res) => {
  const send = (code: number, body: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/health') return send(200, { ok: true });
    if (req.method === 'GET' && url.pathname === '/account/google/start') return googleStart(res);
    if (req.method === 'GET' && url.pathname === '/account/google/callback') return await googleCallback(url, res);
    const open = url.pathname === '/account/login' || url.pathname === '/account/register';
    if (requireAuth && !open && !sessionUser(req.headers.authorization)) return send(401, { error: 'Log in first' });
    if (req.method === 'GET' && url.pathname === '/compilers') return send(200, await dependencyChecks());
    if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) return send(404, { error: 'Not found' });
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      if ((size += c.length) > 400_000) return send(413, { error: 'Request too large' });
      chunks.push(c);
    }
    let body: any;
    try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { return send(400, { error: 'Invalid JSON' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return send(400, { error: 'Invalid request' });
    if (req.url === '/stop') {
      const c = typeof body.id === 'string' ? jobs.get(body.id) : undefined;
      if (c) { c.stopped = true; c.kill?.(); }
      return send(200, {});
    }
    if (req.url?.startsWith('/debug/')) { const [code, out] = await debug(req.url.slice(7), body); return send(code, out); }
    if (req.url?.startsWith('/lsp/')) { const [code, out] = await lsp(req.url.slice(5), body); return send(code, out); }
    if (req.url?.startsWith('/account/')) { const [code, out] = account(req.url.slice(9), body, req.headers.authorization); return send(code, out); }
    if (req.url?.startsWith('/projects/')) { const [code, out] = projects(req.url.slice(10), body); return send(code, out); }
    if (req.url?.startsWith('/term/')) { const [code, out] = await terminal(req.url.slice(6), body); return send(code, out); }
    if (req.url?.startsWith('/shell/')) { const [code, out] = await shell(req.url.slice(7), body); return send(code, out); }
    if (req.url !== '/run' && req.url !== '/compile') return send(404, { error: 'Not found' });
    const compileOnly = req.url === '/compile';
    const problem = validate(body);
    if (problem || typeof body.id !== 'string' || !/^[\w-]{1,64}$/.test(body.id) || jobs.has(body.id)) return send(400, { error: problem ?? 'Invalid id' });
    if (jobs.size >= 24) return send(429, { error: 'Queue is full. Try again shortly.' });
    const ctl: Control = { stopped: false };
    jobs.set(body.id, ctl);
    try {
      if (active >= 4) await new Promise<void>(go => queue.push(go));
      else active++;
      try {
        const job: Job = { language: body.language, entry: body.entry, files: body.files, stdin: body.stdin, compileOnly, options: body.options };
        const result = await run(job, ctl);
        if (!compileOnly) record(req.headers.authorization, job, result);
        send(200, result);
      } finally {
        const next = queue.shift();
        if (next) next(); else active--;
      }
    } finally { jobs.delete(body.id); }
  } catch (e) {
    send(500, { error: String(e) });
  }
}).on('error', e => { console.error('UNCODE runner failed to start:', e.message); process.exit(1); })
  .listen(PORT, '127.0.0.1', () => console.log(`UNCODE runner on 127.0.0.1:${PORT}`));
