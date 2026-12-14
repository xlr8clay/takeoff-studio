'use strict';
/**
 * One-time. The 2026-12-14 19:31 UTC studio import cleared the saved editor state on ew-thomas-cottonwood (a catalog
 * revision raised by mistake). This puts back exactly what the activity log's before-copy held: editor_json and the
 * strip and moisture columns. The grid file stays (the 2026-12-11 catalog file). Does nothing unless the row is still
 * as that import left it. Never fails a deploy.
 */
const { openDb } = require('./client');
const { createRepo } = require('./repo');
const { runWithContext } = require('./context');

(async () => {
  const h = await openDb();
  try {
    const id = 'ew-thomas-cottonwood';
    const [l] = await h.query("select before_json, after_json from activity_log where id = '2782b824-0aad-4bfa-9466-13b7ffe0dc89' and entity_id = 'ew-thomas-cottonwood'");
    const [cur] = await h.query(`select rev, editor_json, strip_in, moisture_in from ew_versions where id = '${id}'`);
    if (!l || !cur) { console.log('RESTORE nothing to do: log entry or row not found'); return; }
    const b = JSON.parse(l.before_json), a = JSON.parse(l.after_json);
    if (cur.editor_json != null || Number(cur.rev) !== Number(a.rev) || !b.editor_json) { console.log(`RESTORE skipped: row is not as the import left it (rev ${cur.rev}, editor ${cur.editor_json == null ? 'empty' : 'set'})`); return; }
    const repo = createRepo(h);
    const after = await runWithContext({ request_id: `thomas-restore-${Date.now()}` }, () => repo.update('ew_versions', id, { editor_json: b.editor_json, strip_in: b.strip_in, moisture_in: b.moisture_in, rev: Number(cur.rev) + 1 }));
    console.log(`RESTORE ${id} done ${JSON.stringify({ rev: after.rev, strip_in: after.strip_in, moisture_in: after.moisture_in, overbuild_ft: after.overbuild_ft, editor_json: after.editor_json })}`);
  } finally { await h.close(); }
})().catch((e) => { console.log('RESTORE failed (ignored): ' + (e && e.message)); process.exit(0); });
