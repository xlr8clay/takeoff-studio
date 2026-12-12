'use strict';
// Personal passwords: first sign-in with the team password sets one's own; after that only one's own works;
// old shared-password sessions end; change, admin reset, wrong-password lockout.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { freshRepo } = require('./helpers');
const { createApp, listen } = require('../server/app');
const { hashPassword, verifyPassword, passwordProblem } = require('../server/auth');

async function boot(password = 'team-secret') {
  const repo = await freshRepo({ withSeed: true });
  const server = await listen(createApp({ repo, root: path.join(__dirname, '..'), password }), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const agent = () => {
    let cookie = '';
    return async (method, url, body) => {
      const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
      const set = res.headers.getSetCookie();
      if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
      const t = await res.text(); let json = null; try { json = JSON.parse(t); } catch { json = t; }
      return { status: res.status, json };
    };
  };
  return { repo, server, agent };
}

test('hashing', () => {
  const h = hashPassword('a long password');
  assert.match(h, /^scrypt\$16384\$8\$1\$/);
  assert.notEqual(h, hashPassword('a long password'), 'salted');
  assert.equal(verifyPassword('a long password', h), true);
  assert.equal(verifyPassword('a long passworD', h), false);
  assert.equal(verifyPassword('x', null), false);
  assert.equal(passwordProblem('short'), 'Use at least 10 characters.');
  assert.match(passwordProblem('team-secret', 'team-secret'), /not the team password/);
  assert.equal(passwordProblem('long enough pw', 'team-secret'), null);
});

test('first sign-in sets a personal password; then only it works', async () => {
  const { repo, server, agent } = await boot();
  try {
    const a = agent();
    const h = (await a('GET', '/api/health')).json;
    assert.deepEqual([h.authRequired, h.teamPassword, h.user], [true, true, null]);
    assert.equal((await a('GET', '/api/quotes')).status, 401);

    assert.equal((await a('POST', '/api/login', { employeeId: 'emp-clay', password: 'wrong' })).status, 401);
    const need = await a('POST', '/api/login', { employeeId: 'emp-clay', password: 'team-secret' });
    assert.deepEqual([need.status, need.json.code], [403, 'SET_PASSWORD']);
    assert.equal((await a('GET', '/api/health')).json.user, null, 'not signed in until a password is chosen');
    assert.equal((await a('POST', '/api/login', { employeeId: 'emp-clay', password: 'team-secret', newPassword: 'short' })).json.code, 'WEAK_PASSWORD');
    assert.equal((await a('POST', '/api/login', { employeeId: 'emp-clay', password: 'team-secret', newPassword: 'team-secret' })).json.code, 'WEAK_PASSWORD');
    const ok = await a('POST', '/api/login', { employeeId: 'emp-clay', password: 'team-secret', newPassword: 'clay-own-password' });
    assert.equal(ok.status, 200);
    assert.equal((await a('GET', '/api/health')).json.user.employeeId, 'emp-clay');
    const [u] = await repo.list('users', { employee_id: 'emp-clay' });
    assert.match(u.password_hash, /^scrypt\$/);
    assert.ok(!u.password_hash.includes('clay-own-password'));

    // the team password no longer signs Clay in; his own does
    assert.equal((await agent()('POST', '/api/login', { employeeId: 'emp-clay', password: 'team-secret' })).status, 401);
    assert.equal((await agent()('POST', '/api/login', { employeeId: 'emp-clay', password: 'team-secret', newPassword: 'takeover-attempt' })).status, 401);
    assert.equal((await agent()('POST', '/api/login', { employeeId: 'emp-clay', password: 'clay-own-password' })).status, 200);
    // someone else still starts from the team password
    assert.equal((await agent()('POST', '/api/login', { employeeId: 'emp-joe', password: 'team-secret' })).json.code, 'SET_PASSWORD');
  } finally { server.close(); }
});

test('sessions from the shared-password days end; change and reset passwords', async () => {
  const { repo, server, agent } = await boot();
  try {
    // a session for a user with no personal password (as everyone has right after this change deploys)
    const a = agent();
    await a('POST', '/api/login', { employeeId: 'emp-joe', password: 'team-secret', newPassword: 'joe-own-password' });
    const [joe] = await repo.list('users', { employee_id: 'emp-joe' });
    await repo.update('users', joe.id, { password_hash: null });
    assert.equal((await a('GET', '/api/health')).json.user, null, 'old session no longer counts');

    // change: the other device is signed out, this one stays
    const phone = agent(), desk = agent();
    await phone('POST', '/api/login', { employeeId: 'emp-joe', password: 'team-secret', newPassword: 'joe-own-password' });
    await desk('POST', '/api/login', { employeeId: 'emp-joe', password: 'joe-own-password' });
    assert.equal((await desk('POST', '/api/password', { current: 'nope', next: 'joe-newer-password' })).status, 401);
    assert.equal((await desk('POST', '/api/password', { current: 'joe-own-password', next: 'short' })).status, 400);
    assert.equal((await desk('POST', '/api/password', { current: 'joe-own-password', next: 'joe-newer-password' })).status, 200);
    assert.equal((await desk('GET', '/api/health')).json.user.employeeId, 'emp-joe');
    assert.equal((await phone('GET', '/api/health')).json.user, null);
    assert.equal((await agent()('POST', '/api/login', { employeeId: 'emp-joe', password: 'joe-newer-password' })).status, 200);

    // admin reset: Joe is signed out and starts again from the team password
    const clay = agent();
    await clay('POST', '/api/login', { employeeId: 'emp-clay', password: 'team-secret', newPassword: 'clay-own-password' });
    const list = (await clay('GET', '/api/admin/people')).json;
    assert.equal(list.find((p) => p.id === 'emp-joe').hasPassword, true);
    assert.equal((await clay('PATCH', '/api/admin/people/emp-joe', { resetPassword: true })).json.hasPassword, false);
    assert.equal((await desk('GET', '/api/health')).json.user, null);
    assert.equal((await agent()('POST', '/api/login', { employeeId: 'emp-joe', password: 'joe-newer-password' })).status, 401);
    assert.equal((await agent()('POST', '/api/login', { employeeId: 'emp-joe', password: 'team-secret' })).json.code, 'SET_PASSWORD');
    assert.equal((await clay('PATCH', '/api/admin/people/emp-clay', { resetPassword: true })).status, 400, 'not on yourself');
    assert.equal((await desk('PATCH', '/api/admin/people/emp-clay', { resetPassword: true })).status, 401);
  } finally { server.close(); }
});

test('wrong passwords lock that name out for a while', async () => {
  const { server, agent } = await boot();
  try {
    const a = agent();
    await a('POST', '/api/login', { employeeId: 'emp-zach', password: 'team-secret', newPassword: 'zach-own-password' });
    for (let i = 0; i < 8; i++) assert.equal((await agent()('POST', '/api/login', { employeeId: 'emp-zach', password: `guess-${i}` })).status, 401);
    const locked = await agent()('POST', '/api/login', { employeeId: 'emp-zach', password: 'zach-own-password' });
    assert.deepEqual([locked.status, locked.json.code], [429, 'LOCKED']);
    assert.equal((await agent()('POST', '/api/login', { employeeId: 'emp-joe', password: 'team-secret', newPassword: 'joe-own-password' })).status, 200, 'other names unaffected');
  } finally { server.close(); }
});

test('a server with no team password (local) still requires a personal password', async () => {
  const { server, agent } = await boot('');
  try {
    const a = agent();
    assert.equal((await a('GET', '/api/health')).json.teamPassword, false);
    assert.equal((await a('GET', '/api/quotes')).status, 401);
    assert.equal((await a('POST', '/api/login', { employeeId: 'emp-clay', password: '' })).json.code, 'SET_PASSWORD');
    assert.equal((await a('POST', '/api/login', { employeeId: 'emp-clay', password: '', newPassword: 'clay-own-password' })).status, 200);
    assert.equal((await agent()('POST', '/api/login', { employeeId: 'emp-clay', password: '' })).status, 401);
  } finally { server.close(); }
});
