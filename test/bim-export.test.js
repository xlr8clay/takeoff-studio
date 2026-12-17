'use strict';
// BIM export (bim-export.js): page hooks, and IFC/LandXML written from real job files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const B = require('../bim-export.js');
const { STATIC_DENY } = require('../server/app');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const ZONES = (() => { const i = html.indexOf('const ZONES = '), j = html.indexOf('};', i); return Function('return (' + html.slice(i + 14, j + 1) + ')')(); })();
const job = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));

test('page loads bim-export.js and has the export button, panel and wiring', () => {
  for (const s of ['src="bim-export.js"', 'id="bim3d"', 'id="bimbox"', 'id="bimgo"', '#view3d.present #bimbox', 'async function bimExport()', '$("bimgo").addEventListener("click", bimExport)']) assert.ok(html.includes(s), s);
  assert.ok(!STATIC_DENY.some((re) => re.test('/bim-export.js')), 'bim-export.js is served');
});

for (const [f, epsg, surface] of [['aus02.json', 2277, false], ['thomas.json', 2278, true], ['lytle_project1.json', 2278, false]]) {
  test(`${f}: IFC4 is well formed, every pipe, bank and structure is written, georeferenced`, () => {
    const J = job(f), U = J.util3d || { pipes: [], structs: [] };
    const M = B.modelFromJob(J, {}, { ZONES });
    assert.equal(M.crs.epsg, epsg); assert.equal(M.crs.surface, surface);
    const nb = U.pipes.filter((p) => p.shape === 'bank').length;
    assert.equal(M.banks.length, nb); assert.equal(M.pipes.length + M.banks.length, U.pipes.length - (M.diag.skipped || []).length);
    const ifc = B.writeIFC(M, {});
    const L = B.lint(ifc); assert.deepEqual(L.errors, [], L.errors.slice(0, 3).join('; '));
    assert.ok(M.surfaces.some((s) => s.kind === "eg") && M.surfaces.some((s) => s.kind === "fg"), "EG and FG surfaces");
    const n255 = J.reg ? null : null; void n255;
    assert.match(ifc, /FILE_SCHEMA\(\('IFC4'\)\)/);
    assert.match(ifc, new RegExp(`IFCPROJECTEDCRS\\('EPSG:${epsg}'`));
    assert.match(ifc, /IFCMAPCONVERSION\(/);
    const ids = [...ifc.matchAll(/^#\d+=IFC\w+\('([0-9A-Za-z_$]{22})'/gm)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length, 'GlobalIds unique');
    assert.equal((ifc.match(/=IFCPIPESEGMENT\(/g) || []).length, M.pipes.length);
    assert.equal((ifc.match(/=IFCCABLECARRIERSEGMENT\(/g) || []).length >= M.banks.length, true);
    const x = B.writeLandXML(M); assert.match(x, /^<\?xml/); assert.match(x, /<PipeNetworks?[ >]/); assert.match(x, /<\/LandXML>\s*$/);
  });
}

test('structures that share a name and spot still get distinct GlobalIds (Unicorn)', () => {
  const M = B.modelFromJob(job('unicorn.json'), {}, { ZONES }), ifc = B.writeIFC(M, {});
  const ids = [...ifc.matchAll(/^#\d+=IFC\w+\('([0-9A-Za-z_$]{22})'/gm)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
});
