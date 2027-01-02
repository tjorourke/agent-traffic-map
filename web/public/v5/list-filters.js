/* Search, sort and filter by name, cluster and namespace for the MCP and Agents views,
   and one time period picker shared with the Overview range and the timeline.
   State lives in the page address. A restored combination that matches nothing is cleared. */

/* ---------- time period ---------- */
const LF_PERIODS = [['1h', 'Last hour', 3600e3], ['24h', '24 hours', 86400e3], ['7d', '7 days', 7 * 86400e3], ['30d', '30 days', 30 * 86400e3]];
const LF = { from: '', to: '', earliest: 0, hist: null, histKey: '', histLoading: false, tokens: null, tokensKey: '', restored: true };
const lfMs = k => (LF_PERIODS.find(p => p[0] === k) || [])[2] || 0;
function lfRangeMs() {
  if (typeof dataRange !== 'string') return 0;
  if (dataRange === 'custom' && LF.from && LF.to) return Math.max(5000, Date.parse(LF.to) - Date.parse(LF.from));
  return dataRange === '30d' ? 30 * 86400e3 : 0;
}
const lfSpanText = () => {
  if (!isLive()) return 'last hour';
  if (dataRange === 'custom' && LF.from && LF.to) return `${lfShort(LF.from)} to ${lfShort(LF.to)}`;
  return ({ '1h': 'last hour', '24h': 'last 24 hours', '7d': 'last 7 days', '30d': 'last 30 days' })[dataRange] || M.span || '';
};
const lfShort = t => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const lfLocalInput = t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

function lfQuery() {
  if (dataRange === 'custom' && LF.from && LF.to) return `range=custom&from=${encodeURIComponent(LF.from)}&to=${encodeURIComponent(LF.to)}`;
  return 'range=' + encodeURIComponent(dataRange);
}

function lfReadURL() {
  const p = new URLSearchParams(location.search);
  const r = p.get('range');
  if (!r) return;
  if (r === 'custom') {
    const f = Date.parse(p.get('from') || ''), t = Date.parse(p.get('to') || '');
    if (f && t && f < t) { dataRange = 'custom'; LF.from = new Date(f).toISOString(); LF.to = new Date(t).toISOString(); }
  } else if (['1h', '24h', '7d', '30d'].includes(r)) dataRange = r;
}
function lfWriteURL() {
  const u = new URL(location.href);
  if (isLive() && dataRange !== '7d') {
    u.searchParams.set('range', dataRange);
    if (dataRange === 'custom') { u.searchParams.set('from', LF.from); u.searchParams.set('to', LF.to); }
    else { u.searchParams.delete('from'); u.searchParams.delete('to'); }
  } else { u.searchParams.delete('range'); u.searchParams.delete('from'); u.searchParams.delete('to'); }
  if (u.href !== location.href) history.replaceState(null, '', u.pathname + u.search + u.hash);
}
try { lfReadURL(); } catch { /* default range */ }

/* The window the lists and charts cover. */
function lfWindow() {
  if (!isLive()) {
    const end = typeof tlSimNow === 'function' ? tlSimNow() : Date.now();
    return { start: end - 3600e3, end };
  }
  if (dataRange === 'custom' && LF.from && LF.to) return { start: Date.parse(LF.from), end: Date.parse(LF.to) };
  const end = liveData?.generatedAt ? Date.parse(liveData.generatedAt) : Date.now();
  return { start: end - (lfMs(dataRange) || 7 * 86400e3), end };
}

function lfPeriodNote() {
  if (!isLive()) return 'Simulated data covers the last hour only.';
  const w = lfWindow();
  if (LF.earliest && LF.earliest > w.start + 3600e3) return `Recorded data starts ${lfShort(LF.earliest)}, so the earlier part of this window is empty.`;
  const held = (liveData?.unavailable || []).find(g => /^Calls before/.test(g.what));
  if (held && !['30d', 'custom'].includes(dataRange)) return `${held.what}: ${held.why}.`;
  if (liveData?.window?.truncated) return 'Some history is missing because a source reached its limit.';
  return '';
}

function lfPeriodHtml(where) {
  const cur = isLive() ? dataRange : '1h';
  const btn = ([k, n, ms]) => {
    // Offer the first preset that includes the start of recorded data, but not longer ones that add nothing.
    const i = LF_PERIODS.findIndex(p => p[0] === k);
    const uncovered = isLive() && LF.earliest && i > 0 && Date.now() - LF_PERIODS[i - 1][2] <= LF.earliest + 3600e3 && k !== cur;
    const off = (!isLive() && k !== '1h') || uncovered;
    const why = uncovered ? ` disabled title="Recorded data starts ${esc(lfShort(LF.earliest))}, so this period is not covered"` : off ? ' disabled title="Simulated data covers the last hour only"' : '';
    return `<button type="button" class="pill${k === cur ? ' on' : ''}" data-lf-period="${k}" aria-pressed="${k === cur}"${why}>${n}</button>`;
  };
  const custom = `<button type="button" class="pill${cur === 'custom' ? ' on' : ''}" data-lf-period="custom" aria-pressed="${cur === 'custom'}" ${isLive() ? '' : 'disabled title="Simulated data covers the last hour only"'}>Custom</button>`;
  const w = lfWindow();
  const form = cur === 'custom' || LF.customOpen ? `<span class="lf-custom"><label>From <input type="datetime-local" data-lf-from value="${lfLocalInput(w.start)}"></label><label>To <input type="datetime-local" data-lf-to value="${lfLocalInput(w.end)}"></label><button type="button" class="pill" data-lf-apply>Apply</button></span>` : '';
  const note = lfPeriodNote();
  return `<div class="lf-period" data-lf-period-for="${where}" role="group" aria-label="Time period"><span class="lf-lab">Period</span>${LF_PERIODS.map(btn).join('')}${custom}${form}${note ? `<span class="lf-note">${esc(note)}</span>` : ''}</div>`;
}

async function lfSetPeriod(k, from, to) {
  if (!isLive()) return;
  const keys = stack.map(s => s.key);
  if (k === 'custom') {
    if (!from || !to || from >= to) return;
    dataRange = 'custom'; LF.from = new Date(from).toISOString(); LF.to = new Date(to).toISOString();
  } else dataRange = k;
  LF.customOpen = false;
  lfWriteURL();
  if (typeof tlRangeChanged === 'function') tlRangeChanged();
  LF.hist = null; LF.tokens = null;
  await loadLive(true);
  lfReopen(keys);
  lfAfter();
}
function lfReopen(keys) {
  if (!keys.length) return;
  closeAll();
  for (const k of keys) openModal(k, null);
}

/* History events with their route, for charts over time and for 7 day windows the recent events do not cover. */
async function lfLoadHistory() {
  if (!isLive()) return;
  const key = lfQuery();
  if (LF.histKey === key && (LF.hist || LF.histLoading)) return;
  LF.histKey = key; LF.histLoading = true;
  // The timeline endpoint serves preset ranges. lfEvents keeps the events inside the chosen window.
  const want = 'range=30d';
  try {
    const r = await fetch('api/timeline?' + want, { cache: 'no-store', signal: AbortSignal.timeout(130000) });
    const h = r.ok ? await r.json() : null;
    if (LF.histKey !== key) return;
    LF.hist = h;
    // Coverage comes from the 30 day history, whose earliest is the oldest recorded event.
    if (want === 'range=30d' && h?.earliest) LF.earliest = Date.parse(h.earliest);
    else if (!LF.earliest) {
      try {
        const c = await fetch('api/timeline?range=30d', { cache: 'no-store', signal: AbortSignal.timeout(130000) });
        const cd = c.ok ? await c.json() : null;
        if (cd?.earliest) LF.earliest = Date.parse(cd.earliest);
      } catch { /* coverage unknown */ }
    }
  } catch { if (LF.histKey === key) LF.hist = null; }
  LF.histLoading = false;
  lfAfter();
}
async function lfLoadTokens() {
  if (!isLive()) return;
  const key = lfQuery();
  if (LF.tokensKey === key && LF.tokens) return;
  LF.tokensKey = key;
  try {
    const r = await fetch('api/token-series?' + key, { cache: 'no-store', signal: AbortSignal.timeout(60000) });
    const t = r.ok ? await r.json() : null;
    if (LF.tokensKey !== key) return;
    LF.tokens = t;
  } catch { LF.tokens = null; }
  lfAfter();
}

/* Events in the current window: [{ts, agent, kind, to, item, denied, tokens, policy, route}] */
function lfEvents() {
  const w = lfWindow(), out = [];
  if (!isLive()) {
    const base = new Date(); base.setHours(0, 0, 0, 0);
    for (const e of EVENTS) {
      const t = String(e[0]).slice(-8);
      const ts = base.getTime() + (+t.slice(0, 2) * 3600 + +t.slice(3, 5) * 60 + +t.slice(6, 8)) * 1000;
      const tok = /([\d,]+) tokens/.exec(e[3] || '');
      out.push({ ts, agent: e[1], kind: e[4], to: e[5] || '', item: e[6] || '', denied: e[4] === 1, tokens: tok ? +tok[1].replace(/,/g, '') : 0, policy: e[4] === 1 ? String(e[3] || '').split(' · ')[0] : '' });
    }
    return out;
  }
  const src = LF.hist?.events;
  if (src) {
    for (const e of src) {
      const ts = Date.parse(e.ts);
      if (ts < w.start - 1000 || ts > w.end + 60000 || e.kind === 3) continue;
      const r = e.route;
      out.push({ ts, agent: r?.agent || e.agent, kind: e.kind, to: r?.to || e.to || '', item: r?.item || e.item || '', denied: e.kind === 1, tokens: e.tokens || 0, policy: r?.denied?.policy || (e.kind === 1 ? e.detail || '' : ''), rk: r?.kind || '', routed: !!r });
    }
    return out;
  }
  for (const e of EVENTS) {
    const ts = Date.parse(e[12] || '');
    if (!ts) continue;
    out.push({ ts, agent: e[1], kind: e[4], to: e[5] || '', item: e[6] || '', denied: e[4] === 1, tokens: e[9] || 0, policy: e[4] === 1 ? String(e[3] || '').split(' · ')[0] : '', routed: !!e[5] });
  }
  return out;
}

/* ---------- list filters ---------- */
const LFM = { q: '', cluster: '', ns: '', sort: 'requests' };
const LFA = { cluster: '', sort: '' };
const LF_UNKNOWN = 'Unknown';
const lfClusterOfAgent = a => (a && a.instance) || LF_UNKNOWN;
function lfServerMeta(s) {
  const raw = (liveData?.servers || []).find(x => x.id === s);
  const ns = raw?.namespaces?.length ? raw.namespaces : [];
  const clusters = new Set();
  if (isLive()) {
    for (const r of routesTo(s)) { const a = A[r.agent]; if (a && a.instance) clusters.add(a.instance); }
  } else {
    for (const r of routesTo(s)) { const a = A[r.agent]; if (a && a.instance) clusters.add(a.instance); }
  }
  return { namespaces: ns.length ? ns : [LF_UNKNOWN], clusters: clusters.size ? [...clusters] : [LF_UNKNOWN] };
}
function lfServerRows() {
  return SERVERS.map(s => {
    const r = routesTo(s), meta = lfServerMeta(s);
    const last = Math.max(0, ...r.map(x => Date.parse(x.last) || 0));
    return { id: s, name: destName(s), tools: (D.tools[s] || []), agents: agentsIn(r).length, calls: callsOf(r), denied: denOf(r), last, ...meta };
  });
}
const lfToolHit = (row, q) => row.tools.some(t => String(t).toLowerCase().includes(q));
function lfMcpMatch(row, st = LFM) {
  const q = st.q.trim().toLowerCase();
  if (q && ![row.name, row.id, ...row.clusters, ...row.namespaces].some(v => String(v).toLowerCase().includes(q)) && !lfToolHit(row, q)) return false;
  if (st.cluster && !row.clusters.includes(st.cluster)) return false;
  if (st.ns && !row.namespaces.includes(st.ns)) return false;
  return true;
}
const LF_MCP_SORTS = {
  requests: (a, b) => b.calls - a.calls || a.name.localeCompare(b.name),
  name: (a, b) => a.name.localeCompare(b.name),
  denied: (a, b) => b.denied - a.denied || b.calls - a.calls || a.name.localeCompare(b.name),
  last: (a, b) => b.last - a.last || a.name.localeCompare(b.name),
  tools: (a, b) => b.tools.length - a.tools.length || a.name.localeCompare(b.name),
};

function lfAgentRows() {
  return AGENTS.map(listed).filter(a => a.id !== OUTSIDERS).map(a => {
    const rs = routesOf(a.id);
    return { a, id: a.id, name: a.name, cluster: lfClusterOfAgent(a), ns: a.namespace || LF_UNKNOWN, calls: a.calls || 0, denied: a.denied || 0, last: Math.max(0, ...rs.map(x => Date.parse(x.last) || 0)) };
  });
}
function lfAgentMatch(row) {
  const q = (AG.q || '').trim().toLowerCase();
  if (q && ![row.name, row.id, row.cluster, row.ns].some(v => String(v).toLowerCase().includes(q))) return false;
  if (AG.sel?.length && !taMatch(row.a, { ...AG, q: '' })) return false;
  const fs = AG_FILTERS.filter(f => AG.f.has(f[0]));
  if (!fs.every(f => f[2](row.a))) return false;
  if (LFA.cluster && row.cluster !== LFA.cluster) return false;
  return true;
}
const LF_AGENT_SORTS = {
  requests: (a, b) => b.calls - a.calls || a.name.localeCompare(b.name),
  name: (a, b) => a.name.localeCompare(b.name),
  denied: (a, b) => b.denied - a.denied || b.calls - a.calls || a.name.localeCompare(b.name),
  last: (a, b) => b.last - a.last || a.name.localeCompare(b.name),
};

function lfOptions(values, current, allLabel) {
  const counts = new Map();
  for (const v of values.flat()) counts.set(v, (counts.get(v) || 0) + 1);
  const keys = [...counts.keys()].sort((a, b) => a === LF_UNKNOWN ? 1 : b === LF_UNKNOWN ? -1 : a.localeCompare(b));
  return `<option value="">${allLabel} (${values.length})</option>` + keys.map(k => `<option value="${esc(k)}"${k === current ? ' selected' : ''}>${esc(k)} (${counts.get(k)})</option>`).join('');
}

/* URL state */
function lfSaveURL() {
  const u = new URL(location.href), p = u.searchParams;
  const set = (k, v) => v ? p.set(k, v) : p.delete(k);
  set('mq', LFM.q.trim()); set('mc', LFM.cluster); set('mn', LFM.ns); set('ms', LFM.sort !== 'requests' ? LFM.sort : '');
  set('aq', (AG.q || '').trim()); set('ac', LFA.cluster); set('as', LFA.sort && LFA.sort !== 'requests' ? LFA.sort : '');
  if (u.href !== location.href) history.replaceState(null, '', u.pathname + u.search + u.hash);
}
function lfLoadURL() {
  const p = new URLSearchParams(location.search);
  LFM.q = p.get('mq') || ''; LFM.cluster = p.get('mc') || ''; LFM.ns = p.get('mn') || '';
  LFM.sort = LF_MCP_SORTS[p.get('ms')] ? p.get('ms') : 'requests';
  const aq = p.get('aq'); if (aq) AG.q = aq;
  LFA.cluster = p.get('ac') || '';
  LFA.sort = LF_AGENT_SORTS[p.get('as')] ? p.get('as') : '';
}
try { lfLoadURL(); } catch { /* defaults */ }
let lfRestoring = true;
function lfRecover() {
  if (!lfRestoring || !AGENTS.length) return;
  lfRestoring = false;
  let changed = false;
  if ((LFM.q || LFM.cluster || LFM.ns) && !lfServerRows().some(r => lfMcpMatch(r))) { LFM.q = ''; LFM.cluster = ''; LFM.ns = ''; changed = true; }
  if ((AG.q || LFA.cluster) && !lfAgentRows().some(lfAgentMatch)) { AG.q = ''; LFA.cluster = ''; changed = true; }
  if (LFA.cluster && !lfAgentRows().some(r => r.cluster === LFA.cluster)) { LFA.cluster = ''; changed = true; }
  if (changed) lfSaveURL();
}

/* ---------- MCP view ---------- */
const lfAgo = t => { if (!t) return 'not in window'; const m = Math.round((lfWindow().end - t) / 60000); return m < 1 ? 'just now' : m < 120 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
function lfMcpBar(rows) {
  return `<div class="lf-bar" data-lf-mcpbar>
    <label class="lf-search">${ic('search')}<input type="search" data-lf-mq value="${esc(LFM.q)}" placeholder="Search name, cluster, namespace or tool" aria-label="Search MCP servers by name, cluster, namespace or tool" autocomplete="off" spellcheck="false"></label>
    <label class="lf-sel"><span>Cluster</span><select data-lf-mc aria-label="Cluster">${lfOptions(rows.map(r => r.clusters), LFM.cluster, 'All clusters')}</select></label>
    <label class="lf-sel"><span>Namespace</span><select data-lf-mn aria-label="Namespace">${lfOptions(rows.map(r => r.namespaces), LFM.ns, 'All namespaces')}</select></label>
    <label class="lf-sel"><span>Sort</span><select data-lf-ms aria-label="Sort MCP servers">${[['requests', 'Most requests'], ['name', 'Name A–Z'], ['denied', 'Most denied'], ['last', 'Last seen'], ['tools', 'Most tools']].map(([k, n]) => `<option value="${k}"${k === LFM.sort ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
    <span class="lf-count" data-lf-mcount aria-live="polite"></span>
    <button type="button" class="pill lf-clear" data-lf-mclear>Clear</button>
  </div>`;
}
function lfMcpRow(r) {
  return `<div class="lf-row" role="listitem" ${open('mcp:' + r.id)} tabindex="0" data-lf-server="${esc(r.id)}" aria-label="${esc(r.name)}">
    <b class="lf-name">${esc(r.name)}</b>
    <span class="lf-where" title="${esc(r.clusters.join(', '))} › ${esc(r.namespaces.join(', '))}">${esc(r.clusters.join(', '))} › ${esc(r.namespaces.join(', '))}</span>
    <span class="lf-num">${plural(r.tools.length, 'tool')}</span>
    <span class="lf-num">${plural(r.agents, 'agent')}</span>
    <span class="lf-num"><b>${fmtN(r.calls)}</b> ${r.calls === 1 ? 'request' : 'requests'}</span>
    <span class="lf-num${r.denied ? ' lf-bad' : ' faint'}">${fmtN(r.denied)} denied</span>
    <span class="faint lf-go" aria-hidden="true">›</span></div>`;
}
function lfPaintMcp(box) {
  const host = box.querySelector('[data-lf-mcp]'); if (!host) return;
  const rows = lfServerRows();
  const hit = rows.filter(r => lfMcpMatch(r)).sort(LF_MCP_SORTS[LFM.sort] || LF_MCP_SORTS.requests);
  const busy = hit.filter(r => r.calls > 0), quiet = hit.filter(r => !r.calls);
  const calls = hit.reduce((n, r) => n + r.calls, 0);
  host.querySelector('[data-lf-mcount]').textContent = `${fmtN(hit.length)} of ${plural(rows.length, 'server')} · ${reqs(calls)}, ${lfSpanText()}`;
  host.querySelector('[data-lf-mclear]').hidden = !(LFM.q || LFM.cluster || LFM.ns || LFM.sort !== 'requests');
  const list = host.querySelector('[data-lf-mlist]');
  list.innerHTML = `<div class="lf-row lf-head" aria-hidden="true"><span>Server</span><span>Cluster › namespace</span><span>Tools</span><span>Agents</span><span>Requests</span><span>Denied</span><span></span></div>`
    + (busy.map(lfMcpRow).join('') || (quiet.length ? '' : '<div class="lf-empty">No MCP server matches. Clear the search or filters to see them all.</div>'))
    + (quiet.length ? `<details class="lf-quiet"${LF.quietOpen ? ' open' : ''}><summary>No traffic in this window (${fmtN(quiet.length)})</summary>${quiet.map(lfMcpRow).join('')}</details>` : '');
}
function lfMountMcp(box) {
  const grid = box.querySelector('.srvgrid'); if (!grid || box.querySelector('[data-lf-mcp]')) return;
  const host = document.createElement('div');
  host.className = 'lf-mcp'; host.dataset.lfMcp = '';
  host.innerHTML = lfPeriodHtml('mcp') + lfMcpBar(lfServerRows()) + `<div class="lf-list" role="list" aria-label="MCP servers" data-lf-mlist></div>` + '<div class="lf-charts" data-lf-charts="mcp"></div>';
  grid.replaceWith(host);
  const sub = box.querySelector('.mhead .muted, .mhead small');
  lfPaintMcp(box);
}

/* ---------- Agents views ---------- */
function lfAgentControls(kind) {
  const rows = lfAgentRows();
  const sort = LFA.sort || (kind === 'panel' ? '' : 'requests');
  return `<label class="lf-sel"><span>Cluster</span><select data-lf-ac aria-label="Cluster">${lfOptions(rows.map(r => [r.cluster]), LFA.cluster, 'All clusters')}</select></label>`
    + `<label class="lf-sel"><span>Sort</span><select data-lf-as aria-label="Sort agents">${kind === 'panel' ? '<option value="">Most active</option>' : ''}${[['requests', 'Most requests'], ['name', 'Name A–Z'], ['denied', 'Most denied'], ['last', 'Last seen']].map(([k, n]) => `<option value="${k}"${k === sort ? ' selected' : ''}>${n}</option>`).join('')}</select></label>`
    + `<span class="lf-count" data-lf-acount aria-live="polite"></span>`
    + (kind === 'modal' ? '<button type="button" class="pill lf-clear" data-lf-aclear>Clear</button>' : '');
}
function lfMountAgentsModal(box) {
  const al = box.querySelector('[data-al]'); if (!al || box.querySelector('[data-lf-agents]')) return;
  const bar = document.createElement('div');
  bar.className = 'lf-bar lf-agents'; bar.dataset.lfAgents = 'modal';
  bar.innerHTML = lfAgentControls('modal');
  const period = document.createElement('div'); period.innerHTML = lfPeriodHtml('agents');
  const head = box.querySelector('.mhead');
  const anchor = box.querySelector('.stag > div.row') || head; if (anchor) anchor.after(period.firstElementChild); else box.prepend(period.firstElementChild);
  const search = al.querySelector('.albar input');
  if (search) { search.placeholder = 'Search agents, cluster, namespace'; search.setAttribute('aria-label', 'Search agents by name, cluster or namespace'); }
  al.querySelector('.albar')?.appendChild(bar);
  // Move the controls into the existing bar so there is one row of controls.
  const albar = al.querySelector('.albar');
  if (albar) { while (bar.firstChild) albar.appendChild(bar.firstChild); bar.remove(); albar.dataset.lfAgents = 'modal'; }
  lfPaintAgentsModal(box);
}
function lfPaintAgentsModal(box) {
  const al = box.querySelector('[data-al]'); if (!al || !al.querySelector('[data-lf-ac]')) return;
  const st = TA.get(al.dataset.al); if (!st) return;
  const nsSel = al.querySelector('[data-alns]');
  const ns = nsSel ? nsSel.value : '';
  const sort = LFA.sort || 'requests';
  const rows = lfAgentRows();
  const byId = new Map(rows.map(r => [r.id, r]));
  const pass = x => { const r = byId.get(x.a.id); if (!r) return true; if (LFA.cluster && r.cluster !== LFA.cluster) return false; const q = (st.q || '').trim().toLowerCase(); return true; };
  const list = st.items.filter(x => (!ns || x.a.namespace === ns) && taMatch(x.a, st) && (!LFA.cluster || lfClusterOfAgent(x.a) === LFA.cluster));
  const cmp = sort === 'requests' ? (x, y) => y.n - x.n || x.a.name.localeCompare(y.a.name)
    : sort === 'denied' ? (x, y) => y.d - x.d || y.n - x.n || x.a.name.localeCompare(y.a.name)
    : sort === 'name' ? (x, y) => x.a.name.localeCompare(y.a.name)
    : (x, y) => (byId.get(y.a.id)?.last || 0) - (byId.get(x.a.id)?.last || 0) || x.a.name.localeCompare(y.a.name);
  list.sort(cmp);
  const max = Math.max(1, ...st.items.map(x => x.n));
  al.querySelector('.albody').innerHTML = list.map(x => `<div class="alrow hit" role="listitem" ${open(x.key || 'agent:' + x.a.id)} data-alrow="${esc(x.a.id)}" aria-label="${esc(x.a.name)}">
      ${dot(x.a.c)}<div class="alname"><b>${mark(x.a.name, st.q.trim())}</b><small>${esc(lfClusterOfAgent(x.a))} › ${esc(x.a.namespace || LF_UNKNOWN)}</small></div>${stateBadge(x.a)}
      <div class="alnum">${x.right ?? `<b>${fmtN(x.n)}</b> ${x.n === 1 ? st.unit : st.unit + 's'}${x.d ? ` · <span style="color:var(--red)">${fmtN(x.d)} denied</span>` : ''}`}<span class="faint" aria-hidden="true"> ›</span></div>
      ${st.bar ? `<div class="bar albar2"><i style="width:${(x.n / max * 100).toFixed(1)}%;background:${x.a.c}"></i></div>` : ''}</div>`).join('') || '<div class="empty" style="margin:10px 0">No agent matches</div>';
  al.querySelector('.alfoot').textContent = `${fmtN(list.length)} of ${plural(st.items.length, 'agent')} · ${reqs(list.reduce((n, x) => n + x.n, 0))}, ${lfSpanText()}`;
  const clear = al.querySelector('[data-lf-aclear]');
  if (clear) clear.hidden = !(st.q || st.sel?.length || ns || LFA.cluster || (LFA.sort && LFA.sort !== 'requests'));
  const ac = al.querySelector('[data-lf-as]'); if (ac && ac.value !== sort) ac.value = sort;
}

function lfMountAgentsPanel() {
  const el = document.querySelector('.agents'); if (!el || el.querySelector('[data-lf-ac]')) return;
  const tools = el.querySelector('.agtools'); if (!tools) return;
  const extra = document.createElement('span');
  extra.className = 'lf-panelctl'; extra.dataset.lfAgents = 'panel';
  extra.innerHTML = lfAgentControls('panel');
  tools.appendChild(extra);
  // The Overview already has the shared time range at the top of the page.
  lfApplyPanel();
}
function lfApplyPanel() {
  const el = document.querySelector('.agents'); if (!el) return;
  if (LFA.cluster || LFA.sort === 'last' || LFA.sort === 'requests' || LFA.sort === 'name' || LFA.sort === 'denied') {
    buildAgItems();
    paintAgentRows(true);
  }
  const rows = lfAgentRows();
  const shown = agMatches.filter(a => a.id !== OUTSIDERS).length;
  const c = el.querySelector('[data-lf-acount]');
  if (c) c.textContent = `${fmtN(shown)} of ${plural(rows.length, 'agent')} · ${lfSpanText()}`;
  const sel = el.querySelector('[data-lf-ac]'); if (sel && sel.value !== LFA.cluster) sel.value = LFA.cluster;
}

/* The Overview Agents panel keeps its own search, chips and sort. Cluster and the
   extra sorts narrow and order the same matched list. */
if (typeof buildAgItems === 'function') {
  const baseBuild = buildAgItems;
  buildAgItems = function () {
    baseBuild();
    if (LFA.cluster) {
      agMatches = agMatches.filter(a => a.id === OUTSIDERS || lfClusterOfAgent(a) === LFA.cluster);
    }
    if (LFA.sort && LF_AGENT_SORTS[LFA.sort]) {
      const last = new Map(lfAgentRows().map(r => [r.id, r.last]));
      const cmp = LFA.sort === 'last' ? (a, b) => (last.get(b.id) || 0) - (last.get(a.id) || 0) || a.name.localeCompare(b.name)
        : LFA.sort === 'requests' ? (a, b) => b.calls - a.calls || a.name.localeCompare(b.name)
        : LFA.sort === 'denied' ? (a, b) => b.denied - a.denied || b.calls - a.calls || a.name.localeCompare(b.name)
        : (a, b) => a.name.localeCompare(b.name);
      agMatches = [...agMatches].sort(cmp);
    }
    if (LFA.cluster || LFA.sort) {
      agItems = []; let y = 0;
      const add = (o, h) => { agItems.push({ ...o, y, h }); y += h; };
      if (!grouped() || LFA.sort) agMatches.forEach(a => add({ a }, ROW));
      else {
        if (!AG.shut) AG.shut = new Set(FLEET >= 1000 ? AGENTS.map(a => a.namespace) : []);
        for (const g of namespaceStats(agMatches)) {
          const shut = AG.shut.has(g.ns) && !AG.q.trim() && !AG.sel.length;
          add({ g, shut }, g.denied ? HEADD : HEAD);
          if (!shut) g.agents.forEach(a => add({ a }, ROW));
        }
      }
      agTotal = y;
    }
  };
}
if (typeof paintAgents === 'function') {
  const basePaint = paintAgents;
  paintAgents = function (reset) { basePaint(reset); lfMountAgentsPanel(); lfApplyPanel(); };
}

/* ---------- events ---------- */
function lfAfter() {
  lfRecover();
  for (const box of document.querySelectorAll('.modal')) {
    if (box.querySelector('[data-lf-mcp]')) lfPaintMcp(box);
    if (box.querySelector('[data-al] [data-lf-ac]')) lfPaintAgentsModal(box);
  }
  lfApplyPanel();
  if (typeof lfPaintCharts === 'function') lfPaintCharts();
  lfFitCards();
  document.querySelectorAll('[data-lf-period-for]').forEach(el => { const tmp = document.createElement('div'); tmp.innerHTML = lfPeriodHtml(el.dataset.lfPeriodFor); el.replaceWith(tmp.firstElementChild); });
}

document.addEventListener('input', e => {
  const t = e.target;
  if (!(t instanceof Element)) return;
  if (t.matches('[data-lf-mq]')) { LFM.q = t.value; lfSaveURL(); const box = t.closest('.modal'); if (box) lfPaintMcp(box); if (typeof lfPaintCharts === 'function') lfPaintCharts(); }
}, true);
document.addEventListener('change', e => {
  const t = e.target;
  if (!(t instanceof Element)) return;
  const box = t.closest('.modal');
  if (t.matches('[data-lf-mc]')) { LFM.cluster = t.value; lfSaveURL(); if (box) lfPaintMcp(box); }
  else if (t.matches('[data-lf-mn]')) { LFM.ns = t.value; lfSaveURL(); if (box) lfPaintMcp(box); }
  else if (t.matches('[data-lf-ms]')) { LFM.sort = t.value; lfSaveURL(); if (box) lfPaintMcp(box); }
  else if (t.matches('[data-lf-ac]')) { LFA.cluster = t.value; lfSaveURL(); if (box?.querySelector('[data-al]')) lfPaintAgentsModal(box); paintAgents(true); }
  else if (t.matches('[data-lf-as]')) { LFA.sort = t.value; lfSaveURL(); if (box?.querySelector('[data-al]')) lfPaintAgentsModal(box); paintAgents(true); }
  else return;
  if (typeof lfPaintCharts === 'function') lfPaintCharts();
}, true);
document.addEventListener('click', e => {
  const t = e.target;
  if (!(t instanceof Element)) return;
  const p = t.closest('[data-lf-period]');
  if (p && !p.disabled) {
    const k = p.dataset.lfPeriod;
    if (k === 'custom') { LF.customOpen = true; lfAfter(); return; }
    lfSetPeriod(k);
    return;
  }
  if (t.closest('[data-lf-apply]')) {
    const wrap = t.closest('.lf-period');
    const f = Date.parse(wrap.querySelector('[data-lf-from]').value), to = Date.parse(wrap.querySelector('[data-lf-to]').value);
    if (f && to && f < to) lfSetPeriod('custom', f, to);
    return;
  }
  if (t.closest('[data-lf-mclear]')) {
    LFM.q = ''; LFM.cluster = ''; LFM.ns = ''; LFM.sort = 'requests'; lfSaveURL();
    const box = t.closest('.modal');
    const host = box?.querySelector('[data-lf-mcp]');
    if (host) { const bar = host.querySelector('[data-lf-mcpbar]'); bar.outerHTML = lfMcpBar(lfServerRows()); lfPaintMcp(box); }
    if (typeof lfPaintCharts === 'function') lfPaintCharts();
    return;
  }
  if (t.closest('[data-lf-aclear]')) {
    const box = t.closest('.modal'), al = box?.querySelector('[data-al]');
    LFA.cluster = ''; LFA.sort = '';
    if (al) { const st = TA.get(al.dataset.al); if (st) { st.q = ''; st.sel = []; } const ns = al.querySelector('[data-alns]'); if (ns) ns.value = ''; const q = al.querySelector('[data-taq]'); if (q) q.value = ''; }
    lfSaveURL();
    if (box) lfPaintAgentsModal(box);
    paintAgents(true);
    return;
  }
  const sum = t.closest('.lf-quiet > summary');
  if (sum) setTimeout(() => { LF.quietOpen = sum.parentElement.open; }, 0);
}, true);

/* Typing in the existing agent search also matches cluster, and is kept in the address. */
document.addEventListener('input', e => {
  const t = e.target;
  if (!(t instanceof Element) || !t.matches('[data-taq]')) return;
  const al = t.closest('[data-al]');
  if (al && al.querySelector('[data-lf-ac]')) { lfSaveURL(); setTimeout(() => lfPaintAgentsModal(al.closest('.modal')), 0); }
  if (t.closest('.agents')) { lfSaveURL(); setTimeout(lfApplyPanel, 0); }
}, true);
document.addEventListener('change', e => {
  const t = e.target;
  if (t instanceof Element && t.matches('[data-alns], [data-alsort]')) {
    const al = t.closest('[data-al]');
    if (t.matches('[data-alsort]')) LFA.sort = t.value === 'name' ? 'name' : t.value === 'denied' ? 'denied' : 'requests';
    setTimeout(() => { if (al?.querySelector('[data-lf-ac]')) lfPaintAgentsModal(al.closest('.modal')); }, 0);
  }
}, true);

/* Mount after cards and the page are drawn. */
if (typeof openModal === 'function') {
  const baseOpen = openModal;
  openModal = function (key, from) {
    baseOpen(key, from);
    const box = stack[stack.length - 1]?.el?.querySelector('.modal');
    if (!box) return;
    lfRecover();
    if (String(key) === 'kpi:mcp') lfMountMcp(box);
    if (String(key) === 'kpi:requests') lfMountAgentsModal(box);
    if (typeof lfMountCharts === 'function') lfMountCharts(String(key), box);
    lfFitCards();
    lfLoadHistory(); lfLoadTokens();
  };
}
if (typeof mountPage === 'function') {
  const baseMount = mountPage;
  mountPage = function () {
    baseMount();
    lfRecover();
    lfMountAgentsPanel();
    if (typeof lfMountChartsPage === 'function') lfMountChartsPage();
    lfLoadHistory();
  };
}

/* The Overview range buttons change the same dataRange. Keep the address in step. */
document.addEventListener('click', e => {
  const r = e.target instanceof Element && e.target.closest('[data-range]');
  if (r && isLive()) { LF.hist = null; LF.tokens = null; LF.histKey = ''; setTimeout(lfWriteURL, 0); }
});

/* Cards that gained filters and charts can be taller than the window. Keep them inside it and let them scroll. */
function lfFitCards() {
  if (typeof stack === 'undefined') return;
  const H = stage.offsetHeight;
  stack.forEach((rec, i) => {
    if (!['kpi:mcp', 'kpi:requests', 'llm:all'].includes(rec.key)) return;
    const box = rec.el.querySelector('.modal'); if (!box) return;
    const max = H - (i ? 74 : 32);
    box.style.maxHeight = max + 'px';
    box.style.overflowY = 'auto';
    const h = box.offsetHeight;
    const y = Math.max(i ? 58 : 16, (H - h) / 2);
    box.style.top = y + 'px';
    rec.h = h; rec.y = y;
  });
}
addEventListener('resize', () => setTimeout(lfFitCards, 50));
