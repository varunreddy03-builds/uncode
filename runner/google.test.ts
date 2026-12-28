import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';

process.env.UNCODE_DB = ':memory:';
const { oauthLogin, account, sessionUser } = await import('./store.ts');
import { googleConfig, googleAuthUrl, googleConfigured, googleUser } from './google.ts';

let stub: Server;
let stubUrl = '';
let profile: Record<string, unknown> = {};
let lastToken: Record<string, string> = {};

before(async () => {
  stub = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const json = (code: number, body: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.url === '/token') {
      const p = new URLSearchParams(raw);
      lastToken = Object.fromEntries(p);
      if (p.get('code') === 'good') return json(200, { access_token: 'tok-good', token_type: 'Bearer' });
      if (p.get('code') === 'empty') return json(200, { token_type: 'Bearer' });
      return json(400, { error: 'invalid_grant' });
    }
    if (req.url === '/userinfo') {
      if (req.headers.authorization !== 'Bearer tok-good') return json(401, { error: 'bad token' });
      return json(200, profile);
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(r => stub.listen(0, '127.0.0.1', () => r()));
  stubUrl = `http://127.0.0.1:${(stub.address() as any).port}`;
});
after(() => { stub.close(); });

const cfg = () => googleConfig({
  GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', UNCODE_PUBLIC_URL: 'https://uncode.example/',
  GOOGLE_AUTH_URL: stubUrl + '/auth', GOOGLE_TOKEN_URL: stubUrl + '/token', GOOGLE_USERINFO_URL: stubUrl + '/userinfo',
});

test('google config and authorization URL', () => {
  const local = googleConfig({ UNCODE_WEB_PORT: '3456' });
  assert.equal(local.publicUrl, 'http://127.0.0.1:3456');
  assert.equal(local.redirectUri, 'http://127.0.0.1:3456/api/account/google/callback');
  assert.equal(googleConfigured(local), false);
  assert.equal(local.authUrl, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(local.tokenUrl, 'https://oauth2.googleapis.com/token');
  assert.equal(local.userinfoUrl, 'https://openidconnect.googleapis.com/v1/userinfo');

  const c = cfg();
  assert.equal(googleConfigured(c), true);
  assert.equal(c.publicUrl, 'https://uncode.example');
  assert.equal(c.redirectUri, 'https://uncode.example/api/account/google/callback');
  const u = new URL(googleAuthUrl(c, 'state123'));
  assert.equal(u.origin + u.pathname, stubUrl + '/auth');
  assert.equal(u.searchParams.get('client_id'), 'cid');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://uncode.example/api/account/google/callback');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.equal(u.searchParams.get('scope'), 'openid email profile');
  assert.equal(u.searchParams.get('state'), 'state123');
  assert.equal(u.searchParams.get('prompt'), 'select_account');
});

test('googleUser exchanges the code and validates the profile', async () => {
  profile = { sub: 'sub-42', email: 'Alice.Smith@Gmail.com', email_verified: true, name: 'Alice Smith' };
  assert.deepEqual(await googleUser(cfg(), 'good'), { sub: 'sub-42', email: 'alice.smith@gmail.com', name: 'Alice Smith' });
  assert.deepEqual(lastToken, {
    code: 'good', client_id: 'cid', client_secret: 'csecret',
    redirect_uri: 'https://uncode.example/api/account/google/callback', grant_type: 'authorization_code',
  });

  profile = { sub: 'sub-42', email: 'noname@gmail.com', email_verified: true };
  assert.equal((await googleUser(cfg(), 'good')).name, 'noname');

  profile = { sub: 'sub-42', email: 'a@b.com', email_verified: false };
  await assert.rejects(googleUser(cfg(), 'good'), /not verified/);
  profile = { sub: 'sub-42', email: 'a@b.com' };
  await assert.rejects(googleUser(cfg(), 'good'), /not verified/);
  profile = { email: 'a@b.com', email_verified: true };
  await assert.rejects(googleUser(cfg(), 'good'), /account id/);
  profile = { sub: 'sub-42', email: 'not-an-email', email_verified: true };
  await assert.rejects(googleUser(cfg(), 'good'), /email address/);
  await assert.rejects(googleUser(cfg(), 'bad'), /HTTP 400/);
  await assert.rejects(googleUser(cfg(), 'empty'), /access_token/);
});

test('oauthLogin creates and reuses accounts', () => {
  const [s1, a] = oauthLogin('google', 'g-sub-1', 'alice.smith@gmail.com', 'Alice Smith');
  assert.equal(s1, 200);
  assert.equal(a.name, 'alicesmith');
  assert.match(a.token, /^[0-9a-f]{64}$/);
  assert.ok(sessionUser('Bearer ' + a.token));
  assert.deepEqual(account('list', {}, 'Bearer ' + a.token), [200, { projects: [], history: [] }]);

  const [s2, b] = oauthLogin('google', 'g-sub-1', 'alice.smith@gmail.com', 'Alice Smith');
  assert.equal(s2, 200);
  assert.equal(b.name, 'alicesmith');
  assert.notEqual(b.token, a.token);
  assert.ok(sessionUser('Bearer ' + a.token));
  assert.ok(sessionUser('Bearer ' + b.token));

  assert.equal(account('register', { name: 'bob', password: 'long-password-1' })[0], 200);
  const [, c] = oauthLogin('google', 'g-sub-2', 'bob@gmail.com', 'Bob');
  assert.equal(c.name, 'bob_1');

  const [, d] = oauthLogin('google', 'g-sub-3', 'ab@gmail.com', 'Ab');
  assert.equal(d.name, 'abuser');

  assert.equal(account('login', { name: 'alicesmith', password: 'long-password-1' })[0], 401);
});
