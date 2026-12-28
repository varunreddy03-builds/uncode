import { spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { APP_ROOT, childEnv } from './tools.ts';
import { killTree } from './run.ts';

const MAX_OUTPUT = 1_000_000;
const TIMEOUT_MS = 60_000;

type Exec = { child?: ChildProcess; stopped: boolean; timedOut: boolean; overflow: boolean };
const running = new Map<string, Exec>();

export function stopTerminal(id: string): boolean {
  const e = running.get(id);
  if (!e) return false;
  e.stopped = true;
  killTree(e.child?.pid);
  return true;
}

export function stopAllTerminal() {
  for (const e of running.values()) { e.stopped = true; killTree(e.child?.pid); }
}

function isDir(p: string): boolean {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

export type TermResult = { cwd: string; stdout: string; stderr: string; exitCode: number | null; timedOut: boolean; stopped: boolean; overflow: boolean; cleared?: boolean };

export async function termExec(body: any, hooks?: { onData?: (stream: 'out' | 'err', text: string) => void }): Promise<[number, TermResult | { error: string }]> {
  if (typeof body?.id !== 'string' || !/^[\w-]{1,64}$/.test(body.id)) return [400, { error: 'Invalid id' }];
  if (typeof body.command !== 'string') return [400, { error: 'Command must be text' }];
  const command = body.command.trim();
  if (!command) return [400, { error: 'Type a command to run' }];
  if (command.length > 4000) return [400, { error: 'Command is too long' }];
  let cwd = typeof body.cwd === 'string' && isAbsolute(body.cwd) && isDir(body.cwd) ? resolve(body.cwd) : APP_ROOT;
  if (running.has(body.id)) return [400, { error: 'This command is already running' }];
  if (running.size >= 4) return [429, { error: 'Too many terminal commands running' }];

  const cd = /^cd(?:\s+(.*))?$/i.exec(command);
  if (cd) {
    let target = (cd[1] ?? '').trim().replace(/^["']|["']$/g, '');
    if (!target || target === '~') target = homedir();
    const next = isAbsolute(target) ? resolve(target) : resolve(cwd, target);
    if (!isDir(next)) return [200, { cwd, stdout: '', stderr: `cd: no such directory: ${target}\n`, exitCode: 1, timedOut: false, stopped: false, overflow: false }];
    return [200, { cwd: next, stdout: '', stderr: '', exitCode: 0, timedOut: false, stopped: false, overflow: false }];
  }

  const e: Exec = { stopped: false, timedOut: false, overflow: false };
  running.set(body.id, e);
  const result = await new Promise<TermResult>((resolvePromise) => {
    const win = process.platform === 'win32';
    const child = win
      ? spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Continue'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${command}`], { cwd, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      : spawn('/bin/sh', ['-c', command], { cwd, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    e.child = child;
    let stdout = '', stderr = '', bytes = 0;
    const timer = setTimeout(() => { e.timedOut = true; killTree(child.pid); }, TIMEOUT_MS);
    const onData = (which: 'out' | 'err') => (d: Buffer) => {
      const text = d.toString('utf8');
      const room = MAX_OUTPUT - bytes;
      if (d.length > room) {
        bytes = MAX_OUTPUT;
        e.overflow = true;
        if (room > 0) {
          const part = text.slice(0, room);
          if (which === 'out') stdout += part; else stderr += part;
          hooks?.onData?.(which, part);
        }
        killTree(child.pid);
        return;
      }
      bytes += d.length;
      if (which === 'out') stdout += text; else stderr += text;
      hooks?.onData?.(which, text);
    };
    child.stdout?.on('data', onData('out'));
    child.stderr?.on('data', onData('err'));
    const finish = (exitCode: number | null, extraErr = '') => {
      clearTimeout(timer);
      running.delete(body.id);
      const result: TermResult = { cwd, stdout: stdout.slice(0, MAX_OUTPUT), stderr: (stderr + extraErr).slice(0, MAX_OUTPUT), exitCode, timedOut: e.timedOut, stopped: e.stopped, overflow: e.overflow };
      resolvePromise(result);
    };
    child.on('error', (err) => finish(null, err.message));
    child.on('close', (code) => finish(code));
  });
  return [200, result];
}
