'use strict';
/**
 * Passwords: each person has their own, kept as a salted scrypt hash in users.password_hash.
 *   scrypt$16384$8$1$<salt b64>$<hash b64>
 * A temporary password (set when an admin resets someone) is stored as temp$ + the hash; it signs the
 * person in once, and they must choose a new one in the same step. Nothing here logs or returns a password.
 */
const crypto = require('node:crypto');

const N = 16384;
const R = 8;
const P = 1;
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const TEMP_PREFIX = 'temp$';
const MIN_CHARS = 10;
const MAX_CHARS = 200;
// No 0/O, 1/I/L, 5/S, 8/B, 2/Z: a temporary password is read off a screen and typed by someone else.
const TEMP_ALPHABET = 'ACDEFGHJKMNPQRTUVWXY34679';

function scrypt(pw, salt, keylen, opts) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(pw, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

const isTemp = (stored) => typeof stored === 'string' && stored.startsWith(TEMP_PREFIX);

async function hashPassword(pw) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const key = await scrypt(String(pw), salt, KEY_BYTES, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

function parse(stored) {
  if (typeof stored !== 'string' || !stored) return null;
  const parts = (isTemp(stored) ? stored.slice(TEMP_PREFIX.length) : stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const n = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
  // Only costs this server could have written; a damaged row must not make sign-in burn memory.
  if (!Number.isInteger(n) || n < 2 || n > 131072 || (n & (n - 1)) !== 0) return null;
  if (!Number.isInteger(r) || r < 1 || r > 16 || !Number.isInteger(p) || p < 1 || p > 4) return null;
  const salt = Buffer.from(parts[4], 'base64');
  const hash = Buffer.from(parts[5], 'base64');
  if (!salt.length || hash.length < 16) return null;
  return { n, r, p, salt, hash };
}

/** True when pw matches the stored value (own or temporary). Timing safe. */
async function verifyPassword(pw, stored) {
  const s = parse(stored);
  if (!s || typeof pw !== 'string') return false;
  let key;
  try { key = await scrypt(pw, s.salt, s.hash.length, { N: s.n, r: s.r, p: s.p, maxmem: 256 * 1024 * 1024 }); } catch { return false; }
  return crypto.timingSafeEqual(key, s.hash);
}

/** null when pw is acceptable as a person's own password, else a sentence saying why not. */
function checkNewPassword(pw, { shared = '', names = [] } = {}) {
  if (typeof pw !== 'string' || pw.length < MIN_CHARS) return `Use at least ${MIN_CHARS} characters.`;
  if (pw.length > MAX_CHARS) return `Use ${MAX_CHARS} characters or fewer.`;
  if (shared && pw === shared) return 'Choose a password that is not the shared company password.';
  const low = pw.trim().toLowerCase();
  for (const n of names) {
    if (typeof n === 'string' && n.trim() && n.trim().toLowerCase() === low) return 'Choose a password that is not your name or email.';
  }
  return null;
}

/** A temporary password such as K7QF-M2XP-9RTA: 12 characters that are hard to misread. */
function makeTempPassword() {
  let s = '';
  for (let i = 0; i < 12; i++) s += TEMP_ALPHABET[crypto.randomInt(TEMP_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

/** What someone typed for a temporary password, put back in the form it was issued in (case, dashes, spaces). */
function tidyTempPassword(typed) {
  const s = String(typed ?? '').replace(/[\s-]/g, '').toUpperCase();
  return s.length === 12 ? `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}` : String(typed ?? '');
}

module.exports = {
  hashPassword, verifyPassword, isTemp, checkNewPassword, makeTempPassword, tidyTempPassword,
  TEMP_PREFIX, MIN_CHARS, MAX_CHARS,
};
