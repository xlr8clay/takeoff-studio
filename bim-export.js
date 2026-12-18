/* bim-export.js - WPM Earthwork Takeoff Studio: the whole studio model to IFC4 (Reference View) and LandXML 1.2.
   Pipes, duct banks (with their conduits), structures, existing and finish grade surfaces, the areas and building pads.
   No DOM and no THREE here: index.html loads it as a plain script (window.BIMX) and the node tests require it.
   Spec: scratchpad spec_ifc.md (reviewed 2026-12-17), findings F1-F16. Every number below is either derived from the job,
   a definition (units), or marked "WPM default" for Clay to confirm. */
(function (root) {
  "use strict";
  const VERSION = "1.0.0";
  // Unit definitions (exact): international foot = 0.3048 m (1959 international yard and pound agreement);
  // US survey foot = 1200/3937 m (NIST; the unit of the Texas state plane grids these jobs are in).
  const FT_M = 0.3048, USFT_M = 1200 / 3937, DEG_RAD = Math.PI / 180;

  // WPM defaults (Clay to confirm; none is a code value):
  const DEF = {
    detail: "standard",          // surface detail: light | standard | full
    coords: "local",             // local (Revit) | world (Navisworks, Trimble Connect)
    pipeSolid: "segments",       // segments (IfcExtrudedAreaSolid per piece) | sweep (IfcSweptDiskSolid)
    format: "ifc+landxml",       // ifc | ifc+landxml
    pipes: true, structs: true, banks: true, conduits: "auto", eg: true, fg: true, areas: true, pads: true, marker: true,
    simplifyTol: 0.05,           // ft, 3D Douglas-Peucker tolerance on pipe paths (spec 3)
    dupTol: 0.01, minSeg: 0.02,  // ft, duplicate points and slivers dropped before writing
    conduitMax: 150000,          // conduit segments above which conduits default OFF (AUS02 has 68,536: about 27 MB of IFC with them, 1 s to write)
    maxBytes: 150e6              // estimated .ifc size above which the surface detail steps down (spec 5)
  };
  const DETAIL = { light: { fg: 60000, eg: 15000 }, standard: { fg: 200000, eg: 60000 }, full: { fg: 600000, eg: 200000 } };
  const STRUCT_W_DEFAULT = 4;      // ft, when a structure has no width: the page's plan drawing uses the same 4 ft
  const CONDUIT_SP = 0.625;        // ft centre spacing of conduits, as the page's 3D view (utils3D sp = 0.625); WPM default
  const SYSP = { storm: "ST", sewer: "SS", water: "W", reclaim: "RW", process: "PR", elec: "DB" };   // as the page's SYSP
  const SYSN0 = { storm: "Storm", sewer: "Sewer", water: "Water", elec: "Duct bank", reclaim: "Reclaimed", process: "Process" };
  const LAYER = { storm: "C-STRM-PIPE", sewer: "C-SSWR-PIPE", water: "C-WATR-PIPE", reclaim: "C-RCLM-PIPE", process: "C-PROC-PIPE", elec: "E-DUCT-BANK" };
  const SYSENUM = { storm: ["STORMWATER"], sewer: ["SEWAGE"], water: ["WATERSUPPLY"], reclaim: ["USERDEFINED", "RECLAIMED WATER"], process: ["USERDEFINED", "PROCESS"] };
  const U3C0 = { storm: 0x7a3fa0, sewer: 0x5f9a22, water: 0x2a8fd0, elec: 0xb13549, reclaim: 0x1f9e8f, process: 0xd9822b };
  const SOFT0 = (how) => /assum|placeholder|no label|min\w* (cover|depth)|no \w+ depths|cover held|ft to flowline/i.test(how || "");
  const MAT_RE = /\b(HDPE|RCP|RCB|PVC|C-?900|C-?909|DIP|DI|ductile|CPVC|steel|ADS|N-?12|CMP|PP)\b/i;

  // ------------------------------------------------------------------ STEP primitives
  function stepStr(s) {   // quoted STEP string: ' and \ doubled, anything outside 0x20-0x7E as \X2\HHHH\X0\ (UTF-16 units)
    s = s == null ? "" : String(s); let out = "'", run = "";
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 0x20 && c <= 0x7E) { if (run) { out += "\\X2\\" + run + "\\X0\\"; run = ""; } const ch = s[i]; out += ch === "'" ? "''" : ch === "\\" ? "\\\\" : ch; }
      else run += c.toString(16).toUpperCase().padStart(4, "0");
    }
    if (run) out += "\\X2\\" + run + "\\X0\\";
    return out + "'";
  }
  function stepReal(v, kind, key) {   // kind "d": 12 significant digits (directions, scale, ratios); else 4 decimals (coordinates, lengths)
    if (typeof v !== "number" || !isFinite(v)) throw new Error(`non-finite number${key ? " in " + key : ""}`);
    let s = kind === "d" ? v.toPrecision(12) : v.toFixed(4), exp = "";
    const e = s.search(/e/i); if (e >= 0) { exp = "E" + s.slice(e + 1).replace("+", ""); s = s.slice(0, e); }
    if (s.indexOf(".") < 0) s += ".";
    s = s.replace(/0+$/, ""); if (s === "-0." || s === "-.") s = "0.";
    return s + exp;
  }
  function cyrb128(str) {
    let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
    for (let i = 0, k; i < str.length; i++) { k = str.charCodeAt(i); h1 = h2 ^ Math.imul(h1 ^ k, 597399067); h2 = h3 ^ Math.imul(h2 ^ k, 2869860233); h3 = h4 ^ Math.imul(h3 ^ k, 951274213); h4 = h1 ^ Math.imul(h4 ^ k, 2716044179); }
    h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067); h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233); h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213); h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
    h1 ^= (h2 ^ h3 ^ h4); h2 ^= h1; h3 ^= h1; h4 ^= h1; return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
  }
  const G64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";
  function ifcGuid(seed) {   // 128-bit hash of the seed in IFC's 22-character base-64 form (first byte as 2 digits, then 5 x 3 bytes as 4 digits)
    const h = cyrb128(String(seed)), b = []; h.forEach(w => b.push((w >>> 24) & 255, (w >>> 16) & 255, (w >>> 8) & 255, w & 255));
    let s = G64[b[0] >> 6] + G64[b[0] & 63];
    for (let i = 1; i < 16; i += 3) { const n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2]; s += G64[(n >> 18) & 63] + G64[(n >> 12) & 63] + G64[(n >> 6) & 63] + G64[n & 63]; }
    return s;
  }

  // ------------------------------------------------------------------ geometry helpers
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], len = (a) => Math.hypot(a[0], a[1], a[2]);
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = len(a); return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]; };
  function hperp(d) { const c = cross([0, 0, 1], d); return len(c) < 1e-9 ? [1, 0, 0] : norm(c); }   // horizontal perpendicular (left of the run)
  function len2(P) { let L = 0; for (let i = 0; i + 1 < P.length; i++) L += Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]); return L; }
  function len3(P) { let L = 0; for (let i = 0; i + 1 < P.length; i++) L += len(sub(P[i + 1], P[i])); return L; }

  function fillZ(P) {   // non-finite z interpolated by 2D chainage from the nearest finite neighbours; null when no z at all
    const ok = P.map(q => isFinite(q[2])); if (!ok.some(Boolean)) return null; if (ok.every(Boolean)) return P;
    const s = [0]; for (let i = 1; i < P.length; i++) s.push(s[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
    return P.map((q, i) => { if (ok[i]) return q; let a = i - 1, b = i + 1; while (a >= 0 && !ok[a]) a--; while (b < P.length && !ok[b]) b++;
      const z = a < 0 ? P[b][2] : b >= P.length ? P[a][2] : P[a][2] + (P[b][2] - P[a][2]) * ((s[i] - s[a]) / Math.max(1e-9, s[b] - s[a])); return [q[0], q[1], z]; });
  }
  function simplify3D(P, tol, dupTol, minSeg) {   // drop near-duplicates, then iterative 3D Douglas-Peucker, then drop slivers; endpoints kept
    tol = tol == null ? DEF.simplifyTol : tol; dupTol = dupTol == null ? DEF.dupTol : dupTol; minSeg = minSeg == null ? DEF.minSeg : minSeg;
    const Q = []; for (const p of P) { if (!Q.length || len(sub(p, Q[Q.length - 1])) >= dupTol) Q.push(p); }
    if (Q.length && P.length && Q[Q.length - 1] !== P[P.length - 1] && Q.length > 1) Q[Q.length - 1] = P[P.length - 1];
    if (Q.length < 3) return Q.slice();
    const keep = new Uint8Array(Q.length); keep[0] = keep[Q.length - 1] = 1; const st = [[0, Q.length - 1]];
    while (st.length) { const [i, j] = st.pop(); if (j <= i + 1) continue; const a = Q[i], ab = sub(Q[j], a), L2 = dot(ab, ab); let dm = -1, im = -1;
      for (let k = i + 1; k < j; k++) { const ap = sub(Q[k], a), t = L2 > 1e-18 ? Math.max(0, Math.min(1, dot(ap, ab) / L2)) : 0, d = len(sub(ap, mul(ab, t))); if (d > dm) { dm = d; im = k; } }
      if (dm > tol) { keep[im] = 1; st.push([i, im], [im, j]); } }
    let R = Q.filter((q, k) => keep[k]);
    if (R.length > 2) { const S = [R[0]]; for (let k = 1; k < R.length - 1; k++) if (len(sub(R[k], S[S.length - 1])) >= minSeg) S.push(R[k]);
      const last = R[R.length - 1]; if (S.length > 1 && len(sub(last, S[S.length - 1])) < minSeg) S.pop(); S.push(last); R = S; }
    return R;
  }

  // Grid surface to a triangle mesh: every s-th row/col (plus the last), a quad with 4 valid corners -> 2 triangles on the flatter
  // diagonal, a quad with exactly 3 -> 1 triangle (keeps the limit edge). Vertices in local feet; tags per triangle from tagOf(k).
  function decimateGrid(z, nx, ny, valid, target, XY, tagOf) {
    let nv = 0; for (let k = 0; k < nx * ny; k++) if (valid(k)) nv++;
    const s = Math.max(1, Math.ceil(Math.sqrt(nv / Math.max(1, target))));
    const cols = [], rows = []; for (let c = 0; c < nx; c += s) cols.push(c); if (cols[cols.length - 1] !== nx - 1) cols.push(nx - 1);
    for (let r = 0; r < ny; r += s) rows.push(r); if (rows[rows.length - 1] !== ny - 1) rows.push(ny - 1);
    const idx = new Int32Array(cols.length * rows.length).fill(-1), xyz = [], tri = [], tags = [];
    const vid = (ci, ri) => { const q = ri * cols.length + ci; if (idx[q] < 0) { const c = cols[ci], r = rows[ri], [x, y] = XY(c, r); idx[q] = xyz.length / 3; xyz.push(x, y, z[r * nx + c]); } return idx[q]; };
    for (let ri = 0; ri + 1 < rows.length; ri++) for (let ci = 0; ci + 1 < cols.length; ci++) {
      const c0 = cols[ci], c1 = cols[ci + 1], r0 = rows[ri], r1 = rows[ri + 1];
      const K = [r0 * nx + c0, r0 * nx + c1, r1 * nx + c1, r1 * nx + c0], V = K.map(valid), nOk = V.filter(Boolean).length;   // a b e d, counter-clockwise from above
      if (nOk < 3) continue;
      const C = [[ci, ri], [ci + 1, ri], [ci + 1, ri + 1], [ci, ri + 1]], put = (list) => { const ids = list.map(i => vid(C[i][0], C[i][1])); tri.push(ids[0], ids[1], ids[2]);
        if (tagOf) { const cc = Math.round(list.reduce((t, i) => t + [c0, c1, c1, c0][i], 0) / 3), rr = Math.round(list.reduce((t, i) => t + [r0, r0, r1, r1][i], 0) / 3); tags.push(tagOf(rr * nx + cc, K[list[0]])); } };
      if (nOk === 4) { if (Math.abs(z[K[0]] - z[K[2]]) <= Math.abs(z[K[1]] - z[K[3]])) { put([0, 1, 2]); put([0, 2, 3]); } else { put([0, 1, 3]); put([1, 2, 3]); } }
      else put([0, 1, 2, 3].filter(i => V[i]));
    }
    return { xyz: Float64Array.from(xyz), tri: Uint32Array.from(tri), tags, stride: s, valid: nv };
  }
  function splitByTag(mesh) {   // one patch per tag, each with its own points (0-based indices)
    const by = new Map(); for (let t = 0; t < mesh.tri.length / 3; t++) { const g = mesh.tags[t]; if (!by.has(g)) by.set(g, []); by.get(g).push(t); }
    const out = []; by.forEach((T, g) => { const map = new Map(), xyz = [], tri = [];
      T.forEach(t => { for (let j = 0; j < 3; j++) { const v = mesh.tri[3 * t + j]; let w = map.get(v); if (w == null) { w = xyz.length / 3; map.set(v, w); xyz.push(mesh.xyz[3 * v], mesh.xyz[3 * v + 1], mesh.xyz[3 * v + 2]); } tri.push(w); } });
      out.push({ tag: g, xyz: Float64Array.from(xyz), tri: Uint32Array.from(tri) }); });
    return out.sort((a, b) => a.tag - b.tag);
  }

  // ------------------------------------------------------------------ coordinate systems
  function projParams(s) { const o = {}; String(s || "").replace(/\+(\w+)(?:=(\S+))?/g, (m, k, v) => { o[k] = v == null ? true : v; return m; }); return o; }
  const PKEYS = ["lat_0", "lon_0", "lat_1", "lat_2", "k"];
  function sameZone(a, b) { if (a.proj !== b.proj) return false; return PKEYS.every(k => (a[k] == null && b[k] == null) || (a[k] != null && b[k] != null && Math.abs(+a[k] - +b[k]) < 1e-6)); }
  function unitFt(p) { return p.units === "us-ft" ? USFT_M : p.units === "ft" ? FT_M : p.units === "m" || p.units == null ? 1 : p.to_meter ? +p.to_meter : 1; }
  // grid <- surface for a surface-coordinate string (same LCC zone, scaled by k_0 with x_0/y_0 scaled to match). Exact and linear:
  // E_grid = x0_grid + (E_surf - x0_surf) / k0, in feet (x_0 and y_0 of a proj string are metres, converted with the string's unit).
  function surfaceToGrid(surfStr, gridStr) {
    const s = projParams(surfStr), g = projParams(gridStr); if (!s.proj || !g.proj || !sameZone(s, g)) return null;
    const k0 = s.k_0 != null ? +s.k_0 : 1, kg = g.k_0 != null ? +g.k_0 : 1, uf = unitFt(s);
    if (!(k0 > 0) || Math.abs(k0 / kg - 1) < 1e-12) return { k0: 1, scale: 1, toGrid: (E, N) => [E, N] };
    const x0s = +(s.x_0 || 0) / uf, y0s = +(s.y_0 || 0) / uf, x0g = +(g.x_0 || 0) / unitFt(g), y0g = +(g.y_0 || 0) / unitFt(g), f = kg / k0;
    return { k0: k0 / kg, scale: f, x0s, y0s, x0g, y0g, toGrid: (E, N) => [x0g + (E - x0s) * f, y0g + (N - y0s) * f] };
  }
  function resolveCRS(J, ZONES) {   // { epsg, zoneName, gridProj, jobProj, surface, k0, scale, toGrid } or null (no CRS / station frame)
    const name = J.crsName || J.crs_name || "", crs = J.crs || "", Z = ZONES || {};
    let epsg = null; const m = /EPSG:?\s*(\d{4,5})/i.exec(name) || /EPSG:?\s*(\d{4,5})/i.exec(crs); if (m) epsg = +m[1];
    const jp = /\+proj=/.test(crs) ? projParams(crs) : null;
    if (!epsg && jp) for (const k of Object.keys(Z)) { if (sameZone(projParams(Z[k][1]), jp)) { epsg = +k.split(":")[1]; break; } }
    if (!epsg) for (const k of Object.keys(Z)) { if (name && name.toLowerCase().includes(Z[k][0].toLowerCase())) { epsg = +k.split(":")[1]; break; } }
    if (!epsg && !jp) return null;
    const zone = epsg && Z["EPSG:" + epsg], gridProj = zone ? zone[1] : (jp ? crs : null), jobProj = jp ? crs : gridProj;
    const surfFlag = /surface/i.test(name) || !!(jp && jp.k_0 != null && jp.proj === "lcc" && gridProj && projParams(gridProj).k_0 == null);
    let sg = null; if (surfFlag && jp && gridProj) sg = surfaceToGrid(crs, gridProj);
    return { epsg, zoneName: zone ? zone[0] : null, name: name || (epsg ? "EPSG:" + epsg : crs), gridProj, jobProj, surface: !!(sg && sg.k0 !== 1), k0: sg ? sg.k0 : 1, scale: sg ? sg.scale : 1, toGrid: sg ? sg.toGrid : (E, N) => [E, N] };
  }
  function dms(v) {   // IfcCompoundPlaneAngleMeasure: degrees, minutes, seconds, millionths, all the same sign
    const sgn = v < 0 ? -1 : 1, a = Math.abs(v), d = Math.floor(a), mf = (a - d) * 60, mi = Math.floor(mf), sf = (mf - mi) * 60, s = Math.floor(sf), us = Math.round((sf - s) * 1e6);
    return [d, mi, s, Math.min(999999, us)].map(x => x * sgn);
  }

  // ------------------------------------------------------------------ diagnostics
  // F1: which way does a job store pipe z? Pipe ends at structures with printed flowlines of the same size: z = fl is invert, z = fl + d/24 centreline.
  function zConvention(U, cell) {
    const out = { invert: 0, centre: 0, unknown: 0, checked: 0 }; if (!U || !U.pipes || !U.structs) return out; const c = cell || 1;
    const S = U.structs.filter(s => Array.isArray(s.fl) && s.fl.length);
    U.pipes.forEach(p => { if (p.shape === "bank" || !Array.isArray(p.p) || p.p.length < 2) return;
      [p.p[0], p.p[p.p.length - 1]].forEach(e => { let best = null;
        S.forEach(s => { const dd = Math.hypot(s.x - e[0], s.y - e[1]) * c; if (dd > (s.w || STRUCT_W_DEFAULT) / 2 + 3) return;
          s.fl.forEach(f => { if (+f[0] !== +p.d) return; const di = Math.abs(e[2] - f[3]), dc = Math.abs(e[2] - p.d / 24 - f[3]), m = Math.min(di, dc); if (!best || m < best.m) best = { m, inv: di < dc }; }); });
        if (!best) return; out.checked++; if (best.m > 0.06) out.unknown++; else if (best.inv) out.invert++; else out.centre++; }); });
    return out;
  }
  function zConvText(zc, name) {
    if (!zc || !zc.checked) return "no pipe end meets a structure with a printed flowline of its size; not checked";
    const main = zc.invert > zc.centre ? "invert" : "centreline";
    return `${zc.centre} of ${zc.checked} checked pipe ends sit at the centreline (z = printed flowline + d/2), ${zc.invert} at the printed invert, ${zc.unknown} neither` +
      (main === "invert" ? `. ${name || "This job"} stores pipe z at the INVERT while the page treats z as the centreline: the export follows the page, so these pipes show half a diameter low until the job file is fixed` : "");
  }

  // ------------------------------------------------------------------ model
  function hexRgb(h) { if (typeof h === "string") { const m = /^#?([0-9a-f]{6})$/i.exec(h.trim()); h = m ? parseInt(m[1], 16) : 0xcccccc; } return [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255]; }
  const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const PALE = hexRgb(0xd6cdbb);
  const staTxt = (v) => { if (v == null || !isFinite(v)) return null; const t = Math.round(v * 10), n = Math.abs(t), a = Math.floor(n / 1000), b = (n - a * 1000) / 10; return `${t < 0 ? "-" : ""}${a}+${b < 10 ? "0" : ""}${b.toFixed(1)}`; };   // as the page's sta()
  function surfFallback(J, which, st) {   // the page's surfZ semantics, incl. the context3d quirk (255 -> EG even for "fg"; F3)
    const { nx, ny, reg, zbase } = J, n = nx * ny, z = new Float32Array(n), eg = which === "egalt" && J.egAll ? J.egAll[1 - (J.egSel || 0)] : J.eg, dz = (st && st.dz) || 0;
    for (let k = 0; k < n; k++) { if (reg[k] === 255) { z[k] = J.context3d ? eg[k] / 100 + zbase : NaN; continue; } z[k] = which === "fg" ? J.fg[k] / 100 + zbase + dz : eg[k] / 100 + zbase; }
    return z;
  }
  function pipeFix(pp, base) {   // clash-fix adjustments: either pp.fix {by, at, n, was} (spec_ifc F14) or pp.cf {segs, prof, moves, bends} with J.cfBase (spec_clashfix C)
    const was = (pp.fix && Array.isArray(pp.fix.was)) ? pp.fix.was : (pp.fix && pp.fix.was && Array.isArray(pp.fix.was.p)) ? pp.fix.was.p : (pp.cf && base && Array.isArray(base.p)) ? base.p : null;
    if (!pp.fix && !pp.cf) return null; const f = { by: (pp.fix && pp.fix.by) || "fix all clashes", at: (pp.fix && pp.fix.at) || null, n: pp.fix && pp.fix.n != null ? pp.fix.n : (pp.cf && pp.cf.moves ? pp.cf.moves.length : null),
      moves: pp.cf && pp.cf.moves ? pp.cf.moves.join(" ") : null, bends: pp.cf && Array.isArray(pp.cf.bends) ? pp.cf.bends.length : null, maxBend: pp.cf && Array.isArray(pp.cf.bends) && pp.cf.bends.length ? Math.max(...pp.cf.bends.map(b => Math.abs(+b[3] || 0))) : null, maxShift: null, lfChanged: null };
    if (was && was.length > 1) {   // compare z along 2D chainage (the fix may add vertices; plan stays put)
      const sw = [0]; for (let i = 1; i < was.length; i++) sw.push(sw[i - 1] + Math.hypot(was[i][0] - was[i - 1][0], was[i][1] - was[i - 1][1]));
      const zAt = (s) => { let i = 1; while (i < was.length - 1 && sw[i] < s) i++; const t = (s - sw[i - 1]) / Math.max(1e-9, sw[i] - sw[i - 1]); return was[i - 1][2] + (was[i][2] - was[i - 1][2]) * Math.max(0, Math.min(1, t)); };
      const P = pp.p, sp = [0]; for (let i = 1; i < P.length; i++) sp.push(sp[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
      let mx = 0, lf = 0; const dzs = P.map((q, i) => { const d = q[2] - zAt(sp[i]); if (Math.abs(d) > Math.abs(mx)) mx = d; return d; });
      for (let i = 0; i + 1 < P.length; i++) if (Math.abs(dzs[i]) > 0.01 || Math.abs(dzs[i + 1]) > 0.01) lf += sp[i + 1] - sp[i];
      f.maxShift = mx; f.lfChangedCells = lf;
    }
    if (pp.cf && Array.isArray(pp.cf.prof) && pp.cf.prof.length) f.maxShift = pp.cf.prof.reduce((m, q) => Math.abs(q[1]) > Math.abs(m) ? q[1] : m, 0);   // the elevation change itself: a plan jog lengthens the line, so levels cannot be compared by chainage
    if (pp.cf && pp.cf.plan) f.plan = pp.cf.plan;
    if (pp.cf && pp.cf.segs && was) { let lf = 0; pp.cf.segs.forEach(i => { const a = pp.p[i], b = pp.p[i + 1]; if (a && b) lf += Math.hypot(b[0] - a[0], b[1] - a[1]); }); f.lfChangedCells = lf; }   // the moved pieces themselves
    return f;
  }

  function unb64(s, T) {   // base64 -> typed array, in the browser (atob) or node (Buffer)
    let u; if (typeof atob === "function") { const bin = atob(s); u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); }
    else { const b = Buffer.from(s, "base64"); u = new Uint8Array(b.byteLength); u.set(b); }
    return new T(u.buffer);
  }
  function rawJob(J) {
    if (!J || typeof J.eg !== "string") return J;
    const j = Object.assign({}, J, { eg: unb64(J.eg, Int16Array), fg: unb64(J.fg, Int16Array), reg: unb64(J.reg, Uint8Array), crsName: J.crsName || J.crs_name || null });
    if (typeof J.eg2 === "string") { j.egAll = [j.eg, unb64(J.eg2, Int16Array)]; j.egNames = J.eg_names || ["Existing ground", "Second existing ground"]; j.egSel = 0; }
    return j;
  }
  function modelFromJob(J, opts, env) {
    J = rawJob(J);   // a job file straight from disk (base64 grids) gets the same decoding as the page's jobFromExport
    const o = Object.assign({}, DEF, opts || {}); env = env || {};
    if (typeof env.cfEnsure === "function") { try { env.cfEnsure(); } catch (e) { /* the fixer is optional */ } }
    const st = env.state || {}, res = env.res || null, cell = J.cell, nx = J.nx, ny = J.ny;
    const SOFT = env.SOFT || SOFT0, SYSN = env.SYSN || SYSN0, U3C = env.U3C || U3C0, colors = env.colors || {};
    const E0 = Math.round((J.x0 + nx * cell / 2) / 100) * 100, N0 = Math.round((J.y0 + ny * cell / 2) / 100) * 100;
    const X = (c) => J.x0 + c * cell - E0, Y = (r) => J.y0 + r * cell - N0, loc = (q) => [X(q[0]), Y(q[1]), q[2]];
    const stationFrame = !!env.stationFrame, frame = (J.sourceDoc && J.sourceDoc.frame) || J.frame || J.sub || "";
    const crs = stationFrame ? null : resolveCRS(J, env.ZONES);
    const M = { version: VERSION, at: env.now || new Date().toISOString(), opts: o,
      job: { name: J.name || "job", frame, crsName: J.crsName || null, epsg: crs ? crs.epsg : null, stationFrame, surface: !!(crs && crs.surface), k0: crs ? crs.k0 : null, zoneName: crs ? crs.zoneName : null },
      base: { E0, N0, Eg0: E0, Ng0: N0, Z0: 0 }, geo: null, crs,
      diag: { zConv: null, zConvText: "", banksNoFit: [], skipped: [], warnings: [], fixed: 0, conduitSegs: 0, conduitsOn: false, dupDropped: 0 },
      pipes: [], banks: [], conduits: [], structs: [], surfaces: [], areas: [], pads: [], marker: null };
    if (crs) { const [Eg, Ng] = crs.toGrid(E0, N0); M.base.Eg0 = Eg; M.base.Ng0 = Ng; }
    // lat/lon and true north through proj4 when the page has it (F8): forward-project a point 0.01 deg north of the base point
    if (crs && crs.gridProj && typeof env.proj4 === "function") {
      try { const ll = env.proj4(crs.gridProj, "WGS84", [M.base.Eg0, M.base.Ng0]), up = env.proj4("WGS84", crs.gridProj, [ll[0], ll[1] + 0.01]);
        const dE = up[0] - M.base.Eg0, dN = up[1] - M.base.Ng0, L = Math.hypot(dE, dN);
        if (isFinite(ll[0]) && isFinite(ll[1]) && L > 0) M.geo = { lon: ll[0], lat: ll[1], trueNorth: [dE / L, dN / L], gammaDeg: -Math.atan2(dE, dN) / DEG_RAD, scale: crs.scale };
        if (crs.surface && typeof env.proj4 === "function" && crs.jobProj) {   // cross-check of the linear surface-to-grid map (assert < 0.01 ft)
          const viaProj = env.proj4(crs.jobProj, crs.gridProj, [E0, N0]), d = Math.hypot(viaProj[0] - M.base.Eg0, viaProj[1] - M.base.Ng0);
          M.diag.surfaceCheckFt = d; if (d > 0.01) M.diag.warnings.push(`surface-to-grid check off by ${d.toFixed(3)} ft against proj4`); }
      } catch (e) { M.diag.warnings.push("lat/lon not computed: " + (e && e.message || e)); }
    }
    if (!crs) M.diag.warnings.push(stationFrame ? "station frame: x is station along the straightened road, y the offset; no map coordinates" : "no coordinate system in the job: sheet feet, no map coordinates");

    // ---- pipes, banks, conduits
    const U = J.util3d, list = env.effectivePipes ? (env.effectivePipes() || []) : (U && U.pipes) || [], base = Array.isArray(J.cfBase) ? J.cfBase : null;
    M.diag.zConv = zConvention(U, cell); M.diag.zConvText = zConvText(M.diag.zConv, J.name);
    if (M.diag.zConv.checked && M.diag.zConv.invert > M.diag.zConv.centre) M.diag.warnings.push(`${J.name}: ${M.diag.zConv.invert} of ${M.diag.zConv.checked} pipe ends sit at the printed invert, not the centreline; the export follows the page and shows them half a diameter low (fix the job file at the source)`);
    const classify = typeof env.classify === "function" ? env.classify : null, seen = new Map();
    const seedOf = (kind, pp, P) => { const a = P[0], b = P[P.length - 1];
      let s = `${J.name}|${kind}|${pp.sys}|${pp.line || pp.run || pp.name || ""}|${pp.d}|${Math.round(a[0])}|${Math.round(a[1])}|${Math.round(b[0])}|${Math.round(b[1])}`; const k = seen.get(s) || 0; seen.set(s, k + 1); return k ? s + "#" + k : s; };
    list.forEach((pp, i) => {
      const tag = `${SYSP[pp.sys] || "U"}-${i + 1}`;
      if (!pp || !Array.isArray(pp.p) || pp.p.length < 2) { M.diag.skipped.push({ key: tag, why: "fewer than 2 points" }); return; }
      const raw0 = pp.p.map(loc), raw = fillZ(raw0); if (!raw) { M.diag.skipped.push({ key: tag, why: "no elevations" }); return; }
      const P = simplify3D(raw, o.simplifyTol, o.dupTol, o.minSeg); M.diag.dupDropped += raw.length - P.length;
      if (P.length < 2 || len3(P) < o.minSeg) { M.diag.skipped.push({ key: tag, why: "shorter than 0.02 ft after cleaning" }); return; }
      const fix = pipeFix(pp, base && base[i]); if (fix) { M.diag.fixed++; if (fix.lfChangedCells != null) fix.lfChanged = fix.lfChangedCells * cell; }
      const how = pp.how || "", com = { key: tag, tag, sys: pp.sys, name: pp.name || pp.line || pp.run || tag, line: pp.line || null, run: pp.run || null, how, nameSrc: pp.name_src || null,
        sta: Array.isArray(pp.sta) ? pp.sta.map(staTxt) : null, assumed: SOFT(how), existing: !!pp.existing, len2d: len2(raw), len3d: len3(raw), fix, pts: P,
        seed: seedOf(pp.shape === "bank" ? "bank" : "pipe", pp, raw) };
      if (pp.shape === "bank") {
        let w = +pp.w, h = +pp.h; const d = +pp.d; if (!(w > 0) || !(h > 0)) { w = h = d / 12; M.diag.warnings.push(`${tag}: bank without width/height, drawn ${w.toFixed(2)} ft square from d`); }
        const cols = Math.max(1, +pp.cols || 1), rows = Math.max(1, +pp.rows || 1), cd = +pp.cd || 0, fits = cols * cd / 12 <= w + 1e-9 && rows * cd / 12 <= h + 1e-9;
        if (!fits) M.diag.banksNoFit.push(com.name);
        const cls = classify ? classify(com.name, pp.sys, cd).cls : null;
        const B = Object.assign(com, { w, h, cols, rows, cd, fits, cls, d });
        M.banks.push(B); M.diag.conduitSegs += cols * rows * (P.length - 1);
        return;
      }
      const d = +pp.d; if (!(d > 0)) { M.diag.skipped.push({ key: tag, why: "no diameter" }); return; }
      const mm = MAT_RE.exec(`${pp.run || ""} ${how}`), mat = pp.mat || (mm ? mm[1].toUpperCase().replace(/^DUCTILE$/, "DIP") : null);
      const z0 = raw[0][2], z1 = raw[raw.length - 1][2];
      M.pipes.push(Object.assign(com, { d_in: d, material: mat, inv0: z0 - d / 24, inv1: z1 - d / 24, top0: z0 + d / 24, top1: z1 + d / 24,
        slope: pp.slope != null && isFinite(+pp.slope) && !(pp.cf && (pp.cf.moves || []).some(m => /^op/.test(m)) && !pp.cf.plan) ? +pp.slope : pp.slope != null && isFinite(+pp.slope) && com.len2d > 0 ? (Math.sign(+pp.slope) || 1) * Math.abs((z1 - z0) / com.len2d * 100) : (com.len2d > 0 ? (z1 - z0) / com.len2d * 100 : null),
        culvert: pp.sys === "storm" && /culvert|box culvert|\bRCB\b/i.test(`${pp.run || ""} ${how}`) }));
    });
    M.diag.conduitsOn = o.conduits === true || (o.conduits === "auto" && M.diag.conduitSegs < o.conduitMax);
    if (o.conduits === "auto" && !M.diag.conduitsOn && M.banks.length) M.diag.warnings.push(`conduits left out: ${M.diag.conduitSegs.toLocaleString("en-US")} conduit pieces (over ${o.conduitMax.toLocaleString("en-US")}); tick Conduits to include them`);
    if (M.diag.banksNoFit.length) M.diag.warnings.push(`${M.diag.banksNoFit.length} duct bank pieces cannot hold their conduits in the drawn section (cols x conduit > width or rows x conduit > height); conduits spread evenly inside, ConduitLayoutFits = false`);
    if (o.banks && o.conduits !== false && M.diag.conduitsOn) M.banks.forEach(B => {
      const sx = B.fits ? Math.min(CONDUIT_SP, B.w / B.cols) : B.w / B.cols, sy = B.fits ? Math.min(CONDUIT_SP, B.h / B.rows) : B.h / B.rows, P = B.pts;
      const fr = []; for (let i = 0; i + 1 < P.length; i++) { const dvec = norm(sub(P[i + 1], P[i])), hp = hperp(dvec); fr.push([hp, cross(dvec, hp)]); }
      for (let ci = 0; ci < B.cols; ci++) for (let ri = 0; ri < B.rows; ri++) {
        const ox = (ci - (B.cols - 1) / 2) * sx, oy = (ri - (B.rows - 1) / 2) * sy;
        const Q = P.map((v, k) => { const A = fr[Math.max(0, k - 1)], C = fr[Math.min(fr.length - 1, k)];
          if (A === C) return add(v, add(mul(A[0], ox), mul(A[1], oy)));
          const hh = norm(add(A[0], C[0])), uu = norm(add(A[1], C[1])), sh = 1 / Math.max(0.5, dot(hh, A[0])), su = 1 / Math.max(0.5, dot(uu, A[1]));
          return add(v, add(mul(hh, ox * sh), mul(uu, oy * su))); });
        M.conduits.push({ key: `${B.tag}.${ci + 1}.${ri + 1}`, bankTag: B.tag, bank: B, ci, ri, cd: B.cd, pts: Q, seed: `${B.seed}|conduit|${ci}|${ri}` });
      } });
    // ---- structures
    ((U && U.structs) || []).forEach((s, i) => {
      const tag = `${(SYSP[s.sys] || "U")}S-${i + 1}`, w = +s.w > 0 ? +s.w : STRUCT_W_DEFAULT, flags = []; if (!(+s.w > 0)) flags.push("width not in source, 4 ft used");
      let top = +s.top, bot = +s.bot; if (!isFinite(top) || !isFinite(bot)) { M.diag.skipped.push({ key: tag, why: "no rim or sump" }); return; }
      if (top <= bot + 0.1) { top = bot + 0.5; flags.push("rim at or under sump, 0.5 ft drawn"); }
      const t = `${s.type || ""} ${s.id || ""}`, s0 = s.cf && Array.isArray(J.cfStructs) && J.cfStructs[i] ? J.cfStructs[i] : s;   // a structure set over by the clash fixes keeps its identity
      const pre = s.shape === "round" || /manhole|\bMH\b|EMH/i.test(t) || s.sys === "elec" ? ["MANHOLE"] : /junction|\bJB\b/i.test(t) ? ["INSPECTIONCHAMBER"] : /inlet|headwall|box|vault/i.test(t) && s.type ? ["USERDEFINED", String(s.type)] : ["NOTDEFINED"];
      M.structs.push({ key: tag, tag, sys: s.sys, x: X(s.x), y: Y(s.y), top, bot, w, shape: s.shape === "round" ? "round" : "box", id: s.id || null, type: s.type || null, sheet: s.sheet != null ? String(s.sheet) : null,
        onLine: s.on_line != null ? !!s.on_line : null, tied: s.tied != null ? !!s.tied : null, fl: Array.isArray(s.fl) ? s.fl.map(f => `${f[0]} in ${f[1] || ""}${f[2] ? " " + f[2] : ""} ${(+f[3]).toFixed(2)}`).join("; ") : null,
        rimSrc: s.rim_src || null, flags, pre, seed: `${J.name}|struct|${s.sys}|${s.id || ""}|${Math.round(X(s0.x))}|${Math.round(Y(s0.y))}`, moved: s.cf ? { by: s.cf, ft: Math.hypot(X(s.x) - X(s0.x), Y(s.y) - Y(s0.y)) } : null });
    });
    // ---- surfaces (F3: FG valid only where reg !== 255; EG keeps the context outside the limits on context3d jobs)
    const det = DETAIL[o.detail] || DETAIL.standard, XY = (c, r) => [X(c), Y(r)], reg = J.reg;
    const surf = (w) => env.surfZ ? env.surfZ(w) : surfFallback(J, w, st);
    let fgz = null;
    if (o.eg) { const z = surf("eg"), m = decimateGrid(z, nx, ny, k => isFinite(z[k]), det.eg, XY);
      if (m.tri.length) M.surfaces.push({ key: "EG", name: J.egNames ? `Existing ground (${J.egNames[J.egSel || 0].split(" (")[0]})` : "Existing ground", kind: "eg", xyz: m.xyz, tri: m.tri, stride: m.stride, regionIdx: null });
      if (J.egAll) { const z2 = surf("egalt"), m2 = decimateGrid(z2, nx, ny, k => isFinite(z2[k]), det.eg, XY);
        if (m2.tri.length) M.surfaces.push({ key: "EG2", name: `Other existing ground (${J.egNames[1 - (J.egSel || 0)].split(" (")[0]})`, kind: "eg2", xyz: m2.xyz, tri: m2.tri, stride: m2.stride, regionIdx: null }); } }
    if (o.fg || o.pads || o.marker) fgz = surf("fg");
    if (o.fg) { const z = fgz, valid = k => reg[k] !== 255 && isFinite(z[k]), nreg = J.regions.length;
      const tagOf = (k, k0) => { let v = reg[k]; if (v === 255 || v == null) v = reg[k0]; return o.areas && v < nreg ? v : 254; };
      const m = decimateGrid(z, nx, ny, valid, det.fg, XY, tagOf);
      splitByTag(m).forEach(pt => { const r = pt.tag < nreg ? J.regions[pt.tag] : null;
        M.surfaces.push({ key: r ? `FG:${pt.tag}` : "FG:none", name: r ? `Finish grade - ${r.name}` : "Finish grade (no area)", kind: "fg", xyz: pt.xyz, tri: pt.tri, stride: m.stride, regionIdx: r ? pt.tag : null }); }); }
    // ---- areas
    (J.regions || []).forEach((r, i) => { const row = res && res.rows ? res.rows.find(x => x.name === r.name) : null;
      M.areas.push({ idx: i, name: r.name, type: r.type, section_in: st.sec && st.sec[i] != null ? +st.sec[i] : r.section_in, finish_elev: r.finish_elev != null ? r.finish_elev : null, rdz: st.rdz && st.rdz[i] ? +st.rdz[i] : 0, sy: row && isFinite(row.sy) ? row.sy : null }); });
    // ---- building pads (only where the area has outline rings)
    if (o.pads && fgz) J.regions.forEach((r, i) => { if (r.type !== "building_pad" || !Array.isArray(r.rings) || !r.rings.length) return;
      const polys = Array.isArray(r.rings[0][0][0]) ? r.rings : [r.rings], sec = M.areas[i].section_in || 0;
      polys.forEach((poly, j) => { if (!poly || !poly[0] || poly[0].length < 3) return;
        const ring = poly[0]; let c0 = Infinity, c1 = -Infinity, r0 = Infinity, r1 = -Infinity; ring.forEach(([c, rr]) => { c0 = Math.min(c0, c); c1 = Math.max(c1, c); r0 = Math.min(r0, rr); r1 = Math.max(r1, rr); });
        const zs = [], stp = Math.max(1, Math.ceil(Math.sqrt((c1 - c0) * (r1 - r0) / 2000)));
        const inside = (x, y) => { let s = false; for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) { const [xa, ya] = ring[a], [xb, yb] = ring[b]; if ((ya > y) !== (yb > y) && x < (xb - xa) * (y - ya) / (yb - ya) + xa) s = !s; } return s; };
        for (let rr = Math.max(0, Math.ceil(r0)); rr <= Math.min(ny - 1, Math.floor(r1)); rr += stp) for (let c = Math.max(0, Math.ceil(c0)); c <= Math.min(nx - 1, Math.floor(c1)); c += stp) { const k = rr * nx + c, v = fgz[k]; if (reg[k] !== 255 && isFinite(v) && inside(c, rr)) zs.push(v); }
        if (!zs.length) { M.diag.skipped.push({ key: `PAD-${i + 1}.${j + 1}`, why: "no finish grade inside the outline" }); return; }
        zs.sort((a, b) => a - b); const top = zs[zs.length >> 1], depth = sec > 0 ? sec / 12 : 0.5;
        M.pads.push({ key: `PAD-${i + 1}.${j + 1}`, name: `${r.name.split(/[:(]/)[0].trim()} pad ${j + 1}`, area: i, top, depth, depthAssumed: !(sec > 0), outer: ring.map(([c, rr]) => [X(c), Y(rr)]), holes: poly.slice(1).filter(h => h && h.length > 2).map(h => h.map(([c, rr]) => [X(c), Y(rr)])), seed: `${J.name}|pad|${i}|${j}|${Math.round(X(ring[0][0]))}|${Math.round(Y(ring[0][1]))}` });
      }); });
    if (o.marker) { let zm = 0; if (fgz) { const zs = []; for (let k = 0; k < fgz.length; k += 97) if (reg[k] !== 255 && isFinite(fgz[k])) zs.push(fgz[k]); if (zs.length) { zs.sort((a, b) => a - b); zm = zs[zs.length >> 1]; } } M.marker = { z: zm }; }
    // colours
    M.colOf = (sys) => hexRgb(U3C[sys] != null ? U3C[sys] : 0x888888); M.areaCol = (type) => hexRgb(colors[type] || colors.other || "#cccccc"); M.SYSN = SYSN;
    M.estBytes = estimate(M);
    if (M.estBytes > o.maxBytes && !o._stepped) { const order = ["full", "standard", "light"], at = order.indexOf(o.detail);
      if (at >= 0 && at < 2) { const M2 = modelFromJob(J, Object.assign({}, o, { detail: order[at + 1], _stepped: true }), Object.assign({}, env, { cfEnsure: null }));
        M2.diag.warnings.push(`surface detail stepped down from ${o.detail} to ${order[at + 1]}: the file would be about ${(M.estBytes / 1e6).toFixed(0)} MB`); return M2; } }
    return M;
  }
  function estimate(M) {   // rough .ifc size: per pipe piece ~6 lines, per surface vertex/triangle text, per element psets
    const segs = M.pipes.reduce((t, p) => t + p.pts.length - 1, 0) + M.banks.reduce((t, b) => t + b.pts.length - 1, 0) + M.conduits.reduce((t, c) => t + c.pts.length - 1, 0);
    const sv = M.surfaces.reduce((t, s) => t + s.xyz.length / 3, 0), stt = M.surfaces.reduce((t, s) => t + s.tri.length / 3, 0);
    return segs * 420 + sv * 34 + stt * 22 + (M.pipes.length + M.banks.length + M.conduits.length + M.structs.length) * 1400 + 20000;
  }

  // ------------------------------------------------------------------ IFC writer
  function* ifcGen(M, opts, out) {
    const o = Object.assign({}, M.opts, opts || {}), L = out.lines; let n = 0;
    const E = (type, args) => { n++; L.push(`#${n}=${type}(${args});`); return "#" + n; };
    const S = stepStr, Lb = (s) => stepStr(String(s == null ? "" : s).slice(0, 255)), R = (v, k) => stepReal(v, null, k), D = (v) => stepReal(v, "d");
    const P3 = (p, k) => `(${R(p[0], k)},${R(p[1], k)},${R(p[2], k)})`, list = (a) => `(${a.join(",")})`;
    const job = M.job, now = M.at, secs = Math.floor(Date.parse(now) / 1000) || 0, J = job.name;
    // units, contexts
    const origin = E("IFCCARTESIANPOINT", "(0.,0.,0.)"), dZ = E("IFCDIRECTION", "(0.,0.,1.)"), dX = E("IFCDIRECTION", "(1.,0.,0.)"), world = E("IFCAXIS2PLACEMENT3D", `${origin},${dZ},${dX}`);
    const tn = M.geo ? E("IFCDIRECTION", `(${D(M.geo.trueNorth[0])},${D(M.geo.trueNorth[1])})`) : "$";
    const ctx = E("IFCGEOMETRICREPRESENTATIONCONTEXT", `$,'Model',3,1.E-05,${world},${tn}`);
    const cBody = E("IFCGEOMETRICREPRESENTATIONSUBCONTEXT", `'Body','Model',*,*,*,*,${ctx},$,.MODEL_VIEW.,$`);
    const cAxis = E("IFCGEOMETRICREPRESENTATIONSUBCONTEXT", `'Axis','Model',*,*,*,*,${ctx},$,.GRAPH_VIEW.,$`);
    E("IFCGEOMETRICREPRESENTATIONSUBCONTEXT", `'FootPrint','Model',*,*,*,*,${ctx},$,.PLAN_VIEW.,$`);
    const dimL = E("IFCDIMENSIONALEXPONENTS", "1,0,0,0,0,0,0"), dim0 = E("IFCDIMENSIONALEXPONENTS", "0,0,0,0,0,0,0");
    const metre = E("IFCSIUNIT", "*,.LENGTHUNIT.,$,.METRE."), rad = E("IFCSIUNIT", "*,.PLANEANGLEUNIT.,$,.RADIAN.");
    const ft = E("IFCCONVERSIONBASEDUNIT", `${dimL},.LENGTHUNIT.,'FOOT',${E("IFCMEASUREWITHUNIT", `IFCLENGTHMEASURE(${D(FT_M)}),${metre}`)}`);
    const deg = E("IFCCONVERSIONBASEDUNIT", `${dim0},.PLANEANGLEUNIT.,'DEGREE',${E("IFCMEASUREWITHUNIT", `IFCPLANEANGLEMEASURE(${D(DEG_RAD)}),${rad}`)}`);
    const units = E("IFCUNITASSIGNMENT", `(${ft},${deg})`);
    // owner (no personal names)
    const person = E("IFCPERSON", "'wpm-studio',$,$,$,$,$,$,$"), org = E("IFCORGANIZATION", "$,'WPM',$,$,$"), pao = E("IFCPERSONANDORGANIZATION", `${person},${org},$`);
    const app = E("IFCAPPLICATION", `${org},${S(VERSION)},'WPM Earthwork Takeoff Studio','wpm-takeoff-studio'`);
    const oh = E("IFCOWNERHISTORY", `${pao},${app},$,.NOCHANGE.,$,$,$,${secs}`);
    const seen = new Map(), G = (seed) => { const n = seen.get(seed) || 0; seen.set(seed, n + 1); return S(ifcGuid(n ? seed + "|dup" + n : seed)); };   // two objects with the same seed (e.g. two structures with one name at one spot) still get distinct GlobalIds, deterministically
    // spatial structure
    const project = E("IFCPROJECT", `${G(J + "|project")},${oh},${Lb(J)},${S("WPM Earthwork Takeoff Studio model export")},$,$,$,(${ctx}),${units}`);
    const world2 = o.coords === "world" ? E("IFCAXIS2PLACEMENT3D", `${E("IFCCARTESIANPOINT", `(${R(M.base.E0)},${R(M.base.N0)},0.)`)},$,$`) : world;
    const sitePl = E("IFCLOCALPLACEMENT", `$,${world2}`);
    const lat = M.geo ? `(${dms(M.geo.lat).join(",")})` : "$", lon = M.geo ? `(${dms(M.geo.lon).join(",")})` : "$";
    const site = E("IFCSITE", `${G(J + "|site")},${oh},${Lb(J)},$,$,${sitePl},$,$,.ELEMENT.,${lat},${lon},${M.geo ? "0." : "$"},$,$`);
    const ident = E("IFCAXIS2PLACEMENT3D", `${origin},$,$`), bldPl = E("IFCLOCALPLACEMENT", `${sitePl},${ident}`);
    const bld = E("IFCBUILDING", `${G(J + "|building")},${oh},'Site works',$,$,${bldPl},$,$,.ELEMENT.,$,$,$`);
    const stPl = E("IFCLOCALPLACEMENT", `${bldPl},${ident}`), storey = E("IFCBUILDINGSTOREY", `${G(J + "|storey")},${oh},'Site',$,$,${stPl},$,$,.ELEMENT.,0.`);
    E("IFCRELAGGREGATES", `${G(J + "|agg|project")},${oh},$,$,${project},(${site})`);
    E("IFCRELAGGREGATES", `${G(J + "|agg|site")},${oh},$,$,${site},(${bld})`);
    E("IFCRELAGGREGATES", `${G(J + "|agg|building")},${oh},$,$,${bld},(${storey})`);
    // map conversion (local mode only; the world export carries the offset in the site placement)
    if (M.crs && M.crs.epsg && o.coords !== "world") {
      const usft = E("IFCCONVERSIONBASEDUNIT", `${dimL},.LENGTHUNIT.,'US SURVEY FOOT',${E("IFCMEASUREWITHUNIT", `IFCLENGTHMEASURE(${D(USFT_M)}),${metre}`)}`);
      const pcrs = E("IFCPROJECTEDCRS", `${S("EPSG:" + M.crs.epsg)},${Lb(M.job.crsName || M.crs.name)},'NAD83','NAVD88 (assumed)',${S(/lcc/.test(M.crs.gridProj || "") ? "Lambert Conformal Conic" : /tmerc/.test(M.crs.gridProj || "") ? "Transverse Mercator" : "")},${M.crs.zoneName ? Lb(M.crs.zoneName) : "$"},${usft}`);
      E("IFCMAPCONVERSION", `${ctx},${pcrs},${R(M.base.Eg0)},${R(M.base.Ng0)},0.,1.,0.,${D(M.crs.scale)}`);
    }
    yield "Spatial structure written";
    // style cache, systems
    const styleC = new Map(), styleOf = (rgb, tr) => { const k = rgb.map(v => v.toFixed(3)).join(",") + "|" + (tr || 0); let s = styleC.get(k);
      if (!s) { const col = E("IFCCOLOURRGB", `$,${D(rgb[0])},${D(rgb[1])},${D(rgb[2])}`); s = E("IFCSURFACESTYLE", `$,.BOTH.,(${E("IFCSURFACESTYLESHADING", `${col},${D(tr || 0)}`)})`); styleC.set(k, s); } return s; };
    const styled = (item, style) => E("IFCSTYLEDITEM", `${item},(${style}),$`);
    const sysC = new Map(), members = new Map(), sysOf = (key, label, en) => { let s = sysC.get(key); if (!s) { const ud = en[0] === "USERDEFINED";
      s = E("IFCDISTRIBUTIONSYSTEM", `${G(J + "|system|" + key)},${oh},${Lb(label)},$,${ud ? Lb(en[1]) : "$"},$,.${en[0]}.`); sysC.set(key, s); members.set(s, []); } return s; };
    const layers = new Map(), toLayer = (name, rep) => { if (!layers.has(name)) layers.set(name, []); layers.get(name).push(rep); };
    const mats = new Map(), toMat = (name, el) => { if (!name) return; if (!mats.has(name)) mats.set(name, []); mats.get(name).push(el); };
    const contained = [];
    // properties (identical single values are shared between sets)
    const propC = new Map(), val = (v, t) => t === "R" ? `IFCREAL(${R(v)})` : t === "B" ? `IFCBOOLEAN(${v ? ".T." : ".F."})` : t === "T" ? `IFCTEXT(${S(v)})` : `IFCLABEL(${Lb(v)})`;
    const prop = (name, v, t) => { const a = `${S(name)},$,${val(v, t)},$`; let id = propC.get(a); if (!id) { id = E("IFCPROPERTYSINGLEVALUE", a); if (propC.size < 200000) propC.set(a, id); } return id; };
    const pset = (el, seed, name, rows) => { const ids = rows.filter(r => r && r[1] != null && r[1] !== "" && !(typeof r[1] === "number" && !isFinite(r[1]))).map(r => prop(r[0], r[1], r[2] || (typeof r[1] === "number" ? "R" : typeof r[1] === "boolean" ? "B" : "L")));
      if (!ids.length) return; const ps = E("IFCPROPERTYSET", `${G(seed + "|" + name)},${oh},${S(name)},$,(${ids.join(",")})`); E("IFCRELDEFINESBYPROPERTIES", `${G(seed + "|" + name + "|rel")},${oh},$,$,(${el}),${ps}`); };
    const common = [["JobName", J], ["ExportedAt", now], ["Source", "WPM Earthwork Takeoff Studio " + VERSION], ["ZConvention", "centreline (as the page); " + M.diag.zConvText, "T"]];
    const fixRows = (f) => f ? [["ClashFixApplied", true], ["ClashFixBy", f.by], ["ClashFixAt", f.at], ["ClashFixCount", f.n], ["ClashFixMaxShift_ft", f.maxShift], ["ClashFixPlanOffset_ft", f.plan == null ? null : f.plan], ["ClashFixLF_ft", f.lfChanged], ["ClashFixMoves", f.moves], ["ClashFixBends", f.bends], ["ClashFixMaxBend_deg", f.maxBend]] : [["ClashFixApplied", false]];
    const placeEl = (p) => E("IFCLOCALPLACEMENT", `${stPl},${p ? E("IFCAXIS2PLACEMENT3D", `${E("IFCCARTESIANPOINT", P3(p))},$,$`) : ident}`);
    const dirC = new Map(), dirOf = (v) => { const k = `${D(v[0])},${D(v[1])},${D(v[2])}`; let id = dirC.get(k); if (!id) { id = E("IFCDIRECTION", `(${k})`); if (dirC.size < 50000) dirC.set(k, id); } return id; };
    const prof = new Map(), circ = (r) => { const k = "c" + R(r); if (!prof.has(k)) prof.set(k, E("IFCCIRCLEPROFILEDEF", `.AREA.,$,$,${R(r)}`)); return prof.get(k); };
    const rect = (w, h) => { const k = "r" + R(w) + "x" + R(h); if (!prof.has(k)) prof.set(k, E("IFCRECTANGLEPROFILEDEF", `.AREA.,$,$,${R(w)},${R(h)}`)); return prof.get(k); };
    const extr = (profile, a, dvec, depth, key) => { const ref = hperp(dvec); return E("IFCEXTRUDEDAREASOLID", `${profile},${E("IFCAXIS2PLACEMENT3D", `${E("IFCCARTESIANPOINT", P3(a, key))},${dirOf(dvec)},${dirOf(ref)}`)},${dZ},${R(Math.max(depth, 0.001), key)}`); };
    // solids along a path: per piece extrusions with the joints closed (extend by r tan(theta/2), max 2r), or one swept disk per run of gentle turns
    const pathSolids = (P, profile, r, key, bank) => { const items = [];
      if (o.pipeSolid === "sweep" && !bank) { let piece = [P[0]];
        const flush = () => { if (piece.length > 1) items.push(E("IFCSWEPTDISKSOLID", `${E("IFCPOLYLINE", list(piece.map(p => E("IFCCARTESIANPOINT", P3(p, key)))))},${R(r)},$,$,$`)); };
        for (let i = 1; i < P.length; i++) { piece.push(P[i]); if (i < P.length - 1) { const a = norm(sub(P[i], P[i - 1])), b = norm(sub(P[i + 1], P[i])); if (Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) > 150 * DEG_RAD) { flush(); piece = [P[i]]; } } }
        flush(); return { items, type: "AdvancedSweptSolid" }; }
      const dirs = []; for (let i = 0; i + 1 < P.length; i++) dirs.push(norm(sub(P[i + 1], P[i])));
      const ext = (i) => { if (i <= 0 || i >= P.length - 1) return 0; const th = Math.acos(Math.max(-1, Math.min(1, dot(dirs[i - 1], dirs[i])))); return Math.min(2 * r, r * Math.tan(th / 2)); };
      for (let i = 0; i + 1 < P.length; i++) { const L = len(sub(P[i + 1], P[i])); if (L < 1e-6) continue; const dv = dirs[i];
        if (bank) items.push(extr(profile, sub(P[i], mul(dv, bank.w / 4)), dv, L + bank.w / 2, key));
        else { const e0 = ext(i), e1 = ext(i + 1); items.push(extr(profile, sub(P[i], mul(dv, e0)), dv, L + e0 + e1, key)); } }
      return { items, type: "SweptSolid" }; };
    const shape = (bodyItems, bodyType, axisPts, layer, style, key) => { bodyItems.forEach(it => styled(it, style));
      const reps = [], body = E("IFCSHAPEREPRESENTATION", `${cBody},'Body',${S(bodyType)},(${bodyItems.join(",")})`); reps.push(body); toLayer(layer, body);
      if (axisPts) { const ax = E("IFCSHAPEREPRESENTATION", `${cAxis},'Axis','Curve3D',(${E("IFCPOLYLINE", list(axisPts.map(p => E("IFCCARTESIANPOINT", P3(p, key)))))})`); reps.push(ax); toLayer(layer, ax); }
      return E("IFCPRODUCTDEFINITIONSHAPE", `$,$,(${reps.join(",")})`); };
    let count = 0; const tick = () => (++count % 400 === 0);
    // ---- pipes
    if (o.pipes) for (const p of M.pipes) {
      let rgb = M.colOf(p.sys); if (p.assumed) rgb = lerp3(rgb, PALE, 0.45);
      const layer = (LAYER[p.sys] || "C-UTIL-PIPE") + (p.existing ? "-EXST" : p.assumed ? "-ASSUMED" : "");
      const body = pathSolids(p.pts, circ(p.d_in / 24), p.d_in / 24, p.key), pds = shape(body.items, body.type, p.pts, layer, styleOf(rgb, p.existing ? 0.4 : 0), p.key);
      const el = E("IFCPIPESEGMENT", `${G(p.seed)},${oh},${Lb(`${p.line || p.run || p.name} ${p.d_in} in`)},${p.run ? Lb(p.run) : "$"},${Lb((M.SYSN[p.sys] || p.sys).toUpperCase())},${placeEl(null)},${pds},${Lb(p.tag)},.${p.culvert ? "CULVERT" : "RIGIDSEGMENT"}.`);
      contained.push(el); members.get(sysOf(p.sys, M.SYSN[p.sys] || p.sys, SYSENUM[p.sys] || ["USERDEFINED", String(p.sys).toUpperCase()])).push(el); toMat(p.material, el);
      pset(el, p.seed, "WPM_Utility", [["System", M.SYSN[p.sys] || p.sys], ["Line", p.line], ["Run", p.run], ["Name", p.name], ["NameSource", p.nameSrc], ["Diameter_in", p.d_in], ["DiameterAssumed", false], ["Material", p.material],
        ["StationStart", p.sta && p.sta[0]], ["StationEnd", p.sta && p.sta[1]], ["Slope_pct", p.slope], ["InvertStart_ft", p.inv0], ["InvertEnd_ft", p.inv1], ["TopStart_ft", p.top0], ["TopEnd_ft", p.top1],
        ["Length2D_ft", p.len2d], ["Length3D_ft", p.len3d], ["DepthSource", p.how, "T"], ["DepthAssumed", p.assumed], ["Existing", p.existing]].concat(fixRows(p.fix), common));
      const q = E("IFCQUANTITYLENGTH", `'Length',${S("2D plan length (the bid LF basis)")},$,${R(p.len2d)},$`), qto = E("IFCELEMENTQUANTITY", `${G(p.seed + "|qto")},${oh},'Qto_PipeSegmentBaseQuantities',$,$,(${q})`);
      E("IFCRELDEFINESBYPROPERTIES", `${G(p.seed + "|qto|rel")},${oh},$,$,(${el}),${qto}`);
      out.counts.pipes++; if (tick()) yield `Pipes ${out.counts.pipes} of ${M.pipes.length}`;
    }
    // ---- duct banks and conduits
    if (o.banks) for (const b of M.banks) {
      const rgb = M.colOf("elec"), cls = b.cls || "power", body = pathSolids(b.pts, rect(b.w, b.h), 0, b.key, b);
      const pds = shape(body.items, body.type, b.pts, "E-DUCT-BANK" + (b.assumed ? "-ASSUMED" : ""), styleOf(b.assumed ? lerp3(rgb, PALE, 0.45) : rgb, 0.58), b.key);
      const el = E("IFCCABLECARRIERSEGMENT", `${G(b.seed)},${oh},${Lb(`${b.line || b.name} duct bank`)},${b.run ? Lb(b.run) : "$"},'DUCTBANK',${placeEl(null)},${pds},${Lb(b.tag)},.USERDEFINED.`);
      contained.push(el); members.get(sysOf("elec|" + cls, cls === "comm" ? "Duct banks - communication" : `Duct banks - ${cls === "mv" ? "medium voltage" : cls === "lv" ? "low voltage" : "power"}`, [cls === "comm" ? "COMMUNICATION" : "ELECTRICAL"])).push(el); toMat("Concrete encasement", el);
      pset(el, b.seed, "WPM_Utility", [["System", "Duct bank"], ["Class", b.cls], ["Line", b.line], ["Run", b.run], ["Name", b.name], ["NameSource", b.nameSrc], ["Width_ft", b.w], ["Height_ft", b.h], ["Conduits_cols", b.cols], ["Conduits_rows", b.rows], ["ConduitSize_in", b.cd],
        ["ConduitLayoutFits", b.fits], ["StationStart", b.sta && b.sta[0]], ["StationEnd", b.sta && b.sta[1]], ["CentreStart_ft", b.pts[0][2]], ["CentreEnd_ft", b.pts[b.pts.length - 1][2]], ["TopStart_ft", b.pts[0][2] + b.h / 2], ["BottomStart_ft", b.pts[0][2] - b.h / 2],
        ["Length2D_ft", b.len2d], ["Length3D_ft", b.len3d], ["DepthSource", b.how, "T"], ["DepthAssumed", b.assumed], ["Existing", b.existing]].concat(fixRows(b.fix), common));
      out.counts.banks++; if (tick()) yield `Duct banks ${out.counts.banks} of ${M.banks.length}`;
    }
    if (o.banks) for (const c of M.conduits) {
      const body = pathSolids(c.pts, circ(c.cd / 24), c.cd / 24, c.key), pds = shape(body.items, body.type, null, "E-DUCT-CNDT", styleOf([0x8c / 255, 0x84 / 255, 0x78 / 255], 0), c.key);
      const el = E("IFCCABLECARRIERSEGMENT", `${G(c.seed)},${oh},${Lb(`${c.bank.line || c.bank.name} conduit ${c.ci + 1}-${c.ri + 1}`)},$,$,${placeEl(null)},${pds},${Lb(c.key)},.CONDUITSEGMENT.`);
      contained.push(el); members.get(sysOf("elec|" + (c.bank.cls || "power"), "", [c.bank.cls === "comm" ? "COMMUNICATION" : "ELECTRICAL"])).push(el); toMat("PVC conduit (assumed)", el);
      pset(el, c.seed, "WPM_Utility", [["System", "Duct bank conduit"], ["DuctBank", c.bankTag], ["Column", c.ci + 1], ["Row", c.ri + 1], ["ConduitSize_in", c.cd], ["ConduitLayoutFits", c.bank.fits], ["JobName", J]]);
      out.counts.conduits++; if (tick()) yield `Conduits ${out.counts.conduits} of ${M.conduits.length}`;
    }
    // ---- structures
    if (o.structs) for (const s of M.structs) {
      const rgb = lerp3(M.colOf(s.sys), PALE, 0.5), pr = s.shape === "round" ? circ(s.w / 2) : rect(s.w, s.w);
      const solid = E("IFCEXTRUDEDAREASOLID", `${pr},${ident},${dZ},${R(s.top - s.bot)}`), pds = shape([solid], "SweptSolid", null, "C-STRC", styleOf(rgb, 0), s.key);
      const el = E("IFCDISTRIBUTIONCHAMBERELEMENT", `${G(s.seed)},${oh},${Lb(s.id || s.type || s.tag)},${s.type ? Lb(s.type) : "$"},${s.pre[0] === "USERDEFINED" ? Lb(s.pre[1]) : "$"},${placeEl([s.x, s.y, s.bot])},${pds},${Lb(s.tag)},.${s.pre[0]}.`);
      contained.push(el);
      if (SYSENUM[s.sys]) members.get(sysOf(s.sys, M.SYSN[s.sys] || s.sys, SYSENUM[s.sys])).push(el);
      else if (s.sys === "elec") { const k = [...sysC.keys()].find(q => /^elec\|(mv|lv|power)$/.test(q)) || "elec|power"; members.get(sysOf(k, "Duct banks - power", ["ELECTRICAL"])).push(el); }
      pset(el, s.seed, "WPM_Structure", [["Id", s.id], ["Type", s.type], ["System", M.SYSN[s.sys] || s.sys], ["Sheet", s.sheet], ["Rim_ft", s.top], ["Sump_ft", s.bot], ["Depth_ft", s.top - s.bot], ["Width_ft", s.w], ["Shape", s.shape], ["OnLine", s.onLine], ["Tied", s.tied], ["FlowLines", s.fl, "T"], ["RimSource", s.rimSrc],
        ["Rotation", "not in source (grid-aligned)"], ["Flags", s.flags.join("; ")]].concat(s.moved ? [["ClashFix", s.moved.by], ["ClashFixMoved_ft", s.moved.ft]] : [], common));
      out.counts.structs++; if (tick()) yield `Structures ${out.counts.structs} of ${M.structs.length}`;
    }
    yield "Surfaces";
    // ---- surfaces
    for (const sf of M.surfaces) {
      const isFG = sf.kind === "fg", ar = sf.regionIdx != null ? M.areas[sf.regionIdx] : null, rgb = isFG ? (ar ? M.areaCol(ar.type) : [0xe6 / 255, 0xdc / 255, 0xc6 / 255]) : sf.kind === "eg2" ? hexRgb(0xd99a00) : hexRgb(0x7a6248);
      const pts = []; for (let i = 0; i < sf.xyz.length; i += 3) pts.push(P3([sf.xyz[i], sf.xyz[i + 1], sf.xyz[i + 2]], sf.key));
      const idx = []; for (let i = 0; i < sf.tri.length; i += 3) idx.push(`(${sf.tri[i] + 1},${sf.tri[i + 1] + 1},${sf.tri[i + 2] + 1})`);
      const fs = E("IFCTRIANGULATEDFACESET", `${E("IFCCARTESIANPOINTLIST3D", `(${pts.join(",")})`)},$,.F.,(${idx.join(",")}),$`);
      const pds = shape([fs], "Tessellation", null, isFG ? "C-TOPO-PROP" : "C-TOPO-EXST", styleOf(rgb, isFG ? 0 : 0.25), sf.key);
      const seed = `${J}|surface|${sf.key}`, el = E("IFCGEOGRAPHICELEMENT", `${G(seed)},${oh},${Lb(sf.name)},$,${isFG ? "'FINISHGRADE'" : "$"},${placeEl(null)},${pds},${Lb(sf.key)},.${isFG ? "USERDEFINED" : "TERRAIN"}.`);
      contained.push(el);
      if (ar) pset(el, seed, "WPM_Area", [["AreaName", ar.name], ["AreaType", ar.type], ["Section_in", ar.section_in], ["FinishElev", ar.finish_elev], ["Raised_ft", ar.rdz], ["Area_SY", ar.sy], ["Triangles", sf.tri.length / 3], ["Stride", sf.stride], ["JobName", J]]);
      else pset(el, seed, "WPM_Area", [["Surface", sf.name], ["Triangles", sf.tri.length / 3], ["Stride", sf.stride], ["JobName", J]]);
      out.counts.surfaces++; out.counts.triangles += sf.tri.length / 3; yield `Surface ${sf.name.slice(0, 40)}`;
    }
    // ---- building pads
    for (const pd of M.pads) {
      const p2 = (q) => E("IFCCARTESIANPOINT", `(${R(q[0])},${R(q[1])})`), ring = (rg) => { const ids = rg.map(p2); ids.push(ids[0]); return E("IFCPOLYLINE", list(ids)); };
      const prf = pd.holes.length ? E("IFCARBITRARYPROFILEDEFWITHVOIDS", `.AREA.,$,${ring(pd.outer)},(${pd.holes.map(ring).join(",")})`) : E("IFCARBITRARYCLOSEDPROFILEDEF", `.AREA.,$,${ring(pd.outer)}`);
      const solid = E("IFCEXTRUDEDAREASOLID", `${prf},${E("IFCAXIS2PLACEMENT3D", `${E("IFCCARTESIANPOINT", `(0.,0.,${R(pd.top - pd.depth)})`)},$,$`)},${dZ},${R(pd.depth)}`);
      const pds = shape([solid], "SweptSolid", null, "C-TOPO-PROP", styleOf(M.areaCol("building_pad"), 0), pd.key);
      const el = E("IFCBUILDINGELEMENTPROXY", `${G(pd.seed)},${oh},${Lb(pd.name)},$,'BUILDING PAD',${placeEl(null)},${pds},${Lb(pd.key)},.USERDEFINED.`);
      contained.push(el); pset(el, pd.seed, "WPM_Area", [["AreaName", M.areas[pd.area].name], ["AreaType", "building_pad"], ["PadTop_ft", pd.top], ["Section_in", M.areas[pd.area].section_in], ["SectionAssumed", pd.depthAssumed], ["JobName", J]]);
    }
    // ---- base point marker
    if (M.marker) { const solid = E("IFCEXTRUDEDAREASOLID", `${rect(1, 1)},${ident},${dZ},10.`), pds = shape([solid], "SweptSolid", null, "C-ANNO-BASE", styleOf([0xc7 / 255, 0x79 / 255, 0x0f / 255], 0), "marker");
      const nm = `WPM base point E ${M.base.E0} N ${M.base.N0}`, el = E("IFCBUILDINGELEMENTPROXY", `${G(J + "|basepoint")},${oh},${Lb(nm)},${S("Local 0,0 of the export. Pick this in Revit Specify Coordinates at Point.")},'BASE POINT',${placeEl([0, 0, M.marker.z])},${pds},'WPM-BP',.USERDEFINED.`);
      contained.push(el); pset(el, J + "|basepoint", "WPM_Export", [["LocalE_ft", 0], ["LocalN_ft", 0], ["JobE_ft", M.base.E0], ["JobN_ft", M.base.N0], ["GridE_ft", M.base.Eg0], ["GridN_ft", M.base.Ng0], ["Elevation_ft", M.marker.z]]); }
    // ---- project-level export record
    pset(project, J + "|project", "WPM_Export", [["Job", J], ["Frame", M.job.frame], ["CRS", M.job.crsName], ["EPSG", M.job.epsg], ["SurfaceCoordinates", M.job.surface], ["SurfaceFactor_k0", M.job.k0],
      ["BaseLocal", "0, 0, 0"], ["BaseJobE_ft", M.base.E0], ["BaseJobN_ft", M.base.N0], ["BaseGridE_ft", M.base.Eg0], ["BaseGridN_ft", M.base.Ng0], ["MapScale", M.crs ? M.crs.scale : null], ["GridConvergence_deg", M.geo ? M.geo.gammaDeg : null],
      ["Latitude", M.geo ? M.geo.lat : null], ["Longitude", M.geo ? M.geo.lon : null], ["Coordinates", o.coords], ["SurfaceDetail", o.detail], ["PipeSolids", o.pipeSolid],
      ["Counts", `pipes ${M.pipes.length}, duct banks ${M.banks.length}, conduits ${M.conduits.length}, structures ${M.structs.length}, surfaces ${M.surfaces.length}, pads ${M.pads.length}`],
      ["Skipped", M.diag.skipped.map(s => `${s.key}: ${s.why}`).join("; "), "T"], ["Warnings", M.diag.warnings.join(" | "), "T"], ["ZConvention", M.diag.zConvText, "T"], ["ClashFixedPieces", M.diag.fixed], ["ExportedAt", now], ["Version", VERSION]]);
    yield "Relationships";
    // ---- relationships (chunked)
    const chunk = (a, f) => { for (let i = 0; i < a.length; i += 5000) f(a.slice(i, i + 5000), i / 5000); };
    chunk(contained, (c, i) => E("IFCRELCONTAINEDINSPATIALSTRUCTURE", `${G(J + "|contained|chunk" + i)},${oh},$,$,(${c.join(",")}),${storey}`));
    members.forEach((els, sys) => { chunk(els, (c, i) => E("IFCRELASSIGNSTOGROUP", `${G(J + "|group|" + sys + "|chunk" + i)},${oh},$,$,(${c.join(",")}),$,${sys}`)); });
    sysC.forEach((s, k) => { if (members.get(s).length) E("IFCRELSERVICESBUILDINGS", `${G(J + "|serves|" + k)},${oh},$,$,${s},(${bld})`); });
    layers.forEach((reps, name) => chunk(reps, (c, i) => E("IFCPRESENTATIONLAYERASSIGNMENT", `${Lb(i ? name + "-" + (i + 1) : name)},$,(${c.join(",")}),$`)));
    mats.forEach((els, name) => { const m = E("IFCMATERIAL", `${Lb(name)},$,${S(name === "Concrete encasement" ? "Concrete" : /conduit/i.test(name) ? "Plastic" : "Pipe")}`);
      chunk(els, (c, i) => E("IFCRELASSOCIATESMATERIAL", `${G(J + "|material|" + name + "|chunk" + i)},${oh},$,$,(${c.join(",")}),${m}`)); });
    out.n = n;
  }
  function header(M, stem) {
    return ["ISO-10303-21;", "HEADER;", "FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');",
      `FILE_NAME(${stepStr(stem + ".ifc")},${stepStr(M.at.slice(0, 19))},(''),('WPM'),'WPM Earthwork Takeoff Studio','WPM Earthwork Takeoff Studio','');`, "FILE_SCHEMA(('IFC4'));", "ENDSEC;", "DATA;"];
  }
  const newOut = () => ({ lines: [], counts: { pipes: 0, banks: 0, conduits: 0, structs: 0, surfaces: 0, triangles: 0 }, n: 0 });
  const finish = (M, stem, out) => { const t = header(M, stem).concat(out.lines, ["ENDSEC;", "END-ISO-10303-21;", ""]).join("\n"); M.counts = out.counts; M.entities = out.n; return t; };
  const stemOf = (M) => String(M.job.name || "job").replace(/[^\w-]+/g, "_").slice(0, 50);
  function writeIFC(M, opts) { const out = newOut(), g = ifcGen(M, opts, out); while (!g.next().done) { /* run to the end */ } return finish(M, (opts && opts.stem) || stemOf(M), out); }
  async function writeIFCAsync(M, opts, progress) { const out = newOut(), g = ifcGen(M, opts, out); let t = Date.now();
    for (let r = g.next(); !r.done; r = g.next()) { if (Date.now() - t > 60) { if (progress) progress(r.value); await new Promise(res => setTimeout(res, 0)); t = Date.now(); } }
    return finish(M, (opts && opts.stem) || stemOf(M), out); }

  // ------------------------------------------------------------------ LandXML 1.2 (Civil 3D: surfaces and pipe networks)
  function writeLandXML(M) {
    const o = [], x = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[^\x20-\x7e]/g, "-");
    const f = (v, d) => (+v).toFixed(d == null ? 3 : d), Ew = (lx) => lx + M.base.E0, Nw = (ly) => ly + M.base.N0;   // job frame (the plan sheets' coordinates)
    o.push('<?xml version="1.0" encoding="UTF-8"?>', `<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2" date="${M.at.slice(0, 10)}" time="${M.at.slice(11, 19)}">`,
      '  <Units><Imperial areaUnit="squareFoot" linearUnit="USSurveyFoot" volumeUnit="cubicYard" temperatureUnit="fahrenheit" pressureUnit="inchHG" diameterUnit="inch" angularUnit="decimal degrees" directionUnit="decimal degrees"/></Units>');
    if (M.crs && M.crs.epsg) o.push(`  <CoordinateSystem name="${x(M.job.crsName || "EPSG:" + M.crs.epsg)}" epsgCode="${M.crs.epsg}"${M.job.surface ? ` desc="surface coordinates, factor ${M.job.k0}"` : ""}/>`);
    o.push(`  <Project name="${x(M.job.name)}" desc="WPM Earthwork Takeoff Studio export ${x(M.at)}"/>`, `  <Application name="WPM Earthwork Takeoff Studio" version="${VERSION}" manufacturer="WPM"/>`);
    const surfs = M.surfaces.filter(s => s.kind !== "fg"), fg = M.surfaces.filter(s => s.kind === "fg");
    const tin = (name, parts) => { o.push(`    <Surface name="${x(name)}">`, '      <Definition surfType="TIN">', "        <Pnts>"); let base = 0; const F = [];
      parts.forEach(s => { for (let i = 0; i < s.xyz.length; i += 3) o.push(`          <P id="${base + i / 3 + 1}">${f(Nw(s.xyz[i + 1]))} ${f(Ew(s.xyz[i]))} ${f(s.xyz[i + 2])}</P>`);
        for (let i = 0; i < s.tri.length; i += 3) F.push(`          <F>${base + s.tri[i] + 1} ${base + s.tri[i + 1] + 1} ${base + s.tri[i + 2] + 1}</F>`); base += s.xyz.length / 3; });
      o.push("        </Pnts>", "        <Faces>"); for (const l of F) o.push(l); o.push("        </Faces>", "      </Definition>", "    </Surface>"); };
    if (surfs.length || fg.length) { o.push("  <Surfaces>"); surfs.forEach(s => tin(s.name, [s])); if (fg.length) tin("Finish grade", fg); o.push("  </Surfaces>"); }
    // pipe networks: each simplified path split into straight pipes joined by null structures at the bends; ends snap to a real structure of the same system
    const nets = new Map(); M.pipes.forEach(p => { const k = p.sys; if (!nets.has(k)) nets.set(k, { pipes: [], banks: [] }); nets.get(k).pipes.push(p); });
    M.banks.forEach(b => { if (!nets.has("elec")) nets.set("elec", { pipes: [], banks: [] }); nets.get("elec").banks.push(b); });
    if (nets.size) { o.push("  <PipeNetworks>");
      nets.forEach((N, sys) => { const structs = M.structs.filter(s => s.sys === sys), S = [], P = []; let ns = 0, np = 0; const inv = new Map();
        structs.forEach(s => { const nm = `${s.tag}${s.id ? " " + s.id : ""}`; s._lx = nm; inv.set(nm, []); S.push({ nm, s }); });
        const snap = (q) => { for (const s of structs) if (Math.hypot(s.x - q[0], s.y - q[1]) <= s.w / 2 + 1) return s._lx; return null; };
        const node = (q) => { const nm = `N${++ns}`; inv.set(nm, []); S.push({ nm, q }); return nm; };
        const run = (it, isBank) => { const pts = it.pts; let prev = snap(pts[0]) || node(pts[0]);
          for (let i = 0; i + 1 < pts.length; i++) { const last = i + 2 === pts.length, nxt = last ? (snap(pts[i + 1]) || node(pts[i + 1])) : node(pts[i + 1]), nm = `${it.tag}.${++np}`;
            const a = pts[i], b = pts[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]), h = isBank ? it.h / 2 : it.d_in / 24, ia = a[2] - h, ib = b[2] - h;
            P.push(`      <Pipe name="${x(nm)}" refStart="${x(prev)}" refEnd="${x(nxt)}" desc="${x(it.line || it.run || it.name)}" length="${f(Math.hypot(L, b[2] - a[2]))}" slope="${f(L > 0 ? (ib - ia) / L : 0, 5)}">` +
              (isBank ? `<RectPipe height="${f(it.h * 12, 2)}" width="${f(it.w * 12, 2)}"/>` : `<CircPipe diameter="${f(it.d_in, 2)}"/>`) + "</Pipe>");
            inv.get(prev).push(`<Invert elev="${f(ia)}" flowDir="out" refPipe="${x(nm)}"/>`); inv.get(nxt).push(`<Invert elev="${f(ib)}" flowDir="in" refPipe="${x(nm)}"/>`); prev = nxt; } };
        N.pipes.forEach(p => run(p, false)); N.banks.forEach(b => run(b, true));
        o.push(`    <PipeNetwork name="${x((M.SYSN[sys] || sys) + " - " + M.job.name)}" pipeNetType="${sys === "storm" ? "storm" : sys === "sewer" ? "sanitary" : sys === "water" ? "water" : "other"}">`, "      <Structs>");
        S.forEach(({ nm, s, q }) => { if (s) { const c = `<Center>${f(Nw(s.y))} ${f(Ew(s.x))}</Center>`, shp = s.shape === "round" ? `<CircStruct diameter="${f(s.w * 12, 2)}"/>` : `<RectStruct length="${f(s.w * 12, 2)}" width="${f(s.w * 12, 2)}"/>`;
            o.push(`        <Struct name="${x(nm)}" desc="${x(s.type || "")}" elevRim="${f(s.top)}" elevSump="${f(s.bot)}">${c}${shp}${inv.get(nm).join("")}</Struct>`); }
          else o.push(`        <Struct name="${x(nm)}" desc="bend (null structure)" elevRim="${f(q[2])}" elevSump="${f(q[2])}"><Center>${f(Nw(q[1]))} ${f(Ew(q[0]))}</Center>${inv.get(nm).join("")}</Struct>`); });
        o.push("      </Structs>", "      <Pipes>"); P.forEach(l => o.push(l)); o.push("      </Pipes>", "    </PipeNetwork>"); });
      o.push("  </PipeNetworks>"); }
    o.push("</LandXML>", ""); return o.join("\n");
  }

  // ------------------------------------------------------------------ README (ASCII)
  function readme(M, opts) {
    const o = Object.assign({}, M.opts, opts || {}), b = M.base, f2 = (v) => (+v).toFixed(2), stem = o.stem || stemOf(M), c = M.counts || {};
    const L = [`WPM Earthwork Takeoff Studio - BIM export of ${M.job.name}`, `Exported ${M.at} (version ${VERSION}). Exported as shown in the studio at that time; clash fixes applied to ${M.diag.fixed} pipe pieces${M.structs.some(s => s.moved) ? ` and ${M.structs.filter(s => s.moved).length} structures set over` : ""}.`, "",
      "FILES", `  ${stem}.ifc   IFC4 (Reference View): pipes, duct banks${M.conduits.length ? " with conduits" : ""}, structures, existing ground, finish grade by area${M.pads.length ? ", building pads" : ""}, a base point marker.`];
    if (/landxml/.test(o.format)) L.push(`  ${stem}_civil3d.xml LandXML 1.2: existing and finish grade TIN surfaces and the pipe networks (Civil 3D: Insert > LandXML).`);
    L.push("", "CONTENTS", `  Pipes ${M.pipes.length}, duct banks ${M.banks.length}, conduits ${M.conduits.length}, structures ${M.structs.length}, surfaces ${M.surfaces.length} (${c.triangles || "-"} triangles, ${o.detail} detail), building pads ${M.pads.length}.`);
    if (M.diag.skipped.length) L.push(`  Skipped: ${M.diag.skipped.map(s => `${s.key} (${s.why})`).join("; ")}`);
    L.push("", "COORDINATES", `  Frame: ${M.job.frame || "-"}`, `  CRS: ${M.job.crsName || "none"}${M.job.epsg ? ` (EPSG:${M.job.epsg})` : ""}`);
    if (o.coords === "world") L.push(`  World export: the site is placed at E ${b.E0}, N ${b.N0} in the job's own frame; geometry inside is relative to that point. No IfcMapConversion (so the offset is not counted twice).`);
    else {
      L.push(`  Local export: model 0,0,0 = the WPM base point. Elevations are true (Z0 = 0).`, `  Base point in the job frame${M.job.surface ? " (SURFACE coordinates, as on the engineer's sheets)" : ""}: E ${f2(b.E0)}  N ${f2(b.N0)}`);
      if (M.crs) L.push(`  Base point on the state plane GRID: E ${f2(b.Eg0)}  N ${f2(b.Ng0)}${M.job.surface ? `  (grid = surface / ${M.job.k0}; IfcMapConversion Scale ${M.crs.scale.toPrecision(10)})` : ""}`);
      if (M.geo) L.push(`  Base point lat/lon: ${M.geo.lat.toFixed(7)}, ${M.geo.lon.toFixed(7)}; grid convergence ${M.geo.gammaDeg.toFixed(4)} deg (grid north east of true north when positive).`);
    }
    if (!M.crs) L.push(`  WARNING: ${M.job.stationFrame ? "station frame (x = station along the straightened road)" : "no coordinate system (sheet feet)"}: the model cannot be placed on a map.`);
    L.push("  Units: international foot in the file; the map unit is the US survey foot. The 2 ppm label difference (0.012 ft at 6,000 ft from the base point) is not corrected.", "  Vertical datum NAVD88 is assumed (the job files do not state it).",
      "", "REVIT", "  1. Insert > Link IFC, pick the .ifc. The WPM base point lands on Revit's internal origin.",
      `  2. To put the link on real coordinates: Manage > Coordinates > Specify Coordinates at Point, pick the "WPM base point" marker (an orange 1 x 1 x 10 ft post), enter N ${f2(b.N0)}, E ${f2(b.E0)}, elevation 0, angle 0 to grid north.`);
    if (M.job.surface) L.push("     This job is in SURFACE coordinates: enter the surface values above (Revit shared coordinates cannot carry a scale), so the link matches the engineer's sheets.");
    L.push("  3. If the host model is already on shared coordinates: open the IFC (File > Open > IFC), Save As .rvt, set the point as in step 2, then link that .rvt By Shared Coordinates.",
      "  Revit brings IFC elements in as DirectShape geometry: you can see, section, schedule and clash them, and read the WPM_ parameters, but they are not native Revit pipes you can edit or resize.",
      "", "NAVISWORKS / TRIMBLE CONNECT / SOLIBRI", "  Use the World export (Coordinates: World) so every file lines up without a base point.",
      "", "CIVIL 3D", "  IFC: IFCIMPORT brings solids. For native surfaces and pipe networks use the LandXML file: Insert > LandXML. Water and duct banks come in as gravity pipe networks (fine for coordination; not pressure networks).",
      "", "NOTES",
      `  Pipe z: the studio treats pipe z as the centreline. ${M.diag.zConvText}.`,
      "  Diameters are nominal (wall thickness not counted). Structures are grid-aligned boxes or cylinders at their rim and sump; rotation is not in the source.",
      "  Duct banks are drawn at their section (width x height) along the bank centre; conduits at up to 7.5 in centres inside it (WPM default). Banks whose conduits cannot fit the drawn section are flagged ConduitLayoutFits = false.",
      "  'Assumed' depth: pieces whose depth source reads as assumed (placeholder, minimum cover, no label) are paler and on -ASSUMED layers, DepthAssumed = true.",
      "  Finish grade includes the panel's overall raise/lower and the per-area raise/lower at export time; it is cut to the grading limits. Existing ground keeps the surrounding context on corridor jobs.",
      "  Lengths: Qto_PipeSegmentBaseQuantities.Length = 2D plan length (the bid LF basis). Nothing in this export changes the takeoff, the bid or the job.");
    if (M.diag.warnings.length) L.push("", "WARNINGS"); M.diag.warnings.forEach(w => L.push("  - " + w));
    return L.join("\r\n").replace(/[^\x09\x0a\x0d\x20-\x7e]/g, "-") + "\r\n";
  }

  // ------------------------------------------------------------------ zip (multi-entry; deflate-raw where CompressionStream exists, else stored)
  const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  async function zipFiles(files, date) {
    const d = date || new Date(), dt = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF, dd = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
    const parts = [], cen = []; let off = 0;
    for (const fl of files) {
      const bytes = typeof fl.bytes === "string" ? new TextEncoder().encode(fl.bytes) : fl.bytes; let crc = 0xFFFFFFFF; for (let i = 0; i < bytes.length; i++) crc = CRC_T[(crc ^ bytes[i]) & 255] ^ (crc >>> 8); crc = (crc ^ 0xFFFFFFFF) >>> 0;
      let data = bytes, method = 0;
      if (typeof CompressionStream === "function" && bytes.length > 64) { try { data = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer()); method = 8; } catch (e) { data = bytes; method = 0; } }
      const nm = new TextEncoder().encode(fl.name);
      const hdr = (central) => { const b = new DataView(new ArrayBuffer(central ? 46 : 30)); let p = 0; const u32 = v => { b.setUint32(p, v >>> 0, true); p += 4; }, u16 = v => { b.setUint16(p, v, true); p += 2; };
        u32(central ? 0x02014b50 : 0x04034b50); if (central) u16(20); u16(20); u16(0); u16(method); u16(dt); u16(dd); u32(crc); u32(data.length); u32(bytes.length); u16(nm.length); u16(0);
        if (central) { u16(0); u16(0); u16(0); u32(0); u32(off); } return new Uint8Array(b.buffer); };
      const loc = hdr(false); parts.push(loc, nm, data); cen.push(hdr(true), nm); off += loc.length + nm.length + data.length;
    }
    const cenLen = cen.reduce((t, a) => t + a.length, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cenLen, true); end.setUint32(16, off, true);
    const all = parts.concat(cen, [new Uint8Array(end.buffer)]), out = new Uint8Array(all.reduce((t, a) => t + a.length, 0)); let p = 0; for (const a of all) { out.set(a, p); p += a.length; } return out;
  }

  // ------------------------------------------------------------------ linter (tests and debug): structure, references, attribute counts
  const ARGN = { IFCPROJECT: 9, IFCSITE: 14, IFCBUILDING: 12, IFCBUILDINGSTOREY: 10, IFCPIPESEGMENT: 9, IFCCABLECARRIERSEGMENT: 9, IFCDISTRIBUTIONCHAMBERELEMENT: 9, IFCGEOGRAPHICELEMENT: 9, IFCBUILDINGELEMENTPROXY: 9,
    IFCDISTRIBUTIONSYSTEM: 7, IFCGEOMETRICREPRESENTATIONCONTEXT: 6, IFCGEOMETRICREPRESENTATIONSUBCONTEXT: 10, IFCMAPCONVERSION: 8, IFCPROJECTEDCRS: 7, IFCSWEPTDISKSOLID: 5, IFCPOLYLINE: 1, IFCCARTESIANPOINT: 1, IFCDIRECTION: 1,
    IFCAXIS2PLACEMENT3D: 3, IFCLOCALPLACEMENT: 2, IFCEXTRUDEDAREASOLID: 4, IFCRECTANGLEPROFILEDEF: 5, IFCCIRCLEPROFILEDEF: 4, IFCARBITRARYPROFILEDEFWITHVOIDS: 4, IFCARBITRARYCLOSEDPROFILEDEF: 3, IFCTRIANGULATEDFACESET: 5,
    IFCCARTESIANPOINTLIST3D: 1, IFCSHAPEREPRESENTATION: 4, IFCPRODUCTDEFINITIONSHAPE: 3, IFCRELCONTAINEDINSPATIALSTRUCTURE: 6, IFCRELAGGREGATES: 6, IFCRELDEFINESBYPROPERTIES: 6, IFCPROPERTYSET: 5, IFCPROPERTYSINGLEVALUE: 4,
    IFCELEMENTQUANTITY: 6, IFCQUANTITYLENGTH: 5, IFCRELASSIGNSTOGROUP: 7, IFCRELSERVICESBUILDINGS: 6, IFCRELASSOCIATESMATERIAL: 6, IFCMATERIAL: 3, IFCSTYLEDITEM: 3, IFCSURFACESTYLE: 3, IFCSURFACESTYLESHADING: 2, IFCCOLOURRGB: 4,
    IFCPRESENTATIONLAYERASSIGNMENT: 4, IFCOWNERHISTORY: 8, IFCPERSON: 8, IFCORGANIZATION: 5, IFCPERSONANDORGANIZATION: 3, IFCAPPLICATION: 4, IFCSIUNIT: 4, IFCCONVERSIONBASEDUNIT: 4, IFCMEASUREWITHUNIT: 2, IFCDIMENSIONALEXPONENTS: 7, IFCUNITASSIGNMENT: 1 };
  function splitTop(s) { const out = []; let depth = 0, q = false, cur = 0; for (let i = 0; i < s.length; i++) { const c = s[i];
      if (q) { if (c === "'") { if (s[i + 1] === "'") i++; else q = false; } continue; }
      if (c === "'") q = true; else if (c === "(") depth++; else if (c === ")") depth--; else if (c === "," && depth === 0) { out.push(s.slice(cur, i)); cur = i + 1; } }
    out.push(s.slice(cur)); return { args: out, depth, q }; }
  function lint(text) {
    const errors = [], counts = {}, lines = text.split("\n"), defined = new Set(); let last = 0, inData = false, sawHeader = false, sawEnd = false;
    if (!/^ISO-10303-21;/.test(text)) errors.push("no ISO-10303-21 header"); if (!/END-ISO-10303-21;\s*$/.test(text)) errors.push("no END-ISO-10303-21 trailer");
    for (const ln of lines) {
      if (ln === "DATA;") { inData = true; sawHeader = true; continue; } if (!inData) continue; if (ln === "ENDSEC;") { inData = false; sawEnd = true; continue; }
      const m = /^#(\d+)=([A-Z0-9_]+)\((.*)\);$/.exec(ln); if (!m) { errors.push("bad line: " + ln.slice(0, 80)); if (errors.length > 50) break; continue; }
      const id = +m[1], type = m[2], body = m[3]; if (id <= last) errors.push(`id #${id} not increasing`); last = id;
      counts[type] = (counts[type] || 0) + 1;
      const sp = splitTop(body); if (sp.depth !== 0 || sp.q) errors.push(`#${id} unbalanced`);
      if (!(type in ARGN)) errors.push(`#${id} ${type} not in the allowlist`); else if (sp.args.length !== ARGN[type]) errors.push(`#${id} ${type} has ${sp.args.length} attributes, expected ${ARGN[type]}`);
      const plain = body.replace(/'(?:[^']|'')*'/g, "''"), re = /#(\d+)/g; let r; while ((r = re.exec(plain))) { if (!defined.has(+r[1])) { errors.push(`#${id} refers to #${r[1]} before it is defined`); break; } }
      defined.add(id); if (errors.length > 50) break;
    }
    if (!sawHeader || !sawEnd) errors.push("DATA section not closed");
    return { ok: !errors.length, errors, counts, entities: defined.size };
  }

  const API = { VERSION, DEF, DETAIL, modelFromJob, writeIFC, writeIFCAsync, writeLandXML, readme, zipFiles, ifcGuid, stepStr, stepReal, decimateGrid, splitByTag, simplify3D, resolveCRS, surfaceToGrid, zConvention, zConvText, lint, estimate, stemOf, projParams };
  if (typeof module === "object" && module.exports) module.exports = API; else root.BIMX = API;
})(typeof window !== "undefined" ? window : globalThis);
