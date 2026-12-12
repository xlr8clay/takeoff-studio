'use strict';
const { openDb } = require('../db/client');
const { migrate } = require('../db/migrate');
const { createRepo } = require('../db/repo');
const { seed } = require('../db/seed');

/** Fresh in-memory PGlite (or a dir), migrated, optionally seeded. Never touches DATABASE_URL. */
async function freshRepo({ withSeed = false, pgliteDir = 'memory' } = {}) {
  const h = await openDb({ url: '', pgliteDir });
  await migrate(h);
  const repo = createRepo(h);
  if (withSeed) await seed(repo);
  return repo;
}

/** Minimal valid old-shape project document. */
function miniDoc(id, over = {}) {
  return {
    id, rev: 1, name: `Test project ${id}`, gc: '', location: '', bidDate: '2026-01-10', markupPct: null, taxPct: 0.07,
    avgLoadTons: 20, hoursPerDay: 10, fillTonsPerCY: 1.4, baseTonsPerCY: 1.6,
    sections: [{ id: 's1', name: 'Earthwork', area: 'Onsite', row: 1, division: 'Earthwork' }],
    lines: [{
      id: 'L1', sectionId: 's1', group: '', bidItemRow: 1, description: 'Excavation', unit: 'CY', qty: 1000, include: true,
      sheetRef: '', flag: '', notes: '', priceSource: '', qtySource: 'estimator', aiQty: null, aiConfidence: null, estQty: 1000,
      items: [{ id: 'I1', label: 'Excavate', qty: null, unit: 'CY', production: 500, laborRateHr: 100, equipRateHr: 200, rateRef: 'pa-10' }],
      excludedReason: '', quoteIds: [], proposalGroup: 'EARTHWORK',
    }],
    openItems: [], assumptions: [], plans: [], aiProposals: [], proposal: { title: '', quoteTo: '', footnote: true },
    ...over,
  };
}

const n = (v) => (v === null || v === undefined ? v : Number(v));

/** The shared company password the test servers are started with. Made up; not a real secret. */
const SHARED = 'secret';
/** A made-up own password for a test person, different for each name. */
const ownPassword = (name) => `own-pw-${String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-2468`;

/**
 * Sign a person in from scratch, the way someone does the first time: the shared company password alone
 * is refused with SET_PASSWORD, and the shared password plus a new password of their own gets a session.
 * `call(method, url, body)` is the test's own fetch wrapper (it keeps the cookie). Returns the last response.
 */
async function signIn(call, name, { shared = SHARED, password = ownPassword(name) } = {}) {
  const first = await call('POST', '/api/login', { name, password: shared });
  if (first.status !== 409) throw new Error(`first sign-in of ${name} without a new password: expected 409, got ${first.status}`);
  const done = await call('POST', '/api/login', { name, password: shared, newPassword: password });
  if (done.status !== 200) throw new Error(`first sign-in of ${name}: expected 200, got ${done.status}`);
  return done;
}

/** Sign in someone who already chose their password (with signIn above). */
async function signInAgain(call, name, password = ownPassword(name)) {
  const done = await call('POST', '/api/login', { name, password });
  if (done.status !== 200) throw new Error(`sign-in of ${name}: expected 200, got ${done.status}`);
  return done;
}

/**
 * A browser-like caller for one person: keeps the session cookie between calls.
 * call(method, url, body, { headers, raw }) -> { status, json, text, bytes, headers }.
 * `raw` (a Buffer) is sent as application/octet-stream instead of a JSON body.
 */
function makeAgent(base) {
  let cookie = '';
  return async function call(method, url, body, { headers = {}, raw } = {}) {
    const res = await fetch(base + url, {
      method,
      headers: { 'content-type': raw ? 'application/octet-stream' : 'application/json', ...(cookie ? { cookie } : {}), ...headers },
      body: raw || (body === undefined ? undefined : JSON.stringify(body)),
    });
    const set = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const bytes = Buffer.from(await res.arrayBuffer());
    const text = bytes.toString('utf8');
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: res.status, json, text, bytes, headers: res.headers, setCookie: set };
  };
}

module.exports = { freshRepo, miniDoc, n, SHARED, ownPassword, signIn, signInAgain, makeAgent };
