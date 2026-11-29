/**
 * Two Screen Comparison: spec items added after the first data-first release (pure logic + synthetic pixels).
 * Real-text (OCR) cases: screenshot-spec-gaps-ocr.test.js. Run after `npm run build:engine`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { PNG } = require('pngjs');
const { diffData, valuesEqual, parseValue } = require('../../engine-dist/engine/screenshot-data.js');
const { compareScreenshots, sanitizeTextOptions } = require('../../engine-dist/engine/screenshot-compare.js');
const { estimateTransform } = require('../../engine-dist/engine/screenshot-align.js');
const { redactShotText } = require('../../engine-dist/engine/screenshot-redact.js');
const { applyReadingEdit, summarizeFindings } = require('../../engine-dist/engine/screenshot-edit.js');
const { drawScreen } = require('../helpers/synthetic-screens');

const OPTS = sanitizeTextOptions({});
const eq = (a, b, o = {}, field) => valuesEqual(a, b, { ...OPTS, ...o }, field);
const real = (r) => r.findings.filter((f) => f.number > 0);

// ---------------------------------------------------------------- data normalization

test('dates: the time part is compared, not dropped', () => {
  assert.equal(eq('2026-11-21 10:00', '2026-11-21 14:00'), false);
  assert.equal(eq('2026-11-21 10:00', '2026-11-21'), false);
  assert.equal(eq('2026-11-21 14:30', 'Nov 21, 2026 2:30 PM'), true);
  assert.equal(eq('2:30 PM', '14:30'), true);
  assert.equal(eq('12:05 AM', '00:05'), true);
  assert.equal(eq('2:30 PM', '2:30 AM'), false);
});

test('time zones: a visible difference counts; equal instants match', () => {
  assert.equal(eq('2026-11-21 10:00 UTC', '2026-11-21 10:00 EST'), false);
  assert.equal(eq('2026-11-21 10:00 UTC', '2026-11-21 10:00'), false);
  assert.equal(eq('2026-11-21T10:00Z', '2026-11-21 10:00 UTC'), true);
  assert.equal(eq('2026-11-21T10:00Z', '2026-11-21T15:30+05:30'), true);
});

test('date locale: numeric dates use the configured order; unambiguous ones resolve; ambiguous stay text', () => {
  assert.equal(eq('03/11/2026', '2026-11-03', { dateOrder: 'dmy' }), true);
  assert.equal(eq('03/11/2026', '2026-11-03', { dateOrder: 'mdy' }), false);
  assert.equal(eq('11/03/2026', '2026-11-03', { dateOrder: 'mdy' }), true);
  assert.equal(eq('25/11/2026', '2026-11-25'), true);
  assert.equal(eq('03/11/2026', '2026-11-03'), false);
});

test('identifiers: exact by default, configurable; numeric IDs are never numbers', () => {
  assert.equal(eq('INV-a1', 'INV-A1'), false);
  assert.equal(eq('INV-a1', 'INV-A1', { identifierMatching: 'normalized' }), true);
  assert.equal(eq('00123', '123'), false);
  assert.equal(parseValue('00123').type, 'identifier');
  assert.equal(eq('10023', '10024', { numericTolerance: 5 }, 'Order ID'), false);
  assert.equal(eq('10023', '10024', { numericTolerance: 5 }, 'Active Users'), true);
});

test('numbers: Indian grouping, signed currency, configured locale', () => {
  assert.equal(eq('₹1,25,000', '₹125000'), true);
  assert.equal(parseValue('-$1,250.00').type, 'currency');
  assert.equal(eq('-$1,250.00', '($1250.00)'), true);
  assert.equal(eq('-$1,250.00', '$1,250.00'), false);
  assert.equal(eq('1.250', '1250', { numberLocale: 'eu' }), true);
  assert.equal(eq('1.250,50', '1250,5', { numberLocale: 'eu' }), true);
  assert.equal(eq('1,250', '1250', { numberLocale: 'us' }), true);
  assert.equal(eq('1.250', '1250'), false, 'not guessed without a locale');
});

// ---------------------------------------------------------------- alignment by landmarks

const W = (text, x, y, conf = 95) => ({ text, conf, bbox: { x, y, width: text.length * 8, height: 12 } });
const side = (words, width = 800, height = 600) => ({ lines: words.map((w) => ({ words: [w] })), width, height });
const NAMES = ['Dashboard', 'Invoice', 'Customer', 'Status', 'Globex', 'Initech', 'Umbrella', 'Stark', 'Revenue', 'Users'];
const at = (s, dx, dy) =>
  side(
    NAMES.map((t, i) => {
      const w = W(t, 20 + (i % 3) * 200, 100 + i * 40);
      return { ...w, bbox: { x: w.bbox.x * s + dx, y: w.bbox.y * s + dy, width: w.bbox.width * s, height: w.bbox.height * s } };
    })
  );

test('landmarks: scroll offset and zoom are recovered; unrelated screens give none', () => {
  const t = estimateTransform(at(1, 0, 0), at(1, 0, 60));
  assert.ok(t && Math.abs(t.scale - 1) < 0.01 && Math.abs(t.dy - 60) < 2 && Math.abs(t.dx) < 2, JSON.stringify(t));
  const z = estimateTransform(at(1, 0, 0), at(2, 10, -30));
  assert.ok(z && Math.abs(z.scale - 2) < 0.02 && Math.abs(z.dx - 10) < 3 && Math.abs(z.dy + 30) < 3, JSON.stringify(z));
  const other = side(['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'].map((s, i) => W(s, 10, 30 * i)));
  assert.equal(estimateTransform(at(1, 0, 0), other), null);
});

test('landmarks: one outlier does not move the estimate', () => {
  const p = at(1, 0, 60);
  p.lines[3].words[0].bbox.y += 200;
  const t = estimateTransform(at(1, 0, 0), p);
  assert.ok(t && Math.abs(t.dy - 60) < 2 && t.inliers === NAMES.length - 1, JSON.stringify(t));
});

test('scrolled capture: text outside the other visible area is uncertain, not "missing"', () => {
  const prod = side([W('Header', 20, 10), W('Users', 20, 100), W('Orders', 20, 200)]);
  const dev = side([W('Users', 20, 40), W('Orders', 20, 140)]);
  const out = diffData({ dev, prod, opts: OPTS, transform: { scale: 1, dx: 0, dy: 60, inliers: 2, total: 2 } });
  assert.equal(out.items.length, 1);
  assert.equal(out.items[0].kind, 'uncertain');
  assert.match(out.items[0].explanation, /outside/i);
});

// ---------------------------------------------------------------- redaction

test('redaction: secrets always, personal data only when configured', () => {
  assert.doesNotMatch(redactShotText('Password: hunter2', false), /hunter2/);
  assert.doesNotMatch(redactShotText('key sk-abcdefghijklmnop1234567890', false), /sk-abc/);
  assert.doesNotMatch(redactShotText('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijk', false), /eyJ/);
  assert.match(redactShotText('Mail jane@acme.com', false), /jane@acme\.com/);
  assert.doesNotMatch(redactShotText('Mail jane@acme.com', true), /jane/);
  assert.doesNotMatch(redactShotText('Card 4111 1111 1111 1111', true), /4111/);
  assert.doesNotMatch(redactShotText('Call +1 (555) 123-4567', true), /555/);
  for (const keep of ['1,248', '$12,500.00', 'INV-101', '2026-11-21', 'Tokens used: 1,250', '2026-11-21 10:00', 'Order 1234567890'])
    assert.equal(redactShotText(keep, true), keep);
});

// ---------------------------------------------------------------- editable readings

const finding = (o = {}) => ({
  id: 'a', number: 1, code: 'DATA-001', scope: 'data_text', status: 'uncertain', category: 'data', title: 't',
  devValue: '1,25O', prodValue: '1,250', valueType: 'number', severitySuggestion: 'low', confidence: 0.4, reviewStatus: 'needs-review', ...o,
});

test('editable readings: a correction re-compares, keeps the raw OCR text, and updates totals', () => {
  const same = applyReadingEdit(finding(), { dev: '1,250' }, OPTS);
  assert.equal(same.status, 'matched');
  assert.equal(same.devValue, '1,250');
  assert.equal(same.ocrReading.dev, '1,25O');
  const diff = applyReadingEdit(finding(), { dev: '1,260' }, OPTS);
  assert.equal(diff.status, 'mismatch');
  assert.equal(diff.severitySuggestion, 'high');
  const s = summarizeFindings([same, { ...diff, id: 'b' }, finding({ id: 'c' })], ['data_text']);
  assert.deepEqual(s.byScope.data_text, { checked: true, findings: 2, mismatches: 1, uncertain: 1 });
  assert.equal(s.confirmedMismatches, 1);
  assert.equal(s.uncertainItems, 1);
  assert.equal(s.correctedMatches, 1);
  assert.equal(s.byScope.css_styling.checked, false);
  assert.deepEqual(applyReadingEdit(finding(), undefined, OPTS), finding(), 'no edit, no change');
});

test('editable readings: an empty correction means "not visible on this side"', () => {
  const f = applyReadingEdit(finding({ status: 'mismatch' }), { dev: '' }, OPTS);
  assert.equal(f.devValue, null);
  assert.equal(f.status, 'missing-in-dev');
});

// ---------------------------------------------------------------- pixels: toggles, controls, moves, thresholds

function blank(w = 400, h = 300) {
  const p = new PNG({ width: w, height: h });
  p.data.fill(255);
  return p;
}
function fill(p, x, y, w, h, c) {
  for (let yy = y; yy < y + h; yy++)
    for (let xx = x; xx < x + w; xx++) {
      const i = (yy * p.width + xx) * 4;
      p.data[i] = c[0];
      p.data[i + 1] = c[1];
      p.data[i + 2] = c[2];
      p.data[i + 3] = 255;
    }
}
const box = (p, x, y, w, h, c = [118, 118, 118]) => {
  fill(p, x, y, w, 1, c);
  fill(p, x, y + h - 1, w, 1, c);
  fill(p, x, y, 1, h, c);
  fill(p, x + w - 1, y, 1, h, c);
};
const png = (fn) => {
  const p = blank();
  fn(p);
  return PNG.sync.write(p);
};
const go = (d, p, scope, o = {}) => compareScreenshots(d, p, { includeEvidence: false, ocr: false, scope, ...o });

test('checkbox toggled: a Form Elements & States finding, not an image finding', async () => {
  const un = png((p) => box(p, 40, 40, 14, 14));
  const ch = png((p) => {
    fill(p, 40, 40, 14, 14, [0, 117, 255]);
    fill(p, 44, 47, 6, 2, [255, 255, 255]);
  });
  const f = real(await go(un, ch, ['form_states']));
  assert.equal(f.length, 1, JSON.stringify(f.map((x) => x.title)));
  assert.equal(f[0].category, 'state');
  assert.match(f[0].title, /checked/i);
  assert.equal(real(await go(un, ch, ['images_diagrams'])).length, 0);
});

test('missing input control: reported under Form Elements & States on the right side', async () => {
  const f = real(await go(png(() => {}), png((p) => box(p, 60, 80, 200, 36)), ['form_states']));
  assert.equal(f.length, 1, JSON.stringify(f.map((x) => x.title)));
  assert.equal(f[0].status, 'missing-in-dev');
  assert.equal(f[0].devBbox, null);
  assert.match(f[0].title, /control/i);
});

const icon = (p, x, y) => {
  fill(p, x, y, 60, 60, [220, 38, 38]);
  fill(p, x + 10, y + 8, 20, 30, [250, 204, 21]);
  fill(p, x + 36, y + 30, 16, 24, [37, 99, 235]);
};
test('image moved far away: one layout "moved" finding instead of missing + extra', async () => {
  const d = png((p) => icon(p, 300, 200)), pr = png((p) => icon(p, 30, 30));
  const l = real(await go(d, pr, ['images_diagrams', 'alignment_layout']));
  assert.equal(l.length, 1, JSON.stringify(l.map((x) => x.title)));
  assert.equal(l[0].scope, 'alignment_layout');
  assert.match(l[0].title, /moved/i);
  assert.ok(l[0].devBbox.x > 250 && l[0].prodBbox.x < 100);
  assert.equal(real(await go(d, pr, ['images_diagrams'])).length, 0, 'a moved image is not a missing image');
});

test('layout thresholds: shifts below the configured pixels or percentage are suppressed', async () => {
  const d = drawScreen({ titleShiftX: 6 }), p = drawScreen();
  assert.equal(real(await go(d, p, ['alignment_layout'])).length, 1);
  const px = await go(d, p, ['alignment_layout'], { layout: { minShiftPx: 8 } });
  assert.equal(real(px).length, 0);
  assert.equal(px.settings.layout.minShiftPx, 8);
  assert.equal(real(await go(d, p, ['alignment_layout'], { layout: { minShiftPercent: 2 } })).length, 0); // 6/480 = 1.25%
});

test('AI crops: redacted areas are black before any crop is made', () => {
  const { masked } = require('../../engine-dist/engine/screenshot-ai.js');
  const img = { data: Buffer.alloc(20 * 20 * 4, 255), width: 20, height: 20 };
  const m = masked(img, [{ x: 5, y: 5, width: 4, height: 4 }]);
  assert.equal(m.data[(6 * 20 + 6) * 4], 0);
  assert.equal(m.data[(15 * 20 + 15) * 4], 255);
  assert.equal(img.data[(6 * 20 + 6) * 4], 255, 'original untouched');
});
