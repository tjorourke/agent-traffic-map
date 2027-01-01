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
  q.set('oncall', '0'); if (!live && !process.argv[2]) q.set('fleet', '5');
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

    for (const o of S.agents) if (visible(o.g) && floor(0) && !polygonHas(floor(0), rect(o.r))) failures.add('agent outside Agents plane: ' + label(o.g));
    for (const o of S.dests) if (visible(o.g) && floor(2) && !polygonHas(floor(2), rect(o.r))) failures.add('destination outside Destinations plane: ' + label(o.g));

    if (S.gws.length !== D.gateways.length) failures.add('gateway count: ' + S.gws.length + ', expected ' + D.gateways.length);
    for (const g of gateways) {
      if (!visible(g.e)) continue;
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
      if (XP.focus != null && XP.focus !== 0) continue;
      if (!poly || !visible(poly)) { failures.add('instance region missing: ' + (g.dataset.instance || 'external callers')); continue; }
      regions.push({ g, poly });
      for (const o of S.agents) {
        if (!visible(o.g)) continue;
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
        if (!svg.closest('.toposcroll').classList.contains('zoomed') && !svg.closest('.toposcroll').classList.contains('xpzoomed') && !inside(t.b, sc, 2)) failures.add('text clipped by Topology panel: ' + t.name);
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

  // Layer zoom, folded clusters, and overlaps, for the finance demo and for live data.
  const sources = [{ key: 'finance', live: false }];
  if (live) sources.push({ key: 'live', live: true });
  const zoomSizes = [[1440, 900], [1024, 720], [390, 844], [466, 680]];
  async function openSource(page, src) {
    const q = new URLSearchParams({ oncall: '0', view: 'exploded' });
    if (!src.live) { q.set('party', ''); q.set('fleet', '5'); }
    await page.goto(base + '?' + q.toString().replace('party=&', 'party&'));
    await page.waitForFunction(() => window.ready, null, { timeout: 30000 });
    if (!src.live && await page.evaluate(() => mode) !== 'party') {
      await page.locator('#page button[data-mode="party"]').click();
      await page.waitForFunction(() => mode === 'party');
    }
    if (!(await page.evaluate(() => XP.on))) await toggle(page, 'exploded');
    await page.evaluate(() => document.fonts.ready);
    await waitSettled(page, 250);
  }
  const state = page => page.evaluate(() => ({
    focus: XP.focus, tilt: XP.tilt, yaw: XP.yaw,
    groups: XP.items.groups.map(g => ({ key: xpGroupKey(g), label: g.label, folded: !!g.folded, clash: g.clash, n: g.nodes.length,
      chip: g.overlay?.querySelector('.xpchip') ? [...g.overlay.querySelectorAll('text')].map(t => t.textContent.trim()).join(' ') : '' })),
    hiddenAgents: XP.items.agents.filter(o => getComputedStyle(o.g).display === 'none').length,
    agents: XP.items.agents.length
  }));
  async function tap(page, locator, touch) {
    await locator.scrollIntoViewIfNeeded().catch(() => {});
    if (touch) await locator.tap({ force: true }); else await locator.click({ force: true });
    await waitSettled(page, 150);
  }
  async function tapFloor(page, i, touch) {
    const pt = await page.evaluate(i => {
      const poly = document.querySelector('.xpfloor[data-floor="' + i + '"] polygon');
      poly.scrollIntoView({ block: 'center' });
      const r = poly.getBoundingClientRect();
      const sc = poly.closest('.toposcroll').getBoundingClientRect();
      const x0 = Math.max(r.left, sc.left) + 2, x1 = Math.min(r.right, sc.right) - 2;
      const y0 = Math.max(r.top, sc.top, 2) + 2, y1 = Math.min(r.bottom, sc.bottom, innerHeight - 2) - 2;
      for (let fy = 0; fy <= 10; fy++) for (let fx = 0; fx <= 12; fx++) {
        const x = x0 + (x1 - x0) * fx / 12, y = y0 + (y1 - y0) * fy / 10;
        const el = document.elementFromPoint(x, y);
        if (el && el.closest('.xpfloor')?.dataset.floor === String(i) && el.tagName === 'polygon' && !el.classList.contains('xpbg')) return { x, y };
      }
      return null;
    }, i);
    if (!pt) return false;
    if (touch) await page.touchscreen.tap(pt.x, pt.y); else await page.mouse.click(pt.x, pt.y);
    await waitSettled(page, 150);
    return true;
  }
  async function zoomLayout(page) {
    return page.evaluate(() => {
      const svg = document.getElementById('topo'), sc = svg.closest('.toposcroll');
      const shown = [...svg.querySelectorAll('#xpfloors .xpfloor')].filter(f => getComputedStyle(f).display !== 'none');
      const cards = [...XP.items.agents, ...XP.items.dests].filter(o => getComputedStyle(o.g).display !== 'none').map(o => o.r.getBoundingClientRect().height);
      const chips = [...svg.querySelectorAll('.xpchip')].filter(c => getComputedStyle(c).display !== 'none').map(c => c.getBoundingClientRect().height);
      return { floors: shown.map(f => f.dataset.floor), focus: XP.focus, card: cards.length ? Math.min(...cards) : null, chip: chips.length ? Math.min(...chips) : null,
        back: !!document.querySelector('[data-xpback]') && !document.querySelector('[data-xpback]').hidden, width: svg.getBoundingClientRect().width, panel: sc.clientWidth };
    });
  }

  for (const src of sources) {
    for (const [w, h] of zoomSizes) {
      const touch = w < 600;
      const name = src.key + ' ' + w + 'x' + h;
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch });
      const page = await ctx.newPage(), errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await openSource(page, src);
      let st = await state(page);
      ok(st.tilt <= 32 && Math.abs(st.yaw) <= 5, name + ': layers are flatter', JSON.stringify({ tilt: st.tilt, yaw: st.yaw }));
      const many = st.agents >= 12;
      ok(st.groups.length >= 2 && st.groups.every(g => g.folded === many), name + ': clusters ' + (many ? 'start folded' : 'start open'), JSON.stringify(st.groups));
      if (!many) {
        // Fold each cluster from its header, then open it again from its chip.
        for (const g of st.groups) {
          const header = page.locator('.xpinstance[data-xpfold="' + g.key + '"] text').first();
          await tap(page, header, touch);
        }
        st = await state(page);
      }
      ok(st.groups.every(g => g.folded && g.chip.startsWith(g.label + ' \u00b7 ' + g.n + (g.key === 'outside' ? '' : g.n === 1 ? ' agent' : ' agents')) && (!g.clash || g.chip.includes(g.clash))),
        name + ': folded clusters are count chips with the name clash flag', JSON.stringify(st.groups));
      ok(st.hiddenAgents === st.agents, name + ': folded clusters hide their agent cards', st.hiddenAgents + ' of ' + st.agents);
      const starts = await page.evaluate(() => {
        const S = XP.items, bad = [];
        for (const l of S.lines) {
          if (!l.el.isConnected || l.el.classList.contains('wide') || getComputedStyle(l.el).display === 'none') continue;
          const a = xpLineAgent(S, l);
          if (!a?.group?.folded) continue;
          const d = l.el.getAttribute('d') || '', m = d.match(/M\s*(-?[\d.]+)[ ,](-?[\d.]+)/);
          if (!m) continue;
          const chip = a.group.overlay.querySelector('.xpchip');
          const pt = svgPoint(S.svg, +m[1], +m[2]), r = chip.getBoundingClientRect();
          if (pt.x < r.left - 3 || pt.x > r.right + 3 || pt.y < r.top - 3 || pt.y > r.bottom + 3) bad.push(a.g.dataset.open);
        }
        function svgPoint(svg, x, y) { const p = svg.createSVGPoint(); p.x = x; p.y = y; return p.matrixTransform(svg.getScreenCTM()); }
        return bad;
      });
      ok(!starts.length, name + ': lines from a folded cluster start at its chip', starts.slice(0, 5).join(', '));
      await check(page, name + ' folded');
      if (out && src.key === 'live' && w === 1024) await page.screenshot({ path: join(out, 'folded-1024.png') });

      // Open one cluster from its chip, and close it again.
      const first = st.groups[0];
      await tap(page, page.locator('.xpinstance[data-xpfold="' + first.key + '"]'), touch);
      st = await state(page);
      ok(st.groups[0].folded === false && st.groups.slice(1).every(g => g.folded), name + ': tapping a chip opens that cluster', JSON.stringify(st.groups));
      await check(page, name + ' one cluster open');
      await tap(page, page.locator('.xpinstance[data-xpfold="' + first.key + '"] text').first(), touch);
      st = await state(page);
      ok(st.groups.every(g => g.folded), name + ': tapping the open cluster header folds it again', JSON.stringify(st.groups));

      for (const i of [0, 1, 2]) {
        await page.evaluate(() => { window.__xpResetClicks = 0; if (!window.__xpResetWatch) { window.__xpResetWatch = true; document.addEventListener('click', e => { if (e.target.closest?.('[data-xpreset]')) window.__xpResetClicks++; }, false); } });
        const hit = await tapFloor(page, i, touch);
        let z = await zoomLayout(page);
        ok(hit && z.focus === i && z.floors.length === 1 && z.floors[0] === String(i) && z.back, name + ': tapping layer ' + i + ' zooms into it', JSON.stringify(z));
        const resetClicks = await page.evaluate(() => window.__xpResetClicks);
        ok(resetClicks === 0 && z.focus === i, name + ': the click after tapping layer ' + i + ' does not reach Reset view', 'reset clicks ' + resetClicks + ' focus ' + z.focus);
        if (i === 0) {
          await check(page, name + ' Agents layer zoomed, clusters folded');
          await tap(page, page.locator('.xpinstance[data-xpfold="' + first.key + '"]'), touch);
          z = await zoomLayout(page);
          const readable = w >= 600 || (z.card != null && z.card >= 24);
          ok(z.focus === 0 && readable, name + ': zoomed Agents layer with one cluster open is readable', JSON.stringify(z));
          await check(page, name + ' Agents layer zoomed, one cluster open');
          if (out && w === 390 && src.key === (live ? 'live' : 'finance')) await page.screenshot({ path: join(out, 'zoom-' + src.key + '-390.png') });
        } else await check(page, name + ' layer ' + i + ' zoomed');
        const again = await tapFloor(page, i, touch);
        z = await zoomLayout(page);
        ok(again && z.focus == null && z.floors.length === 3 && !z.back, name + ': tapping layer ' + i + ' again shows all layers', JSON.stringify(z));
      }
      await tapFloor(page, 2, touch);
      if (await page.locator('[data-xpback]').isVisible()) await tap(page, page.locator('[data-xpback]'), touch);
      const z = await zoomLayout(page);
      ok(z.focus == null && z.floors.length === 3, name + ': All layers returns to all three layers', JSON.stringify(z));
      await check(page, name + ' back to all layers');
      ok(!errors.length, name + ': no page errors', errors.join('; '));
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  if (server) await new Promise(done => server.httpServer.close(done));
}
console.log(bad ? bad + ' FAILED of ' + checks : 'ALL ' + checks + ' EXPLODED CHECKS PASSED');
process.exit(bad ? 1 : 0);
