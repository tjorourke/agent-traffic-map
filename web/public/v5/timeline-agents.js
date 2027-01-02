/* Links between the activity timeline and the agents. */
const TLA = { open:false, limit:0, focus:null, focusTimer:0, pop:null };
let tlaSourceCache = null, tlaDataCache = null;

function tlaPhone() { return innerWidth <= 600; }
function tlaList() { return (typeof BASE !== 'undefined' && BASE && BASE.agents) || AGENTS || []; }
function tlaIndex() {
  const map = new Map(), agents = new Map();
  for (const a of tlaList()) {
    agents.set(a.id, a);
    for (const k of [a.name, a.namespace + '/' + a.name]) if (k && !map.has(k)) map.set(k, a.id);
  }
  for (const a of tlaList()) map.set(a.id, a.id);
  return { map, agents };
}
function tlaEventId(e, index) {
  const route = e.row && Array.isArray(e.row) ? e.row.routeInfo : null;
  const raw = route?.agent || e.agent || '';
  return raw ? (index.map.get(raw) || index.map.get(e.agent) || raw) : '';
}
function tlaSource() {
  if (!(isLive() && ACT.historyData) || !CTX) return tlAllEvents();
  const data = ACT.historyData, c = tlaSourceCache;
  if (c && c.data === data && c.events === EVENTS && c.n === EVENTS.length) return c.list;
  const end = Date.parse(data.to), rows = data.rows.slice();
  const seen = new Set();
  for (const e of EVENTS) {
    const t = tlTs(e), key = [t, e[1], e[5] || '', e[4], e[10] || ''].join('|');
    if (t > end && !seen.has(key)) { seen.add(key); rows.push(e); }
  }
  const list = rows.map(tlNormalise).filter(e => e.ts > 0).sort((a, b) => a.ts - b.ts);
  tlaSourceCache = { data, events:EVENTS, n:EVENTS.length, list };
  return list;
}
function tlaData() {
  const w = tlWindow(), n = tlBuckets(), span = (w.end - w.start) / n;
  const source = tlaSource(), list = tlaList();
  const c = tlaDataCache;
  if (c && c.source === source && c.list === list && c.start === w.start && c.end === w.end && c.n === n && Date.now() - c.made < 1000) return c;
  const index = tlaIndex(), agents = new Map();
  const buckets = Array.from({ length:n }, () => new Map());
  for (const e of source) {
    if (e.ts < w.start || e.ts > w.end + (ACT.zoom ? 0 : 60000)) continue;
    const id = tlaEventId(e, index);
    if (!id) continue;
    const i = Math.max(0, Math.min(n - 1, Math.floor((e.ts - w.start) / span)));
    let a = agents.get(id);
    if (!a) { a = { id, name:index.agents.get(id)?.name || id, count:0, counts:Array(n).fill(0) }; agents.set(id, a); }
    a.count++; a.counts[i]++;
    buckets[i].set(id, (buckets[i].get(id) || 0) + 1);
  }
  const ranked = [...agents.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  tlaDataCache = { source, list, start:w.start, end:w.end, n, span, agents, buckets, ranked, made:Date.now() };
  return tlaDataCache;
}
function tlaTimelineEvents() {
  const events = tlEvents();
  if (!CTX) return events;
  const map = tlaIndex();
  return events.filter(e => tlaEventId(e, map) === CTX);
}
function tlaFilterChip() {
  return CTX && !RECORDED ? '<span class="ctxchip tl-agent-filter" data-ctxchip><span>Timeline: <b>' + esc(ctxName()) + '</b></span>' +
    '<button type="button" data-ctx-clear aria-label="Clear the agent filter and show all agents" title="Show all agents">×</button></span>' : '';
}
function tlaMovesChip(noteKey) {
  return noteKey === 'overview' && typeof ACT !== 'undefined' && ACT.open && !RECORDED;
}
function tlaToggleChip() {
  const bar = document.querySelector('#page > .ctxbar');
  if (!bar || view !== 'overview' || !CTX) return;
  bar.querySelector('[data-ctxchip]')?.remove();
  if (!ACT.open && !RECORDED) bar.insertAdjacentHTML('afterbegin', ctxChip() + ' ');
}

function tlaPaintTimeline() {
  const box = document.getElementById('timeline'), root = document.documentElement;
  if (!box) return;
  const lanes = box.querySelector('[data-tl-lanes]');
  if (!lanes) return;
  const expanded = TLA.open && ACT.open;
  box.classList.toggle('tla-expanded', expanded);
  let section = lanes.querySelector('.tl-agent-lanes');
  if (!expanded) {
    section?.remove();
  } else {
    const d = tlaData();
    const ranked = CTX ? d.ranked.filter(a => a.id === CTX) : d.ranked;
    const initial = tlaPhone() ? 3 : 5, limit = Math.max(initial, TLA.limit || initial);
    const shown = ranked.slice(0, limit);
    let html = shown.map(a => {
      const cuts = tlQuant(a.counts);
      return '<div class="tl-lane tl-agent-lane" data-agent-lane="' + esc(a.id) + '">' +
        '<span><button type="button" data-tla-filter="' + esc(a.id) + '" title="' + esc(a.name + ': ' + plural(a.count, 'event') + '. Filter the timeline to this agent') + '">' + esc(a.name) + '</button></span>' +
        '<div class="tl-cells">' + a.counts.map((c, i) => '<i data-i="' + i + '" data-lv="' + tlLevel(c, cuts) + '" data-count="' + c + '"></i>').join('') + '</div></div>';
    }).join('');
    if (!ranked.length) html = '<span class="tl-agent-empty">No agent activity in this window</span>';
    if (ranked.length > initial) {
      const more = ranked.length > shown.length;
      html += '<button type="button" class="tl-textbtn tl-agent-more" data-tla-more="' + (more ? 'more' : 'less') + '">' +
        (more ? 'Show more (' + (ranked.length - shown.length) + ')' : 'Show fewer') + '</button>';
    }
    if (!section) {
      section = document.createElement('div');
      section.className = 'tl-agent-lanes';
      section.id = 'tl-agent-lanes';
      lanes.appendChild(section);
    }
    if (section._html !== html) {
      const scroll = section.scrollTop;
      section.innerHTML = html;
      section._html = html;
      section.scrollTop = scroll;
    }
  }
  const extra = section ? section.offsetHeight + 2 : 0;
  const toggle = box.querySelector('[data-tla-toggle]');
  if (toggle) {
    const text = (expanded ? '▾ ' : '▸ ') + (expanded ? 'Hide agents' : 'Show agents');
    if (toggle.textContent !== text) toggle.textContent = text;
    toggle.setAttribute('aria-expanded', String(expanded));
  }
  root.classList.toggle('tla-expanded', expanded);
  if (expanded) {
    root.style.setProperty('--tla-extra', extra + 'px');
    lanes.style.height = (43 + extra) + 'px';
    box.style.height = ((REPLAY || RECORDED ? 129 : 101) + extra) + 'px';
  } else {
    root.style.removeProperty('--tla-extra');
    if (lanes.style.height) lanes.style.height = '';
    if (ACT.open) box.style.height = (REPLAY || RECORDED ? 129 : 101) + 'px';
  }
  if (TLA.pop) {
    const w = tlWindow();
    if (Math.abs(w.start - TLA.pop.window.start) > 1500 && ACT.zoom ||
        Math.abs((w.end - w.start) - (TLA.pop.window.end - TLA.pop.window.start)) > 1500 ||
        TLA.pop.ctx !== CTX || !box.querySelector('[data-tl-tip].tla-pop:not([hidden])')) tlaClosePop();
  }
}

function tlaClosePop() {
  TLA.pop = null;
  const tip = document.querySelector('[data-tl-tip].tla-pop');
  if (tip) {
    tip.classList.remove('tla-pop');
    tip.hidden = true;
    delete tip.dataset.pinned;
    tip.setAttribute('role', 'status');
  }
}
function tlaOpenPop(bucket) {
  tlStop();
  tlControls();
  const d = tlaData();
  const i = Math.max(0, Math.min(d.n - 1, Math.floor((bucket.start - d.start + .5) / d.span)));
  let entries = [...(d.buckets[i] || new Map()).entries()];
  if (CTX) entries = entries.filter(([id]) => id === CTX);
  entries.sort((a, b) => b[1] - a[1] || String(d.agents.get(a[0])?.name).localeCompare(String(d.agents.get(b[0])?.name)));
  TLA.pop = { bucket, entries, all:false, ctx:CTX, window:{ ...tlWindow() } };
  tlaPaintPop();
}
function tlaPaintPop() {
  const p = TLA.pop, box = document.getElementById('timeline');
  const tip = box?.querySelector('[data-tl-tip]'), lanes = box?.querySelector('[data-tl-lanes]');
  if (!p || !tip || !lanes) return;
  const d = tlaData(), shown = p.all ? p.entries : p.entries.slice(0, 5);
  const clock = t => new Date(t).toLocaleTimeString('en-GB', { hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false });
  const total = p.entries.reduce((s, e) => s + e[1], 0);
  let html = '<div class="tla-pop-head"><b>' + esc(clock(p.bucket.start) + ' to ' + clock(p.bucket.end)) + '</b>' +
    '<span>' + esc(p.entries.length ? plural(total, 'event') : '') + '</span></div>';
  if (shown.length) {
    html += '<div class="tla-pop-list">' + shown.map(([id, count]) =>
      '<button type="button" data-tla-jump="' + esc(id) + '" title="Show ' + esc(d.agents.get(id)?.name || id) + ' in the Topology and Agents panel"><span>' +
      esc(d.agents.get(id)?.name || id) + '</span><b>' + fmtN(count) + '</b></button>').join('') + '</div>';
  } else html += '<div class="tla-pop-empty">No agents at this time</div>';
  if (p.entries.length > shown.length) html += '<button type="button" class="tl-textbtn" data-tla-pop-more>Show ' + (p.entries.length - shown.length) + ' more</button>';
  tip.innerHTML = html;
  tip.classList.add('tla-pop');
  tip.setAttribute('role', 'dialog');
  tip.setAttribute('aria-label', 'Agents at this time');
  tip.dataset.pinned = 'true';
  tip.hidden = false;
  const plot = tlPlot(lanes);
  tlPlaceFloating(tip, plot.left + (p.bucket.i + .5) / p.bucket.n * plot.width);

  /* The popover starts just below the timeline's header when there is no room above. */
  const br = box.getBoundingClientRect(), scale = br.width / Math.max(1, box.offsetWidth) || 1;
  tip.style.top = ''; tip.style.bottom = '';
  const below = window.innerHeight - br.bottom, above = br.top;
  if (below >= tip.offsetHeight * scale + 8 || below >= above) {
    tip.style.top = 'calc(100% + 4px)'; tip.style.bottom = 'auto';
  } else {
    tip.style.top = 'auto'; tip.style.bottom = 'calc(100% + 4px)';
  }
}

const TLA_SELECTOR = '#page .agents [data-open^="agent:"], #page .topo [data-open^="agent:"]';
function tlaActive() {
  const index = tlaIndex(), b = tlCurrentBucket(), active = new Set();
  for (const e of tlaSource()) {
    if (e.ts < b.start) continue;
    if (e.ts > b.end) break;
    if (!tlIn(e.ts, b)) continue;
    const id = tlaEventId(e, index);
    if (id && (!CTX || id === CTX)) active.add(id);
  }
  return active;
}
function tlaAlignName(g, name, available) {
  if (!name || !name.firstChild || name.firstChild.nodeType !== 3) return;
  if (name._tlaFull == null) {
    const title = name.querySelector('title');
    name._tlaOriginal = name.firstChild.nodeValue;
    name._tlaFull = title?.textContent || name.firstChild.nodeValue;
  }
  const set = text => { if (name.firstChild.nodeValue !== text) name.firstChild.nodeValue = text; };
  if (available == null) { set(name._tlaOriginal); return; }
  set(name._tlaOriginal);
  const width = text => {
    set(text);
    try { return name.getComputedTextLength() || text.length * (+name.getAttribute('font-size') || 11) * .58; }
    catch { return text.length * 6.5; }
  };
  if (width(name._tlaOriginal) <= available) return;
  const full = name._tlaFull;
  let lo = 1, hi = full.length;
  const cut = k => {
    if (k <= 1) return '…';
    const chars = k - 1, head = Math.ceil(chars * .55), tail = chars - head;
    return full.slice(0, head) + '…' + (tail ? full.slice(-tail) : '');
  };
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (width(cut(mid)) <= available) lo = mid; else hi = mid - 1;
  }
  set(cut(lo));
}
/* Compact rows grow to the right so the original agent name and count stay readable. */
function tlaWiden(el, attr, delta) {
  if (!el) return;
  const key = '_tlaWiden' + attr;
  if (delta) {
    if (el[key] == null) el[key] = +el.getAttribute(attr);
    const value = String(el[key] + delta);
    if (el.getAttribute(attr) !== value) el.setAttribute(attr, value);
  } else if (el[key] != null) {
    el.setAttribute(attr, String(el[key]));
    delete el[key];
  }
}
function tlaWidenRow(g, delta) {
  const rect = g.querySelector(':scope > rect');
  if (!rect) return;
  if (!delta && rect._tlaWidenwidth == null) return;
  tlaWiden(rect, 'width', delta);
  tlaWiden(g.querySelector(':scope > text.count'), 'x', delta);
  for (const badge of g.querySelectorAll(':scope > .appr-node-pill')) {
    if (delta) badge.setAttribute('transform', 'translate(' + delta + ',0)');
    else badge.removeAttribute('transform');
  }
  const y = +rect.getAttribute('y'), h = +rect.getAttribute('height'), mid = y + h / 2;
  const svg = g.closest('svg');
  if (!svg || g.classList.contains('ingroup')) return;
  const boxes = svg.querySelectorAll('g.kagentbox > rect:first-of-type, g.outsidebox > rect:first-of-type');
  const chosen = [...boxes].find(box => {
    const top = +box.getAttribute('y');
    return top <= mid && mid <= top + +box.getAttribute('height');
  });
  if (chosen) tlaWiden(chosen, 'width', delta);
  if (chosen && chosen.parentElement.classList.contains('kagentbox')) {
    const label = [...chosen.parentElement.children].find(e => e.tagName.toLowerCase() === 'text' && e.getAttribute('text-anchor') === 'end');
    tlaWiden(label, 'x', delta);
  }
}

function tlaSpark(g, d) {
  let spark = g.querySelector(':scope > .tla-spark');
  const name = g.querySelector(':scope > text');
  if (tlaPhone()) {
    tlaWidenRow(g, 0);
    spark?.remove();
    if (name && name._tlaFull != null) tlaAlignName(g, name, null);
    for (const t of [name, g.querySelector(':scope > text.count'), g.querySelector(':scope > circle'), g.querySelector(':scope > .workloadicon')]) if (t && t.dataset.tlaY != null) {
      t.setAttribute(t.dataset.tlaAttr || 'y', t.dataset.tlaY); delete t.dataset.tlaY; delete t.dataset.tlaAttr;
    }
    return;
  }
  const rect = g.querySelector(':scope > rect');
  if (!rect) return;
  tlaWidenRow(g, !g.classList.contains('agentcard') && +rect.getAttribute('height') < 29 ? 44 : 0);
  const x = +rect.getAttribute('x'), y = +rect.getAttribute('y'), w = +rect.getAttribute('width'), h = +rect.getAttribute('height');
  const id = g.dataset.open.slice(6), a = d.agents.get(id);
  const tall = g.classList.contains('agentcard');
  const count = g.querySelector(':scope > text.count');
  const key = [x, y, w, h, count?.textContent || '', d.start, d.end, d.n].join('|');
  if (!spark) {
    spark = document.createElementNS(TL_SVG, 'path');
    spark.setAttribute('class', 'tla-spark');
    spark.setAttribute('aria-hidden', 'true');
    spark.setAttribute('vector-effect', 'non-scaling-stroke');
    g.appendChild(spark);
  }
  let sx, sy, sw, sh;
  if (tall) {
    /* The middle row has room between the request counts and the right edge. */
    const chips = [...g.querySelectorAll(':scope > rect')].slice(1).filter(r => !r.classList.contains('workloadicon'));
    const chipRight = chips.length ? Math.max(...chips.map(r => +r.getAttribute('x') + +r.getAttribute('width'))) : x + 12;
    const middle = chips[0] ? +chips[0].getAttribute('y') : y + 28;
    sw = Math.min(68, x + w - 9 - chipRight - 6);
    sx = x + w - 9 - sw;
    sh = 16;
    sy = middle;
  } else if (h >= 29) {
    /* Taller rows keep the full name and count above a wider activity line. */
    for (const t of [name, count]) if (t) {
      if (t.dataset.tlaY == null) t.dataset.tlaY = t.getAttribute('y');
      t.setAttribute('y', String(y + 14));
    }
    /* Keep the status indicator beside the agent name. */
    for (const dot of [g.querySelector(':scope > circle'), g.querySelector(':scope > .workloadicon')]) if (dot) {
      const attr = dot.tagName.toLowerCase() === 'circle' ? 'cy' : 'y';
      if (dot.dataset.tlaY == null) { dot.dataset.tlaY = dot.getAttribute(attr); dot.dataset.tlaAttr = attr; }
      dot.setAttribute(attr, String(y + (attr === 'cy' ? 10.2 : 6.7)));
    }
    sx = x + 10;
    sw = w - 18;
    sh = Math.min(14, h - 22);
    sy = y + h - sh - 4;
  } else {
    const countText = count?.textContent || '';
    const countWidth = Math.max(12, countText.length * 6.3);
    sw = 36;
    sx = x + w - 8 - countWidth - 5 - sw;
    sh = Math.min(11, Math.max(8, h - 6));
    sy = y + (h - sh) / 2;
  }
  const counts = a ? a.counts : [];
  const pathKey = key + '|' + counts.join(',');
  if (spark._key !== pathKey) {
    const max = Math.max(1, ...counts);
    const points = [];
    /* Each sparkline uses the timeline's window. Adjacent buckets are combined by their maximum
       so that a single event remains visible in a short line. */
    const bins = Math.min(d.n, 30);
    for (let j = 0; j < bins; j++) {
      const from = Math.floor(j * d.n / bins), to = Math.floor((j + 1) * d.n / bins);
      let value = 0;
      for (let i = from; i < to; i++) value = Math.max(value, counts[i] || 0);
      const px = sx + (j + .5) / bins * sw;
      const py = sy + sh - value / max * sh;
      if (j === 0) points.push(sx.toFixed(1) + ',' + py.toFixed(1));
      points.push(px.toFixed(1) + ',' + py.toFixed(1));
      if (j === bins - 1) points.push((sx + sw).toFixed(1) + ',' + py.toFixed(1));
    }
    spark.setAttribute('d', 'M' + points.join('L'));
    spark.dataset.start = String(Math.round(d.start));
    spark.dataset.end = String(Math.round(d.end));
    spark.dataset.count = String(a?.count || 0);
    spark.classList.toggle('tla-spark-empty', !a);
    spark._key = pathKey;
    if (!tall && name && h < 29) tlaAlignName(g, name, null);
  }
}
/* The Agents list shows only agents active in the timeline while it is in use. */
TLA.showIdle = false;
TLA.idleCount = 0;
TLA.idleKey = '';
function tlaIdleWindow() {
  if (typeof ACT === 'undefined' || typeof view === 'undefined' || view !== 'overview' ||
      (typeof RECORDED !== 'undefined' && RECORDED) || ACT.idleReset) return null;
  /* Do not hide agents before the history has arrived. */
  if (isLive() && !ACT.historyData) return null;
  /* During replay the playhead interval is the window, even inside a zoom. */
  if (tlScrubbed()) return tlCurrentBucket();
  if (ACT.zoom && ACT.zoom.range === dataRange) {
    const w = tlWindow();
    return { start:w.start, end:w.end, last:true };
  }
  return null;
}
let tlaIdleCache = null;
function tlaIdleActive(w) {
  const source = tlaSource();
  const c = tlaIdleCache, list = tlaList();
  if (c && c.source === source && c.list === list && c.start === w.start && c.end === w.end && c.last === w.last) return c.active;
  const index = tlaIndex(), active = new Set();
  let lo = 0, hi = source.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (source[m].ts < w.start) lo = m + 1; else hi = m;
  }
  for (let i = lo; i < source.length && source[i].ts <= w.end; i++) {
    const e = source[i];
    if (!tlIn(e.ts, w)) continue;
    for (const raw of [e.agent, tlaEventId(e, index)]) {
      if (raw) active.add(index.map.get(raw) || raw);
    }
  }
  tlaIdleCache = { source, list, start:w.start, end:w.end, last:w.last, active };
  return active;
}
function tlaListWithoutIdle(list) {
  const w = tlaIdleWindow();
  const panel = document.querySelector('#page > .agents');
  let idle = [];
  if (w) {
    const active = tlaIdleActive(w);
    idle = list.filter(a => !active.has(a.id) && a.id !== CTX);
  } else {
    TLA.showIdle = false;
  }
  TLA.idleCount = idle.length;
  if (panel) {
    let button = panel.querySelector('[data-tla-idle]');
    if (idle.length && !button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'tla-idle-toggle';
      button.setAttribute('data-tla-idle', '');
      panel.querySelector('.vl[data-vl=agents]').before(button);
    }
    if (button) {
      button.hidden = !idle.length;
      const text = TLA.showIdle ? 'Hide idle agents' :
        'Show ' + idle.length + ' idle ' + (idle.length === 1 ? 'agent' : 'agents');
      if (button.textContent !== text) button.textContent = text;
      button.setAttribute('aria-expanded', String(!!TLA.showIdle));
      button.title = w ? (TLA.showIdle ? 'Hide agents with no events in ' : 'Agents with no events in ') + tlFullWindow(w) : '';
    }
  }
  if (!w || TLA.showIdle || !idle.length) return list;
  const hidden = new Set(idle.map(a => a.id));
  return list.filter(a => !hidden.has(a.id));
}
/* The Topology agent column follows the same idle filter as the Agents list. */
function tlaTopoWithoutIdle(list) {
  const w = tlaIdleWindow();
  TLA.topoIdle = 0;
  if (!w) return list;
  const active = tlaIdleActive(w);
  const kept = list.filter(a => active.has(a.id) || a.id === CTX);
  TLA.topoIdle = list.length - kept.length;
  return TLA.showIdle ? list : kept;
}
function tlaPaintTopoIdle() {
  const ctl = document.querySelector('#page .topo .topoctl');
  if (!ctl) return;
  const n = TLA.topoIdle || 0;
  let button = ctl.querySelector('[data-tla-idle]');
  if (!n) { if (button) button.remove(); return; }
  if (!button) {
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'tla-idle-toggle tla-topo-idle';
    button.setAttribute('data-tla-idle', '');
    ctl.appendChild(button);
  }
  const text = TLA.showIdle ? 'Hide idle agents' : 'Show ' + n + ' idle ' + (n === 1 ? 'agent' : 'agents');
  if (button.textContent !== text) button.textContent = text;
  button.setAttribute('aria-expanded', String(!!TLA.showIdle));
}
function tlaSyncIdle() {
  if (typeof AGENTS === 'undefined' || !AGENTS || typeof agItems === 'undefined') return;
  const panel = document.querySelector('#page > .agents');
  if (!panel || !panel.querySelector('.vl[data-vl=agents]')) return;
  const w = tlaIdleWindow();
  const active = w ? tlaIdleActive(w) : null;
  const key = w ? [...active].sort().join(',') + '|' + (CTX || '') + '|' + !!TLA.showIdle : 'off';
  if (key === TLA.idleKey && TLA.idlePanel === panel) return;
  TLA.idleKey = key;
  TLA.idlePanel = panel;
  const box = panel.querySelector('.vl[data-vl=agents]');
  buildAgItems();
  const max = Math.max(0, agTotal - box.clientHeight);
  if (box.scrollTop > max) box.scrollTop = max;
  paintAgentRows(true);
  if (typeof TLA !== 'undefined') tlaSchedule();
  if (typeof repaintTopo === 'function' && view === 'overview') repaintTopo();
}
document.addEventListener('click', e => {
  if (!(e.target instanceof Element) || !e.target.closest('[data-tla-idle]')) return;
  TLA.showIdle = !TLA.showIdle;
  TLA.idleKey = '';
  paintAgents(false);
  if (typeof repaintTopo === 'function') repaintTopo();
  const panel = document.querySelector('#page > .agents');
  panel?.querySelector('[data-tla-idle]')?.focus({ preventScroll:true });
});

function tlaRender() {
  if (typeof view === 'undefined' || view !== 'overview' || typeof ACT === 'undefined' || !document.getElementById('timeline')) return;
  const replay = tlScrubbed() && !RECORDED;
  const active = replay ? tlaActive() : null;
  for (const el of document.querySelectorAll(TLA_SELECTOR)) {
    const id = el.dataset.open.slice(6);
    const on = !!active && active.has(id), focus = TLA.focus === id;
    if (el.classList.contains('tla-active') !== on) el.classList.toggle('tla-active', on);
    if (el.classList.contains('tla-dim') !== (replay && !on && !focus)) el.classList.toggle('tla-dim', replay && !on && !focus);
    if (el.classList.contains('tla-focus') !== focus) el.classList.toggle('tla-focus', focus);
  }
  const nodes = document.querySelectorAll('#topo g[data-open^="agent:"]');
  if (nodes.length) {
    const d = tlaPhone() ? null : tlaData();
    nodes.forEach(g => tlaSpark(g, d));
  }
}
let tlaFrame = 0;
function tlaSchedule() {
  if (tlaFrame) return;
  tlaFrame = requestAnimationFrame(() => { tlaFrame = 0; tlaRender(); });
}

function tlaVisible(el) {
  return !!el && !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
}
function tlaScrollWithin(el, includePage) {
  if (!el) return;
  for (let p = el.parentElement; p; p = p.parentElement) {
    const pageLevel = p === document.body || p === document.documentElement || p.id === 'stage';
    const st = getComputedStyle(p);
    const canY = /(auto|scroll)/.test(st.overflowY) && p.scrollHeight > p.clientHeight + 1;
    const canX = /(auto|scroll)/.test(st.overflowX) && p.scrollWidth > p.clientWidth + 1;
    if (!canY && !canX) continue;
    if (pageLevel && !includePage) continue;
    if (!pageLevel || includePage) {
      const r = el.getBoundingClientRect(), pr = p.getBoundingClientRect();
      const sy = p.offsetHeight ? pr.height / p.offsetHeight : 1;
      const sx = p.offsetWidth ? pr.width / p.offsetWidth : 1;
      if (canY) p.scrollTop += (r.top + r.height / 2 - (pr.top + pr.height / 2)) / (sy || 1);
      if (canX && (r.left < pr.left || r.right > pr.right)) p.scrollLeft += (r.left + r.width / 2 - (pr.left + pr.width / 2)) / (sx || 1);
    }
  }
  if (includePage) {
    const r = el.getBoundingClientRect();
    if (r.top < 8 || r.bottom > innerHeight - 8) window.scrollBy(0, r.top + r.height / 2 - innerHeight / 2);
  }
}
function tlaJump(id) {
  tlaClosePop();
  TLA.focus = id;
  const a = tlaList().find(x => x.id === id);
  if (CTX && CTX !== id) setContext(null);
  if (a) {
    if (typeof TQ !== 'undefined' && TQ.q.trim() && !tqMatch(a)) setTopoQuery('');
    if (typeof lodOn === 'function' && lodOn()) {
      lodPlan();
      const g = lodGroups.find(g => g.agents.some(x => x.id === id));
      if (g?.more) {
        setTopoQuery(a.name);
      } else if (g) {
        const ordered = [...g.agents].sort((x, y) => y.calls - x.calls || x.id.localeCompare(y.id));
        if (ordered.findIndex(x => x.id === id) >= LOD_OPEN) setTopoQuery(a.name);
        TG.open.add(g.ns);
      }
    }
    repaintTopo();
    buildAgItems();
    if (!agItems.some(it => it.a && it.a.id === id)) {
      if (AG.shut && grouped()) AG.shut.delete(a.namespace);
      buildAgItems();
      if (!agItems.some(it => it.a && it.a.id === id)) {
        AG.q = ''; AG.sel = []; AG.f.clear();
        if (typeof agfSaveURL === 'function') agfSaveURL();
        paintAgents(false);
      } else paintAgents(false);
    }
  }
  const box = document.querySelector('.vl[data-vl=agents]');
  const item = agItems.find(it => it.a && it.a.id === id);
  if (box && item) {
    box.scrollTop = Math.max(0, item.y - (box.clientHeight - item.h) / 2);
    paintAgentRows(true);
  }
  const find = selector => [...document.querySelectorAll(selector)].find(el => el.dataset.open === 'agent:' + id && tlaVisible(el));
  const topo = find('.topo [data-open^="agent:"]');
  const row = find('.agents [data-open^="agent:"]');
  tlaRender();
  tlaScrollWithin(row, false);
  tlaScrollWithin(topo || row, true);
  clearTimeout(TLA.focusTimer);
  TLA.focusTimer = setTimeout(() => { TLA.focus = null; tlaRender(); }, 8000);
}

document.addEventListener('pointerdown', e => {
  if (!TLA.pop || !(e.target instanceof Element)) return;
  if (!e.target.closest('[data-tl-tip].tla-pop')) tlaClosePop();
}, true);

document.addEventListener('click', e => {
  if (!(e.target instanceof Element)) return;
  const t = e.target;
  const handled = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  if (t.closest('[data-tla-toggle]')) {
    TLA.open = !TLA.open;
    TLA.limit = 0;
    tlaClosePop();
    paintTimeline();
    handled(); return;
  }
  const more = t.closest('[data-tla-more]');
  if (more) {
    const initial = tlaPhone() ? 3 : 5;
    TLA.limit = more.dataset.tlaMore === 'less' ? 0 : Math.max(initial, TLA.limit || initial) + (tlaPhone() ? 3 : 5);
    paintTimeline();
    handled(); return;
  }
  if (t.closest('[data-tla-pop-more]')) {
    if (TLA.pop) { TLA.pop.all = true; tlaPaintPop(); }
    handled(); return;
  }
  const jump = t.closest('[data-tla-jump]');
  if (jump) { tlaJump(jump.dataset.tlaJump); handled(); return; }
  const filter = t.closest('[data-tla-filter]');
  if (filter) {
    const id = filter.dataset.tlaFilter;
    setContext(id);
    handled(); return;
  }
  if (t.closest('[data-tl-tip].tla-pop')) handled();
}, true);

/* The click that follows the pointerup which opened a popover must not dismiss it. */
document.addEventListener('click', e => {
  if (!TLA.focus || !(e.target instanceof Element)) return;
  if (e.target.closest('#timeline')) return;
  if (e.target.closest('[data-open^="agent:"]')) return;
  TLA.focus = null;
  tlaRender();
});

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !TLA.pop) return;
  tlaClosePop();
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

addEventListener('resize', () => { if (document.getElementById('timeline')) { paintTimeline(); tlaSchedule(); } });

new MutationObserver(records => {
  for (const r of records) {
    for (const n of r.addedNodes) {
      if (n.nodeType !== 1 || n.classList.contains('tla-spark') || n.classList.contains('tl-replay-dot')) continue;
      if (n.matches?.('.agentrow, [data-open^="agent:"], #topo, .topo, .agents, #page') ||
          n.querySelector?.('.agentrow, #topo [data-open^="agent:"], .tm-agent')) {
        tlaSchedule(); return;
      }
    }
  }
}).observe(document.getElementById('page') || document.body, { childList:true, subtree:true });
