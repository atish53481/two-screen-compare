#!/usr/bin/env node
/**
 * Writes browser-rendered sample screenshots with REAL text for the data-first checks of the Two Screen Comparison
 * tab to public/test-screenshots/data/. Fictional data only. Each DEV file is one acceptance case against prod.png.
 * The PNGs are committed so unit tests need no browser; re-run after changing the template:
 *   node scripts/make-data-screenshots.js
 */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { chromium } = require('playwright');

const out = path.join(__dirname, '..', 'public', 'test-screenshots', 'data');

const ROWS = [
  { inv: 'INV-101', cust: 'Acme Corp', status: 'Approved', amount: '$4,200.00', date: '2026-11-02' },
  { inv: 'INV-102', cust: 'Globex Ltd', status: 'Approved', amount: '$1,150.50', date: '2026-11-05' },
  { inv: 'INV-103', cust: 'Initech', status: 'Pending', amount: '$980.00', date: '2026-11-09' },
  { inv: 'INV-104', cust: 'Umbrella Inc', status: 'Rejected', amount: '$2,640.00', date: '2026-11-14' },
  { inv: 'INV-105', cust: 'Stark Supply', status: 'Approved', amount: '$7,325.25', date: '2026-11-21' },
];

function page(o = {}) {
  const c = {
    users: '1,248', revenue: '$12,500.00', conversion: '3.4%', updated: '10:42 AM', rows: ROWS,
    primary: '#2563eb', font: 'Arial, Helvetica, sans-serif', weight: 400, chart: true, checked: true, addEnabled: true, ...o,
  };
  const bars = [40, 65, 52, 80, 71, 90];
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box} body{margin:0;font-family:${c.font};font-weight:${c.weight};color:#111827;background:#fff;font-size:15px}
  header{display:flex;justify-content:space-between;align-items:center;padding:14px 24px;background:${c.primary};color:#fff}
  header h1{margin:0;font-size:22px} main{padding:18px 24px}
  .cards{display:flex;gap:16px} .card{flex:1;border:1px solid #d1d5db;border-radius:8px;padding:12px 16px}
  .card .k{color:#4b5563;font-size:14px} .card .v{font-size:24px;font-weight:700;margin-top:4px}
  table{width:100%;border-collapse:collapse;margin-top:18px} th,td{border-bottom:1px solid #e5e7eb;padding:8px 10px;text-align:left}
  th{background:#f3f4f6;font-size:14px} .row2{display:flex;gap:24px;margin-top:18px;align-items:flex-start}
  .chart{width:420px;height:170px;border:1px solid #d1d5db;border-radius:8px;padding:8px}
  .form{flex:1;border:1px solid #d1d5db;border-radius:8px;padding:14px} button{border:0;border-radius:6px;padding:8px 16px;font-size:15px;color:#fff}
  </style></head><body>
  <header><h1>Billing Dashboard</h1><div>Last updated: ${c.updated}</div></header>
  <main>
    <div class="cards">
      <div class="card"><div class="k">Active Users</div><div class="v">${c.users}</div></div>
      <div class="card"><div class="k">Revenue</div><div class="v">${c.revenue}</div></div>
      <div class="card"><div class="k">Conversion</div><div class="v">${c.conversion}</div></div>
    </div>
    <table><thead><tr><th>Invoice</th><th>Customer</th><th>Status</th><th>Amount</th><th>Date</th></tr></thead><tbody>
    ${c.rows.map((r) => `<tr><td>${r.inv}</td><td>${r.cust}</td><td>${r.status}</td><td>${r.amount}</td><td>${r.date}</td></tr>`).join('')}
    </tbody></table>
    <div class="row2">
      <div class="chart">${c.chart ? `<svg width="400" height="150" viewBox="0 0 400 150">
        ${bars.map((h, i) => `<rect x="${20 + i * 62}" y="${130 - h}" width="38" height="${h}" fill="${i % 2 ? '#f59e0b' : '#10b981'}"/>`).join('')}
        <line x1="10" y1="130" x2="395" y2="130" stroke="#6b7280"/></svg>` : ''}</div>
      <div class="form">
        <label><input type="checkbox" ${c.checked ? 'checked' : ''}> Email alerts</label>
        <div style="margin-top:12px"><button style="background:${c.addEnabled ? c.primary : '#9ca3af'}" ${c.addEnabled ? '' : 'disabled'}>Add User</button></div>
      </div>
    </div>
  </main></body></html>`;
}

/** Form with outlined inputs, plus a total outside any control. */
function formPage(o = {}) {
  const c = { email: 'john@acme.test', total: '$310.00', ...o };
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:0;font:16px Arial,sans-serif;color:#111827;background:#fff;padding:24px} h1{font-size:24px;margin:0 0 20px}
  label{display:block;margin:14px 0 6px} .in{width:320px;height:40px;border:1px solid #6b7280;border-radius:4px;padding:10px 12px;box-sizing:border-box;line-height:18px}
  .tot{margin-top:28px;font-size:20px}</style></head><body><h1>Contact details</h1>
  <label>Full name</label><div class="in">Jordan Smith</div>
  <label>Contact email</label><div class="in">${c.email}</div>
  <label>Country</label><div class="in">Canada</div>
  <div class="tot">Total due: ${c.total}</div></body></html>`;
}

/** Bar chart with axis labels and a legend, below ordinary page text. */
function chartPage(o = {}) {
  const c = { legend: 'Returns', note: 'Prepared by Finance', ...o };
  const bars = [60, 95, 75, 120, 105, 140];
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font:16px Arial,sans-serif;color:#111827;background:#fff;padding:24px}</style></head><body>
  <p style="margin:0 0 110px">${c.note}</p>
  <svg width="700" height="300" viewBox="0 0 700 300" font-family="Arial" font-size="16" fill="#111827">
  ${bars.map((h, i) => `<rect x="${60 + i * 80}" y="${220 - h}" width="50" height="${h}" fill="${i % 2 ? '#d97706' : '#059669'}"/><text x="${68 + i * 80}" y="242">${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'][i]}</text>`).join('')}
  <rect x="60" y="262" width="14" height="14" fill="#059669"/><text x="82" y="275">Sales</text>
  <rect x="180" y="262" width="14" height="14" fill="#d97706"/><text x="202" y="275">${c.legend}</text></svg></body></html>`;
}

const changedRows = ROWS.map((r) =>
  r.inv === 'INV-102' ? { ...r, status: 'Pending' } : r.inv === 'INV-104' ? { ...r, inv: 'INV-106' } : r.inv === 'INV-105' ? { ...r, date: '2026-11-22' } : r
);

const CASES = {
  'prod.png': {},
  'dev-identical.png': {},
  'dev-data-changed.png': { users: '1,250', revenue: '$1,250.00', rows: changedRows },
  'dev-missing-row.png': { rows: ROWS.filter((r) => r.inv !== 'INV-103') },
  'dev-sorted.png': { rows: [...ROWS].reverse() },
  'dev-restyled.png': { primary: '#059669', font: 'Verdana, Geneva, sans-serif' },
  'dev-clock.png': { updated: '11:05 AM' },
  'dev-chart-missing.png': { chart: false },
  'dev-form-state.png': { checked: false, addEnabled: false },
};

/** One page in two unrelated designs (theme, font, wrapping, case, alignment): the data decides, never the CSS. */
const PLAIN =
  'body{font:16px Arial;background:#fff;color:#111;padding:24px}h1{font-size:30px}.intro{width:900px}.cards{display:flex;gap:24px}.card{border:1px solid #ccc;padding:16px;width:260px}.v{font-size:28px;margin-top:6px}table{margin-top:24px;border-collapse:collapse;width:900px}td,th{border:1px solid #ccc;padding:10px;text-align:left}button{padding:10px 20px;background:#2563eb;color:#fff;border:0}.note{width:700px}';
const THEMED =
  'body{font:19px Georgia;background:#10151f;color:#e6edf3;padding:40px 60px}h1{font-size:40px;text-align:center;color:#34d399}.intro{width:560px;line-height:1.5}.cards{display:flex;gap:60px;justify-content:center}.card{background:#1d2636;padding:20px;width:300px;border-radius:14px;text-align:center}.l{text-transform:uppercase;letter-spacing:1px}.v{font-size:36px;margin-top:10px;color:#34d399}table{margin-top:30px;width:1100px;border-collapse:collapse}td,th{padding:9px;text-align:left}.c2{padding-top:15px}.c3{text-align:right;padding-bottom:17px}.note{width:420px}button{padding:12px 30px;border-radius:20px;background:#059669;color:#fff;border:0;font:bold 18px Georgia}';
const ACCOUNTS = [
  ['AC-1001', 'Acme Corp', 'Active', '$4,200.00'],
  ['AC-1002', 'Globex Ltd', 'Pending', '$1,150.50'],
  ['AC-1003', 'Initech', 'Suspended', '$980.00'],
  ['AC-1004', 'Umbrella Inc', 'Active', '$2,640.00'],
];
function accountsPage(css, o = {}) {
  const d = { users: '1,248', refresh: 'night', rows: ACCOUNTS, ...o };
  return `<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;width:1280px;min-height:800px}${css}</style>
  <h1>Customer Accounts Overview</h1><p class="intro">This report lists every active customer account together with the current balance, the assigned manager and the date of the last successful payment received by our billing team.</p>
  <div class="cards">${[['Active Users', d.users], ['Total Revenue', '$12,500.00'], ['Open Tickets', '37']].map(([l, v]) => `<div class="card"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('')}</div>
  <table><tr><th>Account</th><th>Customer</th><th>Status</th><th>Balance</th></tr>${d.rows.map((r) => `<tr>${r.map((c, i) => `<td class="c${i}">${c}</td>`).join('')}</tr>`).join('')}</table>
  <p class="note">Balances are refreshed every ${d.refresh} and may differ from the live ledger until the settlement process has completed.</p><button>Export Report</button>`;
}
/** ACCOUNTS with some cells replaced: { 'AC-1002': { 2: 'Approved' } } */
const withCells = (edits) => ACCOUNTS.map((r) => r.map((c, i) => edits[r[0]]?.[i] ?? c));

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  try {
    const shoot = async (html, scale = 1, viewport = { width: 1000, height: 640 }) => {
      const p = await browser.newPage({ viewport, deviceScaleFactor: scale });
      await p.setContent(html);
      const buf = await p.screenshot();
      await p.close();
      return buf;
    };
    for (const [name, o] of Object.entries(CASES)) fs.writeFileSync(path.join(out, name), await shoot(page(o)));
    // the same page captured 60px further down (scrolled), with and without a changed amount
    const scrolled = (b) => sharp(b).extract({ left: 0, top: 60, width: 1000, height: 580 }).extend({ bottom: 60, background: '#ffffff' }).png().toBuffer();
    fs.writeFileSync(path.join(out, 'dev-scrolled.png'), await scrolled(await shoot(page())));
    fs.writeFileSync(path.join(out, 'dev-scrolled-changed.png'), await scrolled(await shoot(page({ rows: ROWS.map((r) => (r.inv === 'INV-104' ? { ...r, amount: '$2,999.00' } : r)) }))));
    fs.writeFileSync(path.join(out, 'prod-form-fields.png'), await shoot(formPage()));
    fs.writeFileSync(path.join(out, 'dev-form-fields.png'), await shoot(formPage({ email: 'jane@acme.test', total: '$320.00' })));
    fs.writeFileSync(path.join(out, 'prod-chart-labels.png'), await shoot(chartPage()));
    fs.writeFileSync(path.join(out, 'dev-chart-labels.png'), await shoot(chartPage({ legend: 'Refunds', note: 'Prepared by Accounts' })));
    const accounts = async (name, css, o) => fs.writeFileSync(path.join(out, name), await shoot(accountsPage(css, o), 1, { width: 1280, height: 900 }));
    await accounts('prod-accounts.png', PLAIN);
    await accounts('dev-accounts-restyled.png', THEMED);
    await accounts('dev-accounts-changed.png', THEMED, { users: '1,250', refresh: 'hour', rows: withCells({ 'AC-1002': { 2: 'Approved' }, 'AC-1003': { 3: '$890.00' } }) });
    await accounts('dev-accounts-swapped.png', THEMED, { rows: withCells({ 'AC-1001': { 2: 'Pending' }, 'AC-1002': { 2: 'Active' } }) });
    await accounts('dev-accounts-missing.png', THEMED, { rows: ACCOUNTS.filter((r) => r[0] !== 'AC-1003') });
    // spreadsheet cells with one character each, inside grid lines and a selection frame cut off by the crop
    const cells = async (name, f) => {
      const rows = Array.from({ length: 9 }, (_, r) => `<tr>${Array.from({ length: 8 }, (_x, c) => { const v = f(r, c); return `<td class="${v && v.sel ? 's' : ''}">${v && v.sel ? v.sel : v ?? ''}</td>`; }).join('')}</tr>`).join('');
      const html = `<!doctype html><style>body{margin:0;background:#fff;font:15px Calibri,Arial}table{border-collapse:collapse}td{border:1px solid #d4d4d4;width:64px;height:20px;padding:0 2px;text-align:right}.s{outline:2px solid #217346;outline-offset:-1px}</style><table>${rows}</table>`;
      const full = await shoot(html, 1, { width: 560, height: 200 });
      fs.writeFileSync(path.join(out, name), name.startsWith('cell-') ? await sharp(full).extract({ left: 0, top: 0, width: 537, height: 190 }).png().toBuffer() : full);
    };
    const only = (v) => (r, c) => (r === 8 && c === 7 ? { sel: v } : '');
    await cells('cell-1.png', only('1'));
    await cells('cell-2.png', only('2'));
    await cells('cell-blank.png', () => '');
    const digit = (r, c) => (r < 5 && c < 4 ? String((r * 4 + c) % 10) : '');
    await cells('cells-prod.png', digit);
    await cells('cells-dev-changed.png', (r, c) => (r === 2 && c === 1 ? '5' : digit(r, c)));
    // same page at device pixel ratio 2 (different resolution, same data)
    fs.writeFileSync(path.join(out, 'dev-2x.png'), await shoot(page(), 2));
    // low quality: downscaled, blurred, heavy JPEG, with the amounts changed (values must not be invented)
    const lq = await shoot(page({ users: '1,250' }));
    const small = await sharp(lq).resize(420).blur(0.9).jpeg({ quality: 18 }).toBuffer();
    fs.writeFileSync(path.join(out, 'dev-lowquality.jpg'), await sharp(small).resize(1000).jpeg({ quality: 25 }).toBuffer());
  } finally {
    await browser.close();
  }
  fs.writeFileSync(
    path.join(out, 'README.md'),
    `# Data-first sample screenshots (fictional data)

Generated by \`node scripts/make-data-screenshots.js\` (headless Chromium). Use **prod.png** as PROD:

| DEV file | Expect (default scope: Data & Text) |
|---|---|
| dev-identical.png | No material differences |
| dev-data-changed.png | Active Users 1,248→1,250, Revenue $12,500.00→$1,250.00, INV-102 status Approved→Pending, INV-104→INV-106, INV-105 date changed |
| dev-missing-row.png | Record INV-103 missing in DEV |
| dev-sorted.png | No data mismatches (rows matched by invoice ID, not position) |
| dev-restyled.png | No data mismatches; with CSS & Visual Styling checked → color/typography findings |
| dev-clock.png | "Last updated" time changed; add ignore field \`Last updated\` → excluded and logged |
| dev-chart-missing.png | Nothing with the default scope; with Images & Diagrams → chart missing in DEV |
| dev-form-state.png | Nothing with the default scope; with Form Elements & States → checkbox/button state findings |
| dev-2x.png | Different resolution, same data → no data mismatches without choosing an alignment |
| dev-scrolled.png | Captured 60px further down: auto-aligned by landmarks, no claimed mismatches |
| dev-scrolled-changed.png | Scrolled, and INV-104 amount $2,640.00→$2,999.00: exactly one mismatch |
| dev-form-fields.png (PROD: prod-form-fields.png) | Email field and total differ; Form Elements & States alone: only the email field |
| dev-chart-labels.png (PROD: prod-chart-labels.png) | Images & Diagrams alone: only the legend Returns→Refunds |
| dev-lowquality.jpg | Blurry: unreadable items flagged Uncertain / needs review, no invented values |
`
  );
  console.log(`Wrote ${Object.keys(CASES).length + 8} screenshots to ${out}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
