'use strict';
/**
 * Vendor records from the quotes on file. Library quotes keep the vendor as text (vendor_name); this creates one
 * vendors row per vendor and sets vendor_quotes.vendor_id. Safe to re-run: a quote that already has a vendor_id is
 * left alone, and vendors are matched by name. Trade tags are a first guess from the quote scopes, for the bid
 * secretary's invite-by-trade; edit them on the vendor.
 *   npm run db:backfill-vendors
 * "Foley Products (Ft Myers)" becomes vendor "Foley Products" with region "Ft Myers". A name that says the vendor is
 * not named is skipped.
 */
const { openDb } = require('./client');
const { migrate } = require('./migrate');
const { createRepo } = require('./repo');
const { splitName } = require('./rfq-repo');

const TRADES = [
  [/\b(fill|base|stone|aggregate|lime ?rock|select)\b/i, 'select fill, base, rock'],
  [/\btrucking|haul/i, 'hauling'],
  [/\basphalt|paving|sealcoat/i, 'asphalt'],
  [/\bstriping|signage|signing\b/i, 'striping, signing'],
  [/\blighting|signal|its\b/i, 'lighting, signals'],
  [/\b(rcp|storm|culvert|precast|structures?|inlets?)\b/i, 'storm drain'],
  [/\b(sanitary|sewer)\b/i, 'sanitary sewer'],
  [/\b(water ?works|hydrants?|valves?|fittings?)\b/i, 'water'],
  [/\bconcrete\b/i, 'concrete paving, curb'],
  [/\bsurvey/i, 'survey'],
  [/\bclearing|grubbing/i, 'clearing'],
  [/\berosion|geo ?block|liner|silt/i, 'erosion control'],
  [/\bsod\b|seed/i, 'seed, sod'],
  [/\bpipe\b/i, 'pipe'],
];
const unnamed = (raw) => /\bnot named\b|\bunknown\b|^\s*(vendor|tbd)\b/i.test(String(raw || ''));
const tagsFor = (texts) => [...new Set(TRADES.filter(([re]) => texts.some((t) => re.test(t))).flatMap(([, tags]) => tags.split(', ')))].join(', ');

async function backfillVendors(repo, { log = () => {} } = {}) {
  const quotes = await repo.list('vendor_quotes', { vendor_id: null });
  const groups = new Map();
  const skipped = [];
  for (const q of quotes) {
    if (!q.vendor_name || unnamed(q.vendor_name)) { skipped.push(q.vendor_name || q.id); continue; }
    const p = splitName(q.vendor_name);
    const k = p.name.toLowerCase();
    const g = groups.get(k) || { ...p, quotes: [], texts: [], types: new Set() };
    g.quotes.push(q); g.texts.push(q.scope || '', p.note || '', q.vendor_name); g.types.add(q.quote_type);
    groups.set(k, g);
  }
  let made = 0, linked = 0;
  for (const g of groups.values()) {
    const tags = tagsFor(g.texts);
    const type = /trucking/i.test(g.name) ? 'trucking' : g.types.has('sub') && !g.types.has('material') ? 'sub' : 'material';
    const before = (await repo.list('vendors')).length;
    const v = await repo.upsertVendor({ name: g.name, vendorType: type, ...(tags ? { tradeTags: tags } : {}),
      ...(g.region || g.note ? { notes: [g.region && `Region: ${g.region}`, g.note].filter(Boolean).join('. ') } : {}) });
    if ((await repo.list('vendors')).length > before) made += 1;
    for (const q of g.quotes) { await repo.update('vendor_quotes', q.id, { vendor_id: v.id }); linked += 1; }
    log(`${v.name}: ${g.quotes.length} quote${g.quotes.length === 1 ? '' : 's'}${tags ? ` · ${tags}` : ''}`);
  }
  for (const s of skipped) log(`skipped (vendor not named): ${s}`);
  return { vendorsCreated: made, quotesLinked: linked, skipped };
}

if (require.main === module) {
  (async () => {
    const h = await openDb();
    try {
      await migrate(h);
      const r = await backfillVendors(createRepo(h), { log: (s) => console.log(s) });
      console.log(`${r.vendorsCreated} vendors created, ${r.quotesLinked} quotes linked, ${r.skipped.length} skipped`);
    } finally { await h.close(); }
  })().catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { backfillVendors, splitName, tagsFor };
