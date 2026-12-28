import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { goodPath } from './paths.ts';

export const db = new DatabaseSync(process.env.UNCODE_DB ?? 'uncode.db');
db.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT UNIQUE, salt BLOB, hash BLOB);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user TEXT REFERENCES users(id) ON DELETE CASCADE, expires INTEGER);
CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, user TEXT REFERENCES users(id) ON DELETE CASCADE, name TEXT, files TEXT);
CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY, user TEXT REFERENCES users(id) ON DELETE CASCADE, at TEXT, data TEXT);
CREATE TABLE IF NOT EXISTS oauth(provider TEXT, sub TEXT, user TEXT REFERENCES users(id) ON DELETE CASCADE, email TEXT, PRIMARY KEY(provider, sub));`);
const sql = (q: string) => db.prepare(q);
const digest = (t: string) => createHash('sha256').update(t).digest('hex');
const bearer = (header = '') => header.replace(/^Bearer\s+/i, '').trim();
const userOf = (header = '') => (sql('SELECT user FROM sessions WHERE token=? AND expires>?').get(digest(bearer(header)), Date.now()) as any)?.user as string | undefined;
const goodFiles = (f: any) => !!f && !Array.isArray(f) && typeof f === 'object' && Object.keys(f).length > 0 && Object.keys(f).length <= 20 && JSON.stringify(f).length <= 300_000 &&
  Object.entries(f).every(([n, c]) => goodPath(n) && typeof c === 'string');
const failures = new Map<string, { n: number; until: number }>();
const dummySalt = Buffer.alloc(16);

export const sessionUser = (header = '') => userOf(header);

function newSession(userId: string): string {
  const t = randomBytes(32).toString('hex');
  sql('INSERT INTO sessions VALUES(?,?,?)').run(digest(t), userId, Date.now() + 7 * 864e5);
  return t;
}

/** Sign in (or sign up) through an external identity provider such as Google. */
export function oauthLogin(provider: string, sub: string, email: string, _displayName: string): [number, { token: string; name: string }] {
  let userId = (sql('SELECT user FROM oauth WHERE provider=? AND sub=?').get(provider, sub) as any)?.user as string | undefined;
  if (!userId) {
    const raw = email.split('@')[0].replace(/[^\w]/g, '').slice(0, 24);
    const stem = raw.length >= 3 ? raw : (raw + 'user').slice(0, 24);
    let name = stem;
    for (let i = 1; sql('SELECT 1 FROM users WHERE name=?').get(name); i++) name = `${stem.slice(0, 26)}_${i}`.slice(0, 30);
    userId = randomUUID();
    sql('INSERT INTO users(id,name,salt,hash) VALUES(?,?,NULL,NULL)').run(userId, name);
    sql('INSERT INTO oauth(provider,sub,user,email) VALUES(?,?,?,?)').run(provider, sub, userId, email);
  }
  const name = (sql('SELECT name FROM users WHERE id=?').get(userId) as any).name as string;
  return [200, { token: newSession(userId), name }];
}

export function record(token: string | undefined, job: any, r: any) {
  const user = userOf(token);
  if (!user) return;
  const stdin = typeof job.stdin === 'string' ? job.stdin.slice(0, 65_536) : undefined;
  const data = { name: job.entry, language: job.language, status: r.status, stdout: r.stdout.slice(0, 20_000), stderr: r.stderr.slice(0, 20_000), ms: r.ms, stdin, files: job.files };
  sql('INSERT INTO history(user,at,data) VALUES(?,?,?)').run(user, new Date().toISOString(), JSON.stringify(data));
  sql('DELETE FROM history WHERE user=? AND id NOT IN (SELECT id FROM history WHERE user=? ORDER BY id DESC LIMIT 100)').run(user, user);
}

export function account(action: string, b: any, token?: string): [number, unknown] {
  if (action === 'register' || action === 'login') {
    const { name, password } = b;
    if (typeof name !== 'string' || !/^\w{3,30}$/.test(name) || typeof password !== 'string' || password.length < 10 || password.length > 200)
      return [400, { error: 'Name: 3 to 30 letters or digits. Password: at least 10 characters.' }];
    let user = sql('SELECT * FROM users WHERE name=?').get(name) as any;
    if (action === 'register') {
      if (user) return [409, { error: 'Name is taken' }];
      const salt = randomBytes(16);
      user = { id: randomUUID() };
      sql('INSERT INTO users VALUES(?,?,?,?)').run(user.id, name, salt, scryptSync(password, salt, 32));
    } else {
      const f = failures.get(name);
      if (f && f.n >= 5 && f.until > Date.now()) return [429, { error: 'Too many attempts. Wait 5 minutes.' }];
      const hash = scryptSync(password, user?.salt ?? dummySalt, 32);
      if (!user || !user.salt || !user.hash || !timingSafeEqual(user.hash, hash)) {
        failures.set(name, { n: f && f.until > Date.now() ? f.n + 1 : 1, until: Date.now() + 300_000 });
        return [401, { error: 'Wrong name or password' }];
      }
      failures.delete(name);
    }
    return [200, { token: newSession(user.id) }];
  }
  const user = userOf(token);
  if (!user) return [401, { error: 'Log in first' }];
  if (action === 'logout') sql('DELETE FROM sessions WHERE token=?').run(digest(bearer(token!)));
  else if (action === 'delete') sql('DELETE FROM users WHERE id=?').run(user);
  else if (action === 'list') return [200, {
    projects: sql('SELECT id,name FROM projects WHERE user=? ORDER BY name').all(user),
    history: (sql('SELECT id,at,data FROM history WHERE user=? ORDER BY id DESC').all(user) as any[]).map(h => ({ id: h.id, at: h.at, ...JSON.parse(h.data) })),
  }];
  else if (action === 'save') {
    if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 80 || !goodFiles(b.files)) return [400, { error: 'Invalid project' }];
    const files = JSON.stringify(b.files);
    if ((sql('SELECT count(*) n FROM projects WHERE user=?').get(user) as any).n >= 50) return [400, { error: 'Limit of 50 projects' }];
    sql('INSERT INTO projects VALUES(?,?,?,?)').run(randomUUID(), user, b.name, files);
  } else if (['open', 'rename', 'remove', 'update'].includes(action)) {
    const p = sql('SELECT * FROM projects WHERE id=? AND user=?').get(String(b.id), user) as any;
    if (!p) return [404, { error: 'Project not found' }];
    if (action === 'open') return [200, { name: p.name, files: JSON.parse(p.files) }];
    if (action === 'remove') sql('DELETE FROM projects WHERE id=?').run(p.id);
    else if (action === 'rename' && typeof b.name === 'string' && b.name.trim() && b.name.length <= 80) sql('UPDATE projects SET name=? WHERE id=?').run(b.name, p.id);
    else if (action === 'update' && goodFiles(b.files)) sql('UPDATE projects SET files=? WHERE id=?').run(JSON.stringify(b.files), p.id);
    else return [400, { error: 'Invalid request' }];
  } else return [404, { error: 'Not found' }];
  return [200, {}];
}
