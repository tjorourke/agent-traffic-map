/* Exploded: the Topology's own boxes and lines lifted into three floors, in the same panel.
   Nothing is drawn twice. Every box, line, label and cross of the flat Topology has a second place on
   a floor (agents on top, agentgateway in the middle, destinations below), and the toggle moves each
   one between its two places. Drag the background to rotate and tilt, drag a floor to raise or lower it. */
const XP = { on: Q.get('view') === 'exploded', t: 0, yaw: -4, tilt: 30, lift: [230, 0, -230], raf: 0, items: null, dragged: false, focus: null, folds: new Map(), foldAgents: null };
const XP_HOME = { yaw: -4, tilt: 30, lift: [230, 0, -230] };
const XP_W = 1020, XP_CX = 597, XP_CY = 302, XP_LAYOUT_COS = Math.cos(30 * Math.PI / 180);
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
const XP_NS = 'http://www.w3.org/2000/svg';
const xpOwnText = el => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
let xpMeasureCtx = null, xpFont = 'Inter, system-ui, sans-serif';
function xpMeasure(text, size = 12, weight = 600) {
  if (!xpMeasureCtx) xpMeasureCtx = document.createElement('canvas').getContext('2d');
  xpMeasureCtx.font = weight + ' ' + size + 'px ' + xpFont;
  return Math.ceil(xpMeasureCtx.measureText(String(text)).width * 1.05 + 2);
}
/* Plane coordinates and offsets from the centre of a floor. */
function xpVec(u, v) {
  const a = XP.yaw * Math.PI / 180, b = XP.tilt * Math.PI / 180;
  return [u * Math.cos(a) - v * Math.sin(a), (u * Math.sin(a) + v * Math.cos(a)) * Math.cos(b)];
}
function xpExtent(w, h, home = false) {
  const a = (home ? XP_HOME.yaw : XP.yaw) * Math.PI / 180, b = (home ? XP_HOME.tilt : XP.tilt) * Math.PI / 180;
  return [Math.abs(Math.cos(a)) * w / 2 + Math.abs(Math.sin(a)) * h / (2 * Math.cos(b)),
    Math.abs(Math.sin(a)) * w / 2 + Math.abs(Math.cos(a)) * h / (2 * Math.cos(b))];
}
const xpBounds = () => ({ u0: Infinity, u1: -Infinity, v0: Infinity, v1: -Infinity });
function xpInclude(B, u, v, w = 0, h = 0, home = false) {
  const [eu, ev] = xpExtent(w, h, home);
  B.u0 = Math.min(B.u0, u - eu); B.u1 = Math.max(B.u1, u + eu);
  B.v0 = Math.min(B.v0, v - ev); B.v1 = Math.max(B.v1, v + ev);
}
const xpLift = (S, i) => XP.lift[i] + (S?.extra?.[i] || 0);

/* Clusters on the Agents floor fold into a count chip. With many agents they start folded. */
const XP_FOLD_FROM = 12;
const xpGroupKey = g => g.outside ? 'outside' : (g.el.dataset.instance || g.label);
function xpFolded(S, g) {
  if (!g || !S.groups.includes(g)) return false;
  if (XP.foldAgents !== S.agents.length) { XP.folds.clear(); XP.foldAgents = S.agents.length; }
  const k = xpGroupKey(g);
  return XP.folds.has(k) ? XP.folds.get(k) : S.agents.length >= XP_FOLD_FROM;
}
const xpHidden = o => XP.t > 0 && !!o.group && xpFolded(o.S, o.group);
function xpToggleFold(key) {
  const S = XP.items; if (!S) return;
  const g = S.groups.find(x => xpGroupKey(x) === key); if (!g) return;
  XP.folds.set(key, !xpFolded(S, g));
  xpLayout(S);
  xpApply(1);
}
function xpFocus(i) {
  XP.focus = i == null || XP.focus === i ? null : i;
  if (XP.t) xpApply(XP.t);
}

/* Read the flat drawing once: what each element is and where it sits. */
function xpScan() {
  const svg = document.getElementById('topo'); if (!svg) return null;
  xpFont = getComputedStyle(svg).fontFamily || xpFont;
  const S = { svg, agents: [], dests: [], gws: [], groups: [], lines: [], marks: [], pills: [], foot: svg.querySelector('#topofoot'), note: svg.querySelector('#lodnote'), floors: svg.querySelector('#xpfloors'), seen: new WeakSet(), extra: [0, 0, 0] };
  S.original = Object.fromEntries(['viewBox', 'width', 'height'].map(k => [k, svg.getAttribute(k)]));
  // Only the outer gateway is a gateway: its policy control opens the same details.
  for (const g of svg.querySelectorAll('g.gwbox, g[data-open^="gateway:"]')) {
    if (g.closest('#topofoot') || g.closest('.gwpolicy') || S.gws.some(b => b.g === g)) continue;
    const b = xpRect(g); if (!b) continue;
    const r = g.querySelector(':scope > rect'); if (!r) continue;
    const policy = g.querySelector(':scope > .gwpolicy > rect'), divider = g.querySelector(':scope > .gwdivider');
    S.gws.push({
      g, S, x: +r.getAttribute('x'), y: +r.getAttribute('y'), w: +r.getAttribute('width'), h: +r.getAttribute('height'), r,
      texts: [...g.querySelectorAll('text')].map(t => {
        let width = 0;
        try { width = t.getComputedTextLength(); } catch {}
        return { t, y: +t.getAttribute('y'), width: width || xpMeasure(xpOwnText(t), parseFloat(t.getAttribute('font-size')) || 12) };
      }),
      policy, divider,
      dividerAttrs: divider ? Object.fromEntries(['x1', 'x2', 'y1', 'y2'].map(k => [k, divider.getAttribute(k)])) : null
    });
  }
  for (const g of svg.querySelectorAll('g[data-open], g.nsnode')) {
    if (g.closest('#topofoot') || g.classList.contains('linepill') || g.classList.contains('openpill') || g.dataset.open?.startsWith('gateway:')) continue;
    const b = xpRect(g); if (!b) continue;
    ((g.dataset.open?.startsWith('agent:') || g.classList.contains('nsnode') || b.x < 300) ? S.agents : S.dests).push({ g, S, ...b, cx: b.x + b.w / 2, cy: b.y + b.h / 2 });
  }
  S.agents.sort((a, b) => a.cy - b.cy); S.dests.sort((a, b) => a.cy - b.cy);
  S.gws.sort((a, b) => a.y - b.y);
  for (const el of svg.querySelectorAll(':scope > .kagentbox, :scope > .outsidebox')) {
    const b = xpRect(el); if (!b) continue;
    const nodes = S.agents.filter(o => o.cy >= b.y && o.cy <= b.y + b.h);
    if (!nodes.length) continue;
    const texts = [...el.querySelectorAll(':scope > text')].slice(0, -1);
    const isClash = t => xpOwnText(t) === 'name clash' || xpOwnText(t) === 'shared issuer';
    const clash = xpOwnText(texts.find(isClash) || document.createElement('text'));
    const outside = el.classList.contains('outsidebox');
    const nodeId = nodes[0].g.dataset.open.slice(6);
    const nodeAgent = typeof A !== 'undefined' ? A[nodeId] : null;
    const label = outside ? 'External callers' : typeof instanceHeader === 'function'
      ? instanceHeader({ key: el.dataset.instance, issuer: nodeAgent?.issuer || '' }, clash).label
      : texts.filter(t => !isClash(t)).map(xpOwnText).join(' ');
    const g = { el, nodes, label, clash, outside, overlay: null };
    nodes.forEach(o => { o.group = g; });
    S.groups.push(g);
  }
  S.creds = [...svg.querySelectorAll(':scope > g.credkey')].map(el => ({ el, key: el.getAttribute('transform'), at: xpNum(el.getAttribute('transform') || '') }));
  S.notices = [...svg.querySelectorAll(':scope > #topoquiet, :scope > #topoidle')].map(el => {
    if (el.id === 'topoidle') {
      const x = +el.getAttribute('x'), y = +el.getAttribute('y'), w = xpMeasure(xpOwnText(el), 12, 400);
      return { el, x, y: y - 12, w, h: 16 };
    }
    const b = xpRect(el); return { el, x: b.x, y: b.y, w: b.w, h: b.h };
  });
  S.tips = [...svg.querySelectorAll(':scope > .gwpoltip')].map(el => ({ el, x: +el.getAttribute('x'), y: +el.getAttribute('y'), w: +el.getAttribute('width'), h: +el.getAttribute('height') }));
  xpCollect(S);
  xpCollectLanes(S);
  xpLayout(S);
  return S;
}

function xpWrap(text, max, size = 12) {
  const lines = []; let rest = String(text);
  while (rest && xpMeasure(rest, size) > max) {
    let cut = 1;
    while (cut < rest.length && xpMeasure(rest.slice(0, cut + 1), size) <= max) cut++;
    const part = rest.slice(0, cut), sep = Math.max(...['.', '-', '/', '_', ' '].map(c => part.lastIndexOf(c)));
    if (sep > 2 && cut < rest.length) cut = sep + 1;
    lines.push(rest.slice(0, cut)); rest = rest.slice(cut);
  }
  if (rest || !lines.length) lines.push(rest);
  return lines;
}
function xpHeader(g, width) {
  const avail = Math.max(80, width - 40);
  const lw = xpMeasure(g.label, 12, 600), bw = g.clash ? xpMeasure(g.clash, 10.5, 600) : 0;
  let lines;
  if (!g.clash || lw + bw + 14 <= avail) {
    if (lw <= avail) lines = [{ text: g.label, clash: g.clash }];
  }
  if (!lines) {
    lines = xpWrap(g.label, avail).map(text => ({ text, clash: '' }));
    if (g.clash) lines.push({ text: '', clash: g.clash });
  }
  const w = Math.max(...lines.map(l => (l.text ? xpMeasure(l.text, 12, 600) : 0) + (l.clash ? xpMeasure(l.clash, 10.5, 600) : 0) + (l.text && l.clash ? 14 : 0)));
  return { lines, w, h: lines.length * 16 };
}

/* Each instance gets its own region. Prefer regions side by side so every instance is visible together. */
function xpGroupedAgents(S) {
  const groups = S.groups, available = XP_W - 44;
  if (!groups.length || groups.reduce((n, g) => n + g.nodes.length, 0) !== S.agents.length) return false;
  const large = S.agents[0].h > 30;
  const scales = large ? [.88, .84, .80, .76, .72, .68, .64] : [.96, .92, .88, .84, .80, .74, .68];
  const candidates = [
    { bands: [groups.map(g => [g])], penalty: 0 },
    { bands: groups.map(g => [[g]]), penalty: (groups.length - 1) * 110 }
  ];
  if (groups.length > 2) {
    let largest = 0;
    groups.forEach((g, i) => { if (g.nodes.length > groups[largest].nodes.length) largest = i; });
    const stacks = [];
    if (largest) stacks.push(groups.slice(0, largest));
    stacks.push([groups[largest]]);
    if (largest < groups.length - 1) stacks.push(groups.slice(largest + 1));
    candidates.push({ bands: [stacks], penalty: 25 });
    for (const size of [2, 3, 4]) {
      const bands = [];
      for (let i = 0; i < groups.length; i += size) bands.push(groups.slice(i, i + size).map(g => [g]));
      candidates.push({ bands, penalty: (bands.length - 1) * 70 });
    }
  }
  let best = null;
  for (const c of candidates) {
    for (const k of scales) {
      const bands = []; let valid = true, totalH = 0;
      for (const stacks of c.bands) {
        const dims = (stack, cols) => {
          let width = 0, height = 0;
          const specs = stack.map(g => {
            const cc = Math.min(cols, g.nodes.length), rows = Math.ceil(g.nodes.length / cc);
            const cw = Math.max(...g.nodes.map(o => o.w)) * k, ch = Math.max(...g.nodes.map(o => o.h)) * k;
            const [eu, ev] = xpExtent(cw, ch, true);
            return { g, cc, rows, eu, ev };
          });
          for (const s of specs) {
            const headNeed = xpMeasure(s.g.label, 12, 600) + (s.g.clash ? xpMeasure(s.g.clash, 10.5, 600) + 14 : 0) + 44;
            width = Math.max(width, s.cc * (2 * s.eu + 12) - 12 + 32, Math.min(headNeed, 230), 150);
          }
          for (const s of specs) {
            s.header = xpHeader(s.g, width);
            s.he = xpExtent(s.header.w, s.header.h, true);
            s.height = 12 + 2 * s.he[1] + 14 + s.rows * (2 * s.ev + 14) - 14 + 14;
            height += s.height;
          }
          height += (stack.length - 1) * 14;
          return { width, height, specs };
        };
        const cols = stacks.map(() => 1);
        const info = () => stacks.map((s, i) => dims(s, cols[i]));
        let d = info();
        if (d.reduce((n, x) => n + x.width, 0) + (stacks.length - 1) * 16 > available) { valid = false; break; }
        for (;;) {
          let pick = -1, gain = 0;
          for (let i = 0; i < stacks.length; i++) {
            if (cols[i] >= Math.max(...stacks[i].map(g => g.nodes.length))) continue;
            const next = dims(stacks[i], cols[i] + 1);
            const width = d.reduce((n, x, j) => n + (j === i ? next.width : x.width), 0) + (stacks.length - 1) * 16;
            const improvement = d[i].height - next.height;
            if (width <= available && improvement > gain) { pick = i; gain = improvement; }
          }
          if (pick < 0) break;
          cols[pick]++; d = info();
        }
        // Use the remaining width of the plane, sharing it between the regions.
        const used = d.reduce((n, x) => n + x.width, 0), extra = Math.max(0, available - used - (stacks.length - 1) * 16);
        d.forEach((x, i) => {
          const width = x.width + extra * x.width / used;
          x.width = width;
          x.specs = dims(stacks[i], cols[i]).specs.map(s => {
            s.header = xpHeader(s.g, width); s.he = xpExtent(s.header.w, s.header.h, true);
            s.height = 12 + 2 * s.he[1] + 14 + s.rows * (2 * s.ev + 14) - 14 + 14;
            return s;
          });
          x.height = x.specs.reduce((n, s) => n + s.height, 0) + (x.specs.length - 1) * 14;
        });
        const height = Math.max(...d.map(x => x.height));
        bands.push({ d, height });
        totalH += height + 16;
      }
      if (!valid) continue;
      const score = totalH * XP_LAYOUT_COS + c.penalty + (scales[0] - k) * 850;
      if (!best || score < best.score) best = { bands, totalH: totalH - 16, k, score };
    }
  }
  if (!best) return false;
  let v = -best.totalH / 2;
  for (const band of best.bands) {
    const width = band.d.reduce((n, x) => n + x.width, 0) + (band.d.length - 1) * 16;
    let u = -width / 2;
    for (const stack of band.d) {
      let sv = v;
      stack.specs.forEach((s, si) => {
        const g = s.g, height = s.height + (si === stack.specs.length - 1 ? band.height - stack.height : 0);
        Object.assign(g, { u0: u, u1: u + stack.width, v0: sv, v1: sv + height, header: s.header });
        g.headerU = u + stack.width / 2;
        g.headerV = sv + 12 + s.he[1];
        s.g.nodes.forEach((o, i) => {
          const c = i % s.cc, r = Math.floor(i / s.cc);
          o.k = best.k; o.floor = 0;
          o.u = g.headerU + (c - (s.cc - 1) / 2) * (2 * s.eu + 12);
          o.v = g.headerV + s.he[1] + 14 + s.ev + r * (2 * s.ev + 14);
        });
        sv += height + 14;
      });
      u += stack.width + 16;
    }
    v += band.height + 16;
  }
  return true;
}

/* Folded clusters become chips. The groups are packed again, keeping each open cluster's own layout. */
function xpFoldLayout(S) {
  if (!S.groups.length) return;
  let any = false;
  for (const g of S.groups) {
    g.folded = xpFolded(S, g);
    if (!g.folded) continue;
    any = true;
    const n = g.nodes.length;
    const count = g.outside ? String(n) : n + (n === 1 ? ' agent' : ' agents');
    g.chipLabel = g.label + ' \u00b7 ' + count;
    const clashW = g.clash ? xpMeasure(g.clash, 11.5, 600) + 14 : 0;
    g.chipW = xpMeasure(g.chipLabel, 13, 600) + clashW + 30;
    g.chipH = 38;
  }
  if (!any) return;
  const items = S.groups.map(g => g.folded
    ? { g, w: g.chipW, h: g.chipH }
    : { g, w: g.u1 - g.u0, h: g.v1 - g.v0 });
  const avail = XP_W - 44, rows = [];
  let row = [], rw = 0;
  for (const it of items) {
    const add = (row.length ? 16 : 0) + it.w;
    if (row.length && rw + add > avail) { rows.push({ row, w: rw }); row = []; rw = 0; }
    rw += (row.length ? 16 : 0) + it.w;
    row.push(it);
  }
  if (row.length) rows.push({ row, w: rw });
  const rowH = r => Math.max(...r.row.map(i => i.h));
  const totalH = rows.reduce((n, r) => n + rowH(r), 0) + (rows.length - 1) * 16;
  let v = -totalH / 2;
  for (const r of rows) {
    const rh = rowH(r);
    let u = -r.w / 2;
    for (const it of r.row) {
      const g = it.g, top = v + (rh - it.h) / 2;
      if (g.folded) {
        g.u0 = u; g.u1 = u + it.w; g.v0 = top; g.v1 = top + it.h;
        g.chipU = (g.u0 + g.u1) / 2; g.chipV = (g.v0 + g.v1) / 2;
      } else {
        const du = u - g.u0, dv = top - g.v0;
        g.u0 += du; g.u1 += du; g.v0 += dv; g.v1 += dv;
        g.headerU += du; g.headerV += dv;
        for (const o of g.nodes) { o.u += du; o.v += dv; }
      }
      u += it.w + 16;
    }
    v += rh + 16;
  }
}

/* Where everything stands on its floor. Cards keep upright and are set out in rows. */
function xpLayout(S) {
  const rows = (list, floor) => {
    if (!list.length) return;
    const k = list[0].h > 30 ? (list.length > 8 ? .76 : .86) : .94;
    const cw = Math.max(...list.map(o => o.w)) * k, ch = Math.max(...list.map(o => o.h)) * k;
    const [eu, ev] = xpExtent(cw, ch, true), pu = 2 * eu + 16, pv = 2 * ev + 14;
    const maxCols = Math.max(1, Math.min(list.length, Math.floor((XP_W - 44 + 16) / pu)));
    const n = Math.ceil(list.length / maxCols), cols = Math.ceil(list.length / n);
    list.forEach((o, i) => {
      const c = i % cols, r = Math.floor(i / cols), actualRows = Math.ceil(list.length / cols);
      const inRow = r === actualRows - 1 ? list.length - r * cols : cols;
      o.k = k; o.floor = floor;
      o.u = (c - (inRow - 1) / 2) * pu;
      o.v = (r - (actualRows - 1) / 2) * pv;
    });
  };
  if (!xpGroupedAgents(S)) { S.groups = []; rows(S.agents, 0); }
  xpFoldLayout(S);
  rows(S.dests, 2);
  const n = Math.max(1, S.gws.length), gap = 26, W = Math.min(680, (XP_W - 200 - gap * (n - 1)) / n);
  S.gws.forEach((b, i) => {
    b.floor = 1; b.u = (i - (n - 1) / 2) * (W + gap); b.v = 0; b.W = W;
    b.H = Math.max(116, b.texts.length * 18 + 22);
    const textW = Math.max(80, ...b.texts.map(t => t.width));
    b.textW = Math.min(textW, W * .58);
    b.textScale = Math.min(1, b.textW / textW);
    b.split = b.textW + 32;
  });

  // Status labels have their own row, away from the gateway and its traffic.
  S.pillRows = [];
  let row = [], width = 0;
  for (const p of S.pills.filter(p => !p.open && p.el.isConnected)) {
    const text = p.el.querySelector('text');
    p.w = Math.max(+p.el.querySelector('rect').getAttribute('width'), text ? xpMeasure(xpOwnText(text), 10.5, 600) + 12 : 0);
    if (row.length && width + 10 + p.w > XP_W - 80) { S.pillRows.push(row); row = []; width = 0; }
    width += (row.length ? 10 : 0) + p.w; row.push(p);
  }
  if (row.length) S.pillRows.push(row);
}
const xpNodeAt = o => xpProject(o.u, o.v, xpLift(o.S, o.floor));
/* The gateway box as it stands when exploded, and where a lane crosses it. */
function xpBox(b) { const [x, y] = xpNodeAt(b); return { x0: x - b.W / 2, x1: x + b.W / 2, y0: y - b.H / 2, y1: y + b.H / 2, cx: x, cy: y }; }
function xpLaneX(b, lane) {
  const B = xpBox(b);
  const known = b.S.lanes?.get(b);
  let f;
  if (known && known.length) {
    let j = 0;
    known.forEach((v, i) => { if (Math.abs(v - lane) < Math.abs(known[j] - lane)) j = i; });
    f = known.length === 1 ? .5 : j / (known.length - 1);
  } else f = Math.max(0, Math.min(1, (lane - b.y - 105) / Math.max(1, b.h - 118)));
  const lo = B.x0 + b.split + 28, hi = B.x1 - 28;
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
function xpCollectLanes(S) {
  S.lanes = new Map(S.gws.map(b => [b, []]));
  for (const l of S.lines) {
    const P = l.flat.pts, c = l.flat.cmds.join('');
    let lane = null;
    if (P.some((p, i) => i && p[1] <= 50 && p[0] > 300 && p[0] < 900)) continue;
    if (P[0][0] < 300 && P.length >= 4) lane = P[3][1];
    else if (c === 'MLC') lane = P[0][1];
    if (lane == null) continue;
    const b = xpGwAt(S, lane);
    if (b && !S.lanes.get(b).includes(lane)) S.lanes.get(b).push(lane);
  }
  for (const list of S.lanes.values()) list.sort((a, b) => a - b);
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
function xpLine(S, q, el) {
  const P = q.pts, cmds = q.cmds.join(''), s = P[0], out = [];
  const down = (a, b) => { const c = Math.max(18, Math.abs(b[1] - a[1]) * .5); return [[a[0], a[1] + c], [b[0], b[1] - c], b]; };
  const fromAgent = () => { const o = (el?.dataset.a && S.agents.find(a => a.g.dataset.open === 'agent:' + el.dataset.a)) || xpHit(S.agents, s[1], 6); if (!o) return s; if (o.group?.folded) { const [cx, cy] = xpProject(o.group.chipU, o.group.chipV, xpLift(S, 0)); return [cx, cy + o.group.chipH / 2]; } const [x, y] = xpNodeAt(o); return [x + Math.max(-o.w * o.k * .4, Math.min(o.w * o.k * .4, (s[1] - o.cy) * 2.2)), y + o.h * o.k / 2]; };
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

/* Where a cross goes: on its rail, or on its lane inside the gateway box. */
function xpMarkAt(S, at) {
  if (at[1] <= 50) { const r = xpRail(S, xpKind(at[1])); return [r.x, r.mid]; }
  const b = xpGwAt(S, at[1]); if (!b) return at;
  return [xpLaneX(b, at[1]), xpBox(b).y1 - 14];
}

function xpGroupBounds(g) {
  const B = { u0: g.u0, u1: g.u1, v0: g.v0, v1: g.v1 };
  if (g.folded) return B;
  for (const o of g.nodes) xpInclude(B, o.u, o.v, o.w * o.k + 8, o.h * o.k + 8);
  xpInclude(B, g.headerU, g.headerV, g.header.w + 12, g.header.h + 6);
  return B;
}

/* Separate the floors by their actual contents, including the labels below each floor. */
function xpGeometry(S) {
  const bounds = [xpBounds(), xpBounds(), xpBounds()];
  const addScreen = (B, x, y) => {
    const a = XP.yaw * Math.PI / 180, c = Math.cos(XP.tilt * Math.PI / 180);
    xpInclude(B, x * Math.cos(a) + y / c * Math.sin(a), -x * Math.sin(a) + y / c * Math.cos(a));
  };
  for (const o of [...S.agents, ...S.dests]) if (!xpHidden(o)) xpInclude(bounds[o.floor], o.u, o.v, o.w * o.k, o.h * o.k);
  for (const g of S.groups) {
    const b = xpGroupBounds(g);
    xpInclude(bounds[0], b.u0, b.v0); xpInclude(bounds[0], b.u1, b.v1);
  }
  for (const b of S.gws) {
    xpInclude(bounds[1], b.u, b.v, b.W, b.H);
    const [x, y] = xpVec(b.u, b.v);
    for (const rx of [x - b.W / 2 - 66, x + b.W / 2 + 66]) {
      for (const ry of [y - b.H / 2, y + b.H / 2]) addScreen(bounds[1], rx, ry);
    }
  }

  const half = Math.max(XP_W / 2, ...bounds.filter(b => Number.isFinite(b.u0)).flatMap(b => [-b.u0 + 18, b.u1 + 18]));
  const floors = bounds.map(b => {
    if (!Number.isFinite(b.u0)) { b.u0 = -half; b.u1 = half; b.v0 = -50; b.v1 = 50; }
    const u0 = -half, u1 = half, v0 = b.v0 - 16, v1 = b.v1 + 16;
    const pts = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => xpVec(u, v));
    const top = Math.min(...pts.map(p => p[1])), bottom = Math.max(...pts.map(p => p[1]));
    const left = Math.min(...pts.map(p => p[0]));
    return { pts, top, bottom: bottom + 25, label: [Math.max(16 - XP_CX, left + 12), bottom + 18] };
  });
  S.extra = [0, 0, 0];
  const sin = Math.sin(XP.tilt * Math.PI / 180);
  const base = XP_HOME.lift.map(h => -h * sin);
  const gap = 38;
  const needTop = (base[0] + floors[0].bottom + gap) - (base[1] + floors[1].top);
  const needBottom = (base[1] + floors[1].bottom + gap) - (base[2] + floors[2].top);
  S.extra[0] = Math.max(0, needTop) / sin;
  S.extra[2] = -Math.max(0, needBottom) / sin;
  S.geometry = floors;

  const center = i => xpProject(0, 0, xpLift(S, i));
  S.pillPositions = new Map();
  // Status labels sit in a separate row above the planes, clear of cards and traffic.
  const c = center(0);
  let py = c[1] + floors[0].top - 18 - (S.pillRows.length - 1) * 25;
  for (const row of S.pillRows) {
    const width = row.reduce((n, p) => n + p.w, 0) + (row.length - 1) * 10;
    let x = c[0] - width / 2;
    for (const p of row) { S.pillPositions.set(p, [x + p.w / 2, py]); x += p.w + 10; }
    py += 25;
  }

  S.noticePositions = new Map();
  const notices = S.notices;
  if (notices.length) {
    let ny = center(2)[1] + floors[2].bottom + 12;
    for (const n of notices) {
      S.noticePositions.set(n, [XP_CX - n.w / 2, ny]);
      ny += n.h + 10;
    }
  }
}

function xpPillAt(S, p) {
  if (p.open) {
    const o = S.agents.find(a => a.g.dataset.open === 'agent:' + p.el.dataset.agentOpen) || xpHit(S.agents, p.at[1], 4);
    if (!o) return p.at;
    const [x, y] = xpNodeAt(o);
    return [x, y - o.h * o.k / 2 - 12];
  }
  return S.pillPositions?.get(p) || p.at;
}

function xpGroupRender(S, e, t) {
  S.groups.forEach((g, i) => {
    if (!t) {
      g.overlay?.remove(); g.overlay = null;
      g.el.classList.remove('xpgroup');
      return;
    }
    g.el.classList.add('xpgroup');
    if (!g.overlay) {
      g.overlay = document.createElementNS(XP_NS, 'g');
      g.overlay.setAttribute('class', 'xpinstance');
      g.el.appendChild(g.overlay);
    }
    const h = xpLift(S, 0), b = xpGroupBounds(g);
    const flat = xpRect(g.el);
    const key = esc(xpGroupKey(g));
    g.overlay.setAttribute('data-xpfold', xpGroupKey(g));
    g.overlay.setAttribute('role', 'button');
    g.overlay.setAttribute('tabindex', '0');
    g.overlay.setAttribute('aria-expanded', String(!g.folded));
    g.overlay.setAttribute('aria-label', (g.folded ? 'Show the agents in ' : 'Fold ') + g.label);
    if (g.folded) {
      const to = [[b.u0, b.v0], [b.u1, b.v0], [b.u1, b.v1], [b.u0, b.v1]].map(([u, v]) => xpProject(u, v, h));
      const from = [[flat.x, flat.y], [flat.x + flat.w, flat.y], [flat.x + flat.w, flat.y + flat.h], [flat.x, flat.y + flat.h]];
      const pts = to.map((p, j) => xpLerp(from[j], p, e));
      const [cx, cy] = xpProject(g.chipU, g.chipV, h);
      const lw = xpMeasure(g.chipLabel, 13, 600), cw = g.clash ? xpMeasure(g.clash, 11.5, 600) : 0;
      const total = lw + (cw ? cw + 14 : 0), left = cx - total / 2;
      const tint = i % 2 ? 'var(--blue)' : 'var(--accent)';
      const fill = g.outside ? 'var(--glass2)' : 'color-mix(in srgb,' + tint + ' 14%,var(--solid))';
      const stroke = g.outside ? 'var(--muted)' : 'color-mix(in srgb,' + tint + ' 65%,transparent)';
      g.overlay.setAttribute('style', 'opacity:' + Math.min(1, e * 1.5).toFixed(2));
      g.overlay.innerHTML = '<polygon class="xpchip" points="' + pts.map(p => p.map(v => v.toFixed(1)).join(',')).join(' ') + '" style="fill:' + fill + ';stroke:' + stroke + ';stroke-width:1.4;stroke-linejoin:round' + (g.outside ? ';stroke-dasharray:5 4' : '') + '"/>' +
        '<text x="' + left.toFixed(1) + '" y="' + (cy + 4.5).toFixed(1) + '" font-size="13" font-weight="600" style="fill:var(--ink)">' + esc(g.chipLabel) + '</text>' +
        (g.clash ? '<text class="xpclash" x="' + (left + lw + 14).toFixed(1) + '" y="' + (cy + 4.5).toFixed(1) + '" font-size="11.5" font-weight="600" style="fill:var(--amber)">' + esc(g.clash) + '</text>' : '');
      return;
    }
    const from = [[flat.x, flat.y], [flat.x + flat.w, flat.y], [flat.x + flat.w, flat.y + flat.h], [flat.x, flat.y + flat.h]];
    const to = [[b.u0, b.v0], [b.u1, b.v0], [b.u1, b.v1], [b.u0, b.v1]].map(([u, v]) => xpProject(u, v, h));
    const pts = to.map((p, j) => xpLerp(from[j], p, e));
    const end = xpProject(g.headerU, g.headerV, h);
    const [hx, hy] = xpLerp([flat.x + flat.w / 2, flat.y + 16], end, e);
    const left = hx - g.header.w / 2, right = hx + g.header.w / 2;
    let text = '';
    g.header.lines.forEach((l, j) => {
      const y = (hy - g.header.h / 2 + 12 + j * 16).toFixed(1);
      if (l.text && !l.clash) text += '<text x="' + hx.toFixed(1) + '" y="' + y + '" text-anchor="middle" font-size="12" font-weight="600" style="fill:var(--ink)">' + esc(l.text) + '</text>';
      else {
        if (l.text) text += '<text x="' + left.toFixed(1) + '" y="' + y + '" font-size="12" font-weight="600" style="fill:var(--ink)">' + esc(l.text) + '</text>';
        if (l.clash) text += '<text class="xpclash" x="' + (l.text ? right : hx).toFixed(1) + '" y="' + y + '" text-anchor="' + (l.text ? 'end' : 'middle') + '" font-size="10.5" font-weight="600" style="fill:var(--amber)">' + esc(l.clash) + '</text>';
      }
    });
    const tint = i % 2 ? 'var(--blue)' : 'var(--accent)';
    const fill = g.outside ? 'var(--glass2)' : 'color-mix(in srgb,' + tint + ' 11%,var(--solid))';
    const stroke = g.outside ? 'var(--muted)' : 'color-mix(in srgb,' + tint + ' 65%,transparent)';
    g.overlay.setAttribute('style', 'opacity:' + Math.min(1, e * 1.5).toFixed(2));
    g.overlay.innerHTML = '<polygon points="' + pts.map(p => p.map(v => v.toFixed(1)).join(',')).join(' ') + '" style="fill:' + fill + ';stroke:' + stroke + ';stroke-width:1.4;stroke-linejoin:round' + (g.outside ? ';stroke-dasharray:5 4' : '') + '"/>' +
      '<rect class="xpfoldhit" x="' + (left - 8).toFixed(1) + '" y="' + (hy - g.header.h / 2 - 6).toFixed(1) + '" width="' + (g.header.w + 16).toFixed(1) + '" height="' + (g.header.h + 12).toFixed(1) + '" fill="transparent"/>' + text;
  });
}

const xpAgentOf = (S, id) => S.agents.find(a => a.g.dataset.open === 'agent:' + id);
function xpLineAgent(S, l) {
  const P = l.flat.pts;
  if (l.el.dataset.a) { const o = xpAgentOf(S, l.el.dataset.a); if (o) return o; }
  return P[0][0] < 300 ? xpHit(S.agents, P[0][1], 6) : null;
}
/* Hide what belongs to the floors that are not zoomed, and the cards of folded clusters. */
function xpFocusHide(S, t) {
  const f = t && XP.focus != null ? XP.focus : null;
  const set = (el, hide) => { if (el) el.style.display = hide ? 'none' : ''; };
  for (const o of S.agents) set(o.g, (t && o.group?.folded) || (f != null && f !== 0));
  for (const o of S.dests) set(o.g, f != null && f !== 2);
  for (const b of S.gws) set(b.g, f != null && f !== 1);
  for (const g of S.groups) if (g.overlay) set(g.overlay, f != null && f !== 0);
  for (const fl of S.floors?.querySelectorAll('.xpfloor') || []) set(fl, f != null && +fl.dataset.floor !== f);
  for (const l of S.lines) {
    if (l.el.classList.contains('wide')) continue;
    const a = xpLineAgent(S, l);
    set(l.el, f != null);
  }
  for (const m of S.marks) set(m.el, f != null);
  for (const p of S.pills) {
    const a = p.open ? xpAgentOf(S, p.el.dataset.agentOpen) : null;
    set(p.el, f != null || !!(t && a?.group?.folded));
  }
  for (const c of S.creds) {
    const a = c.el.dataset.a ? xpAgentOf(S, c.el.dataset.a) : (c.at[0] < 300 ? xpHit(S.agents, c.at[1], 6) : null);
    set(c.el, f != null || !!(t && a?.group?.folded));
  }
  for (const tip of S.tips) set(tip.el, f != null && f !== 1);
  // The quiet and idle notices sit below the Destinations layer, so they are hidden while one layer is zoomed.
  for (const n of S.notices) set(n.el, f != null);
}

/* Size the drawing to the exploded contents, retaining the width used by the zoom controls. */
function xpViewport(S, e, t) {
  const svg = S.svg;
  if (!t) {
    for (const [k, v] of Object.entries(S.original)) { if (v == null) svg.removeAttribute(k); else svg.setAttribute(k, v); }
    if (S.savedStyle) { svg.style.width = ''; svg.style.height = ''; }
    S.savedStyle = null;
    if (typeof tzMount === 'function' && svg.isConnected) tzMount();
    return;
  }
  if (!S.savedStyle) S.savedStyle = { width: svg.style.width, height: svg.style.height };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const point = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  };
  const box = (x, y, w, h) => { point(x - w / 2, y - h / 2); point(x + w / 2, y + h / 2); };

  S.geometry.forEach((f, i) => {
    const c = xpProject(0, 0, xpLift(S, i));
    f.pts.forEach(p => point(c[0] + p[0], c[1] + p[1]));
    const labelW = xpMeasure(XP_FLOORS[i].toUpperCase(), 10.5, 700) + 12;
    point(c[0] + f.label[0], c[1] + f.label[1] - 12);
    point(c[0] + f.label[0] + labelW, c[1] + f.label[1] + 4);
  });
  for (const o of [...S.agents, ...S.dests]) if (!xpHidden(o)) box(...xpNodeAt(o), o.w * o.k, o.h * o.k);
  for (const b of S.gws) { const B = xpBox(b); box(B.cx, B.cy, b.W, b.H); }
  for (const [p, q] of S.pillPositions) box(q[0], q[1], p.w, 19);
  for (const p of S.pills.filter(p => p.open && p.el.isConnected)) box(...xpPillAt(S, p), p.w, 24);
  for (const [n, q] of S.noticePositions) { point(q[0], q[1]); point(q[0] + n.w, q[1] + n.h); }
  for (const l of S.lines) {
    if (!l.el.isConnected || l.el.classList.contains('wide')) continue;
    const pts = xpLine(S, l.flat, l.el);
    if (pts) pts.forEach(p => point(p[0], p[1]));
  }
  const original = xpNum(S.original.viewBox || '0 0 1194 704');
  const left = Math.min(0, minX - 12), right = Math.max(1194, maxX + 12);
  const top = minY - 14, bottom = maxY + 14;
  const target = [left, top, right - left, bottom - top];
  let v = original.map((n, i) => n + (target[i] - n) * e);
  const focus = t >= 1 && XP.focus != null ? S.geometry[XP.focus] : null;
  if (focus) {
    const c = xpProject(0, 0, xpLift(S, XP.focus));
    const xs = focus.pts.map(p => c[0] + p[0]), ys = focus.pts.map(p => c[1] + p[1]);
    const labelW = xpMeasure(XP_FLOORS[XP.focus].toUpperCase(), 10.5, 700) + 12;
    const x0 = Math.min(...xs, c[0] + focus.label[0]) - 12, x1 = Math.max(...xs, c[0] + focus.label[0] + labelW) + 12;
    const y0 = Math.min(...ys) - 12, y1 = Math.max(...ys, c[1] + focus.bottom) + 12;
    v = [x0, y0, x1 - x0, y1 - y0];
  }
  svg.setAttribute('viewBox', v.map(n => n.toFixed(1)).join(' '));
  svg.classList.toggle('xpfocus', !!focus);
  const narrow = typeof root !== 'undefined' && root.classList.contains('narrow');
  const sc = svg.closest('.toposcroll');
  if (narrow) {
    let z = (typeof TZ !== 'undefined' && TZ.z) ? TZ.z : (sc && typeof tzFit === 'function' ? tzFit(sc) : (parseFloat(svg.style.width) || 1194) / 1194);
    if (focus && sc) {
      // The zoomed floor fills the panel: as wide as the panel, or taller if that keeps its cards readable.
      const fit = typeof tzFit === 'function' ? tzFit(sc) : z;
      // Fit the floor to the panel width, then enlarge it until its cards or chips are readable.
      // A floor that becomes wider than the panel can be scrolled sideways.
      const cards = XP.focus === 0 ? S.agents.filter(o => !o.group?.folded) : XP.focus === 2 ? S.dests : [];
      const unit = cards.length ? Math.min(...cards.map(o => o.h * o.k)) : 38;
      const scale = fit * 1194 / v[2];
      // Compact live agent cards are short, so also size by their label text: keep the smallest label at least 12px tall.
      const texts = cards.map(o => o.g.querySelector('text')).filter(Boolean).map(t => t.getBoundingClientRect().height).filter(h => h > 0);
      const drawn = parseFloat(svg.style.width) || 0;
      const perUnit = drawn && v[2] ? drawn / v[2] : scale;
      const textUnit = texts.length ? Math.min(...texts) / perUnit : 0;
      const byText = textUnit > 0 ? 12.5 / textUnit : 0;
      const want = Math.min(Math.max(scale, 30 / unit, byText), scale * 6);
      z = want * v[2] / 1194;
    }
    svg.style.width = Math.round(1194 * z) + 'px';
    svg.style.height = Math.round(v[3] * 1194 / v[2] * z) + 'px';
    sc?.classList.toggle('xpzoomed', !!focus);
  } else if (focus && sc) {
    // On a wide screen the floor is drawn as large as the panel allows, keeping its proportions.
    const panelW = sc.clientWidth || 1000, panelH = Math.max(360, innerHeight - 190);
    const k = Math.min(panelW / v[2], panelH / v[3]) * 0.98;
    svg.style.width = Math.round(v[2] * k) + 'px';
    svg.style.height = Math.round(v[3] * k) + 'px';
    svg.style.margin = '0 auto';
    svg.setAttribute('width', v[2].toFixed(1));
    svg.setAttribute('height', v[3].toFixed(1));
    sc.classList.toggle('xpzoomed', true);
  } else {
    svg.style.margin = '';
    sc?.classList.remove('xpzoomed');
    svg.style.width = '100%';
    svg.style.height = 'auto';
    svg.setAttribute('width', v[2].toFixed(1));
    svg.setAttribute('height', v[3].toFixed(1));
  }
}

/* Put every element at its place for t between 0 (flat) and 1 (exploded). */
function xpApply(t) {
  const S = XP.items; if (!S || !S.svg.isConnected) return;
  const e = xpEase(t);
  S.svg.classList.toggle('xp', t > 0);
  S.svg.classList.toggle('xpfull', t >= 1);
  if (t) {
    if (S.pills.some(p => !p.open && p.el.isConnected && !(S.pillRows || []).some(r => r.includes(p)))) xpLayout(S);
    xpGeometry(S);
  }
  for (const o of [...S.agents, ...S.dests]) {
    o.g.style.display = xpHidden(o) ? 'none' : '';
    const [x, y] = xpLerp([o.cx, o.cy], xpNodeAt(o), e), k = 1 + (o.k - 1) * e;
    if (!t) o.g.removeAttribute('transform'); else o.g.setAttribute('transform', 'translate(' + x.toFixed(1) + ',' + y.toFixed(1) + ') scale(' + k.toFixed(3) + ') translate(' + (-o.cx) + ',' + (-o.cy) + ')');
  }
  for (const b of S.gws) {
    const B = xpBox(b), x = b.x + (B.x0 - b.x) * e, y = b.y + (B.y0 - b.y) * e, w = b.w + (b.W - b.w) * e, h = b.h + (b.H - b.h) * e;
    b.r.setAttribute('x', x.toFixed(1)); b.r.setAttribute('y', y.toFixed(1)); b.r.setAttribute('width', w.toFixed(1)); b.r.setAttribute('height', h.toFixed(1));
    let policyTransform = '';
    b.texts.forEach(({ t: el, y: ty }, i) => {
      const fx = b.x + b.w / 2;
      const tx = B.x0 + 16 + b.textW / 2;
      const step = 18, first = B.cy - (b.texts.length - 1) * step / 2 + 4;
      const tyy = first + i * step;
      if (!t) { el.removeAttribute('transform'); el.style.opacity = ''; return; }
      const px = fx + (tx - fx) * e, py = ty + (tyy - ty) * e, s = 1 + (b.textScale - 1) * e;
      const tr = 'translate(' + px.toFixed(1) + ',' + py.toFixed(1) + ') scale(' + s.toFixed(3) + ') translate(' + (-fx) + ',' + (-ty) + ')';
      el.setAttribute('transform', tr); el.style.opacity = '';
      if (el.closest('.gwpolicy')) policyTransform = tr;
    });
    if (b.policy) { if (t && policyTransform) b.policy.setAttribute('transform', policyTransform); else b.policy.removeAttribute('transform'); }
    if (b.divider) {
      const to = { x1: B.x0 + b.split, x2: B.x0 + b.split, y1: B.y0 + 12, y2: B.y1 - 12 };
      for (const k of ['x1', 'x2', 'y1', 'y2']) {
        if (!t) b.divider.setAttribute(k, b.dividerAttrs[k]);
        else b.divider.setAttribute(k, (+b.dividerAttrs[k] + (to[k] - +b.dividerAttrs[k]) * e).toFixed(1));
      }
    }
  }
  for (const l of S.lines) {
    if (!l.el.isConnected) continue;
    if (l.el.classList.contains('wide')) { l.el.style.display = t ? 'none' : ''; continue; }
    if (!t) { l.el.setAttribute('d', l.key); continue; }
    const x = xpLine(S, l.flat, l.el);
    if (!x || x.length !== l.flat.pts.length) continue;
    l.el.setAttribute('d', xpWrite(l.flat.cmds, l.flat.pts.map((p, i) => xpLerp(p, x[i], e))));
  }

  const overlaps = (a, b, pad = 3) => a.x0 < b.x1 + pad && a.x1 + pad > b.x0 && a.y0 < b.y1 + pad && a.y1 + pad > b.y0;
  const around = (p, r = 6) => ({ x0: p[0] - r, x1: p[0] + r, y0: p[1] - r, y1: p[1] + r });
  const placedMarks = [];
  for (const m of S.marks) {
    if (!m.el.isConnected) continue;
    if (!t) { m.el.removeAttribute('transform'); continue; }
    let p = xpMarkAt(S, m.at);
    if (m.at[1] > 50) {
      const b = xpGwAt(S, m.at[1]);
      if (b) {
        const B = xpBox(b), initial = p;
        const candidates = [];
        for (let yy = B.y1 - 14; yy >= B.y0 + 14; yy -= 15) {
          candidates.push([initial[0], yy]);
          for (let xx = B.x0 + b.split + 18; xx <= B.x1 - 14; xx += 15) candidates.push([xx, yy]);
        }
        p = candidates.find(q => !placedMarks.some(z => overlaps(around(q), around(z), 3))) || p;
      }
    }
    placedMarks.push(around(p));
    m.el.setAttribute('transform', 'translate(' + ((p[0] - m.at[0]) * e).toFixed(1) + ',' + ((p[1] - m.at[1]) * e).toFixed(1) + ')');
  }
  for (const p of S.pills) {
    if (!p.el.isConnected) continue;
    const q = xpPillAt(S, p);
    if (t) p.el.setAttribute('transform', 'translate(' + ((q[0] - p.at[0]) * e).toFixed(1) + ',' + ((q[1] - p.at[1]) * e).toFixed(1) + ')');
    else p.el.removeAttribute('transform');
  }

  // Credential markers follow the same routes in the exploded view.
  const placedCreds = [];
  for (const c of S.creds) {
    if (!t) { c.el.setAttribute('transform', c.key); continue; }
    const [cx, cy] = c.at;
    let p = [cx, cy];
    if (cx < 300) {
      const o = S.agents.find(a => a.g.dataset.open === 'agent:' + c.el.dataset.a) || xpHit(S.agents, cy, 6);
      if (o) { const [x, y] = xpNodeAt(o); p = [x, y + o.h * o.k / 2 + 9]; }
    } else {
      const b = xpGwAt(S, cy);
      if (b) p = [xpLaneX(b, cy), xpBox(b).y1 + 10];
    }
    const start = [...p];
    for (let j = 1; j < 12 && placedCreds.some(q => overlaps(around(p), around(q), 2)); j++) p = [start[0] + (j % 2 ? 1 : -1) * Math.ceil(j / 2) * 15, start[1]];
    placedCreds.push(around(p));
    const q = xpLerp([cx, cy], p, e);
    c.el.setAttribute('transform', 'translate(' + q[0].toFixed(1) + ',' + q[1].toFixed(1) + ')');
  }
  for (const n of S.notices) {
    if (!t) { n.el.removeAttribute('transform'); continue; }
    const q = S.noticePositions.get(n);
    n.el.setAttribute('transform', 'translate(' + ((q[0] - n.x) * e).toFixed(1) + ',' + ((q[1] - n.y) * e).toFixed(1) + ')');
  }
  for (const tip of S.tips) {
    if (!t) {
      tip.el.setAttribute('x', tip.x); tip.el.setAttribute('y', tip.y);
      continue;
    }
    const b = S.gws.find(g => g.g.dataset.open === 'gateway:' + tip.el.dataset.gwpoltip);
    if (!b) continue;
    const B = xpBox(b);
    const x = Math.max(8, Math.min(1186 - tip.w, B.x0));
    const y = B.y1 + 10;
    tip.el.setAttribute('x', (tip.x + (x - tip.x) * e).toFixed(1));
    tip.el.setAttribute('y', (tip.y + (y - tip.y) * e).toFixed(1));
  }

  if (S.foot) { S.foot.style.opacity = String(1 - e); S.foot.style.pointerEvents = t ? 'none' : ''; }
  if (S.note) S.note.style.opacity = String(1 - e);
  xpFloors(S, e, t);
  xpGroupRender(S, e, t);
  xpFocusHide(S, t);
  xpViewport(S, e, t);
  xpPaintBar();
  if (!t) S.extra = [0, 0, 0];
  if (typeof lodSample === 'function' && lodOn()) lodSample();
  // With motion off nothing else moves the travelling dots on to the lines' new shapes.
  if (manual || motion() === 'off') topoTick(now);
}
/* The three floors: each grows out of its column into a slab. */
function xpFloors(S, e, t) {
  if (!S.floors) return;
  if (!t) { S.floors.innerHTML = ''; return; }
  const cols = [[8, 222], [484, 704], [968, 1190]];
  const all = S.geometry.flatMap((f, i) => { const c = xpProject(0, 0, xpLift(S, i)); return [...f.pts.map(p => c[1] + p[1]), c[1] + f.bottom]; });
  const bgTop = Math.min(-100, ...all) - 200, bgBottom = Math.max(1000 + TOPO.GROW, ...all) + 500;
  S.floors.innerHTML = '<rect class="xpbg" x="-200" y="' + bgTop.toFixed(1) + '" width="1594" height="' + (bgBottom - bgTop).toFixed(1) + '" fill="transparent"/>' + [2, 1, 0].map(i => {
    const f = S.geometry[i], c = xpProject(0, 0, xpLift(S, i));
    const to = f.pts.map(p => [c[0] + p[0], c[1] + p[1]]);
    const from = [[cols[i][0], 58], [cols[i][1], 58], [cols[i][1], 632 + TOPO.GROW], [cols[i][0], 632 + TOPO.GROW]];
    const q = from.map((p, k) => xpLerp(p, to[k], e));
    const lab = xpLerp([cols[i][0] + 8, 52], [c[0] + f.label[0], c[1] + f.label[1]], e);
    return '<g class="xpfloor" data-floor="' + i + '" style="opacity:' + Math.min(1, e * 1.4).toFixed(2) + '"><polygon points="' + q.map(p => p.map(v => v.toFixed(1)).join(',')).join(' ') + '"/><text x="' + lab[0].toFixed(1) + '" y="' + lab[1].toFixed(1) + '">' + XP_FLOORS[i] + '</text></g>';
  }).join('');
}

function xpPaintBar() {
  const bar = document.getElementById('xpbar'); if (!bar) return;
  let b = bar.querySelector('[data-xpback]');
  if (!b) {
    b = document.createElement('button');
    b.type = 'button'; b.className = 'pill'; b.setAttribute('data-xpback', '');
    b.textContent = 'All layers';
    b.title = 'Show all three layers';
    bar.prepend(b);
  }
  b.hidden = !(XP.on && XP.focus != null);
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
function xpRefresh() { if (!XP.items || !XP.items.svg.isConnected) return; xpCollect(XP.items); xpCollectLanes(XP.items); if (XP.t) xpApply(XP.t); }
function setExploded(on, instant) {
  on = !!on;
  if (!XP.items || !XP.items.svg.isConnected) XP.items = xpScan();
  if (on === XP.on && XP.t === (on ? 1 : 0)) return;
  XP.on = on; if (!on) XP.focus = null; xpPaintToggle();
  if (on) document.querySelector('.toposcroll')?.scrollTo(0, 0);
  if (typeof writeEmbedURL === 'function') writeEmbedURL();
  cancelAnimationFrame(XP.raf);
  const from = XP.t, to = on ? 1 : 0, m = motion(), ms = instant || manual || m === 'off' ? 0 : m === 'reduced' ? 160 : 760;
  if (!ms || !XP.items) { XP.t = to; xpApply(to); return; }
  const t0 = performance.now();
  const step = now => { const u = Math.min(1, (now - t0) / ms); XP.t = from + (to - from) * u; xpApply(XP.t); if (u < 1) XP.raf = requestAnimationFrame(step); };
  XP.raf = requestAnimationFrame(step);
}
function xpReset() { XP.yaw = XP_HOME.yaw; XP.tilt = XP_HOME.tilt; XP.lift = [...XP_HOME.lift]; XP.focus = null; if (XP.t) xpApply(XP.t); }

/* Dragging: the background turns and tilts the view, a floor goes up or down. */
(function () {
  let drag = null;
  const scale = svg => { const m = svg.getScreenCTM(); return m ? [1 / m.a, 1 / m.d] : [1, 1]; };
  document.addEventListener('pointerdown', e => {
    if (!XP.on || XP.t < 1 || e.button > 0) return;
    const svg = e.target.closest?.('#topo'); if (!svg) return;
    // Touch hit-testing can report the background rect even when a floor polygon is drawn under the finger,
    // so read the floor from what is painted at the pointer instead of from the event target.
    const under = document.elementFromPoint(e.clientX, e.clientY) || e.target;
    const floor = under.closest('.xpfloor') || e.target.closest('.xpfloor');
    const bg = under.classList?.contains('xpbg') || under === svg || e.target.classList?.contains('xpbg') || e.target === svg;
    if (!floor && !bg) return;
    const fi = floor ? +floor.dataset.floor : (bg && XP.focus != null ? XP.focus : -1);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, floor: fi, yaw: XP.yaw, tilt: XP.tilt, lift: [...XP.lift], k: scale(svg), moved: false, svg };
    svg.setPointerCapture?.(e.pointerId);
    svg.classList.add('xpdrag');
    e.preventDefault();
  });
  document.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = (e.clientX - drag.x) * drag.k[0], dy = (e.clientY - drag.y) * drag.k[1];
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    if (drag.floor < 0) { XP.yaw = Math.max(-38, Math.min(38, drag.yaw + dx * .12)); XP.tilt = Math.max(16, Math.min(60, drag.tilt - dy * .14)); }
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
    const tap = !drag.moved && drag.floor >= 0 && e.type === 'pointerup';
    const floor = drag.floor;
    XP.dragged = drag.moved; drag = null;
    setTimeout(() => { XP.dragged = false; }, 0);
    // A tap on a floor zooms into it, and a tap on the zoomed floor shows all three again.
    if (tap && XP.on && XP.t >= 1) { XP.floorTap = true; xpFocus(floor); setTimeout(() => { XP.floorTap = false; }, 400); }
  };
  document.addEventListener('pointerup', end); document.addEventListener('pointercancel', end);
  // A drag is not a click on empty space, so it must not clear the selection.
  // The click that follows a tap on a floor only zooms; it must not also open what lies under the finger.
  document.addEventListener('click', e => { if (XP.dragged || XP.floorTap) { XP.floorTap = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  document.addEventListener('click', e => {
    const b = e.target.closest?.('[data-topoview]'); if (b) { e.stopPropagation(); return setExploded(b.dataset.topoview === 'exploded'); }
    if (e.target.closest?.('[data-xpreset]')) { e.stopPropagation(); xpReset(); }
    if (e.target.closest?.('[data-xpback]')) { e.stopPropagation(); XP.focus = null; if (XP.t) xpApply(XP.t); return; }
    const fold = e.target.closest?.('[data-xpfold]');
    if (fold && XP.on && XP.t >= 1 && (fold.querySelector('.xpchip') || e.target.closest('.xpfoldhit') || e.target.tagName === 'text' || e.target.tagName === 'tspan')) {
      e.stopPropagation(); e.preventDefault();
      xpToggleFold(fold.closest('[data-xpfold]').getAttribute('data-xpfold'));
    }
  }, true);
  document.addEventListener('keydown', e => {
    if (!XP.on || XP.t < 1 || (e.key !== 'Enter' && e.key !== ' ')) return;
    const fold = e.target.closest?.('[data-xpfold]'); if (!fold) return;
    e.preventDefault(); e.stopPropagation();
    xpToggleFold(fold.getAttribute('data-xpfold'));
  }, true);
  document.addEventListener('keydown', e => {
    if (!XP.on || e.key !== 'Escape' || e.defaultPrevented) return;
    if (stack.length || sheet || palette || CTX || picked || embedOn() || e.target.matches?.('input,select,textarea')) return;
    if (document.getElementById('helppanel') || !document.getElementById('fx')?.hidden) return;
    e.preventDefault(); e.stopImmediatePropagation(); setExploded(false);
  }, true);
})();
