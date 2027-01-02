// Search, sort and filter by name, cluster and namespace in the MCP and Agents views, and the shared time period.
// Usage: node e2e/list-filters.mjs [base url]
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { waitSettled } from './settled.mjs';

let base = process.argv[2], server = null;
if (!base) {
  const { preview } = await import('vite');
  server = await preview({ root: fileURLToPath(new URL('..', import.meta.url)), preview: { port: 0, host: '127.0.0.1' } });
  base = server.resolvedUrls.local[0];
}
base = base.replace(/\/?$/, '/');
const browser = await chromium.launch();
let passed = 0;
const ok = (name, cond, detail) => { assert.ok(cond, name + ' ' + JSON.stringify(detail ?? '')); passed++; console.log('ok', name); };

async function open(w, h, theme, query = '') {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: w < 1100, colorScheme: theme, reducedMotion: 'reduce' });
  const page = await ctx.newPage(), errors = [];
  if (server) {
    await page.route(url => url.pathname === '/api/v5', async route => {
      const v = JSON.parse(readFileSync(new URL('./idle-live-fixture.json', import.meta.url), 'utf8'));
      v.range = new URL(route.request().url()).searchParams.get('range') || '7d';
      await route.fulfill({ json: v });
    });
    await page.route(url => url.pathname === '/api/snapshot', route => route.fulfill({ json: { events: [] } }));
    await page.route(url => url.pathname === '/api/timeline', route => route.fulfill({ json: { events: [] } }));
    await page.route(url => url.pathname === '/api/token-series', route => route.fulfill({ json: { points: [] } }));
  }
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(base + '?oncall=0&theme=' + theme + query);
  await page.waitForFunction(() => window.ready && document.querySelector('.agents'), null, { timeout: 60000 });
  await waitSettled(page, 400);
  return { ctx, page, errors };
}
const modal = (page, fn, arg) => page.evaluate(fn, arg);

for (const [w, h, theme] of [[1024, 720, 'light'], [1024, 720, 'dark'], [1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']]) {
  const tag = `${w}x${h} ${theme}`;
  const { ctx, page, errors } = await open(w, h, theme);
  await page.evaluate(() => openModal('kpi:mcp', null));
  await page.waitForSelector('[data-lf-mcp]', { timeout: 20000 });
  await page.waitForTimeout(800);
  const all = await modal(page, () => ({ n: SERVERS.length, ids: [...document.querySelectorAll('#layers [data-lf-server]')].map(r => r.dataset.lfServer), quiet: document.querySelector('#layers .lf-quiet')?.open ?? null, count: document.querySelector('#layers [data-lf-mcount]')?.textContent }));
  ok(`${tag}: MCP lists every server`, all.ids.length === all.n, all);
  ok(`${tag}: servers with no traffic are in a collapsed section`, all.quiet === false || all.quiet === null, all.quiet);
  ok(`${tag}: result count names the window`, /of \d+ servers? · .*requests, /.test(all.count), all.count);
  const target = await modal(page, () => { const r = lfServerRows().find(x => x.calls > 0) || lfServerRows()[0]; return r.name; });
  await page.fill('#layers [data-lf-mq]', target.slice(0, 5));
  await page.waitForTimeout(300);
  const searched = await modal(page, () => [...document.querySelectorAll('#layers [data-lf-server]')].map(r => r.dataset.lfServer));
  const expectSearch = await modal(page, q => lfServerRows().filter(r => lfMcpMatch(r, { ...LFM, q })).map(r => r.id), target.slice(0, 5));
  ok(`${tag}: search narrows MCP servers`, searched.length === expectSearch.length && searched.length < all.n + 1 && searched.length >= 1, { searched, expectSearch });
  await page.fill('#layers [data-lf-mq]', '');
  await page.waitForTimeout(200);
  // filters combine
  const combo = await modal(page, () => {
    const rows = lfServerRows();
    const cl = rows.flatMap(r => r.clusters).find(c => c !== 'Unknown') || rows[0].clusters[0];
    const ns = rows.flatMap(r => r.namespaces).find(n => rows.some(r => r.clusters.includes(cl) && r.namespaces.includes(n))) || rows[0].namespaces[0];
    return { cl, ns, want: rows.filter(r => r.clusters.includes(cl) && r.namespaces.includes(ns)).map(r => r.id).sort() };
  });
  await page.selectOption('#layers [data-lf-mc]', combo.cl);
  await page.selectOption('#layers [data-lf-mn]', combo.ns);
  await page.waitForTimeout(300);
  const got = await modal(page, () => [...document.querySelectorAll('#layers [data-lf-server]')].map(r => r.dataset.lfServer).sort());
  ok(`${tag}: cluster and namespace filters combine`, JSON.stringify(got) === JSON.stringify(combo.want), { got, combo });
  // sorts
  await page.click('#layers [data-lf-mclear]');
  await page.waitForTimeout(200);
  for (const s of ['requests', 'name', 'denied', 'last', 'tools']) {
    await page.selectOption('#layers [data-lf-ms]', s);
    await page.waitForTimeout(200);
    const res = await modal(page, s => {
      const shown = [...document.querySelectorAll('#layers [data-lf-mlist] > [data-lf-server], #layers .lf-quiet [data-lf-server]')].map(r => r.dataset.lfServer);
      const rows = lfServerRows();
      const busy = rows.filter(r => r.calls > 0).sort(LF_MCP_SORTS[s]).map(r => r.id);
      const quiet = rows.filter(r => !r.calls).sort(LF_MCP_SORTS[s]).map(r => r.id);
      return { shown, want: [...busy, ...quiet] };
    }, s);
    ok(`${tag}: MCP sort ${s}`, JSON.stringify(res.shown) === JSON.stringify(res.want), res);
  }
  await page.fill('#layers [data-lf-mq]', target.slice(0, 5));
  await page.selectOption('#layers [data-lf-ms]', 'name');
  await page.waitForTimeout(200);
  const before = await modal(page, () => location.search);
  await page.reload();
  await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  await page.evaluate(() => { if (!stack.length) openModal('kpi:mcp', null); });
  await page.waitForSelector('#layers [data-lf-mq]', { timeout: 20000 });
  const after = await modal(page, () => ({ q: document.querySelector('#layers [data-lf-mq]').value, sort: document.querySelector('#layers [data-lf-ms]').value, search: location.search }));
  ok(`${tag}: MCP filter state survives reload`, after.q === target.slice(0, 5) && after.sort === 'name', { before, after });
  await page.click('#layers [data-lf-mclear]');
  await page.waitForTimeout(200);
  const cleared = await modal(page, () => ({ q: LFM.q, sort: LFM.sort, n: document.querySelectorAll('#layers [data-lf-server]').length, total: SERVERS.length, url: location.search }));
  ok(`${tag}: Clear resets MCP filters`, !cleared.q && cleared.sort === 'requests' && cleared.n === cleared.total && !/mq=|ms=/.test(cleared.url), cleared);

  // Agents view
  await page.evaluate(() => { closeAll(); openModal('kpi:requests', null); });
  await page.waitForSelector('#layers [data-lf-ac]', { timeout: 20000 });
  await page.waitForTimeout(500);
  const agAll = await modal(page, () => document.querySelectorAll('#layers .alrow').length);
  const clusters = await modal(page, () => [...document.querySelector('#layers [data-lf-ac]').options].map(o => o.value).filter(Boolean));
  if (clusters.length) {
    await page.selectOption('#layers [data-lf-ac]', clusters[0]);
    await page.waitForTimeout(300);
    const filtered = await modal(page, c => ({ n: document.querySelectorAll('#layers .alrow').length, want: [...document.querySelectorAll('#layers .alrow')].length, ids: [...document.querySelectorAll('#layers .alrow')].map(r => r.dataset.alrow), bad: [...document.querySelectorAll('#layers .alrow')].filter(r => lfClusterOfAgent(A[r.dataset.alrow]) !== c).length, foot: document.querySelector('#layers .alfoot').textContent }), clusters[0]);
    ok(`${tag}: agent cluster filter keeps only that cluster`, filtered.bad === 0 && filtered.n <= agAll && /of/.test(filtered.foot), filtered);
  }
  for (const s of ['name', 'denied', 'last', 'requests']) {
    await page.selectOption('#layers [data-lf-as]', s);
    await page.waitForTimeout(250);
    const res = await modal(page, () => [...document.querySelectorAll('#layers .alrow')].map(r => r.dataset.alrow));
    const sorted = await modal(page, s => {
      const ids = [...document.querySelectorAll('#layers .alrow')].map(r => r.dataset.alrow);
      const rows = lfAgentRows();
      const by = new Map(rows.map(r => [r.id, r]));
      const vals = ids.map(id => by.get(id)).filter(Boolean);
      for (let i = 1; i < vals.length; i++) {
        const a = vals[i - 1], b = vals[i];
        if (s === 'name' && a.name.localeCompare(b.name) > 0) return false;
        if (s === 'requests' && a.calls < b.calls) return false;
        if (s === 'denied' && a.denied < b.denied) return false;
        if (s === 'last' && a.last < b.last) return false;
      }
      return true;
    }, s);
    ok(`${tag}: agent sort ${s}`, sorted, res.slice(0, 8));
  }
  // period picker present
  const periods = await modal(page, () => [...document.querySelectorAll('#layers [data-lf-period]')].map(b => b.textContent));
  ok(`${tag}: period picker offers hour, day, week, 30 days and custom`, ['Last hour', '24 hours', '7 days', '30 days', 'Custom'].every(x => periods.includes(x)), periods);
  // overview panel
  await page.evaluate(() => closeAll());
  const panel = await modal(page, () => ({ cluster: !!document.querySelector('.agents [data-lf-ac]'), period: !!document.querySelector('[data-range]') && !document.querySelector('.agents [data-lf-period-for]'), chips: document.querySelectorAll('.agents [data-agf]').length }));
  ok(`${tag}: Overview Agents panel has cluster filter and its chips, with one shared period on the page`, panel.cluster && panel.period && panel.chips > 0, panel);
  ok(`${tag}: no page errors`, errors.length === 0, errors);
  await ctx.close();
}

// A restored combination that matches nothing is dropped.
{
  const { ctx, page } = await open(1024, 720, 'light', '&mq=zzz-no-such-server&mc=nowhere');
  await page.evaluate(() => openModal('kpi:mcp', null));
  await page.waitForSelector('#layers [data-lf-mq]', { timeout: 20000 });
  await page.waitForTimeout(800);
  const r = await modal(page, () => ({ q: LFM.q, c: LFM.cluster, n: document.querySelectorAll('#layers [data-lf-server]').length }));
  ok('a restored MCP combination that matches nothing is cleared', r.q === '' && r.c === '' && r.n > 0, r);
  await ctx.close();
}

// The shared time period: one picker on MCP, Agents, LLM and Charts, kept in the address.
{
  const { ctx, page, errors } = await open(1024, 720, 'light');
  const seen = [];
  page.on('request', q => { const u = new URL(q.url()); if (u.pathname === '/api/v5') seen.push(u.search); });
  const pick = async (key, label) => {
    await page.evaluate(() => closeAll());
    if (key === 'charts') await page.evaluate(() => go('charts'));
    else await page.evaluate(k => openModal(k, null), key);
    await page.waitForSelector(`[data-lf-period-for] [data-lf-period="${label}"]`, { timeout: 20000 });
    await page.evaluate(l => [...document.querySelectorAll(`[data-lf-period-for] [data-lf-period="${l}"]`)].find(b => b.offsetParent).click(), label);
    await page.waitForTimeout(1500);
  };
  const state = () => page.evaluate(() => ({ range: dataRange, url: location.search, on: [...document.querySelectorAll('[data-lf-period].on')].map(b => b.dataset.lfPeriod), tl: typeof tlBounds === 'function' ? tlBounds().end - tlBounds().start : null }));
  await pick('kpi:mcp', '24h');
  let s = await state();
  ok('period: MCP picker sets 24 hours in the address', s.range === '24h' && /range=24h/.test(s.url), s);
  ok('period: the request asks the server for 24 hours', seen.some(q => /range=24h/.test(q)), seen.slice(-3));
  await pick('kpi:requests', '1h');
  s = await state();
  const agentsOn = await page.evaluate(() => [...document.querySelectorAll('#layers [data-lf-period-for="agents"] [data-lf-period].on')].map(b => b.textContent));
  ok('period: changing it in Agents changes the shared range', s.range === '1h' && /range=1h/.test(s.url) && agentsOn.includes('Last hour'), { s, agentsOn });
  const foot = await page.evaluate(() => document.querySelector('#layers .alfoot')?.textContent || '');
  ok('period: Agents count names the window', /, last hour/.test(foot), foot);
  await pick('llm:all', '7d');
  s = await state();
  ok('period: LLM picker sets 7 days everywhere', s.range === '7d' && s.on.every(x => x === '7d'), s);
  await pick('charts', '30d');
  s = await state();
  ok('period: Charts picker sets 30 days and the timeline follows', s.range === '30d' && /range=30d/.test(s.url) && Math.abs(s.tl - 30 * 86400e3) < 120000, s);
  await page.reload();
  await page.waitForFunction(() => window.ready && document.querySelector('.agents'), null, { timeout: 60000 });
  s = await state();
  ok('period: 30 days survives a reload', s.range === '30d', s);
  await page.evaluate(async () => { await loadLive(false); });
  await page.waitForTimeout(500);
  s = await state();
  ok('period: the chosen period survives a background live refresh', s.range === '30d' && /range=30d/.test(s.url) && Math.abs(s.tl - 30 * 86400e3) < 120000, s);
  // Custom from and to
  await page.evaluate(() => go('charts'));
  await page.waitForSelector('[data-lf-period-for="charts"] [data-lf-period="custom"]', { timeout: 20000 });
  await page.click('[data-lf-period-for="charts"] [data-lf-period="custom"]');
  await page.waitForSelector('[data-lf-from]', { timeout: 10000 });
  const local = t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
  const to = Date.now() - 2 * 3600e3, from = to - 6 * 3600e3;
  await page.fill('[data-lf-period-for="charts"] [data-lf-from]', local(from));
  await page.fill('[data-lf-period-for="charts"] [data-lf-to]', local(to));
  await page.click('[data-lf-period-for="charts"] [data-lf-apply]');
  await page.waitForTimeout(1500);
  s = await page.evaluate(() => ({ range: dataRange, url: location.search, from: LF.from, to: LF.to, tl: tlBounds(), label: lfSpanText() }));
  ok('period: Custom sets from and to in the address', s.range === 'custom' && /range=custom/.test(s.url) && /from=/.test(s.url) && /to=/.test(s.url), s);
  ok('period: the timeline shows the custom window', Math.abs(s.tl.start - Date.parse(s.from)) < 60000 && Math.abs(s.tl.end - Date.parse(s.to)) < 60000, s);
  ok('period: the custom window is asked of the server', seen.some(q => /range=custom/.test(q) && /from=/.test(q)), seen.slice(-3));
  await page.evaluate(() => closeAll());
  await page.evaluate(() => openModal('kpi:mcp', null));
  await page.waitForSelector('[data-lf-mcount]', { timeout: 20000 });
  await page.waitForTimeout(800);
  const mc = await page.evaluate(() => ({ count: document.querySelector('[data-lf-mcount]').textContent, label: lfSpanText(), on: document.querySelector('#layers [data-lf-period].on')?.dataset.lfPeriod }));
  ok('period: Custom carries to MCP and its count names the window', mc.on === 'custom' && mc.count.includes(mc.label) && / to /.test(mc.label), mc);
  ok('period: no page errors', errors.length === 0, errors);
  await ctx.close();
}

// Only offer periods the recorded data covers, and say when data starts later.
if (server) {
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 720 }, hasTouch: true, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const earliest = new Date(Date.now() - 3 * 86400e3).toISOString();
  await page.route(url => url.pathname === '/api/v5', async route => {
    const v = JSON.parse(readFileSync(new URL('./idle-live-fixture.json', import.meta.url), 'utf8'));
    await route.fulfill({ json: v });
  });
  await page.route(url => url.pathname === '/api/snapshot', route => route.fulfill({ json: { events: [] } }));
  await page.route(url => url.pathname === '/api/timeline', route => route.fulfill({ json: { events: [], earliest } }));
  await page.route(url => url.pathname === '/api/token-series', route => route.fulfill({ json: { points: [] } }));
  await page.goto(base + '?oncall=0&range=30d');
  await page.waitForFunction(() => window.ready && document.querySelector('.agents'), null, { timeout: 60000 });
  await page.evaluate(() => openModal('kpi:mcp', null));
  await page.waitForSelector('#layers [data-lf-period-for="mcp"]', { timeout: 20000 });
  await page.waitForTimeout(1500);
  const c = await page.evaluate(() => ({ btns: [...document.querySelectorAll('#layers [data-lf-period-for="mcp"] [data-lf-period]')].map(b => [b.dataset.lfPeriod, b.disabled]), note: document.querySelector('#layers [data-lf-period-for="mcp"] .lf-note')?.textContent || '' }));
  ok('coverage: the first partially covered period is offered so all recorded data can be seen', c.btns.length === 5 && c.btns.every(([, d]) => !d), c);
  ok('coverage: the note says when recorded data starts', /Recorded data starts/.test(c.note) && /earlier part of this window is empty/.test(c.note), c);
  await ctx.close();

  const ctx2 = await browser.newContext({ viewport: { width: 1024, height: 720 }, reducedMotion: 'reduce' });
  const page2 = await ctx2.newPage();
  await page2.route(url => url.pathname === '/api/v5', async route => {
    const v = JSON.parse(readFileSync(new URL('./idle-live-fixture.json', import.meta.url), 'utf8'));
    await route.fulfill({ json: v });
  });
  await page2.route(url => url.pathname === '/api/snapshot', route => route.fulfill({ json: { events: [] } }));
  await page2.route(url => url.pathname === '/api/timeline', route => route.fulfill({ json: { events: [], earliest } }));
  await page2.route(url => url.pathname === '/api/token-series', route => route.fulfill({ json: { points: [] } }));
  await page2.goto(base + '?oncall=0&range=24h');
  await page2.waitForFunction(() => window.ready && document.querySelector('.agents'), null, { timeout: 60000 });
  await page2.evaluate(() => openModal('kpi:mcp', null));
  await page2.waitForSelector('#layers [data-lf-period-for="mcp"]', { timeout: 20000 });
  await page2.waitForTimeout(1500);
  const c2 = await page2.evaluate(() => [...document.querySelectorAll('#layers [data-lf-period-for="mcp"] [data-lf-period]')].map(b => [b.dataset.lfPeriod, b.disabled]));
  ok('coverage: with 3 days of data, 30 days is not offered because 7 days covers it all', ['1h', '24h', '7d', 'custom'].every(x => c2.some(([k, d]) => k === x && !d)) && c2.some(([k, d]) => k === '30d' && d), c2);
  await ctx2.close();
}
await browser.close();
if (server) await server.close();
console.log(`list-filters: ${passed} checks passed`);
