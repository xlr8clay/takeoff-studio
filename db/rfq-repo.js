'use strict';
/**
 * Bid secretary: key bid items sent out for quotes, the vendors invited on each, addenda, quote leveling and the
 * quote carried into the estimate. Quotes are ordinary library quotes (vendor_quotes + vendor_quote_lines), so every
 * quote received also lands in the company price book (v_vendor_quote_history). Every write goes through the repo's
 * transaction + activity_log helpers.
 */
const { eq, and, isNull, asc, sql } = require('drizzle-orm');
const S = require('./schema');
const M = require('./mapping');

/** "Foley Products (Ft Myers)" -> { name: 'Foley Products', region: 'Ft Myers' }; a non-place note stays a note. */
const PLACE = /^[A-Z][A-Za-z.' ]{1,40}$/;
function splitName(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
  if (!m || !m[1].trim()) return { name: s, region: null, note: null };
  return PLACE.test(m[2].trim()) ? { name: m[1].trim(), region: m[2].trim(), note: null } : { name: m[1].trim(), region: null, note: m[2].trim() };
}

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const NUMERIC = ['qty', 'book_unit_price', 'unit_price', 'extended', 'vs_book', 'invited', 'opened', 'intend', 'declined',
  'bounced', 'quotes', 'addendum_acked', 'latest_addendum', 'rank_low', 'n_quotes', 'sort_order'];
const numify = (row) => {
  const out = { ...row };
  for (const k of NUMERIC) if (k in out) out[k] = num(out[k]);
  return out;
};

function addRfqApi({ tx, insertRow, updateRowTx, getRowTx, handle, uuid, now, notFound, RepoError, upsertLibraryItem }) {
  const db = handle.db;
  const bad = (msg) => new RepoError('INVALID', msg, 400);

  async function itemOr404(t, id) {
    const row = await getRowTx(t, 'rfq_items', id);
    if (!row || row.deleted_at) throw notFound('rfq item', id);
    return row;
  }
  async function vendorOr404(t, id) {
    const row = await getRowTx(t, 'vendors', id);
    if (!row || row.deleted_at) throw notFound('vendor', id);
    return row;
  }
  async function inviteOf(t, itemId, vendorId) {
    const [row] = await t.select().from(S.rfq_invites)
      .where(and(eq(S.rfq_invites.rfq_item_id, itemId), eq(S.rfq_invites.vendor_id, vendorId)));
    return row || null;
  }

  // ------------------------------------------------------------------ vendors
  /** Create a vendor, or update the one with the same name (case-insensitive). tradeTags: "select fill, base". */
  function upsertVendor(v = {}) {
    const name = String(v.name || '').trim();
    if (!name) throw bad('Vendor name is required.');
    return tx(async (t) => {
      const [have] = await t.select().from(S.vendors)
        .where(and(sql`lower(${S.vendors.name}) = lower(${name})`, isNull(S.vendors.deleted_at))).limit(1);
      const row = {
        name: have ? have.name : name, // a case-insensitive match keeps the stored spelling
        vendor_type: S.VENDOR_TYPES.includes(v.vendorType) ? v.vendorType : (have?.vendor_type || 'material'),
        trade_tags: v.tradeTags ?? have?.trade_tags ?? null,
        email: v.email ?? have?.email ?? null,
        phone: v.phone ?? have?.phone ?? null,
        notes: v.notes ?? have?.notes ?? null,
        is_active: v.active ?? have?.is_active ?? true,
      };
      return have ? updateRowTx(t, 'vendors', have.id, row) : insertRow(t, 'vendors', { id: v.id || `vnd-${uuid()}`, ...row });
    });
  }

  /** Active vendors whose trade_tags include the tag (whole tag, case-insensitive). */
  async function vendorsForTrade(tag) {
    const want = String(tag || '').trim().toLowerCase();
    if (!want) return [];
    const rows = await db.select().from(S.vendors)
      .where(and(eq(S.vendors.is_active, true), isNull(S.vendors.deleted_at))).orderBy(asc(S.vendors.name));
    return rows.filter((r) => String(r.trade_tags || '').toLowerCase().split(',').map((s) => s.trim()).includes(want));
  }

  // ------------------------------------------------------------------ key items and addenda
  /** Put a bid item out for quotes. */
  function addRfqItem(projectId, it = {}) {
    if (!String(it.description || '').trim()) throw bad('Describe the bid item.');
    return tx(async (t) => {
      const p = await getRowTx(t, 'projects', projectId);
      if (!p || p.deleted_at) throw notFound('project', projectId);
      return insertRow(t, 'rfq_items', {
        id: it.id || `rfq-${uuid()}`, project_id: projectId, line_key: it.lineKey ?? null, cost_code: it.costCode ?? null,
        description: String(it.description).trim(), trade_tag: it.tradeTag ?? null, scope_key: it.scopeKey ?? null,
        qty: num(it.qty), unit: it.unit ?? null, book_unit_price: num(it.bookUnitPrice), basis: it.basis ?? null,
        scope: it.scope ?? null, due_at: it.dueAt ?? null, sort_order: it.sortOrder ?? 0,
      });
    });
  }

  function updateRfqItem(id, patch = {}) {
    const map = { lineKey: 'line_key', costCode: 'cost_code', description: 'description', tradeTag: 'trade_tag',
      scopeKey: 'scope_key', qty: 'qty', unit: 'unit', bookUnitPrice: 'book_unit_price', basis: 'basis', scope: 'scope',
      dueAt: 'due_at', sortOrder: 'sort_order' };
    const p = {};
    for (const [k, col] of Object.entries(map)) if (k in patch) p[col] = ['qty', 'bookUnitPrice'].includes(k) ? num(patch[k]) : patch[k];
    return tx(async (t) => { await itemOr404(t, id); return updateRowTx(t, 'rfq_items', id, p); });
  }

  /** Issue the next addendum (or a given number). */
  function addAddendum(projectId, { number, issuedOn = null, summary = null } = {}) {
    return tx(async (t) => {
      const p = await getRowTx(t, 'projects', projectId);
      if (!p || p.deleted_at) throw notFound('project', projectId);
      let n = number;
      if (n == null) {
        const [m] = await t.select({ m: sql`coalesce(max(${S.project_addenda.number}), 0)` }).from(S.project_addenda)
          .where(and(eq(S.project_addenda.project_id, projectId), isNull(S.project_addenda.deleted_at)));
        n = Number(m.m) + 1;
      }
      return insertRow(t, 'project_addenda', { id: `add-${uuid()}`, project_id: projectId, number: n, issued_on: issuedOn, summary });
    });
  }

  /** A vendor acknowledged addendum `number`: recorded on every invite of theirs on the job. Returns invites updated. */
  function ackAddendum(projectId, vendorId, number) {
    return tx(async (t) => {
      const rows = await t.select().from(S.rfq_invites).where(and(eq(S.rfq_invites.project_id, projectId),
        eq(S.rfq_invites.vendor_id, vendorId), isNull(S.rfq_invites.deleted_at)));
      let n = 0;
      for (const r of rows) {
        if (r.addendum_ack >= number) continue;
        await updateRowTx(t, 'rfq_invites', r.id, { addendum_ack: number });
        n += 1;
      }
      return n;
    });
  }

  // ------------------------------------------------------------------ invitations
  /** Send the RFQ for a key item to vendors. Already-invited vendors are skipped; a removed invite comes back. */
  function invite(itemId, vendorIds = [], { at } = {}) {
    return tx(async (t) => {
      const item = await itemOr404(t, itemId);
      const when = at || now();
      let added = 0;
      for (const vid of vendorIds) {
        await vendorOr404(t, vid);
        const have = await inviteOf(t, itemId, vid);
        if (have && !have.deleted_at) continue;
        if (have) await updateRowTx(t, 'rfq_invites', have.id, { deleted_at: null, deleted_by: null, sent_at: when }, { action: 'restore' });
        else await insertRow(t, 'rfq_invites', { id: `inv-${uuid()}`, project_id: item.project_id, rfq_item_id: itemId, vendor_id: vid, sent_at: when });
        added += 1;
      }
      return added;
    });
  }

  /** Invite every active vendor whose trade tags include the item's trade tag. */
  async function inviteByTrade(itemId, opts = {}) {
    const item = await itemOr404(db, itemId);
    if (!item.trade_tag) throw bad('This bid item has no trade to match vendors on.');
    return invite(itemId, (await vendorsForTrade(item.trade_tag)).map((v) => v.id), opts);
  }

  /** Record what happened to one invite: { opened: true, intent, bounced, note }. */
  function updateInvite(inviteId, ch = {}, { at } = {}) {
    return tx(async (t) => {
      const cur = await getRowTx(t, 'rfq_invites', inviteId);
      if (!cur || cur.deleted_at) throw notFound('invite', inviteId);
      const p = {};
      const when = at || now();
      if (ch.opened) p.opened_at = cur.opened_at || when;
      if (ch.intent !== undefined) {
        if (!S.RFQ_INTENTS.includes(ch.intent)) throw bad(`intent must be one of ${S.RFQ_INTENTS.join(', ')}`);
        p.intent = ch.intent;
        if (ch.intent !== 'unknown') p.opened_at = p.opened_at || cur.opened_at || when;
      }
      if (ch.bounced !== undefined) p.bounced = !!ch.bounced;
      if (ch.note !== undefined) p.note = ch.note;
      return Object.keys(p).length ? updateRowTx(t, 'rfq_invites', inviteId, p) : cur;
    });
  }

  function removeInvite(inviteId) {
    return tx(async (t) => {
      const cur = await getRowTx(t, 'rfq_invites', inviteId);
      if (!cur || cur.deleted_at) throw notFound('invite', inviteId);
      return updateRowTx(t, 'rfq_invites', inviteId, { deleted_at: now() }, { action: 'delete' });
    });
  }

  /** Invites still owing a quote: no quote, not declined, not bounced. These get reminders. */
  async function openInvites(itemId) {
    return handle.query(`select r.*, v.name as vendor_name, v.email as vendor_email from rfq_invites r
      join vendors v on v.id = r.vendor_id
      where r.rfq_item_id = $1 and r.deleted_at is null and r.sent_at is not null and r.vendor_quote_id is null and r.bounced = false
        and r.intent <> 'declined' order by v.name`, [itemId]);
  }

  /** Count one reminder against every open invite on the item. Returns how many were reminded. */
  async function recordReminder(itemId, { at } = {}) {
    const open = await openInvites(itemId);
    if (!open.length) return 0;
    const when = at || now();
    await tx(async (t) => {
      for (const r of open) await updateRowTx(t, 'rfq_invites', r.id, { reminders: Number(r.reminders) + 1, last_reminder_at: when });
    });
    return open.length;
  }

  // ------------------------------------------------------------------ quotes, leveling, carry
  /**
   * File a vendor's price for a key item. It is saved as a library quote (one line), linked to the job, and the
   * invite points at it. A second price from the same vendor revises that same quote (the activity log keeps the
   * earlier one). An uninvited vendor is invited first.
   * q: { unitPrice, quoteNo, date, expires, terms, description, qty, at }
   */
  async function recordQuote(itemId, vendorId, q = {}) {
    const unitPrice = num(q.unitPrice);
    if (unitPrice == null || unitPrice < 0) throw bad('Enter the unit price.');
    const item = await itemOr404(db, itemId);
    const vendor = await vendorOr404(db, vendorId);
    let inv = await inviteOf(db, itemId, vendorId);
    if (!inv || inv.deleted_at) { await invite(itemId, [vendorId], { at: q.at }); inv = await inviteOf(db, itemId, vendorId); }
    const quoteId = inv.vendor_quote_id || `q-rfq-${uuid()}`;
    const qty = num(q.qty) ?? num(item.qty);
    await upsertLibraryItem('quotes', {
      id: quoteId, vendor: vendor.name, quoteNo: q.quoteNo || '', date: q.date || null, expires: q.expires || null,
      type: vendor.vendor_type === 'sub' ? 'sub' : 'material', scope: item.description, notes: q.terms || '', source: 'bid secretary',
      items: [{ id: 'l1', description: q.description || item.description, unit: item.unit || '', qty, unitPrice,
        ext: qty == null ? null : Math.round(qty * unitPrice * 100) / 100, scopeKey: item.scope_key || null }],
    });
    const lineId = M.cid(quoteId, 'l1');
    const when = q.at || now();
    await tx(async (t) => {
      await updateRowTx(t, 'vendor_quotes', quoteId, { vendor_id: vendorId });
      const [linked] = await t.select().from(S.project_quotes)
        .where(and(eq(S.project_quotes.project_id, item.project_id), eq(S.project_quotes.vendor_quote_id, quoteId)));
      if (!linked) await insertRow(t, 'project_quotes', { id: uuid(), project_id: item.project_id, vendor_quote_id: quoteId, link_source: 'manual', note: 'bid secretary' });
      await updateRowTx(t, 'rfq_invites', inv.id, { vendor_quote_id: quoteId, quote_line_id: lineId, intent: 'bidding', opened_at: inv.opened_at || when });
    });
    return { quoteId, quoteLineId: lineId };
  }

  /** Priced quotes on one key item, low first. */
  async function leveling(itemId) {
    return (await handle.query('select * from v_rfq_leveling where rfq_item_id = $1 order by unit_price, vendor', [itemId])).map(numify);
  }

  /** Carry one quote line into the estimate for the item. */
  async function carry(itemId, quoteLineId, { at } = {}) {
    const rows = await leveling(itemId);
    if (!rows.some((r) => r.quote_line_id === quoteLineId)) throw bad('That quote is not a priced quote on this item.');
    return tx(async (t) => { await itemOr404(t, itemId); return updateRowTx(t, 'rfq_items', itemId, { carried_line_id: quoteLineId, carried_at: at || now() }); });
  }

  /** Carry the low quote. Returns its quote line id, or null when nothing is priced. */
  async function carryLow(itemId, opts = {}) {
    const [low] = await leveling(itemId);
    if (!low) return null;
    await carry(itemId, low.quote_line_id, opts);
    return low.quote_line_id;
  }

  /** What goes back to the estimate: each key item with the carried price, else the book price, and its basis. */
  async function carriedPrices(projectId) {
    const rows = await handle.query(`select i.id, i.line_key, i.cost_code, i.description, i.qty, i.unit, i.book_unit_price,
        l.unit_price, v.name as vendor
      from rfq_items i
      left join vendor_quote_lines l on l.id = i.carried_line_id
      left join rfq_invites r on r.rfq_item_id = i.id and r.quote_line_id = i.carried_line_id and r.deleted_at is null
      left join vendors v on v.id = r.vendor_id
      where i.project_id = $1 and i.deleted_at is null order by i.sort_order, i.created_at`, [projectId]);
    return rows.map((r) => {
      const quoted = num(r.unit_price), book = num(r.book_unit_price), qty = num(r.qty);
      const price = quoted ?? book;
      return {
        rfqItemId: r.id, lineKey: r.line_key, costCode: r.cost_code, item: r.description, qty, unit: r.unit, unitPrice: price,
        extended: price == null || qty == null ? null : Math.round(price * qty * 100) / 100,
        basis: quoted != null ? `quote · ${r.vendor}` : 'cost book',
        vsBook: quoted == null || book == null || qty == null ? null : Math.round((quoted - book) * qty * 100) / 100,
      };
    });
  }


  // ------------------------------------------------------------------ mirror of the page's bid secretary
  /** Vendor id for a name as the page writes it ("Foley Products (Ft Myers)"), created when new. */
  async function vendorIdFor(rawName, email) {
    const p = splitName(rawName);
    if (!p.name) return null;
    const [have] = await db.select().from(S.vendors)
      .where(and(sql`lower(${S.vendors.name}) = lower(${p.name})`, isNull(S.vendors.deleted_at))).limit(1);
    if (have) {
      if (email && email !== have.email) await tx((t) => updateRowTx(t, 'vendors', have.id, { email }));
      return have.id;
    }
    const notes = [p.region && `Region: ${p.region}`, p.note].filter(Boolean).join('. ') || null;
    return (await upsertVendor({ name: p.name, email: email || null, notes })).id;
  }

  const STATUSES = ['new', 'sent', 'intend', 'declined', 'bounced', 'quoted'];
  const same = (a, b) => (a == null && b == null) || String(a) === String(b);
  async function writeIfChanged(t, name, cur, want) {
    const patch = {};
    for (const [k, v] of Object.entries(want)) if (!same(cur[k], v)) patch[k] = v;
    if (cur.deleted_at) { patch.deleted_at = null; patch.deleted_by = null; }
    if (Object.keys(patch).length) await updateRowTx(t, name, cur.id, patch, { action: cur.deleted_at ? 'restore' : 'update' });
    return Object.keys(patch).length > 0;
  }

  /**
   * Mirror one scenario's bid secretary (the page keeps it in its bid document, items.__rfq) into rfq_items,
   * rfq_invites, project_addenda and vendors. Only rows that changed are written. scope is the studio version id,
   * so two scenarios of one project (Alamo base and alternate) keep their own key items.
   * snap: { due, dueTime, addenda: [{ n, date }], emails: [[lowercase name, email]],
   *         items: [{ key, desc, qty, unit, sort, carried: { quoteId, lineId }, vendors: [{ name, email, status, ack, quoteId, lineId }] }] }
   */
  async function syncRfq(projectId, scope, snap = {}) {
    const p = await getRowTx(db, 'projects', projectId);
    if (!p || p.deleted_at) throw notFound('project', projectId);
    const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const dueAt = isDay(snap.due) ? `${snap.due} ${/^\d{2}:\d{2}$/.test(snap.dueTime || '') ? snap.dueTime : '00:00'}:00` : null;
    const items = (Array.isArray(snap.items) ? snap.items : []).filter((i) => i && i.key != null && String(i.desc || '').trim()).slice(0, 300);
    const out = { items: 0, invites: 0, addenda: 0, vendors: 0, removed: 0 };
    const prefix = `${scope}:`;
    const quoteIds = new Set((await db.select({ id: S.vendor_quotes.id }).from(S.vendor_quotes).where(isNull(S.vendor_quotes.deleted_at))).map((r) => r.id));
    const lineOf = (qid, lid) => (qid && lid && quoteIds.has(qid) ? M.cid(qid, lid) : null);

    // addenda: added or corrected, never removed (the page has no way to remove one)
    const curAdd = await db.select().from(S.project_addenda).where(eq(S.project_addenda.project_id, projectId));
    for (const a of (Array.isArray(snap.addenda) ? snap.addenda : []).slice(0, 50)) {
      const n = Number(a && a.n);
      if (!Number.isInteger(n) || n < 1) continue;
      const have = curAdd.find((r) => r.number === n);
      const want = { issued_on: isDay(a.date) ? a.date : null };
      if (have) { if (await tx((t) => writeIfChanged(t, 'project_addenda', have, want))) out.addenda += 1; }
      else { await tx((t) => insertRow(t, 'project_addenda', { id: `add-${uuid()}`, project_id: projectId, number: n, ...want })); out.addenda += 1; }
    }

    // vendors named on any item
    const vid = new Map();
    for (const it of items) for (const v of (Array.isArray(it.vendors) ? it.vendors : [])) {
      const k = splitName(v && v.name).name.toLowerCase();
      if (!k || vid.has(k)) continue;
      const before = await db.select({ id: S.vendors.id }).from(S.vendors).where(sql`lower(${S.vendors.name}) = ${k}`).limit(1);
      vid.set(k, await vendorIdFor(v.name, typeof v.email === 'string' && v.email.includes('@') ? v.email.trim() : null));
      if (!before.length) out.vendors += 1;
    }

    const curItems = (await db.select().from(S.rfq_items).where(eq(S.rfq_items.project_id, projectId)))
      .filter((r) => String(r.line_key || '').startsWith(prefix));
    const keep = new Set();
    for (const it of items) {
      const lineKey = M.cid(prefix + it.key).slice(0, 64);
      keep.add(lineKey);
      const want = {
        description: String(it.desc).trim().slice(0, 300), qty: num(it.qty), unit: it.unit ? String(it.unit).slice(0, 20) : null,
        due_at: dueAt, sort_order: Number.isInteger(it.sort) ? it.sort : 0,
        carried_line_id: it.carried ? lineOf(it.carried.quoteId, it.carried.lineId) : null,
      };
      let item = curItems.find((r) => r.line_key === lineKey);
      if (item) { if (await tx((t) => writeIfChanged(t, 'rfq_items', item, want))) out.items += 1; }
      else { item = await tx((t) => insertRow(t, 'rfq_items', { id: `rfq-${uuid()}`, project_id: projectId, line_key: lineKey, ...want })); out.items += 1; }

      const curInv = await db.select().from(S.rfq_invites).where(eq(S.rfq_invites.rfq_item_id, item.id));
      const seen = new Set();
      for (const v of (Array.isArray(it.vendors) ? it.vendors : [])) {
        const vendorId = vid.get(splitName(v && v.name).name.toLowerCase());
        if (!vendorId || seen.has(vendorId)) continue;
        seen.add(vendorId);
        const st = STATUSES.includes(v.status) ? v.status : 'new';
        const have = curInv.find((r) => r.vendor_id === vendorId);
        const when = now();
        const quoteLine = st === 'quoted' ? lineOf(v.quoteId, v.lineId) : null;
        const want = {
          sent_at: st === 'new' ? null : (have && have.sent_at) || when,
          opened_at: ['intend', 'declined', 'quoted'].includes(st) ? (have && have.opened_at) || when : (have ? have.opened_at : null),
          intent: st === 'intend' || st === 'quoted' ? 'bidding' : st === 'declined' ? 'declined' : 'unknown',
          bounced: st === 'bounced',
          addendum_ack: Math.max(0, Math.min(999, Number(v.ack) | 0)),
          vendor_quote_id: quoteLine ? v.quoteId : null,
          quote_line_id: quoteLine,
        };
        if (have) { if (await tx((t) => writeIfChanged(t, 'rfq_invites', have, want))) out.invites += 1; }
        else { await tx((t) => insertRow(t, 'rfq_invites', { id: `inv-${uuid()}`, project_id: projectId, rfq_item_id: item.id, vendor_id: vendorId, ...want })); out.invites += 1; }
      }
      for (const r of curInv) {
        if (seen.has(r.vendor_id) || r.deleted_at) continue;
        await tx((t) => updateRowTx(t, 'rfq_invites', r.id, { deleted_at: now() }, { action: 'delete' }));
        out.removed += 1;
      }
    }
    for (const r of curItems) {
      if (keep.has(r.line_key) || r.deleted_at) continue;
      await tx((t) => updateRowTx(t, 'rfq_items', r.id, { deleted_at: now() }, { action: 'delete' }));
      out.removed += 1;
    }

    // emails typed on the Vendors tab, for vendors the database already has
    for (const pair of (Array.isArray(snap.emails) ? snap.emails : []).slice(0, 500)) {
      const [k, em] = Array.isArray(pair) ? pair : [];
      if (!k || typeof em !== 'string' || !em.includes('@')) continue;
      const [v] = await db.select().from(S.vendors)
        .where(and(sql`lower(${S.vendors.name}) = lower(${splitName(k).name})`, isNull(S.vendors.deleted_at))).limit(1);
      if (v && v.email !== em.trim()) { await tx((t) => updateRowTx(t, 'vendors', v.id, { email: em.trim() })); out.vendors += 1; }
    }
    return out;
  }

  // ------------------------------------------------------------------ reading it all back
  /** Everything the bid secretary screen needs for one job. */
  async function getRfq(projectId) {
    // due_at as text: pg and PGlite turn a timestamp without time zone into different Date values
    const items = (await handle.query(`select s.*, to_char(s.due_at, 'YYYY-MM-DD"T"HH24:MI:SS') as due_at_text from v_rfq_status s
      where s.project_id = $1 order by s.sort_order, s.item`, [projectId]))
      .map(({ due_at_text: dueText, ...r }) => ({ ...numify(r), due_at: dueText }));
    const invites = await handle.query(`select r.*, v.name as vendor_name, v.email as vendor_email, v.trade_tags,
        l.unit_price from rfq_invites r join vendors v on v.id = r.vendor_id
        left join vendor_quote_lines l on l.id = r.quote_line_id
        where r.project_id = $1 and r.deleted_at is null order by v.name`, [projectId]);
    const by = new Map(items.map((i) => [i.rfq_item_id, []]));
    for (const r of invites) {
      const status = r.vendor_quote_id ? 'quoted' : r.bounced ? 'bounced' : r.intent === 'declined' ? 'declined'
        : r.intent === 'bidding' ? 'intends to bid' : r.opened_at ? 'opened' : r.sent_at ? 'sent' : 'not sent';
      by.get(r.rfq_item_id)?.push({ ...r, unit_price: num(r.unit_price), status });
    }
    const addenda = await db.select().from(S.project_addenda)
      .where(and(eq(S.project_addenda.project_id, projectId), isNull(S.project_addenda.deleted_at))).orderBy(asc(S.project_addenda.number));
    return { items: items.map((i) => ({ ...i, invites: by.get(i.rfq_item_id) || [] })), addenda };
  }

  /** Subject and body for the request-for-quote email on one item. */
  async function rfqText(itemId, { signer = '', company = '[COMPANY]' } = {}) {
    const item = await itemOr404(db, itemId);
    const p = await getRowTx(db, 'projects', item.project_id);
    const due = fmtDue(item.due_at || p.bid_date);
    const qty = num(item.qty);
    const amount = item.unit === 'LS' || qty == null ? '' : `${qty.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${item.unit || ''} of `;
    const body = [`Please quote ${amount}${item.description.toLowerCase()} for ${p.name}.`, ''];
    if (item.scope) body.push(`Scope: ${item.scope}.`);
    if (item.basis) body.push(`Basis: ${item.basis}. Quantities attached.`);
    body.push('Give a unit price, your exclusions and how long the price is good.');
    if (due) body.push(`Quotes are due ${due}.`);
    body.push('', signer, `${company} Estimating`);
    return { subject: `RFQ: ${item.description} · ${p.name}${due ? ` · due ${due}` : ''}`, body: body.join('\n').trim() };
  }

  return {
    upsertVendor, vendorsForTrade, addRfqItem, updateRfqItem, addAddendum, ackAddendum, invite, inviteByTrade,
    updateInvite, removeInvite, openInvites, recordReminder, recordQuote, leveling, carry, carryLow, carriedPrices,
    getRfq, rfqText, syncRfq, vendorIdFor,
  };
}

function fmtDue(v) {
  if (!v) return '';
  const s = v instanceof Date ? v.toISOString() : String(v);
  const d = v instanceof Date ? v : new Date(s.length === 10 ? `${s}T00:00:00` : s.replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return s;
  const day = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  if ((s.length === 10 && !(v instanceof Date)) || (d.getHours() === 0 && d.getMinutes() === 0)) return day;
  return `${day} by ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

module.exports = { addRfqApi, fmtDue, splitName };
