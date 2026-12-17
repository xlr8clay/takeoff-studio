'use strict';
// Fix all clashes: the CLASHFIX block in index.html (between CLASHFIX-LIB-BEGIN and CLASHFIX-LIB-END) on synthetic crossings and on real job files,
// plus the page wiring. Real jobs go through the page's own closePipeGaps first, so the tests see the geometry the studio shows.
// The block runs as the ENGX tests run it (new Function in this realm): in a vm context every global (Math, Map, typed arrays) goes through the
// context's interceptors and the Unicorn plan takes about 3x longer, past the 5 s limit; the block itself uses no page globals either way.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const lib = html.slice(html.indexOf('// CLASHFIX-LIB-BEGIN'), html.indexOf('// CLASHFIX-LIB-END'));
const cpg = html.slice(html.indexOf('  function closePipeGaps(U, cell)'), html.indexOf('  function jobFromExport(D)')).trim();
const ctx = {}; new Function('globalThis', 'window', lib)(ctx, undefined); ctx.closePipeGaps = new Function('return (' + cpg + ');')();
Object.assign(ctx, new Function(`
function makeJob(text, fgB, egB, regB) {   // the page's ground: fgAt (nearest cell, as the clash list) and groundAt (bilinear, FG then EG)
  const D = JSON.parse(text), J = { nx: D.nx, ny: D.ny, zbase: D.zbase, context3d: !!D.context3d, fg: new Int16Array(fgB.length), eg: new Int16Array(egB.length), reg: new Uint8Array(regB.length) };
  J.fg.set(fgB); J.eg.set(egB); J.reg.set(regB);
  const fgAt = (x, y) => { const c = Math.round(x), r = Math.round(y); if (c < 0 || r < 0 || c >= J.nx || r >= J.ny) return NaN; const k = r * J.nx + c; return J.reg[k] === 255 ? NaN : J.zbase + J.fg[k] / 100; };
  const groundAt = (g, x, y, lim) => { const c = Math.round(x), q = Math.round(y), ok = (k) => J.reg[k] !== 255 || (J.context3d && !lim); if (!(c >= 0 && q >= 0 && c < J.nx && q < J.ny) || !ok(q * J.nx + c)) return NaN;
    const c0 = Math.max(0, Math.min(J.nx - 2, Math.floor(x))), r0 = Math.max(0, Math.min(J.ny - 2, Math.floor(y))), u = Math.min(1, Math.max(0, x - c0)), v = Math.min(1, Math.max(0, y - r0)), k = r0 * J.nx + c0, n = [k, k + 1, k + J.nx, k + J.nx + 1];
    if (!n.every(ok)) return J.zbase + g[q * J.nx + c] / 100; return J.zbase + ((g[n[0]] * (1 - u) + g[n[1]] * u) * (1 - v) + (g[n[2]] * (1 - u) + g[n[3]] * u) * v) / 100; };
  const ground = (x, y) => { const f = groundAt(J.fg, x, y, true); return isFinite(f) ? f : groundAt(J.eg, x, y, false); };
  return { D, fgAt, ground };
}
function copyU(U) { return { pipes: U.pipes.map(p => Object.assign({}, p)), structs: U.structs || [] }; }
return { makeJob, copyU };`)());
const CF = ctx.CLASHFIX;
const b64 = (s, T) => { const B = Buffer.from(s || '', 'base64'); const u = new Uint8Array(B.length); u.set(B); return new T(u.buffer); };
const JOBS = {};
function job(name) {   // the raw job (for parity) and the base the studio fixes (after closePipeGaps)
  if (JOBS[name]) return JOBS[name];
  const text = fs.readFileSync(path.join(ROOT, name + '.json'), 'utf8'), raw = JSON.parse(text);
  const K = ctx.makeJob(text, b64(raw.fg, Int16Array), b64(raw.eg, Int16Array), b64(raw.reg, Uint8Array)), util0 = JSON.stringify(K.D.utilities || null);
  const base = ctx.closePipeGaps(JSON.parse(text).util3d, K.D.cell);
  return (JOBS[name] = { K, base: { pipes: base.pipes, structs: base.structs || [] }, util0, cell: K.D.cell, text });
}

// ---------------------------------------------------------------- synthetic crossings: cell 1 ft, ground 110
const line = (x0, y0, x1, y1, z0, z1, n) => { const p = []; for (let i = 0; i <= n; i++) p.push([x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, z0 + (z1 - z0) * i / n]); return p; };
const O = (over) => Object.assign({ cell: 1, minClr: 1, ground: () => 110, fgAt: () => 110, C: { wcover: 2, sewerCover: 3 } }, over || {});
function run(U, over) {
  const base = JSON.parse(JSON.stringify(U)), snap = JSON.stringify(base), o = O(over);
  const r = CF.plan(base, o), V = ctx.copyU(base), a = CF.apply(V, base, r.moves, o);
  assert.equal(JSON.stringify(base), snap, 'plan and apply never write the base');
  return { base, r, V, a, o, after: CF.find(V, o).rows };
}
const zOn = (p, x, y) => {   // z of a polyline at the point nearest (x, y)
  let best = null; for (let k = 0; k + 1 < p.length; k++) { const a = p[k], b = p[k + 1], vx = b[0] - a[0], vy = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (y - a[1]) * vy) / Math.max(1e-12, vx * vx + vy * vy))), d = Math.hypot(a[0] + t * vx - x, a[1] + t * vy - y);
    if (!best || d < best.d) best = { d, z: a[2] + t * (b[2] - a[2]) }; } return best.z; };
function xyKept(V, base) {   // every base vertex is still there, in order, at the same x,y; added vertices lie on the base line
  V.pipes.forEach((pp, i) => { const B = base.pipes[i].p; let k = 0; for (const q of pp.p) { if (k < B.length && q[0] === B[k][0] && q[1] === B[k][1]) { k++; continue; }
    const a = B[k - 1], b = B[k]; assert.ok(a && b, `pipe ${i}: extra vertex outside the base line`); const cr = (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]); assert.ok(Math.abs(cr) < 1e-6, `pipe ${i}: added vertex off the plan line`); }
    assert.equal(k, B.length, `pipe ${i}: base vertices kept`); });
}
const W = (run, d, p, extra) => Object.assign({ sys: 'water', d, run, how: 'plan', p }, extra || {});

test('T1 water under a storm line: one offset under, storm kept, standard bends, slopes within 45 deg', () => {
  const { r, V, base, a, after } = run({ pipes: [W('Domestic 8 in', 8, line(0, 50, 100, 50, 100, 100, 4)), { sys: 'storm', d: 24, run: 'Storm 24', p: line(50, 0, 50, 100, 100, 100, 2) }] });
  assert.equal(r.moves.length, 1); const m = r.moves[0];
  assert.equal(m.dir, 'under'); assert.ok([11.25, 22.5, 45].includes(m.deg)); assert.equal(r.cant.length, 0);
  assert.deepEqual(V.pipes[1].p, base.pipes[1].p); assert.equal(V.pipes[1].p, base.pipes[1].p, 'storm array not even replaced');
  assert.ok(m.clr1 >= 1 - 1e-6); assert.equal(after.length, 0, 'no row left');
  assert.equal(a.inserted, 4); assert.equal(V.pipes[0].cf.bends.length, 4); xyKept(V, base);
  const p = V.pipes[0].p; for (let k = 0; k + 1 < p.length; k++) { const L = Math.hypot(p[k + 1][0] - p[k][0], p[k + 1][1] - p[k][1]); assert.ok(Math.abs(p[k + 1][2] - p[k][2]) / L <= 1.0001, 'slope'); }
  assert.ok(V.pipes[0].cf.segs instanceof Set && V.pipes[0].cf.moves[0] === m.id);
});

test('T2 a small offset gets a ramp no shorter than two fittings, at 22.5 deg or flatter', () => {
  const { r, after } = run({ pipes: [W('Domestic 12 in', 12, line(0, 50, 100, 50, 100, 100, 4)), { sys: 'storm', d: 12, run: 'Storm 12', p: line(50, 0, 50, 100, 98.3, 98.3, 2) }] });
  assert.equal(r.moves.length, 1); const m = r.moves[0];
  assert.ok(Math.abs(m.dz) <= 0.35, 'about 0.3 ft'); assert.ok(m.b >= CF.LFIT - 1e-9); assert.ok(m.deg <= 22.5); assert.equal(after.length, 0);
});

test('T3 over is held by cover, so under; a duct bank under the storm is cleared too, and a vault in the way leaves a reasoned cant', () => {
  const water = W('Domestic 8 in', 8, line(0, 50, 100, 50, 100, 100, 4)), storm = { sys: 'storm', d: 24, run: 'Storm 24', p: line(50, 0, 50, 100, 100, 100, 2) };
  // (a) over leaves under 2 ft of cover at ground 103: the water goes under the storm; the bank 2 ft below the storm becomes a second constraint (spec C.d) and is cleared as well
  const bank = { sys: 'elec', shape: 'bank', d: 20.1, w: 2.3, h: 1.68, run: 'E-1', p: line(53, 0, 53, 100, 97.2, 97.2, 2) };
  const A = run({ pipes: [water, storm, bank] }, { ground: () => 103 });
  assert.equal(A.r.moves.length, 1); assert.equal(A.r.moves[0].dir, 'under');
  assert.deepEqual(A.V.pipes[2].p, A.base.pipes[2].p, 'bank never moves');
  assert.equal(A.after.filter(x => x.pa === 0 || x.pb === 0).length, 0, 'water clear of the storm and the bank');
  // (b) the same with an electrical vault 5 ft along the water, shallow enough to clear the water as drawn: under now hits it, over has no cover
  const B = run({ pipes: [water, storm], structs: [{ sys: 'elec', x: 55, y: 50, top: 99.6, bot: 95, shape: 'box', w: 4 }] }, { ground: () => 103 });
  assert.equal(B.r.moves.length, 0); assert.equal(B.r.cant.length, 1);
  assert.match(B.r.cant[0].why, /cover/); assert.match(B.r.cant[0].why, /structure/);
  assert.deepEqual(B.V.pipes[0].p, B.base.pipes[0].p);
});

test('T4 a duct bank never moves; the flat uses its width and the clear is met', () => {
  const { r, V, base, after } = run({ pipes: [W('Domestic 8 in', 8, line(0, 50, 100, 50, 100, 100, 4)), { sys: 'elec', shape: 'bank', d: 20.1, w: 2.3, h: 1.68, run: 'E-1', p: line(50, 0, 50, 100, 100, 100, 2) }] });
  assert.deepEqual(V.pipes[1].p, base.pipes[1].p); assert.equal(r.moves.length, 1);
  const m = r.moves[0]; assert.ok(Math.abs(m.a - ((2.3 / 2 + 8 / 24) / 1 + 1 + CF.LFIT)) < 0.01, `a ${m.a} from the bank width`);
  assert.ok(m.clr1 >= 1 - 1e-6); assert.equal(after.length, 0);
});

test('T5 water and sewer: force main goes under, water raised to 2 ft over, no cover means special construction, a hard clash may go under', () => {
  const A = run({ pipes: [W('Domestic 12 in', 12, line(0, 50, 100, 50, 100, 100, 4)), { sys: 'sewer', d: 4, run: 'Forcemain Line A', p: line(50, 0, 50, 100, 100, 100, 2) }] });
  assert.equal(A.r.moves.length, 1); assert.equal(A.r.moves[0].pi, 1, 'the force main moves'); assert.equal(A.r.moves[0].dir, 'under');
  assert.ok(zOn(A.V.pipes[0].p, 50, 50) - 0.5 - (zOn(A.V.pipes[1].p, 50, 50) + 4 / 24) >= 2 - 1e-6, 'water 2 ft over the force main');
  const sewer = { sys: 'sewer', d: 8, run: 'SS 8', p: line(50, 0, 50, 100, 98.1, 98.1, 2) }, water = W('Domestic 8', 8, line(0, 50, 100, 50, 100, 100, 4));
  const B = run({ pipes: [water, sewer] });
  assert.equal(B.r.moves.length, 1); assert.equal(B.r.moves[0].dir, 'over'); assert.ok(B.r.moves[0].clr1 >= 2 - 1e-6); assert.equal(B.after.length, 0);
  const C = run({ pipes: [water, sewer] }, { ground: () => 103 });
  assert.equal(C.r.moves.length, 0); assert.match(C.r.cant[0].why, /290\.44\(e\)\(4\)\(B\)/); assert.deepEqual(C.V.pipes[0].p, C.base.pipes[0].p);
  const D = run({ pipes: [water, Object.assign({}, sewer, { p: line(50, 0, 50, 100, 99.8, 99.8, 2) })] }, { ground: () => 103 });
  assert.equal(D.r.moves.length, 1); assert.equal(D.r.moves[0].dir, 'under'); assert.ok(D.r.moves[0].clr1 >= 1 - 1e-6);
  assert.ok(D.r.moves[0].notes.some(n => /290\.44\(e\)\(4\)\(B\)\(iii\)/.test(n)), 'special construction note');
});

test('T6 tees and leads are carried with the main; a tee in a ramp pushes the flat past it', () => {
  const main = W('Domestic 8', 8, line(0, 50, 100, 50, 100, 100, 4)), storm = { sys: 'storm', d: 24, run: 'Storm 24', p: line(50, 0, 50, 100, 100, 100, 2) };
  const A = run({ pipes: [main, storm, W('Domestic 6 lead', 6, line(55, 50, 55, 80, 100, 100, 2)), W('Fire 6 lead', 6, line(46, 51.2, 46, 30, 100, 100, 2))] });
  assert.equal(A.r.moves.length, 1); assert.equal(A.r.moves[0].leads, 2);
  assert.ok(Math.abs(A.V.pipes[2].p[0][2] - zOn(A.V.pipes[0].p, 55, 50)) <= 0.05, 'tee lead stays on the main');
  assert.ok(Math.abs(A.V.pipes[3].p[0][2] - zOn(A.V.pipes[0].p, 46, 50)) <= 0.05, 'lead stopping 1.2 ft off the main is carried');
  const B = run({ pipes: [main, storm, W('Domestic 6 lead', 6, line(55.5, 50, 55.5, 80, 100, 100, 2))] });
  const m = B.r.moves[0]; assert.ok(m.a >= 5.5, `flat ${m.a} reaches past the tee at 5.5 ft`);
  assert.ok(Math.abs(B.V.pipes[2].p[0][2] - (100 + m.dz)) < 1e-6, 'the tee sits on the flat');
});

test('T7 same-level crossings of one pressure system are fittings; an offset never drives one water line into another', () => {
  const gas = { pipes: [{ sys: 'process', d: 4, run: 'Gas 4 in', p: line(0, 50, 100, 50, 100, 100, 4) }, { sys: 'process', d: 4, run: 'Gas 4 in B', p: line(50, 0, 50, 100, 100.01, 100.01, 2) }] };
  const G = run(gas); assert.equal(CF.find(G.base, G.o).rows.length, 0); assert.equal(G.r.moves.length, 0);
  assert.equal(CF.find(G.base, Object.assign({ legacy: true }, G.o)).rows.length, 1, 'the old check reported it');
  const W2 = run({ pipes: [W('Fire 8', 8, line(0, 50, 100, 50, 100, 100, 4)), { sys: 'storm', d: 24, run: 'Storm 24', p: line(50, 0, 50, 100, 100, 100, 2) }, W('Domestic 8', 8, line(47, 0, 47, 100, 97.6, 97.6, 2))] });
  assert.equal(W2.r.moves.length, 1);
  const fz = zOn(W2.V.pipes[0].p, 47, 50), dz = zOn(W2.V.pipes[2].p, 47, 50); assert.ok(Math.abs(fz - dz) - 8 / 12 >= 1 - 1e-6, `water/water clear ${Math.abs(fz - dz) - 8 / 12}`);
});

test('T8 what cannot move: two gravity lines, gravity and bank, a structure, an existing line, lines running together', () => {
  const { r, V, base } = run({ pipes: [
    { sys: 'storm', d: 24, run: 'S1', p: line(0, 50, 100, 50, 100, 100, 2) }, { sys: 'sewer', d: 8, run: 'SS', p: line(50, 0, 50, 60, 100, 100, 2) },
    { sys: 'elec', shape: 'bank', d: 24, w: 3, h: 2, run: 'bank', p: line(0, 30, 100, 30, 100, 100, 2) },
    W('W existing', 8, line(20, 0, 20, 60, 100, 100, 2), { existing: true }),
    W('W par', 8, line(0, 70, 100, 75, 100, 100, 2)), { sys: 'storm', d: 8, run: 'S2', p: line(0, 74, 100, 69, 100, 100, 2) },
    W('W mh', 8, line(80, 90, 100, 90, 100, 100, 2))],
  structs: [{ sys: 'storm', x: 90, y: 90, top: 105, bot: 95, shape: 'round', w: 4 }] });
  assert.equal(r.moves.length, 0);
  V.pipes.forEach((pp, i) => assert.equal(pp.p, base.pipes[i].p, `pipe ${i} kept`));
  const why = r.cant.map(c => c.why).join(' | ');
  for (const re of [/two gravity lines/, /gravity line and duct bank/, /through a structure/, /existing utility/, /run together/]) assert.match(why, re);
  assert.ok(r.cant.every(c => c.why && c.why.length > 5));
});

// ---------------------------------------------------------------- parity with the page's clash list as it was (index.html 3ee433a), raw job files, min clear 1 ft
// Re-measured 2026-12-17 on the current job files (AUS02 is rev 8 now: 11 rows, not the 49 of the earlier model). The hash is FNV-1a over st|kind|what|note|x|y|z|clr|cover.
const PARITY = { aus02: [11, '783c8970'], lytle_project1: [39, '7b171b9a'], unicorn: [270, '4a449d6f'], tesla_dc: [55, 'f0531aaa'], thomas: [10, '3201028f'], carrizo_1c: [0, '811c9dc5'] };
const fnv = (s) => { let h = 0x811c9dc5 >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16); };
const sig = (r) => [r.st, r.kind, r.what, r.note, r.x.toFixed(3), r.y.toFixed(3), r.z.toFixed(3), r.clr.toFixed(3), r.cover == null ? '' : r.cover.toFixed(3)].join('|');
test('T9 the library clash list matches the page list it replaced; only same-level pressure crossings drop', () => {
  for (const [name, [n, h]] of Object.entries(PARITY)) {
    const { K, text } = job(name), U = JSON.parse(text).util3d, o = { cell: K.D.cell, minClr: 1, fgAt: K.fgAt };
    const L = CF.find(U, Object.assign({ legacy: true }, o)).rows, N = CF.find(U, o).rows;
    assert.equal(L.length, n, `${name} legacy rows`); assert.equal(fnv(L.map(sig).join('\n')), h, `${name} rows unchanged`);
    const keep = new Set(N.map(sig)), gone = L.filter(r => !keep.has(sig(r)));
    assert.equal(gone.length, L.length - N.length, name);
    gone.forEach(r => { assert.match(r.what, /^Process .* over Process /, name); assert.ok(Math.abs(r.za - r.zb) <= 0.25, name); });
    if (name !== 'unicorn') assert.equal(N.length, L.length, `${name} has no same-level pressure crossings`);
  }
});

test('T10 re-pressing is idempotent; no moves gives the base back; a skipped crossing is left alone', () => {
  const U = { pipes: [W('Domestic 8', 8, line(0, 50, 100, 50, 100, 100, 4)), { sys: 'storm', d: 24, run: 'Storm 24', p: line(50, 0, 50, 100, 100, 100, 2) }, { sys: 'storm', d: 18, run: 'Storm 18', p: line(20, 0, 20, 100, 100, 100, 2) }] };
  const A = run(U), B = run(U); assert.deepEqual(JSON.parse(JSON.stringify(B.r)), JSON.parse(JSON.stringify(A.r)));
  const V2 = ctx.copyU(A.base); CF.apply(V2, A.base, A.r.moves, A.o); assert.equal(JSON.stringify(V2.pipes.map(p => p.p)), JSON.stringify(A.V.pipes.map(p => p.p)));
  const V0 = ctx.copyU(A.base); CF.apply(V0, A.base, [], A.o); assert.deepEqual(JSON.parse(JSON.stringify(V0.pipes)), JSON.parse(JSON.stringify(A.base.pipes)));
  assert.equal(A.r.moves.length, 2); const skip = A.r.moves[0].keys;
  const S = CF.plan(A.base, Object.assign({}, A.o, { skip })); assert.equal(S.moves.length, 1); assert.equal(S.moves[0].with.what, A.r.moves[1].with.what);
  for (const name of ['aus02', 'lytle_project1']) { const { base, K, cell } = job(name), o = { cell, minClr: 1, fgAt: K.fgAt, ground: K.ground, C: { wcover: 2, sewerCover: 3 } };
    assert.equal(JSON.stringify(CF.plan(base, o)), JSON.stringify(CF.plan(base, o)), `${name} plan is deterministic`); }
});

// ---------------------------------------------------------------- real jobs: before and after, clearance, cover, tees, joints, idempotence, time
const RESULTS = {};
const near3 = (rows, cant, cell) => rows.filter(row => !cant.some(c => Math.hypot(c.x - row.x, c.y - row.y) * cell <= 3));
for (const name of ['aus02', 'lytle_project1', 'unicorn', 'tesla_dc', 'thomas', 'carrizo_1c']) {
  test(`T11 ${name}: fix all clashes on the real job`, () => {
    const { base, K, cell, util0 } = job(name), o = { cell, minClr: 1, fgAt: K.fgAt, ground: K.ground, C: { wcover: 2, sewerCover: 3 } }, snap = JSON.stringify(base.pipes.map(p => p.p));
    const fix = (rows) => rows.filter(r => /clash|tight|rule/.test(r.st));
    const before = fix(CF.find(base, o).rows);
    let t = Date.now(); const r = CF.plan(base, o), ms = Date.now() - t;
    const V = ctx.copyU(base); CF.apply(V, base, r.moves, o); const after = fix(CF.find(V, o).rows);
    assert.equal(JSON.stringify(base.pipes.map(p => p.p)), snap, 'base untouched');
    assert.ok(ms < 5000, `${name} plan ${ms} ms`);
    // every row left is one the fixer reported, with a reason
    assert.ok(r.cant.every(c => typeof c.why === 'string' && c.why.length > 5));
    const keys = new Set(r.moves.flatMap(m => m.keys)), pk = base.pipes.map(CF.pkey);
    const left = near3(after, r.cant, cell).filter(row => !keys.has(CF.ckey(pk[row.pa], row.pb == null ? null : pk[row.pb], row.x, row.y)));
    assert.equal(left.length, 0, `${name}: rows left without a reason: ${left.map(l => l.what).join(', ')}`);
    // only pressure lines move, never in plan
    V.pipes.forEach((pp, i) => { if (CF.kindOf(base.pipes[i]) !== 'press' || base.pipes[i].existing) assert.equal(pp.p, base.pipes[i].p, `${name} pipe ${i} (${base.pipes[i].sys}) kept`); });
    xyKept(V, base);
    // clearance at each move, cover over every raised vertex where the ground is known
    r.moves.forEach(m => { assert.ok(m.clr1 >= 1 - 0.005, `${m.id} clear ${m.clr1}`); if (m.dir === 'over' && /^Sewer/.test(m.with.what) && base.pipes[m.pi].sys === 'water') assert.ok(m.clr1 >= 2 - 0.005, `${m.id} water 2 ft over sewer`); });
    let raised = 0; V.pipes.forEach(pp => { if (!pp.cf) return; const need = CF.MINCOV(CF.pressKind(pp), o.C);
      pp.p.forEach((q, k) => { if (pp.cf.prof[k][1] <= 1e-6) return; const g = K.ground(q[0], q[1]); assert.ok(isFinite(g), 'never raised over unknown ground'); raised++; assert.ok(g - q[2] - pp.d / 24 >= need - 0.01, `${name} cover ${(g - q[2] - pp.d / 24).toFixed(2)} < ${need}`); }); });
    // no tee inside a ramp, every joint still closed
    const G = CF.graph(base, o), lerp = (a, s) => { let lo = 0, hi = a.length - 1; if (s <= a[0][0]) return a[0][1]; if (s >= a[hi][0]) return a[hi][1]; while (hi - lo > 1) { const mm = (lo + hi) >> 1; if (a[mm][0] <= s) lo = mm; else hi = mm; } return a[lo][1] + (s - a[lo][0]) / Math.max(1e-12, a[hi][0] - a[lo][0]) * (a[hi][1] - a[lo][1]); };
    const dzAt = (pi, s) => V.pipes[pi].cf ? lerp(V.pipes[pi].cf.prof, s) : 0;
    let teeRamp = 0, joins = 0, open = 0;
    G.nPipe.forEach((pi, n) => { if (!G.junction[n] || !V.pipes[pi].cf) return; const dz = dzAt(pi, G.nS[n]); if (Math.abs(dz) < 0.01) return; if (!r.moves.some(m => G.comp[m.pi] === G.comp[pi] && Math.abs(m.dz - dz) < 0.02)) teeRamp++; });
    G.adj.forEach((e, n) => { for (let q = 0; q < e.length; q += 2) if (e[q + 1] === 0) { joins++; if (Math.abs(dzAt(G.nPipe[n], G.nS[n]) - dzAt(G.nPipe[e[q]], G.nS[e[q]])) > 0.05) open++; } });
    assert.equal(teeRamp, 0, 'tee inside a ramp'); assert.equal(open, 0, 'joint opened');
    // second press: same moves, same pipes
    const r2 = CF.plan(base, o); assert.equal(JSON.stringify(r2), JSON.stringify(r), 'second press is idempotent');
    const V2 = ctx.copyU(base); CF.apply(V2, base, r2.moves, o); assert.equal(JSON.stringify(V2.pipes.map(p => p.p)), JSON.stringify(V.pipes.map(p => p.p)));
    // no quantity drift
    assert.equal(JSON.stringify(job(name).K.D.utilities || null), util0);
    RESULTS[name] = { pipes: base.pipes.length, before: before.length, after: after.length, moves: r.moves.length, cant: r.cant.length, over: r.moves.filter(m => m.dir === 'over').length, under: r.moves.filter(m => m.dir === 'under').length,
      bends: r.moves.reduce((s, m) => s + m.bends, 0), maxDz: +Math.max(0, ...r.moves.map(m => Math.abs(m.dz))).toFixed(2), raisedChecked: raised, joins, ms };
  });
}
test('T11 summary', () => { console.log('clashfix per job: ' + JSON.stringify(RESULTS)); });

test('T12 no quantity drift; the fingerprint is stable over two loads', () => {
  for (const name of ['aus02', 'unicorn']) {
    const text = job(name).text, D1 = JSON.parse(text), D2 = JSON.parse(text);
    const u0 = JSON.stringify(D1.utilities || null), b1 = ctx.closePipeGaps(D1.util3d, D1.cell), b2 = ctx.closePipeGaps(D2.util3d, D2.cell);
    assert.equal(CF.fingerprint(b1.pipes), CF.fingerprint(b2.pipes));
    const { base, K, cell } = job(name), o = { cell, minClr: 1, fgAt: K.fgAt, ground: K.ground, C: {} }, r = CF.plan(base, o), V = ctx.copyU(base); CF.apply(V, base, r.moves, o);
    assert.equal(JSON.stringify(D1.utilities || null), u0); assert.notEqual(CF.fingerprint(V.pipes), CF.fingerprint(base.pipes), 'moves change the geometry, not the quantities');
  }
});

// ---------------------------------------------------------------- page wiring
test('T13 page wiring: buttons, the list wrapper, the detach, library placement, no confirm()', () => {
  for (const s of ['id="clashfix"', 'id="clashundo"', 'id="clashreset"', 'id="clashfixhud"', 'id="clashfixhud-b"', '#view3d.present #clashfixhud', '.hud3d.fx {', '.cl-fixed {',
    'cfEnsure(); utils3D(zc, ex); clash3D(zc, ex);', '$("clashfix").addEventListener("click", fixAllClashes)', 'data-putback', 'J.cfStamp || ""].join("|")']) assert.ok(html.includes(s), s);
  const fc = html.slice(html.indexOf('  function findClashes(U, minClr)'), html.indexOf('  function clash3D('));
  assert.match(fc, /CLASHFIX\.find/);
  const glue = html.slice(html.indexOf('  const CFU = {};'), html.indexOf('  function update3D() {'));
  assert.ok(glue.length > 1000); assert.match(glue, /J\.util3d = Object\.assign/); assert.ok(!/confirm\(/.test(glue)); assert.match(glue, /arm\(btn, "Reset fixes"/);
  assert.ok(html.indexOf('// CLASHFIX-LIB-END') < html.indexOf('// ENGX-LIB-BEGIN'));
  for (const f of ['renderEngineering', 'renderChecks']) assert.match(html, new RegExp(`function ${f}\\(\\) \\{\\n    cfEnsure\\(\\);`));
  assert.match(html, /async function bimExport\(\) \{\n    if \(!J\) return; if \(typeof cfEnsure === "function"\) cfEnsure\(\);/);
  assert.ok(!/JB\.items\.__clashfix[^;]*utilities/.test(glue), 'the glue never writes quantities');
});

test('T13 glue in a mock page: detach, apply, save, undo, put back, two-click reset, stale model', () => {
  const cut = (a, b) => html.slice(html.indexOf(a), html.indexOf(b));
  const glue = html.slice(html.indexOf('  const cfFgAt = '), html.indexOf('  function findClashes(U, minClr)')) + cut('  const CFU = {};', '  function update3D() {');
  const el = {}; const $ = (id) => el[id] || (el[id] = { id, hidden: true, checked: true, value: '1', textContent: '', dataset: {} });
  const U = { pipes: [W('Domestic 8 in', 8, line(0, 50, 100, 50, 100, 100, 4)), { sys: 'storm', d: 24, run: 'Storm 24', p: line(50, 0, 50, 100, 100, 100, 2) }], structs: [] };
  const src = { util3d: U }, J = { name: 'mock', cell: 1, nx: 120, ny: 120, zbase: 0, fg: new Int16Array(14400).fill(11000), eg: new Int16Array(14400).fill(11000), reg: new Uint8Array(14400), util3d: U, sourceDoc: src };
  const env = { J, JB: { items: {} }, JBname: 'mock', saves: 0, upd: 0 };
  const arm = (btn, label, ask) => { if (btn.dataset.arm === '1') { btn.dataset.arm = ''; btn.textContent = label; return true; } btn.dataset.arm = '1'; btn.textContent = ask; return false; };
  const make = new Function('env', '$', 'CLASHFIX', 'arm', 'SYSN', 'SOFT', `
    let { J, JB, JBname } = env; const G3 = { clashKey: 'x' }, PF = { cache: new WeakMap(), list: null }, api = { on: false, readOnly: false }, MOD = 'model';
    const fgZ = () => 110, egZ = () => 110, exCfg = () => ({ wcover: 2, sewerCover: 3 }), engRuns = () => ({ runs: [], sel: 0 }), hasJob = () => true;
    const saveBid = () => { env.saves++; }, update3D = () => { env.upd++; }, renderBid = () => {}, renderEngineering = () => {}, renderChecks = () => {}, goal3D = () => ({}), kick3D = () => {};
    ${glue}
    return { cfEnsure, fixAllClashes, cfUndo, cfReset, cfPutBack, cfSaved, G3, J: () => J, JB: () => JB };`);
  const P = make(env, $, CF, arm, {}, () => false);
  P.cfEnsure();
  assert.notEqual(J.util3d, src.util3d, 'util3d detached from the source document'); assert.equal(J.cfBase, U.pipes); assert.equal(src.util3d.pipes[0].p, U.pipes[0].p);
  P.fixAllClashes(); const S = env.JB.items.__clashfix;
  assert.ok(S && S.v === CF.V && S.fp === J.cfFp && S.moves.length === 1 && env.saves === 1);
  assert.ok(J.util3d.pipes[0].cf && J.util3d.pipes[0].p !== U.pipes[0].p, 'adjusted pipe drawn'); assert.equal(src.util3d.pipes[0].cf, undefined, 'source document untouched');
  assert.equal(U.pipes[0].p.length, 5, 'base array untouched');
  P.fixAllClashes(); assert.equal(JSON.stringify(env.JB.items.__clashfix.moves), JSON.stringify(S.moves), 'second press, same moves');
  P.cfPutBack(S.moves[0].id); assert.equal(env.JB.items.__clashfix.moves.length, 0); assert.equal(env.JB.items.__clashfix.skip.length, 1);
  P.cfEnsure(); assert.equal(J.util3d.pipes[0].p, U.pipes[0].p, 'put back restores the base');
  P.fixAllClashes(); assert.equal(env.JB.items.__clashfix.moves.length, 0, 'a skipped crossing stays put on the next press');
  P.cfUndo(); P.cfUndo(); assert.equal(env.JB.items.__clashfix.moves.length, 1, 'undo brings the move back');
  const btn = { dataset: {}, textContent: 'Reset fixes' }; P.cfReset(btn); assert.ok(env.JB.items.__clashfix, 'one click only arms'); P.cfReset(btn); assert.equal(env.JB.items.__clashfix, undefined, 'second click resets');
  P.cfUndo(); env.JB.items.__clashfix.fp = 'deadbeef'; P.cfEnsure(); assert.equal(J.cfStale, true); assert.equal(J.util3d.pipes[0].p, U.pipes[0].p, 'a stale fix is not applied');
});

test('T13 the BIM export reads the adjusted pipes and reports the moved pieces', () => {
  const B = require('../bim-export.js');
  const { base, K, cell, text } = job('aus02'), o = { cell, minClr: 1, fgAt: K.fgAt, ground: K.ground, C: { wcover: 2, sewerCover: 3 } }, r = CF.plan(base, o);
  const J = JSON.parse(text), V = { pipes: base.pipes.map(p => Object.assign({}, p)), structs: base.structs }; CF.apply(V, base, r.moves, o);
  J.util3d = Object.assign({}, J.util3d, { pipes: V.pipes }); J.cfBase = base.pipes; let called = 0;
  const M = B.modelFromJob(J, {}, { cfEnsure: () => { called++; } });
  assert.equal(called, 1); const moved = V.pipes.filter(p => p.cf).length; assert.ok(moved > 0); assert.equal(M.diag.fixed, moved);
  const f = M.pipes.find(p => p.fix); assert.ok(f && f.fix.moves && f.fix.bends > 0 && Math.abs(f.fix.maxShift) > 0.1);
});
