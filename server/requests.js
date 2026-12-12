'use strict';
/**
 * Requests: anyone signed in uploads documents and says what to do with them. The request waits in a
 * queue until the admin's own computer (the worker, worker/worker.js) claims it, does the work and sends
 * back an answer and result files. Storage and the queue rules are in db/requests-store.js.
 *
 * People (session cookie; you see your own requests, an admin sees everyone's):
 *   GET    /api/requests/status                 { online, lastSeenAt, queued, running }
 *   GET    /api/requests                        newest first
 *   GET    /api/requests/:id
 *   POST   /api/requests                        { title, instructions } -> a draft
 *   POST   /api/requests/:id/files?name=        raw bytes (application/octet-stream), draft only
 *   DELETE /api/requests/:id/files/:fileId      draft only
 *   POST   /api/requests/:id/submit             draft -> queued
 *   POST   /api/requests/:id/cancel             queued -> cancelled; running -> asked to stop; a draft is deleted
 *   DELETE /api/requests/:id                    not while running; frees the file space
 *   GET    /api/requests/:id/files/:fileId      an uploaded or a result file, always as a download
 * The worker (Authorization: Bearer <key>, no cookie):
 *   GET    /api/worker/ping
 *   POST   /api/worker/claim                    { worker, version } -> 204 or { request }
 *   GET    /api/worker/requests/:id/files/:fileId
 *   POST   /api/worker/requests/:id/heartbeat   { note } -> { cancel }
 *   POST   /api/worker/requests/:id/files?name= raw bytes -> a result file
 *   POST   /api/worker/requests/:id/finish      { ok, answer, error, meta }
 * Admin:
 *   GET    /api/admin/worker                    { keys, online }
 *   POST   /api/admin/worker/keys               { name } -> { id, name, key } (the key is shown only here)
 *   DELETE /api/admin/worker/keys/:id
 *
 * Uploaded files are never served inline or with a guessed type: they come back as
 * application/octet-stream attachments with nosniff, so a planted HTML or SVG file cannot run in the page.
 */
const express = require('express');
const { requireUser, displayName } = require('./auth');
const { createRequestsStore, LIMITS, MB, cleanName, uniqueName, sumSize, fail } = require('../db/requests-store');

const ONLINE_MS = 45 * 1000;
const SEEN_WRITE_MS = 60 * 1000;
const SWEEP_EVERY_MS = 20 * 1000;
// What the worker sends as JSON: an answer of up to 400,000 characters, a short error and a little meta.
const WORKER_JSON = '4mb';

const clean = (v, n) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, n) : '');
const mb = (bytes) => `${Math.round(bytes / MB)} MB`;

/** What a person may see of a request: everything except which worker key ran it. */
function publicDoc(doc) {
  const { workerKeyId: _hidden, ...rest } = doc;
  return rest;
}

/**
 * A Content-Disposition header for a stored file: a plain ASCII name, plus the real one (RFC 5987) when they
 * differ. `kind` is attachment (a download) or inline. A name that cannot be encoded (a damaged character
 * left in an old record) is sent under its ASCII name alone, so the download still works.
 */
function contentDisposition(name, kind = 'attachment') {
  const real = String(name);
  const ascii = real.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  const plain = `${kind === 'inline' ? 'inline' : 'attachment'}; filename="${ascii}"`;
  if (ascii === real) return plain;
  let star;
  try { star = encodeURIComponent(real); } catch { return plain; }
  return `${plain}; filename*=UTF-8''${star.replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}
const attachment = (name) => contentDisposition(name, 'attachment');

function sendFile(res, file, name) {
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', attachment(name));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(file.bytes);
}

function requireAdmin(req, res, next) {
  if (!req.auth) return res.status(401).json({ code: 'AUTH', message: 'Sign in first.' });
  if (req.auth.role !== 'admin') return res.status(403).json({ code: 'ADMIN_ONLY', message: 'Only an admin can manage the processing computer.' });
  next();
}

function mountRequests(app, { repo, limits = LIMITS }) {
  const store = createRequestsStore(repo, { limits });
  const ownerTag = (id) => `req:${id}`;
  const wrap = (fn) => (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); };

  /** Raw upload body up to `limit` bytes; anything larger is refused with 413 TOO_BIG. */
  const rawBody = (limit) => {
    const parse = express.raw({ type: 'application/octet-stream', limit });
    return (req, res, next) => parse(req, res, (err) => {
      if (err && err.type === 'entity.too.large') {
        return res.status(413).json({ code: 'TOO_BIG', message: `That file is over the ${mb(limit)} limit.` });
      }
      next(err);
    });
  };
  /** A JSON body from the worker, read only after its key has been checked. */
  const workerJson = (() => {
    const parse = express.json({ limit: WORKER_JSON });
    return (req, res, next) => parse(req, res, (err) => {
      if (err && err.type === 'entity.too.large') return res.status(413).json({ code: 'TOO_BIG', message: 'That is too much to send at once.' });
      next(err);
    });
  })();
  const uploadedBytes = (req) => {
    if (!Buffer.isBuffer(req.body)) throw fail(400, 'INVALID', 'Send the file as application/octet-stream.');
    if (!req.body.length) throw fail(400, 'INVALID', 'That file is empty.');
    return req.body;
  };
  // The name comes in the X-File-Name header (percent-encoded), which keeps file names out of addresses and
  // request logs; ?name= is still read for older callers.
  const uploadName = (req) => {
    let name = req.get('x-file-name');
    if (name) { try { name = decodeURIComponent(name); } catch { throw fail(400, 'INVALID', 'The file name could not be read.'); } }
    else name = req.query.name;
    if (typeof name !== 'string' || !name.trim()) throw fail(400, 'INVALID', 'The file needs a name.');
    return cleanName(name);
  };
  /** Bytes of a file that belongs to this request, or 404. */
  async function fileOf(id, entry) {
    const file = entry ? await repo.getFile(entry.id) : null;
    if (!file || !file.bytes || file.object_key !== ownerTag(id)) throw fail(404, 'NOT_FOUND', 'No such file.');
    return file;
  }

  // The worker being switched off must not leave a request "running" for good, so stale ones are also
  // taken back when people look, not only when a worker asks for work.
  let sweptAt = 0;
  async function sweep(force = false) {
    if (!force && Date.now() - sweptAt < SWEEP_EVERY_MS) return;
    sweptAt = Date.now();
    await store.sweepStale();
  }

  // ---------------------------------------------------------------- worker keys: who is online
  const seen = new Map(); // key id -> { at, wrote, version }
  async function markSeen(key) {
    const now = Date.now();
    const s = seen.get(key.id) || { at: 0, wrote: 0, version: '' };
    s.at = now;
    seen.set(key.id, s);
    if (now - s.wrote >= SEEN_WRITE_MS) {
      s.wrote = now;
      try { await store.touchKey(key.id, new Date(now).toISOString()); } catch (err) { console.error(`worker key last-seen not saved: ${err.message}`); }
    }
  }
  const lastSeenMs = (key) => Math.max(seen.has(key.id) ? seen.get(key.id).at : 0, Date.parse(key.lastSeenAt || '') || 0);
  async function workerState() {
    const keys = await store.listKeys();
    for (const id of [...seen.keys()]) if (!keys.some((k) => k.id === id)) seen.delete(id);
    const last = Math.max(0, ...keys.map(lastSeenMs));
    return { keys, online: last > 0 && Date.now() - last <= ONLINE_MS, lastSeenAt: last ? new Date(last).toISOString() : null };
  }

  // ---------------------------------------------------------------- people
  const isAdmin = (req) => req.auth.role === 'admin';
  /** The request, if this person may see it. Someone else's request looks the same as one that does not exist. */
  async function owned(req) {
    const doc = await store.get(req.params.id);
    if (!doc || (!isAdmin(req) && doc.userId !== req.auth.userId)) throw fail(404, 'NOT_FOUND', 'No such request.');
    return doc;
  }
  const draftOnly = (doc) => {
    if (doc.status !== 'draft') throw fail(409, 'NOT_DRAFT', 'This request was already sent. Files can only be changed before it is sent.');
  };
  const roomForUpload = (doc, size) => {
    if (doc.files.length >= limits.filesPerRequest) throw fail(400, 'LIMIT', `A request can hold up to ${limits.filesPerRequest} files.`);
    if (sumSize(doc.files) + size > limits.requestBytes) throw fail(413, 'TOO_BIG', `The files of one request can add up to ${mb(limits.requestBytes)}.`);
  };
  /** One person's requests together hold up to `userBytes` of files, uploaded and returned. */
  const storageFull = () => fail(429, 'TOO_MANY',
    `Your requests already hold close to the ${mb(limits.userBytes)} of files one person can keep. Delete old requests you no longer need to make room.`);
  async function roomInStorage(userId, size) {
    const used = (await store.usage(userId)).bytes;
    if (size ? used + size > limits.userBytes : used >= limits.userBytes) throw storageFull();
  }

  app.get('/api/requests/status', requireUser, wrap(async (_req, res) => {
    await sweep();
    const { online, lastSeenAt } = await workerState();
    res.json({ online, lastSeenAt, ...(await store.counts()) });
  }));

  app.get('/api/requests', requireUser, wrap(async (req, res) => {
    await sweep();
    const all = await store.list();
    res.json(all.filter((d) => isAdmin(req) || d.userId === req.auth.userId).map(publicDoc));
  }));

  app.post('/api/requests', requireUser, wrap(async (req, res) => {
    const body = req.body || {};
    const instructions = typeof body.instructions === 'string' ? body.instructions.trim() : '';
    if (!instructions) throw fail(400, 'INVALID', 'Say what you want done with the documents.');
    if (instructions.length > limits.instructionsChars) {
      throw fail(400, 'INVALID', `Keep the instructions under ${limits.instructionsChars.toLocaleString('en-US')} characters.`);
    }
    const userId = req.auth.userId;
    const doc = await store.oneAtATime(userId, async () => {
      const have = await store.usage(userId);
      if (have.requests >= limits.requestsPerUser) {
        throw fail(429, 'TOO_MANY', `You have ${limits.requestsPerUser} requests on file, which is the most one person can keep. Delete old ones you no longer need first.`);
      }
      if (have.drafts >= limits.draftsPerUser) {
        throw fail(429, 'TOO_MANY', `You have ${limits.draftsPerUser} requests that were started but not sent. Send or delete one first.`);
      }
      await store.countDraft(userId);
      return store.create({
        userId,
        employeeId: req.auth.employeeId,
        userName: displayName(req.auth) || '',
        title: clean(body.title, limits.titleChars) || clean(instructions, 80),
        instructions,
      });
    });
    res.status(201).json(publicDoc(doc));
  }));

  app.get('/api/requests/:id', requireUser, wrap(async (req, res) => {
    await sweep();
    res.json(publicDoc(await owned(req)));
  }));

  app.post('/api/requests/:id/files', requireUser, wrap(async (req, _res, next) => {
    // Checked before the body is read, so a request that cannot take the file does not upload it first.
    const doc = await owned(req);
    draftOnly(doc);
    roomForUpload(doc, 0);
    await roomInStorage(doc.userId, 0);
    req.requestOwner = doc.userId;
    next();
  }), rawBody(limits.fileBytes), wrap(async (req, res) => {
    const id = req.params.id;
    const bytes = uploadedBytes(req);
    const wanted = uploadName(req);
    const meta = await repo.storeFile({ filename: wanted, mime: 'application/octet-stream', bytes, object_key: ownerTag(id) });
    let entry;
    try {
      await store.oneAtATime(req.requestOwner, async () => {
        await roomInStorage(req.requestOwner, bytes.length);
        await store.mutate(id, (doc) => {
          draftOnly(doc);
          roomForUpload(doc, bytes.length);
          entry = { id: meta.id, name: uniqueName(wanted, doc.files.map((f) => f.name)), size: bytes.length };
          return { ...doc, files: [...doc.files, entry] };
        });
      });
    } catch (err) {
      await store.freeFile(meta.id);
      throw err;
    }
    res.status(201).json({ file: entry });
  }));

  app.delete('/api/requests/:id/files/:fileId', requireUser, wrap(async (req, res) => {
    await owned(req);
    let found = false;
    await store.mutate(req.params.id, (doc) => {
      draftOnly(doc);
      found = doc.files.some((f) => f.id === req.params.fileId);
      return found ? { ...doc, files: doc.files.filter((f) => f.id !== req.params.fileId) } : undefined;
    });
    if (!found) throw fail(404, 'NOT_FOUND', 'No such file.');
    await store.freeFile(req.params.fileId);
    res.json({ ok: true });
  }));

  app.post('/api/requests/:id/submit', requireUser, wrap(async (req, res) => {
    const doc = await owned(req);
    // The answer and its files count toward the same allowance, so a request is not sent with no room left for them.
    if (doc.status === 'draft') await roomInStorage(doc.userId, 0);
    res.json(publicDoc(await store.submit(req.params.id)));
  }));

  app.post('/api/requests/:id/cancel', requireUser, wrap(async (req, res) => {
    await owned(req);
    await sweep(true);
    const doc = await store.cancel(req.params.id);
    if (!doc.deleted) return res.json(publicDoc(doc));
    // A draft was never sent: cancelling it removes it and gives back the space of its files.
    for (const f of [...doc.files, ...doc.results]) await store.freeFile(f.id);
    res.json(publicDoc({ ...doc, files: [], results: [] }));
  }));

  app.delete('/api/requests/:id', requireUser, wrap(async (req, res) => {
    await owned(req);
    await sweep(true);
    const doc = await store.remove(req.params.id);
    for (const f of [...doc.files, ...doc.results]) await store.freeFile(f.id);
    res.json({ ok: true });
  }));

  app.get('/api/requests/:id/files/:fileId', requireUser, wrap(async (req, res) => {
    const doc = await owned(req);
    const entry = [...doc.files, ...doc.results].find((f) => f.id === req.params.fileId);
    sendFile(res, await fileOf(doc.id, entry), entry.name);
  }));

  // ---------------------------------------------------------------- the worker
  async function requireWorker(req, res, next) {
    try {
      const m = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '');
      const key = m ? await store.findKey(m[1]) : null;
      if (!key) {
        return res.status(401).json({ code: 'WORKER_KEY', message: 'This key is missing or no longer valid. Ask the admin for a new one and run setup again.' });
      }
      await markSeen(key);
      req.worker = key;
      next();
    } catch (err) { next(err); }
  }
  const notYours = () => fail(409, 'NOT_YOURS', 'This request is not running on this computer.');
  /** The request, only while this key is the one running it. */
  async function mine(req) {
    const doc = await store.get(req.params.id);
    if (!doc || doc.status !== 'running' || doc.workerKeyId !== req.worker.id) throw notYours();
    return doc;
  }
  const roomForResult = (doc, size) => {
    if (doc.results.length >= limits.resultFiles) throw fail(400, 'LIMIT', `A request can return up to ${limits.resultFiles} files.`);
    if (sumSize(doc.results) + size > limits.resultBytes) throw fail(413, 'TOO_BIG', `The result files of one request can add up to ${mb(limits.resultBytes)}.`);
  };

  app.get('/api/worker/ping', requireWorker, wrap(async (req, res) => {
    res.json({ ok: true, name: req.worker.name, queued: (await store.counts()).queued, limits });
  }));

  app.post('/api/worker/claim', requireWorker, workerJson, wrap(async (req, res) => {
    const body = req.body || {};
    seen.get(req.worker.id).version = clean(body.version, 40);
    const doc = await store.claim({ worker: clean(body.worker, 100) || req.worker.name, keyId: req.worker.id });
    if (!doc) return res.status(204).end();
    res.json({ request: { id: doc.id, title: doc.title, instructions: doc.instructions, userName: doc.userName, files: doc.files } });
  }));

  app.get('/api/worker/requests/:id/files/:fileId', requireWorker, wrap(async (req, res) => {
    const doc = await mine(req);
    const entry = doc.files.find((f) => f.id === req.params.fileId);
    sendFile(res, await fileOf(doc.id, entry), entry.name);
  }));

  app.post('/api/worker/requests/:id/heartbeat', requireWorker, workerJson, wrap(async (req, res) => {
    const doc = await store.heartbeat(req.params.id, req.worker.id, req.body && req.body.note);
    res.json({ cancel: !!doc.cancelRequested });
  }));

  app.post('/api/worker/requests/:id/files', requireWorker, wrap(async (req, _res, next) => {
    const doc = await mine(req);
    roomForResult(doc, 0);
    req.requestOwner = doc.userId;
    next();
  }), rawBody(limits.resultFileBytes), wrap(async (req, res) => {
    const id = req.params.id;
    const bytes = uploadedBytes(req);
    const wanted = uploadName(req);
    const meta = await repo.storeFile({ filename: wanted, mime: 'application/octet-stream', bytes, object_key: ownerTag(id) });
    let entry;
    try {
      await store.oneAtATime(req.requestOwner, async () => {
        if ((await store.usage(req.requestOwner)).bytes + bytes.length > limits.userBytes) {
          throw fail(429, 'TOO_MANY', `This file was not kept: the requests of the person who asked already hold close to the ${mb(limits.userBytes)} of files one person can keep. They can delete old requests and ask again.`);
        }
        await store.mutateRunning(id, req.worker.id, (doc) => {
          roomForResult(doc, bytes.length);
          entry = { id: meta.id, name: uniqueName(wanted, doc.results.map((f) => f.name)), size: bytes.length };
          return { ...doc, results: [...doc.results, entry], heartbeatAt: new Date().toISOString() };
        });
      });
    } catch (err) {
      await store.freeFile(meta.id);
      throw err;
    }
    res.status(201).json({ file: entry });
  }));

  app.post('/api/worker/requests/:id/finish', requireWorker, workerJson, wrap(async (req, res) => {
    const doc = await store.finish(req.params.id, req.worker.id, req.body || {});
    res.json({ ok: true, status: doc.status });
  }));

  // ---------------------------------------------------------------- admin: worker keys
  app.get('/api/admin/worker', requireAdmin, wrap(async (_req, res) => {
    const { keys, online } = await workerState();
    res.json({
      keys: keys.map((k) => ({
        id: k.id, name: k.name, createdAt: k.createdAt,
        lastSeenAt: lastSeenMs(k) ? new Date(lastSeenMs(k)).toISOString() : null,
        version: (seen.get(k.id) || {}).version || '',
      })),
      online,
    });
  }));

  app.post('/api/admin/worker/keys', requireAdmin, wrap(async (req, res) => {
    const name = clean(req.body && req.body.name, 60);
    if (!name) throw fail(400, 'INVALID', 'Give the key a name, such as the computer it is for.');
    res.status(201).json(await store.createKey({ name, createdBy: req.auth.userId }));
  }));

  app.delete('/api/admin/worker/keys/:id', requireAdmin, wrap(async (req, res) => {
    if (!(await store.removeKey(req.params.id))) throw fail(404, 'NOT_FOUND', 'No such key.');
    seen.delete(req.params.id);
    res.json({ ok: true });
  }));

  return store;
}

module.exports = { mountRequests, publicDoc, attachment, contentDisposition };
