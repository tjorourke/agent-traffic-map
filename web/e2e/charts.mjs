// Charts tab and the small charts in the MCP, Agents and LLM views.
// Usage: node e2e/charts.mjs [base url]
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
      await route.fulfill({ json: v });
    });
    await page.route(url => ['/api/snapshot', '/api/timeline'].includes(url.pathname), route => route.fulfill({ json: { events: [] } }));
    await page.route(url => url.pathname === '/api/token-series', route => route.fulfill({ json: { points: [] } }));
  }
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(base + '?oncall=0&theme=' + theme + query);
  await page.waitForFunction(() => window.ready && document.querySelector('.agents'), null, { timeout: 60000 });
  await waitSettled(page, 400);
  return { ctx, page, errors };
}

for (const [w, h, theme] of [[1024, 720, 'light'], [1024, 720, 'dark'], [1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']]) {
  const tag = `${w}x${h} ${theme}`;
  const { ctx, page, errors } = await open(w, h, theme);
  const tabs = await page.$$eval('nav[aria-label="Pages"] button', bs => bs.map(b => b.textContent.trim()));
  ok(`${tag}: Charts tab sits beside the other pages`, tabs.join(',') === 'Overview,Agents,MCP,LLM,Charts,Advisor', tabs);
  await page.click('nav [data-view="charts"]');
  await page.waitForSelector('[data-lf-charts="charts"]', { timeout: 20000 });
  await page.waitForTimeout(1500);
  const charts = await page.$$eval('[data-lf-charts="charts"] [data-ch]', els => els.map(e => e.dataset.ch));
  for (const k of ['servers', 'tools-charts', 'agents', 'models', 'llmroutes', 'tokagents', 'tokens-time', 'requests-time', 'denagents', 'denpolicy']) ok(`${tag}: chart ${k} is drawn`, charts.includes(k), charts);
  const match = await page.evaluate(() => {
    const bars = [...document.querySelectorAll('[data-ch="servers"] [data-ch-name]')].map(b => [b.dataset.chName, +b.querySelector('.lf-bv').textContent.replace(/,/g, '')]);
    const rows = lfServerRows().filter(r => r.calls > 0).sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name)).slice(0, 10).map(r => [r.name, r.calls]);
    const agents = [...document.querySelectorAll('[data-ch="agents"] [data-ch-name]')].map(b => [b.dataset.chName, +b.querySelector('.lf-bv').textContent.replace(/,/g, '')]);
    const wantAgents = lfAgentRows().filter(lfAgentMatch).filter(r => r.calls > 0).sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name)).slice(0, 10).map(r => [r.name, r.calls]);
    return { bars, rows, agents, wantAgents };
  });
  ok(`${tag}: top MCP servers match the list counts`, JSON.stringify(match.bars) === JSON.stringify(match.rows), match);
  ok(`${tag}: top agents match the agent list counts`, JSON.stringify(match.agents) === JSON.stringify(match.wantAgents), match);
  // filter applies
  const pick = await page.evaluate(() => lfServerRows().find(r => r.calls > 0)?.name || '');
  if (pick) {
    await page.fill('[data-lf-page] [data-lf-mq]', pick);
    await page.waitForTimeout(400);
    const f = await page.evaluate(() => ({ bars: [...document.querySelectorAll('[data-ch="servers"] [data-ch-name]')].map(b => b.dataset.chName), want: lfServerRows().filter(r => lfMcpMatch(r) && r.calls > 0).map(r => r.name) }));
    ok(`${tag}: search filters the charts`, f.bars.every(n => f.want.includes(n)) && f.bars.length <= f.want.length, f);
    await page.fill('[data-lf-page] [data-lf-mq]', '');
    await page.waitForTimeout(300);
  }
  // tap opens detail
  const bar = page.locator('[data-ch="agents"] [data-ch-open]').first();
  if (await bar.count()) {
    const key = await bar.getAttribute('data-ch-open');
    if (w < 1100) await bar.tap(); else await bar.click();
    await page.waitForTimeout(800);
    const opened = await page.evaluate(() => stack[stack.length - 1]?.key);
    ok(`${tag}: tapping an agent bar opens that agent`, opened === key, { opened, key });
    await page.evaluate(() => closeAll());
  }
  // MCP and LLM views
  await page.evaluate(() => { go('overview'); openModal('kpi:mcp', null); });
  await page.waitForSelector('[data-lf-charts="mcp"]', { timeout: 20000 });
  await page.waitForTimeout(800);
  const mcp = await page.$$eval('[data-lf-charts="mcp"] [data-ch]', els => els.map(e => e.dataset.ch));
  ok(`${tag}: MCP view has top servers, top tools and requests over time`, ['servers', 'tools-mcp', 'mcp-time'].every(k => mcp.includes(k)), mcp);
  await page.evaluate(() => { closeAll(); openModal('llm:all', null); });
  await page.waitForSelector('[data-lf-charts="llm"]', { timeout: 20000 });
  await page.waitForTimeout(1200);
  const llm = await page.evaluate(() => ({ charts: [...document.querySelectorAll('[data-lf-charts="llm"] [data-ch]')].map(e => e.dataset.ch), kpi: !!document.querySelector('#layers .lf-kpis'), period: !!document.querySelector('#layers [data-lf-period-for="llm"]') }));
  ok(`${tag}: LLM view has a compact KPI row, period and charts`, llm.kpi && llm.period && ['models', 'llmroutes', 'tokagents', 'tokens-time'].every(k => llm.charts.includes(k)), llm);
  await page.evaluate(() => { closeAll(); openModal('kpi:requests', null); });
  await page.waitForSelector('[data-lf-charts="agents"]', { timeout: 20000 });
  const ag = await page.$$eval('[data-lf-charts="agents"] [data-ch]', els => els.map(e => e.dataset.ch));
  ok(`${tag}: Agents view has charts`, ag.includes('agents') && ag.includes('agents-time'), ag);
  ok(`${tag}: no page errors`, errors.length === 0, errors);
  await ctx.close();
}

// Simulated mode uses the simulated data.
{
  const { ctx, page, errors } = await open(1024, 720, 'dark', '&mode=party');
  await page.evaluate(() => go('charts'));
  await page.waitForSelector('[data-lf-charts="charts"]', { timeout: 20000 });
  await page.waitForTimeout(800);
  const sim = await page.evaluate(() => ({ live: isLive(), bars: document.querySelectorAll('[data-lf-charts="charts"] [data-ch-name]').length, text: document.querySelector('[data-lf-page]')?.innerText.slice(0, 200) }));
  ok('Simulated mode draws charts from simulated data', !sim.live && sim.bars > 0, sim);
  ok('Simulated mode: no page errors', errors.length === 0, errors);
  await ctx.close();
}
await browser.close();
if (server) await server.close();
console.log(`charts: ${passed} checks passed`);
