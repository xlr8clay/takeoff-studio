'use strict';
/**
 * One-time, READ ONLY. Prints what the 2026-12-14 studio import replaced on the two Thomas side jobs, from the
 * activity log's before-copies, so the restore can be reviewed before anything is written. Never fails a deploy.
 */
const { openDb } = require('./client');

(async () => {
  const h = await openDb();
  try {
    for (const id of ['ew-thomas-tillman', 'ew-thomas-cottonwood']) {
      const [cur] = await h.query(`select rev, grid_file_id, content_sha, length(editor_json) as editor_len, strip_in, shrink_pct, swell_pct, finish_offset_ft, overbuild_ft, moisture_in, updated_at from ew_versions where id = '${id}'`);
      console.log(`PEEK ${id} NOW ${JSON.stringify(cur)}`);
      const logs = await h.query(`select id, occurred_at, action, before_json, after_json from activity_log where entity_type = 'ew_versions' and entity_id = '${id}' order by occurred_at desc limit 6`);
      for (const l of logs) {
        const b = l.before_json ? JSON.parse(l.before_json) : {}; const a = l.after_json ? JSON.parse(l.after_json) : {};
        let ed = null; try { ed = b.editor_json ? JSON.parse(b.editor_json) : null; } catch { ed = 'unparsable'; }
        console.log(`PEEK ${id} LOG ${JSON.stringify({ log: l.id, at: l.occurred_at, action: l.action, rev: [b.rev, a.rev], grid: [b.grid_file_id, a.grid_file_id], sha: [String(b.content_sha).slice(0, 12), String(a.content_sha).slice(0, 12)],
          editor_len: [b.editor_json ? b.editor_json.length : 0, a.editor_json ? a.editor_json.length : 0], editor_keys: ed && typeof ed === 'object' ? Object.keys(ed) : ed, factors: ed && ed.factors ? ed.factors : null, savedAt: ed && ed.savedAt,
          before: { strip_in: b.strip_in, shrink_pct: b.shrink_pct, swell_pct: b.swell_pct, finish_offset_ft: b.finish_offset_ft, overbuild_ft: b.overbuild_ft, moisture_in: b.moisture_in } })}`);
        if (b.grid_file_id) {
          const [f] = await h.query(`select id, filename, size_bytes, deleted_at from stored_files where id = '${b.grid_file_id}'`);
          console.log(`PEEK ${id} FILE before-grid ${JSON.stringify(f || null)}`);
        }
      }
      const areas = await h.query(`select source, count(*) as n from ew_areas where version_id = '${id}' group by source`);
      const grading = await h.query(`select source, count(*) as n from ew_grading where version_id = '${id}' group by source`);
      console.log(`PEEK ${id} CHILDREN areas ${JSON.stringify(areas)} grading ${JSON.stringify(grading)}`);
    }
  } finally { await h.close(); }
})().catch((e) => { console.log('PEEK failed (read only, ignored): ' + (e && e.message)); process.exit(0); });
