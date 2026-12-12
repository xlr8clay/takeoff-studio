'use strict';
/**
 * Bid secretary and quote leveling for key bid items (db/rfq-repo.js).
 *   GET    /api/vendors?trade=asphalt          vendor directory (optionally one trade)
 *   POST   /api/vendors                        { name, tradeTags, email, phone, vendorType } create or update by name
 *   GET    /api/projects/:id/rfq               key items with counts and invites, plus addenda
 *   GET    /api/projects/:id/rfq/carried       carried prices going back to the estimate
 *   POST   /api/projects/:id/rfq/items         { description, qty, unit, bookUnitPrice, tradeTag, costCode, basis, scope, dueAt, lineKey }
 *   PATCH  /api/rfq/items/:id                  same fields
 *   POST   /api/rfq/items/:id/invite           { vendorIds } or { byTrade: true }
 *   POST   /api/rfq/items/:id/remind           count a reminder against open invites
 *   GET    /api/rfq/items/:id/open             invites still owing a quote
 *   GET    /api/rfq/items/:id/leveling         priced quotes, low first
 *   GET    /api/rfq/items/:id/text             RFQ email subject and body (signed by the signed-in employee)
 *   POST   /api/rfq/items/:id/quotes           { vendorId, unitPrice, quoteNo, date, expires, terms }
 *   POST   /api/rfq/items/:id/carry            { quoteLineId } or { low: true }
 *   PATCH  /api/rfq/invites/:id                { opened, intent, bounced, note }
 *   DELETE /api/rfq/invites/:id
 *   POST   /api/projects/:id/addenda           { number?, issuedOn, summary }
 *   POST   /api/projects/:id/addenda/:n/ack    { vendorId }
 */

const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (err) { next(err); } };

function mountRfq(app, { repo, requireUser, requireWriter }) {
  const projectOr404 = async (req, res) => {
    const p = await repo.get('projects', req.params.id);
    if (!p) res.status(404).json({ code: 'NOT_FOUND', message: 'No such project' });
    return p;
  };

  app.get('/api/vendors', requireUser, wrap(async (req, res) => {
    if (req.query.trade) return res.json(await repo.vendorsForTrade(String(req.query.trade)));
    res.json(await repo.list('vendors', {}, { orderBy: 'name' }));
  }));
  app.post('/api/vendors', requireWriter, wrap(async (req, res) => {
    res.status(201).json(await repo.upsertVendor(req.body || {}));
  }));

  app.get('/api/projects/:id/rfq', requireUser, wrap(async (req, res) => {
    if (!(await projectOr404(req, res))) return;
    res.json(await repo.getRfq(req.params.id));
  }));
  app.get('/api/projects/:id/rfq/carried', requireUser, wrap(async (req, res) => {
    if (!(await projectOr404(req, res))) return;
    res.json(await repo.carriedPrices(req.params.id));
  }));
  app.post('/api/projects/:id/rfq/items', requireWriter, wrap(async (req, res) => {
    res.status(201).json(await repo.addRfqItem(req.params.id, req.body || {}));
  }));
  app.patch('/api/rfq/items/:id', requireWriter, wrap(async (req, res) => {
    res.json(await repo.updateRfqItem(req.params.id, req.body || {}));
  }));

  app.post('/api/rfq/items/:id/invite', requireWriter, wrap(async (req, res) => {
    const b = req.body || {};
    const added = b.byTrade ? await repo.inviteByTrade(req.params.id) : await repo.invite(req.params.id, Array.isArray(b.vendorIds) ? b.vendorIds : []);
    res.json({ added });
  }));
  app.post('/api/rfq/items/:id/remind', requireWriter, wrap(async (req, res) => {
    res.json({ reminded: await repo.recordReminder(req.params.id) });
  }));
  app.get('/api/rfq/items/:id/open', requireUser, wrap(async (req, res) => {
    res.json(await repo.openInvites(req.params.id));
  }));
  app.get('/api/rfq/items/:id/leveling', requireUser, wrap(async (req, res) => {
    res.json(await repo.leveling(req.params.id));
  }));
  app.get('/api/rfq/items/:id/text', requireUser, wrap(async (req, res) => {
    let signer = '';
    const empId = req.auth && req.auth.employeeId;
    if (empId) {
      const e = await repo.get('employees', empId);
      if (e) signer = e.display_name || [e.first_name, e.last_name].filter(Boolean).join(' ');
    }
    res.json(await repo.rfqText(req.params.id, { signer, company: req.query.company || undefined }));
  }));
  app.post('/api/rfq/items/:id/quotes', requireWriter, wrap(async (req, res) => {
    const b = req.body || {};
    if (!b.vendorId) return res.status(400).json({ code: 'INVALID', message: 'vendorId required' });
    res.status(201).json(await repo.recordQuote(req.params.id, b.vendorId, b));
  }));
  app.post('/api/rfq/items/:id/carry', requireWriter, wrap(async (req, res) => {
    const b = req.body || {};
    if (b.low) return res.json({ quoteLineId: await repo.carryLow(req.params.id) });
    if (!b.quoteLineId) return res.status(400).json({ code: 'INVALID', message: 'quoteLineId or low required' });
    await repo.carry(req.params.id, b.quoteLineId);
    res.json({ quoteLineId: b.quoteLineId });
  }));

  app.patch('/api/rfq/invites/:id', requireWriter, wrap(async (req, res) => {
    res.json(await repo.updateInvite(req.params.id, req.body || {}));
  }));
  app.delete('/api/rfq/invites/:id', requireWriter, wrap(async (req, res) => {
    await repo.removeInvite(req.params.id);
    res.json({ ok: true });
  }));

  app.post('/api/projects/:id/addenda', requireWriter, wrap(async (req, res) => {
    res.status(201).json(await repo.addAddendum(req.params.id, req.body || {}));
  }));
  app.post('/api/projects/:id/addenda/:n/ack', requireWriter, wrap(async (req, res) => {
    const b = req.body || {};
    if (!b.vendorId) return res.status(400).json({ code: 'INVALID', message: 'vendorId required' });
    res.json({ updated: await repo.ackAddendum(req.params.id, b.vendorId, Number(req.params.n)) });
  }));
}

module.exports = { mountRfq };
