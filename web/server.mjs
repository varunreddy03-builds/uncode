// Single-process entry point: one HTTP server on 127.0.0.1 that answers /api/* with the
// bundled toolchain engine (server/api.ts) and everything else with the built Next.js UI.
import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import next from 'next';
import { handleApi, initServer, shutdownSessions } from '../server/api.ts';

const port = Number(process.env.PORT) || 3000;
const host = '127.0.0.1';
const KEY_FILE = join(import.meta.dirname, '..', '.uncode-access-key');

// Requests coming through a tunnel (not straight to 127.0.0.1) must carry the access key;
// direct local requests are unaffected.
function accessKey() {
  if (process.env.UNCODE_ACCESS_KEY) return process.env.UNCODE_ACCESS_KEY.trim();
  try { return readFileSync(KEY_FILE, 'utf8').trim(); } catch { return ''; }
}

function sameKey(a, b) {
  if (!a || !b) return false;
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

function cookieValue(header, name) {
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

function gate(req, res, url) {
  const key = accessKey();
  if (!key) return true;
  const hostHdr = String(req.headers.host || '').toLowerCase();
  const local = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(hostHdr);
  const proxied = !local || Boolean(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);
  if (!proxied) return true;
  if (sameKey(cookieValue(req.headers.cookie, 'uncode_key'), key)) return true;
  const q = url.searchParams.get('key');
  if (q && sameKey(q, key)) {
    const clean = new URL(url);
    clean.searchParams.delete('key');
    const https = req.headers['x-forwarded-proto'] === 'https' || String(req.headers['cf-visitor'] || '').includes('https');
    res.writeHead(302, {
      location: clean.pathname + clean.search,
      'set-cookie': `uncode_key=${key}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${https ? '; Secure' : ''}`,
      'cache-control': 'no-store',
    });
    res.end();
    return false;
  }
  res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>UNCODE</title></head><body style="font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;padding:2rem"><h2>UNCODE — access key required</h2><p>Open the full share link (it includes a key) to use this app.</p></body></html>');
  return false;
}

const app = next({ dev: false, dir: import.meta.dirname });
const handle = app.getRequestHandler();
await app.prepare();
initServer();

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    if (!gate(req, res, url)) return;
    if (await handleApi(req, res)) return;
  } catch (e) {
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: String(e?.message ?? e) }));
    return;
  }
  handle(req, res);
});

server.listen(port, host, () => {
  console.log(`UNCODE is running at http://${host}:${port}`);
  if (accessKey()) console.log('Share-link access key is enabled for requests arriving through a tunnel.');
});

const shutdown = () => {
  shutdownSessions();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
