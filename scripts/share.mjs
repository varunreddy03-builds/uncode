// Starts a temporary public HTTPS link (Cloudflare Quick Tunnel) to the running UNCODE app.
// Usage: npm start (in one window), then: node scripts/share.mjs
// The link includes a secret key; keep it private. Stops when you press Ctrl+C or close this window.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const ROOT = resolve(import.meta.dirname, '..');
const PORT = Number(process.env.PORT) || 3000;
const KEY_FILE = join(ROOT, '.uncode-access-key');
const CF_DIR = join(ROOT, 'tools', 'bin');
const CF = join(CF_DIR, 'cloudflared.exe');
const CF_URL = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';

function getKey() {
  const fromEnv = (process.env.UNCODE_ACCESS_KEY || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const k = readFileSync(KEY_FILE, 'utf8').trim();
    if (k) return k;
  } catch {}
  const k = randomBytes(24).toString('base64url');
  writeFileSync(KEY_FILE, k + '\n');
  return k;
}

async function ensureCloudflared() {
  if (existsSync(CF)) return;
  mkdirSync(CF_DIR, { recursive: true });
  console.log('Downloading cloudflared (about 56 MB, one time)...');
  const r = await fetch(CF_URL);
  if (!r.ok || !r.body) throw new Error(`cloudflared download failed (HTTP ${r.status})`);
  const tmp = CF + '.download';
  try {
    await pipeline(Readable.fromWeb(r.body), createWriteStream(tmp));
    renameSync(tmp, CF);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

async function serverUp() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(3000) });
    return r.ok;
  } catch {
    return false;
  }
}

const key = getKey();
await ensureCloudflared();
if (!(await serverUp())) {
  console.error(`UNCODE is not running on http://127.0.0.1:${PORT}.`);
  console.error('Start it first in another window:  npm start');
  console.error('Then run this script again:       node scripts/share.mjs');
  process.exit(1);
}

const cf = spawn(CF, ['tunnel', '--url', `http://127.0.0.1:${PORT}`, '--no-autoupdate'], {
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
let stopped = false;
const stop = () => {
  if (stopped) return;
  stopped = true;
  try { cf.kill(); } catch {}
  setTimeout(() => process.exit(0), 300);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
cf.on('exit', (code) => {
  if (stopped) return;
  console.error(`cloudflared stopped unexpectedly (exit code ${code}).`);
  process.exit(1);
});

let publicUrl = '';
let buf = '';
const onText = (chunk) => {
  buf += chunk.toString('utf8');
  if (!publicUrl) {
    const m = buf.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m) {
      publicUrl = m[0];
      buf = '';
      void announce();
    }
    return;
  }
  if (/ERR |failed to|error=/i.test(chunk.toString('utf8'))) console.error('[tunnel]', chunk.toString('utf8').trim().slice(0, 300));
};
cf.stdout.on('data', onText);
cf.stderr.on('data', onText);

async function announce() {
  console.log('');
  console.log('Public link (share this — it works on phones and needs no downloads):');
  console.log(`  ${publicUrl}/?key=${key}`);
  console.log('');
  console.log('Waiting for the public link to answer (Cloudflare DNS can take up to a minute)...');
  const end = Date.now() + 150000;
  let live = false;
  while (Date.now() < end && !stopped) {
    try {
      const r = await fetch(`${publicUrl}/?key=${key}`, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
      if (r.status === 302 || r.status === 200) { live = true; break; }
    } catch {}
    await new Promise(res => setTimeout(res, 3000));
  }
  if (live) console.log('LIVE: the public link is answering now.');
  else console.log('The tunnel is up, but the public link has not answered yet. Keep this window open and try again in a minute.');
  console.log('');
  console.log('WARNING: anyone with this link can run code and terminal commands on THIS computer');
  console.log('with your Windows account. Share it only with people you trust.');
  console.log('Keep this window open while sharing. Press Ctrl+C to stop.');
}
