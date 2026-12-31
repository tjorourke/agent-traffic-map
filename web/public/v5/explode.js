/* Exploded: the Topology's own boxes and lines lifted into three floors, in the same panel.
   Nothing is drawn twice. Every box, line, label and cross of the flat Topology has a second place on
   a floor (agents on top, agentgateway in the middle, destinations below), and the toggle moves each
   one between its two places. Drag the background to rotate and tilt, drag a floor to raise or lower it. */
const XP = { on: Q.get('view') === 'exploded', t: 0, yaw: -10, tilt: 56, lift: [230, 0, -230], raf: 0, items: null, dragged: false };
const XP_HOME = { yaw: -10, tilt: 56, lift: [230, 0, -230] };
const XP_W = 1020, XP_CX = 597, XP_CY = 302, XP_LAYOUT_COS = Math.cos(56 * Math.PI / 180);
const XP_FLOORS = ['Agents', 'agentgateway', 'Destinations'];
const topoToggle = () => `<div class="seg mini topoview" role="group" aria-label="Topology view">${[['flow', 'Flow', 'The flat map: agents, agentgateway, destinations'], ['exploded', 'Exploded', 'The same map as three floors. Esc comes back']].map(([k, n, tip]) => `<button type="button" data-topoview="${k}" class="${(k === 'exploded') === XP.on ? 'on' : ''}" aria-pressed="${(k === 'exploded') === XP.on}" title="${tip}">${k === 'exploded' ? ic('layers') : ic('link')}${n}</button>`).join('')}</div>`;

const xpNum = s => (s.match(/-?\d+(\.\d+)?/g) || []).map(Number);
/* A path made of M, C and L with absolute numbers: its points in order, and the shape of its commands. */
function xpParse(d) {
  if (/[a-zHhVvSsQqTtAaZz]/.test(d.replace(/e-?\d/g, ''))) return null;
  const cmds = [], pts = [];
  for (const m of d.matchAll(/([MCL])([^MCL]*)/g)) { const n = xpNum(m[2]); cmds.push(m[1]); for (let i = 0; i + 1 < n.length; i += 2) pts.push([n[i], n[i + 1]]); }
  return cmds.join('') && pts.length ? { cmds, pts } : null;
}
function xpWrite(cmds, pts) {
  let i = 0, d = '';
  const p = () => { const q = pts[i++]; return q[0].toFixed(1) + ',' + q[1].toFixed(1); };
  for (const c of cmds) d += c === 'C' ? `C${p()} ${p()} ${p()}` : c + p();
  return d;
}
const xpLerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const xpEase = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
/* A point on a floor (u across, v towards the viewer, h up) as it lands on the canvas. */
function xpProject(u, v, h) {
  const a = XP.yaw * Math.PI / 180, b = XP.tilt * Math.PI / 180;
  return [XP_CX + u * Math.cos(a) - v * Math.sin(a), XP_CY + TOPO.GROW / 2 + (u * Math.sin(a) + v * Math.cos(a)) * Math.cos(b) - h * Math.sin(b)];
}
const xpRect = g => { const r = g.querySelector('rect'); return r ? { x: +r.getAttribute('x'), y: +r.getAttribute('y'), w: +r.getAttribute('width'), h: +r.getAttribute('height'), r } : null; };

/* Read the flat drawing once: what each element is and where it sits. */
function xpScan() {
  const svg = document.getElementById('topo'); if (!svg) return null;
  const S = { svg, agents: [], dests: [], gws: [], lines: [], marks: [], pills: [], foot: svg.querySelector('#topofoot'), note: svg.querySelector('#lodnote'), floors: svg.querySelector('#xpfloors'), seen: new WeakSet() };
  for (const g of svg.querySelectorAll('g[data-open^="gateway:"]')) { const b = xpRect(g); if (b && !g.closest('#topofoot')) S.gws.push({ g, ...b, texts: [...g.querySelectorAll('text')].map(t => ({ t, y: +t.getAttribute('y') })) }); }
  for (const g of svg.querySelectorAll('g[data-open], g.nsnode')) {
    if (g.closest('#topofoot') || g.classList.contains('linepill') || g.classList.contains('openpill') || g.dataset.open?.startsWith('gateway:')) continue;
    const b = xpRect(g); if (!b) continue;
    (b.x < 300 ? S.agents : S.dests).push({ g, ...b, cx: b.x + b.w / 2, cy: b.y + b.h / 2 });
  }
  S.agents.sort((a, b) => a.cy - b.cy); S.dests.sort((a, b) => a.cy - b.cy);
  S.gws.sort((a, b) => a.y - b.y);
  xpLayout(S);
  xpCollect(S);
  return S;
}
/* Where everything stands on its floor. Cards keep upright and are set out in rows. */
function xpLayout(S) {
  const rows = (list, floor) => {
    if (!list.length) return 80;
    const k = list.length >= 6 && list[0].h > 30 ? .74 : list[0].h > 30 ? .86 : .94, w = list[0].w * k, h = Math.max(...list.map(o => o.h)) * k;
    const cols = Math.max(1, Math.min(list.length, Math.floor((XP_W - 30) / (w + 14)))), n = Math.ceil(list.length / cols);
    const pu = Math.min(w + 40, (XP_W - 30) / cols), pv = (h + 11) / XP_LAYOUT_COS;
    list.forEach((o, i) => { const c = i % cols, r = Math.floor(i / cols), inRow = r === n - 1 ? list.length - r * cols : cols; o.k = k; o.floor = floor; o.u = (c - (inRow - 1) / 2) * pu; o.v = (r - (n - 1) / 2) * pv; });
    return n * pv + 26 / XP_LAYOUT_COS;
  };
  S.depth = [rows(S.agents, 0), 0, rows(S.dests, 2)];
  const n = Math.max(1, S.gws.length), gap = 26, W = Math.min(660, (XP_W - 60 - gap * (n - 1)) / n);
  S.gws.forEach((b, i) => { b.floor = 1; b.u = (i - (n - 1) / 2) * (W + gap); b.v = 0; b.W = W; b.H = 104; });
  S.depth[1] = 150 / XP_LAYOUT_COS;
}
const xpNodeAt = o => xpProject(o.u, o.v, XP.lift[o.floor]);
/* The gateway box as it stands when exploded, and where a lane crosses it. */
function xpBox(b) { const [x, y] = xpNodeAt(b); return { x0: x - b.W / 2, x1: x + b.W / 2, y0: y - b.H / 2, y1: y + b.H / 2, cx: x, cy: y }; }
function xpLaneX(b, lane) {
  const B = xpBox(b), f = Math.max(0, Math.min(1, (lane - b.y - 70) / Math.max(1, b.h - 140)));
  const lo = b.W >= 560 ? B.x0 + 268 : B.x0 + b.W * .43, hi = b.W >= 560 ? B.x1 - 262 : B.x0 + b.W * .57;
  return lo + (hi - lo) * f;
}
function xpCollect(S) {
  const svg = S.svg;
  for (const p of svg.querySelectorAll('path.ln, path.trunk, path.lnhit')) {
    if (S.seen.has(p)) continue; S.seen.add(p);
    const q = xpParse(p.getAttribute('d') || ''); if (!q) continue;
    S.lines.push({ el: p, flat: q, key: p.getAttribute('d') });
  }
  for (const p of svg.querySelectorAll('path.end, #lodsel path:not(.ln):not(.lnhit)')) {
    if (S.seen.has(p)) continue; S.seen.add(p);
    const n = xpNum(p.getAttribute('d') || ''); if (n.length < 4) continue;
    S.marks.push({ el: p, at: [n[0] + n[2] / 2, n[1] + n[3] / 2] });
  }
  for (const g of svg.querySelectorAll('g.linepill, g.openpill')) {
    if (S.seen.has(g)) continue; S.seen.add(g);
    const b = xpRect(g); if (b) S.pills.push({ el: g, at: [b.x + b.w / 2, b.y + b.h / 2], w: b.w, open: g.classList.contains('openpill') });
  }
}
/* The node a line starts or ends on, found by where the line touches the column. */
const xpHit = (list, y, pad) => list.find(o => Math.abs(y - o.cy) <= o.h / 2 + pad) || list.reduce((a, b) => !a || Math.abs(b.cy - y) < Math.abs(a.cy - y) ? b : a, null);
const xpGwAt = (S, y) => S.gws.find(b => y >= b.y - 2 && y <= b.y + b.h + 2) || S.gws[0];
/* The rails that carry a line round the gateway: bypass on the left, direct egress on the right. */
function xpRail(S, kind) {
  const boxes = S.gws.map(xpBox), left = Math.min(...boxes.map(b => b.x0), XP_CX - 200), right = Math.max(...boxes.map(b => b.x1), XP_CX + 200);
  const top = Math.min(...boxes.map(b => b.y0), XP_CY + TOPO.GROW / 2 - 50), bottom = Math.max(...boxes.map(b => b.y1), XP_CY + TOPO.GROW / 2 + 50);
  return { x: kind === 'bypass' ? left - 58 : right + 58, y0: top + 4, y1: bottom - 4, mid: (top + bottom) / 2 };
}
const xpKind = y => y < 34 ? 'egress' : 'bypass';
/* The exploded shape of one flat line, with the same commands so the two can be blended point by point. */
function xpLine(S, q) {
  const P = q.pts, cmds = q.cmds.join(''), s = P[0], out = [];
  const down = (a, b) => { const c = Math.max(18, Math.abs(b[1] - a[1]) * .5); return [[a[0], a[1] + c], [b[0], b[1] - c], b]; };
  const fromAgent = () => { const o = xpHit(S.agents, s[1], 6); if (!o) return s; const [x, y] = xpNodeAt(o); return [x + Math.max(-o.w * o.k * .4, Math.min(o.w * o.k * .4, (s[1] - o.cy) * 2.2)), y + o.h * o.k / 2]; };
  const toDest = e => { const o = xpHit(S.dests, e[1], 22); if (!o) return e; const [x, y] = xpNodeAt(o); return [x + Math.max(-o.w * o.k * .35, Math.min(o.w * o.k * .35, (e[1] - o.cy) * 1.2)), y - o.h * o.k / 2]; };
  const over = P.some((p, i) => i && p[1] <= 50 && p[0] > 300 && p[0] < 900);
  if (over && (cmds === 'MCLC' || cmds === 'MCL')) {
    const r = xpRail(S, xpKind(P[3][1])), a = fromAgent(), r0 = [r.x, r.y0];
    out.push(a, ...down(a, r0));
    if (cmds === 'MCL') out.push([r.x, r.mid - 6]);
    else { const r1 = [r.x, r.y1], e = toDest(P[P.length - 1]); out.push(r1, ...down(r1, e)); }
    return out;
  }
  if (s[0] < 300) {
    const lane = P[3][1], b = xpGwAt(S, lane), B = xpBox(b), x = xpLaneX(b, lane), a = fromAgent(), e0 = [x, B.y0];
    out.push(a, ...down(a, e0));
    if (cmds === 'MC') return out;
    if (cmds === 'MCL') { out.push([x, B.y1 - 18]); return out; }
    if (cmds === 'MCLC') { const e1 = [x, B.y1], e = toDest(P[P.length - 1]); out.push(e1, ...down(e1, e)); return out; }
    return null;
  }
  if (cmds === 'MLC') { const lane = s[1], b = xpGwAt(S, lane), B = xpBox(b), x = xpLaneX(b, lane), e1 = [x, B.y1], e = toDest(P[P.length - 1]); out.push([x, B.y0], e1, ...down(e1, e)); return out; }
  return null;
}
/* Where a cross or a label goes: on its rail, or on its lane inside the gateway box. */
function xpMarkAt(S, at) {
  if (at[1] <= 50) { const r = xpRail(S, xpKind(at[1])); return [r.x, r.mid]; }
  const b = xpGwAt(S, at[1]); return [xpLaneX(b, at[1]), xpBox(b).y1 - 12];
}
function xpPillAt(S, p, i) {
  if (p.open) { const o = xpHit(S.agents, p.at[1], 4); if (!o) return p.at; const [x, y] = xpNodeAt(o); return [x + o.w * o.k / 2 + p.w / 2 + 4, y]; }
  if (p.at[1] <= 50) { const kind = xpKind(p.at[1]), r = xpRail(S, kind), x = kind === 'bypass' ? Math.max(p.w / 2 + 6, r.x - p.w / 2 + 16) : Math.min(1188 - p.w / 2, r.x + p.w / 2 - 16); return [x, r.mid + (kind === 'bypass' ? -24 : 24)]; }
  const b = xpGwAt(S, p.at[1]); return [xpLaneX(b, p.at[1]), xpBox(b).cy + ((i % 3) - 1) * 21];
}

/* Put every element at its place for t between 0 (flat) and 1 (exploded). */
function xpApply(t) {
  const S = XP.items; if (!S || !S.svg.isConnected) return;
  const e = xpEase(t);
  S.svg.classList.toggle('xp', t > 0);
  S.svg.classList.toggle('xpfull', t >= 1);
  for (const o of [...S.agents, ...S.dests]) {
    const [x, y] = xpLerp([o.cx, o.cy], xpNodeAt(o), e), k = 1 + (o.k - 1) * e;
    if (!t) o.g.removeAttribute('transform'); else o.g.setAttribute('transform', `translate(${x.toFixed(1)},${y.toFixed(1)}) scale(${k.toFixed(3)}) translate(${-o.cx},${-o.cy})`);
  }
  for (const b of S.gws) {
    const B = xpBox(b), x = b.x + (B.x0 - b.x) * e, y = b.y + (B.y0 - b.y) * e, w = b.w + (b.W - b.w) * e, h = b.h + (b.H - b.h) * e;
    b.r.setAttribute('x', x.toFixed(1)); b.r.setAttribute('y', y.toFixed(1)); b.r.setAttribute('width', w.toFixed(1)); b.r.setAttribute('height', h.toFixed(1));
    const wide = b.W >= 560;
    for (const { t: el, y: ty } of b.texts) {
      const top = ty < b.y + 70, fx = b.x + b.w / 2;
      const tx = wide ? (top ? B.x0 + 134 : B.x1 - 132) : B.cx, tyy = top ? B.y0 + (ty - b.y) - 4 : B.y1 - (b.y + b.h - ty) + 6;
      if (!t) { el.removeAttribute('transform'); el.style.opacity = ''; }
      else { el.setAttribute('transform', `translate(${((tx - fx) * e).toFixed(1)},${((tyy - ty) * e).toFixed(1)})`); el.style.opacity = !wide && !top ? String(1 - e) : ''; }
    }
  }
  for (const l of S.lines) {
    if (!l.el.isConnected) continue;
    if (l.el.classList.contains('wide')) { l.el.style.display = t ? 'none' : ''; continue; }
    if (!t) { l.el.setAttribute('d', l.key); continue; }
    const x = xpLine(S, l.flat);
    if (!x || x.length !== l.flat.pts.length) continue;
    l.el.setAttribute('d', xpWrite(l.flat.cmds, l.flat.pts.map((p, i) => xpLerp(p, x[i], e))));
  }
  for (const m of S.marks) { if (!m.el.isConnected) continue; const p = xpMarkAt(S, m.at); t ? m.el.setAttribute('transform', `translate(${((p[0] - m.at[0]) * e).toFixed(1)},${((p[1] - m.at[1]) * e).toFixed(1)})`) : m.el.removeAttribute('transform'); }
  const lanes = S.pills.filter(p => !p.open && p.at[1] > 50).sort((a, b) => a.at[1] - b.at[1]);
  for (const p of S.pills) { if (!p.el.isConnected) continue; const q = xpPillAt(S, p, lanes.indexOf(p)); t ? p.el.setAttribute('transform', `translate(${((q[0] - p.at[0]) * e).toFixed(1)},${((q[1] - p.at[1]) * e).toFixed(1)})`) : p.el.removeAttribute('transform'); }
  if (S.foot) { S.foot.style.opacity = String(1 - e); S.foot.style.pointerEvents = t ? 'none' : ''; }
  if (S.note) S.note.style.opacity = String(1 - e);
  xpFloors(S, e, t);
  if (typeof lodSample === 'function' && lodOn()) lodSample();
  // With motion off nothing else moves the travelling dots on to the lines' new shapes.
  if (manual || motion() === 'off') topoTick(now);
}
/* The three floors: each grows out of its column into a slab. */
function xpFloors(S, e, t) {
  if (!S.floors) return;
  if (!t) { S.floors.innerHTML = ''; return; }
  const cols = [[8, 222], [484, 704], [968, 1190]];
  S.floors.innerHTML = `<rect class="xpbg" x="0" y="0" width="1194" height="${704 + TOPO.GROW}" fill="transparent"/>` + [2, 1, 0].map(i => {
    const d = S.depth[i] / 2, w = XP_W / 2, h = XP.lift[i];
    const to = [[-w, -d], [w, -d], [w, d], [-w, d]].map(([u, v]) => xpProject(u, v, h)), from = [[cols[i][0], 58], [cols[i][1], 58], [cols[i][1], 632 + TOPO.GROW], [cols[i][0], 632 + TOPO.GROW]];
    const q = from.map((p, k) => xpLerp(p, to[k], e)), lab = xpLerp([cols[i][0] + 8, 52], [to[3][0] + 6, to[3][1] + 17], e);
    return `<g class="xpfloor" data-floor="${i}" style="opacity:${Math.min(1, e * 1.4).toFixed(2)}"><polygon points="${q.map(p => p.map(v => v.toFixed(1)).join(',')).join(' ')}"/><text x="${lab[0].toFixed(1)}" y="${lab[1].toFixed(1)}">${XP_FLOORS[i]}</text></g>`;
  }).join('');
}

function xpPaintToggle() {
  document.querySelectorAll('[data-topoview]').forEach(b => { const on = (b.dataset.topoview === 'exploded') === XP.on; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  const bar = document.getElementById('xpbar'); if (bar) bar.hidden = !XP.on;
  document.querySelector('.topo')?.classList.toggle('exploded', XP.on);
}
/* Called after the page is drawn: the flat drawing is read, and the floors are put back if they were up. */
function xpMount() {
  cancelAnimationFrame(XP.raf);
  XP.items = xpScan();
  XP.t = XP.on ? 1 : 0;
  if (XP.on) xpApply(1);
  xpPaintToggle();
}
/* Lines drawn after the scan (a selection in the grouped view) are picked up and placed. */
function xpRefresh() { if (!XP.items || !XP.items.svg.isConnected) return; xpCollect(XP.items); if (XP.t) xpApply(XP.t); }
function setExploded(on, instant) {
  on = !!on;
  if (!XP.items || !XP.items.svg.isConnected) XP.items = xpScan();
  if (on === XP.on && XP.t === (on ? 1 : 0)) return;
  XP.on = on; xpPaintToggle();
  if (on) document.querySelector('.toposcroll')?.scrollTo(0, 0);
  if (typeof writeEmbedURL === 'function') writeEmbedURL();
  cancelAnimationFrame(XP.raf);
  const from = XP.t, to = on ? 1 : 0, m = motion(), ms = instant || manual || m === 'off' ? 0 : m === 'reduced' ? 160 : 760;
  if (!ms || !XP.items) { XP.t = to; xpApply(to); return; }
  const t0 = performance.now();
  const step = now => { const u = Math.min(1, (now - t0) / ms); XP.t = from + (to - from) * u; xpApply(XP.t); if (u < 1) XP.raf = requestAnimationFrame(step); };
  XP.raf = requestAnimationFrame(step);
}
function xpReset() { XP.yaw = XP_HOME.yaw; XP.tilt = XP_HOME.tilt; XP.lift = [...XP_HOME.lift]; if (XP.t) xpApply(XP.t); }

/* Dragging: the background turns and tilts the view, a floor goes up or down. */
(function () {
  let drag = null;
  const scale = svg => { const m = svg.getScreenCTM(); return m ? [1 / m.a, 1 / m.d] : [1, 1]; };
  document.addEventListener('pointerdown', e => {
    if (!XP.on || XP.t < 1 || e.button > 0) return;
    const svg = e.target.closest?.('#topo'); if (!svg) return;
    const floor = e.target.closest('.xpfloor'), bg = e.target.classList?.contains('xpbg') || e.target === svg;
    if (!floor && !bg) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, floor: floor ? +floor.dataset.floor : -1, yaw: XP.yaw, tilt: XP.tilt, lift: [...XP.lift], k: scale(svg), moved: false, svg };
    svg.setPointerCapture?.(e.pointerId);
    svg.classList.add('xpdrag');
    e.preventDefault();
  });
  document.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = (e.clientX - drag.x) * drag.k[0], dy = (e.clientY - drag.y) * drag.k[1];
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    if (drag.floor < 0) { XP.yaw = Math.max(-38, Math.min(38, drag.yaw + dx * .12)); XP.tilt = Math.max(30, Math.min(68, drag.tilt - dy * .14)); }
    else {
      // A floor keeps its place in the stack: it stops a little short of its neighbours.
      const i = drag.floor, h = drag.lift[i] - dy / Math.sin(XP.tilt * Math.PI / 180), gap = 120;
      XP.lift[i] = Math.max(i < 2 ? XP.lift[i + 1] + gap : -520, Math.min(i > 0 ? XP.lift[i - 1] - gap : 520, h));
    }
    xpApply(1);
  });
  const end = e => {
    if (!drag || (e.pointerId !== undefined && e.pointerId !== drag.id)) return;
    drag.svg.classList.remove('xpdrag');
    XP.dragged = drag.moved; drag = null;
    setTimeout(() => { XP.dragged = false; }, 0);
  };
  document.addEventListener('pointerup', end); document.addEventListener('pointercancel', end);
  // A drag is not a click on empty space, so it must not clear the selection.
  document.addEventListener('click', e => { if (XP.dragged) { e.stopPropagation(); e.preventDefault(); } }, true);
  document.addEventListener('click', e => {
    const b = e.target.closest?.('[data-topoview]'); if (b) { e.stopPropagation(); return setExploded(b.dataset.topoview === 'exploded'); }
    if (e.target.closest?.('[data-xpreset]')) { e.stopPropagation(); xpReset(); }
  }, true);
  document.addEventListener('keydown', e => {
    if (!XP.on || e.key !== 'Escape' || e.defaultPrevented) return;
    if (stack.length || sheet || palette || CTX || picked || embedOn() || e.target.matches?.('input,select,textarea')) return;
    if (document.getElementById('helppanel') || !document.getElementById('fx')?.hidden) return;
    e.preventDefault(); e.stopImmediatePropagation(); setExploded(false);
  }, true);
})();
