// Checks the Exploded view on first load, after switching between Flow and Exploded, and after resizing.
// Usage: node e2e/exploded.mjs [base url] [screenshot directory]
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { waitSettled, resizeTo } from './settled.mjs';

let base = process.argv[2], server = null;
const out = process.argv[3] || '', live = !!base && process.env.LIVE === '1';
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

const SIZES = process.env.EXPLODED_SIZES
  ? process.env.EXPLODED_SIZES.split(',').map(s => s.split('x').map(Number))
  : [[1440, 900], [1024, 720], [1024, 1366], [390, 844], [466, 680]];

async function open(page, exploded) {
  const q = new URLSearchParams();
  if (!live) { q.set('oncall', '0'); if (!process.argv[2]) q.set('fleet', '5'); }
  if (exploded) q.set('view', 'exploded');
  await page.goto(base + '?' + q);
  await page.waitForFunction(() => window.ready, null, { timeout: 30000 });
  if (!live && await page.evaluate(() => mode) !== 'party') {
    await page.locator('#page button[data-mode="party"]').click();
    await page.waitForFunction(() => mode === 'party');
  }
  if (exploded && !(await page.evaluate(() => XP.on))) await toggle(page, 'exploded');
  await page.evaluate(() => document.fonts.ready);
  await waitSettled(page, 250);
}

async function toggle(page, view) {
  await page.locator('.topo [data-topoview="' + view + '"]').click();
  await page.waitForFunction(v => XP.on === (v === 'exploded') && XP.t === (v === 'exploded' ? 1 : 0), view, { timeout: 10000 });
  await waitSettled(page, 100);
}

async function measure(page) {
  return page.evaluate(() => {
    const svg = document.getElementById('topo');
    if (!svg) return ['no #topo'];
    const visible = e => {
      for (let n = e; n && n.nodeType === 1; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return false;
        if (n === svg) break;
      }
      return true;
    };
    const rect = e => { const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
    const hit = (a, b, tol = 1) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > tol && Math.min(a.b, b.b) - Math.max(a.t, b.t) > tol;
    const inside = (a, b, tol = 1.5) => a.l >= b.l - tol && a.r <= b.r + tol && a.t >= b.t - tol && a.b <= b.b + tol;
    const label = e => (e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const failures = new Set();
    const texts = [...svg.querySelectorAll('text')].filter(e => visible(e) && label(e))
      .map(e => ({ e, b: rect(e), name: label(e) })).filter(x => x.b.r - x.b.l > 1 && x.b.b - x.b.t > 1);
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        if (hit(texts[i].b, texts[j].b)) failures.add('text overlaps: ' + texts[i].name + ' / ' + texts[j].name);
      }
    }
    const S = XP.items;
    const cards = [...S.agents, ...S.dests].map(o => ({ e: o.g, b: rect(o.r) })).filter(c => visible(c.e));
    const gateways = [...svg.querySelectorAll(':scope > g.gwbox')].map(e => ({ e, b: rect(e.querySelector(':scope > rect')) }));
    const pills = [...svg.querySelectorAll('g.linepill, g.openpill')].filter(visible).map(e => ({ e, b: rect(e.querySelector('rect')) }));
    const boxes = [...cards, ...gateways, ...pills];
    for (let i = 0; i < boxes.length; i++) {
      const c = boxes[i];
      for (let j = i + 1; j < boxes.length; j++) if (hit(c.b, boxes[j].b)) failures.add('boxes overlap: ' + label(c.e) + ' / ' + label(boxes[j].e));
      for (const t of texts) {
        if (c.e.contains(t.e)) {
          if (!inside(t.b, c.b)) failures.add('text outside its box: ' + t.name);
        } else if (hit(c.b, t.b)) failures.add('box overlaps text: ' + label(c.e) + ' / ' + t.name);
      }
    }

    const localPoint = (poly, x, y) => {
      const p = svg.createSVGPoint(); p.x = x; p.y = y;
      return p.matrixTransform(poly.getScreenCTM().inverse());
    };
    const polygonHas = (poly, b) => {
      const pts = (poly.getAttribute('points') || '').trim().split(/\s+/).map(s => s.split(',').map(Number));
      if (pts.length < 3) return false;
      const contains = (x, y) => {
        let yes = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const [xi, yi] = pts[i], [xj, yj] = pts[j];
          if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) yes = !yes;
        }
        return yes;
      };
      return [[b.l + 1, b.t + 1], [b.r - 1, b.t + 1], [b.r - 1, b.b - 1], [b.l + 1, b.b - 1]].every(([x, y]) => {
        const p = localPoint(poly, x, y); return contains(p.x, p.y);
      });
    };
    if (!svg.classList.contains('xpfull')) failures.add('Exploded view is not fully rendered');
    const floors = [...svg.querySelectorAll('#xpfloors .xpfloor')];
    if (floors.length !== 3) failures.add('expected three floors');
    const floor = i => floors.find(f => f.dataset.floor === String(i))?.querySelector('polygon');

    for (const o of S.agents) if (floor(0) && !polygonHas(floor(0), rect(o.r))) failures.add('agent outside Agents plane: ' + label(o.g));
    for (const o of S.dests) if (floor(2) && !polygonHas(floor(2), rect(o.r))) failures.add('destination outside Destinations plane: ' + label(o.g));

    if (S.gws.length !== D.gateways.length) failures.add('gateway count: ' + S.gws.length + ', expected ' + D.gateways.length);
    for (const g of gateways) {
      if (floor(1) && !polygonHas(floor(1), g.b)) failures.add('gateway outside its plane');
      const b = S.gws.find(x => x.g === g.e), c = b && xpProject(b.u, b.v, xpLift(S, 1));
      if (b && (Math.abs(+b.r.getAttribute('x') + +b.r.getAttribute('width') / 2 - c[0]) > 1 ||
          Math.abs(+b.r.getAttribute('y') + +b.r.getAttribute('height') / 2 - c[1]) > 1)) failures.add('gateway misaligned with its plane');
    }

    const groups = [...svg.querySelectorAll(':scope > .kagentbox, :scope > .outsidebox')];
    const regions = [];
    for (const g of groups) {
      const overlay = g.querySelector('.xpinstance'), poly = overlay?.querySelector('polygon');
      const outside = g.classList.contains('outsidebox');
      const expected = S.agents.filter(o => {
        const id = o.g.dataset.open.slice(6), a = A[id];
        return a && (outside ? a.id === 'not-an-agent' : a.id !== 'not-an-agent' && (a.instance || 'default') === g.dataset.instance);
      });
      if (!expected.length) continue;
      if (!poly || !visible(poly)) { failures.add('instance region missing: ' + (g.dataset.instance || 'external callers')); continue; }
      regions.push({ g, poly });
      for (const o of S.agents) {
        const contained = polygonHas(poly, rect(o.r));
        if (expected.includes(o) && !contained) failures.add('agent outside its instance: ' + label(o.g));
        if (!expected.includes(o) && contained) failures.add('agent inside another instance: ' + label(o.g));
      }
      const originalClash = [...g.querySelectorAll(':scope > text')].map(t => t.textContent.trim()).find(t => t === 'name clash' || t === 'shared issuer');
      if (originalClash && ![...overlay.querySelectorAll('text')].some(t => visible(t) && t.textContent.trim() === originalClash)) failures.add('missing clash flag: ' + g.dataset.instance);
      for (const t of overlay.querySelectorAll('text')) {
        if (!polygonHas(poly, rect(t))) failures.add('instance label outside its region: ' + label(t));
        for (const c of boxes) if (hit(rect(t), c.b)) failures.add('instance label overlaps box: ' + label(t) + ' / ' + label(c.e));
      }
      // Regions should follow the same slope as the Agents plane.
      const slope = p => { const a = p.getAttribute('points').trim().split(/\s+/).map(s => s.split(',').map(Number)); return (a[1][1] - a[0][1]) / (a[1][0] - a[0][0]); };
      if (floor(0) && Math.abs(slope(poly) - slope(floor(0))) > .01) failures.add('instance region does not follow the Agents plane');
    }

    // Floor labels sit outside the cards and outside the instance regions.
    for (const f of floors) {
      const t = f.querySelector('text'); if (!t) continue;
      const b = rect(t);
      for (const { poly } of regions) {
        const p = localPoint(poly, (b.l + b.r) / 2, (b.t + b.b) / 2);
        if (poly.isPointInFill(p)) failures.add('plane label inside instance region: ' + label(t));
      }
    }

    for (const e of svg.querySelectorAll('.end, .credkey')) {
      if (!visible(e)) continue;
      const b = rect(e);
      for (const t of texts) if (hit(b, t.b, 1)) failures.add((e.classList.contains('end') ? 'denial marker' : 'credential marker') + ' overlaps text: ' + t.name);
    }
    if (svg.classList.contains('xpfull')) {
      const sr = rect(svg), sc = rect(svg.closest('.toposcroll'));
      const vb = svg.viewBox.baseVal;
      const ratio = (sr.r - sr.l) / Math.max(1, sr.b - sr.t);
      if (Math.abs(ratio / (vb.width / vb.height) - 1) > .03) failures.add('Exploded drawing is stretched');
      for (const t of texts) {
        if (!inside(t.b, sr, 2)) failures.add('text outside drawing: ' + t.name);
        if (!svg.closest('.toposcroll').classList.contains('zoomed') && !inside(t.b, sc, 2)) failures.add('text clipped by Topology panel: ' + t.name);
      }
    }
    const vb = svg.viewBox.baseVal;
    if (vb.width <= 0 || vb.height <= 0 || ![vb.x, vb.y, vb.width, vb.height].every(Number.isFinite)) failures.add('invalid viewBox');
    return [...failures];
  });
}

async function check(page, name) {
  const failures = await measure(page);
  ok(failures.length === 0, name + ': Exploded layout without overlaps', failures.slice(0, 25).join(' | ') + ' [' + failures.length + ' total]');
}

async function flowCheck(page, name) {
  const f = await page.evaluate(() => {
    const svg = document.getElementById('topo'), S = XP.items, fail = [];
    if (svg.getAttribute('viewBox') !== S.original.viewBox) fail.push('viewBox not restored');
    if (svg.querySelector('#xpfloors polygon,.xpinstance')) fail.push('exploded elements remain');
    for (const o of [...S.agents, ...S.dests]) if (o.g.hasAttribute('transform')) fail.push('card not restored');
    for (const b of S.gws) {
      if (+b.r.getAttribute('x') !== b.x || +b.r.getAttribute('y') !== b.y || +b.r.getAttribute('width') !== b.w || +b.r.getAttribute('height') !== b.h) fail.push('gateway not restored');
    }
    for (const g of svg.querySelectorAll('.kagentbox > rect,.outsidebox > rect')) if (getComputedStyle(g).display === 'none') fail.push('instance box hidden');
    return fail;
  });
  ok(!f.length, name + ': Flow layout restored', f.join(' | '));
}

try {
  for (const [w, h] of SIZES) {
    const name = w + 'x' + h;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: w < 600 });
    const page = await ctx.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await open(page, true);
    await check(page, name + ' first load');
    if (out) {
      // Take ordinary viewport captures, scrolling through the drawing when it is taller than the window.
      const topo = page.locator('#topo');
      await topo.evaluate(e => e.scrollIntoView({ block: 'start' }));
      await waitSettled(page, 100);
      let part = 0;
      for (;;) {
        const file = name + (part ? '-exploded-part' + (part + 1) : '-exploded') + '.png';
        const clip = await page.evaluate(() => {
          const r = document.querySelector('#topo').getBoundingClientRect();
          const x = Math.max(0, r.left), y = Math.max(0, r.top);
          return { x, y, width: Math.min(innerWidth, r.right) - x, height: Math.min(innerHeight, r.bottom) - y, bottom: r.bottom };
        });
        await page.screenshot({ path: join(out, file), clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height } });
        if (clip.bottom <= h + 1 || part >= 12) break;
        const moved = await page.evaluate(() => {
          const svg = document.querySelector('#topo'), before = svg.getBoundingClientRect().top;
          let e = svg.parentElement;
          while (e) {
            const s = getComputedStyle(e);
            if (/(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 1) break;
            e = e.parentElement;
          }
          const amount = innerHeight - 100;
          if (e) e.scrollTop += amount; else window.scrollBy(0, amount);
          return svg.getBoundingClientRect().top !== before;
        });
        if (!moved) break;
        await waitSettled(page, 80);
        part++;
      }
      await topo.evaluate(e => e.scrollIntoView({ block: 'start' }));
    }
    await toggle(page, 'flow');
    await flowCheck(page, name);
    await toggle(page, 'exploded');
    await check(page, name + ' toggled to Exploded');
    await open(page, false);
    await toggle(page, 'exploded');
    await check(page, name + ' Flow first load then Exploded');

    ok(!errors.length, name + ': no page errors', errors.join('; '));
    await ctx.close();
  }

  // Folding and unfolding changes the viewport without reloading the page.
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 720 } });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await open(page, true);
  for (const [w, h] of [[466, 680], [1024, 720], [1440, 900], [390, 844], [1024, 1366]]) {
    await resizeTo(page, w, h);
    await check(page, 'resized to ' + w + 'x' + h);
  }
  await toggle(page, 'flow');
  await resizeTo(page, 1024, 720);
  await flowCheck(page, 'resized in Flow');
  await toggle(page, 'exploded');
  await check(page, 'resized in Flow then Exploded');
  ok(!errors.length, 'resize: no page errors', errors.join('; '));
  await ctx.close();
} finally {
  await browser.close();
  if (server) await new Promise(done => server.httpServer.close(done));
}
console.log(bad ? bad + ' FAILED of ' + checks : 'ALL ' + checks + ' EXPLODED CHECKS PASSED');
process.exit(bad ? 1 : 0);
