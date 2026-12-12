'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const { RepoError } = require('../db/repo');
const { STUDIO_JOBS } = require('../db/studio-catalog');
const { mountAi } = require('./ai');
const { mountPeople } = require('./people');
const { mountQuotes } = require('./quotes');
const { mountRfq } = require('./rfq');
const {
  authMiddleware, requireUser, requireWriter, mountSignIn, clearSessionCookie, sharedSetupOn,
} = require('./auth');
const { mountRequests, contentDisposition } = require('./requests');
const { cleanName } = require('../db/requests-store');

// The only stored files a browser may show in the page. Anything else (HTML, SVG, scripts) is sent as a
// plain download, so a planted file cannot run with the site's sign-in.
const INLINE_MIMES = new Set(['application/pdf', 'image/png', 'image/jpeg']);
const ANON_JSON = '100kb';
const USER_JSON = '80mb';

const STATIC_DENY = [
  /^\/db(?:\/|$)/i, /^\/server(?:\/|$)/i, /^\/test(?:\/|$)/i, /^\/node_modules(?:\/|$)/i, /^\/docs(?:\/|$)/i, /^\/\.env/i, /^\/\.git/i,
  /^\/worker(?:\/|$)/i, /^\/(?:README\.md|HANDOFF\.md|package\.json|package-lock\.json|render\.yaml|drizzle\.config\.js)$/i,
];

/**
 * The path a static request really asks for: percent-decoded, with doubled slashes and dot segments
 * folded away, the way the file server reads it. The deny list and the sign-in rule for job files are
 * checked against this, so /%64b/x or //db/x cannot slip past them. null when it cannot be decoded.
 */
function staticPath(req) {
  let p;
  try { p = decodeURIComponent(req.path); } catch { return null; }
  if (p.includes('\0')) return null;
  return path.posix.normalize(`/${p.replace(/\\/g, '/')}`);
}

function jobByKey(jobs, key) {
  return jobs.find((j) => j.key === key || j.versionId === key || j.scenario_key === key);
}

/**
 * password: the shared company password (APP_PASSWORD). It is only the first-time setup code now.
 * secureCookies: add Secure to the session cookie (on in production, where the site is https).
 * trustProxy: how many proxies sit in front (1 on Render), so req.ip is the caller's address and not the
 *   proxy's. Sign-in tries are counted by that address. Leave it off when nothing is in front.
 * requestLimits, signInLimits: tests only, to try the limits without sending hundreds of megabytes or tries.
 */
function createApp({ repo, root, password = '', aiClient = null, secureCookies = false, trustProxy = false, requestLimits, signInLimits }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);

  // Order matters: who is asking is worked out first, and only then is a JSON body read, up to 100 kb for
  // someone who is not signed in and 80 mb for someone who is. A stranger cannot make the server take in
  // and parse a huge body.
  //
  // PGlite runs one statement at a time, so with it requests take turns at the database. A request holds
  // the turn twice: while its session is looked up, and from after its body is read until its response is
  // done. It does not hold it while the body arrives, so a slow upload does not stall everyone else.
  const serial = repo.handle.kind === 'pglite';
  let chain = Promise.resolve();
  /** Wait for the turn at the database, then call `go`. The turn is handed on when `req.dbDone()` is called. */
  const takeTurn = (req, res, go) => {
    const prev = chain;
    let release;
    chain = new Promise((done) => { release = done; });
    let settled = false;
    req.dbDone = () => { if (!settled) { settled = true; release(); } };
    res.on('finish', req.dbDone);
    res.on('close', req.dbDone);
    prev.then(go);
  };
  if (serial) app.use((req, res, next) => takeTurn(req, res, next));
  app.use(authMiddleware(repo));
  if (serial) app.use((req, _res, next) => { req.dbDone(); next(); });

  const anonJson = express.json({ limit: ANON_JSON });
  const userJson = express.json({ limit: USER_JSON });
  app.use((req, res, next) => {
    // The worker signs in with a key, not a session: its bodies are read in server/requests.js after the key is checked.
    if (req.path.startsWith('/api/worker/')) return next();
    (req.auth ? userJson : anonJson)(req, res, next);
  });
  if (serial) app.use((req, res, next) => takeTurn(req, res, next));

  app.get('/favicon.ico', (_req, res) => res.status(204).end());

  app.get('/api/health', async (req, res) => {
    // Whether a new person can still set themselves up with the company password (an admin can switch it off).
    let sharedSetup = true;
    try { sharedSetup = await sharedSetupOn(repo); } catch (err) { console.error(`sign-in setting not read: ${err.message}`); }
    res.json({
      ok: true,
      db: repo.handle.kind,
      authRequired: !!password,
      accounts: true,
      sharedSetup,
      user: req.auth ? {
        id: req.auth.userId,
        employeeId: req.auth.employeeId,
        name: req.auth.employee ? (req.auth.employee.display_name || req.auth.employee.first_name) : req.auth.user.display_name,
        role: req.auth.role,
      } : null,
    });
  });

  mountSignIn(app, { repo, password, secureCookies, limits: signInLimits });

  app.post('/api/logout', requireUser, async (req, res, next) => {
    try {
      await repo.softDelete('user_sessions', req.auth.sessionId);
      clearSessionCookie(res, { secure: secureCookies });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  mountRequests(app, { repo, limits: requestLimits });

  app.get('/api/studio/jobs', requireUser, async (_req, res, next) => {
    try { res.json(await repo.listStudioJobs()); } catch (err) { next(err); }
  });

  app.get('/api/studio/jobs/:key/document', requireUser, async (req, res, next) => {
    try {
      const jobs = await repo.listStudioJobs();
      const job = jobByKey(jobs, req.params.key);
      if (!job) return res.status(404).json({ code: 'NOT_FOUND', message: 'No such job' });
      res.json(await repo.getStudioDocument(job.versionId));
    } catch (err) { next(err); }
  });

  app.get('/api/studio/jobs/:key', requireUser, async (req, res, next) => {
    try {
      const jobs = await repo.listStudioJobs();
      const job = jobByKey(jobs, req.params.key);
      if (!job) return res.status(404).json({ code: 'NOT_FOUND', message: 'No such job' });
      res.json(await repo.getStudioVersion(job.versionId));
    } catch (err) { next(err); }
  });

  app.post('/api/studio/jobs', requireWriter, async (req, res, next) => {
    try {
      const doc = req.body && req.body.document;
      if (!doc || !doc.name) return res.status(400).json({ code: 'INVALID', message: 'document.name required' });
      const versionId = (req.body.versionId || `ew-${crypto.randomUUID()}`).slice(0, 64);
      const projectId = (req.body.projectId || `proj-${crypto.randomUUID()}`).slice(0, 64);
      const saved = await repo.importStudioVersion({
        key: versionId,
        file: `${String(doc.name).slice(0, 60)}.json`,
        projectId,
        projectName: String(doc.name).slice(0, 300),
        location: null,
        versionId,
        scenarioKey: versionId.slice(0, 40),
        scenarioRole: 'site',
        sort: 1000,
        aerial: null,
        grading: null,
        projectFlags: ['built in the studio; estimator, outcome and prices were not supplied'],
        extraFlags: [],
      }, { gridBytes: Buffer.from(JSON.stringify(doc)) });
      res.status(201).json(saved);
    } catch (err) { next(err); }
  });

  app.put('/api/studio/jobs/:key', requireWriter, async (req, res, next) => {
    try {
      const jobs = await repo.listStudioJobs();
      const job = jobByKey(jobs, req.params.key);
      if (!job) return res.status(404).json({ code: 'NOT_FOUND', message: 'No such job' });
      const saved = await repo.saveStudioState(job.versionId, req.body || {}, { expectedRev: req.body && req.body.rev });
      // the page's bid secretary rides along with the save and is mirrored into the rfq tables; a failure there
      // does not undo the job save, it is reported back as rfqError
      if (req.body && req.body.rfq && job.projectId) {
        try { saved.rfq = await repo.syncRfq(job.projectId, job.versionId, req.body.rfq); }
        catch (e) { console.error('rfq mirror:', e.message); saved.rfqError = e.message; }
      }
      res.json(saved);
    } catch (err) { next(err); }
  });

  app.get('/api/studio/rates', requireUser, async (_req, res, next) => {
    try { res.json(await repo.getStudioRates()); } catch (err) { next(err); }
  });

  app.put('/api/studio/rates', requireWriter, async (req, res, next) => {
    try {
      const body = req.body || {};
      const saved = await repo.saveStudioRates(body.document || {}, { expectedRev: body.rev });
      res.json({ id: saved.id, rev: saved.rev });
    } catch (err) { next(err); }
  });

  app.post('/api/studio/jobs/:key/outcome', requireWriter, async (req, res, next) => {
    try {
      const jobs = await repo.listStudioJobs();
      const job = jobByKey(jobs, req.params.key);
      if (!job) return res.status(404).json({ code: 'NOT_FOUND', message: 'No such job' });
      const status = req.body && req.body.status;
      let snapshotId = req.body && req.body.bidSnapshotId;
      if (!snapshotId && job.projectId === 'ce08cc827c') {
        const [outcome] = await repo.list('bid_outcomes', { project_id: job.projectId });
        snapshotId = outcome ? outcome.bid_snapshot_id : null;
      }
      const row = await repo.recordBidOutcome(job.projectId, {
        status,
        bid_snapshot_id: snapshotId || undefined,
        decision_date: req.body.decisionDate || null,
        awarded_to_name: req.body.awardedToName || null,
        winning_amount: req.body.winningAmount == null ? null : req.body.winningAmount,
        notes: req.body.notes || null,
      });
      res.json({ id: row.id, status: row.status, projectId: job.projectId });
    } catch (err) { next(err); }
  });

  app.post('/api/projects/:id/open-items', requireWriter, async (req, res, next) => {
    try {
      const project = await repo.get('projects', req.params.id);
      if (!project) return res.status(404).json({ code: 'NOT_FOUND', message: 'No such project' });
      const text = req.body && req.body.text;
      if (!text) return res.status(400).json({ code: 'INVALID', message: 'text required' });
      const row = await repo.insert('open_items', {
        project_id: project.id,
        body: String(text),
        status: (req.body && req.body.status) || 'open',
        source: 'studio',
      });
      res.status(201).json({ id: row.id });
    } catch (err) { next(err); }
  });

  app.post('/api/library/quotes', requireWriter, async (req, res, next) => {
    try {
      const row = await repo.upsertLibraryItem('quotes', req.body || {});
      res.json({ id: row.id });
    } catch (err) { next(err); }
  });

  app.post('/api/files', requireWriter, async (req, res, next) => {
    try {
      const body = req.body || {};
      if (typeof body.filename !== 'string' || !body.filename.trim() || typeof body.base64 !== 'string' || !body.base64) {
        return res.status(400).json({ code: 'INVALID', message: 'filename and base64 required' });
      }
      const bytes = Buffer.from(body.base64, 'base64');
      // The name is cleaned like a request upload's: base name only, nothing a header or a Windows path chokes on.
      const filename = cleanName(body.filename);
      const mime = typeof body.mime === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(body.mime.trim()) ? body.mime.trim().toLowerCase() : 'application/octet-stream';
      const meta = await repo.storeFile({ filename, mime, bytes });
      if (body.projectId) {
        const project = await repo.get('projects', body.projectId);
        if (!project) return res.status(404).json({ code: 'NOT_FOUND', message: 'No such project' });
        await repo.insert('plan_sets', {
          project_id: project.id,
          plan_key: body.planKey || meta.id,
          name: filename,
          file_path: filename,
          stored_file_id: meta.id,
          size_bytes: bytes.length,
          uploaded_at: new Date().toISOString(),
        });
      }
      res.status(201).json({ id: meta.id, sha256: meta.sha256, size: bytes.length });
    } catch (err) { next(err); }
  });

  app.get('/api/files/:id', requireUser, async (req, res, next) => {
    try {
      const file = await repo.getFile(req.params.id);
      // Files of a request (server/requests.js) belong to one person and are only served by its own routes.
      if (!file || !file.bytes || String(file.object_key || '').startsWith('req:')) return res.status(404).end();
      // The type was chosen by whoever uploaded the file. Only a PDF or a picture is shown in the page;
      // everything else is a download with a type the browser will not run, and nothing is ever sniffed.
      const mime = String(file.mime || '').split(';')[0].trim().toLowerCase();
      const inline = INLINE_MIMES.has(mime);
      res.setHeader('Content-Type', inline ? mime : 'application/octet-stream');
      res.setHeader('Content-Disposition', contentDisposition(file.filename || 'file', inline ? 'inline' : 'attachment'));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(file.bytes);
    } catch (err) { next(err); }
  });

  app.get('/api/projects', requireUser, async (_req, res, next) => {
    try { res.json(await repo.listProjects()); } catch (err) { next(err); }
  });

  app.get('/api/reports/:name', requireUser, async (req, res, next) => {
    try { res.json(await repo.report(req.params.name, req.query.project_id ? { project_id: req.query.project_id } : {}, { limit: 500 })); }
    catch (err) { next(err); }
  });

  mountAi(app, { requireUser, client: aiClient });
  mountPeople(app, { repo });
  mountQuotes(app, { repo, requireUser, requireWriter });
  mountRfq(app, { repo, requireUser, requireWriter });

  // Job grids and imagery are the company record. With a password set, they are not served anonymously.
  app.use((req, res, next) => {
    if (!password) return next();
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const asked = staticPath(req) || '';
    if (/\.(json|png)$/i.test(asked) && !req.auth && !STATIC_DENY.some((re) => re.test(asked))) {
      return res.status(401).json({ code: 'AUTH', message: 'Sign in first.' });
    }
    next();
  });

  app.use((req, res, next) => {
    const asked = staticPath(req);
    if (asked === null || STATIC_DENY.some((re) => re.test(asked))) return res.status(404).end();
    next();
  });
  app.use(express.static(root, { index: 'index.html', dotfiles: 'deny', extensions: ['html'] }));

  app.use((err, _req, res, _next) => {
    // What the body reader refuses, said in plain words.
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ code: 'TOO_BIG', message: _req.auth ? 'That is too much to send at once.' : 'That is too much to send before signing in.' });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ code: 'INVALID', message: 'That could not be read. Send it again.' });
    const status = err.status || (err instanceof RepoError ? err.status : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({ code: err.code || 'ERROR', message: err.message || 'error' });
  });

  app.locals.catalog = STUDIO_JOBS;
  return app;
}

function listen(app, port) {
  return new Promise((resolve) => {
    const server = app.listen(port, '0.0.0.0', () => resolve(server));
  });
}

module.exports = { createApp, listen, jobByKey, staticPath, STATIC_DENY };
