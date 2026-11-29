/**
 * Two Screen Comparison: scrolled captures, form controls, chart labels and redaction with REAL text (local OCR) on
 * the fixtures in public/test-screenshots/data/. Run after `npm run build:engine`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { compareScreenshots } = require('../../engine-dist/engine/screenshot-compare.js');
const { ocrStatus, shutdownOcr } = require('../../engine-dist/engine/screenshot-ocr.js');

const DIR = path.join(__dirname, '..', '..', 'public', 'test-screenshots', 'data');
const img = (n) => fs.readFileSync(path.join(DIR, n));
const cmp = (dev, opts = {}, prod = 'prod.png') => compareScreenshots(img(dev), img(prod), { includeEvidence: false, ...opts });
const real = (r) => r.findings.filter((f) => f.number > 0);
const confirmed = (r) => real(r).filter((f) => f.status !== 'uncertain');
const titles = (r) => JSON.stringify(real(r).map((f) => `${f.code} ${f.status} ${f.title} ${f.devValue}/${f.prodValue}`));
const skip = !ocrStatus().available && 'OCR model not installed';
test.after(() => shutdownOcr());

test('scrolled capture, Data & Text: no claimed mismatch or missing record; offset explained', { skip }, async () => {
  const r = await cmp('dev-scrolled.png');
  assert.equal(confirmed(r).length, 0, titles(r));
  assert.equal(r.alignment.mode, 'landmarks');
  assert.match(r.alignment.description, /60/);
  assert.ok(Math.abs(r.alignment.prodOffsetY - 60) <= 1, String(r.alignment.prodOffsetY));
});

test('scrolled capture with a changed value: found once, boxes correct in each original', { skip }, async () => {
  const r = await cmp('dev-scrolled-changed.png');
  const f = confirmed(r);
  assert.equal(f.length, 1, titles(r));
  assert.equal(f[0].devValue, '$2,999.00');
  assert.equal(f[0].prodValue, '$2,640.00');
  assert.ok(Math.abs(f[0].prodBbox.y - f[0].devBbox.y - 60) <= 4, `${f[0].devBbox.y} ${f[0].prodBbox.y}`);
});

test('scrolled capture, all checks with landmark alignment: no false visual findings', { skip }, async () => {
  const scope = ['data_text', 'images_diagrams', 'css_styling', 'alignment_layout', 'form_states'];
  const r = await cmp('dev-scrolled.png', { scope, alignment: 'landmarks' });
  assert.equal(confirmed(r).length, 0, titles(r));
  const none = await cmp('dev-scrolled.png', { scope });
  assert.ok(none.warnings.some((w) => /offset/i.test(w)), 'without alignment the offset is warned about');
});

test('2x capture with landmark alignment: no data mismatches, visual checks run', { skip }, async () => {
  const r = await cmp('dev-2x.png', { scope: ['data_text', 'images_diagrams'], alignment: 'landmarks' });
  assert.equal(r.pixelAnalysis, true);
  assert.equal(confirmed(r).filter((f) => f.scope === 'data_text').length, 0, titles(r));
});

test('form states only: checkbox and greyed button are both reported', { skip }, async () => {
  const r = await cmp('dev-form-state.png', { scope: ['form_states'] });
  assert.equal(real(r).length, 2, titles(r));
  assert.ok(real(r).every((f) => f.scope === 'form_states'));
});

test('form field value: Form scope alone reports it; with Data & Text it is one data finding', { skip }, async () => {
  const only = await cmp('dev-form-fields.png', { scope: ['form_states'] }, 'prod-form-fields.png');
  const f = real(only).find((x) => x.devValue === 'jane@acme.test');
  assert.ok(f && f.scope === 'form_states' && f.prodValue === 'john@acme.test', titles(only));
  assert.equal(real(only).length, 1, 'text outside controls is not a form finding: ' + titles(only));
  const both = await cmp('dev-form-fields.png', { scope: ['data_text', 'form_states'] }, 'prod-form-fields.png');
  assert.equal(real(both).filter((x) => x.devValue === 'jane@acme.test').length, 1, titles(both));
});

test('chart legend change: Images & Diagrams alone reports the label with both readings', { skip }, async () => {
  const r = await cmp('dev-chart-labels.png', { scope: ['images_diagrams'] }, 'prod-chart-labels.png');
  const f = real(r);
  assert.equal(f.length, 1, titles(r));
  assert.equal(f[0].scope, 'images_diagrams');
  assert.match(f[0].devValue, /Refunds/);
  assert.match(f[0].prodValue, /Returns/);
  assert.ok(r.summary.limitations.some((l) => /plotted/i.test(l)));
});

test('redaction: personal data removed from findings and boxes returned for masking, only when configured', { skip }, async () => {
  const off = await cmp('dev-form-fields.png', {}, 'prod-form-fields.png');
  assert.ok(JSON.stringify(off).includes('jane@acme.test'));
  const on = await cmp('dev-form-fields.png', { redactPii: true }, 'prod-form-fields.png');
  assert.doesNotMatch(JSON.stringify(on), /jane@acme|john@acme/);
  assert.ok(real(on).some((f) => /redacted/.test(f.devValue || '')), 'the mismatch itself is still reported');
  assert.ok(on.redaction.dev.length >= 1 && on.redaction.prod.length >= 1);
});
