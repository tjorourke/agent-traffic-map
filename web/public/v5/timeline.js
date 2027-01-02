/* Activity timeline above the Topology. Replay shows it on the Overview.
   Expanded: Agents, MCP and LLM lanes. Collapsed: one combined lane.
   Intensity is relative to the visible window, by quantiles of the non-empty buckets. */
const TL_KEY = 'afv5.timeline';
const ACT = { open: true, at: null, playing: false, speed: 1, timer: null, hist: null, histRange: '', zoom: null, zoomHistory: [], dragWindow: null, tick: 0 };
try { ACT.open = localStorage.getItem(TL_KEY) !== '0'; } catch { /* default */ }
const tlRangeMs = () => ({ '1h': 3600e3, '24h': 86400e3, '7d': 7 * 86400e3 }[typeof dataRange === 'string' ? dataRange : '7d'] || 86400e3);
const tlBuckets = () => ({ '1h': 60, '24h': 96, '7d': 84 }[typeof dataRange === 'string' ? dataRange : '7d'] || 96);
const TL_MIN = 5000;
/* Buckets crossed per second at each playback speed, relative to the visible window. */
const TL_RATES = { 1: 1, 10: 4, 60: 12 };

function tlKind(ev) {
  if (Array.isArray(ev)) return typeof eventType === 'function' ? eventType(ev) : 'mcp';
  const kind = ev.kind, detail = ev.detail || '', title = ev.title || '', to = ev.to || ev.target || '';
  if (kind === 3 || detail === 'Agent Substrate' || ev.stage === 'substrate') return 'agents';
  if (String(to).startsWith('llm-') || /^LLM call/.test(title) || ev.flowType === 'llm') return 'llm';
  if (ev.flowType === 'a2a' || String(to).startsWith('a2a-')) return 'agents';
  return 'mcp';
}
function tlAgent(ev) { return Array.isArray(ev) ? ev[1] : (ev.agent || ev.actor || ''); }

/* Live event arrays store the ISO time at index 12 (index 13 is the identity). Simulated events only
   have a clock time; place those relative to the latest simulated sample event. */
const tlSimAnchor = Date.now();
let tlSim = { source: null, latest: 0 };
function tlClock(v) {
  const m = /^(\d\d):(\d\d):(\d\d)$/.exec(String(v || ''));
  return m ? (+m[1] * 3600 + +m[2] * 60 + +m[3]) * 1000 : null;
}
function tlTs(ev) {
  if (!Array.isArray(ev)) return Date.parse(ev.ts || '') || 0;
  for (const i of [12, 13]) if (typeof ev[i] === 'string' && ev[i]) {
    const t = Date.parse(ev[i]);
    if (Number.isFinite(t)) return t;
  }
  if (typeof isLive === 'function' && !isLive()) {
    const clock = tlClock(ev[0]);
    if (clock == null) return 0;
    if (ev[5] === 'kagent-hitl') {
      const d = new Date(tlSimAnchor);
      d.setHours(Math.floor(clock / 3600000), Math.floor(clock / 60000) % 60, Math.floor(clock / 1000) % 60, 0);
      if (d.getTime() > tlSimAnchor + 60000) d.setDate(d.getDate() - 1);
      return d.getTime();
    }
    if (tlSim.source !== EVENTS) {
      let latest = 0;
      for (const e of EVENTS) if (Array.isArray(e) && e[5] !== 'kagent-hitl') {
        const c = tlClock(e[0]); if (c != null && c > latest) latest = c;
      }
      tlSim = { source: EVENTS, latest };
    }
    return tlSimAnchor - Math.max(0, tlSim.latest - clock) - 1000;
  }
  return 0;
}

let tlFetchSeq = 0, tlFetchTimer = null;
function tlFetchHistory() {
  if (!isLive()) return;
  const seq = ++tlFetchSeq;
  fetch('api/snapshot?limit=4000', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(d => {
    if (seq !== tlFetchSeq || !d || !Array.isArray(d.events)) return;
    ACT.hist = d.events;
    tlCache = null;
    if (view === 'overview') paintTimeline();
  }).catch(() => { /* timeline falls back to the Events feed */ });
}
function tlLoadHistory() {
  if (!isLive() || ACT.histRange === dataRange) return;
  ACT.histRange = dataRange;
  tlFetchHistory();
}
let tlCache = null;
function tlNormalise(ev) {
  const agent = tlAgent(ev);
  return {
    ts: tlTs(ev), kind: tlKind(ev), agent,
    to: Array.isArray(ev) ? (ev[5] || '') : (ev.to || ev.target || ''),
    denied: Array.isArray(ev) ? ev[4] === 1 : ev.verdict === 'deny' || ev.kind === 1
  };
}
function tlAllEvents() {
  const live = isLive(), hist = live && ACT.hist && ACT.hist.length ? ACT.hist : null;
  const c = tlCache;
  if (c && c.live === live && c.hist === hist && c.events === EVENTS && c.n === EVENTS.length && Date.now() - c.made < 5000) return c.list;
  let list;
  if (hist) {
    list = hist.map(tlNormalise);
    /* Include recent live events that the snapshot may not contain yet. */
    const latest = list.reduce((m, e) => Math.max(m, e.ts), 0);
    for (const ev of EVENTS) { const e = tlNormalise(ev); if (e.ts > latest) list.push(e); }
  } else list = EVENTS.map(tlNormalise);
  list = list.filter(e => e.ts > 0).sort((a, b) => a.ts - b.ts);
  tlCache = { live, hist, events: EVENTS, n: EVENTS.length, made: Date.now(), list };
  return list;
}
function tlBounds() {
  const end = Date.now();
  return { start: end - tlRangeMs(), end };
}
function tlWindow() {
  const full = tlBounds();
  if (ACT.zoom && ACT.zoom.range !== dataRange) { ACT.zoom = null; ACT.zoomHistory = []; }
  if (ACT.dragWindow && ACT.dragRange === dataRange) return ACT.dragWindow;
  return ACT.zoom ? { start: ACT.zoom.start, end: ACT.zoom.end } : full;
}
function tlEvents() {
  const { start, end } = tlWindow();
  return tlAllEvents().filter(e => e.ts >= start && e.ts <= end + (ACT.zoom ? 0 : 60000));
}
function tlQuant(values) {
  const v = values.filter(n => n > 0).sort((a, b) => a - b);
  if (!v.length) return [1, 2, 3];
  const at = q => v[Math.min(v.length - 1, Math.floor(q * (v.length - 1)))];
  return [at(0.33), at(0.66), at(0.9)];
}
function tlLevel(n, cuts) {
  if (!n) return 0;
  if (n <= cuts[0]) return 1;
  if (n <= cuts[1]) return 2;
  return 3;
}
function tlDuration(ms) {
  const s = Math.round(ms / 1000);
  const part = (n, u) => n + ' ' + u + (n === 1 ? '' : 's');
  if (ms < 1000) return Math.round(ms) + ' ms';
  if (s < 60) return part(s, 'second');
  if (s < 3600) return s % 60 ? part(Math.floor(s / 60), 'minute') + ' ' + part(s % 60, 'second') : part(s / 60, 'minute');
  if (s < 86400) {
    const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    return part(h, 'hour') + (m ? ' ' + part(m, 'minute') : '');
  }
  const d = Math.floor(s / 86400), h = Math.round((s % 86400) / 3600);
  return part(d, 'day') + (h ? ' ' + part(h, 'hour') : '');
}
function tlWindowLabel(w) {
  const day = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const opts = { hour: '2-digit', minute: '2-digit', hour12: false };
  if (w.end - w.start <= 10 * 60000) opts.second = '2-digit';
  const time = t => new Date(t).toLocaleTimeString('en-GB', opts);
  const same = day(w.start) === day(w.end) && new Date(w.start).getFullYear() === new Date(w.end).getFullYear();
  return day(w.start) + ' ' + time(w.start) + ' to ' + (same ? '' : day(w.end) + ' ') + time(w.end);
}

function tlFullTime(t, detailed = false) {
  const opts = { day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit', hour12:false };
  if (detailed) opts.second = '2-digit';
  return new Date(t).toLocaleString('en-GB', opts);
}
function tlFullWindow(w) {
  const detailed = w.end - w.start <= 10 * 60000;
  return tlFullTime(w.start, detailed) + ' to ' + tlFullTime(w.end, detailed);
}
function timelinePanel() {
  if (view !== 'overview') return '';
  tlLoadHistory();
  const open = ACT.open;
  const replay = REPLAY || RECORDED;
  const h = open ? (replay ? 129 : 101) : 22;
  document.documentElement.classList.toggle('tl-open', open);
  document.documentElement.classList.toggle('tl-shut', !open);
  document.documentElement.classList.toggle('tl-replay-open', !!(open && replay));
  return '<div class="abs glass timeline' + (open ? '' : ' shut') + (replay ? ' tl-replaying' : '') + '" id="timeline" style="left:calc(348px + var(--dx,0px) * .18);top:318px;width:calc(1196px + var(--dx,0px) * .57);height:' + h + 'px">' +
    (open ? '<div class="tl-head"><span class="tl-window" data-tl-window></span>' +
      '<div class="tl-legend" aria-hidden="true"><i data-l="0"></i><i data-l="1"></i><i data-l="2"></i><i data-l="3"></i><span>none low med high</span></div>' +
      (!RECORDED ? '<button type="button" class="pill tl-recorded" data-recorded title="Step through a recorded trace">Recorded trace</button>' : '') +
      '<div class="tl-zoom" role="group" aria-label="Timeline zoom">' +
      '<button type="button" class="pill" data-tl-back aria-label="Back to previous timeline zoom" title="Back to previous zoom (Esc)">‹ Back</button>' +
      '<button type="button" class="pill tl-zbtn" data-tl-out aria-label="Zoom out" title="Zoom out">−</button>' +
      '<button type="button" class="pill tl-zbtn" data-tl-in aria-label="Zoom in" title="Zoom in">+</button>' +
      '<button type="button" class="pill" data-tl-reset title="Show the whole selected range">Reset</button></div></div>' : '') +
    '<div class="tl-main"><button type="button" class="tl-toggle" data-tl-toggle aria-label="' + (open ? 'Collapse' : 'Expand') + ' the activity timeline" aria-expanded="' + open + '" title="' + (open ? 'Collapse' : 'Expand') + ' the activity timeline">' + (open ? '▾' : '▸') + '</button>' +
    '<div class="tl-main-body"><div class="tl-lanes" data-tl-lanes aria-label="Activity timeline. Drag to zoom into a time window; on touch, hold and then drag."></div>' +
    (open ? '<div class="tl-axis" data-tl-axis aria-label="Timeline date and time axis"></div>' : '') + '</div></div>' +
    (open && replay ? '<div class="tl-controls">' +
      (replay ? '<div class="tl-play"><button type="button" class="pill" data-tl-play aria-pressed="' + ACT.playing + '">' + (ACT.playing ? 'Pause' : 'Play') + '</button>' +
        [1, 10, 60].map(s => '<button type="button" class="pill' + (ACT.speed === s ? ' on' : '') + '" data-tl-speed="' + s + '" aria-pressed="' + (ACT.speed === s) + '" title="' + TL_RATES[s] + ' time ' + (TL_RATES[s] === 1 ? 'bucket' : 'buckets') + ' per second">' + s + 'x</button>').join('') +
        '<button type="button" class="pill" data-tl-live>Back to live</button><span class="tl-when" data-tl-when></span></div>' : '') +
      '</div>' : '') +
    '<div class="tl-tip" data-tl-tip role="status" hidden></div></div>';
}

/* Timeline axis: round local times, with fewer labels when the strip is narrow. */
function tlAxisUnit(width) {
  if (width >= 3 * 86400e3) return 'day';
  if (width >= 3 * 3600e3) return 'hour';
  if (width > 3 * 60000) return 'minute';
  return 'second';
}
function tlPaintAxis() {
  const box = document.getElementById('timeline'); if (!box) return;
  const axis = box.querySelector('[data-tl-axis]'), lanes = box.querySelector('[data-tl-lanes]');
  if (!axis || !lanes) return;
  const w = tlWindow(), width = w.end - w.start, unit = tlAxisUnit(width);
  const ar = axis.getBoundingClientRect(), plot = tlPlot(lanes);
  const scale = ar.width / Math.max(1, axis.offsetWidth) || 1;
  const left = Math.max(0, (plot.left - ar.left) / scale);
  const pw = plot.width / scale;
  if (pw <= 0) return;
  axis.dataset.unit = unit;
  const steps = (unit === 'day' ? [1, 2, 7] :
    unit === 'hour' ? [1, 2, 3, 4, 6, 12] :
    unit === 'minute' ? [1, 2, 5, 10, 15, 30, 60] :
    [1, 2, 5, 10, 15, 30]).map(n => n * (unit === 'day' ? 86400e3 : unit === 'hour' ? 3600e3 : unit === 'minute' ? 60000 : 1000));
  const maxTicks = Math.max(2, Math.floor(pw / (unit === 'day' ? 50 : unit === 'second' ? 58 : 44)));
  let step = steps.find(n => width / n <= maxTicks) || steps[steps.length - 1];

  let ticks = [];
  for (let attempt = 0; attempt < steps.length; attempt++) {
    ticks = [];
    if (unit === 'day') {
      const d = new Date(w.start);
      d.setHours(0, 0, 0, 0);
      if (d.getTime() < w.start) d.setDate(d.getDate() + 1);
      const days = Math.round(step / 86400e3);
      while (d.getTime() <= w.end + 1) {
        ticks.push(d.getTime());
        d.setDate(d.getDate() + days);
      }
    } else {
      const offset = new Date(w.start).getTimezoneOffset() * 60000;
      let t = Math.ceil((w.start - offset) / step) * step + offset;
      for (; t <= w.end + 1; t += step) ticks.push(t);
    }
    if (ticks.length <= maxTicks + 1) break;
    const next = steps[steps.indexOf(step) + 1];
    if (!next) break;
    step = next;
  }
  const fmt = t => {
    const d = new Date(t);
    if (unit === 'day') return d.toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short' }).replace(',', '');
    const midnight = d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0;
    if (unit === 'hour' && midnight && width >= 24 * 3600e3 - 1000) return d.toLocaleDateString('en-GB', { day:'numeric', month:'short' });
    const o = { hour:'2-digit', minute:'2-digit', hour12:false };
    if (unit === 'second') o.second = '2-digit';
    return d.toLocaleTimeString('en-GB', o);
  };
  const labels = ticks.map(t => ({
    t,
    text: unit === 'day' ? new Date(t).toLocaleDateString('en-GB', { day:'numeric', month:'short' }) : fmt(t),
    x: left + (t - w.start) / width * pw
  }));
  const sig = unit + '|' + Math.round(left) + '|' + Math.round(pw) + '|' + labels.map(l => l.x.toFixed(1) + ':' + l.text).join('|');
  if (axis._tlSig === sig) return;
  axis._tlSig = sig;
  axis.innerHTML = '';
  for (const l of labels) {
    const el = document.createElement('span');
    el.className = 'tl-tick';
    el.dataset.time = String(l.t);
    const text = document.createElement('span');
    text.textContent = l.text;
    el.appendChild(text);
    el.style.left = l.x + 'px';
    axis.appendChild(el);
  }
  /* Keep labels inside the plot and remove any that would overlap their neighbour. */
  let lastRight = -Infinity;
  for (const el of [...axis.children]) {
    const text = el.firstElementChild;
    const tw = text.offsetWidth;
    const x = parseFloat(el.style.left);
    let a = x - tw / 2;
    a = Math.max(left, Math.min(left + pw - tw, a));
    if (a < lastRight + 8) { el.remove(); continue; }
    text.style.left = (a - x) + 'px';
    lastRight = a + tw;
  }
}

function tlRebuild() {
  const old = document.getElementById('timeline');
  if (!old) return;
  const active = document.activeElement;
  let keep = '';
  if (active && old.contains(active)) {
    for (const a of active.attributes) if (a.name.startsWith('data-tl-')) {
      keep = '[' + a.name + '="' + a.value + '"]'; break;
    }
  }
  old.outerHTML = timelinePanel();
  paintTimeline();
  if (keep) document.querySelector('#timeline ' + keep)?.focus({ preventScroll: true });
}
function tlControls() {
  const box = document.getElementById('timeline'); if (!box) return;
  const play = box.querySelector('[data-tl-play]');
  if (play) {
    play.textContent = ACT.playing ? 'Pause' : 'Play';
    play.setAttribute('aria-pressed', String(ACT.playing));
    play.classList.toggle('on', ACT.playing);
  }
  box.querySelectorAll('[data-tl-speed]').forEach(b => {
    const on = +b.dataset.tlSpeed === ACT.speed;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  const w = tlWindow();
  const label = box.querySelector('[data-tl-window]');
  if (label) {
    label.textContent = tlFullWindow(w);
    label.dataset.start = String(Math.round(w.start));
    label.dataset.end = String(Math.round(w.end));
    label.title = 'Each bar covers ' + tlDuration((w.end - w.start) / tlBuckets());
  }
  const out = box.querySelector('[data-tl-out]'), inn = box.querySelector('[data-tl-in]'), reset = box.querySelector('[data-tl-reset]');
  if (out) out.disabled = !ACT.zoom;
  if (reset) reset.disabled = !ACT.zoom;
  if (inn) inn.disabled = w.end - w.start <= TL_MIN + 1;
  const back = box.querySelector('[data-tl-back]');
  if (back) back.disabled = !ACT.zoomHistory.length;
  if (reset) reset.disabled = !ACT.zoom && !ACT.zoomHistory.length;
}
function tlPlot(lanesEl) {
  const cells = lanesEl.querySelector('.tl-cells');
  return (cells || lanesEl).getBoundingClientRect();
}
function tlFraction(lanesEl, clientX) {
  const r = tlPlot(lanesEl);
  return Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
}
function tlTimeAt(lanesEl, clientX) {
  const start = +lanesEl.dataset.start, n = +lanesEl.dataset.n, span = +lanesEl.dataset.span;
  return start + tlFraction(lanesEl, clientX) * n * span;
}
function tlPaintCursor() {
  const box = document.getElementById('timeline'); if (!box) return;
  const lanesEl = box.querySelector('[data-tl-lanes]'); if (!lanesEl) return;
  let c = lanesEl.querySelector('.tl-cursor');
  const w = tlWindow();
  if (ACT.at == null || ACT.at < w.start || ACT.at > w.end) {
    c?.remove();
  } else {
    if (!c) { c = document.createElement('b'); c.className = 'tl-cursor'; lanesEl.appendChild(c); }
    tlPlace(lanesEl, c, (ACT.at - w.start) / (w.end - w.start));
  }
  const when = box.querySelector('[data-tl-when]');
  if (when) when.textContent = ACT.at == null ? 'Live' : new Date(ACT.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}
function tlPlace(lanesEl, el, f, f2) {
  const base = lanesEl.getBoundingClientRect(), plot = tlPlot(lanesEl);
  const scale = base.width / Math.max(1, lanesEl.offsetWidth) || 1;
  const left = (plot.left - base.left) / scale, width = plot.width / scale;
  el.style.left = (left + f * width) + 'px';
  if (f2 != null) el.style.width = Math.max(0, (f2 - f) * width) + 'px';
}
function paintTimeline() {
  const box = document.getElementById('timeline'); if (!box) return;
  const lanesEl = box.querySelector('[data-tl-lanes]'); if (!lanesEl) return;
  const w = tlWindow(), evs = tlEvents();
  const start = w.start, end = w.end, n = tlBuckets(), span = (end - start) / n;
  const lanes = ACT.open ? ['agents', 'mcp', 'llm'] : ['all'];
  const counts = Object.fromEntries(lanes.map(l => [l, Array(n).fill(0)]));
  const agentsAt = Array.from({ length: n }, () => new Map());
  const kindsAt = Array.from({ length: n }, () => ({ agents: 0, mcp: 0, llm: 0 }));
  for (const e of evs) {
    const i = Math.max(0, Math.min(n - 1, Math.floor((e.ts - start) / span)));
    const lane = e.kind === 'llm' ? 'llm' : e.kind === 'mcp' ? 'mcp' : 'agents';
    kindsAt[i][lane]++;
    if (ACT.open) counts[lane][i]++; else counts.all[i]++;
    if (e.agent) agentsAt[i].set(e.agent, (agentsAt[i].get(e.agent) || 0) + 1);
  }
  const cuts = Object.fromEntries(lanes.map(l => [l, tlQuant(counts[l])]));
  const cell = (c, i, l) => '<i data-i="' + i + '" data-lv="' + tlLevel(c, cuts[l]) + '"></i>';
  /* Keep the same cell elements while dragging across the strip. */
  const sig = lanes.join(',') + ':' + n;
  if (lanesEl.dataset.sig !== sig || !lanesEl.querySelector('.tl-cells')) {
    lanesEl.innerHTML = lanes.map(l => '<div class="tl-lane" data-lane="' + l + '">' + (ACT.open ? '<span>' + (l === 'agents' ? 'Agents' : l.toUpperCase()) + '</span>' : '') + '<div class="tl-cells">' + counts[l].map((c, i) => cell(c, i, l)).join('') + '</div></div>').join('');
    lanesEl.dataset.sig = sig;
  } else {
    for (const l of lanes) {
      const cells = lanesEl.querySelector('.tl-lane[data-lane="' + l + '"] .tl-cells');
      const html = counts[l].map((c, i) => cell(c, i, l)).join('');
      if (cells && cells._tlHtml !== html) { cells.innerHTML = html; cells._tlHtml = html; }
    }
  }
  lanesEl.dataset.start = String(start); lanesEl.dataset.span = String(span); lanesEl.dataset.n = String(n);
  lanesEl._kinds = kindsAt; lanesEl._agents = agentsAt;
  tlControls();
  tlPaintCursor();
  tlPaintAxis();
  tlObserveAxis();
}
let tlAxisObserver = null, tlObservedAxis = null;
function tlObserveAxis() {
  const axis = document.querySelector('#timeline [data-tl-axis]');
  if (!axis || typeof ResizeObserver === 'undefined' || axis === tlObservedAxis) return;
  if (!tlAxisObserver) tlAxisObserver = new ResizeObserver(() => tlPaintAxis());
  tlAxisObserver.disconnect();
  tlObservedAxis = axis;
  tlAxisObserver.observe(axis);
}
function tlScrubbedNow() { return typeof REPLAY !== 'undefined' && REPLAY && ACT.at != null; }
const tlScrubbed = () => tlScrubbedNow();
function tlEventVisible(ev) {
  if (!tlScrubbed()) return true;
  const ts = tlTs(ev);
  return !ts || (ts <= ACT.at && (!ACT.zoom || ts >= ACT.zoom.start));
}

/* Highlight the lines used around the playhead and move dots along them on every tick. */
const TL_SVG = 'http://www.w3.org/2000/svg';
function tlAgentAliases(id) {
  const a = typeof A !== 'undefined' ? A[id] : null;
  const out = [id];
  if (a) { out.push(a.name, a.namespace + '/' + a.name); }
  return out.filter(Boolean);
}
function tlClearTopo() {
  document.querySelectorAll('#topo .tl-replay-dot').forEach(e => e.remove());
  document.querySelectorAll('#topo .tl-active, #topo .tl-inactive, #topo .tl-denied').forEach(e => e.classList.remove('tl-active', 'tl-inactive', 'tl-denied'));
  document.querySelectorAll('.tl-replay-card').forEach(e => e.classList.remove('tl-replay-card'));
  const svg = document.getElementById('topo');
  if (svg) { delete svg.dataset.tlTick; delete svg.dataset.tlActive; }
}
function tlPaintTopo() {
  const svg = document.getElementById('topo');
  if (!tlScrubbed()) { tlClearTopo(); return; }
  const w = tlWindow(), span = (w.end - w.start) / tlBuckets();
  const all = tlAllEvents();
  /* Use the current bucket and the one before it, so activity remains visible between ticks. */
  let from = Math.max(w.start, ACT.at - span * 2);
  let current = all.filter(e => e.ts >= from && e.ts <= ACT.at);
  if (!current.length) {
    /* At the beginning, or between events, show the nearest earlier activity in the window. */
    for (let i = all.length - 1; i >= 0; i--) {
      if (all[i].ts <= ACT.at && all[i].ts >= w.start) {
        const t = all[i].ts;
        current = all.filter(e => e.ts >= w.start && e.ts <= ACT.at && e.ts >= t - span);
        break;
      }
    }
  }
  const agents = new Map();
  for (const e of current) {
    if (!e.agent) continue;
    if (!agents.has(e.agent)) agents.set(e.agent, []);
    agents.get(e.agent).push(e);
  }
  const byId = new Map();
  for (const a of AGENTS) {
    let found = null;
    for (const k of tlAgentAliases(a.id)) if (agents.has(k)) { found = (found || []).concat(agents.get(k)); }
    if (found) byId.set(a.id, found);
  }
  if (!svg) return;
  svg.querySelectorAll('.tl-replay-dot').forEach(e => e.remove());
  svg.dataset.tlTick = String(ACT.at);
  svg.dataset.tlActive = String(current.length);

  const trunkById = new Map();
  if (typeof lodPathsData !== 'undefined') lodPathsData.forEach((o, i) => trunkById.set('tr' + i, o));
  const lines = [...svg.querySelectorAll('path.ln, path.trunk')];
  const activeLines = [];
  for (const line of lines) {
    let hits = [];
    if (line.classList.contains('trunk')) {
      const o = trunkById.get(line.id);
      if (o && o.R) {
        const seen = new Set();
        for (const r of o.R) {
          const es = byId.get(r.agent); if (!es) continue;
          for (const e of es) {
            if (seen.has(e)) continue;
            const match = (e.to && (e.to === r.to || (typeof DEST !== 'undefined' && DEST[r.to]?.name === e.to))) ||
              (e.kind === 'llm' && r.kind === 'llm') || (e.kind === 'mcp' && r.kind === 'mcp');
            if (match) { seen.add(e); hits.push(e); }
          }
        }
        /* Lifecycle events refer to the agent rather than a destination. */
        if (!hits.length) {
          const ids = new Set(o.R.map(r => r.agent));
          for (const id of ids) for (const e of byId.get(id) || []) if (e.kind === 'agents') hits.push(e);
        }
      }
    } else {
      const es = byId.get(line.dataset.a) || [];
      hits = es.filter(e => !e.to || e.to === line.dataset.to || e.kind === 'agents' ||
        (typeof DEST !== 'undefined' && DEST[line.dataset.to]?.name === e.to));
      if (!hits.length && es.length) {
        const agentHasTarget = lines.some(l => l !== line && l.dataset.a === line.dataset.a && es.some(e => e.to === l.dataset.to));
        if (!agentHasTarget) hits = es.filter(e => (e.kind === 'llm') === String(line.dataset.to || '').startsWith('llm-'));
      }
    }
    line.classList.toggle('tl-active', hits.length > 0);
    line.classList.toggle('tl-inactive', hits.length === 0);
    line.classList.toggle('tl-denied', hits.length > 0 && hits.some(e => e.denied));
    if (hits.length) activeLines.push({ line, hits });
  }
  const reducedMotion = typeof motion === 'function' && motion() !== 'off' ? false : typeof motion === 'function';
  activeLines.slice(0, 40).forEach(({ line, hits }, k) => {
    let len = 0;
    try { len = line.getTotalLength(); } catch { return; }
    if (!len) return;
    const dot = document.createElementNS(TL_SVG, 'circle');
    dot.setAttribute('class', 'tl-replay-dot');
    dot.setAttribute('r', '5');
    dot.style.fill = hits.some(e => e.denied) ? 'var(--red)' : 'var(--accent)';
    const parent = line.parentNode;
    parent.insertBefore(dot, line.nextSibling);
    const phase = ((ACT.at - w.start) / Math.max(1, span)) * .3 + (k % 3) * .2;
    const f0 = ((phase % 1) + 1) % 1;
    const put = f => { const pt = line.getPointAtLength(len * f); dot.setAttribute('cx', pt.x); dot.setAttribute('cy', pt.y); };
    put(f0);
    if (ACT.playing && !reducedMotion && typeof dot.animate === 'function') {
      const began = performance.now();
      const move = now => {
        if (!dot.isConnected) return;
        const t = Math.min(1, (now - began) / 480);
        put((f0 + t * .3) % 1);
        if (t < 1 && ACT.playing) requestAnimationFrame(move);
      };
      requestAnimationFrame(move);
    }
  });
  document.querySelectorAll('.topomobile [data-open^="agent:"]').forEach(card => {
    card.classList.toggle('tl-replay-card', byId.has(card.dataset.open.slice(6)));
  });
}

function tlScrub(at) {
  ACT.at = Math.min(Date.now(), at);
  if (!REPLAY) setMode('replay');
  paintTimeline();
  paintEvents(true);
  repaintTopo();
  tlPaintTopo();
}
function tlStop() {
  if (ACT.timer) { clearInterval(ACT.timer); ACT.timer = null; }
  ACT.playing = false;
  if (typeof document !== 'undefined') tlControls();
}
function tlTick(elapsed = 500) {
  if (!REPLAY) { tlStop(); tlClearTopo(); return; }
  const w = tlWindow();
  const rate = TL_RATES[ACT.speed] || 1;
  ACT.at += (w.end - w.start) / tlBuckets() * rate * elapsed / 1000;
  const end = Math.min(w.end, Date.now());
  if (ACT.at >= end) { ACT.at = end; tlStop(); }
  ACT.tick++;
  paintTimeline();
  paintEvents(true);
  tlPaintTopo();
}
let tlLastTick = 0;
function tlPlay() {
  const w = tlWindow();
  if (!REPLAY) setMode('replay');
  if (ACT.at == null || ACT.at < w.start || ACT.at >= Math.min(w.end, Date.now()) - 1) {
    ACT.at = w.start;
    repaintTopo();
  } else if (!document.querySelector('#topo .tl-active, #topo .tl-inactive')) {
    repaintTopo();
  }
  ACT.playing = true;
  tlLastTick = Date.now();
  clearInterval(ACT.timer);
  ACT.timer = setInterval(() => {
    const now = Date.now(), elapsed = Math.max(0, now - tlLastTick);
    tlLastTick = now;
    tlTick(Math.min(elapsed, 2000));
  }, 250);
  paintTimeline();
  paintEvents(true);
  tlPaintTopo();
}
let tlZoomGroup = null;
function tlPushHistory(previous, playhead, group) {
  const now = Date.now();
  if (group && tlZoomGroup && tlZoomGroup.key === group && ((group !== tlWheelGroup) || now - tlZoomGroup.at < 700)) {
    tlZoomGroup.at = now;
    return;
  }
  ACT.zoomHistory.push({ zoom: previous, at: playhead });
  if (ACT.zoomHistory.length > 100) ACT.zoomHistory.shift();
  tlZoomGroup = group ? { key: group, at: now } : null;
}
function tlSetWindow(start, end, group = null) {
  ACT.dragWindow = null;
  const previous = ACT.zoom ? { ...ACT.zoom } : null;
  const previousAt = ACT.at;
  const full = tlBounds(), total = full.end - full.start;
  let width = Math.min(total, Math.max(TL_MIN, end - start));
  if (width >= total - 1000) {
    if (previous) tlPushHistory(previous, previousAt, group);
    tlApplyReset();
    return;
  }
  const centre = (start + end) / 2;
  let a = centre - width / 2, b = centre + width / 2;
  if (a < full.start) { a = full.start; b = a + width; }
  if (b > full.end) { b = full.end; a = b - width; }
  const nextStart = Math.round(a), nextEnd = Math.round(b);
  if (previous && previous.start === nextStart && previous.end === nextEnd) { paintTimeline(); return; }
  tlPushHistory(previous, previousAt, group);
  ACT.zoom = { start: nextStart, end: nextEnd, range: dataRange };
  if (ACT.at != null && (ACT.at < ACT.zoom.start || ACT.at > ACT.zoom.end)) {
    ACT.at = Math.max(ACT.zoom.start, Math.min(ACT.zoom.end, ACT.at));
  }
  paintTimeline();
  if (tlScrubbed()) { paintEvents(true); tlPaintTopo(); }
  clearTimeout(tlFetchTimer);
  if (isLive()) tlFetchTimer = setTimeout(tlFetchHistory, 250);
}
function tlZoom(factor, fraction, group = null) {
  const w = tlWindow();
  let f = fraction;
  if (f == null) f = ACT.at != null && ACT.at >= w.start && ACT.at <= w.end ? (ACT.at - w.start) / (w.end - w.start) : .5;
  const width = w.end - w.start;
  const next = Math.min(tlRangeMs(), Math.max(TL_MIN, width / factor));
  const anchor = w.start + f * width;
  tlSetWindow(anchor - f * next, anchor + (1 - f) * next, group);
}
function tlApplyReset() {
  ACT.zoom = null;
  clearTimeout(tlFetchTimer);
  paintTimeline();
  if (tlScrubbed()) { paintEvents(true); tlPaintTopo(); }
}
function tlResetZoom() {
  tlCancelGesture();
  ACT.zoomHistory = [];
  tlZoomGroup = null;
  tlApplyReset();
}
function tlPreviousZoom() {
  tlCancelGesture();
  tlZoomGroup = null;
  if (!ACT.zoomHistory.length) return false;
  const previous = ACT.zoomHistory.pop();
  ACT.zoom = previous.zoom ? { ...previous.zoom } : null;
  if (ACT.at != null) {
    if (previous.at != null && tlWindowContains(previous.at, tlWindow())) ACT.at = previous.at;
    else if (ACT.zoom && (ACT.at < ACT.zoom.start || ACT.at > ACT.zoom.end)) ACT.at = Math.max(ACT.zoom.start, Math.min(ACT.zoom.end, ACT.at));
  }
  const tip = document.querySelector('[data-tl-tip]'); if (tip) { tip.hidden = true; delete tip.dataset.pinned; }
  paintTimeline();
  if (tlScrubbed()) { paintEvents(true); repaintTopo(); tlPaintTopo(); }
  clearTimeout(tlFetchTimer);
  if (isLive()) tlFetchTimer = setTimeout(tlFetchHistory, 250);
  return true;
}
function tlWindowContains(at, w) { return at >= w.start && at <= w.end; }
function tlBackLive() {
  tlStop(); ACT.at = null; ACT.zoom = null; ACT.zoomHistory = []; tlZoomGroup = null; ACT.dragWindow = null;
  clearTimeout(tlFetchTimer);
  tlClearTopo();
  setMode('live');
  tlRebuild();
  tlClearTopo();
}
function tlRangeChanged() {
  ACT.zoom = null; ACT.zoomHistory = []; tlZoomGroup = null; ACT.dragWindow = null;
  tlStop();
  ACT.at = null;
  clearTimeout(tlFetchTimer);
  tlClearTopo();
  tlLoadHistory();
  paintTimeline();
}

document.addEventListener('click', e => {
  if (!(e.target instanceof Element)) return;
  if (e.target.closest('[data-tl-toggle]')) {
    ACT.open = !ACT.open;
    try { localStorage.setItem(TL_KEY, ACT.open ? '1' : '0'); } catch { /* not saved */ }
    tlRebuild();
    return;
  }
  if (e.target.closest('[data-tl-live]')) { tlBackLive(); return; }
  if (e.target.closest('[data-tl-in]')) { tlZoom(2); return; }
  if (e.target.closest('[data-tl-out]')) { tlZoom(.5); return; }
  if (e.target.closest('[data-tl-reset]')) { tlResetZoom(); return; }
  if (e.target.closest('[data-tl-back]')) { tlPreviousZoom(); return; }
  const sp = e.target.closest('[data-tl-speed]');
  if (sp) {
    ACT.speed = +sp.dataset.tlSpeed;
    if (ACT.playing) tlLastTick = Date.now();
    tlControls();
    return;
  }
  if (e.target.closest('[data-tl-play]')) {
    if (ACT.playing) { tlStop(); paintTimeline(); tlPaintTopo(); }
    else tlPlay();
    return;
  }
});

/* Mouse: click selects a time, drag selects a window.
   Touch: a swipe scrolls; hold for 300 ms and then drag to select a window; pinch to zoom. */
const tlTouches = new Map();
let tlGesture = null, tlPinch = null;
const tlWheelGroup = { kind: 'wheel' };
function tlClearSelection() {
  document.querySelectorAll('#timeline .tl-selection, #timeline .tl-brush-label').forEach(e => e.remove());
  document.getElementById('timeline')?.classList.remove('tl-selecting');
}
function tlCancelGesture() {
  if (tlGesture) clearTimeout(tlGesture.timer);
  tlGesture = null;
  ACT.dragWindow = null;
  tlClearSelection();
}
function tlPlaceFloating(el, clientX) {
  const box = document.getElementById('timeline'); if (!box) return;
  const br = box.getBoundingClientRect(), scale = br.width / Math.max(1, box.offsetWidth) || 1;
  const width = el.offsetWidth;
  const left = (clientX - br.left) / scale - width / 2;
  el.style.left = Math.max(4, Math.min(box.offsetWidth - width - 4, left)) + 'px';
  /* If the timeline is at the top of the viewport, show the details below it. */
  el.classList.toggle('tl-below', br.top < el.getBoundingClientRect().height + 4);
}
function tlSelection(g) {
  const lanes = document.querySelector('[data-tl-lanes]'); if (!lanes) return;
  const box = document.getElementById('timeline');
  let sel = lanes.querySelector('.tl-selection');
  if (!sel) { sel = document.createElement('b'); sel.className = 'tl-selection'; lanes.appendChild(sel); }
  const a = tlFraction(lanes, g.x), b = tlFraction(lanes, g.currentX);
  tlPlace(lanes, sel, Math.min(a, b), Math.max(a, b));
  let label = box.querySelector('.tl-brush-label');
  if (!label) {
    label = document.createElement('div');
    label.className = 'tl-brush-label';
    label.setAttribute('data-tl-brush', '');
    box.appendChild(label);
  }
  const w = g.window || tlWindow();
  const from = w.start + Math.min(a, b) * (w.end - w.start);
  const to = w.start + Math.max(a, b) * (w.end - w.start);
  label.innerHTML = '<span>Start: ' + tlFullTime(from, true) + '</span><span>End: ' + tlFullTime(to, true) + '</span>';
  label.dataset.start = String(Math.round(from));
  label.dataset.end = String(Math.round(to));
  const plot = tlPlot(lanes);
  tlPlaceFloating(label, plot.left + (a + b) / 2 * plot.width);
}
function tlBucket(lanes, clientX) {
  const n = +lanes.dataset.n, start = +lanes.dataset.start, span = +lanes.dataset.span;
  const i = Math.max(0, Math.min(n - 1, Math.floor(tlFraction(lanes, clientX) * n)));
  const k = lanes._kinds?.[i] || { agents: 0, mcp: 0, llm: 0 };
  const top = [...(lanes._agents?.[i] || new Map()).entries()].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([name, c]) => name + ' (' + c + ')');
  return { i, n, start: start + i * span, end: start + (i + 1) * span, k: { ...k }, top };
}
function tlShowBucket(bucket, pinned = false) {
  const box = document.getElementById('timeline'), tip = box?.querySelector('[data-tl-tip]');
  const lanes = box?.querySelector('[data-tl-lanes]');
  if (!tip || !lanes) return;
  const time = document.createElement('b'), counts = document.createElement('span');
  const k = bucket.k;
  time.textContent = tlFullTime(bucket.start, true) + ' to ' + tlFullTime(bucket.end, true);
  counts.textContent = (k.agents + k.mcp + k.llm) + ' events · Agents ' + k.agents + ' · MCP ' + k.mcp + ' · LLM ' + k.llm;
  tip.replaceChildren(time, document.createElement('br'), counts);
  if (bucket.top.length) {
    const top = document.createElement('span');
    top.textContent = bucket.top.join(', ');
    tip.append(document.createElement('br'), top);
  }
  tip.hidden = false;
  if (pinned) tip.dataset.pinned = 'true'; else delete tip.dataset.pinned;
  const plot = tlPlot(lanes);
  tlPlaceFloating(tip, plot.left + (bucket.i + .5) / bucket.n * plot.width);
}
document.addEventListener('pointerdown', e => {
  const lanes = e.target instanceof Element ? e.target.closest('[data-tl-lanes]') : null;
  const tip = document.querySelector('[data-tl-tip]');
  if (tip) { tip.hidden = true; delete tip.dataset.pinned; }
  if (!lanes) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (e.pointerType === 'touch') {
    tlTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (tlTouches.size >= 2) {
      tlCancelGesture();
      const [a, b] = [...tlTouches.values()];
      tlPinch = { distance: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), window: tlWindow(), fraction: tlFraction(lanes, (a.x + b.x) / 2) };
      e.preventDefault();
      return;
    }
  }
  tlCancelGesture();
  const initialWindow = { ...tlWindow() };
  const g = { window: initialWindow, id: e.pointerId, type: e.pointerType, x: e.clientX, y: e.clientY, currentX: e.clientX, start: tlTimeAt(lanes, e.clientX), current: tlTimeAt(lanes, e.clientX), armed: e.pointerType !== 'touch', moved: false, timer: 0 };
  tlGesture = g;
  ACT.dragWindow = initialWindow;
  ACT.dragRange = dataRange;
  if (e.pointerType === 'touch') {
    g.timer = setTimeout(() => {
      if (tlGesture !== g) return;
      g.armed = true; g.timer = 0;
      document.getElementById('timeline')?.classList.add('tl-selecting');
      tlSelection(g);
    }, 300);
  } else {
    try { lanes.setPointerCapture(e.pointerId); } catch { /* pointer already released */ }
  }
});
document.addEventListener('pointermove', e => {
  const lanes = document.querySelector('[data-tl-lanes]');
  const tip = document.querySelector('[data-tl-tip]');
  if (e.pointerType === 'touch' && tlTouches.has(e.pointerId)) {
    tlTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (tlPinch && tlTouches.size >= 2) {
      const [a, b] = [...tlTouches.values()];
      const distance = Math.max(10, Math.hypot(a.x - b.x, a.y - b.y));
      const ratio = distance / tlPinch.distance;
      const w = tlPinch.window, f = tlPinch.fraction;
      const width = Math.min(tlRangeMs(), Math.max(TL_MIN, (w.end - w.start) / ratio));
      const anchor = w.start + f * (w.end - w.start);
      tlSetWindow(anchor - f * width, anchor + (1 - f) * width, tlPinch);
      if (e.cancelable) e.preventDefault();
      return;
    }
  }
  const g = tlGesture;
  if (g && g.id === e.pointerId && lanes) {
    g.currentX = e.clientX;
    const dx = Math.abs(e.clientX - g.x), dy = Math.abs(e.clientY - g.y);
    if (!g.armed) {
      if (Math.hypot(dx, dy) >= 8) tlCancelGesture();
      return;
    }
    if (g.moved || dx >= 6) {
      g.moved = true;
      g.current = g.window.start + tlFraction(lanes, e.clientX) * (g.window.end - g.window.start);
      tlSelection(g);
      if (tip) tip.hidden = true;
    }
    return;
  }
  if (!tip || !lanes || e.pointerType === 'touch') return;
  if (tip.dataset.pinned === 'true') {
    if (Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0) < 1) return;
  }
  const inside = e.target instanceof Element && e.target.closest('[data-tl-lanes] .tl-cells');
  if (!inside) { tip.hidden = true; delete tip.dataset.pinned; return; }
  tlShowBucket(tlBucket(lanes, e.clientX));
});
document.addEventListener('pointerup', e => {
  if (e.pointerType === 'touch') tlTouches.delete(e.pointerId);
  if (tlPinch) {
    if (tlTouches.size === 0) tlPinch = null;
    tlCancelGesture();
    return;
  }
  const g = tlGesture;
  if (!g || g.id !== e.pointerId) return;
  tlCancelGesture();
  const lanes = document.querySelector('[data-tl-lanes]'); if (!lanes) return;
  if (g.moved) {
    const end = g.window.start + tlFraction(lanes, e.clientX) * (g.window.end - g.window.start);
    let a = Math.min(g.start, end), b = Math.max(g.start, end);
    if (b - a < TL_MIN) {
      const centre = (a + b) / 2;
      a = centre - TL_MIN / 2; b = centre + TL_MIN / 2;
      if (a < g.window.start) { a = g.window.start; b = a + TL_MIN; }
      if (b > g.window.end) { b = g.window.end; a = b - TL_MIN; }
    }
    if (a <= g.window.start + 1 && b >= g.window.end - 1) { paintTimeline(); return; }
    tlSetWindow(a, b);
  } else {
    const bucket = tlBucket(lanes, e.clientX);
    const at = g.window.start + tlFraction(lanes, e.clientX) * (g.window.end - g.window.start);
    tlScrub(at);
    tlShowBucket(bucket, true);
  }
});
document.addEventListener('pointercancel', e => {
  tlTouches.delete(e.pointerId);
  if (!tlTouches.size) tlPinch = null;
  if (!tlGesture || tlGesture.id === e.pointerId) tlCancelGesture();
});
addEventListener('blur', () => { tlTouches.clear(); tlPinch = null; tlCancelGesture(); });
document.addEventListener('touchmove', e => {
  if (e.touches.length && (tlPinch || (tlGesture && tlGesture.type === 'touch' && tlGesture.armed) ||
      (e.touches.length > 1 && e.target instanceof Element && e.target.closest('[data-tl-lanes]')))) {
    if (e.cancelable) e.preventDefault();
  }
}, { passive: false });
document.addEventListener('touchend', e => {
  if (!e.touches.length) {
    /* pointerup normally clears these first. */
    setTimeout(() => { if (!tlGesture) { tlTouches.clear(); tlPinch = null; } }, 0);
  }
}, { passive: true });
document.addEventListener('contextmenu', e => {
  if (e.target instanceof Element && e.target.closest('[data-tl-lanes]')) e.preventDefault();
});
document.addEventListener('gesturestart', e => {
  if (e.target instanceof Element && e.target.closest('[data-tl-lanes]')) e.preventDefault();
});
document.addEventListener('wheel', e => {
  const lanes = e.target instanceof Element ? e.target.closest('[data-tl-lanes]') : null;
  if (!lanes || !(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
  if (!delta) return;
  const factor = Math.exp(-Math.max(-300, Math.min(300, delta)) * .005);
  tlZoom(factor, tlFraction(lanes, e.clientX), tlWheelGroup);
}, { passive: false });
addEventListener('resize', () => { if (document.getElementById('timeline')) { tlPaintCursor(); tlPaintAxis(); } });
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || e.defaultPrevented || view !== 'overview' || !ACT.open || !document.getElementById('timeline')) return;
  if (typeof sheet !== 'undefined' && sheet) return;
  if (typeof palette !== 'undefined' && palette) return;
  if (typeof stack !== 'undefined' && stack.length) return;
  if (typeof PHONE !== 'undefined' && PHONE.open) return;
  if (document.getElementById('helppanel')) return;
  const target = e.target instanceof Element ? e.target : null;
  if (target && target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [aria-modal="true"]')) return;
  if (tlGesture) {
    tlCancelGesture();
    paintTimeline();
  } else if (!ACT.zoomHistory.length || !tlPreviousZoom()) return;
  e.preventDefault();
  e.stopImmediatePropagation();
});
