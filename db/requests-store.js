'use strict';
/**
 * Requests: a person uploads documents and says what to do with them; the admin's own computer (the
 * worker) picks the request up, does the work and sends back an answer and result files.
 *
 * There is no table for this. Each request is one JSON document in app_settings under req:<uuid>, the worker
 * keys are one document under worker.keys, and file bytes are rows in stored_files. Every change is a
 * compare-and-swap on the stored JSON text, so two writers can never both win: the loser reads again and
 * retries, and a worker that loses the race for a request moves on to the next one.
 *
 *   const store = createRequestsStore(repo);
 */
const crypto = require('node:crypto');

const MB = 1024 * 1024;
const LIMITS = Object.freeze({
  fileBytes: 40 * MB, // one uploaded file
  filesPerRequest: 12,
  requestBytes: 150 * MB, // all uploaded files of one request
  instructionsChars: 8000,
  titleChars: 200,
  draftsPerUser: 10, // started but not sent, at one time
  draftsPerDay: 60, // requests started per user, rolling 24 hours
  requestsPerUser: 200, // requests one person can keep, in any state
  userBytes: 600 * MB, // uploaded and result files of all of one person's requests together
  openPerUser: 5, // queued or running
  submitsPerDay: 30, // per user, rolling 24 hours
  resultFiles: 20,
  resultFileBytes: 40 * MB,
  resultBytes: 150 * MB,
  answerChars: 400000,
  noteChars: 200,
  staleMs: 3 * 60 * 1000, // a running request with no heartbeat for this long is taken back
  attempts: 2,
  workerKeys: 5,
});
const DAY_MS = 24 * 60 * 60 * 1000;
const REQ_PREFIX = 'req:';
const KEYS_KEY = 'worker.keys';
const SUBMITS_KEY = 'req.submits';
const DRAFTS_KEY = 'req.drafts';
const NAME_CHARS = 200;
const KEY_PREFIX = 'wpmw_';
const STOPPED_TWICE = 'The processing computer stopped twice while working on this.';
const CAS_TRIES = 6;

function fail(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const isId = (id) => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);

/** Half of a character pair with its other half missing. Such a string cannot be written as UTF-8 or put in a header. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** The first `n` UTF-16 units of `s`, or one fewer when the cut would fall inside a character pair (an emoji, say). */
function cutChars(s, n) {
  if (s.length <= n) return s;
  const last = s.charCodeAt(n - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? n - 1 : n);
}

/**
 * A file name safe to store, to send in a header and to write on Windows: base name only, no control or
 * reserved characters, no broken character pairs, 200 chars (never cut through the middle of a character).
 */
function cleanName(raw) {
  let s = typeof raw === 'string' ? raw : '';
  s = s.split(/[\\/]/).pop().replace(LONE_SURROGATE, '');
  // eslint-disable-next-line no-control-regex
  s = cutChars(s.replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '_').trim(), NAME_CHARS).replace(/[. ]+$/, '');
  return s || 'file';
}

/** `name`, or `name (2).ext` and so on when the list already has it (compared without case, as Windows does). */
function uniqueName(name, taken) {
  const have = new Set(taken.map((n) => n.toLowerCase()));
  if (!have.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 2; ; i++) {
    const tail = ` (${i})${ext}`;
    const next = cutChars(stem, NAME_CHARS - tail.length) + tail;
    if (!have.has(next.toLowerCase())) return next;
  }
}

const sumSize = (files) => files.reduce((n, f) => n + (Number(f.size) || 0), 0);

function makeKey() {
  const key = KEY_PREFIX + crypto.randomBytes(32).toString('base64url');
  return { key, hash: sha256(key) };
}

function createRequestsStore(repo, { limits = LIMITS, now = () => Date.now() } = {}) {
  const q = (text, params) => repo.handle.query(text, params);
  const iso = () => new Date(now()).toISOString();

  // ---------------------------------------------------------------- documents
  async function readText(key) {
    const rows = await q('select setting_value from app_settings where setting_key = $1', [key]);
    return rows.length ? rows[0].setting_value : null;
  }
  async function insertText(key, text) {
    const rows = await q(
      'insert into app_settings (setting_key, setting_value, updated_at) values ($1, $2, now()) on conflict (setting_key) do nothing returning setting_key',
      [key, text],
    );
    return rows.length === 1;
  }
  /** Write `next` only if the stored text is still `prev`. */
  async function swapText(key, prev, next) {
    const rows = await q(
      'update app_settings set setting_value = $3, updated_at = now() where setting_key = $1 and setting_value = $2 returning setting_key',
      [key, prev, next],
    );
    return rows.length === 1;
  }
  async function deleteText(key, prev) {
    const rows = await q('delete from app_settings where setting_key = $1 and setting_value = $2 returning setting_key', [key, prev]);
    return rows.length === 1;
  }

  /**
   * Change one JSON document. `fn(doc)` gets a fresh copy (or `empty` when there is none) and returns the
   * new document, or undefined for "no change". It may throw to refuse. Retried when someone else wrote first.
   */
  async function mutateKey(key, fn, { empty = null } = {}) {
    for (let i = 0; i < CAS_TRIES; i++) {
      const prev = await readText(key);
      if (prev === null && empty === null) return null;
      const doc = prev === null ? JSON.parse(JSON.stringify(empty)) : JSON.parse(prev);
      const out = await fn(doc);
      if (out === undefined) return doc;
      const next = JSON.stringify(out);
      if (next === prev) return out;
      if (prev === null ? await insertText(key, next) : await swapText(key, prev, next)) return out;
    }
    throw fail(409, 'BUSY', 'That changed while it was being saved. Try again.');
  }

  // ---------------------------------------------------------------- requests
  const keyOf = (id) => REQ_PREFIX + id;

  async function get(id) {
    if (!isId(id)) return null;
    const text = await readText(keyOf(id));
    return text === null ? null : JSON.parse(text);
  }

  /** Every request, newest first. */
  async function list() {
    const rows = await q("select setting_value from app_settings where setting_key like 'req:%'");
    return rows.map((r) => JSON.parse(r.setting_value)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  }

  /** Change one request. `fn` as in mutateKey. Throws 404 when it is gone. */
  async function mutate(id, fn) {
    const out = isId(id) ? await mutateKey(keyOf(id), fn) : null;
    if (out === null) throw fail(404, 'NOT_FOUND', 'No such request.');
    return out;
  }

  async function create({ userId, employeeId, userName, title, instructions }) {
    const doc = {
      id: crypto.randomUUID(), userId, employeeId: employeeId || null, userName: userName || '', title, instructions,
      status: 'draft', cancelRequested: false, files: [], results: [],
      answer: '', error: '', note: '', attempts: 0, worker: '', workerKeyId: '',
      createdAt: iso(), submittedAt: null, startedAt: null, heartbeatAt: null, finishedAt: null, meta: {},
    };
    await insertText(keyOf(doc.id), JSON.stringify(doc));
    return doc;
  }

  /** Remove a request that is not running. Returns the removed document so its files can be freed. */
  async function remove(id) {
    for (let i = 0; i < CAS_TRIES; i++) {
      const prev = isId(id) ? await readText(keyOf(id)) : null;
      if (prev === null) throw fail(404, 'NOT_FOUND', 'No such request.');
      const doc = JSON.parse(prev);
      if (doc.status === 'running') throw fail(409, 'BUSY', 'This request is being worked on. Cancel it and wait for it to stop, then delete it.');
      if (await deleteText(keyOf(id), prev)) return doc;
    }
    throw fail(409, 'BUSY', 'That changed while it was being deleted. Try again.');
  }

  /** Take the space of a stored file back: the row stays (soft-deleted) but its bytes are dropped. */
  async function freeFile(fileId) {
    try { await repo.softDelete('stored_files', fileId); } catch (err) { if (err.code !== 'NOT_FOUND') throw err; }
    await q("update stored_files set bytes = ''::bytea where id = $1", [fileId]);
  }

  /**
   * Count one more of something for a user in the log under `key`, or refuse with `message`: at most `max`
   * in any 24 hours. Kept apart from the requests themselves so deleting requests does not give the allowance back.
   */
  async function countDaily(key, userId, max, message) {
    const at = now();
    await mutateKey(key, (log) => {
      for (const k of Object.keys(log)) {
        log[k] = log[k].filter((t) => t > at - DAY_MS);
        if (!log[k].length) delete log[k];
      }
      const mine = log[userId] || [];
      if (mine.length >= max) throw fail(429, 'TOO_MANY', message);
      log[userId] = [...mine, at];
      return log;
    }, { empty: {} });
  }
  const countSubmit = (userId) => countDaily(SUBMITS_KEY, userId, limits.submitsPerDay,
    `You have sent ${limits.submitsPerDay} requests in the last 24 hours. Try again later.`);
  /** At most `draftsPerDay` requests started by one person in any 24 hours, sent or not, deleted or not. */
  const countDraft = (userId) => countDaily(DRAFTS_KEY, userId, limits.draftsPerDay,
    `You have started ${limits.draftsPerDay} requests in the last 24 hours. Wait a while before starting another.`);

  /** What one person has on file: how many requests, how many of them drafts, and the bytes of all their files. */
  async function usage(userId) {
    const mine = (await list()).filter((d) => d.userId === userId);
    return {
      requests: mine.length,
      drafts: mine.filter((d) => d.status === 'draft').length,
      bytes: mine.reduce((n, d) => n + sumSize(d.files) + sumSize(d.results), 0),
    };
  }

  // Checking a person's totals and then writing is two steps. They are done one at a time per person, so
  // uploads or new requests sent side by side cannot each see room that only one of them can have.
  const queues = new Map();
  function oneAtATime(userId, fn) {
    const prev = queues.get(userId) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => {});
    queues.set(userId, tail);
    tail.then(() => { if (queues.get(userId) === tail) queues.delete(userId); });
    return run;
  }

  /** draft -> queued, within the per-user limits. */
  async function submit(id) {
    const cur = await get(id);
    if (!cur) throw fail(404, 'NOT_FOUND', 'No such request.');
    if (cur.status !== 'draft') throw fail(409, 'NOT_DRAFT', 'This request was already sent.');
    const open = (await list()).filter((r) => r.userId === cur.userId && (r.status === 'queued' || r.status === 'running')).length;
    if (open >= limits.openPerUser) {
      throw fail(429, 'TOO_MANY', `You already have ${limits.openPerUser} requests waiting or running. Wait for one to finish.`);
    }
    await countSubmit(cur.userId);
    return mutate(id, (doc) => {
      if (doc.status !== 'draft') throw fail(409, 'NOT_DRAFT', 'This request was already sent.');
      return { ...doc, status: 'queued', submittedAt: iso(), cancelRequested: false, attempts: 0, error: '', note: '' };
    });
  }

  /**
   * queued -> cancelled at once; running is flagged and the worker stops it. A draft was never sent, so there
   * is nothing to keep: it is removed, and comes back marked `deleted` so the caller can free its files.
   * Anything else is left as it is.
   */
  async function cancel(id) {
    for (let i = 0; i < CAS_TRIES; i++) {
      const prev = isId(id) ? await readText(keyOf(id)) : null;
      if (prev === null) throw fail(404, 'NOT_FOUND', 'No such request.');
      const doc = JSON.parse(prev);
      if (doc.status === 'draft') {
        if (await deleteText(keyOf(id), prev)) return { ...doc, status: 'cancelled', finishedAt: iso(), deleted: true };
        continue;
      }
      let next = null;
      if (doc.status === 'queued') next = { ...doc, status: 'cancelled', finishedAt: iso() };
      else if (doc.status === 'running' && !doc.cancelRequested) next = { ...doc, cancelRequested: true };
      if (!next) return doc;
      if (await swapText(keyOf(id), prev, JSON.stringify(next))) return next;
    }
    throw fail(409, 'BUSY', 'That changed while it was being saved. Try again.');
  }

  /**
   * Take back running requests whose worker went quiet: back to queued for another try, or failed after
   * the second one. One the requester already cancelled is simply closed.
   */
  async function sweepStale() {
    const cutoff = now() - limits.staleMs;
    const quiet = (d) => d.status === 'running' && !(Date.parse(d.heartbeatAt || d.startedAt || '') > cutoff);
    let changed = 0;
    for (const seen of (await list()).filter(quiet)) {
      let dropped = [];
      try {
        await mutate(seen.id, (doc) => {
          dropped = [];
          if (!quiet(doc)) return undefined;
          if (doc.cancelRequested) return { ...doc, status: 'cancelled', finishedAt: iso(), note: '' };
          if (doc.attempts >= limits.attempts) return { ...doc, status: 'failed', error: STOPPED_TWICE, finishedAt: iso(), note: '' };
          // The next try starts clean: result files from the try that stopped are dropped.
          dropped = doc.results;
          return { ...doc, status: 'queued', worker: '', workerKeyId: '', startedAt: null, heartbeatAt: null, note: '', results: [] };
        });
        changed += 1;
      } catch (err) {
        if (err.code !== 'NOT_FOUND' && err.code !== 'BUSY') throw err;
        dropped = [];
      }
      for (const f of dropped) await freeFile(f.id);
    }
    return changed;
  }

  /** Hand the oldest waiting request to a worker, or null when nothing waits. */
  async function claim({ worker, keyId }) {
    await sweepStale();
    const waiting = (await list()).filter((d) => d.status === 'queued')
      .sort((a, b) => (a.submittedAt < b.submittedAt ? -1 : a.submittedAt > b.submittedAt ? 1 : 0));
    for (const seen of waiting) {
      const key = keyOf(seen.id);
      const prev = await readText(key);
      if (prev === null) continue;
      const doc = JSON.parse(prev);
      if (doc.status !== 'queued') continue;
      const at = iso();
      const next = {
        ...doc, status: 'running', attempts: (doc.attempts || 0) + 1, startedAt: at, heartbeatAt: at,
        worker: String(worker || '').slice(0, 100), workerKeyId: keyId, cancelRequested: false, note: '',
      };
      // One try per request: if another worker got there first, move on to the next request.
      if (await swapText(key, prev, JSON.stringify(next))) return next;
    }
    return null;
  }

  /** Change a request this worker key is running; 409 NOT_YOURS otherwise. */
  async function mutateRunning(id, keyId, fn) {
    const notYours = () => fail(409, 'NOT_YOURS', 'This request is not running on this computer.');
    if (!isId(id)) throw notYours();
    const out = await mutateKey(keyOf(id), (doc) => {
      if (doc.status !== 'running' || doc.workerKeyId !== keyId) throw notYours();
      return fn(doc);
    });
    if (out === null) throw notYours();
    return out;
  }

  const heartbeat = (id, keyId, note) => mutateRunning(id, keyId, (doc) => ({
    ...doc, heartbeatAt: iso(), note: typeof note === 'string' ? note.slice(0, limits.noteChars) : doc.note,
  }));

  function finish(id, keyId, { ok, answer, error, meta } = {}) {
    return mutateRunning(id, keyId, (doc) => {
      let text = typeof answer === 'string' ? answer : '';
      if (text.length > limits.answerChars) {
        text = `${text.slice(0, limits.answerChars)}\n\n[The answer was longer than ${limits.answerChars.toLocaleString('en-US')} characters and was cut here.]`;
      }
      let extra = {};
      if (meta && typeof meta === 'object' && !Array.isArray(meta) && JSON.stringify(meta).length <= 20000) extra = meta;
      const failed = ok !== true;
      return {
        ...doc,
        status: doc.cancelRequested ? 'cancelled' : failed ? 'failed' : 'done',
        answer: text,
        error: failed ? (typeof error === 'string' && error.trim() ? error.trim().slice(0, 2000) : 'The processing computer could not finish this.') : '',
        note: '', meta: extra, heartbeatAt: iso(), finishedAt: iso(),
      };
    });
  }

  async function counts() {
    const all = await list();
    return { queued: all.filter((d) => d.status === 'queued').length, running: all.filter((d) => d.status === 'running').length };
  }

  // ---------------------------------------------------------------- worker keys
  async function listKeys() {
    const text = await readText(KEYS_KEY);
    return text === null ? [] : JSON.parse(text);
  }

  /** Make a key. The key itself is returned here and nowhere else; only its sha256 is stored. */
  async function createKey({ name, createdBy }) {
    const { key, hash } = makeKey();
    const row = { id: crypto.randomUUID(), name, hash, createdAt: iso(), createdBy: createdBy || null, lastSeenAt: null };
    await mutateKey(KEYS_KEY, (keys) => {
      if (keys.length >= limits.workerKeys) throw fail(400, 'LIMIT', `There can be up to ${limits.workerKeys} worker keys. Remove one first.`);
      return [...keys, row];
    }, { empty: [] });
    return { id: row.id, name: row.name, key };
  }

  async function removeKey(id) {
    let found = false;
    await mutateKey(KEYS_KEY, (keys) => {
      found = keys.some((k) => k.id === id);
      return found ? keys.filter((k) => k.id !== id) : undefined;
    }, { empty: [] });
    return found;
  }

  /** The key row a presented key belongs to, or null. */
  async function findKey(presented) {
    if (typeof presented !== 'string' || !presented.startsWith(KEY_PREFIX) || presented.length > 200) return null;
    const hash = Buffer.from(sha256(presented));
    return (await listKeys()).find((k) => typeof k.hash === 'string' && k.hash.length === hash.length && crypto.timingSafeEqual(Buffer.from(k.hash), hash)) || null;
  }

  const touchKey = (id, at) => mutateKey(KEYS_KEY, (keys) => {
    const k = keys.find((x) => x.id === id);
    if (!k || (k.lastSeenAt && k.lastSeenAt >= at)) return undefined;
    k.lastSeenAt = at;
    return keys;
  }, { empty: [] });

  return {
    limits, get, list, create, mutate, remove, freeFile, submit, cancel, usage, countDraft, oneAtATime, sweepStale, claim, mutateRunning, heartbeat, finish, counts,
    listKeys, createKey, removeKey, findKey, touchKey,
  };
}

module.exports = {
  createRequestsStore, LIMITS, MB, cleanName, cutChars, uniqueName, sumSize, isId, fail,
  REQ_PREFIX, KEYS_KEY, SUBMITS_KEY, DRAFTS_KEY, KEY_PREFIX, STOPPED_TWICE,
};
