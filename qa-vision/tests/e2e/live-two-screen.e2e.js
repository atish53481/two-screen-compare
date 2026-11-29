// Live Comparison runs the Two Screen Comparison checks on two live pages: two unrelated designs of one page (theme,
// fonts, wrapping, case, order) with known data differences, served locally. Exact findings, nothing else.
const http = require('http');
const { engine, runSuite, idle, sleep } = require('./helpers');

const PLAIN =
  'body{font:16px Arial;margin:24px}.cards{display:flex;gap:24px}.card{border:1px solid #ccc;padding:12px;width:240px}table{border-collapse:collapse;width:800px}td,th{border:1px solid #ccc;padding:8px;text-align:left}.p{width:900px}';
const THEMED =
  'body{font:19px Georgia;margin:40px;background:#111;color:#eee}.cards{display:flex;gap:40px;flex-direction:row-reverse}.card{background:#234;padding:20px;width:280px;text-align:center}.l{text-transform:uppercase}table{width:1000px}td,th{padding:9px;text-align:left}.p{width:420px}.b{background:#059669;color:#fff;border-radius:20px;padding:12px}';
const ROWS = [['AC-1', 'Acme', 'Active', '$10.00'], ['AC-2', 'Globex', 'Pending', '$20.00'], ['AC-3', 'Initech', 'Closed', '$30.00']];
const LATE = "<script>setTimeout(()=>document.getElementById('late').textContent='7',900)</script>";
const page = (css, o) => `<!doctype html><title>t</title><style>${css}</style><h1>Accounts</h1>
<p class=p>This report lists every active customer together with the current balance and the date of the last ${o.w || 'payment'} received by the billing team.</p>
<div class=cards><div class=card><div class=l>Users</div><div><span>$</span><span>${o.u || '1,248'}</span></div></div><div class=card><div class=l>Tickets</div><div id=late>${o.delay ? '…' : o.t || '7'}</div></div></div>
<table><tr><th>Id<th>Name<th>Status<th>Amount</tr>${(o.rows || ROWS).map((r) => `<tr>${r.map((c) => `<td>${c}`).join('')}</tr>`).join('')}</table>
<div style="display:none">hidden ${o.n}</div><div style="position:absolute;left:-9999px">reader ${o.n}</div><input type=password value="secret-${o.n}">
<label>City <input name=city value="${o.city || 'Paris'}"></label><label><input type=checkbox name=ok ${o.chk ? 'checked' : ''}> Agree</label>
<iframe srcdoc="<p>Frame value ${o.fr || 'A1'}</p>" width=300 height=60></iframe><p><button class=b ${o.dis ? 'disabled' : ''}>Export</button> <a href="/two">Go</a></p>
<div style="height:900px"></div><p>Footer total ${o.f || '55'}</p>${o.delay ? LATE : ''}`;
const serve = (css, o) =>
  new Promise((r) => {
    const s = http.createServer((q, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      if (q.url === '/two' && o.moved) return res.writeHead(302, { location: '/else' }).end();
      res.end(q.url === '/two' ? `<style>${css}</style><h1>Second page</h1><p>Total 10</p>` : q.url === '/else' ? '<h1>Elsewhere</h1>' : page(css, o));
    });
    s.listen(0, '127.0.0.1', () => r({ close: () => s.close(), url: `http://localhost:${s.address().port}` }));
  });

const CHANGED = { n: 1, u: '1,250', w: 'invoice', t: '8', city: 'Rome', fr: 'B2', f: '56', dis: true, chk: true, rows: [ROWS[2], ['AC-2', 'Globex', 'Approved', '$20.00'], ROWS[0]] };

async function open(dev, prod, scope) {
  const a = await serve(THEMED, dev), b = await serve(PLAIN, prod);
  const id = await engine.startSessionWithRecorder(a.url, b.url, { scope, projectName: 'live-two-screen' });
  const s = engine.getSession(id);
  await idle(s);
  return { id, s, close: async () => { await engine.closeSession(id); a.close(); b.close(); } };
}

runSuite('Live Comparison = Two Screen Comparison on live pages', async ({ check }) => {
  const pairs = (s) => s.mismatches.map((m) => `${m.devValue} | ${m.prodValue}`);

  let t = await open({ n: 1, delay: true }, { n: 2 }, ['data_text']);
  check('same data in another design (one value arriving late): no differences', t.s.mismatches.length === 0, pairs(t.s).join('; '));
  check('the step says so, with the matches counted', t.s.lastStep.comparable && t.s.lastStep.findings.length === 0 && t.s.lastStep.matched > 20);
  await t.close();

  t = await open(CHANGED, { n: 2 }, ['data_text']);
  const got = pairs(t.s);
  for (const want of ['$1,250 | $1,248', '8 | 7', 'Approved | Pending', 'Rome | Paris', 'Frame value B2 | Frame value A1', 'Footer total 56 | Footer total 55']) check(`exact difference: ${want}`, got.includes(want));
  check('a re-wrapped paragraph with one changed word is one finding', t.s.mismatches.filter((m) => /invoice/.test(m.devValue) && /payment/.test(m.prodValue)).length === 1);
  check('nothing else is reported (hidden text, secrets, order, styling)', got.length === 7, got.join('; '));
  check('only Data & Text findings', t.s.mismatches.every((m) => m.scope === 'data_text'));
  check('password values never leave the page', !JSON.stringify([t.s.mismatches, t.s.logs]).includes('secret-'));
  const status = t.s.mismatches.find((m) => m.devValue === 'Approved');
  check('a table value names its row and column', status && status.component === 'AC-2 / Status', status && status.component);
  check('findings carry a place in both screenshots and a selector', !!(status && status.devBox && status.prodBox && status.devSelector && status.prodSelector));
  check('a finding below the fold is reported without a box', t.s.lastStep.findings.some((f) => f.devBox === null));

  const before = t.s.mismatches.length;
  const r = engine.setScope(t.id, ['data_text', 'form_states']);
  await idle(t.s);
  const forms = t.s.mismatches.filter((m) => m.scope === 'form_states');
  check('options can change while comparing: the page is compared again', r.ok && t.s.mismatches.length > before && t.s.lastStep.scope.includes('form_states'));
  check('form states: disabled button and checked box', forms.length === 2 && forms.some((m) => m.devValue === 'disabled') && forms.some((m) => /Agree/.test(m.component)), forms.map((m) => `${m.component}:${m.devValue}`).join('; '));
  check('the same differences are not recorded twice', new Set(t.s.mismatches.map((m) => m.fingerprint)).size === t.s.mismatches.length);
  check('an empty selection is refused', engine.setScope(t.id, []).ok === false);

  await t.s.devPage.click('a[href="/two"]');
  await t.s.devPage.waitForURL('**/two');
  await sleep(1000);
  await idle(t.s, 30000);
  check('PROD follows to the next page and it is compared', /\/two$/.test(t.s.prodPage.url()) && t.s.lastStep.page === '/two' && t.s.lastStep.findings.length === 0, `${t.s.prodPage.url()} ${JSON.stringify(t.s.lastStep)}`);
  await t.close();

  t = await open(CHANGED, { n: 2 }, ['css_styling']);
  check('CSS: only styling findings, grouped', t.s.mismatches.length > 0 && t.s.mismatches.length <= 41 && t.s.mismatches.every((m) => m.scope === 'css_styling'), String(t.s.mismatches.length));
  await t.close();

  t = await open({ n: 1 }, { n: 2, moved: true }, ['data_text']);
  await t.s.devPage.click('a[href="/two"]');
  await t.s.devPage.waitForURL('**/two');
  await sleep(1000);
  await idle(t.s, 30000);
  check('different pages are not compared with each other', t.s.lastStep.comparable === false && !t.s.mismatches.some((m) => m.type === 'Text' || m.type === 'Data'), `${t.s.devPage.url()} ${t.s.prodPage.url()} ${pairs(t.s).join('; ')}`);
  check('and it is said plainly', t.s.mismatches.some((m) => m.type === 'Navigation' && m.classification === 'NOT_COMPARABLE'));
  await t.close();
});
