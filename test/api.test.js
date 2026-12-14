// HTTP checks that are rejected before any database query.
const test = require('node:test');
const assert = require('node:assert');
const jwt = require('jsonwebtoken');
const app = require('../src/app');
const server = app.listen(0);
const url = p => `http://127.0.0.1:${server.address().port}${p}`;
const post = (p, body) => fetch(url(p), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
test.after(() => server.close());
test('health responds', async () => assert.equal((await fetch(url('/api/health'))).status, 200));
test('protected routes need a token', async () => {
  for (const p of ['/api/admin/users', '/api/questions', '/api/exams', '/api/attempts/history', '/api/insights/me', '/api/materials'])
    assert.equal((await fetch(url(p))).status, 401, p);
});
test('forged tokens are rejected', async () => {
  const t = jwt.sign({ sub: 'a'.repeat(24), v: 0 }, 'wrong-secret');
  assert.equal((await fetch(url('/api/admin/users'), { headers: { authorization: `Bearer ${t}` } })).status, 401);
});
test('operator injection is rejected', async () => assert.equal((await post('/api/auth/login', { email: { $ne: null }, password: 'x' })).status, 400));
test('input validation', async () => assert.equal((await post('/api/auth/register', { email: 'nope' })).status, 400));
