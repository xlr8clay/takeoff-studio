'use strict';
/**
 * Sign-in. Each person has their own password (server/passwords.js). The shared company password
 * (APP_PASSWORD) is only the first-time setup code: it lets someone who has no password yet choose one.
 * Sessions are random tokens in an HttpOnly cookie; only the token's sha256 is stored.
 */
const crypto = require('node:crypto');
const net = require('node:net');
const { getContext, runWithContext } = require('../db/context');
const { hashPassword, verifyPassword, isTemp, checkNewPassword, tidyTempPassword } = require('./passwords');

const COOKIE = 'wpm_session';
const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
/** Tries allowed in 15 minutes, by what they are counted under. */
const SIGN_IN_LIMITS = Object.freeze({
  nameAddress: 8, // one typed name from one address
  personAddress: 8, // one person (under any of their names) from one address
  person: 40, // one person from everywhere: the backstop against guessing from many addresses
  address: 100, // one address, whatever names it tries
});
const SHARED_SETUP_KEY = 'signin.sharedSetup';

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function fail(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) {
      try { return decodeURIComponent(rest.join('=')); } catch { return ''; }
    }
  }
  return '';
}

function setSessionCookie(res, token, { secure = false } = {}) {
  const parts = [`${COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${FOURTEEN_DAYS_MS / 1000}`];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res, { secure = false } = {}) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`);
}

function passwordOk(given, expected) {
  if (!expected) return true;
  const a = sha256(String(given ?? ''));
  const b = sha256(String(expected));
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/**
 * Counts tries per key in memory, each key with its own limit, over a sliding window (15 minutes).
 * take() checks and counts in one step with nothing awaited in between, so tries sent side by side cannot
 * all pass a check that none of them has been counted under yet. A try that is refused is not counted,
 * so someone who keeps trying while locked does not lock themselves for longer.
 * The map has a fixed size. When it is full only keys whose tries have all aged out are dropped; a new key
 * is refused rather than pushing out one that is still counting, which would hand a guesser a clean slate.
 */
function createLimiter({ windowMs = FAILURE_WINDOW_MS, cap = 20000, now = Date.now } = {}) {
  const hits = new Map(); // key -> times of the tries still inside the window, oldest first
  let prunedAt = -Infinity;
  const live = (key) => {
    const list = hits.get(key);
    if (!list) return null;
    const since = now() - windowMs;
    let old = 0;
    while (old < list.length && list[old] <= since) old += 1;
    if (old) list.splice(0, old);
    if (!list.length) { hits.delete(key); return null; }
    return list;
  };
  return {
    /** Count one try under every [key, max] pair and return true, or count none and return false. */
    take(pairs) {
      let fresh = 0;
      for (const [key, max] of pairs) {
        const list = live(key);
        if ((list ? list.length : 0) >= max) return false;
        if (!list) fresh += 1;
      }
      if (hits.size + fresh > cap) {
        // Full: make room only from keys that have nothing left to count, and not more than once a second.
        if (now() - prunedAt >= 1000) {
          prunedAt = now();
          for (const key of [...hits.keys()]) live(key);
        }
        if (hits.size + fresh > cap) return false;
      }
      const at = now();
      for (const [key] of pairs) {
        const list = hits.get(key);
        if (list) list.push(at); else hits.set(key, [at]);
      }
      return true;
    },
    /** Take one counted try back from each key (the password turned out to be right). */
    refund(keys) {
      for (const key of keys) {
        const list = hits.get(key);
        if (!list) continue;
        list.pop();
        if (!list.length) hits.delete(key);
      }
    },
    clear(keys) { for (const key of keys) hits.delete(key); },
    blocked: (key, max) => { const list = live(key); return (list ? list.length : 0) >= max; },
    get size() { return hits.size; },
  };
}

/**
 * The address a try is counted under. IPv4 as it is (also when written inside IPv6); for IPv6 the first
 * 64 bits, because one line or one machine usually holds that whole range and could otherwise try from a
 * new address every time.
 */
function addressKey(ip) {
  let s = String(ip || '').trim().toLowerCase();
  if (s.includes('%')) s = s.slice(0, s.indexOf('%'));
  if (s.startsWith('::ffff:') && net.isIPv4(s.slice(7))) s = s.slice(7);
  if (net.isIPv4(s)) return s;
  if (!net.isIPv6(s)) return s.slice(0, 60) || 'unknown';
  const [head, tail] = s.split('::');
  const front = head ? head.split(':') : [];
  const back = tail ? tail.split(':') : [];
  const groups = tail === undefined ? front : [...front, ...new Array(Math.max(0, 8 - front.length - back.length)).fill('0'), ...back];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/**
 * Whether someone with no password yet may set one with the shared company password. An admin can switch
 * this off (app_settings signin.sharedSetup = off); then a new person gets in only with a temporary
 * password from a reset. On unless it was switched off.
 */
async function sharedSetupOn(repo) {
  const rows = await repo.handle.query('select setting_value from app_settings where setting_key = $1', [SHARED_SETUP_KEY]);
  return !(rows.length && String(rows[0].setting_value).replace(/"/g, '').trim().toLowerCase() === 'off');
}

const norm = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toLowerCase() : '');
const fullName = (emp) => [emp.first_name, emp.last_name].filter(Boolean).join(' ');

/** Every name that signs this person in, lowercased: employee id, username, email, display name, first name, "first last". */
function signInNames(emp, user) {
  const all = [emp.id, user && user.username, emp.email, user && user.email, emp.display_name, emp.first_name, fullName(emp)];
  return new Set(all.map(norm).filter(Boolean));
}

/** Live people (not removed) with their login row, if they have one, and the names that sign them in. */
async function livePeople(repo) {
  const emps = await repo.list('employees');
  const users = await repo.list('users', {}, { includeDeleted: true });
  const byEmp = new Map(users.filter((u) => u.employee_id).map((u) => [u.employee_id, u]));
  return emps.map((emp) => {
    const user = byEmp.get(emp.id) || null;
    return { emp, user, names: signInNames(emp, user) };
  });
}

/** Find or create the login row for an employee. Clay is the admin; everyone else starts as an estimator. */
async function ensureUser(repo, employeeId) {
  const emp = await repo.get('employees', employeeId);
  if (!emp || emp.deleted_at) return null;
  const [existing] = await repo.list('users', { employee_id: employeeId });
  if (existing) return existing;
  const roleId = employeeId === 'emp-clay' ? 'role-admin' : 'role-estimator';
  return repo.insert('users', {
    id: `user-${employeeId}`,
    username: employeeId,
    display_name: emp.display_name || emp.first_name,
    email: emp.email,
    role_id: roleId,
    employee_id: employeeId,
    is_active: true,
  });
}

/** Sign out every session of a user, except one if given. Returns how many were ended. */
async function endSessions(repo, userId, exceptSessionId = null) {
  const sessions = await repo.list('user_sessions', { user_id: userId });
  let n = 0;
  for (const s of sessions) {
    if (s.id === exceptSessionId) continue;
    await repo.softDelete('user_sessions', s.id);
    n += 1;
  }
  return n;
}

async function loadAuth(repo, token) {
  if (!token) return null;
  const [session] = await repo.list('user_sessions', { token_hash: sha256(token) });
  if (!session) return null;
  if (session.expires_at && Date.parse(session.expires_at) < Date.now()) return null;
  const user = session.user_id ? await repo.get('users', session.user_id) : null;
  if (!user || user.is_active === false) return null;
  // A session only counts for someone who has their own password. One left over from the days of the
  // shared password, or from before an admin reset, does not.
  if (!user.password_hash || isTemp(user.password_hash)) return null;
  const role = user.role_id ? await repo.get('roles', user.role_id) : null;
  const employee = user.employee_id ? await repo.get('employees', user.employee_id) : null;
  return {
    sessionId: session.id,
    user,
    employee,
    role: role ? role.code : 'viewer',
    employeeId: user.employee_id,
    userId: user.id,
  };
}

function authMiddleware(repo) {
  return async function attach(req, res, next) {
    try {
      const token = readCookie(req, COOKIE);
      req.auth = await loadAuth(repo, token);
      const ctx = {
        user_id: req.auth ? req.auth.userId : null,
        employee_id: req.auth ? req.auth.employeeId : null,
        request_id: req.get('x-request-id') || crypto.randomUUID(),
      };
      runWithContext(ctx, () => next());
    } catch (err) {
      next(err);
    }
  };
}

function requireUser(req, res, next) {
  if (!req.auth) return res.status(401).json({ code: 'AUTH', message: 'Sign in first.' });
  next();
}

function requireWriter(req, res, next) {
  if (!req.auth) return res.status(401).json({ code: 'AUTH', message: 'Sign in first.' });
  if (req.auth.role === 'viewer') return res.status(403).json({ code: 'READ_ONLY', message: 'This login can view but not edit.' });
  next();
}

const NO_MATCH = 'That name and password do not match.';
const SLOW_DOWN = 'Too many tries. Wait 15 minutes and try again.';
const tooMany = () => fail(429, 'SLOW_DOWN', SLOW_DOWN);
// A password nobody has. Every refusal that has no real password to check runs one check against it, so
// an unknown name, a removed person and someone with no password yet all take as long to refuse as a
// wrong password does.
let decoy = null;
async function decoyCheck(pw) {
  if (!decoy) decoy = hashPassword(crypto.randomBytes(18).toString('base64'));
  await verifyPassword(pw, await decoy);
}

/**
 * Sign a person in by name and password. `shared` is the company password, which only works for someone
 * who has no password of their own yet, only together with `newPassword`, and only while first-time setup
 * is switched on. `ip` is the address the try comes from; tries are counted under it (see SIGN_IN_LIMITS).
 * Returns { token, user, emp }. Throws { status, code, message }.
 */
async function login(repo, { name, password, newPassword, shared = '', limiter, limits = SIGN_IN_LIMITS, ip = '' }) {
  const typed = norm(name).slice(0, 200);
  const pw = typeof password === 'string' && password.length <= 1000 ? password : '';
  const addr = addressKey(ip);
  // The try is counted here, before anything is looked up or awaited. It is given back further down when
  // the password turns out to be right.
  const addrKey = `addr:${addr}`;
  const nameKey = `name+addr:${addr} ${typed}`;
  if (limiter && !limiter.take([[addrKey, limits.address], [nameKey, limits.nameAddress]])) throw tooMany();
  const counted = [addrKey, nameKey];
  const refuse = (message = NO_MATCH) => fail(401, 'AUTH', message);

  const matches = typed ? (await livePeople(repo)).filter((p) => p.names.has(typed)) : [];
  if (matches.length !== 1) {
    await decoyCheck(pw);
    throw refuse(matches.length > 1 ? 'More than one person matches that name. Use your full name or email.' : NO_MATCH);
  }
  const { emp } = matches[0];
  let { user } = matches[0];
  // Tries under any of a person's names count together, so nobody gets eight more by switching names.
  // From one address a person gets 8; from everywhere together 40, so a right password from another
  // address still gets in while a guesser's address is locked.
  const personAddrKey = `person+addr:${addr} ${emp.id}`;
  const personKey = `person:${emp.id}`;
  if (limiter && !limiter.take([[personAddrKey, limits.personAddress], [personKey, limits.person]])) {
    limiter.refund(counted); // turned away unseen, so not a try
    throw tooMany();
  }
  counted.push(personAddrKey, personKey);

  if (user && (user.is_active === false || user.deleted_at)) {
    await decoyCheck(pw);
    throw refuse();
  }

  const stored = user ? user.password_hash : null;
  const temporary = isTemp(stored);
  let needsNew = false;
  if (stored && !temporary) {
    if (!(await verifyPassword(pw, stored))) throw refuse();
  } else if (temporary) {
    if (!(await verifyPassword(tidyTempPassword(pw), stored))) throw refuse();
    needsNew = true;
  } else {
    // No password yet. The shared one is quick to compare, so the decoy check runs first either way.
    await decoyCheck(pw);
    if (!(await sharedSetupOn(repo)) || !passwordOk(pw, shared)) throw refuse();
    needsNew = true;
  }

  let hash = null;
  if (needsNew) {
    // The password was right, so these two answers do not count as failed tries.
    if (newPassword === undefined || newPassword === null || newPassword === '') {
      if (limiter) limiter.refund(counted);
      throw fail(409, 'SET_PASSWORD', 'Choose your own password to finish signing in.');
    }
    const names = [emp.id, emp.first_name, emp.last_name, emp.display_name, fullName(emp), emp.email, user && user.username, user && user.email];
    let weak = checkNewPassword(newPassword, { shared, names });
    if (!weak && temporary && tidyTempPassword(newPassword) === tidyTempPassword(pw)) weak = 'Choose a password that is not the temporary one.';
    if (weak) {
      if (limiter) limiter.refund(counted);
      throw fail(400, 'WEAK_PASSWORD', weak);
    }
    hash = await hashPassword(newPassword);
  }

  const ctx = getContext();
  ctx.employee_id = emp.id;
  if (!user) user = await ensureUser(repo, emp.id);
  if (!user) throw refuse();
  ctx.user_id = user.id;
  if (hash) {
    // A first or new password starts clean: any session left from before it (the shared-password days, or
    // before a reset) is ended here, or it would start counting again now that the person has a password.
    await endSessions(repo, user.id);
    user = await repo.update('users', user.id, { password_hash: hash });
  }

  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + FOURTEEN_DAYS_MS).toISOString();
  await repo.insert('user_sessions', {
    token_hash: sha256(token),
    user_id: user.id,
    employee_id: user.employee_id,
    expires_at: expires,
  });
  await repo.recordLogin(user.id);
  if (limiter) {
    // The counts for this name and person at this address start over. The two wide ones (the address,
    // the person from everywhere) only get this one try back, so a sign-in does not reset a guesser's count.
    limiter.clear([nameKey, personAddrKey]);
    limiter.refund([addrKey, personKey]);
  }
  return { token, user, emp };
}

const displayName = (auth) => (auth.employee ? (auth.employee.display_name || auth.employee.first_name) : auth.user.display_name);

/**
 * POST /api/login, GET /api/account, POST /api/account/password,
 * GET and PUT /api/admin/signin (admin: first-time setup with the shared password on or off).
 * `limits` is for tests only.
 */
function mountSignIn(app, { repo, password = '', secureCookies = false, limiter = createLimiter(), limits }) {
  const max = { ...SIGN_IN_LIMITS, ...(limits || {}) };
  app.post('/api/login', async (req, res, next) => {
    try {
      const body = req.body || {};
      const { token, user, emp } = await login(repo, {
        name: body.name !== undefined ? body.name : body.employeeId,
        password: body.password,
        newPassword: body.newPassword,
        shared: password,
        limiter,
        limits: max,
        ip: req.ip,
      });
      setSessionCookie(res, token, { secure: secureCookies });
      res.json({
        ok: true,
        user: { id: user.id, employeeId: user.employee_id, name: emp.display_name || emp.first_name, role: user.role_id },
      });
    } catch (err) { next(err); }
  });

  app.get('/api/account', requireUser, (req, res) => {
    const { user, employee } = req.auth;
    res.json({
      name: displayName(req.auth),
      email: (employee && employee.email) || user.email || null,
      role: req.auth.role,
      lastLogin: user.last_login_at || null,
    });
  });

  app.post('/api/account/password', requireUser, async (req, res, next) => {
    try {
      const { user, employee } = req.auth;
      const body = req.body || {};
      const current = typeof body.current === 'string' && body.current.length <= 1000 ? body.current : '';
      // Counted like a sign-in try for this person, before the password is checked.
      const who = user.employee_id || user.id;
      const personAddrKey = `person+addr:${addressKey(req.ip)} ${who}`;
      const personKey = `person:${who}`;
      if (!limiter.take([[personAddrKey, max.personAddress], [personKey, max.person]])) throw tooMany();
      if (!(await verifyPassword(current, user.password_hash))) throw fail(401, 'AUTH', 'That is not your current password.');
      limiter.clear([personAddrKey]);
      limiter.refund([personKey]);
      const names = employee
        ? [employee.id, employee.first_name, employee.last_name, employee.display_name, fullName(employee), employee.email, user.username, user.email]
        : [user.username, user.display_name, user.email];
      let weak = checkNewPassword(body.next, { shared: password, names });
      if (!weak && body.next === current) weak = 'Choose a password that is different from the current one.';
      if (weak) throw fail(400, 'WEAK_PASSWORD', weak);
      await repo.update('users', user.id, { password_hash: await hashPassword(body.next) });
      await endSessions(repo, user.id, req.auth.sessionId);
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  const adminOnly = (req, res, next) => {
    if (!req.auth) return res.status(401).json({ code: 'AUTH', message: 'Sign in first.' });
    if (req.auth.role !== 'admin') return res.status(403).json({ code: 'ADMIN_ONLY', message: 'Only an admin can change how people sign in.' });
    next();
  };

  app.get('/api/admin/signin', adminOnly, async (_req, res, next) => {
    try { res.json({ sharedSetup: await sharedSetupOn(repo) }); } catch (err) { next(err); }
  });

  // Off: the shared company password stops working for everyone, and a new person gets in only with a
  // temporary password from a reset. Saved through the audited repo, so the log shows who switched it.
  app.put('/api/admin/signin', adminOnly, async (req, res, next) => {
    try {
      const on = req.body ? req.body.sharedSetup : undefined;
      if (typeof on !== 'boolean') {
        return res.status(400).json({ code: 'INVALID', message: 'Say whether first-time setup with the company password is on or off.' });
      }
      await repo.setSetting(SHARED_SETUP_KEY, on ? 'on' : 'off');
      res.json({ sharedSetup: await sharedSetupOn(repo) });
    } catch (err) { next(err); }
  });
}

module.exports = {
  COOKIE, sha256, readCookie, setSessionCookie, clearSessionCookie, passwordOk, createLimiter, addressKey,
  SIGN_IN_LIMITS, SHARED_SETUP_KEY, sharedSetupOn,
  signInNames, livePeople, ensureUser, endSessions, loadAuth, authMiddleware, requireUser, requireWriter,
  login, mountSignIn, displayName,
};
