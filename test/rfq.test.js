'use strict';
// Bid secretary: key items, invitations, addenda, quotes into the price book, leveling, carry, API and who may write.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { freshRepo, miniDoc, signIn } = require('./helpers');
const { createApp, listen } = require('../server/app');
const { fmtDue } = require('../db/rfq-repo');

async function job(repo) {
  const p = await repo.createProject(miniDoc('p-rfq', { name: 'Bldg 820 parking', bidDate: '2026-12-18' }));
  const sel = await repo.addRfqItem(p.id, {
    description: 'Select fill, imported', costCode: '31 23 23', tradeTag: 'select fill', qty: 3880, unit: 'CY',
    bookUnitPrice: 24.75, basis: 'model rev 3', scope: 'PI 8 to 20, delivered', dueAt: '2026-12-18 14:00:00',
  });
  const v = {};
  for (const [name, tags, email] of [
    ['Ridgeline Aggregates', 'select fill, base, rock', 'bids@ridgeline.test'],
    ['Brazos Materials', 'select fill, base', null],
    ['Hill Country Haul', 'Select Fill, hauling', null],
    ['Westfork Sand', 'select fill', null],
    ['Pecan Valley Pit', 'select fill', null],
    ['Lone Star Paving', 'asphalt', null],
  ]) v[name] = (await repo.upsertVendor({ name, tradeTags: tags, email })).id;
  return { p, sel, v };
}

test('invite by trade, track responses, file quotes, level and carry the low quote', async () => {
  const repo = await freshRepo();
  const { p, sel, v } = await job(repo);

  // vendor upsert matches by name, case-insensitive
  const again = await repo.upsertVendor({ name: 'ridgeline aggregates', phone: '512-555-0100' });
  assert.equal(again.id, v['Ridgeline Aggregates']);
  assert.equal(again.email, 'bids@ridgeline.test', 'an update keeps fields it was not given');

  assert.equal(await repo.inviteByTrade(sel.id, { at: '2026-12-09 08:00:00' }), 5, 'five select fill vendors, not the paver');
  assert.equal(await repo.inviteByTrade(sel.id), 0, 'already invited');

  const inv = Object.fromEntries((await repo.getRfq(p.id)).items[0].invites.map((r) => [r.vendor_name, r.id]));
  await repo.updateInvite(inv['Pecan Valley Pit'], { opened: true });
  await repo.updateInvite(inv['Westfork Sand'], { bounced: true });

  await repo.recordQuote(sel.id, v['Ridgeline Aggregates'], { unitPrice: 23.40, terms: 'Delivered, tax in', quoteNo: 'R-77', date: '2026-12-09', expires: '2027-03-09' });
  await repo.recordQuote(sel.id, v['Brazos Materials'], { unitPrice: 24.10 });
  const hill = await repo.recordQuote(sel.id, v['Hill Country Haul'], { unitPrice: 27.50 });
  const hill2 = await repo.recordQuote(sel.id, v['Hill Country Haul'], { unitPrice: 26.80, terms: 'revised' });
  assert.equal(hill2.quoteId, hill.quoteId, 'a second price revises the same quote');

  await repo.addAddendum(p.id, { issuedOn: '2026-12-04' });
  const a2 = await repo.addAddendum(p.id, { issuedOn: '2026-12-10', summary: 'Undercut depth' });
  assert.equal(a2.number, 2);
  for (const n of ['Ridgeline Aggregates', 'Brazos Materials']) assert.equal(await repo.ackAddendum(p.id, v[n], 2), 1);
  await repo.ackAddendum(p.id, v['Hill Country Haul'], 1);

  const [s] = (await repo.getRfq(p.id)).items;
  assert.deepEqual([s.invited, s.opened, s.intend, s.quotes, s.bounced, s.addendum_acked, s.latest_addendum], [5, 4, 3, 3, 1, 2, 2]);
  const status = Object.fromEntries(s.invites.map((r) => [r.vendor_name, r.status]));
  assert.equal(status['Pecan Valley Pit'], 'opened');
  assert.equal(status['Westfork Sand'], 'bounced');
  assert.equal(status['Ridgeline Aggregates'], 'quoted');

  const lv = await repo.leveling(sel.id);
  assert.deepEqual(lv.map((r) => [r.vendor, r.unit_price]), [['Ridgeline Aggregates', 23.4], ['Brazos Materials', 24.1], ['Hill Country Haul', 26.8]]);
  assert.equal(lv[0].extended, 90792);
  assert.equal(lv[0].vs_book, -5238);
  assert.equal(lv[0].n_quotes, 3);

  // reminders skip quoted, bounced and declined vendors
  assert.deepEqual((await repo.openInvites(sel.id)).map((r) => r.vendor_name), ['Pecan Valley Pit']);
  assert.equal(await repo.recordReminder(sel.id), 1);

  assert.equal(await repo.carryLow(sel.id), lv[0].quote_line_id);
  const [c] = await repo.carriedPrices(p.id);
  assert.deepEqual([c.unitPrice, c.extended, c.vsBook, c.basis], [23.4, 90792, -5238, 'quote · Ridgeline Aggregates']);
  await assert.rejects(repo.carry(sel.id, 'not-a-line'), /not a priced quote/);

  // the price book has every quote, and the job is linked to it
  const book = await repo.report('v_vendor_quote_history', { vendor_name: 'Ridgeline Aggregates' });
  assert.equal(Number(book[0].unit_price), 23.4);
  assert.equal(Number(book[0].project_count), 1);

  // a quote from an uninvited vendor invites them first
  const ext = await repo.upsertVendor({ name: 'Cedar Creek Aggregates', tradeTags: 'rock' });
  await repo.recordQuote(sel.id, ext.id, { unitPrice: 25 });
  assert.equal((await repo.getRfq(p.id)).items[0].invited, 6);

  // every write is in the activity log
  const acts = await repo.activity({ entity_type: 'rfq_invites' });
  assert.ok(acts.length >= 10);
});

test('book price stands until a quote is carried; RFQ text; bad input', async () => {
  const repo = await freshRepo();
  const { p, sel } = await job(repo);
  const [c] = await repo.carriedPrices(p.id);
  assert.deepEqual([c.unitPrice, c.extended, c.basis, c.vsBook], [24.75, 96030, 'cost book', null]);

  const t = await repo.rfqText(sel.id, { signer: 'Clay Deering' });
  assert.equal(t.subject, 'RFQ: Select fill, imported · Bldg 820 parking · due Fri, Dec 18 by 2:00 PM');
  assert.match(t.body, /^Please quote 3,880 CY of select fill, imported for Bldg 820 parking\./);
  assert.match(t.body, /Clay Deering\n\[COMPANY\] Estimating$/);
  assert.equal(fmtDue('2026-12-18'), 'Fri, Dec 18');

  assert.throws(() => repo.addRfqItem(p.id, { description: ' ' }), /Describe/);
  await assert.rejects(repo.addRfqItem('nope', { description: 'x' }), /not found/);
  await assert.rejects(repo.recordQuote(sel.id, 'nope', { unitPrice: 1 }), /not found/);
  await assert.rejects(repo.recordQuote(sel.id, 'nope', {}), /unit price/);
  const v = (await repo.list('vendors'))[0];
  const inv = (await repo.getRfq(p.id)).items[0].invites;
  assert.equal(inv.length, 0);
  await repo.invite(sel.id, [v.id]);
  const [one] = (await repo.getRfq(p.id)).items[0].invites;
  await assert.rejects(repo.updateInvite(one.id, { intent: 'maybe' }), /intent must be/);
  await repo.updateInvite(one.id, { intent: 'declined' });
  assert.equal((await repo.openInvites(sel.id)).length, 0);
  await repo.removeInvite(one.id);
  assert.equal(await repo.invite(sel.id, [v.id]), 1, 'a removed invite can be sent again');
});

test('bid secretary API', async () => {
  const repo = await freshRepo({ withSeed: true });
  const server = await listen(createApp({ repo, root: path.join(__dirname, '..'), password: 'secret' }), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) });
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json };
  };
  try {
    const [project] = await repo.list('projects');
    assert.equal((await call('GET', `/api/projects/${project.id}/rfq`)).status, 401);
    await signIn(call, 'emp-clay');

    const item = await call('POST', `/api/projects/${project.id}/rfq/items`, { description: 'Asphalt paving, 3 in', qty: 10140, unit: 'SY', bookUnitPrice: 24.6, tradeTag: 'asphalt' });
    assert.equal(item.status, 201);
    assert.equal((await call('POST', `/api/projects/${project.id}/rfq/items`, { description: '' })).status, 400);
    const a = (await call('POST', '/api/vendors', { name: 'Lone Star Paving', tradeTags: 'asphalt, milling' })).json;
    const b = (await call('POST', '/api/vendors', { name: 'Capitol Asphalt', tradeTags: 'asphalt' })).json;
    const asphalt = (await call('GET', '/api/vendors?trade=asphalt')).json.map((v) => v.name);
    assert.ok(asphalt.includes('Lone Star Paving') && asphalt.includes('Capitol Asphalt'));
    assert.equal((await call('POST', `/api/rfq/items/${item.json.id}/invite`, { vendorIds: [a.id, b.id] })).json.added, 2);

    assert.equal((await call('POST', `/api/rfq/items/${item.json.id}/quotes`, { vendorId: a.id, unitPrice: 23.85 })).status, 201);
    assert.equal((await call('POST', `/api/rfq/items/${item.json.id}/quotes`, { vendorId: b.id, unitPrice: 24.95 })).status, 201);
    assert.equal((await call('POST', `/api/rfq/items/${item.json.id}/quotes`, { unitPrice: 1 })).status, 400);
    const lv = (await call('GET', `/api/rfq/items/${item.json.id}/leveling`)).json;
    assert.equal(lv[0].vendor, 'Lone Star Paving');
    assert.equal((await call('POST', `/api/rfq/items/${item.json.id}/carry`, { low: true })).json.quoteLineId, lv[0].quote_line_id);

    const rfq = (await call('GET', `/api/projects/${project.id}/rfq`)).json;
    const row = rfq.items.find((i) => i.rfq_item_id === item.json.id);
    assert.deepEqual([row.invited, row.quotes], [2, 2]);
    const text = (await call('GET', `/api/rfq/items/${item.json.id}/text`)).json;
    assert.match(text.body, /Clay Deering/);
    assert.equal((await call('POST', `/api/projects/${project.id}/addenda`, { issuedOn: '2026-12-10' })).json.number, 1);
    assert.equal((await call('POST', `/api/projects/${project.id}/addenda/1/ack`, { vendorId: a.id })).json.updated, 1);
    assert.equal((await call('GET', '/api/projects/nope/rfq')).status, 404);
    assert.equal((await call('GET', `/api/reports/v_rfq_status?project_id=${project.id}`)).status, 200);

    await repo.update('users', 'user-emp-clay', { role_id: 'role-viewer' });
    assert.equal((await call('GET', `/api/projects/${project.id}/rfq`)).status, 200);
    assert.equal((await call('POST', `/api/rfq/items/${item.json.id}/remind`)).status, 403);
  } finally { server.close(); }
});

test('mirror of the page bid secretary: statuses, quotes, carry, only changes written, scenarios kept apart', async () => {
  const repo = await freshRepo();
  const p = await repo.createProject(miniDoc('p-mirror', { name: 'Alamo Church Phase 7' }));
  await repo.upsertLibraryItem('quotes', { id: 'q-r1', vendor: 'Ridgeline Aggregates (Cape Coral)', scope: 'Select fill', items: [{ id: 'a', description: 'Select fill', unit: 'CY', qty: 3880, unitPrice: 23.4 }] });
  const snap = (over = {}) => ({
    due: '2026-12-18', dueTime: '14:00', addenda: [{ n: 1, date: '2026-12-04' }, { n: 2, date: '2026-12-10' }],
    emails: [['brazos materials', 'bids@brazos.test']],
    items: [{
      key: 'fill', desc: 'Select fill, imported', qty: 3880, unit: 'CY', sort: 0, carried: { quoteId: 'q-r1', lineId: 'a' },
      vendors: [
        { name: 'Ridgeline Aggregates (Cape Coral)', status: 'quoted', ack: 2, quoteId: 'q-r1', lineId: 'a' },
        { name: 'Brazos Materials', status: 'intend', ack: 1 },
        { name: 'Pecan Valley Pit', status: 'sent' },
        { name: 'Westfork Sand', status: 'bounced' },
        { name: 'Cedar Creek', status: 'new' },
      ],
    }, { key: 'lime', desc: 'Lime stabilization', qty: 12960, unit: 'SY', sort: 1, vendors: [{ name: 'Lockhart Lime', status: 'declined' }] }],
    ...over,
  });

  const first = await repo.syncRfq(p.id, 'v-base', snap());
  assert.deepEqual([first.items, first.invites, first.addenda, first.vendors], [2, 6, 2, 7], 'six vendors created, one email set');
  const vs = Object.fromEntries((await repo.list('vendors')).map((v) => [v.name, v]));
  assert.ok(vs['Ridgeline Aggregates'], 'the city in parentheses is not part of the vendor name');
  assert.match(vs['Ridgeline Aggregates'].notes, /Cape Coral/);
  assert.equal(vs['Brazos Materials'].email, 'bids@brazos.test');

  const R = await repo.getRfq(p.id);
  const fill = R.items.find((i) => i.item === 'Select fill, imported');
  assert.deepEqual([fill.invited, fill.opened, fill.intend, fill.quotes, fill.bounced, fill.addendum_acked, fill.latest_addendum], [4, 2, 2, 1, 1, 1, 2]);
  const st = Object.fromEntries(fill.invites.map((r) => [r.vendor_name, r.status]));
  assert.deepEqual(st, { 'Brazos Materials': 'intends to bid', 'Cedar Creek': 'not sent', 'Pecan Valley Pit': 'sent', 'Ridgeline Aggregates': 'quoted', 'Westfork Sand': 'bounced' });
  assert.equal(fill.due_at, '2026-12-18T14:00:00');
  const [lv] = await repo.leveling(fill.rfq_item_id);
  assert.deepEqual([lv.vendor, lv.unit_price, lv.carried], ['Ridgeline Aggregates', 23.4, true]);
  assert.deepEqual((await repo.openInvites(fill.rfq_item_id)).map((r) => r.vendor_name), ['Brazos Materials', 'Pecan Valley Pit'], 'unsent, bounced and quoted vendors get no reminder');
  assert.equal(R.addenda.length, 2);

  // the same snapshot again writes nothing
  const logBefore = (await repo.activity({ limit: 10000 })).length;
  assert.deepEqual(await repo.syncRfq(p.id, 'v-base', snap()), { items: 0, invites: 0, addenda: 0, vendors: 0, removed: 0 });
  assert.equal((await repo.activity({ limit: 10000 })).length, logBefore);

  // a vendor taken off the list and an item that is no longer key are removed; another scenario is untouched
  await repo.syncRfq(p.id, 'v-alt', { items: [{ key: 'fill', desc: 'Select fill (alternate)', qty: 100, unit: 'CY', vendors: [{ name: 'Brazos Materials', status: 'sent' }] }] });
  const s3 = snap(); s3.items = [s3.items[0]]; s3.items[0].vendors = s3.items[0].vendors.slice(0, 2);
  const third = await repo.syncRfq(p.id, 'v-base', s3);
  assert.equal(third.removed, 4, 'three invites and the lime item');
  const after = (await repo.getRfq(p.id)).items.map((i) => [i.item, i.invites.length]).sort();
  assert.deepEqual(after, [['Select fill (alternate)', 1], ['Select fill, imported', 2]]);

  // a quote id the database does not have (a browser-only quote) is not linked
  const s4 = snap(); s4.items[0].vendors[0].quoteId = 'q-local-only';
  await repo.syncRfq(p.id, 'v-base', s4);
  const fill4 = (await repo.getRfq(p.id)).items.find((i) => i.item === 'Select fill, imported');
  assert.equal(fill4.quotes, 0);
});

test('vendor records from the seeded quotes', async () => {
  const repo = await freshRepo({ withSeed: true });
  const vs = await repo.list('vendors');
  assert.equal(vs.length, 13);
  const foley = vs.find((v) => v.name === 'Foley Products');
  assert.match(foley.trade_tags, /storm drain/);
  const qs = await repo.list('vendor_quotes');
  assert.deepEqual(qs.filter((q) => !q.vendor_id).map((q) => q.id), ['q-sod'], 'only the unnamed sod vendor stays unlinked');
  const { backfillVendors } = require('../db/backfill-vendors');
  const again = await backfillVendors(repo);
  assert.deepEqual([again.vendorsCreated, again.quotesLinked], [0, 0]);
});
