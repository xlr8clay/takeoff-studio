'use strict';
// Requests: people upload documents and say what to do; a worker with a key claims the request, does the
// work and returns an answer and files. Limits are made small here so the tests do not send megabytes.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { freshRepo, makeAgent, signIn } = require('./helpers');
const { createApp, listen } = require('../server/app');
const { attachment, contentDisposition } = require('../server/requests');
const { createRequestsStore, LIMITS, MB, cleanName, uniqueName, STOPPED_TWICE } = require('../db/requests-store');

const SMALL = {
  ...LIMITS, fileBytes: 4096, filesPerRequest: 4, requestBytes: 6000, draftsPerUser: 3, openPerUser: 2, submitsPerDay: 4,
  resultFiles: 2, resultFileBytes: 4096, resultBytes: 5000, answerChars: 50, workerKeys: 2,
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const bytesOf = (n, fill = 'a') => Buffer.alloc(n, fill);

async function boot(limits = SMALL) {
  const repo = await freshRepo({ withSeed: true });
  const server = await listen(createApp({ repo, root: path.join(__dirname, '..'), password: 'secret', requestLimits: limits }), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const agent = () => makeAgent(base);
  const person = async (name) => { const a = agent(); await signIn(a, name); return a; };
  /** A caller that sends a worker key instead of a cookie. */
  const worker = (key) => {
    const call = agent();
    return (method, url, body, opts = {}) => call(method, url, body, { ...opts, headers: { authorization: `Bearer ${key}`, ...(opts.headers || {}) } });
  };
  /** A request of `who`, sent, with one small file unless told otherwise. */
  const send = async (who, title, { file = true } = {}) => {
    const made = await who('POST', '/api/requests', { title, instructions: `Do ${title}` });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    if (file) assert.equal((await who('POST', `/api/requests/${made.json.id}/files?name=${title}.txt`, undefined, { raw: Buffer.from(`file of ${title}`) })).status, 201);
    const sent = await who('POST', `/api/requests/${made.json.id}/submit`);
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    await pause(5); // so the next one is strictly later
    return (await who('GET', `/api/requests/${made.json.id}`)).json;
  };
  /** Make a running request look as if its worker went quiet `ms` ago. */
  const age = async (id, ms = LIMITS.staleMs + 1000) => {
    const [row] = await repo.handle.query('select setting_value from app_settings where setting_key = $1', [`req:${id}`]);
    const doc = JSON.parse(row.setting_value);
    doc.heartbeatAt = new Date(Date.now() - ms).toISOString();
    await repo.handle.query('update app_settings set setting_value = $2 where setting_key = $1', [`req:${id}`, JSON.stringify(doc)]);
  };
  const stored = async (fileId) => (await repo.handle.query('select octet_length(bytes) as n, deleted_at, mime, object_key from stored_files where id = $1', [fileId]))[0];
  return { repo, server, agent, person, worker, send, age, stored };
}

test('the limits are the agreed ones, and file names are cleaned', () => {
  assert.equal(LIMITS.fileBytes, 40 * MB);
  assert.equal(LIMITS.filesPerRequest, 12);
  assert.equal(LIMITS.requestBytes, 150 * MB);
  assert.equal(LIMITS.instructionsChars, 8000);
  assert.equal(LIMITS.titleChars, 200);
  assert.equal(LIMITS.openPerUser, 5);
  assert.equal(LIMITS.submitsPerDay, 30);
  assert.equal(LIMITS.resultFiles, 20);
  assert.equal(LIMITS.resultFileBytes, 40 * MB);
  assert.equal(LIMITS.resultBytes, 150 * MB);
  assert.equal(LIMITS.answerChars, 400000);
  assert.equal(LIMITS.noteChars, 200);
  assert.equal(LIMITS.staleMs, 3 * 60 * 1000);
  assert.equal(LIMITS.attempts, 2);
  assert.equal(LIMITS.workerKeys, 5);

  assert.equal(cleanName('plans.pdf'), 'plans.pdf');
  assert.equal(cleanName('C:\\Users\\joe\\Desktop\\Bid set.pdf'), 'Bid set.pdf');
  assert.equal(cleanName('../../etc/passwd'), 'passwd');
  assert.equal(cleanName('a:b*c?d"e<f>g|h.txt'), 'a_b_c_d_e_f_g_h.txt');
  assert.equal(cleanName('tab\there\r\n.txt'), 'tab_here__.txt');
  assert.equal(cleanName('x'.repeat(300)).length, 200);
  assert.equal(cleanName(''), 'file');
  assert.equal(cleanName('..'), 'file');
  assert.equal(cleanName(undefined), 'file');
  assert.equal(cleanName('caf\u00e9 plan.pdf'), 'caf\u00e9 plan.pdf');
  assert.equal(uniqueName('a.pdf', []), 'a.pdf');
  assert.equal(uniqueName('a.pdf', ['A.PDF']), 'a (2).pdf');
  assert.equal(uniqueName('a.pdf', ['a.pdf', 'a (2).pdf']), 'a (3).pdf');
  assert.equal(uniqueName('notes', ['notes']), 'notes (2)');

  assert.equal(attachment('plans.pdf'), 'attachment; filename="plans.pdf"');
  assert.equal(attachment('caf\u00e9 plan.pdf'), 'attachment; filename="caf_ plan.pdf"; filename*=UTF-8\'\'caf%C3%A9%20plan.pdf');
});

test('draft, upload, submit and the limits; a request belongs to the person who made it', async () => {
  const { repo, server, agent, person, send, stored } = await boot();
  try {
    assert.equal((await agent()('GET', '/api/requests')).status, 401);
    assert.equal((await agent()('POST', '/api/requests', { instructions: 'x' })).status, 401);
    assert.equal((await agent()('GET', '/api/requests/status')).status, 401);
    const joe = await person('Joe');
    const charles = await person('Charles');
    const clay = await person('Clay');

    // ---- draft
    assert.deepEqual((await joe('GET', '/api/requests')).json, []);
    assert.equal((await joe('POST', '/api/requests', { title: 'No instructions', instructions: '   ' })).status, 400);
    assert.equal((await joe('POST', '/api/requests', { instructions: 'x'.repeat(8001) })).status, 400);
    const made = await joe('POST', '/api/requests', { title: `  Storm   takeoff ${'t'.repeat(300)}`, instructions: '  Count the inlets on C4.01.  ' });
    assert.equal(made.status, 201);
    const id = made.json.id;
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.equal(made.json.status, 'draft');
    assert.equal(made.json.title.length, 200);
    assert.ok(made.json.title.startsWith('Storm takeoff t'));
    assert.equal(made.json.instructions, 'Count the inlets on C4.01.');
    assert.equal(made.json.userId, 'user-emp-joe');
    assert.equal(made.json.employeeId, 'emp-joe');
    assert.equal(made.json.userName, 'Joe');
    assert.deepEqual(
      Object.keys(made.json).sort(),
      ['answer', 'attempts', 'cancelRequested', 'createdAt', 'employeeId', 'error', 'files', 'finishedAt', 'heartbeatAt', 'id', 'instructions', 'meta',
        'note', 'results', 'startedAt', 'status', 'submittedAt', 'title', 'userId', 'userName', 'worker'],
      'the whole document except workerKeyId',
    );
    const untitled = await joe('POST', '/api/requests', { instructions: 'First line is the title when none is given' });
    assert.equal(untitled.json.title, 'First line is the title when none is given');
    assert.equal((await joe('DELETE', `/api/requests/${untitled.json.id}`)).status, 200);

    // ---- upload
    const up = (who, rid, name, buf, opts = {}) => who('POST', `/api/requests/${rid}/files${name === null ? '' : `?name=${encodeURIComponent(name)}`}`, undefined, { raw: buf, ...opts });
    const f1 = await up(joe, id, 'C:\\plans\\Bid <set>.pdf', bytesOf(3000));
    assert.equal(f1.status, 201);
    assert.deepEqual(Object.keys(f1.json.file).sort(), ['id', 'name', 'size']);
    assert.equal(f1.json.file.name, 'Bid _set_.pdf', 'the name is cleaned on the server');
    assert.equal(f1.json.file.size, 3000);
    const onDisk = await stored(f1.json.file.id);
    assert.equal(onDisk.n, 3000);
    assert.equal(onDisk.mime, 'application/octet-stream');
    assert.equal((await up(joe, id, null, bytesOf(10))).status, 400, 'a file needs a name');
    assert.equal((await joe('POST', `/api/requests/${id}/files?name=empty.txt`, undefined, { headers: { 'content-type': 'application/octet-stream' } })).status, 400);
    assert.equal((await joe('POST', `/api/requests/${id}/files?name=x.json`, { not: 'raw' })).status, 400, 'JSON is not a file upload');
    const big = await up(joe, id, 'huge.bin', bytesOf(5000));
    assert.equal(big.status, 413);
    assert.equal(big.json.code, 'TOO_BIG');
    const f2 = await up(joe, id, 'caf\u00e9 plan.pdf', bytesOf(2000, 'b'));
    assert.equal(f2.status, 201);
    const total = await up(joe, id, 'third.pdf', bytesOf(1500));
    assert.equal(total.status, 413, '3000 + 2000 + 1500 is over the 6000 a request may hold');
    assert.equal(total.json.code, 'TOO_BIG');
    assert.equal((await up(joe, id, 'bid _set_.PDF', bytesOf(10))).json.file.name, 'bid _set_ (2).PDF', 'two files never share a name');
    const f4 = await up(joe, id, 'fourth.txt', bytesOf(10));
    assert.equal(f4.status, 201);
    const fifth = await up(joe, id, 'fifth.txt', bytesOf(10));
    assert.equal(fifth.status, 400);
    assert.equal(fifth.json.code, 'LIMIT');
    const afterUploads = (await joe('GET', `/api/requests/${id}`)).json;
    assert.deepEqual(afterUploads.files.map((f) => f.name), ['Bid _set_.pdf', 'caf\u00e9 plan.pdf', 'bid _set_ (2).PDF', 'fourth.txt']);
    const kept = await repo.handle.query('select count(*)::int as n from stored_files where object_key = $1 and octet_length(bytes) > 0', [`req:${id}`]);
    assert.equal(kept[0].n, 4, 'refused uploads leave no bytes behind');

    // ---- remove a file from the draft
    assert.equal((await joe('DELETE', `/api/requests/${id}/files/${f4.json.file.id}`)).status, 200);
    assert.equal((await joe('DELETE', `/api/requests/${id}/files/${f4.json.file.id}`)).status, 404);
    assert.equal((await stored(f4.json.file.id)).n, 0, 'its bytes are gone');
    assert.equal((await joe('GET', `/api/requests/${id}`)).json.files.length, 3);

    // ---- download: always an attachment, never sniffed
    const got = await joe('GET', `/api/requests/${id}/files/${f2.json.file.id}`);
    assert.equal(got.status, 200);
    assert.ok(got.bytes.equals(bytesOf(2000, 'b')));
    assert.equal(got.headers.get('content-type'), 'application/octet-stream');
    assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(got.headers.get('content-disposition'), 'attachment; filename="caf_ plan.pdf"; filename*=UTF-8\'\'caf%C3%A9%20plan.pdf');
    assert.equal((await joe('GET', `/api/requests/${id}/files/${f1.json.file.id}`)).headers.get('content-disposition'), 'attachment; filename="Bid _set_.pdf"');
    assert.equal((await joe('GET', `/api/requests/${id}/files/nope`)).status, 404);
    assert.equal((await joe('GET', `/api/files/${f1.json.file.id}`)).status, 404, 'the general file route does not serve request files');
    assert.equal((await clay('GET', `/api/files/${f1.json.file.id}`)).status, 404);

    // ---- someone else sees nothing of it and can do nothing to it
    assert.deepEqual((await charles('GET', '/api/requests')).json, []);
    for (const [method, url, body, opts] of [
      ['GET', `/api/requests/${id}`],
      ['GET', `/api/requests/${id}/files/${f1.json.file.id}`],
      ['POST', `/api/requests/${id}/files?name=mine.txt`, undefined, { raw: bytesOf(10) }],
      ['DELETE', `/api/requests/${id}/files/${f1.json.file.id}`],
      ['POST', `/api/requests/${id}/submit`],
      ['POST', `/api/requests/${id}/cancel`],
      ['DELETE', `/api/requests/${id}`],
    ]) {
      const r = await charles(method, url, body, opts);
      assert.equal(r.status, 404, `${method} ${url}`);
      assert.deepEqual(r.json, { code: 'NOT_FOUND', message: 'No such request.' });
    }
    assert.equal((await joe('GET', `/api/requests/${id}`)).json.status, 'draft', 'untouched');
    assert.equal((await joe('GET', `/api/requests/${id}`)).json.files.length, 3);
    assert.equal((await joe('GET', '/api/requests/not-an-id')).status, 404);
    // His own request does not open someone else's file either.
    const his = (await charles('POST', '/api/requests', { instructions: 'Mine' })).json;
    assert.equal((await charles('GET', `/api/requests/${his.id}/files/${f1.json.file.id}`)).status, 404);

    // ---- the admin sees and can open everyone's
    const all = await clay('GET', '/api/requests');
    assert.deepEqual(all.json.map((r) => r.userId).sort(), ['user-emp-charles', 'user-emp-joe']);
    assert.ok(all.json.every((r) => !('workerKeyId' in r)));
    assert.equal(all.json[0].id, his.id, 'newest first');
    assert.equal((await clay('GET', `/api/requests/${id}`)).json.userName, 'Joe');
    assert.ok((await clay('GET', `/api/requests/${id}/files/${f1.json.file.id}`)).bytes.equals(bytesOf(3000)));

    // ---- submit
    const sent = await joe('POST', `/api/requests/${id}/submit`);
    assert.equal(sent.status, 200);
    assert.equal(sent.json.status, 'queued');
    assert.ok(Date.parse(sent.json.submittedAt) > Date.now() - 60000);
    assert.equal((await joe('POST', `/api/requests/${id}/submit`)).status, 409, 'only once');
    const late = await up(joe, id, 'late.txt', bytesOf(10));
    assert.equal(late.status, 409);
    assert.equal(late.json.code, 'NOT_DRAFT');
    assert.equal((await joe('DELETE', `/api/requests/${id}/files/${f1.json.file.id}`)).status, 409);
    assert.deepEqual((await joe('GET', '/api/requests/status')).json, { online: false, lastSeenAt: null, queued: 1, running: 0 });

    // ---- limits: 2 open at a time, 4 sent in a day (the small test limits)
    const second = await send(joe, 'second');
    const third = (await joe('POST', '/api/requests', { instructions: 'third' })).json;
    const tooManyOpen = await joe('POST', `/api/requests/${third.id}/submit`);
    assert.equal(tooManyOpen.status, 429);
    assert.equal(tooManyOpen.json.code, 'TOO_MANY');
    assert.equal((await joe('GET', `/api/requests/${third.id}`)).json.status, 'draft');
    const cancelled = await joe('POST', `/api/requests/${second.id}/cancel`);
    assert.equal(cancelled.json.status, 'cancelled');
    assert.ok(cancelled.json.finishedAt);
    assert.equal((await joe('POST', `/api/requests/${second.id}/cancel`)).json.status, 'cancelled', 'cancelling twice is harmless');
    assert.equal((await joe('POST', `/api/requests/${third.id}/submit`)).status, 200, 'room again after the cancel');
    assert.equal((await joe('POST', `/api/requests/${third.id}/cancel`)).json.status, 'cancelled');
    const fourth = await send(joe, 'fourth', { file: false });
    assert.equal((await joe('DELETE', `/api/requests/${fourth.id}`)).status, 200);
    assert.equal((await joe('DELETE', `/api/requests/${second.id}`)).status, 200);
    const fifthReq = (await joe('POST', '/api/requests', { instructions: 'fifth' })).json;
    const tooManyToday = await joe('POST', `/api/requests/${fifthReq.id}/submit`);
    assert.equal(tooManyToday.status, 429, 'four were sent today; deleting them does not give the allowance back');
    assert.equal(tooManyToday.json.code, 'TOO_MANY');
    assert.match(tooManyToday.json.message, /24 hours/);
    assert.equal((await charles('POST', `/api/requests/${his.id}/submit`)).status, 200, 'the limits are per person');
    // drafts are capped too (three in these tests)
    assert.equal((await joe('POST', '/api/requests', { instructions: 'draft b' })).status, 201);
    assert.equal((await joe('POST', '/api/requests', { instructions: 'draft c' })).status, 201);
    const draftCap = await joe('POST', '/api/requests', { instructions: 'draft d' });
    assert.equal(draftCap.status, 429);
    assert.equal(draftCap.json.code, 'TOO_MANY');

    // ---- cancel a draft; an admin can cancel and delete someone else's; deleting frees the bytes
    assert.equal((await joe('POST', `/api/requests/${fifthReq.id}/cancel`)).json.status, 'cancelled');
    assert.equal((await clay('POST', `/api/requests/${id}/cancel`)).json.status, 'cancelled');
    assert.equal((await stored(f1.json.file.id)).n, 3000, 'cancelling keeps the files');
    assert.equal((await clay('DELETE', `/api/requests/${id}`)).status, 200);
    assert.equal((await joe('GET', `/api/requests/${id}`)).status, 404);
    assert.equal((await clay('DELETE', `/api/requests/${id}`)).status, 404);
    for (const f of [f1, f2]) {
      const row = await stored(f.json.file.id);
      assert.equal(row.n, 0, 'the bytes are freed');
      assert.ok(row.deleted_at, 'and the file row is marked deleted');
    }
    assert.equal((await repo.handle.query('select count(*)::int as n from app_settings where setting_key = $1', [`req:${id}`]))[0].n, 0);
  } finally { server.close(); await repo.close(); }
});

test('worker keys, claiming in order, files, heartbeat, cancel and finish', async () => {
  const { repo, server, agent, person, worker, send, stored } = await boot();
  try {
    const joe = await person('Joe');
    const charles = await person('Charles');
    const clay = await person('Clay');

    // ---- keys
    for (const w of [agent(), worker('wpmw_not-a-real-key'), worker('')]) {
      for (const [method, url] of [['GET', '/api/worker/ping'], ['POST', '/api/worker/claim'], ['POST', '/api/worker/requests/x/finish']]) {
        const r = await w(method, url, method === 'POST' ? {} : undefined);
        assert.equal(r.status, 401, url);
        assert.equal(r.json.code, 'WORKER_KEY');
      }
    }
    assert.equal((await joe('POST', '/api/worker/claim', {})).status, 401, 'a signed-in person is not a worker');
    assert.equal((await joe('GET', '/api/admin/worker')).status, 403);
    assert.equal((await joe('POST', '/api/admin/worker/keys', { name: 'Mine' })).status, 403);
    assert.equal((await agent()('GET', '/api/admin/worker')).status, 401);
    assert.deepEqual((await clay('GET', '/api/admin/worker')).json, { keys: [], online: false });
    assert.equal((await clay('POST', '/api/admin/worker/keys', { name: '  ' })).status, 400);
    const k1 = await clay('POST', '/api/admin/worker/keys', { name: 'Office tower' });
    assert.equal(k1.status, 201);
    assert.deepEqual(Object.keys(k1.json).sort(), ['id', 'key', 'name']);
    assert.match(k1.json.key, /^wpmw_[A-Za-z0-9_-]{43}$/);
    const k2 = await clay('POST', '/api/admin/worker/keys', { name: 'Laptop' });
    const k3 = await clay('POST', '/api/admin/worker/keys', { name: 'One too many' });
    assert.equal(k3.status, 400);
    assert.equal(k3.json.code, 'LIMIT');
    const [keysRow] = await repo.handle.query("select setting_value from app_settings where setting_key = 'worker.keys'");
    assert.ok(!keysRow.setting_value.includes(k1.json.key) && !keysRow.setting_value.includes(k1.json.key.slice(5)), 'the key itself is not stored');
    assert.match(JSON.parse(keysRow.setting_value)[0].hash, /^[0-9a-f]{64}$/);
    assert.equal(JSON.parse(keysRow.setting_value)[0].createdBy, 'user-emp-clay');
    const listed = await clay('GET', '/api/admin/worker');
    assert.equal(listed.json.online, false);
    assert.deepEqual(listed.json.keys.map((k) => [k.id, k.name, k.lastSeenAt]), [[k1.json.id, 'Office tower', null], [k2.json.id, 'Laptop', null]]);
    assert.ok(!listed.text.includes('hash') && !listed.text.includes('wpmw_'));

    const w1 = worker(k1.json.key);
    const w2 = worker(k2.json.key);
    const ping = await w1('GET', '/api/worker/ping');
    assert.equal(ping.status, 200);
    assert.equal(ping.json.ok, true);
    assert.equal(ping.json.name, 'Office tower');
    assert.equal(ping.json.queued, 0);
    assert.equal(ping.json.limits.resultFiles, 2);
    const status = (await joe('GET', '/api/requests/status')).json;
    assert.equal(status.online, true, 'a key was used a moment ago');
    assert.ok(Date.parse(status.lastSeenAt) > Date.now() - 5000);
    const seenList = (await clay('GET', '/api/admin/worker')).json;
    assert.equal(seenList.online, true);
    assert.ok(seenList.keys[0].lastSeenAt && !seenList.keys[1].lastSeenAt);
    const [afterPing] = await repo.handle.query("select setting_value from app_settings where setting_key = 'worker.keys'");
    assert.ok(JSON.parse(afterPing.setting_value)[0].lastSeenAt, 'last seen is written back');

    // ---- nothing waits
    const none = await w1('POST', '/api/worker/claim', { worker: 'TOWER', version: '1.0.0' });
    assert.equal(none.status, 204);
    assert.equal(none.text, '');

    // ---- oldest first
    const a = await send(joe, 'alpha');
    const b = await send(charles, 'bravo');
    const draft = (await joe('POST', '/api/requests', { instructions: 'not sent' })).json;
    assert.equal((await w1('GET', '/api/worker/ping')).json.queued, 2);
    const c1 = await w1('POST', '/api/worker/claim', { worker: 'TOWER', version: '1.0.0' });
    assert.equal(c1.status, 200);
    assert.deepEqual(Object.keys(c1.json), ['request']);
    assert.deepEqual(Object.keys(c1.json.request).sort(), ['files', 'id', 'instructions', 'title', 'userName']);
    assert.equal(c1.json.request.id, a.id, 'the one that has waited longest');
    assert.equal(c1.json.request.instructions, 'Do alpha');
    assert.equal(c1.json.request.userName, 'Joe');
    assert.deepEqual(c1.json.request.files.map((f) => [f.name, f.size]), [['alpha.txt', 13]]);
    const running = (await joe('GET', `/api/requests/${a.id}`)).json;
    assert.equal(running.status, 'running');
    assert.equal(running.attempts, 1);
    assert.equal(running.worker, 'TOWER');
    assert.ok(running.startedAt && running.heartbeatAt);
    assert.ok(!('workerKeyId' in running));
    assert.equal((await joe('GET', '/api/requests/status')).json.running, 1);
    assert.equal((await clay('GET', '/api/admin/worker')).json.keys[0].version, '1.0.0');

    // ---- input files: only for the key that is running the request
    const fileA = c1.json.request.files[0];
    const dl = await w1('GET', `/api/worker/requests/${a.id}/files/${fileA.id}`);
    assert.equal(dl.status, 200);
    assert.equal(dl.text, 'file of alpha');
    assert.equal(dl.headers.get('content-type'), 'application/octet-stream');
    assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(dl.headers.get('content-disposition'), 'attachment; filename="alpha.txt"');
    assert.equal((await w1('GET', `/api/worker/requests/${a.id}/files/nope`)).status, 404);
    for (const [method, url, body, opts] of [
      ['GET', `/api/worker/requests/${a.id}/files/${fileA.id}`],
      ['POST', `/api/worker/requests/${a.id}/heartbeat`, { note: 'x' }],
      ['POST', `/api/worker/requests/${a.id}/files?name=r.txt`, undefined, { raw: bytesOf(5) }],
      ['POST', `/api/worker/requests/${a.id}/finish`, { ok: true, answer: 'stolen' }],
    ]) {
      const r = await w2(method, url, body, opts);
      assert.equal(r.status, 409, `another key: ${method} ${url}`);
      assert.equal(r.json.code, 'NOT_YOURS');
    }
    // not for a request that is still waiting, a draft, or one that does not exist
    assert.equal((await w1('GET', `/api/worker/requests/${b.id}/files/${b.files[0].id}`)).status, 409);
    assert.equal((await w1('POST', `/api/worker/requests/${draft.id}/heartbeat`, {})).status, 409);
    assert.equal((await w1('POST', '/api/worker/requests/nope/heartbeat', {})).status, 409);
    assert.equal((await joe('GET', `/api/worker/requests/${a.id}/files/${fileA.id}`)).status, 401);

    // ---- heartbeat, cancel while running, no delete while running
    const hb = await w1('POST', `/api/worker/requests/${a.id}/heartbeat`, { note: `Reading ${'x'.repeat(300)}` });
    assert.deepEqual(hb.json, { cancel: false });
    assert.equal((await joe('GET', `/api/requests/${a.id}`)).json.note.length, 200);
    const busy = await joe('DELETE', `/api/requests/${a.id}`);
    assert.equal(busy.status, 409);
    assert.equal(busy.json.code, 'BUSY');
    const asked = await joe('POST', `/api/requests/${a.id}/cancel`);
    assert.equal(asked.json.status, 'running');
    assert.equal(asked.json.cancelRequested, true);
    assert.deepEqual((await w1('POST', `/api/worker/requests/${a.id}/heartbeat`, { note: 'Stopping' })).json, { cancel: true });
    const stopped = await w1('POST', `/api/worker/requests/${a.id}/finish`, { ok: false, error: 'Stopped' });
    assert.deepEqual(stopped.json, { ok: true, status: 'cancelled' });
    assert.equal((await joe('GET', `/api/requests/${a.id}`)).json.status, 'cancelled');
    assert.equal((await w1('POST', `/api/worker/requests/${a.id}/heartbeat`, {})).status, 409, 'it is over');
    assert.equal((await joe('DELETE', `/api/requests/${a.id}`)).status, 200);

    // ---- the second key takes the next one, returns files and an answer
    const c2 = await w2('POST', '/api/worker/claim', { version: '1.0.1' });
    assert.equal(c2.json.request.id, b.id);
    assert.equal((await charles('GET', `/api/requests/${b.id}`)).json.worker, 'Laptop', 'the key name when the worker gives none');
    const res = (name, buf) => w2('POST', `/api/worker/requests/${b.id}/files?name=${encodeURIComponent(name)}`, undefined, { raw: buf });
    const r1 = await res('out\\Takeoff: summary.xlsx', bytesOf(2000, 'r'));
    assert.equal(r1.status, 201);
    assert.equal(r1.json.file.name, 'Takeoff_ summary.xlsx');
    assert.equal((await res('huge.bin', bytesOf(5000))).status, 413);
    assert.equal((await res('second.bin', bytesOf(3500))).status, 413, '2000 + 3500 is over the 5000 of results allowed');
    const r2 = await res('Takeoff_ summary.xlsx', bytesOf(100));
    assert.equal(r2.json.file.name, 'Takeoff_ summary (2).xlsx');
    const r3 = await res('third.txt', bytesOf(10));
    assert.equal(r3.status, 400);
    assert.equal(r3.json.code, 'LIMIT');
    const fin = await w2('POST', `/api/worker/requests/${b.id}/finish`, { ok: true, answer: 'A'.repeat(80), meta: { model: 'test', turns: 3 } });
    assert.deepEqual(fin.json, { ok: true, status: 'done' });
    const done = (await charles('GET', `/api/requests/${b.id}`)).json;
    assert.equal(done.status, 'done');
    assert.ok(done.answer.startsWith(`${'A'.repeat(50)}\n\n[`), 'a long answer is cut');
    assert.match(done.answer, /was cut here\.\]$/);
    assert.equal(done.error, '');
    assert.deepEqual(done.meta, { model: 'test', turns: 3 });
    assert.ok(done.finishedAt);
    assert.deepEqual(done.results.map((f) => [f.name, f.size]), [['Takeoff_ summary.xlsx', 2000], ['Takeoff_ summary (2).xlsx', 100]]);
    assert.equal((await w2('POST', `/api/worker/requests/${b.id}/finish`, { ok: true, answer: 'again' })).status, 409, 'finished is finished');
    assert.equal((await w2('GET', `/api/worker/requests/${b.id}/files/${b.files[0].id}`)).status, 409);
    // the requester and the admin can download a result; nobody else can
    const result = await charles('GET', `/api/requests/${b.id}/files/${r1.json.file.id}`);
    assert.ok(result.bytes.equals(bytesOf(2000, 'r')));
    assert.match(result.headers.get('content-disposition'), /^attachment; /);
    assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await clay('GET', `/api/requests/${b.id}/files/${r1.json.file.id}`)).status, 200);
    assert.equal((await joe('GET', `/api/requests/${b.id}/files/${r1.json.file.id}`)).status, 404);
    assert.equal((await joe('GET', `/api/files/${r1.json.file.id}`)).status, 404);
    // deleting the request frees its result files too
    assert.equal((await charles('DELETE', `/api/requests/${b.id}`)).status, 200);
    assert.equal((await stored(r1.json.file.id)).n, 0);
    assert.equal((await stored(b.files[0].id)).n, 0);

    // ---- a failure is reported plainly
    const c = await send(charles, 'charlie');
    assert.equal((await w2('POST', '/api/worker/claim', {})).json.request.id, c.id);
    assert.deepEqual((await w2('POST', `/api/worker/requests/${c.id}/finish`, { ok: false, error: 'Claude is not signed in on this computer.' })).json, { ok: true, status: 'failed' });
    const failed = (await charles('GET', `/api/requests/${c.id}`)).json;
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error, 'Claude is not signed in on this computer.');

    // ---- revoke
    assert.equal((await joe('DELETE', `/api/admin/worker/keys/${k2.json.id}`)).status, 403);
    assert.equal((await clay('DELETE', `/api/admin/worker/keys/${k2.json.id}`)).status, 200);
    assert.equal((await clay('DELETE', `/api/admin/worker/keys/${k2.json.id}`)).status, 404);
    const revoked = await w2('GET', '/api/worker/ping');
    assert.equal(revoked.status, 401);
    assert.equal(revoked.json.code, 'WORKER_KEY');
    assert.equal((await w2('POST', '/api/worker/claim', {})).status, 401);
    assert.equal((await w1('GET', '/api/worker/ping')).status, 200, 'the other key still works');
    assert.deepEqual((await clay('GET', '/api/admin/worker')).json.keys.map((k) => k.name), ['Office tower']);
    assert.equal((await clay('POST', '/api/admin/worker/keys', { name: 'Laptop again' })).status, 201, 'room for a new key after the removal');
  } finally { server.close(); await repo.close(); }
});

test('a worker that goes quiet: the request is given out again, and fails after the second time', async () => {
  const { repo, server, person, worker, send, age, stored } = await boot({ ...SMALL, openPerUser: 5, submitsPerDay: 30 });
  try {
    const joe = await person('Joe');
    const clay = await person('Clay');
    const w = worker((await clay('POST', '/api/admin/worker/keys', { name: 'Tower' })).json.key);
    const state = async (id) => (await joe('GET', `/api/requests/${id}`)).json;

    const a = await send(joe, 'alpha');
    assert.equal((await w('POST', '/api/worker/claim', {})).json.request.id, a.id);
    const partial = await w('POST', `/api/worker/requests/${a.id}/files?name=half.txt`, undefined, { raw: bytesOf(10) });
    assert.equal(partial.status, 201);
    await age(a.id, LIMITS.staleMs - 30000);
    assert.equal((await w('POST', '/api/worker/claim', {})).status, 204, 'quiet for less than three minutes: still its own');
    assert.equal((await state(a.id)).attempts, 1);

    await age(a.id);
    const again = await w('POST', '/api/worker/claim', {});
    assert.equal(again.json.request.id, a.id, 'taken back and given out again');
    let now = await state(a.id);
    assert.equal(now.status, 'running');
    assert.equal(now.attempts, 2);
    assert.deepEqual(now.results, [], 'the second try starts clean');
    assert.equal((await stored(partial.json.file.id)).n, 0);

    await age(a.id);
    assert.equal((await w('POST', '/api/worker/claim', {})).status, 204, 'not given out a third time');
    now = await state(a.id);
    assert.equal(now.status, 'failed');
    assert.equal(now.error, STOPPED_TWICE);
    assert.equal(now.error, 'The processing computer stopped twice while working on this.');
    assert.ok(now.finishedAt);
    assert.equal((await w('POST', `/api/worker/requests/${a.id}/finish`, { ok: true, answer: 'late' })).status, 409, 'a late answer from the stopped run is refused');
    assert.equal((await joe('DELETE', `/api/requests/${a.id}`)).status, 200);

    // With the worker switched off for good, a person can still cancel or delete what it left running.
    const b = await send(joe, 'bravo');
    assert.equal((await w('POST', '/api/worker/claim', {})).json.request.id, b.id);
    await age(b.id);
    assert.equal((await joe('POST', `/api/requests/${b.id}/cancel`)).json.status, 'cancelled');
    const c = await send(joe, 'charlie');
    assert.equal((await w('POST', '/api/worker/claim', {})).json.request.id, c.id);
    await age(c.id);
    assert.equal((await joe('DELETE', `/api/requests/${c.id}`)).status, 200);

    // A cancel asked for before the worker went quiet is honoured when the request is taken back.
    const d = await send(joe, 'delta');
    assert.equal((await w('POST', '/api/worker/claim', {})).json.request.id, d.id);
    assert.equal((await joe('POST', `/api/requests/${d.id}/cancel`)).json.cancelRequested, true);
    await age(d.id);
    assert.equal((await w('POST', '/api/worker/claim', {})).status, 204);
    assert.equal((await state(d.id)).status, 'cancelled');
  } finally { server.close(); await repo.close(); }
});

test('two workers asking at the same moment never get the same request', async () => {
  const repo = await freshRepo({ withSeed: false });
  try {
    const store = createRequestsStore(repo);
    const make = async (title) => {
      const doc = await store.create({ userId: `user-${title}`, employeeId: null, userName: title, title, instructions: title });
      await store.submit(doc.id);
      await pause(3);
      return doc.id;
    };
    const one = await make('one');
    const first = await Promise.all([store.claim({ worker: 'a', keyId: 'key-a' }), store.claim({ worker: 'b', keyId: 'key-b' }), store.claim({ worker: 'c', keyId: 'key-c' })]);
    assert.equal(first.filter(Boolean).length, 1, 'one request, one winner');
    assert.equal(first.find(Boolean).id, one);
    assert.equal((await store.get(one)).attempts, 1);

    // The one who loses the race for the oldest moves on to the next.
    const two = await make('two');
    const three = await make('three');
    const next = await Promise.all([store.claim({ worker: 'a', keyId: 'key-a' }), store.claim({ worker: 'b', keyId: 'key-b' })]);
    assert.deepEqual(next.map((d) => d && d.id).sort(), [two, three].sort());
    assert.notEqual(next[0].workerKeyId, next[1].workerKeyId);
    for (const d of next) assert.equal((await store.get(d.id)).workerKeyId, d.workerKeyId);
    assert.equal(await store.claim({ worker: 'a', keyId: 'key-a' }), null);

    // Compare-and-swap: a change made on a stale read is redone on the fresh document, so neither write is lost.
    let runs = 0;
    const out = await store.mutate(one, async (doc) => {
      runs += 1;
      if (runs === 1) await store.mutate(one, (d) => ({ ...d, note: 'written in between' }));
      return { ...doc, title: 'changed' };
    });
    assert.equal(runs, 2);
    assert.equal(out.note, 'written in between');
    assert.equal((await store.get(one)).title, 'changed');
    assert.equal((await store.get(one)).note, 'written in between');

    // Finishing or beating the heart of a request needs the key that holds it.
    await assert.rejects(store.heartbeat(one, 'key-nobody', 'x'), { code: 'NOT_YOURS', status: 409 });
    const holder = (await store.get(one)).workerKeyId;
    assert.equal((await store.finish(one, holder, { ok: true, answer: 'ok' })).status, 'done');
    await assert.rejects(store.finish(one, holder, { ok: true, answer: 'twice' }), { code: 'NOT_YOURS' });
    await assert.rejects(store.remove(two), { code: 'BUSY', status: 409 });
  } finally { await repo.close(); }
});

test('file names are cut between characters, and a damaged name still downloads', async () => {
  const smile = '\u{1F600}'; // one character, two UTF-16 units
  const half = '\ud83d'; // the first unit alone: not a character
  const cut = cleanName(`${'x'.repeat(199)}${smile}.pdf`);
  assert.equal(cut, 'x'.repeat(199), 'the cut falls before the character, not through it');
  assert.doesNotThrow(() => encodeURIComponent(cut));
  assert.equal(cleanName(`${'x'.repeat(198)}${smile}.pdf`), `${'x'.repeat(198)}${smile}`);
  assert.equal(cleanName(`plan ${smile}.pdf`), `plan ${smile}.pdf`, 'a whole character is kept');
  assert.equal(cleanName(`a${half}b\udc00.txt`), 'ab.txt', 'halves of characters are dropped');
  assert.equal(cleanName(half), 'file');
  const long = `${'y'.repeat(189)}${smile}zzzzz.pdf`;
  assert.equal(long.length, 200);
  const second = uniqueName(long, [long]);
  assert.ok(second.length <= 200 && second.endsWith(' (2).pdf'));
  assert.doesNotThrow(() => encodeURIComponent(second));
  assert.equal(attachment(`bad${half}.pdf`), 'attachment; filename="bad_.pdf"', 'a name that cannot be encoded goes out under its plain form');
  assert.equal(contentDisposition('plan.pdf', 'inline'), 'inline; filename="plan.pdf"');
  assert.equal(contentDisposition('a"b\\c.png', 'anything-else'), 'attachment; filename="a_b_c.png"; filename*=UTF-8\'\'a%22b%5Cc.png');

  const { repo, server, person } = await boot();
  try {
    const joe = await person('Joe');
    const id = (await joe('POST', '/api/requests', { instructions: 'Names' })).json.id;
    const up = (name) => joe('POST', `/api/requests/${id}/files`, undefined, { raw: bytesOf(20), headers: { 'x-file-name': encodeURIComponent(name) } });
    const f1 = await up(`${'x'.repeat(199)}${smile}.pdf`);
    assert.equal(f1.status, 201);
    assert.equal(f1.json.file.name, 'x'.repeat(199));
    const got1 = await joe('GET', `/api/requests/${id}/files/${f1.json.file.id}`);
    assert.equal(got1.status, 200, 'the download works');
    assert.equal(got1.headers.get('content-disposition'), `attachment; filename="${'x'.repeat(199)}"`);
    const f2 = await up(`site ${smile}.pdf`);
    const got2 = await joe('GET', `/api/requests/${id}/files/${f2.json.file.id}`);
    assert.equal(got2.status, 200);
    assert.equal(got2.headers.get('content-disposition'), 'attachment; filename="site __.pdf"; filename*=UTF-8\'\'site%20%F0%9F%98%80.pdf');

    // A record written before names were cut properly: half a character at the end of the name.
    const key = `req:${id}`;
    const [row] = await repo.handle.query('select setting_value from app_settings where setting_key = $1', [key]);
    const doc = JSON.parse(row.setting_value);
    doc.files[1].name = `old${half}.pdf`;
    await repo.handle.query('update app_settings set setting_value = $2 where setting_key = $1', [key, JSON.stringify(doc)]);
    assert.equal((await joe('GET', `/api/requests/${id}`)).status, 200);
    const got3 = await joe('GET', `/api/requests/${id}/files/${f2.json.file.id}`);
    assert.equal(got3.status, 200, 'it used to answer 500 for every download');
    assert.equal(got3.headers.get('content-disposition'), 'attachment; filename="old_.pdf"');
    assert.ok(got3.bytes.equals(bytesOf(20)));
  } finally { server.close(); await repo.close(); }
});

test('cancelling a draft removes it, and one person can only keep, store and start so much', async () => {
  assert.equal(LIMITS.requestsPerUser, 200);
  assert.equal(LIMITS.userBytes, 600 * MB);
  assert.equal(LIMITS.draftsPerDay, 60);
  const { repo, server, person, worker, stored } = await boot({
    ...SMALL, draftsPerUser: 3, requestsPerUser: 4, userBytes: 5000, draftsPerDay: 7, openPerUser: 5, submitsPerDay: 30,
  });
  try {
    const joe = await person('Joe');
    const charles = await person('Charles');
    const clay = await person('Clay');
    const create = (who, text) => who('POST', '/api/requests', { instructions: text });
    const up = (who, rid, name, n) => who('POST', `/api/requests/${rid}/files?name=${name}`, undefined, { raw: bytesOf(n) });
    const tooMany = (r, words) => {
      assert.equal(r.status, 429, JSON.stringify(r.json));
      assert.equal(r.json.code, 'TOO_MANY');
      assert.match(r.json.message, words);
    };

    // ---- cancelling a draft deletes it and frees its files
    const d = (await create(joe, 'd')).json;
    const d1 = (await up(joe, d.id, 'one.txt', 1000)).json.file;
    const d2 = (await up(joe, d.id, 'two.txt', 1000)).json.file;
    const gone = await joe('POST', `/api/requests/${d.id}/cancel`);
    assert.equal(gone.status, 200);
    assert.equal(gone.json.status, 'cancelled');
    assert.equal(gone.json.deleted, true);
    assert.deepEqual(gone.json.files, []);
    assert.ok(!('workerKeyId' in gone.json));
    assert.equal((await joe('GET', `/api/requests/${d.id}`)).status, 404);
    assert.deepEqual((await joe('GET', '/api/requests')).json, []);
    assert.equal((await repo.handle.query('select count(*)::int as n from app_settings where setting_key = $1', [`req:${d.id}`]))[0].n, 0);
    for (const f of [d1, d2]) {
      const row = await stored(f.id);
      assert.equal(row.n, 0, 'the bytes are freed');
      assert.ok(row.deleted_at);
    }
    assert.equal((await joe('POST', `/api/requests/${d.id}/cancel`)).status, 404, 'it is gone');

    // ---- storage: all of one person's requests together (5000 bytes in this test, 600 MB for real)
    const a = (await create(joe, 'a')).json;
    const b = (await create(joe, 'b')).json;
    assert.equal((await up(joe, a.id, 'a.bin', 3000)).status, 201);
    assert.equal((await up(joe, b.id, 'b1.bin', 1500)).status, 201);
    tooMany(await up(joe, b.id, 'b2.bin', 600), /Delete old requests/);
    assert.equal((await repo.handle.query('select count(*)::int as n from stored_files where object_key = $1 and octet_length(bytes) > 0', [`req:${b.id}`]))[0].n, 1, 'the refused file left no bytes behind');
    assert.equal((await up(joe, b.id, 'b2.bin', 500)).status, 201, 'up to the allowance exactly');
    tooMany(await up(joe, b.id, 'b3.bin', 1), /Delete old requests/);
    tooMany(await joe('POST', `/api/requests/${b.id}/submit`), /Delete old requests/);
    assert.equal((await joe('GET', `/api/requests/${b.id}`)).json.status, 'draft');
    const his = (await create(charles, 'his')).json;
    assert.equal((await up(charles, his.id, 'c.bin', 3000)).status, 201, 'the allowance is per person');
    assert.equal((await joe('DELETE', `/api/requests/${a.id}`)).status, 200);
    assert.equal((await joe('POST', `/api/requests/${b.id}/submit`)).status, 200, 'room again after deleting');
    // Uploads sent side by side cannot each take the same last bit of room.
    const c = (await create(joe, 'c')).json;
    const side = await Promise.all([up(joe, c.id, 's1.bin', 2000), up(joe, c.id, 's2.bin', 2000)]);
    assert.deepEqual(side.map((r) => r.status).sort(), [201, 429], '2000 held, 3000 free: only one of two 2000s fits');
    assert.equal((await up(joe, c.id, 's3.bin', 1000)).status, 201, 'now exactly full');

    // What the processing computer sends back counts too, and is not kept when the person is full.
    const { key } = (await clay('POST', '/api/admin/worker/keys', { name: 'pc' })).json;
    const w = worker(key);
    const claimed = await w('POST', '/api/worker/claim', { worker: 'pc', version: '1' });
    assert.equal(claimed.json.request.id, b.id);
    const result = await w('POST', `/api/worker/requests/${b.id}/files?name=out.txt`, undefined, { raw: bytesOf(100) });
    tooMany(result, /not kept/);
    assert.equal((await w('POST', `/api/worker/requests/${b.id}/finish`, { ok: true, answer: 'Done.' })).status, 200);
    assert.deepEqual((await joe('GET', `/api/requests/${b.id}`)).json.results, []);

    // ---- how many requests one person keeps (4 here, 200 for real); joe has b (done) and c (a draft)
    const e = await create(joe, 'e');
    const f = await create(joe, 'f');
    assert.equal(e.status, 201);
    assert.equal(f.status, 201);
    tooMany(await create(joe, 'one too many'), /4 requests on file.*Delete old ones/);
    assert.equal((await joe('DELETE', `/api/requests/${e.json.id}`)).status, 200);
    const g = await create(joe, 'g');
    assert.equal(g.status, 201, 'room again after deleting one; the refused try did not use up a start');

    // ---- how many one person starts in a day (7 here, 60 for real): d, a, b, c, e, f and g make seven
    assert.equal((await joe('DELETE', `/api/requests/${g.json.id}`)).status, 200);
    assert.equal((await joe('POST', `/api/requests/${f.json.id}/cancel`)).json.deleted, true);
    tooMany(await create(joe, 'the eighth today'), /started 7 requests in the last 24 hours.*Wait/);
    assert.equal((await create(charles, 'his second')).status, 201, 'per person');
    assert.equal((await joe('GET', '/api/requests')).json.length, 2);
  } finally { server.close(); await repo.close(); }
});

test('the worker\'s JSON is read only after its key is checked, and may be as long as an answer', async () => {
  const { repo, server, person, worker, send } = await boot({ ...SMALL, answerChars: LIMITS.answerChars });
  try {
    const joe = await person('Joe');
    const clay = await person('Clay');
    const { key } = (await clay('POST', '/api/admin/worker/keys', { name: 'pc' })).json;
    const req = await send(joe, 'long');
    const stranger = await worker('wpmw_not-a-real-key')('POST', '/api/worker/claim', { worker: 'x', padding: 'x'.repeat(300000) });
    assert.equal(stranger.status, 401);
    assert.equal(stranger.json.code, 'WORKER_KEY');
    const w = worker(key);
    assert.equal((await w('POST', '/api/worker/claim', { worker: 'pc', version: '1.2.3' })).json.request.id, req.id);
    assert.deepEqual((await w('POST', `/api/worker/requests/${req.id}/heartbeat`, { note: 'Reading' })).json, { cancel: false });
    const huge = await w('POST', `/api/worker/requests/${req.id}/finish`, { ok: true, answer: 'z'.repeat(5 * MB) });
    assert.equal(huge.status, 413);
    assert.equal(huge.json.code, 'TOO_BIG');
    const answer = 'An answer. '.repeat(30000); // 330,000 characters: far over what a stranger may send
    const done = await w('POST', `/api/worker/requests/${req.id}/finish`, { ok: true, answer });
    assert.deepEqual(done.json, { ok: true, status: 'done' });
    assert.equal((await joe('GET', `/api/requests/${req.id}`)).json.answer, answer);
    assert.equal((await clay('GET', '/api/admin/worker')).json.keys[0].version, '1.2.3');
  } finally { server.close(); await repo.close(); }
});

test('stored files come back as plain downloads unless they are a PDF or a picture', async () => {
  const { repo, server, person } = await boot();
  try {
    const zach = await person('Zach');
    const page = '<html><script>fetch("/api/account")</script></html>';
    const put = async (filename, mime, text = page) => {
      const made = await zach('POST', '/api/files', { filename, mime, base64: Buffer.from(text).toString('base64') });
      assert.equal(made.status, 201, JSON.stringify(made.json));
      const got = await zach('GET', `/api/files/${made.json.id}`);
      assert.equal(got.status, 200);
      assert.equal(got.text, text);
      assert.equal(got.headers.get('x-content-type-options'), 'nosniff', filename);
      return { id: made.json.id, type: got.headers.get('content-type'), disposition: got.headers.get('content-disposition'), headers: got.headers };
    };
    const download = (r, name) => {
      assert.equal(r.type, 'application/octet-stream', name);
      assert.equal(r.disposition, `attachment; filename="${name}"`);
    };
    // Whatever type the uploader claims, a page or a drawing with script in it is never shown in the site.
    download(await put('evil.html', 'text/html'), 'evil.html');
    download(await put('evil.svg', 'image/svg+xml'), 'evil.svg');
    download(await put('evil.xhtml', 'application/xhtml+xml'), 'evil.xhtml');
    download(await put('evil.htm', 'text/html; charset=utf-8'), 'evil.htm');
    download(await put('notes.txt', 'text/plain', 'hello'), 'notes.txt');
    download(await put('no-type.bin', undefined), 'no-type.bin');
    // The name is cleaned when it is stored: no folders, nothing that could break out of the header.
    const sneaky = await put('..\\..\\Start Menu\\evil<1>.html', 'text/html');
    download(sneaky, 'evil_1_.html');
    assert.equal((await repo.handle.query('select filename, mime from stored_files where id = $1', [sneaky.id]))[0].filename, 'evil_1_.html');
    const split = await put('a"\r\nSet-Cookie: x=1\r\n.txt', 'text/plain', 'x');
    download(split, 'a___Set-Cookie_ x=1__.txt');
    assert.equal(split.headers.get('set-cookie'), null);
    // A PDF or a picture may open in the page, under exactly those three types.
    const pdf = await put('plan.pdf', 'application/pdf', '%PDF-1.4');
    assert.equal(pdf.type, 'application/pdf');
    assert.equal(pdf.disposition, 'inline; filename="plan.pdf"');
    assert.equal((await put('aerial.png', 'image/png', 'png')).type, 'image/png');
    const jpg = await put('caf\u00e9 photo.jpg', 'IMAGE/JPEG', 'jpg');
    assert.equal(jpg.type, 'image/jpeg');
    assert.equal(jpg.disposition, 'inline; filename="caf_ photo.jpg"; filename*=UTF-8\'\'caf%C3%A9%20photo.jpg');
    // A file stored before any of this, with a type and a name taken as they came.
    const old = await repo.storeFile({ filename: 'old "page".html', mime: 'text/html', bytes: Buffer.from(page) });
    const got = await zach('GET', `/api/files/${old.id}`);
    assert.equal(got.headers.get('content-type'), 'application/octet-stream');
    assert.equal(got.headers.get('content-disposition'), 'attachment; filename="old _page_.html"; filename*=UTF-8\'\'old%20%22page%22.html');
    assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
    for (const bad of [{ mime: 'text/plain', base64: 'eA==' }, { filename: { toString: 1 }, base64: 'eA==' }, { filename: 'x.txt' }]) {
      assert.equal((await zach('POST', '/api/files', bad)).status, 400);
    }
  } finally { server.close(); await repo.close(); }
});
