// The simulated finance demo shows both kagent instances, their agents and the name clash.
// Usage: node e2e/finance-instances.mjs [base url] [screenshot directory]
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { waitSettled } from './settled.mjs';

let base = process.argv[2], server = null;
const out = process.argv[3] || '';
if (!base) {
  const { preview } = await import('vite');
  server = await preview({ root: fileURLToPath(new URL('..', import.meta.url)), preview: { port: 0, host: '127.0.0.1' } });
  base = server.resolvedUrls.local[0];
}
base = base.replace(/\/?$/, '/');
if (out) mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
let bad = 0, checks = 0;
const ok = (c, m, note = '') => {
  checks++;
  console.log((c ? 'ok   ' : 'FAIL ') + m + (!c && note ? ' (' + note + ')' : ''));
  if (!c) bad++;
};
const expected = {
  'cluster-a': ['invoice-triage', 'refund-assistant', 'credit-analyst'],
  'cluster-b': ['fraud-screener', 'ticket-router', 'invoice-triage@cluster-b']
};

async function topology(page, name) {
  const failures = await page.evaluate(({ expected }) => {
    const fail = [], svg = document.querySelector('#topo');
    if (!svg || mode !== 'party') return ['simulated Topology is missing'];
    const visible = e => {
      if (!e) return false;
      const r = e.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      for (let n = e; n && n.nodeType === 1; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return false;
      }
      return true;
    };
    for (const [instance, ids] of Object.entries(expected)) {
      const g = [...svg.querySelectorAll('.kagentbox')].find(e => e.dataset.instance === instance);
      if (!g) { fail.push(instance + ' missing'); continue; }
      const shape = g.querySelector(':scope > rect');
      if (!visible(shape)) { fail.push(instance + ' hidden'); continue; }
      const labels = [...shape.parentElement.querySelectorAll(':scope > text')].filter(visible).map(t => (t.firstChild?.textContent || '').trim());
      if (!labels.includes(instance)) fail.push(instance + ' label missing');
      if (!labels.includes('name clash')) fail.push(instance + ' name clash missing');
      const contains = x => {
        const b = x.getBoundingClientRect(), sc = svg.closest('.toposcroll').getBoundingClientRect();
        return b.left >= sc.left - 2 && b.right <= sc.right + 2 && b.top >= sc.top - 2 && b.bottom <= sc.bottom + 2;
      };
      if (!contains(shape)) fail.push(instance + ' outside the Topology panel');
      for (const id of ids) {
        const card = svg.querySelector('g[data-open="agent:' + id + '"]');
        if (A[id]?.instance !== instance) fail.push(id + ' is not assigned to ' + instance);
        if (!visible(card)) { fail.push(id + ' missing'); continue; }
        // Approval markers are drawn beside the agent card; measure the card itself.
        const cardRect = card.querySelector(':scope > rect');
        if (!cardRect) { fail.push(id + ' card missing'); continue; }
        const r = cardRect.getBoundingClientRect();
        const corners = [[r.left + 1, r.top + 1], [r.right - 1, r.top + 1], [r.right - 1, r.bottom - 1], [r.left + 1, r.bottom - 1]];
        const inside = corners.every(([x, y]) => {
          const p = svg.createSVGPoint(); p.x = x; p.y = y;
          return shape.isPointInFill(p.matrixTransform(shape.getScreenCTM().inverse()));
        });
        if (!inside) fail.push(id + ' outside ' + instance);
      }
    }
    if (!A['invoice-triage']?.nameClash || !A['invoice-triage@cluster-b']?.nameClash) fail.push('duplicate invoice-triage is not flagged');
    return fail;
  }, { expected });
  ok(!failures.length, name + ': both instances, their agents and the name clash render', failures.join('; '));
}

try {
  for (const [w, h] of [[1024, 720], [390, 844]]) {
    const name = w + 'x' + h;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: w < 600 });
    const page = await ctx.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const shot = async (suffix, selector) => {
      if (!out) return;
      const el = page.locator(selector).first();
      await el.evaluate(e => e.scrollIntoView({ block: 'start' }));
      await waitSettled(page, 100);
      await page.screenshot({ path: join(out, name + '-' + suffix + '.png') });
    };

    await page.goto(base + '?oncall=0&fleet=5');
    await page.waitForFunction(() => window.ready && mode === 'party', null, { timeout: 30000 });
    await waitSettled(page, 250);
    const phoneDiagram = async (label) => {
      if (w >= 600) return;
      const list = page.locator('.topo .topomobile');
      ok(await list.isVisible(), label + ': the phone shows the readable Topology list');
      const summary = await page.locator('.topo [data-summary-instance]').allInnerTexts();
      ok(summary.length === 2 && Object.entries(expected).every(([instance, ids]) => summary.some(t => t.includes(instance) && t.includes('name clash') && ids.every(id => t.includes(id.split('@')[0])))), label + ': the readable list names both instances, their agents and the name clash', JSON.stringify(summary));
      await page.locator('.topo [data-phone-diagram]').tap();
      await waitSettled(page, 200);
    };
    await phoneDiagram(name + ' Simulated');
    await topology(page, name + ' Simulated');
    await shot('flow', '.topo');

    for (const view of ['flow']) {
      await page.evaluate(() => startFinance());
      await page.locator('#finance').waitFor();
      const story = await page.evaluate(() => [...document.querySelectorAll('#finance [data-finance-instance]')].map(g => ({
        instance: g.dataset.financeInstance,
        visible: g.getClientRects().length > 0 && getComputedStyle(g).display !== 'none',
        clash: g.querySelector('.story-clash')?.textContent.trim(),
        agents: [...g.querySelectorAll('[data-finance-agent]')].map(e => e.dataset.financeAgent),
        names: [...g.querySelectorAll('[data-finance-agent] > b')].map(e => e.textContent.trim())
      })));
      const a = story.find(g => g.instance === 'cluster-a'), b = story.find(g => g.instance === 'cluster-b');
      const valid = story.length === 2 && a?.visible && b?.visible && a.clash === 'name clash' && b.clash === 'name clash' &&
        a.agents.length > 0 && b.agents.length > 0 && a.agents.includes('invoice-auditor') &&
        b.agents.includes('invoice-auditor@cluster-b') && b.agents.includes('cash-forecaster') &&
        !b.agents.includes('treasury-payments') && a.names.includes('invoice-auditor') && b.names.includes('invoice-auditor') &&
        new Set([...a.agents, ...b.agents]).size === a.agents.length + b.agents.length;
      ok(!!valid, name + ' Finance story: both instances and the name clash render', JSON.stringify(story));
      if (view === 'flow') await shot('story', '#finance [data-finance-instance="cluster-a"]');
      await page.locator('#finance [data-story-view="' + view + '"]').click();
      await page.waitForFunction(() => !document.getElementById('finance'));
      await waitSettled(page, 150);
      if (w < 600 && await page.locator('.topo .topomobile').isVisible()) await phoneDiagram(name + ' from Finance story');
    await topology(page, name + ' from Finance story');
    }

    // Larger fleets and namespace grouping still name both instances above the drawing.
    for (const [fleet, grouped] of [[50, false], [1000, false], [5, true]]) {
      await page.goto(base + '?oncall=0&party&fleet=' + fleet + '&topo=' + (grouped ? 'ns' : 'agents'));
      await page.waitForFunction(() => window.ready, null, { timeout: 30000 });
      {
        await waitSettled(page, 100);
        const summary = await page.evaluate(() => [...document.querySelectorAll('.topo [data-summary-instance]')].map(e => ({
          instance: e.dataset.summaryInstance, text: e.innerText, visible: e.getClientRects().length > 0,
          agents: AGENTS.filter(a => a.instance === e.dataset.summaryInstance).length
        })));
        const passed = summary.length === 2 && Object.entries(expected).every(([instance, ids]) => {
          const g = summary.find(x => x.instance === instance);
          return g?.visible && g.text.includes(instance) && g.text.includes('name clash') && g.agents > 0 &&
            ids.every(id => g.text.includes(id.split('@')[0]));
        });
        ok(passed, name + ' fleet ' + fleet + (grouped ? ' namespaces ' : ' ') + ': instance summary', JSON.stringify(summary));
      }
    }
    ok(!errors.length, name + ': no page errors', errors.join('; '));
    await ctx.close();
  }
} finally {
  await browser.close();
  if (server) await new Promise(done => server.httpServer.close(done));
}
console.log(bad ? bad + ' FAILED of ' + checks : 'ALL ' + checks + ' FINANCE INSTANCE CHECKS PASSED');
process.exit(bad ? 1 : 0);
