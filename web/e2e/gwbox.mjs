// Checks: smaller centred agentgateway box, no text overlap in Topology, Replay matches Simulated layout.
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'

let base = process.argv[2], server = null
if (!base) {
  const { preview } = await import('vite')
  server = await preview({ root: fileURLToPath(new URL('..', import.meta.url)), preview: { port: 0, host: '127.0.0.1' } })
  base = server.resolvedUrls.local[0]
}
const browser = await chromium.launch()
let bad = 0
const ok = (c, m, note = '') => { console.log(`${c ? 'ok   ' : 'FAIL '}${m}${!c && note ? ` (${note})` : ''}`); if (!c) bad++ }

const checkRoutes = async (page, label) => {
  const route = await page.evaluate(() => {
    const svg = document.getElementById('topo');
    if (!svg) return { failures: ['no #topo'] };
    const visible = e => {
      for (let n = e; n && n.nodeType === 1; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return false;
        if (n === svg) break;
      }
      return true;
    };
    const rect = e => { const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
    const hit = (a, b, tol = 0.5) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > tol && Math.min(a.b, b.b) - Math.max(a.t, b.t) > tol;
    const grow = (a, d) => ({ l: a.l - d, t: a.t - d, r: a.r + d, b: a.b + d });
    const label = e => (e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 65);
    const texts = [...svg.querySelectorAll('text')].filter(e => visible(e) && label(e)).map(e => ({ e, b: rect(e), name: label(e) })).filter(x => x.b.r - x.b.l > 1 && x.b.b - x.b.t > 1);
    const m = svg.getScreenCTM(), scale = Math.hypot(m.a, m.b);
    const failures = new Set();
    const paths = [...svg.querySelectorAll('path.ln, path.trunk, path.end, #lodsel path')].filter(visible);
    for (const p of paths) {
      const ctm = p.getScreenCTM(); if (!ctm) continue;
      const len = p.getTotalLength(), cs = getComputedStyle(p);
      const half = Math.max(0.5, (parseFloat(cs.strokeWidth) || 1) * scale / 2);
      const pb = grow(rect(p), half);
      const candidates = texts.filter(t => hit(pb, t.b));
      if (!candidates.length) continue;
      const steps = Math.max(1, Math.ceil(len / 2));
      let prev = null;
      for (let i = 0; i <= steps && candidates.length; i++) {
        const q = p.getPointAtLength(len * i / steps);
        const x = ctm.a * q.x + ctm.c * q.y + ctm.e, y = ctm.b * q.x + ctm.d * q.y + ctm.f;
        if (prev) {
          const seg = { l: Math.min(prev.x, x) - half, r: Math.max(prev.x, x) + half, t: Math.min(prev.y, y) - half, b: Math.max(prev.y, y) + half };
          for (let j = candidates.length - 1; j >= 0; j--) {
            const t = candidates[j];
            if (hit(seg, t.b)) {
              failures.add((p.classList.contains('end') ? 'denial marker' : 'route') + ' crosses text: ' + t.name);
              candidates.splice(j, 1);
            }
          }
        }
        prev = { x, y };
      }
    }
    // Check the full path of each animated dot, independent of its position at the moment of the test.
    const sweeps = [];
    for (const g of svg.querySelectorAll('g.pk')) {
      const match = /^d(d+)_d+$/.exec(g.id);
      if (!match || g.style.display === 'none') continue;
      const path = svg.querySelector('#ln' + match[1]);
      if (path && visible(path) && !sweeps.some(x => x.path === path)) {
        const radius = Math.max(...[...g.querySelectorAll('circle')].map(c => parseFloat(getComputedStyle(c).r) || c.r.baseVal.value));
        sweeps.push({ path, radius });
      }
    }
    svg.querySelectorAll('path.trunk').forEach(path => {
      const i = /^tr(d+)$/.exec(path.id)?.[1];
      if (i != null && svg.querySelector('#lp' + i + '_0') && visible(path)) sweeps.push({ path, radius: 3 });
    });
    for (const { path, radius } of sweeps) {
      const ctm = path.getScreenCTM(); if (!ctm) continue;
      const pad = radius * scale, len = path.getTotalLength();
      const steps = Math.max(1, Math.ceil(len / 3));
      let candidates = texts.filter(t => hit(grow(rect(path), pad), t.b));
      for (let i = 0; i <= steps && candidates.length; i++) {
        const q = path.getPointAtLength(len * i / steps);
        const x = ctm.a * q.x + ctm.c * q.y + ctm.e, y = ctm.b * q.x + ctm.d * q.y + ctm.f;
        const b = { l: x - pad, r: x + pad, t: y - pad, b: y + pad };
        candidates = candidates.filter(t => {
          if (hit(b, t.b)) { failures.add('animated dot can cross text: ' + t.name); return false; }
          return true;
        });
      }
    }
    const dots = [...svg.querySelectorAll('.pk circle, .lodpk')].filter(visible);
    for (const d of dots) {
      const b = rect(d);
      for (const t of texts) if (hit(b, t.b)) failures.add('dot crosses text: ' + t.name);
    }
    const inside = (a, b, tol = 1) => a.l >= b.l - tol && a.r <= b.r + tol && a.t >= b.t - tol && a.b <= b.b + tol;
    const cards = [...svg.querySelectorAll('.gwbox, .kagentbox, .outsidebox, [data-open^="agent:"], [data-open]')].filter((e, i, a) => a.indexOf(e) === i && e.matches('.gwbox,.kagentbox,.outsidebox,[data-open^="agent:"],[data-open^="llm:"],[data-open^="mcp:"],[data-open^="a2a:"],[data-open^="kpi:"]') && e.querySelector(':scope > rect') && visible(e));
    for (const c of cards) {
      const cb = rect(c.querySelector(':scope > rect'));
      for (const t of texts.filter(t => c.contains(t.e))) {
        if (!inside(t.b, cb)) failures.add('text outside its box: ' + t.name);
      }
      if (c.matches('[data-open^="agent:"]')) {
        const parent = [...svg.querySelectorAll('.kagentbox > rect, .outsidebox > rect')].find(r => { const b = rect(r); return hit(cb, b); });
        if (parent && !inside(cb, rect(parent))) failures.add('agent card outside instance box: ' + label(c));
        if (parent) {
          const box = parent.parentElement;
          for (const t of texts.filter(t => t.e.parentElement === box)) if (hit(cb, t.b)) failures.add('agent card overlaps instance text: ' + t.name);
        }
      }
    }
    const pills = [...svg.querySelectorAll('.linepill')].filter(visible);
    for (let i = 0; i < pills.length; i++) {
      const p = pills[i], b = rect(p.querySelector('rect'));
      for (let j = i + 1; j < pills.length; j++) if (hit(b, rect(pills[j].querySelector('rect')))) failures.add('labels overlap: ' + label(p) + ' / ' + label(pills[j]));
      for (const c of cards) if (hit(b, rect(c.querySelector(':scope > rect')))) failures.add('label overlaps box: ' + label(p) + ' / ' + label(c));
      for (const e of svg.querySelectorAll('.end')) if (visible(e) && hit(grow(b, 2), rect(e))) failures.add('denial marker overlaps label: ' + label(p));
    }
    const ends = [...svg.querySelectorAll('.end')].filter(visible);
    for (let i = 0; i < ends.length; i++) {
      const b = rect(ends[i]);
      for (let j = i + 1; j < ends.length; j++) if (hit(b, rect(ends[j]))) failures.add('denial markers overlap');
      for (const c of cards) {
        const cb = rect(c.querySelector(':scope > rect'));
        if (hit(b, cb) && !(c.matches('.gwbox') && inside(b, cb, -2))) failures.add('denial marker overlaps box border or card: ' + label(c));
      }
    }
    for (const t of svg.querySelectorAll('.kagentbox > text, .outsidebox > text')) if (visible(t) && label(t).includes('…')) failures.add('truncated instance label: ' + label(t));
    return { failures: [...failures], routes: paths.length, dots: dots.length, instances: svg.querySelectorAll('.kagentbox').length, mode };
  });
  ok(route.failures.length === 0, label + ': no route, dot or label overlaps', route.failures.slice(0, 30).join(' | ') + ' [' + route.failures.length + ' total]');
};

const checkGatewayDetails = async (page, label, interact = false) => {
  const d = await page.evaluate(() => {
    const svg = document.getElementById('topo');
    const failures = [];
    const keys = routes => [...new Set(routes.filter(r => r.calls > 0 && A[r.agent] && r.agent !== OUTSIDERS)
      .map(r => { const a = A[r.agent]; return a.issuer + '/' + a.namespace + '/' + a.name; }))];
    const phrase = n => 'from ' + n + ' ' + (n === 1 ? 'agent' : 'agents');
    for (const g of D.gateways) {
      const box = [...svg.querySelectorAll('.gwbox')].find(e => e.dataset.open === 'gateway:' + g.id);
      if (!box) { failures.push('missing gateway ' + g.id); continue; }
      const lines = [...box.querySelectorAll('text')].map(t => t.textContent.trim());
      const names = (g.policies || []).map(p => p.name);
      const pol = names.length ? names.length + (names.length === 1 ? ' policy' : ' policies') : g.error ? 'policies unknown' : 'no policy read';
      const raw = g.name === 'agentgateway' ? g.sub || '' : g.name, max = g.name === 'agentgateway' ? 30 : 28;
      const sub = raw.length > max ? raw.slice(0, max - 1) + '…' : raw;
      const expected = ['agentgateway', sub, carries(g), countLines(gwSeen(g.id))[0], pol];
      if (JSON.stringify(lines) !== JSON.stringify(expected)) failures.push('gateway text: ' + JSON.stringify(lines));
      const routes = ROUTES.filter(r => !r.bypass && r.kind !== 'egress' && r.via.includes(g.id) &&
        !(r.denied && r.via.indexOf(r.denied.at) < r.via.indexOf(g.id)));
      const senders = keys(routes);
      const tip = [...svg.querySelectorAll('.gwpoltip')].find(t => t.dataset.gwpoltip === String(g.id));
      const tipLines = tip ? [...tip.querySelectorAll('.gwpoltip-body div')].map(e => e.textContent.trim()) : [];
      if (!tipLines.includes('Requests ' + phrase(senders.length))) failures.push('gateway tooltip count: ' + JSON.stringify(tipLines) + ', expected ' + phrase(senders.length));
      if (!names.every(n => tipLines.includes(n))) failures.push('gateway tooltip misses policies');
      if (mode === 'party') {
        const pair = AGENTS.filter(a => a.name === 'invoice-triage');
        if (pair.length !== 2 || new Set(pair.map(a => a.issuer + '/' + a.namespace + '/' + a.name)).size !== 2) failures.push('expected two invoice-triage agents on different instances');
        const pairRoutes = routes.filter(r => pair.some(a => a.id === r.agent) && r.calls > 0);
        if (keys(pairRoutes).length !== 2) failures.push('both invoice-triage agents should send through the gateway');
        if (fromSenders(pairRoutes) !== 'from 2 agents') failures.push('name-clash pair counted as ' + fromSenders(pairRoutes));
        const idle = AGENTS.find(a => !keys(routes).includes(a.issuer + '/' + a.namespace + '/' + a.name));
        const sample = routes.find(r => r.calls > 0);
        if (sample && fromSenders([sample, sample]) !== 'from 1 agent') failures.push('duplicate routes did not count as one agent');
        if (sample && idle && fromSenders([sample, { ...sample, agent: idle.id, calls: 0 }]) !== 'from 1 agent') failures.push('zero-call route counted');
      }
    }
    if (mode === 'party') {
      const expectedPills = Object.keys(DEST).reduce((n, d) => n + D.gateways.filter(g => ROUTES.some(r => r.denied && r.denied.calls !== 0 && r.to === d && r.denied.at === g.id && !offGw(r) && r.calls > 0)).length, 0);
      const actualPills = [...svg.querySelectorAll('.linepill[data-at]')];
      if (expectedPills < 1 || actualPills.length !== expectedPills) failures.push('denial labels: ' + actualPills.length + ', expected ' + expectedPills);
      for (const pill of actualPills) {
        const b = pill.getBoundingClientRect(), pb = pill.querySelector('rect').getBBox();
        if (b.width <= 0 || pb.x < 0 || pb.x + pb.width > 1194 || pb.y < 0) failures.add('denial label outside Topology: ' + pill.textContent);
        for (const box of svg.querySelectorAll('.gwbox > rect')) { const gb = box.getBBox(); if (pb.x < gb.x + gb.width && pb.x + pb.width > gb.x && pb.y < gb.y + gb.height && pb.y + pb.height > gb.y) failures.add('denial label overlaps gateway: ' + pill.textContent); }
      }
    }
    let checked = 0;
    for (const id of Object.keys(DEST)) {
      const card = [...svg.querySelectorAll('[data-open]')].find(e => e.dataset.open === destKey(id) && e.querySelector(':scope > rect')?.getAttribute('x') === String(TOPO.DX));
      if (!card) continue;
      const routes = ROUTES.filter(r => r.to === id);
      if (!routes.some(r => r.denied && r.calls > 0)) continue;
      const text = [...card.querySelectorAll('text')].map(t => [...t.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('')).join(' ');
      const n = keys(routes).length;
      const outsiders = routes.some(r => r.calls > 0 && r.agent === OUTSIDERS);
      const want = n ? '(' + phrase(n) + (outsiders ? ' and' : ')') : '(from callers';
      checked++;
      if (!text.includes(want)) failures.push('destination ' + id + ': ' + text + ', expected ' + want);
    }
    if (mode === 'party' && !checked) failures.push('no destination agent counts checked');
    return failures;
  });
  ok(d.length === 0, label + ': gateway content and distinct agent counts', d.join(' | '));
  if (!interact) return;
  const policy = page.locator('#topo .gwpolicy').first();
  const tip = page.locator('#topo .gwpoltip').first();
  await policy.hover();
  await page.waitForFunction(() => document.querySelector('#topo .gwpoltip')?.classList.contains('show'), null, { timeout: 5000 }).catch(() => {});
  const names = await page.evaluate(() => D.gateways[0].policies.map(p => p.name));
  const tipText = await tip.isVisible() ? await tip.textContent() : '';
  ok(await tip.isVisible() && names.every(n => tipText.includes(n)), label + ': hovering shows the full policy list', tipText);
  await page.mouse.move(0, 0);
  await policy.click();
  const modal = page.locator('.modal[role="dialog"]').last();
  await modal.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  const modalText = await modal.isVisible() ? await modal.innerText() : '';
  ok(names.every(n => modalText.includes(n)), label + ': clicking policies opens the full policy list', modalText.slice(0, 200));
  await page.evaluate(() => { closeAll(); if (document.activeElement instanceof SVGElement || document.activeElement instanceof HTMLElement) document.activeElement.blur(); document.querySelectorAll('#topo .gwpoltip.show').forEach(t => t.classList.remove('show')); });
  await waitSettled(page, 200);
};

const checkNoOverlap = async (page, label) => {
  const res = await page.evaluate(() => {
    const svg = document.getElementById('topo');
    if (!svg) return { err: 'no #topo' };
    const texts = [...svg.querySelectorAll('text')].filter(t => {
      const s = getComputedStyle(t); if (s.display === 'none' || s.visibility === 'hidden' || !t.textContent.trim()) return false;
      const b = t.getBoundingClientRect(); return b.width > 1 && b.height > 1;
    }).map(t => ({ text: t.textContent.trim().slice(0, 30), r: t.getBoundingClientRect() }));
    const overlaps = [];
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        const a = texts[i].r, b = texts[j].r;
        const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ix > 2 && iy > 2) overlaps.push(`${texts[i].text} vs ${texts[j].text}`);
      }
    }
    const gw = svg.querySelector('.gwbox rect');
    const quiet = svg.querySelector('#topoquiet rect');
    const gwR = gw ? gw.getBoundingClientRect() : null;
    const svgR = svg.getBoundingClientRect();
    const quietOverlap = gwR && quiet ? (() => { const q = quiet.getBoundingClientRect(); return Math.min(gwR.right, q.right) > Math.max(gwR.left, q.left) && Math.min(gwR.bottom, q.bottom) > Math.max(gwR.top, q.top); })() : false;
    const gb = gw ? gw.getBBox() : null;
    const topLabels = [...svg.querySelectorAll('.linepill')].filter(e => e.hasAttribute('data-at') || /^(bypass|egress blocked)/.test(e.textContent.trim())).length;
    const top = TOPO.GY[0] + (topLabels ? 14 + (topLabels - 1) * 24 : 0);
    const bottom = TOPO.GY[1] + TOPO.EXT;
    const centred = !!gb && Math.abs((gb.y + gb.height / 2) - (top + bottom) / 2) <= 2 && Math.abs((gb.x + gb.width / 2) - (TOPO.G1[0] + TOPO.G1[1]) / 2) <= 2;
    return { textCount: texts.length, overlaps, gwRatio: gwR ? +(gwR.height / svgR.height).toFixed(2) : 0, gwHeight: gb ? gb.height : 0, centred, quietOverlap, credKeys: svg.querySelectorAll('.credkey').length };
  });
  ok(!res.err && res.overlaps.length === 0, `${label}: no text overlaps in Topology`, res.overlaps?.slice(0, 3).join('; ') || res.err);
  ok(res.gwHeight >= 118 && res.gwRatio < 0.62 && res.centred, `${label}: gateway box is compact and centred (ratio ${res.gwRatio})`);
  ok(!res.quietOverlap, `${label}: quiet note does not overlap gateway box`);
  return res;
};

for (const [w, h] of [[1280, 1024], [1440, 900], [1920, 1080], [1920, 1200], [2560, 1440], [720, 900], [390, 844], [1398, 2034], [1024, 720], [720, 1024]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`${base}?oncall=0&fleet=5`);
  await page.waitForFunction(() => window.ready, null, { timeout: 30000 });
  if (await page.evaluate(() => mode) !== 'party') await page.locator('#page button[data-mode="party"]').click();
  await waitSettled(page, 500);
  const r = await checkNoOverlap(page, `${w}x${h} Flow`);
  ok(await page.evaluate(() => mode === 'party') && await page.locator('#topo .kagentbox').count() === 2, w + 'x' + h + ': Simulated mode with two kagent instances');
  await checkRoutes(page, w + 'x' + h + ' Flow');
  await checkGatewayDetails(page, w + 'x' + h + ' Flow');
  if (w === 1440) ok(r.credKeys > 0, '1440x900: credential key markers drawn');
  if (w === 1440) {
    const kb = await page.locator('#topo .kagentbox').count();
    ok(kb >= 2, '1440x900: draws ' + kb + ' kagent instance boxes');
    await page.locator('[data-agf="egress-den"]').click();
    await waitSettled(page, 250);
    ok(new URL(page.url()).searchParams.get('agf') === 'egress-den', '1440x900: agent filter persists in URL (?agf=egress-den)');
    const faded = await page.locator('#topo .faded').count();
    ok(faded > 0, '1440x900: non-matching agent paths faded (' + faded + ' elements)');
    await page.locator('[data-agf-clear]').click();
    await waitSettled(page, 200);
    ok(!new URL(page.url()).searchParams.has('agf'), '1440x900: Clear all removes filter from URL');
  }
  if (w === 1440 || w === 390) {
    const simNav = await page.locator('#page nav.seg').boundingBox();
    await page.locator('#page button[data-mode="replay"]').click();
    await page.locator('#replaybar').waitFor({ timeout: 15000 });
    await waitSettled(page, 300);
    const repNav = await page.locator('#page nav.seg').boundingBox();
    ok(await page.locator('#embed').count() === 0 && await page.locator('#topo').isVisible(), `${w}x${h} Replay: uses v5 shell with #topo and #replaybar`);
    ok(Math.abs(simNav.y - repNav.y) < 4 && Math.abs(simNav.width - repNav.width) < 4, `${w}x${h} Replay: header layout matches Simulated`);
    await checkNoOverlap(page, `${w}x${h} Replay`);
    await checkRoutes(page, w + 'x' + h + ' Replay');
  }
  if (w === 1440 || w === 1024 || w === 390) await checkGatewayDetails(page, w + 'x' + h + ' details', true);
  ok(!errors.length, `${w}x${h}: no page errors`, errors.join('; '));
  await ctx.close();
}
await browser.close();
if (server) await new Promise(done => server.httpServer.close(done));
console.log(bad ? `${bad} FAILED` : 'ALL GWBOX CHECKS PASSED');
process.exit(bad ? 1 : 0);
