// Duct bank pull checks: the ENGX block in index.html (between ENGX-LIB-BEGIN and ENGX-LIB-END) run on worked examples and on the AUS02 job file.
// Worked values come from the formulas as printed in the Southwire 600 V installation guide and the CED E08-008 course (see ENGX.REF.pull*).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const block = /\/\/ ENGX-LIB-BEGIN[\s\S]*?\/\/ ENGX-LIB-END/.exec(src);
const sandbox = {};
new Function("globalThis", "window", block[0])(sandbox, undefined);
const X = sandbox.ENGX;
const near = (got, want, tol, msg) => assert.ok(Math.abs(got - want) <= tol, `${msg || ""} got ${got}, want ${want} +/- ${tol}`);

test("the pull functions and tables are exported", () => {
  ["pullGeom", "pullJob", "pullTension", "pullAdd", "wcf", "swbp", "clearance", "boxNeed", "parseVault", "allowTension"].forEach(k => assert.equal(typeof X[k], "function", k));
  ["pullBends", "pullStress", "pullArea", "pullFriction", "pullEq", "pullSWBP", "pullFit", "pvc40", "pullBendR", "pullBox"].forEach(k => {
    const R = X.REF[k]; assert.ok(R && R.title && R.src && R.cols && R.rows.length, k);
    assert.ok(R.checked === false || /^\d{4}-\d{2}-\d{2}$/.test(R.checked), k + " has a checked date or false");
  });
  assert.equal(X.PULL_D.limPower, 270);
  assert.equal(X.PULL_D.limComm, 270);
});

test("allowable tension on conductors: Southwire 600 V guide examples", () => {
  assert.equal(X.cmilOf("4/0"), 211600); assert.equal(X.cmilOf("6 AWG"), 26240); assert.equal(X.cmilOf("#2"), 66360); assert.equal(X.cmilOf("500 kcmil"), 500000); assert.equal(X.cmilOf("750"), 750000); assert.equal(X.cmilOf("abc"), null);
  near(X.allowTension("cu", 211600, 1), 1693, 0.5, "one 4/0 copper");          // guide: Tc = 0.008 x 211,600 = 1,693 lb
  near(X.allowTension("cu", 211600, 2), 3386, 1, "two 4/0 copper");            // guide: 3,386 lb
  near(X.allowTension("cu", 26240, 4), 672, 0.5, "four 6 AWG copper");          // guide: 0.8 x 4 x 210 = 672 lb
  near(X.allowTension("al8000", 211600, 3), 3 * 0.006 * 211600, 1e-6);
  assert.equal(X.allowTension("", 211600, 3), null);
});

test("weight correction factor and sidewall bearing pressure", () => {
  // D = 4 in, d = 1.2 in: d/(D-d) = 0.428571; D/d = 3.33, so three cables cradle
  near(X.wcf(1, 4, 1.2).w, 1, 1e-12);
  near(X.wcf(2, 4, 1.2).w, 1 / Math.sqrt(1 - 0.428571 ** 2), 1e-5); assert.equal(X.wcf(2, 4, 1.2).cfg, "triangular");
  near(X.wcf(3, 4, 1.2).w, 1.244898, 1e-5); assert.equal(X.wcf(3, 4, 1.2).cfg, "cradled");
  near(X.wcf(3, 2.8, 1.2).w, 1 / Math.sqrt(1 - (1.2 / 1.6) ** 2), 1e-6); assert.equal(X.wcf(3, 2.8, 1.2).cfg, "triangular");   // D/d 2.33 < 2.5
  near(X.wcf(4, 4, 1.2).w, 1.4, 1e-12);
  near(X.swbp("single", 1, 1000, 3), 333.33, 0.01);
  near(X.swbp("triangular", 1.1068, 1000, 3), 184.47, 0.01);
  near(X.swbp("cradled", 1.244898, 1000, 3), 192.74, 0.01);
  assert.equal(X.swbp("single", 1, 1000, null), null);
});

test("pulling tension: straights, slopes and the capstan bend", () => {
  const W = 2, f = 0.5;
  near(X.pullTension([{ t: "s", L: 100, dz: 0 }], W, f, 1, 0)[0], 100, 1e-9, "level: w f W L");
  near(X.pullTension([{ t: "s", L: 100, dz: 10 }], W, f, 1, 0)[0], 120, 1e-9, "up: W (dz + w f L)");
  near(X.pullTension([{ t: "s", L: 100, dz: -10 }], W, f, 1, 0)[0], 80, 1e-9, "down: W (w f L - dz)");
  near(X.pullTension([{ t: "s", L: 10, dz: -10 }], W, f, 1, 0)[0], 0, 1e-9, "steep downhill never goes below 0");
  const T = X.pullTension([{ t: "s", L: 100, dz: 0 }, { t: "b", th: Math.PI / 2 }], W, f, 1, 0);
  near(T[1], 100 * Math.exp(0.5 * Math.PI / 2), 1e-9, "90 deg bend: Tin e^(w f theta)"); near(T[1], 219.33, 0.01);
  near(X.pullTension([{ t: "b", th: Math.PI / 2 }], W, f, 1.2, 50)[0], 50 * Math.exp(1.2 * 0.5 * Math.PI / 2), 1e-9, "w in the exponent");
  const ev = [{ t: "s", L: 100, dz: 5 }, { t: "b", th: 1 }, { t: "s", L: 50, dz: -2 }];
  const back = X.pullTension(X.revEvents(ev), W, f, 1, 0); near(back[back.length - 1], (2 * (2 + 25)) * Math.exp(0.5) + 2 * (50 - 5), 1e-9, "reverse runs the other way with the rise flipped");
});

test("jam ratio, clearance, fill, conduit and cable bend radius", () => {
  assert.equal(X.jamRisk(3, 2.9, 1), true); assert.equal(X.jamRisk(3, 3.2, 1), false); assert.equal(X.jamRisk(1, 2.9, 1), false);
  near(X.clearance(1, 4, 1), 2.95, 1e-9);
  near(X.clearance(3, 4, 1), 2 - 1.366 * 1.05 + 0.5 * 2.95 * Math.sqrt(1 - (1.05 / 2.95) ** 2), 1e-9); near(X.clearance(3, 4, 1), 1.9441, 1e-4);
  near(X.fillPct(3, 4, 1), 18.75, 1e-9); assert.equal(X.fillLim(1), 53); assert.equal(X.fillLim(2), 31); assert.equal(X.fillLim(3), 40);
  assert.equal(X.pvcID(4), 3.998); assert.equal(X.pvcID(5), 5.016); assert.equal(X.pvcID(7), null);
  near(X.minBendR("lv", 1.5, ""), 0.625, 1e-9); near(X.minBendR("lv", 0.8, ""), 4 * 0.8 / 12, 1e-9); near(X.minBendR("mv", 1.5, "yes"), 1.5, 1e-9); near(X.minBendR("mv", 1.5, "no"), 1.0, 1e-9); near(X.minBendR("mv", 1.5, ""), 1.5, 1e-9);
});

test("pull point size: labels and NEC 314.28 / 314.71 needs", () => {
  assert.deepEqual(X.parseVault("10'x5' electrical vault"), { L: 10, W: 5 }); assert.deepEqual(X.parseVault("8'x6' telecom vault"), { L: 8, W: 6 });
  assert.deepEqual(X.parseVault("4 x 9 ft fiber vault"), { L: 9, W: 4 }); assert.equal(X.parseVault("STRU-33 (type not labeled)"), null); assert.equal(X.parseVault(""), null);
  assert.equal(X.boxNeed("lv", "straight", 5, 2), 40);          // 8 x 5 in
  assert.equal(X.boxNeed("lv", "angle", 5, 2), 35);             // 6 x 5 + 5
  assert.equal(X.boxNeed("comm", "angle", 4, 12), 68);          // 6 x 4 + 11 x 4
  assert.equal(X.boxNeed("mv", "straight", 5, 2, 1.5, 12, "yes"), 72); assert.equal(X.boxNeed("mv", "straight", 5, 2, 1.5, 12, "no"), 48);
  assert.equal(X.boxNeed("mv", "angle", 5, 2, 1.5, 12), 36 * 1.5 + 11 * 1.5);
  assert.equal(X.boxNeed("mv", "straight", 5, 2, null, 12), null);
  assert.equal(X.classify("(96) 4\" Fiber Duct Bank Line", "elec", 4).cls, "comm"); assert.equal(X.classify("MV NORTH LINE C2.1", "elec", 6).cls, "mv"); assert.equal(X.classify("Electric Line 1B", "elec", 5).cls, "mv"); assert.equal(X.classify("E-1", "elec", 4).cls, "lv");
  assert.equal(X.fmtSta(100), "1+00.0"); assert.equal(X.fmtSta(4652.5), "46+52.5");
});

// A synthetic bank: 200 ft east, a 90 deg arc of radius 30 ft, 200 ft north, traced every 2 ft with +/-0.3 ft of noise, a 0.5 ft wiggle,
// and a 3 ft drop in the profile over 6 ft (two vertical bends of atan(0.5) = 26.6 deg).
function synth() {
  const P = [], noise = (k) => 0.3 * Math.sin(k * 2.399) * Math.cos(k * 0.731);
  let k = 0; const z = (s) => s < 300 ? 100 : s < 306 ? 100 - (s - 300) / 2 : 97;
  for (let s = 0; s <= 200; s += 2, k++) P.push([s, (s > 80 && s < 86 ? 0.5 : 0) + noise(k), z(s)]);
  const arc = Math.PI / 2 * 30; for (let a = 2; a < arc; a += 2, k++) { const t = a / 30; P.push([200 + 30 * Math.sin(t) + noise(k) * Math.sin(t), 30 - 30 * Math.cos(t), z(200 + a)]); }
  for (let s = 0; s <= 200; s += 2, k++) P.push([230 + noise(k), 30 + s, z(200 + arc + s)]);
  return P;
}

test("bend detection on a noisy trace: one 90 deg sweep, radius measured, wiggle dropped, profile offset found", () => {
  const G = X.pullGeom(synth(), {});
  const H = G.bends.filter(b => b.ax === "h"), V = G.bends.filter(b => b.ax === "v");
  assert.equal(H.length, 1, "one plan bend: " + JSON.stringify(H.map(b => b.deg)));
  near(H[0].deg, 90, 2.5, "plan bend angle"); near(H[0].R, 30, 6, "plan bend radius by external distance");
  assert.equal(V.length, 2, "two profile bends: " + JSON.stringify(V.map(b => b.deg)));
  V.forEach(b => near(b.deg, 26.57, 2, "profile bend"));
  near(G.L, 200 + Math.PI / 2 * 30 + 200, 6, "plan length");
});

test("added pull points: cut in the straight before the bend that would go over", () => {
  const B = [100, 200, 300, 400].map(s => ({ s, s0: s - 10, s1: s + 10, deg: 90 }));
  assert.deepEqual(X.pullAdd(B, 0, 500, 270).add, [350]);
  assert.deepEqual(X.pullAdd(B, 0, 500, 180).add, [250]);
  assert.deepEqual(X.pullAdd(B, 0, 500, 360).add, []);
  assert.equal(X.pullAdd([{ s: 50, s0: 40, s1: 60, deg: 300 }], 0, 100, 270).over, true);
});

test("AUS02: banks, sections and degrees from the job file", () => {
  const J = JSON.parse(fs.readFileSync(path.join(ROOT, "aus02.json"), "utf8"));
  const B = X.pullJob(J.util3d, J.cell, {}, () => ({}));
  assert.equal(B.length, 18, "20 traced pieces join into 18 banks (2B's tail, Telecom 1 + 1-1)");
  const by = (n) => B.find(b => b.name === n);
  assert.ok(by("Telecom Line 1 + Telecom Line 1-1"), "telecom line joined across its station break");
  const g1 = by("ELECTRIC LINE 1G"); assert.equal(g1.sections.length, 5); assert.ok(g1.sections.every(s => s.deg <= 270));
  near(g1.sections[0].degH, 90, 1, "1G first section: one right-angle sweep"); assert.equal(g1.sections[2].deg, 0);
  const fib = B.find(b => /Fiber/.test(b.name)); assert.equal(fib.cls, "comm"); assert.equal(fib.sections.length, 1);
  // fiber: 270 deg once the end hook in vault (156) is left to the vault, plus a 30 deg plan detour at 27+07 that strays 1.7 ft off the line (R2-1)
  near(fib.sections[0].deg, 300, 1, "fiber line"); assert.equal(fib.atPP.length, 1); assert.equal(fib.atPP[0].inPP, "STRU-33 (156)");
  assert.equal(fib.sections[0].detours.length, 1); near(fib.sections[0].detours[0].deg, 30, 1); near(fib.sections[0].detours[0].exc, 1.74, 0.02);
  const b4 = by("Electric Line 4B"); assert.ok(b4.near.length >= 4, "4B runs beside 4R's vaults"); assert.equal(b4.sections.length, 1);
  B.forEach(b => b.sections.forEach(s => { assert.ok(s.tf.fwd > 0 && s.tf.rev > 0); assert.equal(s.T, null, "no tension without cable data"); }));
  B.forEach(b => b.sections.forEach(s => { assert.equal(s.parts.length, s.add.length + 1); assert.ok(!s.over || s.noRoom.length, `${b.name} ${s.staA}: every part within the limit, or no room listed`);
    s.add.forEach(a => s.bends.forEach(x => assert.ok(!(a.s > x.s0 + 1e-6 && a.s < x.s1 - 1e-6), `${b.name}: added ${a.sta} is not inside a sweep`))); }));
});


// Audit round 1 fixes ------------------------------------------------------------------------------------------------------------------------
const job = (f) => { const p = path.join(ROOT, f); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null; };
function trace(segs) {   // straight runs between corners, every 2 ft: segs = [[x, y], ...] corner points
  const P = []; for (let k = 0; k + 1 < segs.length; k++) { const [a, b] = [segs[k], segs[k + 1]], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.round(L / 2));
    for (let i = k ? 1 : 0; i <= n; i++) P.push([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n, 100]); } return P;
}

test("D1: a trace that overshoots a corner and hooks back counts once at its net angle", () => {
  // east 100 ft, overshoot 1.5 ft past the corner and 0.8 ft to the right, back to the corner line, north 100 ft
  const G = X.pullGeom(trace([[0, 0], [100, 0], [101.5, -0.8], [100, 2], [100, 100]]), {});
  const H = G.bends.filter(b => b.ax === "h");
  assert.equal(H.length, 1, JSON.stringify(H.map(b => b.hand * b.deg))); near(H[0].deg, 90, 3); assert.ok(H[0].hook && H[0].hook.n >= 2 && H[0].hook.raw > H[0].deg + 3);
  // a built reverse curve: 30 deg right for 40 ft (20 ft sideways), then left to north: kept as two bends
  const R = X.pullGeom(trace([[0, 0], [100, 0], [134.6, -20], [134.6, 100]]), {}).bends.filter(b => b.ax === "h");
  assert.equal(R.length, 2); assert.ok(R.every(b => !b.hook)); near(R.reduce((t, b) => t + b.deg, 0), 150, 3);
  // a hook tolerance of 0 turns the merge off
  assert.ok(X.pullGeom(trace([[0, 0], [100, 0], [101.5, -0.8], [100, 2], [100, 100]]), { hookH: 0 }).bends.filter(b => b.ax === "h").length >= 2);
});

test("D1 on AUS02: 2R's corner counts 88 deg, not 150", () => {
  const J = job("aus02.json"); const B = X.pullJob(J.util3d, J.cell, {}, () => ({})), r2 = B.find(b => b.name === "Electric Line 2R");
  near(r2.sections[0].degH, 88.3, 1); assert.ok(r2.G.bends.some(x => x.hook)); assert.ok(B.every(b => b.G.bends.every(x => x.ax !== "h" || x.deg <= 120)), "no plan bend over 120 deg once hooks are merged");
});

test("D2: a typed sweep radius replaces trace corners and narrower traced radii", () => {
  const J = job("aus02.json"), I = { cls: "mv", n: 3, od: 1.5, wt: 1.2, size: "500 kcmil", mat: "cu", R: 25 };
  const B = X.pullJob(J.util3d, J.cell, {}, () => I); let n = 0;
  B.forEach(b => b.sections.forEach(s => s.sw.forEach(q => { n++; assert.ok(q.R >= 25, `${b.name} ${q.B.sta}: radius used ${q.R}`); assert.ok(q.Rsrc === "typed" || (q.Rsrc === "measured" && q.B.R >= 25)); })));
  assert.ok(n > 50);
  const y = B.find(b => /1Y/.test(b.name)).sections[0].sw.find(q => q.B.ax === "h"); assert.equal(y.R, 25); assert.equal(y.Rsrc, "typed");
  const B0 = X.pullJob(J.util3d, J.cell, {}, () => Object.assign({}, I, { R: undefined }));
  B0.forEach(b => b.sections.forEach(s => s.sw.forEach(q => assert.ok(q.R == null || q.R >= X.PULL_D.rCorner, "a trace corner is not used as a radius"))));
});

test("D3: an end off a structure carries an assumed riser that a typed value replaces", () => {
  const J = job("aus02.json"), B = X.pullJob(J.util3d, J.cell, {}, () => ({}));
  const r3 = B.find(b => b.name === "ELECTRIC LINE 3R"), last = r3.sections[r3.sections.length - 1];
  assert.equal(r3.risers[0], null, "3R starts at a vault: no riser"); assert.equal(r3.risers[1].deg, 90); assert.ok(r3.risers[1].assumed);
  near(last.deg, 348, 1, "258 traced + 90 riser"); assert.ok(last.deg > 270);
  const B2 = X.pullJob(J.util3d, J.cell, {}, (nm) => nm === "ELECTRIC LINE 3R" ? { rB: 0 } : {}), last2 = B2.find(b => b.name === "ELECTRIC LINE 3R").sections.slice(-1)[0];
  near(last2.deg, 258, 1); assert.equal(last2.risers.length, 0);
  const b2 = B.find(b => b.name === "Electric Line 2B"); near(b2.sections[0].deg, 345, 1, "2B: 165 traced + two risers");
  const ev = X.pullEvents(r3.G, last.a, last.b, last.bends); assert.equal(ev[ev.length - 2].t, "b"); near(ev[ev.length - 2].th, Math.PI / 2, 1e-9, "the riser is in the tension");
});

test("D4: added pull points sit in straights and leave every part within the limit", () => {
  // two bends that run into each other: no straight between them, so the cut goes into the earlier straight
  const B = [{ s: 100, s0: 90, s1: 110, deg: 90 }, { s: 200, s0: 190, s1: 210, deg: 90 }, { s: 215, s0: 210, s1: 220, deg: 90 }, { s: 228, s0: 220, s1: 236, deg: 90 }];
  const r = X.pullAdd(B, 0, 300, 270); assert.deepEqual(r.add, [150]); assert.deepEqual(r.parts.map(p => p.deg), [90, 270]); assert.equal(r.over, false);
  const r2 = X.pullAdd(B.slice(1).concat([{ s: 240, s0: 236, s1: 244, deg: 90 }]), 0, 300, 270); assert.equal(r2.add.length, 0); assert.equal(r2.over, true); assert.equal(r2.stuck.length, 1);
  assert.equal(X.pullAdd([{ s: 50, s0: 40, s1: 60, deg: 300 }], 0, 100, 270).single, true);
  const T = job("tesla_dc.json"); if (!T) return;
  X.pullJob(T.util3d, T.cell, {}, () => ({})).forEach(b => b.sections.forEach(s => {
    s.add.forEach(a => { assert.ok(a.s > s.a + 0.4 && a.s < s.b - 0.4, `${b.name}: ${a.sta} is not on a section end`); s.bends.forEach(x => assert.ok(!(a.s > x.s0 + 1e-6 && a.s < x.s1 - 1e-6), `${b.name}: ${a.sta} inside a sweep`)); });
    if (!s.stuck.length) assert.ok(s.parts.every(p => p.deg <= s.lim + X.PULL_D.degTol + 1e-6), `${b.name} ${s.staA}`); }));
});

test("D5: a gap in the trace is bridged and listed, not a pull point", () => {
  const T = job("tesla_dc.json"); if (!T) return; const B = X.pullJob(T.util3d, T.cell, {}, () => ({}));
  assert.ok(B.some(b => b.gaps.length)); B.forEach(b => b.sections.forEach(s => { assert.ok(!(s.from && s.from.gap) && !(s.to && s.to.gap)); }));
  const n = B.reduce((t, b) => t + b.gaps.length, 0), m = B.reduce((t, b) => t + b.sections.reduce((u, s) => u + s.gaps.length, 0), 0); assert.equal(m, n, "each gap is listed in its section");
});

test("D6: a turn inside a structure is listed with it and not counted", () => {
  const J = job("lytle_project1.json"); if (!J) return; const B = X.pullJob(J.util3d, J.cell, {}, () => ({}));
  const all = B.flatMap(b => b.atPP.map(x => ({ b, x }))); assert.ok(all.length > 0);
  all.forEach(({ b, x }) => { const p = b.pp.find(p => p.st && (p.st.id || "unnamed structure") === x.inPP && Math.abs(p.s - x.s) <= p.half + 1e-9); assert.ok(p, "within half the structure");
    b.sections.forEach(s => assert.ok(!s.bends.includes(x), "not counted")); });
});

test("D7: a typed configuration replaces the D/d rule; triplexed is triangular and not checked for jamming", () => {
  const x = 1.2 / (4 - 1.2); near(X.wcf(3, 4, 1.2, "triplexed").w, 1 / Math.sqrt(1 - x * x), 1e-9); assert.equal(X.wcf(3, 4, 1.2, "triplexed").cfg, "triplexed");
  assert.equal(X.wcf(3, 2.8, 1.2, "cradled").cfg, "cradled"); assert.equal(X.wcf(3, 4, 1.2, "").cfg, "cradled"); assert.equal(X.wcf(4, 4, 1.2, "triplexed").cfg, "complex");
  near(X.swbp("triplexed", 1.1068, 1000, 3), 184.47, 0.01);
  const J = job("aus02.json"), base = { cls: "mv", n: 3, od: 1.73, wt: 1.2, size: "500 kcmil", mat: "cu" };   // 5.016 / 1.73 = 2.90, in the jamming range
  const jam = (cfg) => X.pullJob(J.util3d, J.cell, {}, () => Object.assign({ cfg }, base))[1].cable;
  assert.equal(jam("").jamRisk, true); assert.equal(jam("triplexed").jamRisk, false); assert.equal(jam("triplexed").wc.cfg, "triplexed");
});


// Audit round 2 fixes ------------------------------------------------------------------------------------------------------------------------
function traceZ(segs) {   // like trace, with z: segs = [[x, y, z], ...]
  const P = []; for (let k = 0; k + 1 < segs.length; k++) { const [a, b] = [segs[k], segs[k + 1]], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.round(L / 2));
    for (let i = k ? 1 : 0; i <= n; i++) P.push([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n, a[2] + (b[2] - a[2]) * i / n]); } return P;
}

test("R2-1: a detour or dip that leaves the line and comes back is counted; a wiggle within the spike distance is dropped and listed", () => {
  // plan: out 5 ft over 5 ft at 45 deg, 10 ft along, back at 45 deg
  const G1 = X.pullGeom(trace([[0, 0], [100, 0], [105, 5], [115, 5], [120, 0], [220, 0]]), {}), H1 = G1.bends.filter(b => b.ax === "h");
  near(H1.reduce((t, b) => t + b.deg, 0), 180, 4, "four 45 deg bends"); assert.equal(G1.spikes.h.runs.length, 0); assert.equal(G1.spikes.h.kept.length, 1); near(G1.spikes.h.kept[0].exc, 5, 0.3);
  // plan: a 10 ft x 40 ft detour
  const H2 = X.pullGeom(trace([[0, 0], [100, 0], [100, 10], [140, 10], [140, 0], [240, 0]]), {}).bends.filter(b => b.ax === "h"); near(H2.reduce((t, b) => t + b.deg, 0), 360, 6);
  // profile: down 5 ft over 5 ft under a crossing, 10 ft along, back up
  const G3 = X.pullGeom(traceZ([[0, 0, 100], [100, 0, 100], [105, 0, 95], [115, 0, 95], [120, 0, 100], [220, 0, 100]]), {}), V3 = G3.bends.filter(b => b.ax === "v");
  near(V3.reduce((t, b) => t + b.deg, 0), 180, 4); assert.equal(G3.spikes.v.kept.length, 1); assert.equal(G3.spikes.v.runs.length, 0);
  // plan: a one-point wiggle 1.3 ft off the line (past the 1 ft plan tolerance, inside the 1.5 ft spike distance) is noise: dropped and listed
  const G4 = X.pullGeom(trace([[0, 0], [100, 0], [102, 1.3], [104, 0], [200, 0]]), {});
  assert.equal(G4.bends.filter(b => b.ax === "h").length, 0); assert.equal(G4.spikes.h.runs.length, 1); near(G4.spikes.h.runs[0].exc, 1.3, 0.05);
  // a one-point spike just past the spike distance cannot be built (R3-2): dropped, not kept
  const G5 = X.pullGeom(trace([[0, 0], [100, 0], [102, 1.6], [104, 0], [200, 0]]), {}); assert.equal(G5.spikes.h.kept.length, 0, "1.6 ft one-point spike: dropped"); assert.equal(G5.spikes.h.runs.length, 1);
  // Lytle E-5's dips are counted
  const J = job("lytle_project1.json"); if (!J) return; const e5 = X.pullJob(J.util3d, J.cell, {}, () => ({})).find(b => b.name === "E-5");
  const at = (sta) => e5.sections.find(s => Math.abs(s.staA - sta) < 1); near(at(888.4).deg, 192, 1); near(at(1249.1).deg, 220, 1); near(at(1970.3).deg, 144, 1);
  assert.ok(e5.sections.every(s => s.detours.every(q => q.exc > X.PULL_D.jogV)));
});

test("R2-2: an added pull point needs a straight as long as the pull point; next to a riser it sits at the riser's foot", () => {
  const B = [{ s: 100, s0: 90, s1: 110, deg: 90 }, { s: 200, s0: 190, s1: 210, deg: 90 }, { s: 380, s0: 375, s1: 388, deg: 90 }, { s: 400, s0: 400, s1: 400, deg: 90, riser: "end" }];
  const r = X.pullAdd(B, 0, 400, 270, { len: 10 }); assert.deepEqual(r.add, [395]); assert.equal(r.at[0].kind, "riser"); assert.deepEqual(r.parts.map(p => p.deg), [270, 90]);
  const r2 = X.pullAdd(B, 0, 400, 270, { len: 15 }); assert.deepEqual(r2.add, [292.5]); assert.equal(r2.at[0].kind, "straight"); assert.deepEqual(r2.parts.map(p => p.deg), [180, 180]);
  const C = [100, 110, 120, 130].map(s => ({ s, s0: s - 5, s1: s + 5, deg: 90 })), r3 = X.pullAdd(C, 0, 300, 270, { len: 10 });
  assert.equal(r3.add.length, 0); assert.equal(r3.over, true); assert.equal(r3.noRoom.length, 1); assert.equal(r3.noRoom[0].room, 0);
  // the structure at the section start takes ea ft: a straight of 12 ft from it leaves 7 ft, too short for a 10 ft box
  const r4 = X.pullAdd([{ s: 15, s0: 12, s1: 18, deg: 180 }, { s: 50, s0: 45, s1: 55, deg: 180 }], 0, 100, 270, { len: 10, ea: 5 }); assert.deepEqual(r4.add, [31.5]);
  const r5 = X.pullAdd([{ s: 15, s0: 12, s1: 18, deg: 180 }, { s: 28, s0: 25, s1: 31, deg: 180 }], 0, 100, 270, { len: 10, ea: 5 }); assert.equal(r5.add.length, 0); assert.equal(r5.noRoom.length, 1);
  // AUS02: every added point's box fits in its straight and clear of the section-end structure
  const J = job("aus02.json"), A = X.pullJob(J.util3d, J.cell, {}, () => ({})); let n = 0;
  A.forEach(b => { assert.ok(b.box.len > 0); b.sections.forEach(s => s.add.forEach(a => { n++; const lo = Math.max(s.a + (s.from && s.from.st ? s.from.half : 0), ...s.bends.filter(x => x.s1 <= a.s + 1e-6).map(x => x.s1)), hi = Math.min(s.b - (s.to && s.to.st ? s.to.half : 0), ...s.bends.filter(x => x.s0 >= a.s - 1e-6).map(x => x.s0));
    assert.ok(a.s - s.box.len / 2 >= lo - 1e-6 && a.s + s.box.len / 2 <= hi + 1e-6, `${b.name} ${a.sta}: ${s.box.len} ft box in ${lo}..${hi}`); })); });
  assert.ok(n > 10);
  assert.equal(A.find(b => b.name === "ELECTRIC LINE 3R").box.len, 10, "MV banks take the job's 10'x5' MV vaults");
});

test("R2-3: a turn inside a structure is listed in one section only", () => {
  const J = job("lytle_project1.json"); if (!J) return; const B = X.pullJob(J.util3d, J.cell, {}, () => ({}));
  B.forEach(b => assert.equal(b.sections.reduce((t, s) => t + s.atPP.length, 0), b.atPP.length, b.name));
  assert.equal(B.reduce((t, b) => t + b.atPP.length, 0), 11);
});

test("R2-4: one tolerance for the limit and for added pull points", () => {
  const U = job("unicorn.json"); if (!U) return; const B = X.pullJob(U.util3d, U.cell, {}, () => ({})); let n = 0;
  B.forEach(b => b.sections.forEach(s => { if (s.deg > s.lim && s.deg <= s.lim + X.PULL_D.degTol) { n++; assert.equal(s.add.length, 0, `${b.name} ${s.deg}`); assert.equal(s.over, false); } if (s.deg > s.lim + X.PULL_D.degTol) assert.ok(s.add.length || s.noRoom.length, `${b.name} ${s.staA}`); }));
  assert.ok(n >= 6);
});

test("R2-5: an end riser beside a structure the bank does not reach names that structure", () => {
  const J = job("aus02.json"), B = X.pullJob(J.util3d, J.cell, {}, () => ({})), by = (n) => B.find(b => b.name === n);
  const y2 = by("ELECTRIC LINE 2Y").risers[1]; assert.equal(y2.near.id, "STRU-33 (315)"); near(y2.near.d, 7.6, 0.1);
  assert.equal(by("ELECTRIC LINE 3G").risers[0].near.id, "STRU-33 (303)"); assert.equal(by("ELECTRIC LINE 3G").risers[1].near.id, "STRU-33 (309)");
  const r2 = by("Electric Line 2R").risers[0]; assert.equal(r2.near.id, "STRU-33 (198)"); near(r2.near.d, 14.0, 0.1);
  assert.equal(by("Electric Line 1B").risers[0].near, null);
});


// Audit round 3 fixes ------------------------------------------------------------------------------------------------------------------------
test("R3-1: with pull points added, each part is its own pull with its own tension and sidewall pressure", () => {
  const J = job("aus02.json"), I = { cls: "mv", n: 3, size: "500 kcmil", mat: "cu", od: 1.5, wt: 1.8, R: 3 };
  const B = X.pullJob(J.util3d, J.cell, {}, (nm) => nm === "Electric Line 4B" || nm === "Electric Line 1R" ? I : {}); let n = 0;
  ["Electric Line 4B", "Electric Line 1R"].forEach(nm => { const b = B.find(b => b.name === nm), s = b.sections.find(s => s.add.length); assert.ok(s, nm + " has added pull points");
    near(s.parts.reduce((t, p) => t + p.L, 0), s.L, 1e-6, nm + ": parts cover the section");
    s.parts.forEach(p => { n++; assert.ok(p.T && p.sw && p.tf, "part worked"); assert.ok(Math.max(p.T.fwd, p.T.rev) < Math.min(s.T.fwd, s.T.rev), `${nm} part ${p.staA}: ${p.T.fwd} under the section as drawn ${s.T.fwd}`);
      // the part's own events, from 25 W at its start
      const ev = X.pullEvents(b.G, p.a, p.b, p.bends), w = b.cable.wc.w, W = b.cable.W, T = X.pullTension(ev, W, b.cable.f, w, 25 * W);
      near(p.T.fwd, T[T.length - 1], 1e-6 * T[T.length - 1]); const Tr = X.pullTension(X.revEvents(ev), W, b.cable.f, w, 25 * W); near(p.T.rev, Tr[Tr.length - 1], 1e-6 * Tr[Tr.length - 1]);
      assert.equal(p.sw.length, p.bends.length); near(p.deg, p.bends.reduce((t, x) => t + x.deg, 0), 1e-9); }); });
  assert.ok(n >= 10);
  const r1 = B.find(b => b.name === "Electric Line 1R").sections[0]; assert.ok(r1.T.fwd > 1e8, "as drawn the 1,368 deg section cannot be pulled"); assert.ok(r1.parts.every(p => Math.max(p.T.fwd, p.T.rev) < 25000));
  B.forEach(b => b.sections.forEach(s => { if (!s.add.length) assert.ok(!s.parts[0].tf, "a section with no added point keeps its own values only"); }));
});

test("R3-2: a detour is counted only where it could be built; spikes and turns on top of each other are dropped", () => {
  [2, 3].forEach(e => { const G = X.pullGeom(trace([[0, 0], [100, 0], [102, e], [104, 0], [200, 0]]), {}); assert.equal(G.bends.filter(b => b.ax === "h").length, 0, e + " ft spike");
    assert.equal(G.spikes.h.runs.length, 1); assert.ok(G.spikes.h.runs[0].why === "lone" || G.spikes.h.runs[0].why === "tight"); });
  // a sparse trace: one vertex 3 ft off with neighbours 10 ft away is a gentle V that can be built: counted
  const V = X.pullGeom([[0, 0, 100], [50, 0, 100], [100, 0, 100], [110, 3, 100], [120, 0, 100], [170, 0, 100], [220, 0, 100]], {});
  near(V.bends.reduce((t, b) => t + b.deg, 0), 4 * Math.atan(0.3) * 180 / Math.PI, 1); assert.equal(V.spikes.h.kept.length, 1);
  // AUS02 4G 7+61: two traced points 1.51 and 1.52 ft off, two 65 deg turns at one station: a spike, the section is 0 deg
  const J = job("aus02.json"), B = X.pullJob(J.util3d, J.cell, {}, () => ({})), g4 = B.find(b => b.name === "ELECTRIC LINE 4G").sections.find(s => Math.abs(s.staA - 680.5) < 1);
  assert.equal(g4.deg, 0); assert.equal(g4.detours.length, 0); assert.ok(g4.spikes.some(q => q.why === "tight" && Math.abs(q.sta - 761.4) < 1));
  // the fiber's 30 deg detour over 29 ft is still counted
  const fib = B.find(b => /Fiber/.test(b.name)).sections[0]; near(fib.deg, 300, 1); assert.equal(fib.detours.length, 1);
  B.forEach(b => b.sections.forEach(s => s.detours.forEach(q => assert.ok(q.exc > X.PULL_D.jogH - 1e-9 || q.ax === "v"))));
});

test("R3-3: a basket grip is held to 1,000 lb for low voltage only; medium voltage needs the grip limit typed", () => {
  const U = { pipes: [{ sys: "elec", shape: "bank", cd: 5, cols: 2, rows: 2, line: "Test bank", p: [[0, 0, 100], [100, 0, 100]] }], structs: [] }, In = { n: 3, size: "500 kcmil", mat: "cu", od: 1.5, wt: 1.8, dev: "grip" };
  const k = (o) => X.pullJob(U, 1, {}, () => Object.assign({}, In, o))[0].cable;
  const mv = k({ cls: "mv" }); assert.equal(mv.Tmax, null); assert.equal(mv.devNeed, true); assert.equal(mv.devT, null); assert.equal(mv.Tc, 12000);
  assert.equal(k({ cls: "lv" }).Tmax, 1000); assert.equal(k({ cls: "mv", devT: 5000 }).Tmax, 5000); assert.equal(k({ cls: "mv", dev: "eye" }).Tmax, 10000); assert.equal(k({ cls: "mv", dev: "typed" }).Tmax, null);
  const G = X.REF.pullGrip; assert.ok(G && /CED/.test(G.src) && G.checked); assert.deepEqual(G.rows[0].slice(1), [10000, 5000, 20000]);
});

test("R3-4: room for an added pull point allows for the sweeps where the trace shows a point", () => {
  const J = job("aus02.json"), I = { cls: "mv", n: 3, size: "500 kcmil", mat: "cu", od: 1.5, wt: 1.8, R: 25 }, B = X.pullJob(J.util3d, J.cell, {}, () => I); let n = 0;
  B.forEach(b => b.sections.forEach(s => { assert.equal(s.sweep.R, 25); assert.equal(s.sweep.src, "typed sweep radius");
    s.add.forEach(a => s.bends.forEach(x => { if (x.riser || x.R >= 25) return; n++; const T = 25 * Math.tan(Math.min(x.deg, 150) * Math.PI / 360), h = s.box.len / 2;
      assert.ok(a.s - h >= Math.min(x.s1 + 1e-6, x.s + T) - 1e-6 || a.s + h <= Math.max(x.s0 - 1e-6, x.s - T) + 1e-6 || a.kind === "riser", `${b.name} ${a.sta}: box clear of the ${x.deg.toFixed(0)} deg sweep at ${x.sta}`); })); }));
  assert.ok(n > 20);
  const B0 = X.pullJob(J.util3d, J.cell, {}, () => ({})); B0.forEach(b => b.sections.forEach(s => { assert.equal(s.sweep.R, null); assert.equal(s.sweep.sized, false); }));
  // with the cable's least bend radius only (12 x 1.5 in = 1.5 ft, shielded MV)
  const B1 = X.pullJob(J.util3d, J.cell, {}, () => Object.assign({}, I, { R: undefined })); assert.equal(B1[0].sections[0].sweep.src, "the cable's least bend radius"); near(B1[0].sections[0].sweep.R, 1.5, 1e-9);
});
