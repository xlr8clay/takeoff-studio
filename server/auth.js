'use strict';
const crypto = require('node:crypto');
const { getContext, runWithContext } = require('../db/context');

const COOKIE = 'wpm_session';
const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;
const MIN_PASSWORD = 10;

// ---- personal passwords: scrypt, salted, stored as scrypt$N$r$p$salt$hash (base64)
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function verifyPassword(pw, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, hashB64] = parts;
  const want = Buffer.from(hashB64, 'base64');
  const got = crypto.scryptSync(String(pw ?? ''), Buffer.from(saltB64, 'base64'), want.length, { N: Number(N), r: Number(r), p: Number(p) });
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
function passwordProblem(pw, teamPassword) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (pw.length > 200) return 'That password is too long.';
  if (teamPassword && pw === teamPassword) return 'Pick a password of your own, not the team password.';
  return null;
}

// ---- wrong-password throttle: 8 misses in 15 minutes for one name from one address locks that pair for 15 minutes
const MISS_LIMIT = 8;
const MISS_WINDOW_MS = 15 * 60 * 1000;
const misses = new Map();
function throttleKey(employeeId, ip) { return `${employeeId}|${ip || ''}`; }
function lockedOut(key) {
  const m = misses.get(key);
  if (!m) return false;
  if (Date.now() - m.first > MISS_WINDOW_MS) { misses.delete(key); return false; }
  return m.n >= MISS_LIMIT;
}
function noteMiss(key) {
  const m = misses.get(key);
  if (!m || Date.now() - m.first > MISS_WINDOW_MS) misses.set(key, { n: 1, first: Date.now() });
  else m.n += 1;
}
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return '';
}

function setSessionCookie(res, token) {
  const parts = [`${COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${FOURTEEN_DAYS_MS / 1000}`];
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function passwordOk(given, expected) {
  if (!expected) return true;
  const a = sha256(String(given ?? ''));
  const b = sha256(String(expected));
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** Find or create the login row for one of the five seeded employees. */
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

async function loadAuth(repo, token) {
  if (!token) return null;
  const [session] = await repo.list('user_sessions', { token_hash: sha256(token) });
  if (!session) return null;
  if (session.expires_at && Date.parse(session.expires_at) < Date.now()) return null;
  const user = session.user_id ? await repo.get('users', session.user_id) : null;
  if (!user || user.is_active === false) return null;
  if (!user.password_hash) return null; // signed in before personal passwords, or reset by an admin: sign in again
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

/**
 * Sign in with a personal password. Someone with no password yet (first sign-in, or reset by an admin) proves
 * themself with the team password (APP_PASSWORD) and must choose their own in the same request (newPassword);
 * without it the answer is 403 SET_PASSWORD and the page asks for one.
 */
async function login(repo, { employeeId, password, newPassword, teamPassword, ip }) {
  const key = throttleKey(employeeId, ip);
  if (lockedOut(key)) throw fail(429, 'LOCKED', 'Too many wrong passwords. Wait 15 minutes and try again.');
  const ctx = getContext();
  ctx.employee_id = employeeId;
  const user = employeeId ? await ensureUser(repo, employeeId) : null;
  if (!user) throw fail(400, 'INVALID', 'Unknown employee.');
  if (user.is_active === false) throw fail(403, 'INACTIVE', 'This sign-in is turned off. Ask an admin.');
  ctx.user_id = user.id;

  if (user.password_hash) {
    if (!verifyPassword(password, user.password_hash)) { noteMiss(key); throw fail(401, 'AUTH', 'Wrong password.'); }
  } else {
    if (!passwordOk(password, teamPassword)) {
      noteMiss(key);
      throw fail(401, 'AUTH', 'Wrong password. The first time you sign in, use the team password.');
    }
    if (newPassword == null || newPassword === '') throw fail(403, 'SET_PASSWORD', 'Choose your own password to finish signing in.');
    const bad = passwordProblem(newPassword, teamPassword);
    if (bad) throw fail(400, 'WEAK_PASSWORD', bad);
    await repo.update('users', user.id, { password_hash: hashPassword(newPassword) });
  }
  misses.delete(key);
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + FOURTEEN_DAYS_MS).toISOString();
  await repo.insert('user_sessions', {
    token_hash: sha256(token),
    user_id: user.id,
    employee_id: user.employee_id,
    expires_at: expires,
  });
  await repo.recordLogin(user.id);
  return { token, user };
}

/** End every open session of a user except one (the one changing the password keeps theirs). */
async function endSessions(repo, userId, { except } = {}) {
  for (const s of await repo.list('user_sessions', { user_id: userId })) if (s.id !== except) await repo.softDelete('user_sessions', s.id);
}

/** A signed-in user changes their own password. Their other devices are signed out. */
async function changePassword(repo, auth, { current, next, teamPassword }) {
  const user = await repo.get('users', auth.userId);
  if (!user || !verifyPassword(current, user.password_hash)) throw fail(401, 'AUTH', 'Your current password is wrong.');
  const bad = passwordProblem(next, teamPassword);
  if (bad) throw fail(400, 'WEAK_PASSWORD', bad);
  await repo.update('users', user.id, { password_hash: hashPassword(next) });
  await endSessions(repo, user.id, { except: auth.sessionId });
}

/** An admin clears someone's password: they are signed out and choose a new one at their next sign-in. */
async function resetPassword(repo, userId) {
  await repo.update('users', userId, { password_hash: null });
  await endSessions(repo, userId);
}

module.exports = {
  COOKIE, sha256, readCookie, setSessionCookie, clearSessionCookie, passwordOk,
  ensureUser, loadAuth, authMiddleware, requireUser, requireWriter, login, changePassword, resetPassword,
  hashPassword, verifyPassword, passwordProblem, MIN_PASSWORD,
};
