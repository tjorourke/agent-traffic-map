// Dragging clusters and gateways on Flow, saving and resetting the layout, and the dashboard name.
// Usage: node e2e/drag.mjs [base url] [screenshot directory]
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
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
let checks = 0;
const check = (c, m, detail) => { assert.ok(c, m + (detail === undefined ? '' : ': ' + JSON.stringify(detail))); checks++; console.log('ok   ' + m); };
const near = (a, b, e = 2) => Math.abs(a - b) <= e;
const same = (a, b, e = 2) => near(a[0], b[0], e) && near(a[1], b[1], e);

async function state(page) {
  return page.evaluate(() => {
    const svg = document.querySelector('#topo');
    const tr = el => {
      const t = el?.getAttribute('transform') || '';
      const m = t.match(/translate\(([-.\d]+)[, ]+([-.\d]+)\)/);
      return m ? [+m[1], +m[2]] : [0, 0];
    };
    const clusters = [...svg.querySelectorAll(':scope > .kagentbox')].map(el => {
      const agents = [...svg.querySelectorAll(':scope > g[data-open^="agent:"]')].filter(a => {
        const id = a.dataset.open.slice(6);
        return id !== 'not-an-agent' && String(A[id]?.instance || 'default') === el.dataset.instance;
      });
      return { id: el.dataset.instance, pos: tr(el), agents: agents.map(a => ({ id: a.dataset.open.slice(6), pos: tr(a) })) };
    });
    const gw = svg.querySelector(':scope > .gwbox');
    const point = (el, ctm = el) => {
      const r = el.getBoundingClientRect();
      const p = svg.createSVGPoint(); p.x = r.x; p.y = r.y;
      const q = p.matrixTransform(svg.getScreenCTM().inverse());
      return [q.x, q.y];
    };
    const lines = [...svg.querySelectorAll(':scope > path.ln')].map(l => {
      const n = (l.getAttribute('d').match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || []).map(Number);
      return { key: l.dataset.key, a: l.dataset.a, gw: l.dataset.gw, d: l.getAttribute('d'), start: n.slice(0, 2), gateway: [n[6], n[7]], after: [n[8], n[9]], end: n.slice(-2) };
    });
    return {
      clusters, gw: tr(gw), gwBox: point(gw.querySelector(':scope > rect')), lines,
      hits: [...svg.querySelectorAll(':scope > path.lnhit')].map(l => l.getAttribute('d')),
      picked: asList(picked), modals: stack.length,
      saved: Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('afv5.topo-layout.v1:')).map(k => [k, localStorage.getItem(k)]))
    };
  });
}

async function grab(page, selector, dx, dy) {
  const loc = page.locator(selector).first();
  await loc.locator(':scope > rect').first().evaluate(el => el.scrollIntoView({ block: 'center', inline: 'center' }));
  return loc.evaluate((el, [dx, dy]) => {
    const svg = document.querySelector('#topo'), r = el.querySelector(':scope > rect');
    const m = el.getScreenCTM(), sm = svg.getScreenCTM();
    const p = svg.createSVGPoint();
    p.x = +r.getAttribute('x') + Math.min(60, +r.getAttribute('width') / 2);
    p.y = +r.getAttribute('y') + Math.min(12, +r.getAttribute('height') / 2);
    const q = p.matrixTransform(m);
    return { x: q.x, y: q.y, dx: dx * sm.a, dy: dy * sm.d };
  }, [dx, dy]);
}
const CL = '#topo .kagentbox[data-instance="cluster-a"]';
const GW = '#topo .gwbox';

async function mouseDrag(page, selector, dx, dy, during) {
  const g = await grab(page, selector, dx, dy);
  await page.mouse.move(g.x, g.y);
  await page.mouse.down();
  await page.mouse.move(g.x + g.dx, g.y + g.dy, { steps: 8 });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  if (during) await during();
  await page.mouse.up();
  await waitSettled(page, 150);
}

// The approvals notification can cover the reset button; dismiss it as a user would.
async function dismissApprovalToasts(page) {
  const toast = page.locator('#approvals-toast');
  for (let i = 0; i < 20 && await toast.isVisible(); i++) {
    await toast.locator('[data-approval-toast-dismiss]').click();
  }
}

async function open(page, q = '?oncall=0&party&fleet=5') {
  await page.goto(base + q);
  await page.waitForFunction(() => window.ready && document.querySelector('#topo .gwbox'), null, { timeout: 30000 });
  await waitSettled(page, 600);
}

function attached(s, initial, clusterId = 'cluster-a') {
  const c = s.clusters.find(x => x.id === clusterId);
  const agents = new Set(c.agents.map(a => a.id));
  return s.lines.length > 0 && s.lines.every((l, i) => {
    const o = initial.lines.find(x => x.key === l.key && x.gw === l.gw) || initial.lines[i];
    const start = agents.has(l.a) ? c.pos : [0, 0];
    if (!same(l.start, [o.start[0] + start[0], o.start[1] + start[1]])) return false;
    if (l.gw) {
      if (!same(l.gateway, [o.gateway[0] + s.gw[0], o.gateway[1] + s.gw[1]])) return false;
    }
    return s.hits.includes(l.d);
  });
}

try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await open(page);
  check(await page.title() === 'kagent Traffic Map', 'the title is kagent Traffic Map');
  check(await page.locator('#page .brand .home b').textContent() === 'kagent Traffic Map', 'the header is kagent Traffic Map');
  const manifest = await page.evaluate(async () => (await fetch('/site.webmanifest')).json());
  check(manifest.name === 'kagent Traffic Map' && manifest.short_name === 'kagent Traffic', 'the web manifest has the new name and short name', manifest);

  // Dismissing the notification gives its space back to the canvas. Record the baseline with the same canvas height
  // used for the final reset comparison.
  await dismissApprovalToasts(page);
  await waitSettled(page, 150);
  const initial = await state(page);
  check(initial.clusters.length >= 2 && initial.lines.some(l => l.gw), 'the simulated map has clusters and gateway lines');
  check(initial.clusters.every(c => same(c.pos, [0, 0])) && same(initial.gw, [0, 0]), 'the default layout is unchanged');

  await mouseDrag(page, CL, 180, 45, async () => {
    const s = await state(page), c = s.clusters.find(x => x.id === 'cluster-a');
    check(same(c.pos, [180, 45]), 'the cluster follows the mouse before release', c);
    check(c.agents.length > 0 && c.agents.every(a => same(a.pos, c.pos)), 'all agents move with their cluster', c);
    check(attached(s, initial), 'edges and their hit areas follow the cluster during the drag', s.lines);
  });
  let s = await state(page);
  check(!s.picked.length && !s.modals, 'releasing a drag does not select or open a card', { picked: s.picked, modals: s.modals });
  check(s.clusters.filter(c => c.id !== 'cluster-a').every(c => same(c.pos, [0, 0])), 'other clusters stay where they are');

  await mouseDrag(page, GW, -40, -90, async () => {
    const during = await state(page);
    check(same(during.gw, [-40, -90]), 'the gateway follows the mouse', during.gw);
    check(attached(during, initial), 'edges follow the gateway during the drag', during.lines);
    check(during.lines.filter(l => l.gw).every(l => {
      const o = initial.lines.find(x => x.key === l.key);
      return o && same(l.after, [o.after[0] - 40, o.after[1] - 90]);
    }), 'lines leaving the gateway move with it');
  });
  s = await state(page);
  check(!s.modals, 'dragging the gateway does not open its card');
  if (out) {
    await page.locator('#page .topo').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, 'drag-1440.png') });
  }
  const saved = { cluster: s.clusters[0].pos, gw: s.gw };
  check(Object.keys(s.saved).some(k => k.endsWith(':simulated:5:agents')), 'positions are saved under the fleet and layout', s.saved);

  await page.reload();
  await page.waitForFunction(() => window.ready && document.querySelector('#topo .gwbox'));
  await waitSettled(page, 500);
  await dismissApprovalToasts(page);
  await waitSettled(page, 150);
  s = await state(page);
  check(same(s.clusters[0].pos, saved.cluster) && same(s.gw, saved.gw) && attached(s, initial), 'positions and moved edges persist after reload', { clusters: s.clusters, gw: s.gw });

  await open(page, '?oncall=0&party&fleet=5&topo=ns');
  s = await state(page);
  check(same(s.gw, [0, 0]), 'the namespace layout has its own positions', s.gw);
  await mouseDrag(page, GW, 30, -40);
  const ns = await page.evaluate(() => ({
    gw: document.querySelector('#topo .gwbox').getAttribute('transform'),
    trunks: [...document.querySelectorAll('#topo path.trunk')].length,
    keys: Object.keys(localStorage).filter(k => k.startsWith('afv5.topo-layout.v1:'))
  }));
  check(!!ns.gw && ns.keys.some(k => k.endsWith(':simulated:5:ns')), 'the gateway can be moved in the namespace layout', ns);
  await dismissApprovalToasts(page);
  await page.locator('[data-topo-reset]').click();

  await open(page, '?oncall=0&party&fleet=50');
  s = await state(page);
  check(same(s.gw, [0, 0]) && s.clusters.every(c => same(c.pos, [0, 0])), 'another fleet has its own positions');

  await open(page);
  await dismissApprovalToasts(page);
  await page.locator('[data-topo-reset]').click();
  await waitSettled(page, 150);
  s = await state(page);
  check(s.clusters.every(c => same(c.pos, [0, 0]) && c.agents.every(a => same(a.pos, [0, 0]))) && same(s.gw, [0, 0]), 'Reset layout restores every box');
  check(s.lines.every((l, i) => l.d === initial.lines[i].d), 'Reset layout restores the original edges');
  check(!Object.keys(s.saved).some(k => k.endsWith(':simulated:5:agents')), 'Reset layout clears the saved positions', s.saved);
  await page.reload(); await page.waitForFunction(() => window.ready && document.querySelector('#topo .gwbox')); await waitSettled(page, 400);
  s = await state(page);
  check(same(s.clusters[0].pos, [0, 0]) && same(s.gw, [0, 0]), 'the reset layout remains after reload');

  await mouseDrag(page, CL, -3000, -3000);
  await mouseDrag(page, GW, 3000, 3000);
  const inside = await page.evaluate(() => {
    const svg = document.querySelector('#topo').getBoundingClientRect();
    return [...document.querySelectorAll('#topo .kagentbox > rect, #topo .gwbox > rect, #topo > g[data-open^="agent:"] > rect')].every(el => {
      const r = el.getBoundingClientRect();
      return r.left >= svg.left - 2 && r.top >= svg.top - 2 && r.right <= svg.right + 2 && r.bottom <= svg.bottom + 2;
    });
  });
  check(inside, 'dragging beyond the canvas keeps boxes inside it');
  await dismissApprovalToasts(page);
  await page.locator('[data-topo-reset]').click();

  // A small movement is still a click.
  const agent = page.locator('#topo > g[data-open="agent:invoice-triage"] > rect').first();
  await agent.scrollIntoViewIfNeeded();
  const ar = await agent.boundingBox();
  await page.mouse.move(ar.x + 40, ar.y + ar.height / 2);
  await page.mouse.down(); await page.mouse.move(ar.x + 43, ar.y + ar.height / 2); await page.mouse.up();
  await waitSettled(page, 200);
  s = await state(page);
  check(s.picked.includes('invoice-triage') && same(s.clusters[0].pos, [0, 0]), 'a movement under 5 px still selects the agent', s.picked);
  await page.evaluate(() => closeAll());
  const gwRect = page.locator('#topo .gwbox > rect').first();
  await gwRect.scrollIntoViewIfNeeded();
  await gwRect.click({ position: { x: 30, y: 10 } });
  await waitSettled(page, 200);
  check(await page.evaluate(() => stack.length > 0), 'clicking the gateway still opens its card');
  check(!errors.length, 'desktop: no script errors', errors);
  await ctx.close();

  const pc = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce' });
  const p = await pc.newPage();
  const pe = [];
  p.on('pageerror', e => pe.push(e.message));
  await open(p);
  await p.locator('[data-phone-diagram]').click();
  await waitSettled(p, 150);
  const cdp = await pc.newCDPSession(p);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((q, i) => ({ x: q[0], y: q[1], id: i + 1 })) });
  const swipe = async (selector, dx, dy) => {
    await dismissApprovalToasts(p);
    const g = await grab(p, selector, dx, dy);
    // A moved cluster can put its approval markers over another box. Start on the intended box.
    const free = await p.evaluate(([selector, x, y]) => {
      const el = document.querySelector(selector), r = el.querySelector(':scope > rect');
      const owns = (x, y) => {
        const hit = document.elementFromPoint(x, y);
        return !!hit && hit.closest('.topodrag') === el && !hit.closest('.appr-node-pill');
      };
      if (owns(x, y)) return { x, y };
      const b = r.getBoundingClientRect();
      for (const fy of [.15, .3, .5, .7, .85]) for (const fx of [.15, .3, .5, .7, .85]) {
        const q = { x: b.left + b.width * fx, y: b.top + b.height * fy };
        if (owns(q.x, q.y)) return q;
      }
      return { x, y };
    }, [selector, g.x, g.y]);
    g.x = free.x; g.y = free.y;
    await touch('touchStart', [[g.x, g.y]]);
    await p.waitForTimeout(350);
    for (let i = 1; i <= 6; i++) await touch('touchMove', [[g.x + g.dx * i / 6, g.y + g.dy * i / 6]]);
    await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const during = await state(p);
    await touch('touchEnd', []);
    await waitSettled(p, 200);
    return during;
  };
  const pi = await state(p);
  let ps = await swipe(CL, 200, 60);
  check(same(ps.clusters[0].pos, [200, 60]) && ps.clusters[0].agents.every(a => same(a.pos, [200, 60])) && attached(ps, pi), 'phone: holding and dragging moves a cluster, its agents and its edges', ps.clusters);
  ps = await swipe(GW, -30, -80);
  check(same(ps.gw, [-30, -80]) && attached(ps, pi), 'phone: holding and dragging moves the gateway and its edges', ps.gw);
  check(!ps.modals && !ps.picked.length, 'phone: dragging does not select a card');
  if (out) {
    await p.locator('#page .topo').scrollIntoViewIfNeeded();
    await p.screenshot({ path: join(out, 'drag-390.png') });
  }

  const beforePinch = await state(p);
  const g = await grab(p, CL, 0, 0);
  const width = await p.locator('#topo').evaluate(el => el.getBoundingClientRect().width);
  await touch('touchStart', [[g.x, g.y]]);
  await touch('touchStart', [[g.x, g.y], [g.x + 30, g.y + 15]]);
  await touch('touchMove', [[g.x, g.y], [g.x + 60, g.y + 30]]);
  await touch('touchMove', [[g.x, g.y], [g.x + 90, g.y + 45]]);
  await touch('touchEnd', []);
  await waitSettled(p, 250);
  const afterPinch = await state(p);
  const wider = await p.locator('#topo').evaluate(el => el.getBoundingClientRect().width);
  check(wider > width * 1.5, 'phone: two-finger pinch starting on a cluster still zooms', { width, wider });
  check(same(afterPinch.clusters[0].pos, beforePinch.clusters[0].pos) && same(afterPinch.gw, beforePinch.gw), 'phone: pinching leaves the saved layout alone', afterPinch.clusters);
  await p.locator('[data-tz="fit"]').click();

  await dismissApprovalToasts(p);
  await p.locator('[data-topo-reset]').tap();
  ps = await state(p);
  check(same(ps.clusters[0].pos, [0, 0]) && same(ps.gw, [0, 0]), 'phone: Reset layout restores the map');
  const tapAgent = p.locator('#topo > g[data-open="agent:invoice-triage"] > rect').first();
  await tapAgent.scrollIntoViewIfNeeded();
  await tapAgent.tap();
  await waitSettled(p, 250);
  ps = await state(p);
  check(ps.picked.includes('invoice-triage'), 'phone: a tap still selects the agent', ps.picked);
  check(!pe.length, 'phone: no script errors', pe);
  await pc.close();
  // Tablet width, such as an unfolded phone: a swipe over a box scrolls the page.
  const tc = await browser.newContext({ viewport: { width: 800, height: 1000 }, hasTouch: true, reducedMotion: 'reduce' });
  const t = await tc.newPage();
  const te = [];
  t.on('pageerror', e => te.push(e.message));
  await open(t);
  const tcdp = await tc.newCDPSession(t);
  const tt = (type, points) => tcdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((q, i) => ({ x: q[0], y: q[1], id: i + 1 })) });
  const scrolls = () => t.evaluate(() => {
    const pg = document.getElementById('page');
    return { page: pg?.scrollTop || 0, window: document.scrollingElement.scrollTop || window.scrollY, topo: document.querySelector('.toposcroll')?.scrollTop || 0 };
  });
  check(await t.locator('#topo').isVisible(), 'tablet: the Topology diagram is shown at 800 px');
  for (const [name, selector] of [['agent box', CL], ['gateway', GW]]) {
    await t.evaluate(selector => {
      const el = document.querySelector(selector), r = el.querySelector(':scope > rect');
      const b = r.getBoundingClientRect();
      window.scrollBy(0, b.top + Math.min(40, b.height / 2) - 300);
      const sc = document.getElementById('page');
      if (sc && /auto|scroll/.test(getComputedStyle(sc).overflowY) && sc.scrollHeight > sc.clientHeight + 1) {
        sc.scrollTop += r.getBoundingClientRect().top + Math.min(40, b.height / 2) - 300;
      }
      return null;
    }, selector);
    await waitSettled(t, 200);
    const g = await t.evaluate(selector => {
      const el = document.querySelector(selector), b = el.querySelector(':scope > rect').getBoundingClientRect();
      for (const fy of [.2, .4, .6, .8]) for (const fx of [.2, .4, .6, .8]) {
        const x = b.left + b.width * fx, y = b.top + b.height * fy;
        const hit = document.elementFromPoint(x, y);
        if (x > 0 && x < innerWidth && y > 0 && y < innerHeight && (hit?.closest(selector) === el || (selector !== '#topo .gwbox' && hit?.closest('#topo > g.topodrag[data-open^="agent:"]'))) && !hit.closest('.appr-node-pill')) return { x, y };
      }
      return { x: b.left, y: b.top, missing: true };
    }, selector);
    check(!g.missing, 'tablet: the swipe starts on the ' + name, g);
    const before = await state(t), b = await scrolls();
    check(b.page > 0 || b.window > 0, 'tablet: the page is scrolled down before swiping from the ' + name, b);
    await tt('touchStart', [[g.x, g.y]]);
    for (let i = 1; i <= 10; i++) { await tt('touchMove', [[g.x, g.y + i * 12]]); await t.waitForTimeout(16); }
    await tt('touchEnd', []);
    await waitSettled(t, 350);
    const a = await scrolls();
    check(a.page + a.window < b.page + b.window, 'tablet: swiping down from the ' + name + ' scrolls the page up', { before: b, after: a });
    const after = await state(t);
    check(same(after.clusters[0].pos, before.clusters[0].pos) && same(after.gw, before.gw) && !Object.keys(after.saved).length, 'tablet: scrolling from the ' + name + ' does not move or save boxes', { clusters: after.clusters, gw: after.gw, saved: after.saved });
  }

  check(!te.length, 'tablet: no script errors', te);
  await tc.close();

  console.log('ALL ' + checks + ' DRAG CHECKS PASSED');
} finally {
  await browser.close();
  if (server) await new Promise(done => server.httpServer.close(done));
}
