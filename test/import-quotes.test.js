'use strict';
// Quote importer: the Core & Main quote lands in the library, links to Innovation Building #2 and prices the
// matching bid items in its three studio jobs once; a second run writes nothing and later edits are kept.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { freshRepo } = require('./helpers');
const { runWithContext } = require('../db/context');
const { importStudio } = require('../db/import-studio');
const { importQuotes } = require('../db/import-quotes');
const { STUDIO_JOBS } = require('../db/studio-catalog');

test('Core & Main quote prices the Innovation jobs once', async () => {
  const repo = await freshRepo({ withSeed: true });
  const jobs = STUDIO_JOBS.filter((j) => j.projectId === 'proj-innovation-b2');
  assert.equal(jobs.length, 3);
  await runWithContext({ request_id: 't' }, () => importStudio(repo, { root: path.join(__dirname, '..'), jobs }));
  const before = new Map((await repo.listStudioJobs()).map((j) => [j.versionId, j.rev]));

  const [r1] = await runWithContext({ request_id: 't' }, () => importQuotes(repo));
  assert.equal(r1.quote, 'q-coremain-5350952');
  assert.equal(r1.wrote, true);
  assert.equal(r1.applied, 'phases-2-3: 8 items; phase-2: 7 items; phase-3: 7 items');

  const q = await repo.getLibraryItem('quotes', 'q-coremain-5350952');
  assert.equal(q.items.length, 8);
  const [link] = await repo.list('project_quotes', { project_id: 'proj-innovation-b2', vendor_quote_id: q.id });
  assert.ok(link);

  for (const j of (await repo.listStudioJobs()).filter((x) => x.projectId === 'proj-innovation-b2')) {
    assert.equal(j.rev, before.get(j.versionId) + 1, 'job revision bumped so open pages reload');
    const items = j.bid.items;
    const mat = (prefix) => Object.entries(items).find(([k]) => k.startsWith(prefix))?.[1]?.mat;
    assert.equal(mat('pipe:Wastewater'), 8.78);
    assert.equal(mat('pipe:Water'), 14.0399);
    assert.equal(mat('pipe:Storm'), 20.9281);
    assert.equal(mat('st:Storm inlet'), 2560.71);
    assert.equal(mat('st:Wastewater manhole'), 2926.1789);
    assert.equal(mat('st:Wastewater cleanout'), 411.32);
    assert.equal(mat('st:Storm FUTURE'), undefined, 'FUTURE structures are not priced');
    assert.equal(items['pipe:Storm 24" size not labelled'].matQuote.vendor, 'Core & Main (Pflugerville)');
    const custom = j.bid.custom || [];
    if (j.versionId === 'ew-innovation-phases') {
      assert.deepEqual(custom.map((c) => [c.desc, c.qty]), [['Sewer detection tape, 12x1000 ft rolls', 8], ['Fire hydrant assembly', 14]]);
      assert.equal(items[custom[1].key].mat, 5500);
      assert.equal(items[custom[0].key].mat, 10);
    } else {
      assert.deepEqual(custom.map((c) => [c.desc, c.qty]), [['Fire hydrant assembly', j.versionId === 'ew-innovation-p2' ? 8 : 6]], 'hydrants by phase, tape only on the Phases 2 and 3 job');
      assert.equal(items[custom[0].key].mat, 5500);
    }
  }

  // an estimator changes a price; the next start does not put the quote back
  const phases = (await repo.listStudioJobs()).find((j) => j.versionId === 'ew-innovation-phases');
  await repo.applyBidPrices(phases.versionId, { 'pipe:Water 8" size not labelled': { mat: 15 } });
  const [r2] = await runWithContext({ request_id: 't' }, () => importQuotes(repo));
  assert.equal(r2.wrote, false);
  assert.equal(r2.applied, 'already applied');
  const after = (await repo.listStudioJobs()).find((j) => j.versionId === 'ew-innovation-phases');
  assert.equal(after.bid.items['pipe:Water 8" size not labelled'].mat, 15);

  // a database that took the first version of the quote (rev 1 marker) gets only the new lines
  await repo.setSetting('quote.applied.q-coremain-5350952', { at: 'earlier' });
  const fhKey = after.bid.custom.find((c) => c.desc === 'Fire hydrant assembly').key;
  await repo.applyBidPrices(phases.versionId, { [fhKey]: { mat: 1 } });
  const [r3] = await runWithContext({ request_id: 't' }, () => importQuotes(repo));
  assert.equal(r3.applied, 'phases-2-3: 2 items; phase-2: 1 items; phase-3: 1 items');
  const last = (await repo.listStudioJobs()).find((j) => j.versionId === 'ew-innovation-phases');
  assert.equal(last.bid.items[fhKey].mat, 5500);
  assert.equal(last.bid.items['pipe:Water 8" size not labelled'].mat, 15, 'earlier lines are not put back');
  assert.equal(last.bid.custom.length, 2, 'custom lines are not added twice');
});

test('Thomas budget prices go in by exact bid key, per job, after the jobs exist', { timeout: 300000 }, async () => {
  const repo = await freshRepo({ withSeed: true });
  const root = path.join(__dirname, '..');
  const jobs = STUDIO_JOBS.filter((j) => j.projectId === 'proj-thomas-westpointe');
  assert.equal(jobs.length, 4);
  // quotes before the jobs: nothing to price, and the marker stays unset
  const early = (await runWithContext({ request_id: 't' }, () => importQuotes(repo))).find((r) => r.quote === 'q-thomas-budget-2026-12');
  assert.equal(early.applied, 'nothing matched');
  await runWithContext({ request_id: 't' }, () => importStudio(repo, { root, jobs }));
  const r = (await runWithContext({ request_id: 't' }, () => importQuotes(repo))).find((x) => x.quote === 'q-thomas-budget-2026-12');
  assert.match(r.applied, /project-site: \d+ items/);
  const byVer = Object.fromEntries((await repo.listStudioJobs()).filter((j) => j.projectId === 'proj-thomas-westpointe').map((j) => [j.versionId, j]));
  const site = byVer['ew-thomas-site'].bid, sewer = byVer['ew-thomas-sewer'].bid;
  assert.equal(site.items['st:Storm 4x4 ft area inlet'].mat, 2900);
  assert.equal(site.items['st:Wastewater cleanout'].mat, 368.84);
  assert.equal(site.items.uagg.mat, 18);
  assert.equal(sewer.items['st:Storm 4x4 ft area inlet'], undefined, 'site-only lines stay off the sewer job');
  const sel = site.custom.find((c) => /select fill/.test(c.desc));
  assert.equal(sel.qty, 16299);
  assert.equal(site.items[sel.key].mat, 27.5);
  // pipe by depth class: every class row of a size takes that size's price
  assert.equal(site.items['pipe:Storm 24" HDPE, 10-12 ft deep'].mat, 19.28, 'Core & Main 5283990 24 in N-12');
  assert.equal(sewer.items['pipe:Wastewater 12" PVC SDR 26, 8-10 ft deep'].mat, 19.91);
  assert.equal(sewer.items['pipe:Wastewater 12" PVC SDR 26, in bored casing'].mat, 19.91);
  // sales tax 8.25% on all four jobs
  for (const j of Object.values(byVer)) assert.equal(j.bid.items.__fees.taxPct, 8.25, j.versionId);
  const again = (await runWithContext({ request_id: 't' }, () => importQuotes(repo))).find((x) => x.quote === 'q-thomas-budget-2026-12');
  assert.equal(again.applied, 'already applied');

  // a database that took rev 1 (the first Thomas prices) gets only the rev 2 rules: the depth-class pipe lines, the
  // changed custom lines (updated in place) and the tax; an edited rev 1 price stays as the user left it
  await repo.setSetting('quote.applied.q-thomas-budget-2026-12', { at: 'earlier' });
  await repo.applyBidPrices('ew-thomas-site', { 'st:Storm 4x4 ft area inlet': { mat: 3100 } }, [{ key: sel.key, desc: sel.desc, unit: 'CY', qty: 16923 }], { taxPct: 0 });
  const r2 = (await runWithContext({ request_id: 't' }, () => importQuotes(repo))).find((x) => x.quote === 'q-thomas-budget-2026-12');
  assert.match(r2.applied, /project-site: \d+ items, fees/);
  assert.match(r2.applied, /wiseman-tillman: 0 items, fees/);
  const site2 = (await repo.listStudioJobs()).find((j) => j.versionId === 'ew-thomas-site').bid;
  assert.equal(site2.items['st:Storm 4x4 ft area inlet'].mat, 3100, 'rev 1 lines are not put back');
  assert.equal(site2.items.__fees.taxPct, 8.25);
  assert.equal(site2.custom.filter((c) => /select fill/.test(c.desc)).length, 1, 'custom line updated, not added twice');
  assert.equal(site2.custom.find((c) => /select fill/.test(c.desc)).qty, 16299);

  // a database at rev 2 gets the Core & Main 5283990 prices (rev 3): changed lines re-priced, the new lines added once,
  // budget lines it did not change left as the user set them
  await repo.setSetting('quote.applied.q-thomas-budget-2026-12', { rev: 2, at: 'earlier' });
  await repo.applyBidPrices('ew-thomas-site', { 'pipe:Storm 24" HDPE, 10-12 ft deep': { mat: 20.93 } });
  const r3 = (await runWithContext({ request_id: 't' }, () => importQuotes(repo))).find((x) => x.quote === 'q-thomas-budget-2026-12');
  assert.match(r3.applied, /project-site: \d+ items/);
  const site3 = (await repo.listStudioJobs()).find((j) => j.versionId === 'ew-thomas-site').bid;
  assert.equal(site3.items['pipe:Storm 24" HDPE, 10-12 ft deep'].mat, 19.28);
  assert.equal(site3.items['st:Storm 4x4 ft area inlet'].mat, 3100, 'unchanged budget line not put back');
  const rpz = site3.custom.filter((c) => /RPZ/.test(c.desc));
  assert.equal(rpz.length, 1);
  assert.equal(site3.items[rpz[0].key].mat, 39625.13);
});

test('quotes.json (the copy for pages without a server) matches db/seed-data/quotes', () => {
  const { build } = require('../db/build-quotes-json');
  const shipped = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'quotes.json'), 'utf8'));
  assert.deepEqual(shipped, build(), 'run: node db/build-quotes-json.js');
});
