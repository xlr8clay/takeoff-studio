'use strict';
// Accounts: each person has their own password. The shared company password only lets someone who has
// none yet choose one. All passwords here are made up for the tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const { freshRepo, makeAgent, signIn, signInAgain, ownPassword, SHARED } = require('./helpers');
const { createApp, listen, STATIC_DENY } = require('../server/app');
const { createLimiter, sha256, login, addressKey, SIGN_IN_LIMITS } = require('../server/auth');
const { hashPassword, verifyPassword, isTemp, checkNewPassword, makeTempPassword } = require('../server/passwords');

const NO_MATCH = 'That name and password do not match.';

async function boot(opts = {}) {
  const repo = await freshRepo({ withSeed: true });
  const server = await listen(createApp({ repo, root: path.join(__dirname, '..'), password: SHARED, ...opts }), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const said = []; // every response body the server sent, to check nothing secret is ever in one
  const agent = () => {
    const call = makeAgent(base);
    return async (...args) => {
      const r = await call(...args);
      said.push(r.text);
      return r;
    };
  };
  return { repo, server, agent, said };
}

test('password hashing, checking and the rules for a new password', async () => {
  const hash = await hashPassword('correct horse battery');
  assert.match(hash, /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{86}==$/);
  assert.equal(Buffer.from(hash.split('$')[4], 'base64').length, 16);
  assert.equal(Buffer.from(hash.split('$')[5], 'base64').length, 64);
  assert.notEqual(hash, await hashPassword('correct horse battery'), 'a fresh salt every time');
  assert.equal(await verifyPassword('correct horse battery', hash), true);
  assert.equal(await verifyPassword('correct horse batterx', hash), false);
  assert.equal(await verifyPassword('', hash), false);
  assert.equal(await verifyPassword(undefined, hash), false);
  for (const bad of [null, '', 'plain', 'scrypt$16384$8$1$only-five', 'scrypt$1073741824$8$1$AAAA$AAAAAAAAAAAAAAAAAAAAAAAA']) {
    assert.equal(await verifyPassword('x', bad), false);
  }
  assert.equal(isTemp(hash), false);
  assert.equal(isTemp(`temp$${hash}`), true);
  assert.equal(isTemp(null), false);
  assert.equal(await verifyPassword('correct horse battery', `temp$${hash}`), true);
  assert.ok(`temp$${hash}`.length <= 300, 'fits users.password_hash');

  const who = { shared: 'the-shared-one', names: ['Clay', 'Deering', 'Clay Deering', 'emp-clay', 'cdeering@example.com', null] };
  assert.equal(checkNewPassword('a-long-enough-one', who), null);
  assert.equal(checkNewPassword('x'.repeat(10), who), null);
  assert.equal(checkNewPassword('x'.repeat(200), who), null);
  assert.match(checkNewPassword('x'.repeat(9), who), /at least 10/);
  assert.match(checkNewPassword('x'.repeat(201), who), /200/);
  assert.match(checkNewPassword(undefined, who), /at least 10/);
  assert.match(checkNewPassword('the-shared-one', who), /shared company password/);
  assert.match(checkNewPassword('clay deering', who), /name or email/);
  assert.match(checkNewPassword('CDeering@Example.com', who), /name or email/);

  const temp = makeTempPassword();
  assert.match(temp, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.doesNotMatch(temp, /[01OIL]/, 'no characters that are easy to misread');
  assert.notEqual(temp, makeTempPassword());
});

test('the limiter counts a try as it checks it, keeps each key to its own limit and never pushes out a key that is still counting', () => {
  assert.deepEqual({ ...SIGN_IN_LIMITS }, { nameAddress: 8, personAddress: 8, person: 40, address: 100 });
  const MIN15 = 15 * 60 * 1000;
  let t = 1000000;
  const lim = createLimiter({ now: () => t, cap: 50 });
  for (let i = 0; i < 8; i++) assert.equal(lim.take([['a', 8]]), true, `try ${i + 1}`);
  assert.equal(lim.take([['a', 8]]), false, 'the ninth is refused');
  assert.equal(lim.blocked('a', 8), true);
  assert.equal(lim.blocked('b', 8), false);
  t += MIN15 - 1;
  for (let i = 0; i < 5; i++) assert.equal(lim.take([['a', 8]]), false);
  t += 2;
  assert.equal(lim.take([['a', 8]]), true, 'free again 15 minutes after the eight; tries refused meanwhile were not counted');

  // Several keys are counted together or not at all.
  for (let i = 0; i < 3; i++) assert.equal(lim.take([[`n${i}`, 8], ['wide', 3]]), true);
  assert.equal(lim.take([['fresh', 1], ['wide', 3]]), false, 'the wide key is at its limit');
  assert.equal(lim.take([['fresh', 1]]), true, 'and the refused try was not counted under the other key');
  // A right password gives its try back, or wipes the key.
  lim.refund(['wide']);
  assert.equal(lim.take([['wide', 3]]), true);
  assert.equal(lim.take([['wide', 3]]), false);
  lim.clear(['wide', 'a']);
  assert.equal(lim.blocked('wide', 3), false);
  assert.equal(lim.blocked('a', 1), false);

  // A full map: no live key is dropped to make room, a new key is refused, keys already there still count.
  t += 10000;
  const full = createLimiter({ now: () => t, cap: 50 });
  for (let i = 0; i < 50; i++) assert.equal(full.take([[`k${i}`, 2]]), true);
  assert.equal(full.size, 50);
  for (let i = 0; i < 500; i++) assert.equal(full.take([[`new-${i}`, 2]]), false, 'refused while the map is full');
  assert.equal(full.size, 50);
  assert.equal(full.take([['k0', 2]]), true);
  assert.equal(full.take([['k0', 2]]), false, 'k0 kept its count through all of that');
  assert.equal(full.blocked('k49', 1), true);
  t += MIN15 + 1;
  assert.equal(full.take([['new-key', 2]]), true, 'room again once the old keys have aged out');
  assert.equal(full.size, 1);

  // Addresses: IPv4 as it is, also inside IPv6; IPv6 by its first 64 bits.
  assert.equal(addressKey('::ffff:10.0.0.7'), '10.0.0.7');
  assert.equal(addressKey('10.0.0.7'), '10.0.0.7');
  assert.equal(addressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), addressKey('2001:0db8:1:2::1'));
  assert.notEqual(addressKey('2001:db8:1:2::1'), addressKey('2001:db8:1:3::1'));
  assert.equal(addressKey('::1'), '0:0:0:0::/64');
  assert.equal(addressKey(undefined), 'unknown');
});

test('first sign-in needs a new password; after that only the person\'s own password works', async () => {
  const { repo, server, agent, said } = await boot();
  try {
    const clay = agent();
    const health = await clay('GET', '/api/health');
    assert.equal(health.json.accounts, true);
    assert.equal(health.json.authRequired, true);
    assert.equal((await clay('GET', '/api/auth/employees')).status, 404, 'the public list of names is gone');
    assert.equal((await clay('GET', '/api/account')).status, 401);

    // The shared password alone does not sign anyone in: a password of their own has to be chosen.
    const need = await clay('POST', '/api/login', { name: 'Clay', password: SHARED });
    assert.equal(need.status, 409);
    assert.deepEqual(need.json, { code: 'SET_PASSWORD', message: 'Choose your own password to finish signing in.' });
    assert.equal(need.setCookie.length, 0, 'no session yet');
    assert.equal((await clay('GET', '/api/health')).json.user, null);
    assert.equal((await repo.list('users')).length, 0, 'no login row until the password check has passed');

    // Weak choices are refused with a reason, and still no session.
    for (const [weak, why] of [['short', /at least 10/], [SHARED.padEnd(3), /at least 10/], ['Clay Deering', /name or email/], ['cdeering@wpmcivil.com', /name or email/], ['x'.repeat(201), /200/]]) {
      const r = await clay('POST', '/api/login', { name: 'Clay', password: SHARED, newPassword: weak });
      assert.equal(r.status, 400, weak);
      assert.equal(r.json.code, 'WEAK_PASSWORD');
      assert.match(r.json.message, why);
      assert.equal(r.setCookie.length, 0);
    }
    assert.equal((await repo.list('users')).length, 0);

    const own = ownPassword('clay');
    const ok = await clay('POST', '/api/login', { name: 'Clay', password: SHARED, newPassword: own });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json, { ok: true, user: { id: 'user-emp-clay', employeeId: 'emp-clay', name: 'Clay Deering', role: 'role-admin' } });
    assert.match(ok.setCookie[0], /^wpm_session=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=1209600$/);
    assert.equal((await clay('GET', '/api/health')).json.user.role, 'admin');

    const account = await clay('GET', '/api/account');
    assert.equal(account.status, 200);
    assert.deepEqual(Object.keys(account.json).sort(), ['email', 'lastLogin', 'name', 'role']);
    assert.equal(account.json.name, 'Clay Deering');
    assert.equal(account.json.email, 'cdeering@wpmcivil.com');
    assert.equal(account.json.role, 'admin');
    assert.ok(Date.parse(account.json.lastLogin) > Date.now() - 60000);

    // The shared password has stopped working for Clay, with or without a new password beside it.
    const shared1 = await agent()('POST', '/api/login', { name: 'Clay', password: SHARED });
    assert.equal(shared1.status, 401);
    assert.deepEqual(shared1.json, { code: 'AUTH', message: NO_MATCH });
    const shared2 = await agent()('POST', '/api/login', { name: 'Clay', password: SHARED, newPassword: 'another-long-password' });
    assert.equal(shared2.status, 401);
    assert.equal(await verifyPassword(own, (await repo.get('users', 'user-emp-clay')).password_hash), true, 'newPassword was ignored');

    // A wrong password and a name nobody has are refused in exactly the same words.
    const wrong = await agent()('POST', '/api/login', { name: 'Clay', password: 'not-his-password' });
    const nobody = await agent()('POST', '/api/login', { name: 'Nobody Here', password: 'not-his-password' });
    const noName = await agent()('POST', '/api/login', { password: SHARED, newPassword: 'another-long-password' });
    for (const r of [wrong, nobody, noName]) {
      assert.equal(r.status, 401);
      assert.deepEqual(r.json, { code: 'AUTH', message: NO_MATCH });
      assert.equal(r.setCookie.length, 0);
    }

    // Any of his names signs him in: first name, full name, email, employee id; case and spacing do not matter.
    for (const name of ['clay', '  CLAY   deering ', 'CDeering@wpmcivil.com', 'emp-clay']) {
      const r = await agent()('POST', '/api/login', { name, password: own });
      assert.equal(r.status, 200, name);
      assert.equal(r.json.user.employeeId, 'emp-clay');
    }
    assert.equal((await agent()('POST', '/api/login', { employeeId: 'emp-clay', password: own })).status, 200, 'employeeId is an alias of name');

    // Two people who share a first name: the first name alone no longer says who.
    const added = await clay('POST', '/api/admin/people', { firstName: 'Joe', lastName: 'Smith' });
    assert.equal(added.status, 201);
    assert.equal(added.json.password, 'none');
    assert.equal(added.json.signIn, 'Joe Smith');
    const two = await agent()('POST', '/api/login', { name: 'joe', password: SHARED, newPassword: ownPassword('joe') });
    assert.equal(two.status, 401);
    assert.deepEqual(two.json, { code: 'AUTH', message: 'More than one person matches that name. Use your full name or email.' });
    assert.equal((await signIn(agent(), 'Joe Smith')).json.user.employeeId, added.json.id);
    const people = (await clay('GET', '/api/admin/people')).json;
    const byId = Object.fromEntries(people.map((p) => [p.id, p]));
    assert.equal(byId['emp-clay'].signIn, 'Clay');
    assert.equal(byId['emp-clay'].password, 'own');
    assert.equal(byId['emp-zach'].signIn, 'Zach');
    assert.equal(byId['emp-zach'].password, 'none');
    assert.equal(byId['emp-joe'].signIn, 'emp-joe', 'the other Joe has no last name or email, so only his id is his alone');
    assert.equal(byId[added.json.id].password, 'own');
    assert.equal((await signIn(agent(), byId['emp-joe'].signIn)).json.user.employeeId, 'emp-joe');

    // A session only counts for someone with their own password (one left from the shared-password days does not).
    await repo.insert('users', { id: 'user-emp-zach', username: 'emp-zach', role_id: 'role-estimator', employee_id: 'emp-zach', is_active: true });
    await repo.insert('user_sessions', { token_hash: sha256('a'.repeat(64)), user_id: 'user-emp-zach', employee_id: 'emp-zach', expires_at: new Date(Date.now() + 3600000).toISOString() });
    const old = await agent()('GET', '/api/health', undefined, { headers: { cookie: `wpm_session=${'a'.repeat(64)}` } });
    assert.equal(old.json.user, null);

    assert.ok(!said.join('\n').includes('scrypt$'), 'no response ever carries a password hash');
  } finally { server.close(); await repo.close(); }
});

test('secureCookies adds Secure to the session cookie', async () => {
  const { repo, server, agent } = await boot({ secureCookies: true });
  try {
    const r = await agent()('POST', '/api/login', { name: 'Zach', password: SHARED, newPassword: ownPassword('zach') });
    assert.equal(r.status, 200);
    assert.match(r.setCookie[0], /; HttpOnly; SameSite=Lax; Max-Age=1209600; Secure$/);
  } finally { server.close(); await repo.close(); }
});

test('eight failed tries lock a name for 15 minutes, whatever name was typed for the person', async () => {
  const { repo, server, agent } = await boot();
  try {
    await signIn(agent(), 'Charles');
    const tryAs = (name, password) => agent()('POST', '/api/login', { name, password });
    for (let i = 0; i < 8; i++) assert.equal((await tryAs('Charles', `guess-number-${i}`)).status, 401, `try ${i + 1}`);
    const locked = await tryAs('Charles', ownPassword('Charles'));
    assert.equal(locked.status, 429, 'even the right password waits');
    assert.deepEqual(locked.json, { code: 'SLOW_DOWN', message: 'Too many tries. Wait 15 minutes and try again.' });
    assert.equal((await tryAs('emp-charles', ownPassword('Charles'))).status, 429, 'another of his names does not get around it');
    // Other people are not affected, and a success wipes the earlier failures.
    await signIn(agent(), 'Zach');
    for (let i = 0; i < 7; i++) assert.equal((await tryAs('zach', `guess-number-${i}`)).status, 401);
    assert.equal((await tryAs('zach', ownPassword('Zach'))).status, 200);
    for (let i = 0; i < 7; i++) assert.equal((await tryAs('zach', `guess-number-${i}`)).status, 401);
    assert.equal((await tryAs('zach', ownPassword('Zach'))).status, 200);
    // A name nobody has is limited too.
    for (let i = 0; i < 8; i++) assert.equal((await tryAs('Mallory', 'x')).status, 401);
    assert.equal((await tryAs('Mallory', 'x')).status, 429);
  } finally { server.close(); await repo.close(); }
});

test('changing a password, an admin reset, and what the activity log keeps', async () => {
  const { repo, server, agent, said } = await boot();
  try {
    const clay = agent();
    const joe = agent();
    const joeLaptop = agent();
    await signIn(clay, 'Clay');
    await signIn(joe, 'Joe');
    await signInAgain(joeLaptop, 'Joe');
    const joePw = ownPassword('Joe');

    // ---- change password
    assert.equal((await agent()('POST', '/api/account/password', { current: joePw, next: 'a-brand-new-password' })).status, 401, 'needs a session');
    const notCurrent = await joe('POST', '/api/account/password', { current: 'not-the-one', next: 'a-brand-new-password' });
    assert.equal(notCurrent.status, 401);
    assert.deepEqual(notCurrent.json, { code: 'AUTH', message: 'That is not your current password.' });
    for (const [next, why] of [['short', /at least 10/], [SHARED, /at least 10|shared/], [joePw, /different from the current/], ['emp-joe   '.trim().padEnd(7), /at least 10/]]) {
      const r = await joe('POST', '/api/account/password', { current: joePw, next });
      assert.equal(r.status, 400, next);
      assert.equal(r.json.code, 'WEAK_PASSWORD');
      assert.match(r.json.message, why);
    }
    assert.equal((await joeLaptop('GET', '/api/health')).json.user.employeeId, 'emp-joe');
    const changed = await joe('POST', '/api/account/password', { current: joePw, next: 'a-brand-new-password' });
    assert.equal(changed.status, 200);
    assert.deepEqual(changed.json, { ok: true });
    assert.equal((await joe('GET', '/api/health')).json.user.employeeId, 'emp-joe', 'this session stays');
    assert.equal((await joeLaptop('GET', '/api/health')).json.user, null, 'his other session is ended');
    assert.equal((await agent()('POST', '/api/login', { name: 'Joe', password: joePw })).status, 401, 'the old password is dead');
    assert.equal((await signInAgain(joeLaptop, 'Joe', 'a-brand-new-password')).status, 200);

    // Wrong "current" passwords count toward the limiter.
    const zach = agent();
    await signIn(zach, 'Zach');
    for (let i = 0; i < 8; i++) assert.equal((await zach('POST', '/api/account/password', { current: `guess-${i}`, next: 'a-brand-new-password' })).status, 401);
    const slow = await zach('POST', '/api/account/password', { current: ownPassword('Zach'), next: 'a-brand-new-password' });
    assert.equal(slow.status, 429);
    assert.equal(slow.json.code, 'SLOW_DOWN');

    // ---- admin reset
    assert.equal((await joe('POST', '/api/admin/people/emp-charles/password-reset')).status, 403, 'admins only');
    assert.equal((await agent()('POST', '/api/admin/people/emp-joe/password-reset')).status, 401);
    const self = await clay('POST', '/api/admin/people/emp-clay/password-reset');
    assert.equal(self.status, 400);
    assert.equal(self.json.code, 'SELF');
    assert.equal((await clay('POST', '/api/admin/people/emp-nobody/password-reset')).status, 404);

    const reset = await clay('POST', '/api/admin/people/emp-joe/password-reset');
    assert.equal(reset.status, 200);
    assert.deepEqual(Object.keys(reset.json), ['tempPassword']);
    const temp = reset.json.tempPassword;
    assert.match(temp, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.equal((await joe('GET', '/api/health')).json.user, null, 'the reset ends his sessions');
    assert.equal((await joeLaptop('GET', '/api/health')).json.user, null);
    const row = async (id) => (await clay('GET', '/api/admin/people')).json.find((p) => p.id === id);
    assert.equal((await row('emp-joe')).password, 'temporary');
    const stored = (await repo.get('users', 'user-emp-joe')).password_hash;
    assert.ok(isTemp(stored));
    assert.ok(!stored.includes(temp), 'kept only as a hash');

    assert.equal((await joe('POST', '/api/login', { name: 'Joe', password: 'a-brand-new-password' })).status, 401, 'the password from before the reset is dead');
    assert.equal((await joe('POST', '/api/login', { name: 'Joe', password: SHARED, newPassword: 'yet-another-password' })).status, 401, 'the shared password does not come back');
    const needNew = await joe('POST', '/api/login', { name: 'Joe', password: temp });
    assert.equal(needNew.status, 409);
    assert.equal(needNew.json.code, 'SET_PASSWORD');
    assert.equal(needNew.setCookie.length, 0, 'the temporary password alone gives no session');
    assert.equal((await joe('GET', '/api/health')).json.user, null);
    const sameAgain = await joe('POST', '/api/login', { name: 'Joe', password: temp, newPassword: temp });
    assert.equal(sameAgain.status, 400);
    assert.equal(sameAgain.json.code, 'WEAK_PASSWORD');
    // Typed in lower case without the dashes still counts: it is read off a screen and typed by hand.
    const done = await joe('POST', '/api/login', { name: 'Joe', password: temp.replace(/-/g, '').toLowerCase(), newPassword: 'yet-another-password' });
    assert.equal(done.status, 200);
    assert.equal((await row('emp-joe')).password, 'own');
    assert.equal((await agent()('POST', '/api/login', { name: 'Joe', password: temp })).status, 401, 'a temporary password works once');
    assert.equal((await signInAgain(agent(), 'Joe', 'yet-another-password')).status, 200);

    // Someone who has never signed in can be reset too, and then the shared password no longer works for them.
    const first = await clay('POST', '/api/admin/people/emp-charles/password-reset');
    assert.equal(first.status, 200);
    assert.equal((await agent()('POST', '/api/login', { name: 'Charles', password: SHARED, newPassword: ownPassword('Charles') })).status, 401);
    assert.equal((await agent()('POST', '/api/login', { name: 'Charles', password: first.json.tempPassword, newPassword: ownPassword('Charles') })).status, 200);
    // A removed person cannot be reset.
    await clay('PATCH', '/api/admin/people/emp-charles', { active: false });
    assert.equal((await clay('POST', '/api/admin/people/emp-charles/password-reset')).status, 400);

    // ---- nothing secret in the activity log or in any response
    const rows = await repo.handle.query('select action, entity_type, before_json, after_json, diff_json from activity_log');
    const log = rows.map((r) => `${r.before_json || ''}\n${r.after_json || ''}\n${r.diff_json || ''}`).join('\n');
    assert.ok(rows.length > 20);
    assert.ok(!log.includes('scrypt$'), 'no password hash in the activity log');
    assert.ok(!log.includes('temp$'));
    for (const secret of [temp, first.json.tempPassword, joePw, 'a-brand-new-password', 'yet-another-password', ownPassword('Clay')]) {
      assert.ok(!log.includes(secret), 'no password in the activity log');
    }
    // A change of password still shows in the log, as a fingerprint that is different before and after.
    const diffs = rows.filter((r) => r.entity_type === 'users' && r.action === 'update' && (r.diff_json || '').includes('password_hash')).map((r) => JSON.parse(r.diff_json).password_hash);
    assert.ok(diffs.length >= 5);
    for (const [before, after] of diffs) {
      assert.match(after, /^<set:[0-9a-f]{8}>$/);
      assert.ok(before === null || /^<set:[0-9a-f]{8}>$/.test(before));
      assert.notEqual(before, after);
    }
    const everything = said.join('\n');
    assert.ok(!everything.includes('scrypt$'), 'no response ever carries a password hash');
    assert.ok(!everything.includes('password_hash'));
    assert.ok(!everything.includes('<set:'));
  } finally { server.close(); await repo.close(); }
});

test('the server refuses to serve its own code, config and docs', async () => {
  const { repo, server, agent } = await boot();
  try {
    const anon = agent();
    assert.equal((await anon('GET', '/')).status, 200);
    const refused = [
      '/README.md', '/HANDOFF.md', '/package.json', '/package-lock.json', '/render.yaml', '/drizzle.config.js',
      '/worker', '/worker/', '/worker/worker.js', '/server/app.js', '/db/repo.js', '/test/helpers.js', '/docs/DATABASE.md',
      '/node_modules/express/package.json', '/.env.example', '/.gitignore',
      // the same files asked for in disguise
      '/readme.md', '/PACKAGE.JSON', '/%52EADME.md', '/package%2Ejson', '//package.json', '/%64b/repo.js', '//db/repo.js',
      '/Worker/worker.js', '/%77orker/worker.js', '/server%2Fapp.js', '/x/..%2Fserver/app.js', '/db%5Crepo.js', '/%zz',
    ];
    for (const url of refused) {
      const r = await anon('GET', url);
      assert.equal(r.status, 404, url);
      assert.equal(r.text, '', `${url} sends nothing`);
    }
    for (const p of ['/worker', '/worker/worker.js', '/WORKER/x', '/README.md', '/render.yaml', '/drizzle.config.js', '/package-lock.json']) {
      assert.ok(STATIC_DENY.some((re) => re.test(p)), `${p} is on the deny list`);
    }
    assert.ok(!STATIC_DENY.some((re) => re.test('/worker.html')) && !STATIC_DENY.some((re) => re.test('/index.html')));
    // Job files still need a sign-in, also when the extension is written in disguise.
    assert.equal((await anon('GET', '/bucees.json')).status, 401);
    assert.equal((await anon('GET', '/bucees.%6Ason')).status, 401);
    assert.equal((await anon('GET', '/bucees_aerial.%70ng')).status, 401);
    await signIn(anon, 'Zach');
    const page = await anon('GET', '/quotes.json');
    assert.equal(page.status, 200);
    assert.equal((await anon('GET', '/package.json')).status, 404, 'signed in or not');
  } finally { server.close(); await repo.close(); }
});

test('setting a first or a new password ends every older session, and so does removing a person', async () => {
  const { repo, server, agent } = await boot();
  try {
    const clay = agent();
    await signIn(clay, 'Clay');
    const withCookie = (token) => agent()('GET', '/api/health', undefined, { headers: { cookie: `wpm_session=${token}` } });
    const liveSessions = async (userId) => (await repo.list('user_sessions', { user_id: userId })).length;
    const stale = (token, userId, employeeId) => repo.insert('user_sessions', {
      token_hash: sha256(token), user_id: userId, employee_id: employeeId, expires_at: new Date(Date.now() + 3600000).toISOString(),
    });

    // A session left from the days of the shared password: a login row with no password, and a live session.
    const oldToken = 'b'.repeat(64);
    await repo.insert('users', { id: 'user-emp-zach', username: 'emp-zach', role_id: 'role-estimator', employee_id: 'emp-zach', is_active: true });
    await stale(oldToken, 'user-emp-zach', 'emp-zach');
    assert.equal((await withCookie(oldToken)).json.user, null, 'it does not count while he has no password');
    const zach = agent();
    await signIn(zach, 'Zach');
    assert.equal((await zach('GET', '/api/health')).json.user.employeeId, 'emp-zach');
    assert.equal((await withCookie(oldToken)).json.user, null, 'and it does not come back to life once he has one');
    assert.equal(await liveSessions('user-emp-zach'), 1, 'only the session he just made is left');

    // The same after a reset: whatever session exists when the temporary password is replaced is ended.
    const temp = (await clay('POST', '/api/admin/people/emp-zach/password-reset')).json.tempPassword;
    const between = 'c'.repeat(64);
    await stale(between, 'user-emp-zach', 'emp-zach');
    assert.equal((await zach('POST', '/api/login', { name: 'Zach', password: temp, newPassword: 'zach-second-password' })).status, 200);
    assert.equal((await withCookie(between)).json.user, null);
    assert.equal(await liveSessions('user-emp-zach'), 1);

    // Removing someone ends their sessions for good: restoring them does not bring the sessions back.
    const desk = agent();
    const laptop = agent();
    await signIn(desk, 'Charles');
    await signInAgain(laptop, 'Charles');
    assert.equal(await liveSessions('user-emp-charles'), 2);
    assert.equal((await clay('PATCH', '/api/admin/people/emp-charles', { active: false })).status, 200);
    assert.equal(await liveSessions('user-emp-charles'), 0, 'the sessions are ended, not only parked');
    assert.equal((await desk('GET', '/api/health')).json.user, null);
    assert.equal((await clay('PATCH', '/api/admin/people/emp-charles', { active: true })).status, 200);
    assert.equal((await desk('GET', '/api/health')).json.user, null, 'still signed out after being restored');
    assert.equal((await laptop('GET', '/api/account')).status, 401);
    assert.equal((await signInAgain(laptop, 'Charles')).status, 200, 'he signs in again with his password');
  } finally { server.close(); await repo.close(); }
});

test('tries sent side by side are each counted before any is checked', async () => {
  const { repo, server, agent } = await boot();
  try {
    await signIn(agent(), 'Charles');
    // Straight at the sign-in function, all at once: with a check first and a count afterwards, all thirty
    // would get past the check before the first failure had been counted.
    const limiter = createLimiter();
    const burst = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => login(repo, {
      name: 'Charles', password: `guess-number-${i}`, shared: SHARED, limiter, ip: '203.0.113.5',
    })));
    const statuses = burst.map((r) => (r.status === 'rejected' ? r.reason.status : 200));
    assert.equal(statuses.filter((x) => x === 401).length, 8, 'eight guesses were looked at');
    assert.equal(statuses.filter((x) => x === 429).length, 22, 'the rest were turned away unseen');
    assert.equal(burst.find((r) => r.reason.status === 429).reason.code, 'SLOW_DOWN');
    // The same for the "current password" box of a signed-in person.
    const zach = agent();
    await signIn(zach, 'Zach');
    const boxes = await Promise.all(Array.from({ length: 20 }, (_, i) => zach('POST', '/api/account/password', { current: `guess-${i}`, next: 'a-brand-new-password' })));
    assert.equal(boxes.filter((r) => r.status === 401).length, 8);
    assert.equal(boxes.filter((r) => r.status === 429).length, 12);
    assert.equal((await repo.get('users', 'user-emp-zach')).password_hash.startsWith('scrypt$'), true);
    const signIn429 = await agent()('POST', '/api/login', { name: 'Zach', password: ownPassword('Zach') });
    assert.equal(signIn429.status, 429, 'those tries count for sign-in from this address too');
  } finally { server.close(); await repo.close(); }
});

test('tries are counted by address: a locked address does not lock the person out from elsewhere, up to the backstop', async () => {
  const { repo, server, agent } = await boot({ trustProxy: 1, signInLimits: { address: 60 } });
  try {
    const from = (ip) => (name, password) => agent()('POST', '/api/login', { name, password }, { headers: { 'x-forwarded-for': ip } });
    await signIn(agent(), 'Charles');
    const right = ownPassword('Charles');
    const guesser = from('203.0.113.5');
    for (let i = 0; i < 8; i++) assert.equal((await guesser('Charles', `guess-number-${i}`)).status, 401, `try ${i + 1}`);
    assert.equal((await guesser('Charles', right)).status, 429, 'that address is locked for Charles, right password or not');
    assert.equal((await guesser('emp-charles', right)).status, 429, 'under any of his names');
    const home = from('198.51.100.9');
    assert.equal((await home('Charles', right)).status, 200, 'Charles himself, from another address, still gets in');
    assert.equal((await guesser('Charles', right)).status, 429, 'his signing in did not unlock the guesser');
    // Other people are not affected at the locked address.
    assert.equal((await signIn(agent(), 'Zach')).status, 200);
    assert.equal((await guesser('Zach', ownPassword('Zach'))).status, 200);

    // The backstop: 40 tries at one person in 15 minutes from all addresses together. 8 are counted so far
    // (his own sign-in was given back); four more addresses with 8 guesses each make 40.
    for (let a = 1; a <= 4; a++) {
      const other = from(`192.0.2.${a}`);
      for (let i = 0; i < 8; i++) assert.equal((await other('Charles', `guess-${a}-${i}`)).status, 401);
      assert.equal((await other('Charles', right)).status, 429);
    }
    const locked = await from('198.51.100.77')('Charles', right);
    assert.equal(locked.status, 429, 'now even a new address with the right password waits');
    assert.deepEqual(locked.json, { code: 'SLOW_DOWN', message: 'Too many tries. Wait 15 minutes and try again.' });
    assert.equal((await from('198.51.100.77')('Zach', ownPassword('Zach'))).status, 200, 'the backstop is per person');

    // One address, whatever names it tries (60 in this test, 100 for real). The tries above from
    // 203.0.113.5 that were looked at count too: 8 guesses at Charles (Zach's sign-in was given back).
    for (let i = 0; i < 52; i++) assert.equal((await guesser(`nobody-${i}`, 'x')).status, 401, `name ${i + 1}`);
    assert.equal((await guesser('yet-another-name', 'x')).status, 429);
    assert.equal((await guesser('Zach', ownPassword('Zach'))).status, 429, 'the whole address waits');
    assert.equal((await from('203.0.113.6')('Zach', ownPassword('Zach'))).status, 200, 'the address next door does not');
  } finally { server.close(); await repo.close(); }
});

test('without a proxy in front, a forwarded-for header does not change whose tries are counted', async () => {
  const { repo, server, agent } = await boot();
  try {
    await signIn(agent(), 'Charles');
    for (let i = 0; i < 8; i++) {
      const r = await agent()('POST', '/api/login', { name: 'Charles', password: `guess-${i}` }, { headers: { 'x-forwarded-for': `198.51.100.${i + 1}` } });
      assert.equal(r.status, 401);
    }
    const r = await agent()('POST', '/api/login', { name: 'Charles', password: ownPassword('Charles') }, { headers: { 'x-forwarded-for': '198.51.100.200' } });
    assert.equal(r.status, 429, 'a made-up header is not a new address');
  } finally { server.close(); await repo.close(); }
});

test('every refusal runs one password check, so they all take about as long', async () => {
  const { repo, server, agent } = await boot();
  const realScrypt = crypto.scrypt;
  let checks = 0;
  try {
    const clay = agent();
    await signIn(clay, 'Clay');
    await signIn(agent(), 'Charles');
    assert.equal((await clay('POST', '/api/admin/people', { firstName: 'Joe', lastName: 'Smith' })).status, 201);
    await agent()('POST', '/api/login', { name: 'warm-up', password: 'x' }); // the decoy hash is made on first use
    crypto.scrypt = (...args) => { checks += 1; return realScrypt(...args); };
    const refused = async (what, body, status = 401) => {
      checks = 0;
      const r = await agent()('POST', '/api/login', body);
      assert.equal(r.status, status, what);
      if (status === 401) assert.deepEqual(r.json.code, 'AUTH', what);
      assert.equal(checks, 1, `${what}: one password check`);
      return r;
    };
    await refused('a wrong password', { name: 'Clay', password: 'not-his-password' });
    await refused('a name nobody has', { name: 'Nobody Here', password: 'not-his-password' });
    await refused('no name at all', { password: 'not-his-password' });
    await refused('a name two people share', { name: 'Joe', password: 'not-his-password' });
    await refused('someone with no password yet, wrong company password', { name: 'Zach', password: 'not-the-shared-one' });
    await refused('someone with no password yet, right company password', { name: 'Zach', password: SHARED }, 409);
    await repo.update('users', 'user-emp-charles', { is_active: false });
    const off = await refused('someone switched off, with their right password', { name: 'Charles', password: ownPassword('Charles') });
    assert.deepEqual(off.json, { code: 'AUTH', message: NO_MATCH });
    assert.equal((await clay('PUT', '/api/admin/signin', { sharedSetup: false })).status, 200);
    const closed = await refused('first-time setup switched off', { name: 'Zach', password: SHARED, newPassword: ownPassword('Zach') });
    assert.deepEqual(closed.json, { code: 'AUTH', message: NO_MATCH });
  } finally { crypto.scrypt = realScrypt; server.close(); await repo.close(); }
});

test('an admin can switch off first-time setup with the company password', async () => {
  const { repo, server, agent } = await boot();
  try {
    const anon = agent();
    assert.equal((await anon('GET', '/api/health')).json.sharedSetup, true, 'on unless switched off');
    assert.equal((await anon('GET', '/api/admin/signin')).status, 401);
    assert.equal((await anon('PUT', '/api/admin/signin', { sharedSetup: false })).status, 401);
    const clay = agent();
    const joe = agent();
    await signIn(clay, 'Clay');
    await signIn(joe, 'Joe');
    const notAdmin = await joe('PUT', '/api/admin/signin', { sharedSetup: false });
    assert.equal(notAdmin.status, 403);
    assert.equal(notAdmin.json.code, 'ADMIN_ONLY');
    assert.equal((await joe('GET', '/api/admin/signin')).status, 403);
    assert.deepEqual((await clay('GET', '/api/admin/signin')).json, { sharedSetup: true });
    for (const bad of [{}, { sharedSetup: 'off' }, { sharedSetup: 0 }, { sharedSetup: null }]) {
      const r = await clay('PUT', '/api/admin/signin', bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(r.json.code, 'INVALID');
    }
    assert.equal((await anon('GET', '/api/health')).json.sharedSetup, true);

    const off = await clay('PUT', '/api/admin/signin', { sharedSetup: false });
    assert.equal(off.status, 200);
    assert.deepEqual(off.json, { sharedSetup: false });
    assert.deepEqual((await clay('GET', '/api/admin/signin')).json, { sharedSetup: false });
    assert.equal((await anon('GET', '/api/health')).json.sharedSetup, false);
    const [kept] = await repo.handle.query("select setting_value from app_settings where setting_key = 'signin.sharedSetup'");
    assert.equal(kept.setting_value.replace(/"/g, ''), 'off');

    // Someone with no password yet: the company password no longer gets them anywhere, and the answer is
    // word for word the one a wrong password gets.
    const wrong = await agent()('POST', '/api/login', { name: 'Clay', password: 'not-his-password' });
    for (const body of [{ name: 'Zach', password: SHARED }, { name: 'Zach', password: SHARED, newPassword: ownPassword('Zach') }, { name: 'Zach', password: 'something-else' }]) {
      const r = await agent()('POST', '/api/login', body);
      assert.equal(r.status, 401);
      assert.deepEqual(r.json, wrong.json);
      assert.equal(r.setCookie.length, 0);
    }
    assert.equal((await repo.list('users', { employee_id: 'emp-zach' })).length, 0, 'no login row was made for him');
    // People who already have a password are not affected, and a temporary password from a reset still works.
    assert.equal((await signInAgain(agent(), 'Joe')).status, 200);
    const temp = (await clay('POST', '/api/admin/people/emp-zach/password-reset')).json.tempPassword;
    assert.equal((await agent()('POST', '/api/login', { name: 'Zach', password: temp })).status, 409);
    assert.equal((await agent()('POST', '/api/login', { name: 'Zach', password: temp, newPassword: ownPassword('Zach') })).status, 200);

    // On again: the company password works for a new person as before.
    assert.deepEqual((await clay('PUT', '/api/admin/signin', { sharedSetup: true })).json, { sharedSetup: true });
    assert.equal((await anon('GET', '/api/health')).json.sharedSetup, true);
    assert.equal((await signIn(agent(), 'Charles')).status, 200);
    // The activity log shows who switched it.
    const log = await repo.activity({ entity_type: 'app_settings' });
    const mine = log.filter((r) => r.entity_id === 'signin.sharedSetup');
    assert.equal(mine.length, 2);
    assert.ok(mine.every((r) => r.employee_id === 'emp-clay'));
  } finally { server.close(); await repo.close(); }
});

test('a large JSON body is only read for someone who is signed in', async () => {
  const { repo, server, agent } = await boot();
  try {
    const big = 'x'.repeat(150 * 1024);
    const anon = agent();
    const refused = await anon('POST', '/api/login', { name: 'Clay', password: SHARED, padding: big });
    assert.equal(refused.status, 413);
    assert.deepEqual(refused.json, { code: 'TOO_BIG', message: 'That is too much to send before signing in.' });
    assert.equal((await anon('POST', '/api/requests', { instructions: big })).status, 413, 'whatever the address');
    assert.equal((await anon('POST', '/api/login', { name: 'Clay', password: 'p', padding: 'x'.repeat(50 * 1024) })).status, 401, 'under 100 kb is read as before');
    const broken = await agent()('POST', '/api/login', undefined, { raw: Buffer.from('{"name": '), headers: { 'content-type': 'application/json' } });
    assert.equal(broken.status, 400);
    assert.deepEqual(broken.json, { code: 'INVALID', message: 'That could not be read. Send it again.' });

    const clay = agent();
    await signIn(clay, 'Clay');
    const read = await clay('POST', '/api/requests', { instructions: big });
    assert.equal(read.status, 400, 'signed in, the same body is read (and then refused for its own reason)');
    assert.match(read.json.message, /instructions/);
    const made = await clay('POST', '/api/studio/jobs', { document: { name: 'Body size test', padding: big } });
    assert.equal(made.status, 201, JSON.stringify(made.json));

    // Requests still take turns at the database, and each one still knows who is asking after its body is read.
    const zach = agent();
    await signIn(zach, 'Zach');
    const many = await Promise.all([
      ...Array.from({ length: 6 }, (_, i) => clay('POST', '/api/admin/people', { firstName: `Side${i}`, lastName: 'Byside' })),
      ...Array.from({ length: 6 }, (_, i) => zach('POST', '/api/projects/nope/open-items', { text: `note ${i}` })),
      ...Array.from({ length: 6 }, () => anon('GET', '/api/health')),
      ...Array.from({ length: 4 }, () => anon('POST', '/api/login', { name: 'Zach', password: 'wrong-password', padding: big })),
    ]);
    assert.deepEqual(many.map((r) => r.status), [...new Array(6).fill(201), ...new Array(6).fill(404), ...new Array(6).fill(200), ...new Array(4).fill(413)]);
    const added = (await repo.activity({ entity_type: 'employees' })).filter((r) => r.action === 'create' && String(r.entity_id).startsWith('emp-side'));
    assert.equal(added.length, 6);
    assert.ok(added.every((r) => r.employee_id === 'emp-clay'), 'the log names the admin who added each person');
  } finally { server.close(); await repo.close(); }
});
