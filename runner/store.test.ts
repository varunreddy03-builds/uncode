import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.UNCODE_DB = ':memory:';
const { account, record } = await import('./store.ts');
const { validate } = await import('./runner.ts');
const { matches } = await import('../web/app/compare.ts');
const signup = (name: string) => (account('register', { name, password: 'long-password-1' })[1] as any).token as string;

test('projects persist and are private to their owner', () => {
  const a = signup('alice'), b = signup('bobby');
  assert.equal(account('save', { name: 'p', files: { 'main.py': '1' } }, a)[0], 200);
  const { id } = (account('list', {}, a)[1] as any).projects[0];
  for (const action of ['open', 'rename', 'remove', 'update']) assert.equal(account(action, { id, name: 'x', files: {} }, b)[0], 404);
  assert.equal((account('open', { id }, a)[1] as any).files['main.py'], '1');
});
test('authentication', () => {
  signup('carol');
  assert.equal(account('register', { name: 'carol', password: 'long-password-1' })[0], 409);
  assert.equal(account('login', { name: 'carol', password: 'long-password-1' })[0], 200);
  assert.equal(account('list', {}, 'forged')[0], 401);
  for (let i = 0; i < 5; i++) assert.equal(account('login', { name: 'carol', password: 'wrong-password' })[0], 401);
  assert.equal(account('login', { name: 'carol', password: 'wrong-password' })[0], 429);
});
test('history is stored and account deletion ends access', () => {
  const t = signup('dave');
  record(t, { entry: 'main.py', language: 'python', files: [] }, { status: 'success', stdout: 'hi', stderr: '', ms: 1 });
  assert.equal((account('list', {}, t)[1] as any).history[0].stdout, 'hi');
  account('delete', {}, t);
  assert.equal(account('list', {}, t)[0], 401);
});
test('path traversal and option injection are rejected', () => {
  for (const name of ['../x.py', '/etc/x.py', '-o.py', 'a;rm.py']) assert.ok(validate({ language: 'python', entry: name, files: [{ name, content: '' }] }), name);
  assert.ok(validate({ language: 'constructor', entry: 'a.py', files: [] }));
});
test('output comparison', () => {
  assert.ok(matches('1 2\n', '1 2  \r\n', 'trim'));
  assert.ok(!matches('1 2', '1  2', 'trim'));
  assert.ok(matches('1 2', '1\n 2', 'ignore'));
  assert.ok(!matches('1\n', '1', 'exact'));
});
test('updates cannot store invalid files', () => {
  const t = signup('erin');
  account('save', { name: 'p', files: { 'a.py': '' } }, t);
  const { id } = (account('list', {}, t)[1] as any).projects[0];
  for (const files of [{}, { '../x.py': '' }, { 'a.py': 1 }, ['x']]) assert.equal(account('update', { id, files }, t)[0], 400);
});
