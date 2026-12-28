import type { IncomingMessage, ServerResponse } from 'node:http';
import { runCode, stopJob } from './run.ts';
import { debug, stopAllDebug } from './debug.ts';
import { termExec, stopTerminal, stopAllTerminal } from './terminal.ts';
import { toolStatus, EXAMPLE, ensureJavaDbg, cleanupOldTemp, APP_ROOT } from './tools.ts';

const MAX_BODY = 400_000;

async function readJson(req: IncomingMessage): Promise<[string | null, any]> {
  if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) return ['Expected application/json', null];
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    if ((size += c.length) > MAX_BODY) return ['Request too large', null];
    chunks.push(c as Buffer);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) return ['Invalid request', null];
    return [null, body];
  } catch {
    return ['Invalid JSON', null];
  }
}

export function initServer() {
  ensureJavaDbg();
  cleanupOldTemp();
}

export function shutdownSessions() {
  stopAllDebug();
  stopAllTerminal();
}

export async function handleApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (!url.pathname.startsWith('/api/')) return false;
  const send = (code: number, body: unknown) => {
    if (res.headersSent) return;
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  };
  try {
    const route = url.pathname.slice(5);
    if (req.method === 'GET' && route === 'health') return send(200, { ok: true }), true;
    if (req.method === 'GET' && route === 'tools') {
      const status = toolStatus();
      return send(200, { ...status, root: APP_ROOT, examples: EXAMPLE }), true;
    }
    if (req.method !== 'POST') return send(404, { error: 'Not found' }), true;
    const [problem, body] = await readJson(req);
    if (problem) return send(400, { error: problem }), true;

    if (route === 'run') { const [code, out] = await runCode(body); return send(code, out), true; }
    if (route === 'stop') { stopJob(typeof body.id === 'string' ? body.id : ''); return send(200, {}), true; }
    if (route === 'debug' || route.startsWith('debug/')) {
      const action = route === 'debug' ? body.action : route.slice(6);
      const [code, out] = await debug(String(action), body);
      return send(code, out), true;
    }
    if (route === 'term/exec') {
      let started = false;
      const open = () => {
        if (started) return;
        started = true;
        res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
      };
      const write = (line: unknown) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(line) + '\n'); };
      const [code, out] = await termExec(body, {
        onData: (stream, text) => { open(); write({ type: 'chunk', stream, text }); },
      });
      if (code !== 200) {
        if (!started) return send(code, out), true;
        write({ type: 'error', error: (out as any).error ?? 'Command failed' });
        res.end();
        return true;
      }
      open();
      write({ type: 'done', ...(out as object) });
      res.end();
      return true;
    }
    if (route === 'term/stop') { stopTerminal(typeof body.id === 'string' ? body.id : ''); return send(200, {}), true; }
    return send(404, { error: 'Not found' }), true;
  } catch (e: any) {
    send(500, { error: String(e?.message ?? e) });
    return true;
  }
}
