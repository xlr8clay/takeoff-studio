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

test('T2 a small offset gets a standard 11.25 deg bend, the ramp recomputed for it (spec A9)', () => {
  const { r, after } = run({ pipes: [W('Domestic 12 in', 12, line(0, 50, 100, 50, 100, 100, 4)), { sys: 'storm', d: 12, run: 'Storm 12', p: line(50, 0, 50, 100, 98.3, 98.3, 2) }] });
  assert.equal(r.moves.length, 1); const m = r.moves[0];
  // spec A9 (audit CF-3): atan(0.3 / LFIT) = 8.5 deg is rounded UP to an 11.25 deg fitting and the ramp recomputed for it, so the drawn bend is a real fitting angle
  // (a need under 0.40 ft may be rounded up to the 0.40 ft two 11.25 deg bends make over LFIT; either way the drawn ramp is at the 11.25 deg fitting angle, not flatter)
  assert.ok(Math.abs(m.dz) <= 0.41, 'about 0.3 to 0.4 ft'); assert.equal(m.deg, 11.25);
  assert.ok(Math.abs(Math.atan(Math.abs(m.dz) / m.b) * 180 / Math.PI - 11.25) < 0.05, `ramp ${m.b} ft for ${m.dz} ft is an 11.25 deg bend`); assert.equal(after.length, 0);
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
    // audit R2-1: water against reclaimed water now takes the 290.44(e) rule (30 TAC 210.25(c)); those rows carry the note, or are new rule rows, and are matched without it
    const RWN = /(; )?water (passes under|less than 2 ft above) reclaimed water \(30 TAC 210\.25\(c\)\)/, sigR = (r) => sig(Object.assign({}, r, { note: r.note.replace(RWN, '').replace(/^; /, '') }));
    const rw = N.filter(r => RWN.test(r.note)), rwNew = rw.filter(r => r.st === 'rule');
    rw.forEach(r => { const A = U.pipes[r.pa], B = U.pipes[r.pb]; assert.deepEqual([A.sys, B.sys].sort(), ['reclaim', 'water'], `${name} ${r.what}`); });
    rwNew.forEach(r => assert.ok(r.clr >= 1 || r.note.includes('passes under'), `${name} ${r.what}`));
    if (name === 'tesla_dc') assert.ok(rw.length >= 5, `tesla: water against reclaimed rows ${rw.length}`); else assert.equal(rw.length, 0, `${name} has no reclaimed water`);
    const N2 = N.filter(r => !rwNew.includes(r)), keep = new Set(N2.map(sigR)), had = new Set(L.map(sig)), gone = L.filter(r => !keep.has(sig(r))), added = N2.filter(r => !had.has(sigR(r)));
    assert.equal(gone.length - added.length, L.length - N2.length, name);
    gone.forEach(r => { assert.match(r.what, /^Process .* over Process /, name); assert.ok(Math.abs(r.za - r.zb) <= 0.25, name); });
    // audit CF-6: the only rows added are two systems crossing with both pipe ends within 2 ft, which the old list dropped
    const endFt = (pp, x, y) => Math.min(Math.hypot(pp.p[0][0] - x, pp.p[0][1] - y), Math.hypot(pp.p[pp.p.length - 1][0] - x, pp.p[pp.p.length - 1][1] - y)) * K.D.cell;
    added.forEach(r => { const A = U.pipes[r.pa], B = U.pipes[r.pb]; assert.ok(B && A.sys !== B.sys && endFt(A, r.x, r.y) < 2 && endFt(B, r.x, r.y) < 2, `${name} added ${r.what}`); });
    if (name === 'tesla_dc') assert.ok(added.some(r => r.what === 'Water 8 in over Storm 24 in' && Math.abs(r.clr - 0.36) < 0.01), 'tesla: the 0.36 ft crossing at a cluster of short pieces is listed');
    if (name !== 'unicorn') assert.equal(N2.length - added.length, L.length, `${name} has no same-level pressure crossings`);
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
    r.moves.forEach(m => { assert.ok(m.clr1 >= 1 - 0.005, `${m.id} clear ${m.clr1}`); if (m.dir === 'over' && /^(Sewer|Reclaimed)/.test(m.with.what) && base.pipes[m.pi].sys === 'water') assert.ok(m.clr1 >= 2 - 0.005, `${m.id} water 2 ft over ${m.with.what}`);
      if (base.pipes[m.pi].sys === 'reclaim' && /^Water/.test(m.with.what)) assert.ok(m.dir === 'under' && m.clr1 >= 2 - 0.005, `${m.id} reclaimed 2 ft under water`); });
    let raised = 0; V.pipes.forEach(pp => { if (!pp.cf) return; const need = CF.MINCOV(CF.pressKind(pp), o.C);
      pp.p.forEach((q, k) => { if (pp.cf.prof[k][1] <= 1e-6) return; const g = K.ground(q[0], q[1]); assert.ok(isFinite(g), 'never raised over unknown ground'); raised++; assert.ok(g - q[2] - pp.d / 24 >= need - 0.01, `${name} cover ${(g - q[2] - pp.d / 24).toFixed(2)} < ${need}`); }); });
    // no tee inside a ramp, every joint still closed
    const G = CF.graph(base, o), lerp = (a, s) => { let lo = 0, hi = a.length - 1; if (s <= a[0][0]) return a[0][1]; if (s >= a[hi][0]) return a[hi][1]; while (hi - lo > 1) { const mm = (lo + hi) >> 1; if (a[mm][0] <= s) lo = mm; else hi = mm; } return a[lo][1] + (s - a[lo][0]) / Math.max(1e-12, a[hi][0] - a[lo][0]) * (a[hi][1] - a[lo][1]); };
    const dzAt = (pi, s) => V.pipes[pi].cf ? lerp(V.pipes[pi].cf.prof, s) : 0;
    let teeRamp = 0, joins = 0, open = 0;
    G.nPipe.forEach((pi, n) => { if (!G.junction[n] || !V.pipes[pi].cf) return; const dz = dzAt(pi, G.nS[n]); if (Math.abs(dz) < 0.01) return; if (!r.moves.some(m => G.comp[m.pi] === G.comp[pi] && Math.abs(m.dz - dz) < 0.02)) teeRamp++; });
    G.adj.forEach((e, n) => { for (let q = 0; q < e.length; q += 2) if (e[q + 1] === 0) { joins++; if (Math.abs(dzAt(G.nPipe[n], G.nS[n]) - dzAt(G.nPipe[e[q]], G.nS[e[q]])) > 0.05) open++; } });
    assert.equal(teeRamp, 0, 'tee inside a ramp'); assert.equal(open, 0, 'joint opened');
    // audit CF-1: no move is reported fixed while the page's list still has a clash or tight row at its crossing (the crossed pipe may be on the same network and move too)
    const rowsV = CF.find(V, o).rows;
    r.moves.forEach(m => { const row = rowsV.find(x => ((x.pa === m.pi && x.pb === m.with.pi) || (x.pb === m.pi && x.pa === m.with.pi)) && Math.hypot(x.x - m.x, x.y - m.y) * cell < 6 && /clash|tight/.test(x.st));
      assert.ok(!row, `${name} ${m.id} "${m.why}" still listed ${row && row.st} ${row && row.clr.toFixed(2)}`); });
    // audit CF-3: no hump and no bend sharper than a 45 deg fitting: at every point of a moved pipe the real pipe turns (vertically) at most 45 deg more than the
    // designed pipe turned there, and no move bend is a sliver (a near-zero turn drawn as a fitting)
    let bendsSeen = 0; V.pipes.forEach((pp, i) => { if (!pp.cf) return; const pr = pp.cf.prof, q = pp.p, A = (a, b) => Math.atan2(b[2] - a[2], Math.hypot(b[0] - a[0], b[1] - a[1]) * cell) * 180 / Math.PI;
      const zb = pr.map((v, k) => q[k][2] - v[1]), ang = []; for (let k = 0; k + 1 < q.length; k++) ang.push(pr[k + 1][0] - pr[k][0] < 1e-4 ? null : [A(q[k], q[k + 1]), Math.atan2(zb[k + 1] - zb[k], pr[k + 1][0] - pr[k][0]) * 180 / Math.PI]);
      let prev = null; ang.forEach((g, k) => { if (!g) return; if (prev) { const dReal = Math.abs(g[0] - prev[0]), dBase = Math.abs(g[1] - prev[1]); if (dReal - dBase > 0.05) { bendsSeen++;
        assert.ok(dReal <= Math.max(45, dBase) + 0.3, `${name} pipe ${i} turns ${dReal.toFixed(2)} deg at s ${pr[k][0].toFixed(2)} (design ${dBase.toFixed(2)})`); } } prev = g; }); });
    // audit CF-2: an end of the same system 1.6 to 4 ft off a line, at a tie-in level, whose gap to it changed more than 0.25 ft, carries the 'not carried' note on a move there
    const noted = new Set(r.moves.filter(m => m.notes.some(t => /not carried/.test(t))).map(m => m.id)), P = base.pipes;
    const projP = (p, x, y) => { let best = null; for (let k = 0; k + 1 < p.length; k++) { const a = p[k], b = p[k + 1], vx = b[0] - a[0], vy = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (y - a[1]) * vy) / Math.max(1e-12, vx * vx + vy * vy))), d = Math.hypot(a[0] + t * vx - x, a[1] + t * vy - y); if (!best || d < best.d) best = { d, z: a[2] + t * (b[2] - a[2]) }; } return best; };
    let leftBehind = 0; P.forEach((pp, i) => { if (!G.cls[i]) return; [0, pp.p.length - 1].forEach(e => { const a = pp.p[e];
      P.forEach((qq, j) => { if (j === i || G.cls[j] !== G.cls[i] || (V.pipes[i].p === pp.p && V.pipes[j].p === qq.p)) return; const pb = projP(qq.p, a[0], a[1]), dpl = pb.d * cell;
        if (dpl > 4 || dpl <= G.JOIN || Math.abs(pb.z - a[2]) > 1.5 + (pp.d + qq.d) / 24) return;
        const A2 = V.pipes[i].p, ea = A2[e === 0 ? 0 : A2.length - 1], pa = projP(V.pipes[j].p, ea[0], ea[1]); if (Math.abs((ea[2] - pa.z) - (a[2] - pb.z)) <= 0.25) return;
        leftBehind++; const ms = [...(V.pipes[i].cf ? V.pipes[i].cf.moves : []), ...(V.pipes[j].cf ? V.pipes[j].cf.moves : [])];
        assert.ok(ms.some(id => noted.has(id)), `${name}: end of pipe ${i} ${dpl.toFixed(2)} ft off pipe ${j} left behind with no note`); }); }); });
    // second press: same moves, same pipes
    const r2 = CF.plan(base, o); assert.equal(JSON.stringify(r2), JSON.stringify(r), 'second press is idempotent');
    const V2 = ctx.copyU(base); CF.apply(V2, base, r2.moves, o); assert.equal(JSON.stringify(V2.pipes.map(p => p.p)), JSON.stringify(V.pipes.map(p => p.p)));
    // no quantity drift
    assert.equal(JSON.stringify(job(name).K.D.utilities || null), util0);
    RESULTS[name] = { pipes: base.pipes.length, before: before.length, after: after.length, moves: r.moves.length, cant: r.cant.length, over: r.moves.filter(m => m.dir === 'over').length, under: r.moves.filter(m => m.dir === 'under').length,
      bends: r.moves.reduce((s, m) => s + m.bends, 0), maxDz: +Math.max(0, ...r.moves.map(m => Math.abs(m.dz))).toFixed(2), raisedChecked: raised, joins, ms,
      bendsChecked: bendsSeen, leadsNoted: leftBehind, sameNetworkCant: r.cant.filter(c => /one network|own network/.test(c.why)).length };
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
    'cfEnsure(); utils3D(zc, ex); clash3D(zc, ex);', '$("clashfix").addEventListener("click", cfPress)', 'try { fixAllClashes(); } finally', 'data-putback', 'J.cfStamp || ""].join("|")']) assert.ok(html.includes(s), s);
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
    function findClashes(U, minClr) { return CLASHFIX.findAll(U, { cell: J.cell, minClr, fgAt: cfFgAt }).rows; }
    return { cfEnsure, fixAllClashes, cfUndo, cfReset, cfPutBack, cfSaved, G3, J: () => J, JB: () => JB };`);
  const P = make(env, $, CF, arm, {}, () => false);
  P.cfEnsure();
  assert.notEqual(J.util3d, src.util3d, 'util3d detached from the source document'); assert.equal(J.cfBase, U.pipes); assert.equal(src.util3d.pipes[0].p, U.pipes[0].p);
  P.fixAllClashes(); const S = env.JB.items.__clashfix;
  assert.equal(P.G3.cfMsg.job, 'mock', 'audit CF-4: the message belongs to the job it was made on');
  assert.match(html, /G3\.cfMsg && G3\.cfMsg\.job === J\.name \? `\. \$\{G3\.cfMsg\.text\}`/, 'the clash summary shows only this job\'s message');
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

// ---------------------------------------------------------------- audit cfaudit1 (D1 to D6): each defect pinned on a synthetic case, plus the real jobs where it was found
const vDefl = (V, base, cell) => {   // the vertical turn at every adjusted vertex, less the turn the base made there, deg
  const out = []; V.pipes.forEach((pp, i) => { if (!pp.cf) return; const pr = pp.cf.prof, p = pp.p;
    for (let k = 1; k + 1 < p.length; k++) { const l1 = pr[k][0] - pr[k - 1][0], l2 = pr[k + 1][0] - pr[k][0]; if (l1 < 0.05 || l2 < 0.05) continue;
      const a1 = Math.atan2(p[k][2] - p[k - 1][2], l1), a2 = Math.atan2(p[k + 1][2] - p[k][2], l2), b1 = Math.atan2(p[k][2] - pr[k][1] - p[k - 1][2] + pr[k - 1][1], l1), b2 = Math.atan2(p[k + 1][2] - pr[k + 1][1] - p[k][2] + pr[k][1], l2);
      const d = Math.abs((a2 - a1) - (b2 - b1)) * 180 / Math.PI; if (d > 0.3) out.push({ i, k, d, moves: pp.cf.moves }); } }); return out; };

test('D1 a crossing inside one network is not reported fixed while it still clashes; clr1 is measured with both pipes where they end up', () => {
  // a 4 in process line crosses a 10 in process main 0.3 ft apart (a clash), and a short link 1.4 ft from the crossing makes them one network: whatever offset the 4 in
  // gets, the main is carried with it, so the gap never opens
  const U = { pipes: [{ sys: 'process', d: 10, run: 'Process main', p: line(0, 50, 100, 50, 100, 100, 4) }, { sys: 'process', d: 4, run: 'Process B', p: [[50, 0, 100.3], [50, 51, 100.3], [50, 100, 100.3]] },
    { sys: 'process', d: 4, run: 'Process link', p: [[50, 51, 100.3], [51, 50, 100]] }] };
  const A = run(U); const G = CF.graph(A.base, A.o); assert.equal(G.comp[0], G.comp[1], 'one network');
  A.r.moves.forEach(m => { const clr = Math.abs(zOn(A.V.pipes[m.pi].p, m.x, m.y) - zOn(A.V.pipes[m.with.pi].p, m.x, m.y)) - (A.base.pipes[m.pi].d + A.base.pipes[m.with.pi].d) / 24;
    assert.ok(Math.abs(clr - m.clr1) < 0.02, `${m.id} clr1 ${m.clr1} measured ${clr}`); assert.ok(m.clr1 >= 1 - 0.005); });
  const left = A.after.filter(x => /clash|tight/.test(x.st));
  left.forEach(x => assert.ok(A.r.cant.some(c => Math.hypot(c.x - x.x, c.y - x.y) <= 3 && /network|engineer/.test(c.why)), `row ${x.what} ${x.clr.toFixed(2)} has a reason`));
  assert.ok(A.r.moves.length === 0 || left.length === 0, 'never a Fixed row and a clash row for one crossing');
  // the real jobs: no row the fixer claims (its key in a move) is left short without a cant reason
  for (const name of ['unicorn', 'tesla_dc']) { const { base, K, cell } = job(name), o = { cell, minClr: 1, fgAt: K.fgAt, ground: K.ground, C: { wcover: 2, sewerCover: 3 } }, r = CF.plan(base, o), V = ctx.copyU(base); CF.apply(V, base, r.moves, o);
    const pk = base.pipes.map(CF.pkey), keys = new Set(r.moves.flatMap(m => m.keys));
    const orphan = CF.find(V, o).rows.filter(x => /clash|tight|rule/.test(x.st) && keys.has(CF.ckey(pk[x.pa], x.pb == null ? null : pk[x.pb], x.x, x.y)) && !r.cant.some(c => Math.hypot(c.x - x.x, c.y - x.y) * cell <= 3));
    assert.equal(orphan.length, 0, `${name}: ${orphan.map(x => x.st + ' ' + x.what + ' ' + x.clr.toFixed(2)).join('; ')}`); }
});

test('D2 water raised over a sewer keeps its joints 9 ft from the sewer centreline (30 TAC 290.44(e)(4)(B)); a bend near another sewer it passes over is noted', () => {
  const segd = (q, a, b) => { const vx = b[0] - a[0], vy = b[1] - a[1], t = Math.max(0, Math.min(1, ((q[0] - a[0]) * vx + (q[1] - a[1]) * vy) / (vx * vx + vy * vy))); return Math.hypot(a[0] + t * vx - q[0], a[1] + t * vy - q[1]); };
  for (const skew of [0, 30]) {   // square, and the sewer 30 deg off square (sin 60 deg)
    const dx = Math.tan(skew * Math.PI / 180) * 50, sewer = { sys: 'sewer', d: 8, run: 'SS 8', p: line(50 - dx, 0, 50 + dx, 100, 98.6, 98.6, 2) };
    const A = run({ pipes: [W('Domestic 8', 8, line(0, 50, 100, 50, 100, 100, 4)), sewer] });
    assert.equal(A.r.moves.length, 1); const m = A.r.moves[0]; assert.equal(m.dir, 'over'); assert.ok(m.clr1 >= 2 - 0.005);
    const sin = Math.cos(skew * Math.PI / 180);
    A.V.pipes[0].cf.bends.forEach(b => { const d = segd(b, sewer.p[0], sewer.p[2]); assert.ok(d - (CF.LFIT / 2) * sin >= 9 - 1e-3, `skew ${skew}: joint ${(d - sin).toFixed(2)} ft off the sewer centreline`); });
    assert.ok(!m.notes.some(n => /9 ft of the sewer/.test(n)));
  }
  // a second, deeper sewer 11 ft away: the water passes 4 ft over it, but the offset's bend lands about 1 ft from it
  const B = run({ pipes: [W('Domestic 8', 8, line(0, 50, 100, 50, 100, 100, 4)), { sys: 'sewer', d: 8, run: 'SS 8', p: line(50, 0, 50, 100, 98.6, 98.6, 2) }, { sys: 'sewer', d: 8, run: 'SS 8 B', p: line(61, 0, 61, 100, 95, 95, 2) }] });
  assert.equal(B.r.moves.length, 1); assert.ok(B.r.moves[0].notes.some(n => /joints within 9 ft of the sewer.*290\.44\(e\)\(4\)\(B\)/.test(n)), B.r.moves[0].notes.join(' | '));
  for (const name of ['lytle_project1', 'thomas']) { const { base, K, cell } = job(name), o = { cell, minClr: 1, fgAt: K.fgAt, ground: K.ground, C: { wcover: 2, sewerCover: 3 } }, r = CF.plan(base, o);
    r.moves.filter(m => m.dir === 'over' && base.pipes[m.pi].sys === 'water' && /^Sewer/.test(m.with.what)).forEach(m => assert.ok(m.a >= 9 + CF.LFIT / 2 - 1e-3, `${name} ${m.id} flat half-length ${m.a}`)); }
});

test('D3 every bend is a standard fitting or says it is not: no sub-fitting offsets, angle-space ramps on a sloped line, no hump inside a flat on a loop', () => {
  // (a) a 1/4 in need is rounded up to the 0.40 ft two 11.25 deg bends make over the shortest ramp, with a note
  const A = run({ pipes: [W('Domestic 12 in', 12, line(0, 50, 100, 50, 100, 100, 4)), { sys: 'storm', d: 12, run: 'Storm 12', p: line(50, 0, 50, 100, 98.02, 98.02, 2) }] });
  const a = A.r.moves[0]; assert.equal(a.deg, 11.25); assert.ok(Math.abs(a.dz) >= 0.398 - 1e-9 && Math.abs(a.dz) <= 0.41, `dz ${a.dz}`); assert.ok(a.b >= CF.LFIT - 1e-9);
  assert.ok(a.notes.some(n => /needs only 0\.0\d ft: rounded up/.test(n)), a.notes.join(' | '));
  vDefl(A.V, A.base, 1).forEach(x => assert.ok(Math.abs(x.d - 11.25) <= 0.56, `bend ${x.d.toFixed(2)} deg`));
  // (b) a water line on a 20 % grade lowered under a storm: no bend steeper than its standard angle; where one side is flatter the move says so
  const B = run({ pipes: [W('Domestic 8', 8, line(0, 50, 100, 50, 110, 90, 4)), { sys: 'storm', d: 24, run: 'Storm 24', p: line(50, 0, 50, 100, 100, 100, 2) }] }, { ground: () => 125 });
  assert.equal(B.r.moves.length, 1); const b = B.r.moves[0], db = vDefl(B.V, B.base, 1).map(x => x.d);
  assert.ok(db.length >= 4); db.forEach(d => assert.ok(d <= b.deg + 0.56, `a ${d.toFixed(2)} deg bend on a ${b.deg} deg move`));
  assert.ok(db.some(d => Math.abs(d - b.deg) <= 0.56), 'the steeper side bends at the standard angle');
  if (db.some(d => Math.abs(d - b.deg) > 0.56)) assert.ok(b.notes.some(n => /bends deflect/.test(n)), b.notes.join(' | '));
  // (c) a small loop next to the crossing: both corners sit on the flat, so the piece between them stays flat (no up-and-down hump)
  const C = run({ pipes: [W('Domestic 8', 8, line(0, 50, 100, 50, 100, 100, 4)), { sys: 'elec', shape: 'bank', d: 24, w: 4, h: 2, run: 'E-1', p: line(50, 0, 50, 100, 100, 100, 2) },
    W('Loop 8', 8, [[47, 50, 100], [47, 52, 100], [53, 52, 100], [53, 50, 100]])] });
  assert.equal(C.r.moves.length, 1); const lp = C.V.pipes[2]; assert.ok(lp.cf, 'the loop is carried');
  const pr = lp.cf.prof; for (let k = 1; k + 1 < pr.length; k++) assert.ok(!(Math.abs(pr[k][1]) < Math.min(Math.abs(pr[k - 1][1]), Math.abs(pr[k + 1][1])) - 0.05), `hump at s ${pr[k][0]}`);
  // the real jobs: no bend over 45 deg, and every bend off its standard angle belongs to a move that says so
  for (const name of ['aus02', 'lytle_project1', 'unicorn', 'tesla_dc', 'thomas']) { const { base, K, cell } = job(name), o = { cell, minClr: 1, fgAt: K.fgAt, ground: K.ground, C: { wcover: 2, sewerCover: 3 } }, r = CF.plan(base, o), V = ctx.copyU(base); CF.apply(V, base, r.moves, o);
    const said = new Set(r.moves.filter(m => m.notes.some(n => /bends deflect/.test(n))).map(m => m.id)), byId = new Map(r.moves.map(m => [m.id, m]));
    // audit R2-2 (spec A9): a segment the moves leave steeper than 45 deg from level, and steeper than its base, belongs to a move that says so
    const a9 = new Set(r.moves.filter(m => m.notes.some(n => /spec A9/.test(n))).map(m => m.id)); let steep = 0;
    V.pipes.forEach((pp, i) => { if (!pp.cf) return; const pr = pp.cf.prof, p = pp.p; for (let k = 0; k + 1 < p.length; k++) { const L = pr[k + 1][0] - pr[k][0]; if (L < 0.05) continue;
      const a = Math.abs(Math.atan2(p[k + 1][2] - p[k][2], L)) * 180 / Math.PI, b = Math.abs(Math.atan2(p[k + 1][2] - pr[k + 1][1] - p[k][2] + pr[k][1], L)) * 180 / Math.PI;
      if (a > 45.05 && a > b + 0.05) { steep++; assert.ok(pp.cf.moves.some(id => a9.has(id)), `${name} pipe ${i} seg ${k} ${a.toFixed(1)} deg from level (base ${b.toFixed(1)}), no A9 note`); } } });
    if (name !== 'unicorn') assert.equal(steep, 0, `${name}: ${steep} segments over 45 deg`);
    // audit R2-3: a bend off the standard angles with no note is a kink under 2 deg at a base vertex inside a ramp (WPM threshold, within joint deflection; Clay to confirm)
    vDefl(V, base, cell).forEach(x => { const std = Math.abs(x.d / 11.25 - Math.round(x.d / 11.25)) * 11.25 <= 0.56; if (std || x.moves.some(id => said.has(id))) return;
      const q = V.pipes[x.i].p[x.k]; assert.ok(x.d < 2 && base.pipes[x.i].p.some(v => v[0] === q[0] && v[1] === q[1]), `${name} pipe ${x.i} v${x.k} unnoted ${x.d.toFixed(2)} deg`); });
    vDefl(V, base, cell).forEach(x => { assert.ok(x.d <= 45.5, `${name} pipe ${x.i} bends ${x.d.toFixed(1)} deg`);
      const std = Math.abs(x.d / 11.25 - Math.round(x.d / 11.25)) * 11.25 <= 0.56; if (std || x.d < 2) return;   // under 2 deg: a base kink inside a ramp, not a fitting
      assert.ok(x.moves.some(id => said.has(id)), `${name} pipe ${x.i} v${x.k} ${x.d.toFixed(1)} deg, moves ${x.moves.join('/')} (${x.moves.map(id => byId.get(id).deg).join('/')}) say nothing`); });
    r.moves.forEach(m => assert.ok(Math.abs(m.dz) >= 0.398 - 1e-9, `${name} ${m.id} dz ${m.dz}`)); }
});

test('D4 an end 1.6 to 4 ft off a moved main of its own network, left at another level, carries the not-carried note', () => {
  // the lead's far end is joined to the main 20 ft away (one network); its near end stops 3 ft off the main, beyond the 1.6 ft join reach
  const U = { pipes: [W('Domestic 8', 8, line(0, 50, 100, 50, 100, 100, 4)), { sys: 'storm', d: 24, run: 'Storm 24', p: line(50, 0, 50, 100, 100, 100, 2) },
    W('Domestic 6 lead', 6, [[55, 53, 100], [55, 70, 100], [80, 70, 100], [80, 50.5, 100]])] };
  const A = run(U), G = CF.graph(A.base, A.o); assert.equal(G.comp[0], G.comp[2], 'one network');
  assert.equal(A.r.moves.length, 1); const end = A.V.pipes[2].p[0], gap = Math.abs(end[2] - zOn(A.V.pipes[0].p, 55, 50));
  assert.ok(gap > 0.25, 'the near end is left behind'); assert.ok(A.r.moves[0].notes.includes('lead within 4 ft not carried: check the tie-in'), A.r.moves[0].notes.join(' | '));
});

test('D5 a line whose depth is from as-built survey shots is in the ground: it is not moved, and the row says so', () => {
  assert.equal(CF.kindOf({ sys: 'process', how: 'as-built survey shots (8)' }), 'fixed'); assert.equal(CF.kindOf({ sys: 'water', how: 'one as-built shot, its cover held along the run' }), 'fixed');
  assert.equal(CF.kindOf({ sys: 'water', how: 'CAD line at assumed cover (4 ft), tied to the surveyed run it meets' }), 'press');
  // cooling tower blowdown is a gravity drain (Clay, 2026-12-17), as-built or not; other process lines stay pressure
  assert.equal(CF.kindOf({ sys: 'process', run: 'Process CTBD 8 in', how: 'as-built survey shots (8)' }), 'grav'); assert.equal(CF.kindOf({ sys: 'process', run: 'Cooling tower blowdown 12 in', how: 'CAD line' }), 'grav');
  assert.equal(CF.kindOf({ sys: 'process', run: 'Process CTMU 10 in', how: 'CAD line' }), 'press');
  const A = run({ pipes: [W('Process 12', 12, line(0, 50, 100, 50, 100, 100, 4), { sys: 'process', how: 'as-built survey shots (8)' }), { sys: 'storm', d: 24, run: 'Storm 24', p: line(50, 0, 50, 100, 100, 100, 2) }] });
  assert.equal(A.r.moves.length, 0); assert.match(A.r.cant[0].why, /as-built/); assert.equal(A.V.pipes[0].p, A.base.pipes[0].p);
  const { base, K, cell } = job('tesla_dc'), o = { cell, minClr: 1, fgAt: K.fgAt, ground: K.ground, C: { wcover: 2, sewerCover: 3 } }, r = CF.plan(base, o), V = ctx.copyU(base); CF.apply(V, base, r.moves, o);
  V.pipes.forEach((pp, i) => { if (/as-?built/i.test(base.pipes[i].how || '')) assert.equal(pp.p, base.pipes[i].p, `tesla pipe ${i} (${base.pipes[i].run}) is as-built and kept`); });
});

test('D6 water already under a sewer with the 1 ft least is left as a special-construction row, not raised 5 ft', () => {
  const water = W('Domestic 8', 8, line(0, 50, 100, 50, 100, 100, 4));
  const A = run({ pipes: [water, { sys: 'sewer', d: 8, run: 'SS 8', p: line(50, 0, 50, 100, 102.2, 102.2, 2) }] });   // 1.53 ft clear, water under
  assert.equal(A.r.moves.length, 0); assert.equal(A.r.cant.length, 1); assert.match(A.r.cant[0].why, /under the sewer with 1\.53 ft clear.*290\.44\(e\)\(4\)\(B\)\(iii\)/);
  const F = run({ pipes: [water, { sys: 'sewer', d: 4, run: 'Force Main 1', p: line(50, 0, 50, 100, 102.5, 102.5, 2) }] });   // a force main 2 ft over the water
  assert.equal(F.r.moves.length, 0); assert.match(F.r.cant[0].why, /special construction/);
  const H = run({ pipes: [water, { sys: 'sewer', d: 8, run: 'SS 8', p: line(50, 0, 50, 100, 101.2, 101.2, 2) }] });   // 0.53 ft clear: under the 1 ft least, still fixed
  assert.equal(H.r.moves.length, 1);
});

test('R2-1 reclaimed water against water takes the 290.44(e) crossing rule (30 TAC 210.25(c)): water 2 ft over it, the reclaimed line goes under, else special construction', () => {
  const water = W('Domestic 8', 8, line(0, 50, 100, 50, 100, 100, 4)), rw = (z, extra) => Object.assign({ sys: 'reclaim', d: 6, run: 'Reclaimed water 6 in', how: 'plan', p: line(50, 0, 50, 100, z, z, 2) }, extra || {});
  // (a) water 1.2 ft over the reclaimed line: clear for any other pair at 1 ft, a rule row here; the legacy list (the old page check) did not have it
  const o = O(), U1 = { pipes: [water, rw(98.3)] }, rows = CF.find(U1, o).rows;
  assert.equal(rows.length, 1); assert.equal(rows[0].st, 'rule'); assert.match(rows[0].note, /water less than 2 ft above reclaimed water \(30 TAC 210\.25\(c\)\)/);
  assert.equal(CF.find(U1, Object.assign({ legacy: true }, o)).rows.length, 0, 'legacy list unchanged');
  const A = run(U1); assert.equal(A.r.moves.length, 1); const a = A.r.moves[0];
  assert.ok(a.clr1 >= 2 - 0.005, `clear ${a.clr1}`); assert.equal(A.after.length, 0);
  assert.ok((a.pi === 1 && a.dir === 'under') || (a.pi === 0 && a.dir === 'over'), `${a.why}`); assert.equal(a.pi, 1, 'the reclaimed line moves first, under');
  // (b) the reclaimed line over the water (a clash): it goes under with 2 ft, never 1 ft
  const B = run({ pipes: [water, rw(100.2)] }); assert.equal(B.r.moves.length, 1); assert.equal(B.r.moves[0].pi, 1); assert.equal(B.r.moves[0].dir, 'under'); assert.ok(B.r.moves[0].clr1 >= 2 - 0.005);
  // (c) an existing reclaimed line 1.5 ft over the water: special construction, with both rules cited, no offset
  const C = run({ pipes: [water, rw(102, { existing: true })] }); assert.equal(C.r.moves.length, 0); assert.equal(C.r.cant.length, 1);
  assert.match(C.r.cant[0].why, /water under the reclaimed water line with 1\.\d\d ft clear.*290\.44\(e\)\(4\)\(B\)\(iii\).*210\.25\(c\)/);
  // (d) an existing reclaimed line in a hard clash with no cover to go over: water under it with the special-construction note, and the row left for the engineer
  const D = run({ pipes: [water, rw(99.8, { existing: true })] }, { ground: () => 103 }); assert.equal(D.r.moves.length, 1); const d = D.r.moves[0];
  assert.equal(d.dir, 'under'); assert.ok(d.clr1 >= 1 - 0.005); assert.ok(d.notes.some(n => /water under the reclaimed water line.*290\.44\(e\)\(4\)\(B\)\(iii\).*210\.25\(c\)/.test(n)), d.notes.join(' | '));
  assert.ok(D.r.cant.some(c => /special construction/.test(c.why) && /210\.25\(c\)/.test(c.why)));
  // (e) Tesla DC: no water line is left less than 2 ft over a reclaimed line by a move, and none goes under one without the special-construction note
  const { base, K, cell } = job('tesla_dc'), ot = { cell, minClr: 1, fgAt: K.fgAt, ground: K.ground, C: { wcover: 2, sewerCover: 3 } }, r = CF.plan(base, ot);
  r.moves.filter(m => /^Reclaimed/.test(m.with.what) && base.pipes[m.pi].sys === 'water').forEach(m => {
    if (m.dir === 'over') assert.ok(m.clr1 >= 2 - 0.005, `${m.id} ${m.why} clr1 ${m.clr1}`); else assert.ok(m.notes.some(n => /210\.25\(c\)/.test(n)), `${m.id} ${m.why}: ${m.notes.join(' | ')}`); });
  r.moves.filter(m => base.pipes[m.pi].sys === 'reclaim' && /^Water/.test(m.with.what)).forEach(m => assert.ok(m.dir === 'under' && m.clr1 >= 2 - 0.005, `${m.id} ${m.why} clr1 ${m.clr1}`));
});

test('R2-2 no moved pipe slopes more than 45 deg from level (spec A9): a flatter standard bend first, else the ramp is held to 45 deg and the move says so', () => {
  const steepest = (p) => { let w = 0; for (let k = 0; k + 1 < p.length; k++) { const L = Math.hypot(p[k + 1][0] - p[k][0], p[k + 1][1] - p[k][1]); if (L > 0.05) w = Math.max(w, Math.abs(Math.atan2(p[k + 1][2] - p[k][2], L)) * 180 / Math.PI); } return w; };
  const storm = { sys: 'storm', d: 24, run: 'Storm 24', p: line(50, 0, 50, 100, 98.5, 98.5, 2) };
  // (a) water on a 25 % grade (14 deg) lowered 3 ft under a storm: a 45 deg bend would leave it at 59 deg, so it takes the steepest standard bend that stays within 45
  const A = run({ pipes: [W('Domestic 8', 8, line(0, 50, 100, 50, 112.5, 87.5, 4)), storm] }, { ground: () => 130 });
  assert.equal(A.r.moves.length, 1); const a = A.r.moves[0]; assert.ok(a.deg < 45, `deg ${a.deg}`);
  assert.ok(steepest(A.V.pipes[0].p) <= 45.05, `steepest ${steepest(A.V.pipes[0].p).toFixed(2)} deg`); assert.ok(!a.notes.some(n => /spec A9/.test(n)), a.notes.join(' | '));
  vDefl(A.V, A.base, 1).forEach(x => assert.ok(x.d <= a.deg + 0.56, `bend ${x.d.toFixed(2)} on a ${a.deg} deg move`)); assert.equal(A.after.length, 0);
  // (b) a line at 38.7 deg (80 %): even an 11.25 deg bend would pass 45, so the ramp is held to 45 deg from level and the move says so
  const B = run({ pipes: [W('Domestic 8', 8, line(0, 50, 100, 50, 140, 60, 4)), storm] }, { ground: () => 160 });
  assert.equal(B.r.moves.length, 1); const b = B.r.moves[0];
  assert.ok(steepest(B.V.pipes[0].p) <= 45.05, `steepest ${steepest(B.V.pipes[0].p).toFixed(2)} deg`);
  assert.ok(b.notes.some(n => /held to 45 deg from level.*spec A9/.test(n)), b.notes.join(' | ')); assert.ok(b.clr1 >= 1 - 0.005);
  // (c) a level line: no hold, no A9 note
  const C = run({ pipes: [W('Domestic 8', 8, line(0, 50, 100, 50, 100, 100, 4)), storm] }, { ground: () => 110 });
  assert.equal(C.r.moves.length, 1); assert.ok(!C.r.moves[0].notes.some(n => /spec A9/.test(n)));
});

test('R3-1 water already under a sewer or reclaimed line short of 1 ft may go further under (special construction); if nothing works the reason says the 1 ft least is not met', () => {
  const water = W('Domestic 8', 8, line(0, 50, 100, 50, 100, 100, 4)), ss = (z) => ({ sys: 'sewer', d: 8, run: 'SS 8', p: line(50, 0, 50, 100, z, z, 2) });
  // (a) 0.53 ft clear, water under, cover enough either way: the 0.48 ft drop to 1 ft under (special construction) beats a 3.9 ft raise to 2 ft over
  const A = run({ pipes: [water, ss(101.2)] }); assert.equal(A.r.moves.length, 1); const a = A.r.moves[0];
  assert.equal(a.dir, 'under'); assert.ok(a.clr1 >= 1 - 0.005, `clear ${a.clr1}`); assert.ok(a.notes.some(n => /water under the sewer.*290\.44\(e\)\(4\)\(B\)\(iii\)/.test(n)), a.notes.join(' | '));
  assert.equal(A.r.cant.length, 1); assert.match(A.r.cant[0].why, /water under the sewer with 1\.0\d ft clear after offset cf1: special construction.*290\.44\(e\)\(4\)\(B\)\(iii\)/);
  // (b) the same with no cover to go over (the AUS02 case): still lowered, never left as 'no cover to raise water'
  const B = run({ pipes: [water, ss(101.2)] }, { ground: () => 102.4 }); assert.equal(B.r.moves.length, 1); assert.equal(B.r.moves[0].dir, 'under');
  assert.ok(!B.r.cant.some(c => /no cover to raise water/.test(c.why)), B.r.cant.map(c => c.why).join(' | '));
  // (c) neither way possible (WPM offset limit 0.3 ft here): the reason says the 1 ft least is not met, not just 'special construction'
  const C = run({ pipes: [water, ss(101.2)] }, { ground: () => 102.4, maxDz: 0.3 }); assert.equal(C.r.moves.length, 0); assert.equal(C.r.cant.length, 1);
  assert.match(C.r.cant[0].why, /^water under the sewer with 0\.53 ft clear: short of the 1 ft least of 30 TAC 290\.44\(e\)\(4\)\(B\)\(iii\), which special construction needs too/);
  assert.doesNotMatch(C.r.cant[0].why, /no cover to raise water/); assert.equal(C.V.pipes[0].p, C.base.pipes[0].p);
  const R = run({ pipes: [water, { sys: 'reclaim', d: 8, run: 'RW 8', how: 'plan', existing: true, p: line(50, 0, 50, 100, 101.2, 101.2, 2) }] }, { ground: () => 102.4, maxDz: 0.3 });
  assert.match(R.r.cant[0].why, /water under the reclaimed water line with 0\.53 ft clear: short of the 1 ft least.*210\.25\(c\)/);
  // (d) unchanged (spec A7): water OVER a sewer by less than 2 ft with no cover is never dropped under it
  const D = run({ pipes: [water, ss(98.1)] }, { ground: () => 101.5 }); assert.equal(D.r.moves.length, 0); assert.match(D.r.cant[0].why, /^no cover to raise water 2 ft over the sewer/);
  // (e) 0.995 ft reads 1.00 ft: the D6 special-construction row, no 0.40 ft drop for a few thousandths (Innovation had five at 0.997 to 0.999 ft)
  const E = run({ pipes: [water, ss(101.662)] }); assert.equal(E.r.moves.length, 0); assert.match(E.r.cant[0].why, /water under the sewer with 1\.00 ft clear: meets the 1 ft least/);
  // (f) real jobs: AUS02 pipe 19 (Fire Water Line C 12 in) under pipe 57 (sewer 6 in) at 607.6, 700.6 with 0.66 ft is lowered to 1 ft or more; on every job a
  // 'no cover to raise water' reason is only given where the water is over the sewer
  for (const name of ['aus02', 'thomas', 'sat93', 'innovation']) {
    const { base, K, cell } = job(name), o = { cell, minClr: 1, fgAt: K.fgAt, ground: K.ground, C: { wcover: 2, sewerCover: 3 } }, r = CF.plan(base, o);
    r.cant.filter(c => /no cover to raise water/.test(c.why)).forEach(c => { const wI = base.pipes[c.pa].sys === 'water' ? c.pa : c.pb, sI = wI === c.pa ? c.pb : c.pa;
      assert.ok(zOn(base.pipes[wI].p, c.x, c.y) > zOn(base.pipes[sI].p, c.x, c.y), `${name} ${c.x},${c.y}: water is under the sewer, reason ${c.why}`); });
    if (name === 'aus02') { const m = r.moves.find(q => Math.hypot(q.x - 607.6, q.y - 700.6) < 3); assert.ok(m, 'AUS02 crossing at 607.6, 700.6 moved');
      assert.equal(m.dir, 'under'); assert.match(m.why, /^Water 12 in lowered/); assert.ok(m.clr1 >= 1 - 0.005, `clear ${m.clr1}`); assert.ok(m.cover1 >= 2, `cover ${m.cover1}`);
      const c = r.cant.find(q => Math.hypot(q.x - 607.6, q.y - 700.6) < 3); assert.ok(c && new RegExp(`after offset ${m.id}: special construction`).test(c.why), c && c.why); }
  }
});

// ---------------------------------------------------------------- F: fixAll clears every clash (Clay, 2026-12-18), stage by stage; nothing already in the ground moves
function all(base, o) { const snap = JSON.stringify(base), S = CF.fixAll(base, o), V = ctx.copyU(base); CF.applyAll(V, base, JSON.parse(JSON.stringify(S)), o); assert.equal(JSON.stringify(base), snap, 'the base is never written');
  const rows = CF.findAll(V, o).rows; return { S, V, rows, open: rows.filter(r => !CF.treatOf(S, r, o.cell)) }; }
const ST = (d, p, x) => Object.assign({ sys: 'storm', d, run: 'Storm ' + d, p }, x || {}), SW = (d, p, x) => Object.assign({ sys: 'sewer', d, run: 'Sewer ' + d, p }, x || {}), BK = (p, x) => Object.assign({ sys: 'elec', shape: 'bank', d: 24, w: 2, h: 2, run: 'Bank', p }, x || {});

test('F1 a duct bank steps clear of a storm line; the storm line keeps its grade', () => {
  const base = { pipes: [BK(line(0, 50, 200, 50, 100, 100, 8)), ST(24, line(100, 0, 100, 100, 100, 99, 2))], structs: [] }, { S, V, open, rows } = all(base, O());
  assert.equal(open.length, 0); assert.equal(rows.length, 0); assert.equal(S.stages[0].k, 'bank'); assert.deepEqual(V.pipes[1].p, base.pipes[1].p); assert.ok(V.pipes[0].cf.bends.every(b => b[3] <= 22.5));
});
test('F2 two gravity lines: one is regraded inside the fall it has and still falls the same way', () => {
  const base = { pipes: [SW(8, line(0, 50, 200, 50, 102, 98, 2)), ST(24, line(100, 0, 100, 100, 99, 98.5, 2))], structs: [] }, { S, V, open, rows } = all(base, O());
  assert.equal(open.length, 0); assert.equal(rows.length, 0); assert.equal(S.ops[0].t, 'grade'); V.pipes.forEach((p, i) => { for (let k = 0; k + 1 < p.p.length; k++) if (Math.hypot(p.p[k + 1][0] - p.p[k][0], p.p[k + 1][1] - p.p[k][1]) > 0.05) assert.ok(p.p[k][2] > p.p[k + 1][2], `pipe ${i} still falls`); });
});
test('F3 a water line jogs round a storm box in plan; a vault is set over along its own bank for a gravity sewer', () => {
  const a = all({ pipes: [W('Fire 12', 12, line(0, 50, 200, 50, 100, 100, 8))], structs: [{ sys: 'storm', x: 100, y: 51, w: 6, top: 108, bot: 95, shape: 'box', id: 'B1' }] }, O()); assert.equal(a.rows.length, 0); assert.equal(a.S.ops[0].t, 'jog'); assert.equal(a.V.pipes[0].cf.bends.length, 4);
  const base = { pipes: [BK(line(0, 50, 200, 50, 104, 104, 8)), SW(8, line(101, 0, 101, 100, 100, 99, 2))], structs: [{ sys: 'elec', x: 100, y: 50, w: 8, top: 109, bot: 98, shape: 'box', id: 'V1' }] }, b = all(base, O()); assert.equal(b.rows.length, 0); assert.equal(b.S.ops[0].t, 'slide'); assert.deepEqual(b.V.pipes[1].p, base.pipes[1].p); assert.ok(Math.abs(b.V.structs[0].y - 50) < 1e-9 && base.structs[0].x === 100);
});
test('F4 lines already in the ground never move: shown as in place when both are, otherwise the other one moves', () => {
  const asb = { how: 'as-built survey shots' }, base = { pipes: [ST(24, line(100, 0, 100, 100, 100, 99, 2), asb), SW(8, line(0, 50, 200, 50, 100, 99.5, 2), asb)], structs: [] }, a = all(base, O()); assert.equal(a.open.length, 0); assert.equal(a.S.treats[0].t, 'inplace'); assert.equal(a.S.ops.length, 0);
  const b2 = { pipes: [ST(24, line(100, 0, 100, 100, 100, 99, 2), { existing: true }), BK(line(0, 50, 200, 50, 100, 100, 8))], structs: [] }, b = all(b2, O()); assert.equal(b.rows.length, 0); assert.deepEqual(b.V.pipes[0].p, b2.pipes[0].p);
});
test('F5 a lateral that meets its main is a connection, and a crossing nothing can clear gets a conflict box', () => {
  const a = all({ pipes: [SW(8, line(0, 50, 200, 50, 100, 99, 2), { line: 'M' }), SW(6, line(100, 100, 100, 44, 100.5, 99.5, 2), { line: 'L' })], structs: [] }, O()); assert.equal(a.open.length, 0); assert.equal(a.S.treats[0].t, 'join');
  const b = all({ pipes: [ST(48, line(0, 50, 200, 50, 100, 99.6, 2)), ST(48, line(100, 0, 100, 100, 100, 99.8, 2), { how: 'as-built survey shots' })], structs: [] }, O({ ground: () => 102.6 })); assert.equal(b.open.length, 0); assert.ok(['box', 'cradle', 'join'].includes(b.S.treats[0].t) || b.S.ops.length);
});
const JF = { aus02: 0, innovation: 0, innovation_p2: 0, innovation_p3: 0, lytle_project1: 1, sat93: 3, stony: 0, tesla_dc: 7, thomas: 0, unicorn: 12 };   // conflict boxes left, the last resort
for (const [name, boxes] of Object.entries(JF)) test(`F6 ${name}: no open clash after one press; in-ground lines, fall, plan and cover hold`, () => {
  const { base, K, cell } = job(name), o = { cell, minClr: 1, fgAt: K.fgAt, ground: K.ground, C: { wcover: 2, sewerCover: 3 } }, t0 = Date.now(), { S, V, rows, open } = all(base, o); assert.equal(open.length, 0, open.map(r => r.what).join('; ')); assert.ok(Date.now() - t0 < 30000);
  assert.ok(S.treats.filter(t => t.t === 'box').length <= boxes, `${name} conflict boxes`); S.treats.forEach(t => { if (t.t === 'inplace') { assert.ok(CF.heldP(base.pipes[t.pa])); if (t.pb != null) assert.ok(CF.heldP(base.pipes[t.pb])); else { const s = base.structs[t.si]; assert.ok(s.existing || base.pipes.some(p => p.sys === s.sys && CF.heldP(p))); } } });
  rows.filter(r => r.st === 'clash').forEach(r => assert.match(CF.treatOf(S, r, cell).t, /^(join|sleeve|box|inplace|dup|along)$/));
  // the list only sees crossings: compare the solid overlap itself, side by side and same-system lines included. A pair may only get worse where a detail is recorded for it
  const ids = V.pipes.map((p, i) => p.cf ? i : -1).filter(i => i >= 0), b0 = CF.solid(base, ids, [], cell), b1 = CF.solid(V, ids, [], cell), worse = [];
  for (const [k, v] of b1) { const [a, b] = k.split(':'), was = b0.get(k) || 0; if (v <= was + 2) continue; if (S.treats.some(t => b[0] === 'S' ? t.pa === +a && t.si === +b.slice(1) : (t.pa === +a && t.pb === +b) || (t.pa === +b && t.pb === +a))) continue; worse.push(`${k} ${was} -> ${v} ft (${(V.pipes[+a].cf || { moves: [] }).moves} | ${b[0] === 'S' ? '' : (V.pipes[+b].cf || { moves: [] }).moves})`); }
  assert.deepEqual(worse, [], `${name}: no move lands on another line`);
  const jog = new Set(S.ops.filter(q => q.t === 'jog').map(q => q.pi)), raised = new Set(S.ops.filter(q => q.t === 'grade').flatMap(q => q.on.map(w => w[0])));
  V.pipes.forEach((p, i) => { const b = base.pipes[i]; if (CF.heldP(b)) { assert.equal(p.p, b.p, `${name} pipe ${i} is in the ground`); return; } p.p.forEach(v => assert.ok(v.length === 3 && v.every(isFinite)));
    if (!jog.has(i)) { const e = p.p[p.p.length - 1], f = b.p[b.p.length - 1]; assert.ok(Math.hypot(p.p[0][0] - b.p[0][0], p.p[0][1] - b.p[0][1], e[0] - f[0], e[1] - f[1]) < 1e-9, 'ends stay in plan'); }
    if (raised.has(i)) { const dz = (q) => q[q.length - 1][2] - q[0][2], inner = (q) => q.length > 3 ? q.slice(1, -1) : q; if (Math.abs(dz(b.p)) > 0.05) assert.ok(dz(inner(p.p)) * dz(inner(b.p)) >= -1e-6, `${name} pipe ${i} still falls the same way`);
      p.p.forEach((v, k) => { const g = K.ground(v[0], v[1]), d = p.cf.prof[k] ? p.cf.prof[k][1] : 0; if (isFinite(g) && d > 0.01) { const c = g - v[2] - b.d / 24; assert.ok(c >= Math.min(b.sys === 'storm' ? 1 : 2, c + d - 0.02) - 0.02 || c > 0.9, `${name} pipe ${i} cover ${c}`); } }); } });
});
test('F7 putting one move back leaves it out of the next press', () => {
  const base = { pipes: [BK(line(0, 50, 200, 50, 100, 100, 8)), ST(24, line(100, 0, 100, 100, 100, 99, 2))], structs: [] }, S = CF.fixAll(base, O()), m = S.stages[0].moves[0], S2 = CF.fixAll(base, O({ skip: m.keys }));
  assert.equal(S2.stages.length + S2.ops.length + S2.treats.length, 0);
});
test('F8 a recorded detail never hides a worse clash: put a move back and its crossing is open again', () => {
  const base = { pipes: [W('Domestic 8', 8, line(0, 50, 100, 50, 100, 100, 4)), SW(8, line(50, 0, 50, 100, 101.9, 101.4, 2))], structs: [] }, o = O(), S = CF.fixAll(base, o), t = { x: 50, y: 50, pa: 0, pb: 1, si: null, st: 'rule', clr: 1.0, t: 'casing', why: 'x' };
  assert.ok(CF.treatOf({ treats: [t] }, { x: 50, y: 50, pa: 0, pb: 1, st: 'rule', clr: 1.0 }, 1)); assert.equal(CF.treatOf({ treats: [t] }, { x: 50, y: 50, pa: 0, pb: 1, st: 'clash', clr: -0.5 }, 1), null); assert.equal(CF.treatOf({ treats: [t] }, { x: 50, y: 50, pa: 0, pb: 1, st: 'rule', clr: 0.9 }, 1), null); assert.ok(S);
});
test('F9 a regrade keeps the step drawn at a manhole, and a short piece with no manhole is not lifted on its own', () => {
  const P = [[0, 50, 104], [100, 50, 103], [100, 50, 102.5], [200, 50, 99.5]], U = { pipes: [ST(24, P)], structs: [] }; U.pipes[0] = Object.assign({}, U.pipes[0]);
  const V = { pipes: [Object.assign({}, U.pipes[0])], structs: [] }; CF.applyAll(V, U, { moves: [], ops: [{ id: 'op1', t: 'grade', on: [[0, 100, 0, 200, -0.5]] }] }, O()); assert.deepEqual(V.pipes[0].p, [[0, 50, 104], [100, 50, 103], [100, 50, 102.5], [200, 50, 99]]);
  const C = { pipes: [ST(24, line(0, 50, 90, 50, 101, 100.6, 2)), ST(24, line(90, 50, 95, 50, 100.6, 100.5, 1)), ST(24, line(95, 50, 200, 50, 100.5, 100, 2)), SW(8, line(92, 0, 92, 100, 99.4, 99, 2), { how: 'as-built survey shots' })], structs: [] }, a = all(C, O()); assert.deepEqual(a.V.pipes[1].p, C.pipes[1].p); assert.equal(a.open.length, 0);
});
test('F10 lines lying in each other lengthwise and pipes through the corner of a box are on the list, and the button works on them', () => {
  const a0 = { pipes: [W('Fire 12', 12, line(0, 50, 400, 50, 104, 104, 4)), BK(line(100, 50.5, 300, 50.5, 104, 104, 4), { w: 4, d: 36 })], structs: [] }; assert.equal(CF.find(a0, O()).rows.length, 0); const L = CF.findAll(a0, O()).rows; assert.equal(L.length, 1); assert.equal(L[0].kind, 'alongside'); assert.ok(L[0].along > 190);
  const a = all(a0, O()); assert.equal(a.rows.length, 0); assert.equal(a.S.ops[0].t, 'jog'); assert.equal(CF.solid(a.V, [0, 1], [], 1).size, 0);
  const c0 = { pipes: [W('Fire 12', 12, line(0, 0, 200, 200, 100, 100, 4))], structs: [{ sys: 'storm', x: 100, y: 108, w: 10, top: 108, bot: 95, shape: 'box', id: 'B' }] }; assert.equal(CF.find(c0, O()).rows.length, 0); assert.equal(CF.findAll(c0, O()).rows.length, 1); assert.equal(all(c0, O()).rows.length, 0);
});
test('F11 putting one jog back leaves the next jog on the same line where it was', () => {
  const st = (x, id) => ({ sys: 'storm', x, y: 51, w: 12, top: 108, bot: 95, shape: 'box', id }), base = { pipes: [W('Fire 12', 12, line(0, 50, 500, 50, 100, 100, 10))], structs: [st(100, 'J1'), st(300, 'J2')] }, { S } = all(base, O()); const j = S.ops.filter(q => q.t === 'jog'); assert.equal(j.length, 2);
  const bend = (S1) => { const V = ctx.copyU(base); CF.applyAll(V, base, S1, O()); return V.pipes[0].cf.bends.map(b => +b[0].toFixed(2)); }, first = j[0].x < j[1].x ? j[0] : j[1], late = bend(S).filter(x => x > 200), T = JSON.parse(JSON.stringify(S)); CF.dropMove(T, T.ops.find(q => q.id === first.id)); assert.deepEqual(bend(T), late);
});
test('F12 the inline page scripts parse', () => { for (const m of html.matchAll(/<script(?![^>]*\bsrc=)(?![^>]*type="(?!text\/javascript|module))[^>]*>([\s\S]*?)<\/script>/g)) new Function(m[1].replace(/^\s*import .*$/gm, '')); });
