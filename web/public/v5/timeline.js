/* Activity timeline above the Topology. Replay shows it on the Overview.
   Expanded: Agents, MCP and LLM lanes. Collapsed: one combined lane.
   Intensity is relative to the visible window, by quantiles of the non-empty buckets. */
const TL_KEY = 'afv5.timeline';
const ACT = { open: true, at: null, playing: false, speed: 1, timer: null, hist: null, histRange: '', zoom: null, zoomHistory: [], dragWindow: null, tick: 0 };
try { ACT.open = localStorage.getItem(TL_KEY) !== '0'; } catch { /* default */ }
const tlRangeMs = () => (typeof lfRangeMs === 'function' && lfRangeMs()) || ({ '1h': 3600e3, '24h': 86400e3, '7d': 7 * 86400e3 }[typeof dataRange === 'string' ? dataRange : '7d'] || 86400e3);
const tlBuckets = () => {
  if (ACT.zoom && !(typeof RECORDED !== 'undefined' && RECORDED)) {
    const w = ACT.dragWindow && ACT.dragRange === dataRange ? ACT.dragWindow : ACT.zoom;
    const width = w.end - w.start;
    for (const [k, , ms] of TL_PRESETS) if (Math.abs(width - ms) < 1000) return k === '1h' ? 60 : k === '24h' ? 96 : k === '7d' ? 84 : 90;
  }
  return ({ '1h': 60, '24h': 96, '7d': 84 }[typeof dataRange === 'string' ? dataRange : '7d'] || 96);
};
const TL_MIN = 5000;
const TL_MAX = 30 * 86400e3;
const TL_PRESETS = [['1h', 'Hour', 3600e3], ['24h', 'Day', 86400e3], ['7d', 'Week', 7 * 86400e3], ['30d', 'Month', TL_MAX]];
const tlMaxMs = () => Math.max(TL_MAX, tlRangeMs());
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

let tlFetchSeq = 0, tlFetchTimer = null, tlPending = null;
function tlNeededRange() {
  const w = tlWindow(), age = Date.now() - w.start;
  for (const [k, , ms] of TL_PRESETS) if (age <= ms + 60000) return k;
  return '30d';
}
const tlMsOf = k => (TL_PRESETS.find(p => p[0] === k) || TL_PRESETS[2])[2];
function tlRefreshReplay() {
  tlCache = null;
  paintTimeline();
  if (typeof paintEvents === 'function') paintEvents(true);
  if (tlScrubbed()) { repaintTopo(); tlPaintTopo(); }
}
function tlFetchHistory(force = false, requested = null) {
  if (!isLive()) return;
  const needed = requested || tlNeededRange(), width = tlMsOf(needed);
  const d = ACT.historyData;
  if (!force && d && tlMsOf(d.range) >= width && Date.now() - d.fetched < 60000) return;
  if (tlPending && tlMsOf(tlPending.range) >= width) return;

  if (!ACT.hist && !ACT.historyData && !ACT.snapshotLoading) {
    ACT.snapshotLoading = true;
    fetch('api/snapshot?limit=4000', { cache:'no-store' }).then(r => r.ok ? r.json() : null).then(s => {
      if (!s || !Array.isArray(s.events) || ACT.historyData) return;
      ACT.hist = s.events;
      tlRefreshReplay();
    }).catch(() => {}).finally(() => { ACT.snapshotLoading = false; });
  }
  const seq = ++tlFetchSeq;
  tlPending = { range:needed, seq };
  ACT.historyLoading = true;
  tlControls();
  fetch('api/timeline?range=' + needed, { cache:'no-store', signal:AbortSignal.timeout(130000) })
    .then(r => r.ok ? r.json() : null)
    .then(h => {
      if (seq !== tlFetchSeq) return;
      if (!h || !Array.isArray(h.events)) throw new Error('history unavailable');
      const rows = h.events.map(tlLiveArray);
      // Retain earlier detail rows while a detail sheet may refer to them.
      if (!(typeof stack !== 'undefined' && stack.length)) tlHistoryDetail = [];
      rows.forEach(r => { r.tlIndex = TL_DETAIL + tlHistoryDetail.length; tlHistoryDetail.push(r); });
      let loadedData = { ...h, rows, range:needed, fetched:Date.now() };
      for (const segment of tlPanSegments) {
        if (Date.now() - segment.at < 60000 && (segment.from < Date.parse(h.from) || h.truncated)) {
          loadedData = tlMergePanSegment(loadedData, segment.data);
        }
      }
      ACT.historyData = loadedData;
      ACT.historyError = '';
    })
    .catch(() => {
      if (seq === tlFetchSeq) ACT.historyError = 'Longer history is unavailable; showing the recent events held by the server.';
    })
    .finally(() => {
      if (seq !== tlFetchSeq) return;
      tlPending = null;
      ACT.historyLoading = false;
      tlRefreshReplay();
    });
}
function tlLoadHistory() {
  if (!isLive() || ACT.histRange === dataRange) return;
  ACT.histRange = dataRange;
  tlScheduleHistory();
}
function tlScheduleHistory() {
  clearTimeout(tlFetchTimer);
  if (isLive()) tlFetchTimer = setTimeout(() => tlFetchHistory(), 250);
}
let tlCache = null;
function tlNormalise(ev) {
  const agent = tlAgent(ev);
  return {
    row:ev,
    ts: tlTs(ev), kind: tlKind(ev), agent,
    to: Array.isArray(ev) ? (ev[5] || '') : (ev.to || ev.target || ''),
    denied: Array.isArray(ev) ? ev[4] === 1 : ev.verdict === 'deny' || ev.kind === 1
  };
}
function tlAllEvents() {
  if (isLive() && ACT.historyData) {
    const rows = tlReplayRows(), c = tlCache;
    if (c && c.rows === rows) return c.list;
    const list = rows.map(tlNormalise).filter(e => e.ts > 0).sort((a, b) => a.ts - b.ts);
    tlCache = { rows, list };
    return list;
  }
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
  if (typeof dataRange === 'string' && dataRange === 'custom' && typeof LF !== 'undefined' && LF.from && LF.to && !(ACT.frozen != null && typeof REPLAY !== 'undefined' && REPLAY && ACT.at != null)) {
    return { start: Date.parse(LF.from), end: Date.parse(LF.to) };
  }
  const end = ACT.frozen != null && typeof REPLAY !== 'undefined' && REPLAY && ACT.at != null ? ACT.frozen : Date.now();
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
  if (!open) document.documentElement.classList.remove('tla-expanded');
  return '<div class="abs glass timeline' + (open ? '' : ' shut') + (replay ? ' tl-replaying' : '') + '" id="timeline" style="left:calc(348px + var(--dx,0px) * .18);top:318px;width:calc(1196px + var(--dx,0px) * .57);height:' + h + 'px">' +
    (open ? '<div class="tl-head"><span class="tl-window" data-tl-window></span>' +
      (typeof tlaFilterChip === 'function' ? tlaFilterChip() : '') +
      '<div class="tl-legend" aria-hidden="true"><i data-l="0"></i><i data-l="1"></i><i data-l="2"></i><i data-l="3"></i><span>none low med high</span></div>' +
      (!RECORDED ? '<button type="button" class="pill tl-recorded" data-recorded title="Step through a recorded trace">Recorded trace</button>' : '') +
      (!RECORDED ? '<div class="tl-presets" role="group" aria-label="Timeline range">' +
        TL_PRESETS.map(([k, name]) => '<button type="button" class="pill" data-tl-preset="' + k + '" aria-pressed="false" title="' + (k === '30d' ? 'Last 30 days' : 'Last ' + tlDuration(tlMsOf(k))) + '">' + name + '</button>').join('') + '</div>' : '') +
      '<div class="tl-meta">' +
      '<span class="tl-availability" data-tl-availability></span>' +
      '<button type="button" class="tl-textbtn tl-agents-toggle" data-tla-toggle aria-expanded="false" aria-controls="tl-agent-lanes">▸ Show agents</button>' +
      '</div>' +
      '<div class="tl-zoom" role="group" aria-label="Timeline zoom">' +
      '<button type="button" class="pill" data-tl-back aria-label="Back to previous timeline zoom" title="Back to previous zoom (Esc)">‹ Back</button>' +
      '<button type="button" class="pill tl-zbtn tl-panbtn" data-tl-pan="-1" aria-label="Move timeline earlier" title="Move timeline earlier by half a window (Left arrow)">‹</button>' +
      '<button type="button" class="pill tl-zbtn tl-panbtn" data-tl-pan="1" aria-label="Move timeline later" title="Move timeline later by half a window (Right arrow)">›</button>' +
      '<button type="button" class="pill tl-zbtn" data-tl-out aria-label="Zoom out" title="Zoom out">−</button>' +
      '<button type="button" class="pill tl-zbtn" data-tl-in aria-label="Zoom in" title="Zoom in">+</button>' +
      '<button type="button" class="pill" data-tl-reset title="Show the whole selected range">Reset</button></div></div>' : '') +
    '<div class="tl-main"><button type="button" class="tl-toggle" data-tl-toggle aria-label="' + (open ? 'Collapse' : 'Expand') + ' the activity timeline" aria-expanded="' + open + '" title="' + (open ? 'Collapse' : 'Expand') + ' the activity timeline">' + (open ? '▾' : '▸') + '</button>' +
    '<div class="tl-main-body"><div class="tl-lanes" data-tl-lanes tabindex="0" role="group" aria-label="Activity timeline. Drag to select a time window; on touch, swipe sideways to move or hold and then drag to select. Left and Right arrows move the timeline."></div>' +
    (open ? '<div class="tl-axis" data-tl-axis aria-label="Timeline date and time axis" title="Drag up on the time axis to zoom out, down to zoom in; drag sideways to move through time"></div>' : '') + '</div></div>' +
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
  const maxTicks = Math.max(2, Math.floor(pw / (unit === 'day' ? (width > 8 * 86400e3 ? 85 : 50) : unit === 'second' ? 58 : 44)));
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
    const preset = TL_PRESETS.find(p => Math.abs((w.end - w.start) - p[2]) < 2000);
    if (preset) label.textContent = tlDuration(preset[2]) + ' · ' + label.textContent;
    label.dataset.start = String(Math.round(w.start));
    label.dataset.end = String(Math.round(w.end));
    label.title = 'Each bar covers ' + tlDuration((w.end - w.start) / tlBuckets());
  }
  const out = box.querySelector('[data-tl-out]'), inn = box.querySelector('[data-tl-in]'), reset = box.querySelector('[data-tl-reset]');
  if (out) out.disabled = w.end - w.start >= tlMaxMs() - 1000;
  box.querySelectorAll('[data-tl-preset]').forEach(b => {
    const on = Math.abs((w.end - w.start) - tlMsOf(b.dataset.tlPreset)) < 2000;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  const availability = box.querySelector('[data-tl-availability]');
  if (availability) {
    let text = '';
    const details = [];
    const all = tlAllEvents(), d = isLive() ? ACT.historyData : null;
    const earliest = all.length ? all[0].ts : 0;
    if (earliest) text = 'Data from ' + tlFullTime(earliest);
    else if (!ACT.historyLoading) text = 'No recorded events';
    if (d) {
      for (const r of d.retention || []) {
        if ((r.hours || 0) * 3600e3 < w.end - w.start - 1000) text += ' · ' + r.detail;
        details.push(r.detail);
      }
      if (d.truncated) text += ' · Some history is missing because a source reached its limit';
      if (d.warnings && d.warnings.length) text += ' · ' + d.warnings.join(' ');
      if (d.range === '30d' && earliest && earliest > Date.parse(d.from) + 86400e3 && w.end - w.start > 7 * 86400e3 + 1000)
        text += ' · No earlier events in the last 30 days';
      for (const c of d.coverage || []) if (c.earliest) details.push(c.source + ': from ' + tlFullTime(Date.parse(c.earliest)));
    }
    if (isLive() && ACT.historyLoading) text += (text ? ' · ' : '') + 'Loading history...';
    if (isLive() && ACT.historyError) text += (text ? ' · ' : '') + ACT.historyError;
    if (!isLive()) text = 'Simulated data' + (earliest ? ' from ' + tlFullTime(earliest) : '');
    if (availability.textContent !== text) availability.textContent = text;
    availability.title = [text].concat(details).filter(Boolean).join(String.fromCharCode(10));
  }
  if (reset) reset.disabled = !ACT.zoom;
  if (inn) inn.disabled = w.end - w.start <= TL_MIN + 1;
  box.querySelectorAll('[data-tl-pan]').forEach(b => {
    b.disabled = !tlPanTarget(w, +b.dataset.tlPan * (w.end - w.start) / 2);
  });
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
  const w = tlWindow(), evs = typeof tlaTimelineEvents === 'function' ? tlaTimelineEvents() : tlEvents();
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
      if (cells && cells._tlHtml !== html) {
        if (cells.children.length === n) {
          counts[l].forEach((c, i) => {
            const el = cells.children[i], level = String(tlLevel(c, cuts[l]));
            if (el.dataset.lv !== level) el.dataset.lv = level;
          });
        } else cells.innerHTML = html;
        cells._tlHtml = html;
      }
    }
  }
  lanesEl.dataset.start = String(start); lanesEl.dataset.span = String(span); lanesEl.dataset.n = String(n);
  lanesEl._kinds = kindsAt; lanesEl._agents = agentsAt;
  tlControls();
  if (typeof tlaPaintTimeline === 'function') { tlaPaintTimeline(); tlaSchedule(); }
  tlPaintCursor();
  tlPaintAxis();
  tlObserveAxis();
  if (typeof tlaSyncIdle === 'function') tlaSyncIdle();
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
  return tlIn(tlTs(ev), tlEventsWindow());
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
  if (typeof tlaSchedule === 'function') tlaSchedule();
  document.querySelectorAll('#topo .tl-replay-dot').forEach(e => e.remove());
  document.querySelectorAll('#topo .tl-active, #topo .tl-inactive, #topo .tl-denied').forEach(e => e.classList.remove('tl-active', 'tl-inactive', 'tl-denied'));
  document.querySelectorAll('.tl-replay-card').forEach(e => e.classList.remove('tl-replay-card'));
  document.documentElement.classList.remove('tl-scrubbing');
  const svg = document.getElementById('topo');
  if (svg) { delete svg.dataset.tlTick; delete svg.dataset.tlActive; }
}
function tlPaintTopo() {
  const svg = document.getElementById('topo');
  if (!tlScrubbed()) { tlClearTopo(); return; }
  const w = tlWindow(), span = (w.end - w.start) / tlBuckets();
  const bucket = tlCurrentBucket();
  const all = tlAllEvents();
  const current = all.filter(e => tlIn(e.ts, bucket));
  document.documentElement.classList.add('tl-scrubbing');
  const agents = new Map();
  for (const e of current) {
    if (!e.agent) continue;
    if (!agents.has(e.agent)) agents.set(e.agent, []);
    agents.get(e.agent).push(e);
    /* Workload events are drawn from the agent named by their route. */
    const routeAgent = e.row && e.row.routeInfo ? e.row.routeInfo.agent : '';
    if (routeAgent && routeAgent !== e.agent) {
      if (!agents.has(routeAgent)) agents.set(routeAgent, []);
      agents.get(routeAgent).push(e);
    }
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
            const match = !!e.to && !(e.row && Array.isArray(e.row) && e.row[4] === 3) &&
              (e.to === r.to || (typeof DEST !== 'undefined' && DEST[r.to]?.name === e.to));
            if (match) { seen.add(e); hits.push(e); }
          }
        }
      }
    } else {
      const es = byId.get(line.dataset.a) || [];
      hits = es.filter(e => {
        if (e.row && e.row.routeInfo) {
          const r = e.row.routeInfo;
          const off = r.bypass || r.kind === 'egress';
          return r.to === line.dataset.to && (off ? !line.dataset.gw : (!line.dataset.gw || gwOf(r) === line.dataset.gw));
        }
        return !!e.to && (e.to === line.dataset.to || (typeof DEST !== 'undefined' && DEST[line.dataset.to]?.name === e.to)) &&
          !(e.row && Array.isArray(e.row) && e.row[4] === 3);
      });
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
  if (typeof tlaRender === 'function') tlaRender();
}

function tlScrub(at) {
  ACT.idleReset = false;
  if (!REPLAY || ACT.at == null || ACT.frozen == null) ACT.frozen = Date.now();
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
  if (tlTopoSig !== tlReplaySignature()) repaintTopo();
  tlPaintTopo();
}
let tlLastTick = 0;
function tlPlay() {
  ACT.idleReset = false;
  const w = tlWindow();
  ACT.frozen = ACT.frozen != null && REPLAY && ACT.at != null ? ACT.frozen : w.end;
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
function tlSetWindow(start, end, group = null, selection = false) {
  tlStopPanMomentum();
  ACT.dragWindow = null;
  const previous = ACT.zoom ? { ...ACT.zoom } : null;
  const previousAt = ACT.at;
  const full = tlBounds(), total = tlMaxMs();
  let width = Math.min(total, Math.max(TL_MIN, end - start));
  const centre = (start + end) / 2;
  let a = centre - width / 2, b = centre + width / 2;
  if (a < full.end - total) { a = full.end - total; b = a + width; }
  if (b > full.end) { b = full.end; a = b - width; }
  if (Math.abs(width - tlRangeMs()) < 1000 && Math.abs(b - full.end) < 2000) {
    if (previous) tlPushHistory(previous, previousAt, group);
    tlApplyReset();
    return;
  }
  ACT.idleReset = false;
  const nextStart = Math.round(a), nextEnd = Math.round(b);
  if (previous && previous.start === nextStart && previous.end === nextEnd) {
    if (selection) { ACT.zoom.selection = true; tlRefreshReplay(); } else paintTimeline();
    return;
  }
  tlPushHistory(previous, previousAt, group);
  ACT.zoom = { start: nextStart, end: nextEnd, range: dataRange, selection: !!selection };
  if (ACT.at != null && (ACT.at < ACT.zoom.start || ACT.at > ACT.zoom.end)) {
    ACT.at = Math.max(ACT.zoom.start, Math.min(ACT.zoom.end, ACT.at));
  }
  tlRefreshReplay();
  tlScheduleHistory();
}
function tlZoomAnchor(w, fraction) {
  if (fraction != null) return fraction;
  if (ACT.at != null && ACT.at >= w.start && ACT.at <= w.end) return (ACT.at - w.start) / (w.end - w.start);
  return 1;
}
function tlZoomWindow(w, width, fraction) {
  const anchor = w.start + fraction * (w.end - w.start);
  return [anchor - fraction * width, anchor + (1 - fraction) * width];
}
function tlZoom(factor, fraction, group = null) {
  const w = tlWindow();
  let f = tlZoomAnchor(w, fraction);
  const width = w.end - w.start;
  const next = Math.min(tlMaxMs(), Math.max(TL_MIN, width / factor));
  const base = tlRangeMs();
  // The first step out of a narrower selection returns to the selected range.
  if (factor < 1 && width < base - 1000 && next >= base - 1000) {
    tlSetWindow(tlBounds().start, tlBounds().end, group);
    return;
  }
  if (factor > 1 && fraction == null && ACT.at == null) f = .5;
  const [a, b] = tlZoomWindow(w, next, f);
  tlSetWindow(a, b, group);
}
function tlPreset(key) {
  tlCancelGesture();
  const ms = tlMsOf(key), full = tlBounds();
  let end = tlScrubbed() ? Math.min(full.end, Date.now()) : Date.now();
  // During replay, keep an older playhead in view.
  if (tlScrubbed() && ACT.at < end - ms) end = Math.min(Date.now(), ACT.at + ms / 2);
  tlSetWindow(end - ms, end, null);
}
function tlApplyReset() {
  tlStopPanMomentum();
  ACT.zoom = null;
  clearTimeout(tlFetchTimer);
  clearTimeout(tlPanTimer);
  tlRefreshReplay();
  tlScheduleHistory();
}
function tlResetZoom() {
  tlCancelGesture();
  ACT.idleReset = true;
  if (typeof TLA !== 'undefined') TLA.showIdle = false;
  ACT.zoomHistory = [];
  tlZoomGroup = null;
  tlApplyReset();
}
function tlPreviousZoom() {
  tlCancelGesture();
  tlZoomGroup = null;
  if (!ACT.zoomHistory.length) return false;
  const previous = ACT.zoomHistory.pop();
  if (previous.live) {
    const history = ACT.zoomHistory.slice();
    tlBackLive();
    ACT.zoom = previous.zoom ? { ...previous.zoom } : null;
    ACT.zoomHistory = history;
    paintTimeline();
    tlScheduleHistory();
    return true;
  }
  ACT.zoom = previous.zoom ? { ...previous.zoom } : null;
  ACT.idleReset = false;
  if (ACT.at != null) {
    if (previous.at != null && tlWindowContains(previous.at, tlWindow())) ACT.at = previous.at;
    else if (ACT.zoom && (ACT.at < ACT.zoom.start || ACT.at > ACT.zoom.end)) ACT.at = Math.max(ACT.zoom.start, Math.min(ACT.zoom.end, ACT.at));
  }
  const tip = document.querySelector('[data-tl-tip]'); if (tip) { tip.hidden = true; delete tip.dataset.pinned; }
  paintTimeline();
  if (tlScrubbed()) { paintEvents(true); repaintTopo(); tlPaintTopo(); }
  tlScheduleHistory();
  return true;
}
function tlWindowContains(at, w) { return at >= w.start && at <= w.end; }
function tlBackLive() {
  ACT.idleReset = false;
  if (typeof TLA !== 'undefined') TLA.showIdle = false;
  tlStopPanMomentum();
  clearTimeout(tlPanTimer);
  tlStop(); ACT.at = null; ACT.frozen = null; ACT.zoom = null; ACT.zoomHistory = []; tlZoomGroup = null; ACT.dragWindow = null;
  clearTimeout(tlFetchTimer);
  tlClearTopo();
  setMode('live');
  tlRebuild();
  tlClearTopo();
  if (document.querySelector('[data-tl-topo-note]')) { repaintTopo(); tlClearTopo(); }
  tlTopoSig = '';
  paintEvents(true);
}
function tlRangeChanged() {
  tlStopPanMomentum();
  clearTimeout(tlPanTimer);
  ACT.frozen = null;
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
    if (typeof tlaToggleChip === 'function') tlaToggleChip();
    return;
  }
  if (e.target.closest('[data-tl-live]')) { tlBackLive(); return; }
  const pan = e.target.closest('[data-tl-pan]');
  if (pan) {
    tlStopPanMomentum();
    const w = tlWindow(), direction = pan.dataset.tlPan;
    const hadFocus = document.activeElement === pan;
    tlPan(+direction * (w.end - w.start) / 2);
    const button = document.querySelector('[data-tl-pan="' + direction + '"]');
    if (button?.disabled) {
      const other = document.querySelector('[data-tl-pan="' + (-Number(direction)) + '"]');
      (other && !other.disabled ? other : document.querySelector('#timeline [data-tl-lanes]'))?.focus({ preventScroll:true });
    } else if (hadFocus && button) button.focus({ preventScroll:true });
    return;
  }
  if (e.target.closest('[data-tl-in]')) { tlZoom(2); return; }
  if (e.target.closest('[data-tl-out]')) { tlZoom(.5); return; }
  const preset = e.target.closest('[data-tl-preset]');
  if (preset) { tlPreset(preset.dataset.tlPreset); return; }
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

/* Panning moves the window without changing its width. */
const tlPanGroup = { kind:'pan' };
let tlPanTimer = null, tlPanAnim = 0, tlPanFetching = false, tlPanAgain = false;
let tlPanSegments = [], tlPanSuppressClick = 0, tlPanMonthTried = 0;

function tlPanBounds() {
  const now = Date.now();
  let start = now - tlMaxMs();
  const live = isLive(), d = live ? ACT.historyData : null;
  let earliest = Infinity;
  const take = v => {
    const t = typeof v === 'number' ? v : Date.parse(v || '');
    if (Number.isFinite(t) && t > 0) earliest = Math.min(earliest, t);
  };
  if (d) {
    take(d.earliest);
    for (const s of tlPanSegments) if (s.data) take(s.data.earliest);
    /* A shorter response may hide older data. Allow panning back to discover it. */
    if (d.range !== '30d') earliest = -Infinity;
  } else if (!live) {
    const all = tlAllEvents();
    if (all.length) take(all[0].ts);
  } else earliest = -Infinity;
  if (Number.isFinite(earliest)) start = Math.max(start, earliest);
  return { start, end:now };
}

function tlPanTarget(w, delta) {
  if (!delta) return 0;
  const width = w.end - w.start, b = tlPanBounds();
  let max = b.end - width, min = b.start;
  if (min > max) min = max;
  let target = Math.max(min, Math.min(max, w.start + delta));
  let shift = target - w.start;
  if (delta < 0 && shift < 0) shift = Math.ceil(shift);
  else if (delta > 0 && shift > 0) shift = Math.floor(shift);
  else shift = 0;
  return shift;
}

/* Keep the strip and the element under the finger in place while changing mode. */
function tlPanChangeMode(fn) {
  const old = document.getElementById('timeline');
  const active = document.activeElement;
  let selector = '';
  if (old && active && old.contains(active)) {
    for (const a of active.attributes) if (a.name.startsWith('data-tl-')) { selector = '#timeline [' + a.name + ']'; break; }
  }
  const pg = document.getElementById('page'), scroll = pg ? pg.scrollTop : 0;
  const lanes = old?.querySelector('[data-tl-lanes]');
  const captures = lanes && tlGesture && tlGesture.mode === 'pan' ? tlGesture.id : null;
  fn();
  const next = document.getElementById('timeline');
  if (old && next && old !== next) {
    old.className = next.className;
    old.style.height = next.style.height;
    old.querySelector(':scope > .tl-controls')?.remove();
    const controls = next.querySelector(':scope > .tl-controls');
    if (controls) old.insertBefore(controls, old.querySelector(':scope > [data-tl-tip]'));
    next.replaceWith(old);
  }
  if (pg) pg.scrollTop = scroll;
  if (captures != null && lanes?.isConnected) { try { lanes.setPointerCapture(captures); } catch { /* released */ } }
  if (selector) document.querySelector(selector)?.focus({ preventScroll:true });
  else if (active && active.isConnected && document.activeElement !== active && old?.contains(active)) active.focus({ preventScroll:true });
}

function tlStopPanMomentum() {
  if (tlPanAnim) cancelAnimationFrame(tlPanAnim);
  tlPanAnim = 0;
}

function tlPan(delta, gesture = null) {
  const current = ACT.zoom && ACT.zoom.range === dataRange ? { start:ACT.zoom.start, end:ACT.zoom.end } :
    (gesture && gesture.window ? { ...gesture.window } : { ...tlWindow() });
  const shift = tlPanTarget(current, delta);
  if (!shift) return false;
  const previous = ACT.zoom ? { ...ACT.zoom } : null;
  const previousAt = ACT.at, wasLive = !tlScrubbed();
  const now = Date.now();
  const grouped = tlZoomGroup && tlZoomGroup.key === tlPanGroup &&
    (now - tlZoomGroup.at < 1000 || (gesture && tlZoomGroup.gesture === gesture));
  if (!grouped) {
    ACT.zoomHistory.push({ zoom:previous, at:previousAt, live:wasLive });
    if (ACT.zoomHistory.length > 100) ACT.zoomHistory.shift();
    tlZoomGroup = { key:tlPanGroup, at:now, gesture };
  } else {
    tlZoomGroup.at = now;
    if (gesture) tlZoomGroup.gesture = gesture;
  }
  ACT.idleReset = false;
  ACT.dragWindow = null;
  ACT.zoom = { start:current.start + shift, end:current.end + shift, range:dataRange, selection:!!previous?.selection };
  if (typeof tlaClosePop === 'function') tlaClosePop();
  const tip = document.querySelector('#timeline [data-tl-tip]');
  if (tip) { tip.hidden = true; delete tip.dataset.pinned; }

  if (wasLive) {
    ACT.frozen = now;
    ACT.at = Math.min(now, (ACT.zoom.start + ACT.zoom.end) / 2);
    tlPanChangeMode(() => setMode('replay'));
  } else {
    ACT.at = Math.max(ACT.zoom.start, Math.min(ACT.zoom.end, Date.now(), ACT.at + shift));
    ACT.frozen = Math.max(ACT.frozen || 0, ACT.zoom.end);
  }
  tlRefreshReplay();
  tlSchedulePanHistory();
  return true;
}
function tlSchedulePanHistory() {
  clearTimeout(tlPanTimer);
  if (isLive()) tlPanTimer = setTimeout(tlFetchPanHistory, 400);
}

function tlMergePanSegment(d, h) {
  const from = Date.parse(h.from), to = Date.parse(h.to);
  const partial = h.truncated || (h.warnings || []).length > 0 || h.memory;
  const key = r => [tlTs(r), r[1], r[2], r[3], r[4], r[5], r[9], r[10]].join('|');
  const fresh = (h.events || []).map(tlLiveArray);
  const inside = r => { const t = tlTs(r); return t >= from && t <= to; };
  let kept = partial ? d.rows.slice() : d.rows.filter(r => !inside(r));
  if (partial) {
    /* Remove the same number of matching existing rows before adding this response. */
    const counts = new Map();
    for (const r of fresh) counts.set(key(r), (counts.get(key(r)) || 0) + 1);
    kept = kept.filter(r => {
      const k = key(r), n = counts.get(k) || 0;
      if (n && inside(r)) { counts.set(k, n - 1); return false; }
      return true;
    });
  }
  /* Append details so an open event sheet keeps its original row. */
  for (const r of fresh) { r.tlIndex = TL_DETAIL + tlHistoryDetail.length; tlHistoryDetail.push(r); }
  const rows = kept.concat(fresh).sort((a, b) => tlTs(b) - tlTs(a));
  const merge = (a = [], b = []) => {
    const m = new Map((a || []).map(x => [x.id, x]));
    for (const x of b || []) if (!m.has(x.id)) m.set(x.id, x);
    return [...m.values()];
  };
  let earliest = d.earliest;
  if (h.earliest && (!earliest || Date.parse(h.earliest) < Date.parse(earliest))) earliest = h.earliest;
  const joined = from <= Date.parse(d.from) && to >= Date.parse(d.from) - 1000;
  return { ...d, rows, earliest, from:joined ? h.from : d.from,
    servers:merge(d.servers, h.servers), llms:merge(d.llms, h.llms) };
}

function tlFetchPanHistory() {
  if (!isLive()) return;
  if (!ACT.historyData) { tlFetchHistory(); return; }
  if (tlPanFetching || tlPending) { tlPanAgain = true; if (!tlPanFetching) tlSchedulePanHistory(); return; }
  const w = tlWindow(), d = ACT.historyData, now = Date.now();
  const from = Math.floor(w.start), to = Math.ceil(Math.min(w.end, now));
  if (from >= to) return;
  /* Find the beginning of the recorded data before clamping to it. */
  const known = Date.parse(d.earliest || '');
  if (d.range !== '30d' && (from < Date.parse(d.from) || !known || from <= known) && Date.now() - tlPanMonthTried > 60000) {
    tlPanMonthTried = Date.now();
    tlFetchHistory(true, '30d');
    tlPanAgain = true;
    tlSchedulePanHistory();
    return;
  }
  const fetched = tlPanSegments.some(s => s.from <= from && s.to >= to && now - s.at < 60000);
  if (fetched) return;
  const loaded = Date.parse(d.from) <= from && to <= Date.parse(d.to) + 1000;
  if (loaded && !d.truncated && !(d.warnings || []).length && now - d.fetched < 60000) return;
  tlPanFetching = true;
  tlPanAgain = false;
  const url = 'api/timeline?from=' + encodeURIComponent(new Date(from).toISOString()) + '&to=' + encodeURIComponent(new Date(to).toISOString());
  fetch(url, { cache:'no-store', signal:AbortSignal.timeout(130000) })
    .then(r => r.ok ? r.json() : null)
    .then(h => {
      if (!h || !Array.isArray(h.events)) throw new Error('history unavailable');
      if (!isLive() || !ACT.historyData) return;
      tlPanSegments.push({ from, to, at:Date.now(), data:h });
      if (tlPanSegments.length > 20) tlPanSegments.shift();
      ACT.historyData = tlMergePanSegment(ACT.historyData, h);
      ACT.historyError = '';
    })
    .catch(() => { ACT.historyError = 'History for this part of the timeline is unavailable; showing the events already loaded.'; })
    .finally(() => {
      tlPanFetching = false;
      tlCache = null;
      tlRefreshReplay();
      if (tlPanAgain) { tlPanAgain = false; tlSchedulePanHistory(); }
    });
}

function tlPanMomentum(g) {
  const v = g.velocity || 0;
  if (Math.abs(v) < .35 || performance.now() - (g.lastTime || 0) > 100) return;
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const pixels = Math.max(-g.plotWidth * .2, Math.min(g.plotWidth * .2, v * 120));
  const total = -pixels / Math.max(1, g.plotWidth) * (g.window.end - g.window.start);
  const began = performance.now();
  let applied = 0;
  const step = now => {
    tlPanAnim = 0;
    const t = Math.min(1, (now - began) / 220);
    const at = total * (1 - Math.pow(1 - t, 3));
    const delta = Math.round(at - applied);
    if (delta) {
      applied += delta;
      if (!tlPan(delta, g)) return;
    }
    if (t < 1) tlPanAnim = requestAnimationFrame(step);
  };
  tlPanAnim = requestAnimationFrame(step);
}

/* Mouse: click selects a time, drag selects a window.
   Touch: a horizontal swipe pans; a vertical swipe scrolls; hold for 300 ms and then drag to select a window; pinch to zoom. */
const tlTouches = new Map();
let tlGesture = null, tlPinch = null;
const tlWheelGroup = { kind: 'wheel' };
function tlClearSelection() {
  document.querySelectorAll('#timeline .tl-selection, #timeline .tl-brush-label').forEach(e => e.remove());
  document.getElementById('timeline')?.classList.remove('tl-selecting');
}
function tlCancelGesture() {
  tlStopPanMomentum();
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
  if (typeof TLA !== 'undefined' && TLA.pop) {
    if (!pinned) return;
    tlaClosePop();
  }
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
  if (e.target instanceof Element && e.target.closest('[data-tl-tip].tla-pop')) return;
  tlStopPanMomentum();
  tlPanSuppressClick = 0;
  const labelOnly = e.target instanceof Element && e.target.closest('[data-tla-filter], [data-tla-more]');
  if (labelOnly && (e.pointerType !== 'touch' || labelOnly.matches('[data-tla-more]'))) return;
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
  const g = { labelOnly:!!labelOnly, window: initialWindow, id: e.pointerId, type: e.pointerType, x: e.clientX, y: e.clientY, currentX: e.clientX, start: tlTimeAt(lanes, e.clientX), current: tlTimeAt(lanes, e.clientX), armed: e.pointerType !== 'touch', moved: false, timer: 0 };
  tlGesture = g;
  ACT.dragWindow = initialWindow;
  ACT.dragRange = dataRange;
  if (e.pointerType !== 'touch' || !labelOnly) {
    if (e.pointerType === 'touch') g.timer = setTimeout(() => {
      if (tlGesture !== g) return;
      g.armed = true; g.timer = 0;
      document.getElementById('timeline')?.classList.add('tl-selecting');
      tlSelection(g);
    }, 300);
    else {
    try { lanes.setPointerCapture(e.pointerId); } catch { /* pointer already released */ }
    }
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
      const width = Math.min(tlMaxMs(), Math.max(TL_MIN, (w.end - w.start) / ratio));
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
    if (g.type === 'touch' && g.mode === 'vertical') return;
    if (g.type === 'touch' && !g.armed && !g.mode) {
      if (Math.hypot(dx, dy) < 10) return;
      clearTimeout(g.timer); g.timer = 0;
      if (dx > dy) {
        g.mode = 'pan';
        ACT.dragWindow = null;
        g.plotWidth = Math.max(1, tlPlot(lanes).width);
        g.lastX = g.x; g.lastTime = performance.now(); g.velocity = 0;
        try { lanes.setPointerCapture(e.pointerId); } catch { /* pointer already released */ }
      } else {
        g.mode = 'vertical';
        ACT.dragWindow = null;
        paintTimeline();
        return;
      }
    }
    if (g.mode === 'pan') {
      const now = performance.now(), elapsed = now - g.lastTime;
      if (elapsed > 0) {
        const velocity = (e.clientX - g.lastX) / elapsed;
        g.velocity = g.velocity ? g.velocity * .35 + velocity * .65 : velocity;
      }
      g.lastX = e.clientX; g.lastTime = now;
      const width = g.window.end - g.window.start;
      const current = ACT.zoom && ACT.zoom.range === dataRange ? ACT.zoom : g.window;
      const wanted = g.window.start - (e.clientX - g.x) / g.plotWidth * width;
      tlPan(Math.round(wanted - current.start), g);
      if (e.cancelable) e.preventDefault();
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
  if (typeof TLA !== 'undefined' && TLA.pop && !tip.hidden && tip.classList.contains('tla-pop')) return;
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
  if (g.mode === 'pan' || g.mode === 'vertical') {
    tlPanSuppressClick = Date.now() + 700;
    paintTimeline();
    if (g.mode === 'pan') {
      const width = g.window.end - g.window.start;
      const current = ACT.zoom && ACT.zoom.range === dataRange ? ACT.zoom : g.window;
      const wanted = g.window.start - (e.clientX - g.x) / g.plotWidth * width;
      tlPan(Math.round(wanted - current.start), g);
      tlPanMomentum(g);
    }
    return;
  }
  if (g.labelOnly) { paintTimeline(); return; }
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
    tlSetWindow(a, b, null, true);
  } else {
    const bucket = tlBucket(lanes, e.clientX);
    const at = g.window.start + tlFraction(lanes, e.clientX) * (g.window.end - g.window.start);
    tlScrub(at);
    if (typeof tlaOpenPop === 'function' && !RECORDED) tlaOpenPop(bucket);
    else tlShowBucket(bucket, true);
  }
});
document.addEventListener('pointercancel', e => {
  tlTouches.delete(e.pointerId);
  if (!tlTouches.size) tlPinch = null;
  if (!tlGesture || tlGesture.id === e.pointerId) tlCancelGesture();
});
addEventListener('blur', () => { tlTouches.clear(); tlPinch = null; tlCancelGesture(); });
document.addEventListener('touchmove', e => {
  if (e.touches.length && (tlPinch || (tlGesture && tlGesture.type === 'touch' && (tlGesture.armed || tlGesture.mode === 'pan')) ||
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
document.addEventListener('click', e => {
  if (tlPanSuppressClick && Date.now() < tlPanSuppressClick && e.detail > 0 &&
      e.target instanceof Element && e.target.closest('#timeline [data-tl-lanes]')) {
    tlPanSuppressClick = 0;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}, true);

document.addEventListener('wheel', e => {
  const lanes = e.target instanceof Element ? e.target.closest('[data-tl-lanes]') : null;
  if (lanes && !(e.ctrlKey || e.metaKey)) {
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? Math.max(1, tlPlot(lanes).width) : 1;
    let delta = 0;
    if (e.shiftKey) delta = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) || e.deltaX;
    else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) delta = e.deltaX;
    if (delta) {
      e.preventDefault();
      tlStopPanMomentum();
      const w = tlWindow();
      tlPan(Math.round(delta * scale / Math.max(1, tlPlot(lanes).width) * (w.end - w.start)));
    }
    return;
  }
  if (!lanes || !(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
  if (!delta) return;
  const factor = Math.exp(-Math.max(-300, Math.min(300, delta)) * .005);
  tlZoom(factor, tlFraction(lanes, e.clientX), tlWheelGroup);
}, { passive: false });
addEventListener('resize', () => { if (document.getElementById('timeline')) { tlPaintCursor(); tlPaintAxis(); } });
document.addEventListener('keydown', e => {
  if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (view !== 'overview' || !(e.target instanceof Element) || !e.target.matches('#timeline [data-tl-lanes]')) return;
  if ((typeof sheet !== 'undefined' && sheet) || (typeof palette !== 'undefined' && palette) || (typeof stack !== 'undefined' && stack.length)) return;
  tlStopPanMomentum();
  const w = tlWindow();
  tlPan((e.key === 'ArrowLeft' ? -1 : 1) * (w.end - w.start) / 2);
  e.preventDefault();
  e.stopImmediatePropagation();
});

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


/* ---------- replay window ---------- */
let tlHistoryDetail = [];
const TL_DETAIL = 1000000;
function tlDetailEvent(i) {
  i = +i;
  return i >= TL_DETAIL ? tlHistoryDetail[i - TL_DETAIL] : (typeof EVENTS !== 'undefined' ? EVENTS[i] : undefined);
}
function tlDetailIndex(e) {
  const i = EVENTS.indexOf(e);
  if (i >= 0) return i;
  return e.tlIndex ?? -1;
}

function tlLiveArray(e) {
  const d = new Date(e.ts);
  const date = d.toLocaleDateString('en-GB', { day:'numeric', month:'short' });
  const row = [date + ' ' + hhmmss(e.ts), e.agent, e.title || '', [e.detail || '', e.ms ? msText(e.ms) : '', e.tokens ? e.tokens.toLocaleString('en-GB') + ' tokens' : ''].filter(Boolean).join(' · '),
    e.kind, e.to || '', e.item || '', e.traceId || '', e.ms || 0, e.tokens || 0, e.spanId || '', e.session || '', e.ts || '',
    e.agentId ? { agent:e.agentId, uid:e.agentUid || '', session:e.agentSession || '', source:e.identitySource || '' } : e.identitySource ? { agent:'', uid:'', session:'', source:e.identitySource } : null,
    e.caller || null];
  row.routeInfo = e.route || null;
  return row;
}

let tlReplayCache = null;
function tlReplayRows() {
  const data = isLive() ? ACT.historyData : null;
  if (!data) return EVENTS;
  const c = tlReplayCache;
  if (c && c.data === data && c.events === EVENTS && c.n === EVENTS.length && c.ctx === CTX) return c.rows;
  const end = Date.parse(data.to);
  const key = e => [Date.parse(e[12] || '') || 0, e[1], e[5] || '', e[4], e[10] || ''].join('|');
  let rows = CTX ? data.rows.filter(e => e[1] === CTX) : data.rows.slice();
  const seen = new Set();
  /* Keep recent feed events that arrived after the history response. */
  for (const e of EVENTS) {
    const t = tlTs(e);
    if (t > end && !seen.has(key(e))) { seen.add(key(e)); rows.push(e); }
  }
  rows.sort((a, b) => tlTs(b) - tlTs(a));
  tlReplayCache = { data, events:EVENTS, n:EVENTS.length, ctx:CTX, rows };
  return rows;
}

function tlCurrentBucket() {
  const w = tlWindow(), n = tlBuckets(), span = (w.end - w.start) / n;
  if (ACT.at == null) return { ...w, last:true, outside:false };
  const outside = ACT.at < w.start || ACT.at > w.end;
  const i = Math.max(0, Math.min(n - 1, Math.floor((ACT.at - w.start) / span)));
  return { start:w.start + i * span, end:i === n - 1 ? w.end : w.start + (i + 1) * span, i, last:i === n - 1, outside };
}
const tlIn = (t, w) => !!t && !w.outside && t >= w.start && (w.last ? t <= w.end : t < w.end);
function tlBucketRows() {
  const b = tlCurrentBucket();
  return tlReplayRows().filter(e => tlIn(tlTs(e), b));
}
function tlEventsWindow() {
  if (!tlScrubbed()) return null;
  const w = tlWindow();
  if (ACT.zoom && ACT.zoom.selection) return { start:w.start, end:w.end, last:true, selection:true };
  const b = tlCurrentBucket(), span = (w.end - w.start) / tlBuckets();
  const start = Math.max(w.start, b.start - span), end = Math.min(w.end, b.end + span);
  return { start, end, last:end >= w.end, outside:b.outside };
}
function tlWindowShort(w) {
  const o = { hour:'2-digit', minute:'2-digit', hour12:false };
  if (w.end - w.start < 10 * 60000) o.second = '2-digit';
  const f = t => new Date(t).toLocaleTimeString('en-GB', o);
  const day = t => new Date(t).toLocaleDateString('en-GB', { day:'numeric', month:'short' });
  return day(w.start) + ' ' + f(w.start) + ' to ' + (day(w.start) === day(w.end) ? '' : day(w.end) + ' ') + f(w.end);
}

function tlEventRoute(e) {
  if (e.routeInfo) return { ...e.routeInfo, via:[...(e.routeInfo.via || [])], calls:1 };
  const agent = e[1], to = e[5], kind = e[4];
  if (kind === 3 || !to) return null;
  const candidates = [...ROUTES, ...(typeof ALLROUTES !== 'undefined' && ALLROUTES !== ROUTES ? ALLROUTES : [])];
  const same = candidates.filter(r => r.agent === agent && (r.to === to || DEST[r.to]?.name === to));
  const base = same.find(r => !!r.denied === (kind === 1) && r.item === e[6]) || same.find(r => !!r.denied === (kind === 1)) || same[0];
  const dest = base ? base.to : to;
  const d = DEST[dest] || {};
  const rkind = base?.kind || (String(dest).startsWith('llm-') || /^LLM call/.test(e[2] || '') || d.type === 'llm' ? 'llm' :
    String(dest).startsWith('a2a-') ? 'a2a' : String(dest).startsWith('egress-') ? 'egress' : 'mcp');
  const bypass = kind === 2 || !!(base && base.bypass);
  const r = base ? { ...base } : { agent, to:dest, kind:rkind, item:e[6] || '', via:bypass || rkind === 'egress' ? [] : [D.gateways[0]?.id || GW] };
  r.calls = 1; r.errors = 0; r.bypass = bypass; r.via = bypass ? [] : [...(r.via || [])];
  delete r.sources;
  if (kind === 1) r.denied = base?.denied ? { ...base.denied } : { at:rkind === 'egress' || bypass ? 'egress' : (r.via[0] || GW), policy:e[3] || '' };
  else delete r.denied;
  return r;
}

let tlReplayRendering = false;
function tlReplayModelData() {
  const saved = { ROUTES, BY, AGENTS, A, DEST, M, TOTAL, DENIED, TOOLCALLS };
  const bucket = tlCurrentBucket(), rows = tlBucketRows();
  const dests = { ...DEST };
  const addDest = (id, r) => {
    if (!id || dests[id]) return;
    const data = ACT.historyData;
    const llm = data?.llms?.find(l => l.id === id), server = data?.servers?.find(s => s.id === id);
    if (llm || r.kind === 'llm' && !r.bypass) dests[id] = { name:'LLM · ' + (llm?.name || id), sub:llm?.backend || '', icon:'spark', type:'llm' };
    else if (server) dests[id] = { name:server.name, sub:'', icon:'tool', type:'mcp', allowed:server.allowed };
    else if (id.startsWith('a2a-')) dests[id] = { name:id.slice(4), sub:'agent, over A2A', icon:'bot', type:'a2a' };
    else if (r.bypass) dests[id] = { name:r.item || id, sub:'reached without agentgateway', icon:'link', type:'bypass' };
    else if (r.kind === 'egress') dests[id] = { name:r.item || id, sub:'', icon:'link', type:'egress' };
    else dests[id] = { name:r.item || id, sub:'', icon:'tool', type:r.kind || 'mcp' };
  };
  const map = new Map(), historical = new Map(ROUTES.filter(r => r.historicalGateway).map(r => [r.to, true]));
  for (const e of rows) {
    if (CTX && e[1] !== CTX) continue;
    const r = tlEventRoute(e);
    if (!r || !A[r.agent]) continue;
    if (historical.has(r.to) || DEST[r.to]?.historicalGateway) r.historicalGateway = true;
    addDest(r.to, r);
    r.ask = r.item;
    const k = [r.agent, r.to, r.item, (r.via || []).join(','), r.denied ? r.denied.at + '|' + r.denied.policy : '', !!r.bypass].join('|');
    if (map.has(k)) {
      const have = map.get(k); have.calls++; have.errors += r.errors || 0;
      if (e[12] && (!have.last || Date.parse(e[12]) > Date.parse(have.last))) have.last = e[12];
    } else {
      r.last = e[12] || new Date(tlTs(e)).toISOString();
      map.set(k, r);
    }
  }
  ROUTES = [...map.values()];
  BY = { agent:new Map(), to:new Map(), tool:new Map() };
  const put = (x, k, v) => { const l = x.get(k); if (l) l.push(v); else x.set(k, [v]); };
  for (const r of ROUTES) { put(BY.agent, r.agent, r); put(BY.to, r.to, r); put(BY.tool, r.to + ':' + r.item, r); }
  DEST = dests;
  AGENTS = saved.AGENTS.map(a => {
    const r = routesOf(a.id);
    const copy = Object.defineProperties({}, Object.getOwnPropertyDescriptors(a));
    copy.calls = callsOf(r); copy.denied = denOf(r); copy.bypass = callsOf(r.filter(x => x.bypass));
    return copy;
  });
  A = Object.fromEntries(AGENTS.map(a => [a.id, a]));
  M = { ...saved.M, span:'replay interval ' + tlWindowShort(bucket), range:'replay' };
  TOTAL = callsOf(ROUTES); DENIED = denOf(ROUTES); TOOLCALLS = callsOf(ROUTES.filter(isMCP));
  return { saved, bucket, rows };
}
function tlWithReplay(fn) {
  if (tlReplayRendering || !tlScrubbed() || (typeof RECORDED !== 'undefined' && RECORDED)) return fn();
  const info = tlReplayModelData();
  tlReplayRendering = true;
  try { return fn(info); }
  finally {
    ({ ROUTES, BY, AGENTS, A, DEST, M, TOTAL, DENIED, TOOLCALLS } = info.saved);
    tlReplayRendering = false;
  }
}
function topology() {
  return tlWithReplay(info => {
    const html = topologyDraw();
    if (!info) return html;
    const { bucket, rows } = info;
    const requests = TOTAL;
    const loading = isLive() && ACT.historyLoading && !ACT.historyData;
    let text = 'Replay · Counts for ' + tlWindowShort(bucket) + ' · ' + reqs(requests);
    if (loading) text += ' · Loading history...';
    else if (!rows.length) text += ' · Nothing happened at this time.';
    else if (!requests) text = 'Replay · ' + tlWindowShort(bucket) + ' · No requests at this time. ' + plural(rows.length, 'event') + ' in Events.';
    const note = '<div class="tl-topo-note' + (!rows.length ? ' tl-topo-empty' : '') + '" data-tl-topo-note data-start="' + Math.round(bucket.start) + '" data-end="' + Math.round(bucket.end) + '" data-events="' + rows.length + '">' + esc(text) + '</div>';
    const at = html.indexOf('<div class="topoctl">');
    return at >= 0 ? html.slice(0, at) + note + html.slice(at) : html;
  });
}
let tlTopoSig = '';
function tlReplaySignature() {
  if (!tlScrubbed()) return '';
  const b = tlCurrentBucket();
  return [Math.round(b.start), Math.round(b.end), !!ACT.historyLoading, CTX].join('|');
}

/* Drag the time axis: up to zoom out, down to zoom in, sideways to pan. */
let tlAxisDrag = null;
document.addEventListener('pointerdown', e => {
  const axis = e.target instanceof Element ? e.target.closest('#timeline [data-tl-axis]') : null;
  if (!axis || (e.pointerType === 'mouse' && e.button !== 0)) return;
  tlAxisDrag = { id:e.pointerId, x:e.clientX, y:e.clientY, window:{ ...tlWindow() }, fraction:tlFraction(document.querySelector('#timeline [data-tl-lanes]'), e.clientX), mode:'', moved:false };
  try { axis.setPointerCapture(e.pointerId); } catch { /* pointer already released */ }
});
document.addEventListener('pointermove', e => {
  const g = tlAxisDrag;
  if (!g || g.id !== e.pointerId) return;
  const dx = e.clientX - g.x, dy = e.clientY - g.y;
  if (!g.moved && Math.hypot(dx, dy) < 6) return;
  g.moved = true;
  if (!g.mode) g.mode = Math.abs(dy) >= Math.abs(dx) ? 'zoom' : 'pan';
  const w = g.window, span = w.end - w.start;
  if (g.mode === 'zoom') {
    const width = Math.min(tlMaxMs(), Math.max(TL_MIN, span * Math.exp(-dy / 45)));
    const f = tlZoomAnchor(w, tlScrubbed() ? g.fraction : null);
    const [a, b] = tlZoomWindow(w, width, f);
    tlSetWindow(a, b, g);
  } else {
    const lanes = document.querySelector('#timeline [data-tl-lanes]');
    const pw = lanes ? tlPlot(lanes).width : 1;
    const shift = -dx / Math.max(1, pw) * span;
    const current = tlWindow();
    tlPan(Math.round(w.start + shift - current.start), g);
  }
  if (e.cancelable) e.preventDefault();
});
const tlAxisEnd = e => { if (tlAxisDrag && tlAxisDrag.id === e.pointerId) tlAxisDrag = null; };
document.addEventListener('pointerup', tlAxisEnd);
document.addEventListener('pointercancel', tlAxisEnd);
