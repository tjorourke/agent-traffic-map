/* Activity timeline above the Topology. Replay shows it on the Overview.
   Expanded: Agents, MCP and LLM lanes. Collapsed: one combined lane.
   Intensity is relative to the selected range, by quantiles of the non-empty buckets. */
const TL_KEY = 'afv5.timeline';
const ACT = { open: true, at: null, playing: false, speed: 1, timer: null, hist: null, histRange: '' };
try { ACT.open = localStorage.getItem(TL_KEY) !== '0'; } catch { /* default open */ }
const tlRangeMs = () => ({ '1h': 3600e3, '24h': 86400e3, '7d': 7 * 86400e3 }[typeof dataRange === 'string' ? dataRange : '7d'] || 86400e3);
const tlBuckets = () => ({ '1h': 60, '24h': 96, '7d': 84 }[typeof dataRange === 'string' ? dataRange : '7d'] || 96);
function tlKind(ev) {
  if (Array.isArray(ev)) return typeof eventType === 'function' ? eventType(ev) : 'mcp';
  const kind = ev.kind, detail = ev.detail || '', title = ev.title || '', to = ev.to || ev.target || '';
  if (kind === 3 || detail === 'Agent Substrate' || ev.stage === 'substrate') return 'agents';
  if (String(to).startsWith('llm-') || /^LLM call/.test(title) || ev.flowType === 'llm') return 'llm';
  if (ev.flowType === 'a2a' || String(to).startsWith('a2a-')) return 'agents';
  return 'mcp';
}
function tlAgent(ev) { return Array.isArray(ev) ? ev[1] : (ev.agent || ev.actor || ''); }
function tlTs(ev) {
  if (Array.isArray(ev)) return Date.parse(ev[13] || '') || 0;
  return Date.parse(ev.ts || '') || 0;
}
function tlLoadHistory() {
  if (!isLive() || ACT.histRange === dataRange) return;
  ACT.histRange = dataRange;
  fetch('api/snapshot?limit=4000', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(d => {
    if (!d || !Array.isArray(d.events)) return;
    ACT.hist = d.events;
    if (view === 'overview') paintTimeline();
  }).catch(() => { /* timeline falls back to the Events feed */ });
}
function tlEvents() {
  const src = ACT.hist && ACT.hist.length ? ACT.hist : EVENTS;
  const end = Date.now(), start = end - tlRangeMs();
  return src.map(ev => ({ ts: tlTs(ev), kind: tlKind(ev), agent: tlAgent(ev), denied: Array.isArray(ev) ? ev[4] === 1 : ev.verdict === 'deny' || ev.kind === 1 })).filter(e => e.ts >= start && e.ts <= end + 60000);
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
function timelinePanel() {
  if (view !== 'overview') return '';
  tlLoadHistory();
  const open = ACT.open;
  const h = open ? 46 : 14;
  document.documentElement.classList.toggle('tl-open', open); document.documentElement.classList.toggle('tl-shut', !open);
  return `<div class="abs glass timeline${open ? '' : ' shut'}" id="timeline" style="left:calc(348px + var(--dx,0px) * .18);top:318px;width:calc(1196px + var(--dx,0px) * .57);height:${h}px">
    <button type="button" class="tl-toggle" data-tl-toggle aria-expanded="${open}" title="${open ? 'Collapse' : 'Expand'} the activity timeline">${open ? '▾' : '▸'}</button>
    <div class="tl-lanes" data-tl-lanes></div>
    <div class="tl-legend" aria-hidden="true"><i data-l="0"></i><i data-l="1"></i><i data-l="2"></i><i data-l="3"></i><span>none low med high</span></div>
    ${(REPLAY || RECORDED) ? `<div class="tl-play"><button type="button" class="pill" data-tl-play>${ACT.playing ? 'Pause' : 'Play'}</button>${[1, 10, 60].map(s => `<button type="button" class="pill${ACT.speed === s ? ' on' : ''}" data-tl-speed="${s}">${s}x</button>`).join('')}<button type="button" class="pill" data-tl-live>Back to live</button><span class="tl-when" data-tl-when></span></div>` : ''}${(typeof RECORDED !== 'undefined' && RECORDED) ? '' : `<button type="button" class="pill tl-recorded" data-recorded title="Step through a recorded trace">Recorded trace</button>`}
    <div class="tl-tip" data-tl-tip hidden></div>
  </div>`;
}
function paintTimeline() {
  const box = document.getElementById('timeline'); if (!box) return;
  const lanesEl = box.querySelector('[data-tl-lanes]'); if (!lanesEl) return;
  const evs = tlEvents();
  const end = Date.now(), start = end - tlRangeMs(), n = tlBuckets(), span = (end - start) / n;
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
  lanesEl.innerHTML = lanes.map(l => `<div class="tl-lane" data-lane="${l}">${ACT.open ? `<span>${l === 'agents' ? 'Agents' : l.toUpperCase()}</span>` : ''}<div class="tl-cells">${counts[l].map((c, i) => `<i data-i="${i}" data-lv="${tlLevel(c, cuts[l])}"></i>`).join('')}</div></div>`).join('');
  lanesEl.dataset.start = String(start); lanesEl.dataset.span = String(span); lanesEl.dataset.n = String(n);
  lanesEl._kinds = kindsAt; lanesEl._agents = agentsAt;
  const mark = box.querySelector('.tl-cursor');
  mark?.remove();
  if (ACT.at != null) {
    const x = Math.max(0, Math.min(1, (ACT.at - start) / (end - start)));
    const c = document.createElement('b'); c.className = 'tl-cursor'; c.style.left = (x * 100) + '%';
    lanesEl.appendChild(c);
  }
  const when = box.querySelector('[data-tl-when]');
  if (when) when.textContent = ACT.at == null ? 'Live' : new Date(ACT.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function tlTimeAt(lanesEl, clientX) {
  const r = lanesEl.getBoundingClientRect();
  const f = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
  const start = +lanesEl.dataset.start, n = +lanesEl.dataset.n, span = +lanesEl.dataset.span;
  return start + f * n * span;
}
function tlScrub(at) {
  ACT.at = at;
  if (!REPLAY) setMode('replay');
  paintTimeline();
  paintEvents(true);
  if (typeof repaintTopo === 'function') repaintTopo();
}
function tlStop() { if (ACT.timer) { clearInterval(ACT.timer); ACT.timer = null; } ACT.playing = false; }
function tlBackLive() {
  tlStop(); ACT.at = null;
  setMode('live');
  const old = document.getElementById('timeline'); if (old) { old.outerHTML = timelinePanel(); paintTimeline(); }
}
const tlScrubbed = () => REPLAY && ACT.at != null;
function tlEventVisible(ev) {
  if (!tlScrubbed()) return true;
  const ts = tlTs(ev);
  return !ts || ts <= ACT.at;
}
document.addEventListener('click', e => {
  if (e.target.closest('[data-tl-toggle]')) {
    ACT.open = !ACT.open;
    try { localStorage.setItem(TL_KEY, ACT.open ? '1' : '0'); } catch { /* not saved */ }
    const old = document.getElementById('timeline'); if (old) { old.outerHTML = timelinePanel(); paintTimeline(); }
    return;
  }
  if (e.target.closest('[data-tl-live]')) { tlBackLive(); return; }
  const sp = e.target.closest('[data-tl-speed]');
  if (sp) { ACT.speed = +sp.dataset.tlSpeed; if (ACT.playing) { tlStop(); e.target.closest('[data-tl-play]'); } paintTimeline(); return; }
  if (e.target.closest('[data-tl-play]')) {
    if (ACT.playing) { tlStop(); paintTimeline(); return; }
    if (ACT.at == null) ACT.at = Date.now() - tlRangeMs();
    ACT.playing = true;
    ACT.timer = setInterval(() => {
      ACT.at += 1000 * ACT.speed;
      if (ACT.at >= Date.now()) { ACT.at = Date.now(); tlStop(); }
      paintTimeline(); paintEvents(true);
    }, 1000);
    paintTimeline();
  }
});
let tlDrag = false;
document.addEventListener('pointerdown', e => {
  const lanes = e.target.closest('[data-tl-lanes]'); if (!lanes) return;
  tlDrag = true;
  tlScrub(tlTimeAt(lanes, e.clientX));
});
document.addEventListener('pointermove', e => {
  const lanes = document.querySelector('[data-tl-lanes]');
  const tip = document.querySelector('[data-tl-tip]');
  if (tlDrag && lanes) { ACT.at = tlTimeAt(lanes, e.clientX); paintTimeline(); paintEvents(true); return; }
  if (!tip || !lanes) return;
  const cell = e.target.closest('[data-tl-lanes] i[data-i]');
  if (!cell) { tip.hidden = true; return; }
  const i = +cell.dataset.i, start = +lanes.dataset.start, span = +lanes.dataset.span;
  const a = new Date(start + i * span), b = new Date(start + (i + 1) * span);
  const k = lanes._kinds?.[i] || { agents: 0, mcp: 0, llm: 0 };
  const top = [...(lanes._agents?.[i] || new Map()).entries()].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([name, c]) => `${name} ${c}`);
  const fmt = d => d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  tip.hidden = false;
  tip.textContent = `${fmt(a)} – ${fmt(b)} · Agents ${k.agents} · MCP ${k.mcp} · LLM ${k.llm}${top.length ? ' · ' + top.join(', ') : ''}`;
});
document.addEventListener('pointerup', () => { tlDrag = false; });
