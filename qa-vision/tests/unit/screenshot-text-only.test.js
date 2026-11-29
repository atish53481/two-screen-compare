/**
 * Data & Text compares text and data ONLY: a completely different design (theme, font, wrapping, case, alignment)
 * is not a difference, while every real change in it still is. Real OCR on public/test-screenshots/data/*accounts*.png
 * plus synthetic words. Run after `npm run build:engine`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { compareScreenshots } = require('../../engine-dist/engine/screenshot-compare.js');
const { diffData } = require('../../engine-dist/engine/screenshot-data.js');
const { ocrStatus, shutdownOcr } = require('../../engine-dist/engine/screenshot-ocr.js');

const img = (n) => fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'test-screenshots', 'data', n));
const skip = !ocrStatus().available && 'OCR model not installed';
test.after(() => shutdownOcr());
const run = async (dev, scope) => {
  const r = await compareScreenshots(img(dev), img('prod-accounts.png'), { includeEvidence: false, ...(scope ? { scope } : {}) });
  return { r, real: r.findings.filter((f) => f.number > 0) };
};
const brief = (list) => list.map((f) => `${f.status}: ${f.devValue} / ${f.prodValue}`);

test('same data in another design: no findings and no pixel warnings', { skip }, async () => {
  const { r, real } = await run('dev-accounts-restyled.png');
  assert.deepEqual(brief(real), []);
  assert.equal(r.status, 'no-differences');
  assert.ok(!r.warnings.some((w) => /pixel/i.test(w)), r.warnings.join());
});

test('real changes inside another design: exactly those, with exact values', { skip }, async () => {
  const { real } = await run('dev-accounts-changed.png');
  const short = real.map((f) =>
    f.devValue.length > 40 ? /DEV “(\w+)”, PROD “(\w+)”/.exec(f.evidence).slice(1).join('|') : `${f.devValue}|${f.prodValue}`
  );
  assert.deepEqual(short.sort(), ['$890.00|$980.00', '1,250|1,248', 'Approved|Pending', 'hour|night'].sort());
  assert.ok(real.every((f) => f.scope === 'data_text' && f.status === 'mismatch'));
});

test('statuses swapped between two records are reported, not treated as moved text', { skip }, async () => {
  const { real } = await run('dev-accounts-swapped.png');
  assert.deepEqual(brief(real).sort(), ['mismatch: Active / Pending', 'mismatch: Pending / Active']);
});

test('a record missing from another design is the only finding', { skip }, async () => {
  const { real } = await run('dev-accounts-missing.png');
  assert.equal(real.length, 1, brief(real).join('; '));
  assert.equal(real[0].status, 'missing-in-dev');
  assert.match(real[0].prodValue, /AC-1003/);
});

test('styling stays available as its own option and never appears under Data & Text', { skip }, async () => {
  const r = await compareScreenshots(img('dev-restyled.png'), img('prod.png'), { includeEvidence: false, scope: ['data_text', 'css_styling'] });
  const real = r.findings.filter((f) => f.number > 0);
  assert.deepEqual(brief(real.filter((f) => f.scope === 'data_text')), []);
  assert.ok(real.some((f) => f.scope === 'css_styling'));
});

const pair = async (dev, prod) => {
  const r = await compareScreenshots(img(dev), img(prod), { includeEvidence: false });
  return { r, real: r.findings.filter((f) => f.number > 0) };
};

test('a single digit in a spreadsheet cell: 1 vs 2 is a mismatch, 1 vs 1 is not', { skip }, async () => {
  assert.deepEqual(brief((await pair('cell-1.png', 'cell-2.png')).real), ['mismatch: 1 / 2']);
  // captured from a spreadsheet: 8px digits beside the selection frame, cut off by the crop
  assert.deepEqual(brief((await pair('cell-captured-1.png', 'cell-captured-2.png')).real), ['mismatch: 1 / 2']);
  const same = await pair('cell-1.png', 'cell-1.png');
  assert.equal(same.r.status, 'no-differences');
  assert.equal(same.r.summary.matchedItems, 1);
});

test('grid of single digits: every cell is read, the changed one is the only finding', { skip }, async () => {
  const { r, real } = await pair('cells-dev-changed.png', 'cells-prod.png');
  assert.equal(r.ocr.devTextItems, 20);
  assert.deepEqual(brief(real), ['mismatch: 5 / 9']);
});

test('no text read in either screenshot is uncertain, never "no differences"', { skip }, async () => {
  const { r, real } = await pair('cell-blank.png', 'cell-blank.png');
  assert.equal(r.status, 'compared');
  assert.equal(real.length, 1);
  assert.equal(real[0].status, 'uncertain');
});

const OPTS = { matching: 'normalized', caseSensitive: false, numericTolerance: 0, minConfidence: 60, ignoreFields: [] };
const line = (y, x0, text) => {
  let x = x0;
  return {
    words: text.split(' ').map((w) => {
      const o = { text: w, conf: 95, bbox: { x, y, width: w.length * 8, height: 12 } };
      x += w.length * 8 + 4;
      return o;
    }),
  };
};
const diff = (dev, prod) => diffData({ dev: { lines: dev, width: 800, height: 400 }, prod: { lines: prod, width: 800, height: 400 }, opts: OPTS }).items;

test('re-wrapped paragraph: equal text matches, a changed number is one finding', () => {
  const prod = [line(20, 20, 'Your plan includes 25 users and is renewed on the first day of every month')];
  const wrap = (n) => [line(20, 20, `Your plan includes ${n} users and is`), line(38, 20, 'renewed on the first day of every month')];
  assert.deepEqual(diff(wrap(25), prod), []);
  const items = diff(wrap(35), prod);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'mismatch');
  assert.equal(items[0].valueType, 'number');
});

test('look-alike letters are not data; digits, signs and added text are', () => {
  assert.deepEqual(diff([line(20, 20, 'New Ul settings')], [line(20, 20, 'New UI settings')]), []);
  assert.equal(diff([line(20, 20, 'Level 10')], [line(20, 20, 'Level 1O')]).length, 1);
  assert.equal(diff([line(20, 20, '-25')], [line(20, 20, '25')]).length, 1);
  assert.equal(diff([line(20, 20, 'Balance due')], [line(20, 20, 'Balance due'), line(80, 20, 'Final notice')]).length, 1);
});
