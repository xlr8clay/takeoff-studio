'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { freshRepo, n } = require('./helpers');
const { importStudio, retireStudio } = require('../db/import-studio');
const { STUDIO_JOBS } = require('../db/studio-catalog');
const { runWithContext } = require('../db/context');

const root = path.join(__dirname, '..');

test('studio catalog covers every shipped job file once', () => {
  const files = STUDIO_JOBS.map((j) => j.file).sort();
  assert.deepEqual(files, ['alamo_alt.json', 'alamo_base.json', 'aus02.json', 'bucees.json', 'carrizo_1c.json', 'carrizo_1d.json', 'data.json', 'hmt.json', 'innovation.json', 'innovation_p2.json', 'innovation_p3.json', 'lytle_project1.json', 'methodist_garage.json', 'rudeloff.json', 'sat93.json', 'stony.json', 'tesla_dc.json', 'thomas.json', 'thomas_cottonwood.json', 'thomas_sewer.json', 'thomas_tillman.json', 'unicorn.json', 'va.json']);
  const projects = new Set(STUDIO_JOBS.map((j) => j.projectId));
  assert.equal(projects.size, 16); // sample Buc-ee's plus fifteen new projects (Dunant and Sparks Basin retired)
  assert.equal(STUDIO_JOBS.filter((j) => j.projectId === 'proj-alamo-church-p7').length, 2);
  assert.equal(STUDIO_JOBS.filter((j) => j.projectId === 'proj-innovation-b2').length, 3);
  assert.equal(STUDIO_JOBS.filter((j) => j.projectId === 'proj-thomas-westpointe').length, 4);
});

test('import is idempotent and does not move the Buc-ee\'s sample tie-out', { timeout: 300000 }, async () => {
  const repo = await freshRepo({ withSeed: true });
  try {
    const first = await runWithContext({ request_id: 'import-1', employee_id: 'emp-clay' }, () => importStudio(repo, { root }));
    assert.equal(first.length, 23);
    assert.equal(first.filter((r) => r.skipped).length, 0);
    const before = await repo.handle.query('select count(*)::int n from activity_log');
    const second = await runWithContext({ request_id: 'import-2' }, () => importStudio(repo, { root }));
    assert.equal(second.every((r) => r.skipped), true);
    const after = await repo.handle.query('select count(*)::int n from activity_log');
    assert.equal(after[0].n, before[0].n);

    const projects = await repo.handle.query('select id, name from projects where deleted_at is null order by id');
    assert.equal(projects.length, 16);
    const names = Object.fromEntries(projects.map((p) => [p.id, p.name]));
    assert.equal(names['proj-brooks-820'], 'Building 820 Parking Lot - Brooks City Base');
    assert.equal(names['proj-alamo-church-p7'], 'Alamo Church Phase 7');
    assert.equal(names['proj-innovation-b2'], 'Innovation Building #2 - Innovation Industrial Park');
    assert.equal(names['proj-dunant'], undefined);
    assert.equal(names['proj-sparks-basin'], undefined);
    assert.match(names.ce08cc827c, /Buc-ee/);

    const versions = await repo.handle.query('select project_id, scenario_key, scenario_role from ew_versions where deleted_at is null order by sort_order');
    assert.equal(versions.length, 23);
    assert.deepEqual(versions.filter((v) => v.project_id === 'proj-alamo-church-p7').map((v) => v.scenario_role), ['base', 'alternate']);
    assert.equal(versions.filter((v) => v.project_id === 'proj-innovation-b2').length, 3);

    const [bal] = await repo.handle.query("select cut_cy, fill_cy, import_cy, balance_cy from ew_balance where version_id = 'ew-bucees' and source = 'file_reference'");
    assert.equal(n(bal.cut_cy), 3350);
    assert.equal(n(bal.fill_cy), 255296);
    assert.equal(n(bal.balance_cy), -251946);
    assert.equal(n(bal.import_cy), 251946);

    const [sample] = await repo.handle.query("select sum(total_cost) t from line_items where project_id = 'ce08cc827c'");
    assert.equal(n(sample.t), 18405662.10);
    const snaps = await repo.handle.query("select count(*)::int n from bid_snapshots where project_id = 'ce08cc827c'");
    assert.equal(snaps[0].n, 1);
    const outcomes = await repo.handle.query('select project_id, status from bid_outcomes');
    assert.deepEqual(outcomes, [{ project_id: 'ce08cc827c', status: 'pending' }]);

    const [aerial] = await repo.handle.query("select aerial_file_id, grading_file_id from ew_versions where id = 'ew-bucees'");
    assert.ok(aerial.aerial_file_id);
    assert.equal(aerial.grading_file_id, null);
    const [bytes] = await repo.handle.query('select size_bytes from stored_files where id = $1', [aerial.aerial_file_id]);
    assert.ok(Number(bytes.size_bytes) > 100000);

    const [alamoQty] = await repo.handle.query("select count(*)::int n from ew_balance where version_id = 'ew-alamo-base'");
    assert.equal(alamoQty.n, 0);
    const [areas] = await repo.handle.query("select count(*)::int n from ew_areas where version_id = 'ew-va' and section_in = 126");
    assert.equal(areas.n, 1);
    const [emps] = await repo.handle.query('select count(*)::int n from employees');
    assert.equal(emps.n, 5);
  } finally {
    await repo.close();
  }
});

test('a catalog modelRev bump replaces a studio-edited grid; without it the edit is kept', { timeout: 300000 }, async () => {
  const repo = await freshRepo({ withSeed: true });
  try {
    const fs = require('node:fs');
    const bytes = fs.readFileSync(path.join(root, 'data.json'));
    const job = { ...STUDIO_JOBS.find((j) => j.key === 'brooks'), aerial: null, grading: null };
    const bump = (job.modelRev || 1) + 1;
    await runWithContext({ request_id: 'mr-1' }, () => repo.importStudioVersion(job, { gridBytes: bytes }));
    await repo.handle.query(`update ew_versions set rev = 2, editor_json = '{"sec":[1]}' where id = '${job.versionId}'`);
    const changed = Buffer.concat([bytes, Buffer.from('\n')]);
    const kept = await runWithContext({ request_id: 'mr-2' }, () => repo.importStudioVersion(job, { gridBytes: changed }));
    assert.equal(kept.reason, 'user-edited');
    const replaced = await runWithContext({ request_id: 'mr-3' }, () => repo.importStudioVersion({ ...job, modelRev: bump }, { gridBytes: changed }));
    assert.equal(replaced.reason, 'model replaced, bid kept');
    assert.equal(replaced.rev, 3);
    const [row] = await repo.handle.query(`select editor_json, extra from ew_versions where id = '${job.versionId}'`);
    assert.equal(row.editor_json, null);
    assert.equal(JSON.parse(row.extra).model_rev, bump);
    const again = await runWithContext({ request_id: 'mr-4' }, () => repo.importStudioVersion({ ...job, modelRev: bump }, { gridBytes: changed }));
    assert.equal(again.skipped, true);
  } finally {
    await repo.close();
  }
});

test('retired jobs are soft-deleted once, logged, and can be restored', { timeout: 120000 }, async () => {
  const repo = await freshRepo({ withSeed: false });
  try {
    const job = STUDIO_JOBS.find((j) => j.file === 'tesla_dc.json');
    await runWithContext({ request_id: 'r-import', employee_id: 'emp-clay' }, () => importStudio(repo, { root, jobs: [job] }));
    const retired = [{ versionId: job.versionId, projectId: job.projectId, reason: 'test' }];
    const first = await runWithContext({ request_id: 'r-1' }, () => retireStudio(repo, { retired }));
    assert.deepEqual(first, [{ key: job.versionId, retired: true }]);
    const live = await repo.handle.query('select count(*)::int n from ew_versions where id = $1 and deleted_at is null', [job.versionId]);
    assert.equal(live[0].n, 0);
    assert.equal(await repo.get('projects', job.projectId), null);
    const logged = await repo.handle.query("select count(*)::int n from activity_log where action = 'delete' and entity_id in ($1, $2)", [job.versionId, job.projectId]);
    assert.equal(logged[0].n, 2);
    const again = await runWithContext({ request_id: 'r-2' }, () => retireStudio(repo, { retired }));
    assert.deepEqual(again, [{ key: job.versionId, retired: false }]);
    await runWithContext({ request_id: 'r-3' }, () => repo.restore('projects', job.projectId));
    assert.ok(await repo.get('projects', job.projectId));
  } finally {
    await repo.close();
  }
});
