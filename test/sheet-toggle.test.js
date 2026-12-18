'use strict';
// The plan sheet button on the map switches the sheet on, and a second click goes back to the layer that was showing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const page = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function rig() {
  const a = page.indexOf('let layerBack = "cf"');
  const end = 'if (res) drawMap(); }));';
  const code = page.slice(a, page.indexOf(end, a) + end.length);
  assert.ok(a > 0 && code.length < 1500, 'the click code is in the page');
  const btns = ['cf', 'eg', 'egd', 'aerial', 'grading'].map((k) => ({
    dataset: { layer: k }, hidden: false, pressed: k === 'cf',
    addEventListener(_, f) { this.click = f; }, setAttribute(_, v) { this.pressed = v; },
  }));
  const document = {
    querySelectorAll: () => btns,
    querySelector: (s) => btns.find((b) => s.includes(`"${b.dataset.layer}"`)) || null,
  };
  let draws = 0;
  const get = new Function('document', 'drawMap', `let layer = "cf", res = {}; ${code} return () => layer;`)(document, () => { draws++; });
  const by = Object.fromEntries(btns.map((b) => [b.dataset.layer, b]));
  return { by, get, draws: () => draws, on: () => btns.filter((b) => b.pressed).map((b) => b.dataset.layer) };
}

test('sheet button: on, off back to the layer before, on again', () => {
  const r = rig();
  r.by.aerial.click(); r.by.grading.click();
  assert.equal(r.get(), 'grading'); assert.deepEqual(r.on(), ['grading']);
  r.by.grading.click();
  assert.equal(r.get(), 'aerial'); assert.deepEqual(r.on(), ['aerial']);
  r.by.grading.click();
  assert.equal(r.get(), 'grading'); assert.equal(r.draws(), 4);
});

test('sheet button: other layers still switch the sheet off and do not toggle themselves', () => {
  const r = rig();
  r.by.grading.click(); r.by.eg.click(); assert.equal(r.get(), 'eg');
  r.by.eg.click(); assert.equal(r.get(), 'eg');
});

test('sheet button: falls back to cut and fill when the layer before is gone', () => {
  const r = rig();
  r.by.egd.click(); r.by.grading.click(); r.by.egd.hidden = true; r.by.grading.click();
  assert.equal(r.get(), 'cf'); assert.deepEqual(r.on(), ['cf']);
});
