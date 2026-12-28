import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4800 + Math.floor(Math.random() * 100);
const BASE = `http://127.0.0.1:${PORT}`;
const WEB = 'http://uncode.test';
const dir = mkdtempSync(join(tmpdir(), 'uncode-auth-test-'));
let server: ChildProcess, logs = '';
let stub: Server, stubUrl = '';

async function get(path: string, token?: string) {
  return fetch(BASE + path, { redirect: 'manual', headers: token ? { authorization: 'Bearer ' + token } : {} });
}
async function post(path: string, body: unknown, token?: string) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(body),
  });
  return { code: r.status, body: await r.json() as any };
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

before(async () => {
  stub = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const json = (code: number, body: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.url === '/token') {
      const p = new URLSearchParams(raw);
      if (p.get('client_id') !== 'cid' || p.get('client_secret') !== 'csecret') return json(401, { error: 'invalid_client' });
      const code = p.get('code') ?? '';
      if (!['good', 'unverified'].includes(code)) return json(400, { error: 'invalid_grant' });
      return json(200, { access_token: 'at-' + code, token_type: 'Bearer' });
    }
    if (req.url === '/userinfo') {
      if (req.headers.authorization === 'Bearer at-good') return json(200, { sub: 'g-1', email: 'Test.User@gmail.com', email_verified: true, name: 'Test User' });
      if (req.headers.authorization === 'Bearer at-unverified') return json(200, { sub: 'g-2', email: 'other@gmail.com', email_verified: false });
      return json(401, { error: 'invalid_token' });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(r => stub.listen(0, '127.0.0.1', () => r()));
  stubUrl = `http://127.0.0.1:${(stub.address() as any).port}`;
  server = spawn(process.execPath, ['server.ts'], {
    cwd: import.meta.dirname,
    env: {
      ...process.env, UNCODE_PORT: String(PORT), UNCODE_DB: join(dir, 'auth.db'), UNCODE_REQUIRE_AUTH: '1',
      UNCODE_PUBLIC_URL: WEB, GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret',
      GOOGLE_AUTH_URL: stubUrl + '/auth', GOOGLE_TOKEN_URL: stubUrl + '/token', GOOGLE_USERINFO_URL: stubUrl + '/userinfo',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout!.on('data', d => { logs += d; });
  server.stderr!.on('data', d => { logs += d; });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(BASE + '/health')).ok) return; } catch {}
    await sleep(100);
  }
  throw new Error('server did not start: ' + logs);
});
after(() => {
  server?.kill();
  stub?.close();
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
});

test('UNCODE_REQUIRE_AUTH gates every endpoint except health and sign-in', async () => {
  assert.equal((await get('/health')).status, 200);
  assert.equal((await post('/projects/list', {})).code, 401);
  assert.equal((await post('/run', { id: 'x', language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: 'print(1)' }] })).code, 401);
  assert.equal((await post('/debug/start', {})).code, 401);
  assert.equal((await post('/lsp/start', {})).code, 401);
  assert.equal((await post('/term/start', {})).code, 401);
  assert.equal((await post('/shell/info', {})).code, 401);
  assert.equal((await post('/account/logout', {})).code, 401);
  assert.equal((await get('/compilers')).status, 401);
  assert.equal((await get('/compilers', 'forged-token')).status, 401);

  const reg = await post('/account/register', { name: 'dave', password: 'long-password-1' });
  assert.equal(reg.code, 200);
  assert.equal((await post('/projects/list', {}, reg.body.token)).code, 200);
  assert.equal((await post('/account/logout', {}, reg.body.token)).code, 200);
  assert.equal((await post('/projects/list', {}, reg.body.token)).code, 401);
});

test('Google sign-in redirects, creates a session and rejects invalid callbacks', async () => {
  const start = await get('/account/google/start');
  assert.equal(start.status, 302);
  const loc = new URL(start.headers.get('location')!);
  assert.equal(loc.origin + loc.pathname, stubUrl + '/auth');
  assert.equal(loc.searchParams.get('client_id'), 'cid');
  assert.equal(loc.searchParams.get('redirect_uri'), WEB + '/api/account/google/callback');
  assert.equal(loc.searchParams.get('state')!.length, 32);
  const state = loc.searchParams.get('state')!;

  const cb = await get(`/account/google/callback?code=good&state=${state}`);
  assert.equal(cb.status, 302);
  const back = new URL(cb.headers.get('location')!);
  assert.equal(back.origin + back.pathname, WEB + '/workspace');
  const frag = new URLSearchParams(back.hash.slice(1));
  const token = frag.get('token')!;
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(frag.get('name'), 'testuser');
  assert.equal((await post('/projects/list', {}, token)).code, 200);
  assert.equal((await post('/run', { id: 'bad', language: 'nope' }, token)).code, 400);

  const replay = await get(`/account/google/callback?code=good&state=${state}`);
  assert.equal(replay.status, 302);
  assert.match(new URL(replay.headers.get('location')!).hash, /^#login_error=/);
  assert.equal(new URLSearchParams(new URL(replay.headers.get('location')!).hash.slice(1)).get('token'), null);

  const bogus = await get('/account/google/callback?code=good&state=bogus');
  assert.match(new URL(bogus.headers.get('location')!).hash, /^#login_error=/);

  const denied = await get('/account/google/callback?error=access_denied');
  assert.match(new URL(denied.headers.get('location')!).hash, /^#login_error=/);

  const s2 = new URL((await get('/account/google/start')).headers.get('location')!).searchParams.get('state')!;
  const unverified = await get(`/account/google/callback?code=unverified&state=${s2}`);
  const h = new URL(unverified.headers.get('location')!).hash;
  assert.match(h, /^#login_error=/);
  assert.equal(new URLSearchParams(h.slice(1)).get('token'), null);
});
