/* Agent Traffic Map v5: the page, the modals and the chrome. model.js says what is drawn: Live data
   from the app server, or the simulated sample for Party. Animation is a function of time. */
const Q = new URLSearchParams(location.search);

let D = { gateways: [], tools: {} };
const COL = {}, RUNTIME = {}, ART = {};
const FLEETS = [5, 50, 1000, 10000];
const fleetName = n => n >= 1000 ? n / 1000 + 'k' : String(n);
const fmtN = n => n.toLocaleString('en-GB');
const callsOf = l => l.reduce((n, r) => n + r.calls, 0);
const denOf = l => callsOf(l.filter(r => r.denied));
const isLLM = x => x.kind === 'llm';
const isMCP = x => x.kind === 'mcp' && !x.bypass;
/* Direct egress that is not a model or MCP call: off the gateway, and not a bypass. */
const isEgress = x => x.kind === 'egress';
const offGw = x => !!(x.bypass || isEgress(x));
let SERVERS = [], NTOOLS = 0, DEST = {};
/* Everything below is rebuilt by useModel(). */
let FLEET = 5, ROUTES = [], AGENTS = [], A = {}, SUB = null, TOTAL = 0, DENIED = 0, TOOLCALLS = 0, BY = null;
const sum = f => callsOf(ROUTES.filter(f));
const routesOf = id => BY.agent.get(id) || [];
const routesTo = d => BY.to.get(d) || [];
const routesTool = (s, t) => BY.tool.get(s + ':' + t) || [];
function derive(n) { useModel(partyModel(n)); }
/* ---------- counts: every number names its unit ---------- */
const plural = (n, w) => `${n.toLocaleString('en-GB')} ${w}${n === 1 ? '' : 's'}`;
const reqs = n => plural(n, 'request');
const denied = n => `${reqs(n)} denied`;
const agentsIn = l => { const ids = new Set(l.map(r => r.agent)); return AGENTS.filter(a => ids.has(a.id)); };
const deniedAgents = l => agentsIn(l.filter(r => r.denied));
const fromAgents = (l, names = true) => {
  const all = deniedAgents(l), a = all.filter(x => x.id !== OUTSIDERS), rest = all.length > a.length ? 'direct calls (no agent)' : '';
  const agents = a.length ? `${plural(a.length, 'agent')}${names && a.length <= 3 ? ` (${a.map(x => x.name).join(', ')})` : ''}` : '';
  return all.length ? `from ${[agents, rest].filter(Boolean).join(' and ')}` : '';
};
const pluralPolicies = n => n === 1 ? '1 policy' : n.toLocaleString('en-GB') + ' policies';
// Distinct senders, identified by the instance key, so agents with the same name on different instances count separately.
const fromSenders = l => {
  const ids = new Set(); let outsiders = false;
  for (const r of l) {
    if (!(r.calls > 0)) continue;
    if (r.agent === OUTSIDERS) { outsiders = true; continue; }
    const a = A[r.agent];
    if (a) ids.add(a.instanceKey || [a.issuer || a.instance || '', a.namespace || '', a.name || a.id].join('/'));
  }
  const agents = ids.size ? plural(ids.size, 'agent') : '';
  const rest = outsiders ? 'direct calls (no agent)' : '';
  return ids.size || outsiders ? 'from ' + [agents, rest].filter(Boolean).join(' and ') : '';
};
// Card form: "N requests, M denied" then "(from K agents)".
const countLines = l => denOf(l) ? [`${reqs(callsOf(l))}, ${denOf(l)} denied`, `(${fromSenders(l)})`] : [`${reqs(callsOf(l))}, none denied`, ''];
const gwRoutes = id => ROUTES.filter(r => r.via.includes(id) && !(r.denied && r.via.indexOf(r.denied.at) < r.via.indexOf(id)));
const deniedAt = id => ROUTES.filter(r => r.denied && r.denied.at === id);
// What a gateway's card shows: its traffic, counting only the denials it made itself.
const gwSeen = id => gwRoutes(id).map(r => r.denied && r.denied.at !== id ? { ...r, denied: undefined } : r);
// Policy counters come from the routes, so they cannot drift from the totals.
const policyStats = () => { const on = D.gateways.find(g => g.policies.some(p => p.name === 'jwt-auth'))?.id || GW; return { 'jwt-auth': `${fmtN(callsOf(gwRoutes(on)))} ok`, 'credential-inject': `${fmtN(callsOf(gwRoutes(on).filter(r => isMCP(r) && !r.denied)))} added` }; };
// The gateway a route went through: the one its record names, or the first when it names none.
const gwOf = r => (r.via || []).find(id => D.gateways.some(g => g.id === id)) || D.gateways[0]?.id || GW;
// The card of a policy by name: on the gateway asked for when it has one of that name, else wherever it is.
const polKey = (name, gw) => `policy:${(D.gateways.find(g => g.id === gw && g.policies.some(p => p.name === name)) || D.gateways.find(g => g.policies.some(p => p.name === name)) || { id: GW }).id}:${name}`;

/* ---------- small helpers ---------- */
const I = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  bot: '<circle cx="12" cy="12" r="3.5"/><circle cx="12" cy="12" r="9"/>',
  tool: '<path d="M14.7 6.3a4 4 0 0 0-5.3 5.3L3 18l3 3 6.4-6.4a4 4 0 0 0 5.3-5.3l-2.5 2.5-3-3z"/>',
  spark: '<path d="M13 3 5 13h6l-1 8 8-11h-6z"/>',
  wand: '<path d="m4 20 11-11M14 4v3M19 9h-3M18 4l-1.5 1.5M9 4l1 2"/>',
  pulse: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8M16 7l3 3"/>',
  gate: '<path d="M4 20V8l8-4 8 4v12M9 20v-6h6v6"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
  moon: '<path d="M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v3M12 18.5v3M2.500 12h3M18.500 12h3M5.300 5.300l2.100 2.100M16.600 16.600l2.100 2.100M18.700 5.300l-2.100 2.100M7.400 16.600l-2.100 2.100"/><circle cx="12" cy="12" r="6.600"/>',
  doc: '<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5"/>',
  undo: '<path d="M9 5 4 10l5 5M4 10h10a5.500 5.500 0 0 1 0 11h-3"/>',
  chart: '<path d="M4 4v16h16M8 16v-4M12.500 16V8M17 16v-6"/>',
  ticket: '<path d="M3 6h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4zM14 8v2M14 14v2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.500 2"/>',
  layers: '<path d="M12 3 21 8 12 13 3 8zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/>',
};
const ic = (n, s = '') => `<svg class="ic" viewBox="0 0 24 24" style="${s}">${I[n]}</svg>`;
const AICON = {};
/* Artwork in all three styles; the data-art attribute on the root picks which one shows. */
const avatar = id => `<span class="av av-icon">${ic(AICON[id] || 'bot')}</span><span class="av av-ini">${id.split('-').slice(0, 3).map(w => (w[0] || '').toUpperCase()).join('')}</span>`;
const dot = (c, live, s = '') => `<span class="dot${live ? ' live' : ''}" style="--c:${c};${s}"></span>`;
const badge = (t, c = 'var(--muted)', icon) => `<span class="badge" style="--b:${c}">${icon ? ic(icon, 'width:11px;height:11px') : ''}${t}</span>`;
const where = w => ({ agentgateway: badge('agentgateway', 'var(--accent2)'), kagent: badge('kagent', 'var(--blue)'), both: badge('both: agentgateway + kagent', 'var(--ink)') }[w]);

/* Animated elements register a draw(t) here. */
const anim = [];
let uid = 0;
const smooth = p => p.reduce((d, q, i) => {
  if (!i) return `M${q[0].toFixed(1)},${q[1].toFixed(1)}`;
  const a = p[i - 2] || p[i - 1], b = p[i - 1], n = p[i + 1] || q;
  return d + `C${(b[0] + (q[0] - a[0]) / 6).toFixed(1)},${(b[1] + (q[1] - a[1]) / 6).toFixed(1)} ${(q[0] - (n[0] - b[0]) / 6).toFixed(1)},${(q[1] - (n[1] - b[1]) / 6).toFixed(1)} ${q[0].toFixed(1)},${q[1].toFixed(1)}`;
}, '');
const wave = (x, s) => .52 + .2 * Math.sin(x * .55 + s) + .13 * Math.sin(x * 1.31 + s * 2.7) + .08 * Math.sin(x * 2.63 + s * 5.1);
/* Scrolling gradient sparkline. env(u) can shape it (u = 0..1 across the width). */
function spark(w, h, color, seed, env) {
  const id = 'sp' + (++uid);
  anim.push(t => {
    const el = document.getElementById(id); if (!el) return;
    const N = Math.max(14, Math.round(w / 13)), step = w / N, shift = t * 1.6, f = shift % 1, base = Math.floor(shift);
    const pts = [];
    for (let i = 0; i <= N + 1; i++) {
      const u = Math.min(1, Math.max(0, (i - f) / N));
      const v = wave(i + base, seed) * (env ? env(u) : 1);
      pts.push([(i - f) * step, h - 3 - v * (h - 7)]);
    }
    const d = smooth(pts);
    el.querySelector('.l').setAttribute('d', d);
    el.querySelector('.f').setAttribute('d', `${d}L${w + step},${h}L${-step},${h}Z`);
    const k = pts.findIndex(p => p[0] >= w - 3), a = pts[k - 1], b = pts[k];
    const y = a[1] + (b[1] - a[1]) * ((w - 3 - a[0]) / (b[0] - a[0]));
    el.querySelector('circle').setAttribute('cy', y);
  });
  return `<svg id="${id}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="overflow:hidden">
    <defs><linearGradient id="${id}g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:${color};stop-opacity:.36"/><stop offset="1" style="stop-color:${color};stop-opacity:0"/></linearGradient></defs>
    <path class="f" fill="url(#${id}g)"/><path class="l" fill="none" style="stroke:${color}" stroke-width="1.8"/><circle cx="${w - 3}" r="2.6" style="fill:${color}"/></svg>`;
}
/* Equaliser bars for token throughput. */
function eq(w, h, n, seed, level = 1) {
  const id = 'eq' + (++uid), gap = w / n;
  anim.push(t => {
    const el = document.getElementById(id); if (!el) return;
    el.querySelectorAll('rect.b').forEach((r, i) => {
      const v = level * Math.min(1, Math.max(.07, .5 + .27 * Math.sin(i * .42 - t * 4.1 + seed) + .2 * Math.sin(i * 1.7 + t * 6.3) + .12 * Math.sin(i * .11 + t * 1.3)));
      r.setAttribute('height', (v * h).toFixed(1)); r.setAttribute('y', (h - v * h).toFixed(1));
    });
  });
  return `<svg id="${id}" class="eq" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><defs><linearGradient id="${id}g" gradientUnits="userSpaceOnUse" x1="0" x2="${w}" y1="0" y2="0"><stop offset="0" style="stop-color:var(--g1)"/><stop offset=".5" style="stop-color:var(--g2)"/><stop offset="1" style="stop-color:var(--g3)"/></linearGradient></defs>
    ${Array.from({ length: n }, (_, i) => `<rect class="b" x="${(i * gap).toFixed(1)}" width="${(gap * .62).toFixed(1)}" rx="${Math.min(3, gap * .3)}" fill="url(#${id}g)"/>`).join('')}</svg>`;
}
function ticker(base, amp, seed, fmt = v => Math.round(v).toLocaleString('en-GB')) {
  const id = 'tk' + (++uid);
  anim.push(t => { const el = document.getElementById(id); if (el) el.textContent = fmt(base + amp * (Math.sin(t * 2.2 + seed) * .6 + Math.sin(t * 5.3 + seed * 3) * .4)); });
  return `<span id="${id}">${fmt(base)}</span>`;
}

/* ---------- chrome ---------- */
/* What the narrow header's overflow menu holds. It is filled only while it is open, so each control is on the page once. */
const moreMenuHtml = () => `
      <div class="seg mini" role="group" aria-label="Theme">${[['light', 'sun', 'Light'], ['dark', 'moon', 'Dark']].map(([k, i, n]) => `<button type="button" data-theme-set="${k}" aria-label="${n}">${ic(i)}${n}</button>`).join('')}</div>
      <button type="button" role="menuitem" data-palette>${ic('search')}Search</button>
      <button type="button" role="menuitem" data-settings>${ic('gear')}Settings</button>
      <button type="button" role="menuitem" data-help>${ic('doc')}Help</button>
      ${M && !isLive() && !REPLAY ? `<div class="morelab">Simulated fleet</div>${fleetSeg()}<button type="button" role="menuitem" data-story>${ic('chart')}Finance story (simulated)</button>` : ''}`;
const topbar = on => `
<div class="abs row tb brand" style="left:32px;top:22px;height:40px;gap:12px"><a href="/" class="home row" aria-label="kagent Traffic Map home">
  <svg width="30" height="30" viewBox="0 0 30 30"><defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop style="stop-color:var(--g1)"/><stop offset="1" style="stop-color:var(--g3)"/></linearGradient></defs><rect width="30" height="30" rx="9" fill="url(#lg)"/><path d="M8 20V12l7-4 7 4v8l-7 4z" fill="none" stroke="#fff" stroke-width="1.7" stroke-linejoin="round"/><circle cx="15" cy="16" r="2.4" fill="#fff"/></svg>
  <b style="font-size:17px">kagent Traffic Map</b></a>${M?.live && M.cluster ? `<span class="muted context-name" title="${esc(M.cluster)}">${esc(M.cluster)}</span>` : ''}
</div>
<div class="abs tb" style="left:380px;right:900px;top:20px;text-align:center"><nav class="seg glass" aria-label="Pages">
  ${[['Overview', 'grid', 'data-view="overview"'], ['Agents', 'bot', 'data-open="kpi:requests"'], ['MCP', 'tool', 'data-open="kpi:mcp"'], ['LLM', 'spark', 'data-open="llm:all"'], ['Charts', 'chart', 'data-view="charts"'], ['Advisor', 'wand', 'data-view="advisor"']].map(([n, i, d]) => `<button ${d} class="${n === on && !embedOn() ? 'on' : ''}">${ic(i)}${n}</button>`).join('')}
</nav></div>
<div class="abs row tb utilities" style="right:32px;top:22px;gap:8px">
  <span class="pill glass${typeof liveError === 'string' && liveError && !REPLAY && mode === 'live' ? '' : ' sr'}" id="status" style="border-radius:99px">${M ? statusText() : 'loading'}</span>
  <div class="seg glass mini" role="group" aria-label="Mode">${[['live', 'Live', 'Live: this cluster and its gateway, read now'], ['replay', 'Replay', 'Replay: step through a recorded trace'], ['party', 'Simulated', 'Simulated: sample agents and traffic made up in the browser']].map(([k, n, tip]) => `<button data-mode="${k}" title="${tip}">${k === 'live' ? dot('var(--ok)', true, 'width:7px;height:7px') : ''}${n}</button>`).join('')}</div>
  <div class="seg glass mini" role="group" aria-label="Theme">${[['light', 'sun', 'Light'], ['dark', 'moon', 'Dark']].map(([k, i, n]) => `<button data-theme-set="${k}" aria-label="${n}" title="${n}">${ic(i)}</button>`).join('')}</div>
  <button class="search glass" data-palette aria-label="Search (Command K)">${ic('search')}<kbd>⌘K</kbd></button>
  <button class="search gear glass" data-settings aria-label="Settings" title="Settings">${ic('gear', 'width:17px;height:17px')}</button>
  <button class="search gear glass" data-help aria-label="Help: what each page and tool does" title="Help (?)"><b style="font-size:15px">?</b></button>
  <span class="moreslot"><button type="button" class="search gear glass morebtn" data-more aria-haspopup="menu" aria-expanded="false" aria-label="More: theme, search, settings, help" title="More"><b aria-hidden="true">⋯</b></button>
    <div id="moremenu" class="authmenu moremenu" role="menu" aria-label="More" hidden></div></span>
  <span class="muted" id="clock" style="margin-left:4px;width:60px">${isLive() ? hhmmss(M.at) : M ? '14:32:08' : ''}</span>
  <span id="approvalslot">${typeof approvalChip === 'function' ? approvalChip() : ''}</span>
  <span id="authslot">${typeof authChip === 'function' ? authChip() : ''}</span>
</div>`;
/* The agent filter, wherever it applies: on the page, on every card and in the Factory tools. */
const ctxName = () => A[CTX]?.name || CTX;
const ctxChip = () => CTX ? `<span class="ctxchip" data-ctxchip>${dot(COL[CTX] || 'var(--accent)')}<span>Filtered: <b>${esc(ctxName())}</b></span><button type="button" data-ctx-clear aria-label="Clear the agent filter and show all agents" title="Show all agents">×</button></span>` : '';
/* Selecting an agent and opening its card are two steps. This is the second one. */
const openBtn = (id, text = 'Open') => `<button type="button" class="openbtn" data-agent-open="${id}" aria-label="Open the details of ${esc(A[id]?.name || id)}">${text}</button>`;
/* The same step on the canvas: a pill beside the selected agent's box in the Topology. */
const openPill = (id, x, y, h) => `<g class="openpill" data-agent-open="${id}" tabindex="0" role="button" aria-label="Open the details of ${esc(A[id]?.name || id)}"><rect x="${x}" y="${y - h / 2}" width="50" height="${h}" rx="${h / 2}"/><text x="${x + 25}" y="${y + 4}" text-anchor="middle" font-size="11.5" font-weight="600">Open</text></g>`;
/* An agent's own card on the page: its row in the Agents panel or its box in the Topology. A click selects it. */
const agentCard = el => !!el && (el.matches('.agentrow, #topo [data-open^="agent:"]') || (view === 'overview' && el.matches('.topomobile .tm-agent')));
let ctxNote = '', ctxPending = false, unselect = 0;
/* One click selects, a second click on the selected agent clears, a double click opens. The clear waits a
   moment so that a double click on the selected agent opens it without the page flashing back to everyone. */
function agentClick(o, e) {
  const id = o.dataset.open.slice(6);
  clearTimeout(unselect);
  if (e.detail > 1) return openModal(o.dataset.open, o);
  if (id !== CTX) return setContext(id);
  unselect = setTimeout(() => setContext(null), 280);
}
/* Clicking nothing, or Esc with no card open, drops the agent filter and any highlight. */
const clearSelection = () => { clearTimeout(unselect); if (CTX) setContext(null); else pick(null); };
/* Set or clear the filter. Cards already open were drawn for the old one, so they close unless told to stay. */
function setContext(id, keep) {
  id = id && BASE && BASE.agents.some(a => a.id === id) ? id : null;
  if (id === CTX) return false;
  CTX = id;
  if (!keep) closeAll();
  pick(id);
  if (BASE) redraw(BASE);
  if (mode === 'live') { if (stack.length) ctxPending = true; else loadLive(true); }
  window.onContext?.();
  return true;
}
const title = (h, sub, right = '', noteKey = '') => `
<div class="abs pagehead" style="left:32px;top:74px"><h1>${h}</h1><div class="muted pagesub" style="font-size:14px">${sub}</div></div>
<div class="abs pagecrumbs" style="left:0;right:0;top:76px">${h === 'Approvals' ? '' : h === 'Advisor' ? advTrail() : pageTrail()}</div>
${CTX && h !== 'Approvals' ? `<div class="abs ctxbar" style="left:0;right:0;top:100px;text-align:center">${typeof tlaMovesChip === 'function' && tlaMovesChip(noteKey) ? '' : ctxChip()} ${BY && !routesOf(CTX).length ? `<span class="ctxidle" data-ctxidle>no requests in the ${M.span}</span> ` : ''}${openBtn(CTX, 'Open details')}${typeof kagentLink === 'function' ? ' ' + kagentLink(CTX) : ''}</div>` : ''}
<div class="abs row page-actions" style="right:32px;top:93px">${right}<div data-toolbar></div></div>`;

/* Small status label sitting on a line. */
const linePill = (x, y, t, c, key, label) => { const w = Math.round(t.length * 5.9 + 18); return `<g class="linepill" ${key ? `data-open="${key}" tabindex="0" role="button" aria-label="${esc(label || t)}"` : 'style="pointer-events:none"'}><rect x="${x - w / 2}" y="${y - 8.5}" width="${w}" height="17" rx="8.5" style="fill:var(--solid);stroke:color-mix(in srgb,${c} 45%,transparent)"/><text x="${x}" y="${y + 3.7}" text-anchor="middle" font-size="10.5" font-weight="600" style="fill:${c}">${t}${M && M.range === 'replay' ? '<title>' + esc(M.span) + '</title>' : ''}</text></g>`; };
const deniedTo = to => sum(r => r.denied && r.to === to);
/* Every line and label on the Topology opens the card of the path it draws. A path is one agent, one
   destination, and whether it went through the gateway or round it. A label that stands for several
   paths opens the list of them. */
const edgeKey = (agent, to, direct) => `edge:${encodeURIComponent(agent)}:${encodeURIComponent(to)}:${direct ? 'direct' : 'gw'}`;
const pathsKey = (what, v = '') => `paths:${what}:${encodeURIComponent(v)}`;
const pairsOf = routes => { const m = new Map(); for (const r of routes) { const k = edgeKey(r.agent, r.to, offGw(r)); if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return [...m].map(([key, R]) => ({ key, R, n: callsOf(R) })).sort((x, y) => y.n - x.n); };
// One path opens its own card, several open the list.
const keyFor = (routes, what, v) => { const l = pairsOf(routes); return l.length === 1 ? l[0].key : pathsKey(what, v); };
const edgeLabel = (id, to, direct, n) => `${A[id]?.name || id} to ${destName(to)}, ${DEST[to]?.type === 'egress' ? 'direct egress' : direct ? 'gateway bypass' : 'through the gateway'}, ${reqs(n)}. Open this path`;
/* The part of a line that takes the pointer: wider than the line, and wider still away from the gateway
   boxes (clip), so that the boxes under the lines can still be clicked. */
const hitLine = (key, d, c, label, clip) => `${clip ? `<path class="lnhit wide" data-open="${key}" d="${d}" fill="none" style="color:${c}" clip-path="url(#${clip})" aria-hidden="true"/>` : ''}<path class="lnhit" data-open="${key}" d="${d}" fill="none" style="color:${c}" tabindex="0" role="button" aria-label="${esc(label)}"/>`;

/* ---------- overview ---------- */
const llmCalls = l => callsOf(l.filter(isLLM));
function kpis() {
  const live = isLive();
  const scale = live ? 1 : llmCalls(ROUTES) / callsOf(window.SAMPLE.routes.filter(r => r.to.startsWith('llm-')));
  const spk = (c, seed, series) => live ? (series ? seriesSpark(84, 30, c, series) : '') : spark(84, 30, c, seed * 1.9);
  const t = M.tokenTotal;
  const K = [
    [`Requests, ${M.span}`, fmtN(TOTAL), live ? 'tool, model and agent calls' : '12% on the previous hour', spk('var(--accent)', 1, M.series?.requests)],
    live ? [`Tokens, ${M.span}`, fmtN(t.total), `${plural(t.calls, 'model call')}, from kagent spans`, '']
      : ['Token throughput', `${ticker(1284 * scale, 90 * Math.sqrt(scale), 1)} <small>tok/s</small>`, 'through agentgateway', spk('var(--blue)', 2)],
    ['MCP tool calls', fmtN(TOOLCALLS), `${plural(SERVERS.length, 'server')}, ${plural(NTOOLS, 'tool')}`, spk('var(--accent)', 3, M.series?.mcp)],
    ['Denied requests', `${fmtN(DENIED)} <small>requests</small>`, DENIED ? fromAgents(ROUTES) : `none in the ${M.span}`, spk('var(--red)', 4, M.series?.denied)],
    live ? ['Latency, p95', M.p95, `${plural(M.p95Calls, 'gateway call')} timed`, '']
      : ['Latency, p95', `${ticker(1.84, .07, 4, v => v.toFixed(2))} <small>s</small>`, 'gateway adds 3 ms', spk('var(--blue)', 5)],
  ];
  return K.map(([l, v, s, chart], i) => `<div class="abs glass kpi" data-open="kpi:${['requests', 'tokens', 'mcp', 'denied', 'latency'][i]}" tabindex="0" role="button" style="left:calc(${32 + i * 277}px + ${i} * var(--dx,0px) / 6);top:166px;width:calc(261px + var(--dx,0px) / 6);height:150px;padding:14px 18px">
    <div class="lab">${l}</div>
    <div style="font-size:30px;font-weight:700;letter-spacing:-.02em;margin-top:2px;white-space:nowrap" class="kv">${v}</div>
    <div class="faint" style="font-size:11.5px;margin-top:2px">${s}</div>
    <div class="abs" style="right:14px;top:12px;pointer-events:none">${chart}</div></div>`).join('');
}

/* ---------- topology ---------- */
/* The gateway boxes sit midway between the agents and what they call: one box, or one per gateway
   stacked in the same column. */
/* DY is how much taller than 1080 the canvas is, in its own pixels (see fit). The Topology draws 704 units in 672 px,
   so GROW is the same extra height in the drawing's units: the least EXT, and what the canvas shows without scrolling. */
let DY = 0, DX = 0;
const TOPO = { AX: 212, G1: [494, 694], DX: 978, SHOW: 8, GY: [68, 626], EXT: 0, GROW: 0 };
/* Which destinations are drawn and where, and the lane each takes through each gateway's box. */
function topoLayout() {
  const calls = d => callsOf(routesTo(d)), rank = d => ({ llm: 0, mcp: 1, a2a: 2, bypass: 3, egress: 4 })[DEST[d].type] ?? 3;
  const gws = D.gateways, many = gws.length > 1, gi = id => Math.max(0, gws.findIndex(g => g.id === id));
  // The gateway most of a destination's calls went through; one reached only directly comes last.
  const home = d => { const n = new Map(); for (const r of routesTo(d)) if (!offGw(r)) n.set(gwOf(r), (n.get(gwOf(r)) || 0) + r.calls); return n.size ? gi([...n].sort((a, b) => b[1] - a[1])[0][0]) : gws.length; };
  let ids = Object.keys(DEST).filter(d => !DEST[d].historicalGateway && (isLive() ? calls(d) || DEST[d].type === 'llm' : calls(d)));
  const off = d => DEST[d].type === 'bypass' || DEST[d].type === 'egress';
  const keep = [...ids].sort((a, b) => (DEST[b].type === 'llm') - (DEST[a].type === 'llm') || off(b) - off(a) || calls(b) - calls(a));
  const more = keep.length > TOPO.SHOW ? keep.slice(TOPO.SHOW - 1) : [];
  if (more.length) ids = keep.slice(0, TOPO.SHOW - 1);
  ids.sort((a, b) => (many ? home(a) - home(b) : 0) || rank(a) - rank(b) || calls(b) - calls(a));
  if (more.length) ids.push('more');
  const n = ids.length, top = 148, EXT = TOPO.EXT, bottom = 505 + EXT;
  const topLabels = [ROUTES.filter(r => r.bypass), ROUTES.filter(r => isEgress(r) && r.denied)].filter(R => callsOf(R)).length;
  const denialLabels = gws.reduce((n, g) => n + Object.keys(DEST).filter(d => (ids.includes(d) || more.includes(d)) && sum(r => r.denied && r.to === d && r.denied.at === g.id && !offGw(r))).length, 0);
  const reservedLabels = topLabels + denialLabels;
  const [gy0, gy1] = [reservedLabels ? TOPO.GY[0] + 14 + (reservedLabels - 1) * 24 : TOPO.GY[0], TOPO.GY[1] + EXT], gap = 14, availH = Math.max(180, gy1 - gy0);
  const spotId0 = d => ids.includes(d) ? d : 'more';
  const throughFor = g => ids.filter(d => many ? ROUTES.some(r => !offGw(r) && gwOf(r) === g.id && spotId0(r.to) === d) : true);
  const laneLayouts = gws.map(g => {
    const through = throughFor(g);
    const active = through.filter(d => ROUTES.some(r => !offGw(r) && gwOf(r) === g.id && spotId0(r.to) === d));
    const m = active.length;
    const cap = Math.max(140, Math.floor((availH - gap * Math.max(0, gws.length - 1)) / Math.max(1, gws.length)) - (many ? 0 : 60));
    const step = m > 1 ? Math.max(2, Math.min(16, (cap - 92 - 26) / (m - 1))) : 0;
    const height = Math.ceil(92 + 26 + Math.max(0, m - 1) * step);
    return { through, active, step, height };
  });
  const boxHeights = laneLayouts.map(l => l.height);
  const totalBoxH = boxHeights.reduce((a, b) => a + b, 0) + gap * Math.max(0, gws.length - 1);
  let curY = Math.round(gy0 + Math.max(0, (availH - totalBoxH) / 2));
  const boxes = gws.map((g, k) => {
    const y0 = curY, y1 = curY + boxHeights[k]; curY = y1 + gap;
    return { id: g.id, y0, y1, lane0: y0 + 105, lane1: y1 - 13 };
  });
  const spotId = d => ids.includes(d) ? d : 'more';
  // With several gateways each box has its own lanes, one for every destination reached through it.
  const lanes = {};
  boxes.forEach((b, k) => {
    const { through, active, step } = laneLayouts[k];
    through.forEach(d => {
      const j = active.indexOf(d);
      lanes[b.id + "|" + d] = j < 0 ? (b.lane0 + b.lane1) / 2 : b.lane0 + j * step;
    });
  });
  const list = ids.map((d, i) => {
    const one = n === 1 ? 320 : top + i * Math.min(64, (bottom - top) / (n - 1));
    const mine = many ? boxes.map(b => lanes[b.id + '|' + d]).find(v => v != null) : null;
    return { id: d, y: n === 1 ? 300 : 150 + i * Math.min(100 + Math.min(40, TOPO.GROW / 6), (448 + EXT) / (n - 1)), lane: mine ?? (many && boxes[0] ? (boxes[0].y0 + boxes[0].y1) / 2 : one) };
  });
  const spot = d => list.find(o => o.id === d) || list.find(o => o.id === 'more');
  const lane = (d, gw) => lanes[(gw || boxes[0]?.id || 'gw-a') + '|' + spotId(d)] ?? (boxes[0] ? (boxes[0].y0 + boxes[0].y1) / 2 : 320);
  return { list, at: Object.fromEntries(list.map(o => [o.id, o])), more, spot, boxes, many, lane };
}
const bez = (x0, y0, x1, y1) => { const m = (x0 + x1) / 2; return `C${m},${y0} ${m},${y1} ${x1},${y1}`; };
/* One agent's line to one destination, with where it stops if refused. */
function routePath(L, r, y0, off = 0, denied = false, extra = 0) {
  const { G1, DX } = TOPO, AX = TOPO.AX + extra, o = L.spot(r.to), lane = L.lane(r.to, r.denied?.at && r.denied.at !== 'egress' ? r.denied.at : gwOf(r)) + off;
  // A bypass goes over the top of the gateway box, never through it. So does direct egress, a little higher.
  if (isEgress(r)) return denied ? { p: `M${AX},${y0} C290,${y0} 262,24 372,24 L884,24`, end: [890, 24] } : { p: `M${AX},${y0} C290,${y0} 262,24 372,24 L900,24 C950,24 938,${o.y - 20} ${DX},${o.y - 20}`, end: null };
  if (r.bypass) return { p: `M${AX},${y0} C290,${y0} 262,44 372,44 L884,44 C940,44 930,${o.y - 14} ${DX},${o.y - 14}`, end: denied ? [760, 44] : null };
  const p = `M${AX},${y0}${bez(AX, y0, G1[0], lane)}`;
  if (denied) return { p: p + `L${G1[1] - 26},${lane}`, end: [G1[1] - 20, lane] };
  return { p: p + `L${G1[1]},${lane}${bez(G1[1], lane, DX, o.y)}`, end: null };
}
/* The Topology search box: a debounced filter by agent name, namespace or kagent instance, with the match count and a clear button. */
function topoSearch() {
  const on = !!TQ.q.trim(), total = realAgents().length, n = on ? topoAgents().filter(a => a.id !== OUTSIDERS).length : total;
  const count = on ? `${fmtN(n)} of ${fmtN(total)}` : `${fmtN(total)}`;
  return `<div class="toposearch${on ? ' on' : ''}" role="search"><label class="toposearch-box"><svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><input type="search" data-topoq value="${esc(TQ.q)}" placeholder="Find agents" aria-label="Find agents in the Topology by name, namespace or kagent instance" autocomplete="off" spellcheck="false" enterkeyhint="search" aria-describedby="topoqn"/><button type="button" class="toposearch-clear" data-topoq-clear aria-label="Clear the Topology search" title="Clear (Esc)"${on ? '' : ' hidden'}>&times;</button></label><span class="toposearch-n" id="topoqn" role="status" aria-live="polite" title="${on ? 'Agents matching the Topology search' : 'Agents in the Topology'}">${count}</span></div>`;
}
/* Why a kagent instance box says "name clash": the same namespace and agent name exist on another kagent instance. */
function clashDetail(list) {
  const out = [];
  for (const a of list) {
    if (!a.nameClash) continue;
    const others = [...new Set(AGENTS.filter(o => o !== a && o.namespace === a.namespace && o.name === a.name && (o.instance || 'default') !== (a.instance || 'default')).map(o => o.instance || 'default'))];
    out.push(`${a.namespace}/${a.name} is also on ${others.join(' and ') || 'another kagent instance'}`);
  }
  return out.length ? 'Name clash: ' + out.join('; ') + '. Each is a separate agent, told apart by its kagent instance.' : '';
}
let topoTick = () => {}, TOPO_PARTIAL = false;
function friendlyInstance(key) {
  const raw = String(key || 'default');
  const m = raw.match(/^idp-(.+)-([a-z])$/i);
  if (!m) return raw;
  const cluster = (typeof M !== 'undefined' && M && M.cluster) ? M.cluster : ('kind-' + m[1]);
  return cluster + ' · identity issuer ' + m[2].toUpperCase();
}
function instanceHeader(g, clash) {
  let label = friendlyInstance(g.key || 'default');
  if (label.includes('://')) {
    try { label = new URL(label).host || label; } catch {}
  } else if (label.includes('/') && g.issuer) {
    try { label = new URL(g.issuer).host; } catch { label = g.issuer; }
  }
  const width = t => t.length * 6.25;
  const badgeW = clash ? clash.length * 5.5 + 10 : 0;
  const avail = 192;
  const lines = [];
  if (width(label) + badgeW <= avail) return { label, lines: [label], stacked: false };
  let rest = label;
  while (width(rest) > avail) {
    let cut = Math.floor(avail / 6.25);
    const part = rest.slice(0, cut);
    const sep = Math.max(part.lastIndexOf('.'), part.lastIndexOf('-'), part.lastIndexOf('/'), part.lastIndexOf('_'), part.lastIndexOf(' '));
    if (sep > 3) cut = sep + 1;
    lines.push(rest.slice(0, cut)); rest = rest.slice(cut);
  }
  if (rest) lines.push(rest);
  const stacked = !!clash && width(lines[lines.length - 1]) + badgeW > avail;
  return { label, lines, stacked };
}

function instanceSummary() {
  if (isLive()) return '';
  const groups = new Map();
  for (const a of AGENTS) {
    if (a.id === OUTSIDERS) continue;
    const key = a.instance || 'default';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(a);
  }
  if (groups.size < 2) return '';
  return `<div class="topoinstances" aria-label="kagent instances">` + [...groups].map(([key, list]) => {
    const shown = list.slice(0, 3);
    const clash = list.some(a => a.nameClash);
    const clashWhy = clash ? clashDetail(list) : '';
    return `<div class="topoinstance" data-summary-instance="${esc(key)}"><div class="row sp"><b>${esc(instanceHeader({ key, issuer: list[0].issuer || '' }, '').label)}</b>${clash ? '<span class="topoinstance-clash" title="' + esc(clashWhy) + '">name clash</span>' : ''}</div><div class="topoinstance-agents">${shown.map(a => esc(a.name)).join(', ')}${list.length > shown.length ? ', and ' + fmtN(list.length - shown.length) + ' more' : ''}</div></div>`;
  }).join('') + '</div>';
}
/* Names on destination cards. The hover title keeps the full name. */
function shortDestName(name, type) {
  const full = String(name ?? '');
  if (type === 'a2a' || full.includes(' ')) return full;
  const t = full.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0];
  const k8s = t.match(/^([a-z0-9-]+)\.([a-z0-9-]+)\.svc(?:\.cluster\.local)?(?::\d+)?$/i);
  if (k8s) return k8s[1];
  if (/\.cluster\.local(?::\d+)?$/i.test(t)) return t.split('.')[0];
  return full.replace(/-mcp-route$/i, '') || full;
}
function distinctDestName(d, L) {
  const full = String(d.name ?? ''), name = shortDestName(full, d.type);
  const clash = L.list.some(o => o.id !== 'more' && DEST[o.id] && DEST[o.id] !== d && shortDestName(String(DEST[o.id].name ?? ''), DEST[o.id].type) === name);
  if (!clash) return name;
  const t = full.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0];
  const k8s = t.match(/^([a-z0-9-]+)\.([a-z0-9-]+)\.svc(?:\.cluster\.local)?(?::\d+)?$/i);
  if (k8s) return k8s[1] + '.' + k8s[2];
  return full.replace(/-mcp-route$/i, '-route');
}
let destMeasureCtx = null;
function destFit(text, available, size = 13) {
  text = String(text ?? '');
  if (destMeasureCtx === null) {
    try { destMeasureCtx = document.createElement('canvas').getContext('2d') || false; } catch { destMeasureCtx = false; }
  }
  const width = t => {
    if (destMeasureCtx) {
      const family = getComputedStyle(document.body).fontFamily || 'sans-serif';
      destMeasureCtx.font = '600 ' + size + 'px ' + family;
      return destMeasureCtx.measureText(t).width * 1.04;
    }
    return t.length * size * .65;
  };
  if (width(text) <= available) return text;
  let n = text.length - 1;
  while (n > 1 && width(text.slice(0, n) + '…') > available) n--;
  return text.slice(0, n) + '…';
}

let phoneDiagram = false;
const phoneTopo = () => innerWidth <= 600;
function phoneAgent(a) {
  const R = routesOf(a.id);
  const workload = String(a.id).startsWith('workload:') || a.id === 'not-an-agent';
  const st = workload ? 'Workload' : typeof agentState === 'function' ? agentState(a)[0] : a.running ? 'Running' : 'Suspended';
  return '<div class="tm-card tm-agent" data-open="' + esc('agent:' + a.id) + '" tabindex="0" role="button" title="' + esc(a.name) + '"><span class="tm-name">' + esc(a.name) + '</span><span class="tm-sub">' + reqs(callsOf(R)) + ' · ' + esc(st) + '</span>'  + (typeof pendingApprovalsForAgent === 'function' && pendingApprovalsForAgent(a).length ? '<button type="button" class="tm-issue" data-approval-review="' + esc(pendingApprovalsForAgent(a)[0].id) + '">Awaiting approval</button>' : '') + '</div>';
}
function phoneTopology(lod, TA, L) {
  const f = topoFilter(), ids = f ? new Set(f) : null;
  const visible = R => ids ? R.filter(r => ids.has(r.agent)) : R;
  const counts = R => reqs(callsOf(R)) + ' · ' + fmtN(denOf(R)) + ' denied';
  let left = '';
  if (lod) {
    const owner = new Map();
    lodGroups.forEach((g, i) => g.agents.forEach(a => owner.set(a.id, i)));
    const byGroup = lodGroups.map(() => []);
    for (const r of visible(ROUTES)) { const i = owner.get(r.agent); if (i != null) byGroup[i].push(r); }
    left = '<h3>Namespaces</h3>' + lodGroups.map((g, i) => {
      const n = g.agents.length, run = Math.max(0, g.running - g.agents.filter(a => a.running && a.denied).length), dn = g.deniedAgents;
      const isOpen = lodIsOpen(g), issues = !g.more && typeof nsIssueCount === 'function' ? nsIssueCount(g.ns) : 0;
      const R = byGroup[i];
      const seg = [[run, 'var(--accent)'], [dn, 'var(--red)'], [Math.max(0, n-run-dn), 'var(--faint)']].map(([v,c]) => '<i style="width:' + (n ? v/n*100 : 0) + '%;background:' + c + '"></i>').join('');
      const agents = isOpen ? [...g.agents].sort((a,b) => b.calls-a.calls).slice(0, LOD_OPEN) : [];
      const onlyWork = g.agents.every(a => a.id === 'not-an-agent' || String(a.id).startsWith('workload:'));
      const mixed = g.agents.some(a => a.id === 'not-an-agent' || String(a.id).startsWith('workload:'));
      return '<div class="tm-group"><div class="tm-card tm-nscard"><button type="button" class="tm-nsbtn" data-ns="' + esc(g.ns) + '" aria-expanded="' + isOpen + '"><span class="tm-name">' + (g.more ? '' : isOpen ? '▾ ' : '▸ ') + esc(g.ns) + '</span><span class="tm-sub">' + plural(n, onlyWork ? 'caller' : mixed ? 'item' : 'agent') + ' · ' + counts(R) + '</span><span class="tm-bar" title="Blue: running; red: agents with denied requests; grey: suspended or idle">' + seg + '</span></button>' +
        (issues ? '<button type="button" class="tm-issue" data-fixit="ns:' + esc(g.ns) + '" title="' + esc(typeof nsIssueWhy === 'function' ? nsIssueWhy(g.ns) : '') + '">' + issues + (issues === 1 ? ' issue' : ' issues') + '</button>' : '') + '</div>' +
        (isOpen ? '<div class="tm-children">' + agents.map(phoneAgent).join('') + (n > agents.length ? '<p class="tm-sub">' + fmtN(n-agents.length) + ' more in the Agents panel</p>' : '') + '</div>' : '') + '</div>';
    }).join('');
  } else {
    const list = [...TA].sort((a,b) => b.calls-a.calls);
    left = '<h3>Agents</h3><div class="tm-agents">' + list.slice(0, 40).map(phoneAgent).join('') + '</div>' + (list.length > 40 ? '<p class="tm-sub">' + fmtN(list.length-40) + ' more in the Agents panel. Find an agent with the search above.</p>' : '');
  }
  const gateways = D.gateways.map(g => {
    const H = visible(ROUTES).filter(r => r.historicalGateway);
    return '<div class="tm-card tm-gateway" data-open="gateway:' + esc(g.id) + '" tabindex="0" role="button"><span class="tm-name">agentgateway</span><span class="tm-sub">' + esc(g.name) + (g.kind === 'external' ? ' · home lab' : '') + '</span><span class="tm-sub">' + esc(countLines(gwSeen(g.id))[0]) + '</span>' +
      (H.length ? '<span class="tm-sub">History: ' + reqs(callsOf(H)) + '</span>' : '') + '</div>';
  }).join('');
  const dests = L.list.map(o => {
    const more = o.id === 'more', d = more ? null : DEST[o.id];
    const R = more ? visible(ROUTES.filter(r => L.more.includes(r.to))) : visible(routesTo(o.id));
    const full = more ? plural(L.more.length, 'more destination') : d.name;
    const name = more ? full : distinctDestName(d, L);
    const badge = more ? '' : ({llm:'LLM',mcp:'MCP',a2a:'A2A',bypass:'NET',egress:'NET'}[d.type] || d.type || '').toUpperCase();
    return '<div class="tm-card tm-dest" data-dest="' + esc(o.id) + '" data-open="' + esc(more ? 'kpi:mcp' : destKey(o.id)) + '" tabindex="0" role="button" title="' + esc(full) + '"><div class="tm-desthead"><span class="tm-name">' + esc(name) + '</span>' + (badge ? '<span class="tm-badge">' + esc(badge) + '</span>' : '') + '</div><span class="tm-sub">' + counts(R) + ' · ' + esc(M.span || '') + '</span></div>';
  }).join('');
  return '<div class="topomobile"><button type="button" class="pill tm-switch" data-phone-diagram>Show diagram</button>' + left +
    '<div class="tm-link" aria-hidden="true"></div><h3>Gateway</h3>' + gateways +
    '<div class="tm-link" aria-hidden="true"></div><h3>Destinations</h3><div class="tm-dests">' + (dests || '<p class="tm-sub">No destinations in this window.</p>') + '</div></div>';
}
document.addEventListener('click', e => {
  if (!e.target.closest?.('[data-phone-diagram]')) return;
  e.preventDefault(); e.stopImmediatePropagation();
  phoneDiagram = !phoneDiagram;
  repaintTopo();
}, true);
let phoneWas = innerWidth <= 600;
addEventListener('resize', () => {
  const is = innerWidth <= 600;
  if (is !== phoneWas) { phoneWas = is; if (typeof repaintTopo === 'function') repaintTopo(); }
});

function topologyDraw() {
  const { AX, G1, DX } = TOPO, lod = lodOn(), live = isLive();
  // The left column first: it says how tall the canvas has to be, and the rest is laid out to that height.
  TOPO.GROW = Math.round(DY * 704 / 672); TOPO.EXT = TOPO.GROW;
  const plan = lod ? lodPlan() : null, TA = lod ? plan.agents : topoAgents(), filtered = !lod && !!topoFilter();
  const n = TA.length, tall = !lod && n <= 6, step = lod ? 20 : tall ? 100 + Math.min(40, TOPO.GROW / 6) : Math.max(20, Math.min(58, (520 + TOPO.GROW) / Math.max(1, n - 1))), nh = tall ? 52 : Math.max(17, Math.min(55, step - 3));
  const instGroups = [];
  if (!lod) {
    const byInst = new Map();
    for (const a of TA) {
      const outside = a.id === 'not-an-agent' || String(a.id).startsWith('workload:');
      const outsideLabel = a.id === 'not-an-agent' ? 'Not from an agent (source unknown)' : (a.namespace || 'workload');
      const key = outside ? outsideLabel : a.instance || 'default';
      if (!byInst.has(key)) byInst.set(key, { key, issuer: outside ? '' : a.issuer || '', agents: [], outside });
      byInst.get(key).agents.push(a);
    }
    // People and API clients are shown separately, after the kagent instances.
    for (const g of byInst.values()) if (!g.outside) instGroups.push(g);
    for (const g of byInst.values()) if (g.outside) instGroups.push(g);
  }
  const issCounts = new Map();
  for (const g of instGroups) if (g.issuer) issCounts.set(g.issuer, (issCounts.get(g.issuer) || 0) + 1);
  const AY = lod ? plan.ay : {};
  const kagentBoxes = [];
  let colEnd = lod ? plan.end : 0;
  if (!lod) {
    const padBot = 24, boxGap = 10, rowGap = tall ? 6 : 5;
    const boxNh = tall ? 62 : nh;
    let cy = 60;
    for (const g of instGroups) {
      const y0 = cy;
      const clashBefore = (issCounts.get(g.issuer) || 0) > 1 ? 'shared issuer' : g.agents.some(a => a.nameClash) ? 'name clash' : '';
      const header = instanceHeader(g, clashBefore);
      cy += 28 + (header.lines.length - 1 + (header.stacked ? 1 : 0)) * 14;
      for (let i = 0; i < g.agents.length; i++) {
        const a = g.agents[i];
        AY[a.id] = Math.round(cy + boxNh / 2);
        cy += boxNh + (i < g.agents.length - 1 ? rowGap : 0);
      }
      cy += padBot;
      const y1 = cy;
      const hasNameClash = g.agents.some(a => a.nameClash);
      const hasIssClash = (issCounts.get(g.issuer) || 0) > 1;
      kagentBoxes.push({ ...g, y0, y1, hasNameClash, hasIssClash });
      cy += boxGap;
    }
    colEnd = kagentBoxes.length ? kagentBoxes[kagentBoxes.length - 1].y1 : 0;
  }
  TOPO.EXT = Math.max(TOPO.GROW, Math.ceil(colEnd + 14 - TOPO.GY[1]));
  const EXT = TOPO.EXT, H = 704 + EXT, long = EXT > TOPO.GROW, L = topoLayout();
  const pairs = [];
  for (const a of TA) {
    const m = new Map();
    for (const r of routesOf(a.id)) { if (r.historicalGateway) continue; const k = r.to + (offGw(r) ? '!' : L.many ? '@' + gwOf(r) : ''); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
    for (const R of m.values()) pairs.push({ a: a.id, R, d: R[0].to + (!offGw(R[0]) && L.many ? '@' + gwOf(R[0]) : '') });
  }
  // Live draws what is happening now; the rest of the window is history, drawn only when asked for.
  const nowOnly = liveLines(), showHist = !nowOnly || HIST;
  if (nowOnly) { for (const x of pairs) x.hist = !x.R.some(recent); if (!HIST) pairs.splice(0, pairs.length, ...pairs.filter(x => !x.hist)); }
  const liveN = nowOnly ? pairs.filter(x => !x.hist).length : 0;
  const perA = {}, perD = {};
  pairs.forEach(p => { (perA[p.a] ||= []).push(p); (perD[p.d] ||= []).push(p); });
  const spread = (list, x, room) => list.length < 2 ? 0 : (list.indexOf(x) - (list.length - 1) / 2) * Math.min(5, room / (list.length - 1));
  const paths = pairs.map(x => {
    const den = x.R.every(r => r.denied), r = x.R.find(r => !r.denied) || x.R[0];
    const extra = !tall && nh < 29 && innerWidth > 600 && view === 'overview' ? 44 : 0;
    const { p, end } = routePath(L, r, AY[x.a] + spread(perA[x.a], x, nh * .6), 0, den, extra);
    const cred = x.R.some(z => z.cred === 'injected' || (!live && !z.bypass && z.cred !== 'none')) ? 'injected' : x.R.some(z => z.cred === 'none' || (!live && z.bypass)) ? 'none' : 'unknown'; const bauth = !offGw(r) && (x.R.some(z => z.backendAuth) || (!live && isLLM(r))); const ay = AY[x.a] + spread(perA[x.a], x, nh * .6); const ly = L.lane(r.to, r.denied?.at && r.denied.at !== 'egress' ? r.denied.at : gwOf(r)); return { p, end, a: x.a, c: r.bypass ? 'var(--amber)' : isEgress(r) ? (den ? 'var(--red)' : 'var(--muted)') : A[x.a].c, calls: callsOf(x.R), dash: offGw(r), thin: isEgress(r) && !den, to: r.to, gw: offGw(r) ? '' : gwOf(r), hist: !!x.hist, cred, bauth, ay, ly, egress: isEgress(r), den };
  });
  const placedEnds = [];
  for (const o of paths) {
    if (!o.end || o.dash) continue;
    const [x, y] = o.end;
    let nx = x;
    const clash = px => placedEnds.some(q => Math.abs(q[0] - px) < 15 && Math.abs(q[1] - y) < 15);
    while (clash(nx) && nx - 17 > G1[0] + 14) nx -= 17;
    if (nx !== x) {
      const old = 'L' + (G1[1] - 26) + ',' + y;
      if (o.p.endsWith(old)) o.p = o.p.slice(0, -old.length) + 'L' + (nx - 6) + ',' + y;
      o.end = [nx, y];
    }
    placedEnds.push(o.end);
  }
  const bypassRoutes = ROUTES.filter(r => r.bypass && !r.historicalGateway), bypassN = callsOf(bypassRoutes);
  const egressRoutes = ROUTES.filter(r => isEgress(r) && !r.historicalGateway), blockedOut = egressRoutes.filter(r => r.denied), blockedN = callsOf(blockedOut);

  topoTick = t => {
    if (typeof tlScrubbed === 'function' && tlScrubbed()) {
      document.querySelectorAll('#topo .pk').forEach(g => { g.style.display = 'none'; });
      return;
    }
    paths.forEach((o, i) => {
      if (o.hist) return;
      const el = document.getElementById('ln' + i); if (!el) return;
      const len = el.getTotalLength(), n = o.calls > 20 ? 3 : o.calls > 7 ? 2 : 1;
      for (let k = 0; k < n; k++) {
        const u = (t * (110 / len) + k / n + i * .173) % 1, q = el.getPointAtLength(u * len), g = document.getElementById(`d${i}_${k}`);
        if (!g) continue;
        // In Party a suspended actor sends nothing. In Live the dots stand for the window's calls.
        g.style.display = live || A[o.a].running ? '' : 'none';
        g.setAttribute('transform', `translate(${q.x},${q.y})`);
      }
    });
  };
  if (!TOPO_PARTIAL) anim.push(t => topoTick(t));

  const fit = (t, max) => t.length > max ? t.slice(0, max - 1) + '…' : t;
  const midFit = (t, max) => { t = String(t || ''); if (t.length <= max) return t; const keep = Math.max(2, max - 1), head = Math.ceil(keep * 0.55), tail = keep - head; return t.slice(0, head) + '…' + t.slice(t.length - tail); };
  const stateInfo = a => {
    const label = typeof agentState === 'function' ? agentState(a)[0] : (a.running ? 'Running' : 'Suspended');
    const snap = !a.running && label === 'Suspended';
    const tip = label === 'Running' ? 'Running on Agent Substrate' : label === 'Suspended' ? 'Suspended by Agent Substrate, resumes from snapshot on next request' : label === 'Idle' ? 'Idle: no sandbox is running' : label;
    return { label, snap, tip, colour: label === 'Running' ? 'var(--ok)' : 'var(--muted)' };
  };
  const node = (key, x, y, w, h, c, name, l2, l3, bad, right = '') => {
    const id = String(key).slice(6), a = A[id] || {};
    const wide = Math.min(236, Math.max(w, 36 + String(name).length * 7.1));
    const sel = id === CTX;
    const req = callsOf(routesOf(id)), den = denOf(routesOf(id));
    const st = stateInfo(a);
    const nameMax = Math.max(8, Math.floor((wide - 48) / 7.1));
    const chipW = Math.max(40, String(fmtN(req)).length * 7 + 28);
    return `<g class="agentcard${sel ? ' selected' : ''}" data-open="${key}" tabindex="0" role="button" aria-label="${esc(name)}">
    <rect class="cardbg" x="${x}" y="${y - h / 2}" width="${wide}" height="${h}" rx="12" style="fill:var(--glass2);stroke:var(--hair)"/>
    ${String(id).startsWith('workload:') || id === 'not-an-agent' ? `<rect class="workloadicon" x="${x + 11.5}" y="${y - 20.5}" width="9" height="9" rx="2" style="fill:none;stroke:var(--muted)" stroke-width="1.5"><title>${id === 'not-an-agent' ? 'Not from an agent, source unknown' : 'Workload, not an agent'}</title></rect>` : c ? `<circle cx="${x + 16}" cy="${y - 16}" r="4.2" style="fill:${a.running ? c : 'transparent'};stroke:${c}" stroke-width="1.4"/>` : ''}
    <text x="${x + 28}" y="${y - 12}" font-size="13" font-weight="600" style="fill:var(--ink)">${esc(midFit(name, nameMax))}<title>${esc(name)}</title></text>
    <rect x="${x + 12}" y="${y - 2}" width="${chipW}" height="16" rx="8" style="fill:var(--track)"/><text x="${x + 18}" y="${y + 10}" font-size="10.5" font-weight="600" style="fill:var(--ink)">${fmtN(req)} req</text>
    <rect x="${x + 16 + chipW}" y="${y - 2}" width="58" height="16" rx="8" style="fill:${den ? 'color-mix(in srgb,var(--red) 16%,transparent)' : 'color-mix(in srgb,var(--ok) 14%,transparent)'}"/><text x="${x + 22 + chipW}" y="${y + 10}" font-size="10.5" font-weight="600" style="fill:${den ? 'var(--red)' : 'var(--ok)'}">${den ? fmtN(den) + ' denied' : '0 denied'}</text>
    <g class="statebadge"><title>${esc(st.tip)}</title><rect x="${x + 12}" y="${y + 17}" width="${st.snap ? 96 : 76}" height="15" rx="7" style="fill:color-mix(in srgb,${st.colour} 14%,transparent)"/>${st.snap ? `<rect x="${x + 18}" y="${y + 21}" width="8" height="6" rx="1" fill="none" style="stroke:${st.colour}" stroke-width="1"/>` : ''}<text x="${x + (st.snap ? 30 : 20)}" y="${y + 28}" font-size="10" font-weight="600" style="fill:${st.colour}">${esc(st.label)}${st.snap ? ' · snapshot' : ''}</text></g>${right}</g>`;
  };
  const small = (a, x0 = 18) => { const y = AY[a.id], c = callsOf(routesOf(a.id)); return `<g data-open="agent:${a.id}" tabindex="0" role="button" aria-label="${a.id}"${x0 > 18 ? ` class="ingroup" data-in="${esc(a.namespace)}"` : ''}>
    <rect x="${x0}" y="${y - nh / 2}" width="${212 - x0}" height="${nh}" rx="${Math.min(9, nh / 2)}" style="fill:var(--glass2);stroke:var(--hair)"/>
    ${String(a.id).startsWith('workload:') || a.id === 'not-an-agent' ? `<rect class="workloadicon" x="${x0 + 8.5}" y="${y - 3.5}" width="7" height="7" rx="1.5" style="fill:none;stroke:var(--muted)" stroke-width="1.5"><title>${a.id === 'not-an-agent' ? 'Not from an agent, source unknown' : 'Workload, not an agent'}</title></rect>` : `<circle cx="${x0 + 12}" cy="${y}" r="3.5" style="fill:${a.running ? a.c : 'transparent'};stroke:${a.c}" stroke-width="1.5"/>`}
    <text x="${x0 + 22}" y="${y + 3.8}" font-size="${nh < 20 ? 10.5 : 11.5}" font-weight="600" style="fill:var(--ink)">${midFit(a.name, x0 > 18 ? 18 : 20)}<title>${a.name}</title></text>
    <text class="count" x="204" y="${y + 3.8}" text-anchor="end" font-size="10.5" style="fill:${a.denied ? 'var(--red)' : 'var(--muted)'}">${fmtN(c)}</text>${typeof approvalBadgeMarkup === 'function' ? approvalBadgeMarkup(a, x0, y, nh) : ''}</g>`; };
  const tag = (x, y, t) => `<rect x="${x}" y="${y - 9}" width="36" height="18" rx="5" style="fill:var(--track)"/><text x="${x + 18}" y="${y + 4}" text-anchor="middle" font-size="10" font-weight="600" style="fill:var(--ink)">${t}</text>`;
  const gwBox = (g, x0, x1, y0, y1) => {
    const sub = g.name === "agentgateway" ? fit(g.sub || "", 30) : fit(g.name, 28);
    const cx = (x0 + x1) / 2;
    const R = gwRoutes(g.id).filter(r => !offGw(r));
    const policies = g.policies || [];
    const policyLabel = policies.length ? pluralPolicies(policies.length) : g.error ? 'policies unknown' : 'no policy read';
    const senders = fromSenders(R);
    const details = [senders ? 'Requests ' + senders : '', policies.length ? 'Policies: ' + policies.map(p => p.name).join(', ') : policyLabel].filter(Boolean).join('. ');
    return `<g class="gwbox" data-open="gateway:${g.id}" tabindex="0" role="button" aria-label="${esc(gwLabel(g) + '. ' + details)}"><title>${esc(gwLabel(g) + (ROUTES.some(r => r.historicalGateway) ? '. History: ' + reqs(callsOf(ROUTES.filter(r => r.historicalGateway))) : ''))}</title><rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" rx="18" style="fill:var(--glass2);stroke:color-mix(in srgb,var(--accent) 55%,transparent)" stroke-width="1.6"/>
    <text x="${cx}" y="${y0 + 19}" text-anchor="middle" font-size="14" font-weight="600" style="fill:var(--ink)">agentgateway</text>
    <text x="${cx}" y="${y0 + 35}" text-anchor="middle" font-size="11" style="fill:var(--muted)">${esc(sub)}</text>
    <text class="carries" x="${cx}" y="${y0 + 50}" text-anchor="middle" font-size="10.5" font-weight="600" letter-spacing=".4" style="fill:var(--accent)">${carries(g)}</text>
    <text class="count" x="${cx}" y="${y0 + 66}" text-anchor="middle" font-size="11" font-weight="600" style="fill:var(--ink)">${countLines(gwSeen(g.id))[0]}</text>
    <g class="gwpolicy" data-open="gateway:${g.id}" data-gwpolicy="${esc(g.id)}" tabindex="0" role="button" aria-label="${esc(policyLabel + '. ' + policies.map(p => p.name).join(', ') + '. Open the policy list')}">
      <rect x="${cx - 55}" y="${y0 + 72}" width="110" height="17" rx="5" style="fill:transparent"/>
      <text class="gwpol" x="${cx}" y="${y0 + 84}" text-anchor="middle" font-size="10.5" font-weight="500" style="fill:var(--accent)">${esc(policyLabel)}</text>
    </g>
    <line class="gwdivider" x1="${x0 + 12}" x2="${x1 - 12}" y1="${y0 + 93}" y2="${y0 + 93}" style="stroke:var(--hair)" pointer-events="none"/>
    </g>`;
  };
  const gwPolicyTips = D.gateways.map(g => {
    const b = L.boxes.find(x => x.id === g.id);
    if (!b) return '';
    const names = (g.policies || []).map(p => p.name);
    if (!names.length) names.push(g.error ? 'policies unknown' : 'no policy read');
    const senders = fromSenders(gwRoutes(g.id).filter(r => !offGw(r)));
    const all = senders ? ['Requests ' + senders, ...names] : names;
    const w = 228, h = 14 + all.reduce((n, name) => n + Math.max(1, Math.ceil(String(name).length / 32)), 0) * 16, x = G1[1] + 10, y = Math.max(64, Math.min(b.y0 - 4, 704 + TOPO.EXT - 72 - h));
    return `<foreignObject class="gwpoltip" data-gwpoltip="${esc(g.id)}" x="${x}" y="${y}" width="${w}" height="${h}" role="tooltip"><div xmlns="http://www.w3.org/1999/xhtml" class="gwpoltip-body">${all.map(n => '<div>' + esc(n) + '</div>').join('')}</div></foreignObject>`;
  }).join('');
  const TYPE = { llm: 'LLM', mcp: 'MCP', a2a: 'A2A', bypass: 'DIRECT', egress: 'DIRECT' };
  const routeCred = r => {
    if (r.cred === "injected" || r.cred === "none") return r.cred;
    if (!live) return r.bypass ? "none" : "injected";
    return "unknown";
  };
  const credSummary = R => {
    let inj = 0, none = 0;
    for (const r of R) { const c = routeCred(r); if (c === "injected") inj += r.calls; else if (c === "none") none += r.calls; }
    return { inj, none, reported: inj + none > 0 };
  };
  const egressSummary = R => {
    let allow = 0, deny = 0;
    for (const r of R) { if (!isEgress(r)) continue; if (r.denied) deny += r.calls; else allow += r.calls; }
    return { allow, deny, any: allow + deny > 0 };
  };
  const destFilter = typeof topoFilter === 'function' ? topoFilter() : null;
  const destIds = destFilter ? new Set(destFilter) : null;
  const destCardRoutes = R => destIds ? R.filter(r => destIds.has(r.agent)) : R;
  const destNode = o => {
    const more = o.id === 'more', d = more ? null : DEST[o.id];
    const R = destCardRoutes(more ? ROUTES.filter(r => L.more.includes(r.to)) : routesTo(o.id));
    const full = more ? plural(L.more.length, 'more destination') : String(d.name ?? o.id);
    const name = more ? full : distinctDestName(d, L);
    const cs = credSummary(R), es = egressSummary(R);
    const req = callsOf(R), den = denOf(R);
    const x = DX, y = o.y, w = 206, h = L.list.length > 6 ? 50 : 52;
    const badge = more ? '' : TYPE[d.type] === 'DIRECT' ? 'NET' : TYPE[d.type] || '';
    const badgeX = x + w - 10 - 36;
    const label = destFit(name, (badge ? badgeX - 9 : x + w - 12) - (x + 12));
    const tip = [full, reqs(req) + ', ' + fmtN(den) + ' denied · ' + (M.span || ''), more ? '' : d.sub,
      more ? L.more.map(id => DEST[id]?.name || id).join(', ') : '',
      cs.reported ? 'credential injected ' + cs.inj + ' / not injected ' + cs.none : '',
      es.any ? 'egress allowed ' + es.allow + ' / denied ' + es.deny : ''].filter(Boolean).join(' · ');
    const key = more ? 'kpi:mcp' : destKey(o.id);
    const deniedText = fmtN(den) + ' denied';
    return '<g class="destcard" data-dest="' + esc(o.id) + '" data-open="' + esc(key) + '" tabindex="0" role="button" aria-label="' + esc(full + '. ' + reqs(req) + ', ' + deniedText) + '">' +
      '<title>' + esc(tip) + '</title>' +
      '<rect class="cardbg" x="' + x + '" y="' + (y-h/2) + '" width="' + w + '" height="' + h + '" rx="12" style="fill:var(--glass2);stroke:var(--hair)"/>' +
      '<text class="destname" x="' + (x+12) + '" y="' + (y-6) + '" font-size="13" font-weight="600" style="fill:var(--ink)">' + esc(label) + '<title>' + esc(full) + '</title></text>' +
      (badge ? '<g class="destbadge">' + tag(badgeX, y-10, badge) + '</g>' : '') +
      '<text class="destcount" x="' + (x+12) + '" y="' + (y+14) + '" font-size="11" style="fill:var(--muted)"><tspan font-weight="600" style="fill:var(--ink)">' + esc(fmtN(req) + ' req') + '</tspan><tspan> · </tspan><tspan style="fill:' + (den ? 'var(--red)' : 'var(--muted)') + '">' + esc(deniedText) + '</tspan></text>' +
      '<text x="' + (x+w-10) + '" y="' + (y+14) + '" text-anchor="end" font-size="10.5" style="fill:var(--muted)">' + esc(M.range || '') + '</text>' +
      '</g>';
  };
  // Denial counts sit outside the gateway in the space reserved above it, clear of routes and dots.
  let denialIndex = 0;
  const pillFor = (d, at) => {
    const v = sum(r => r.denied && r.to === d && r.denied.at === at && !offGw(r));
    if (!v || !L.spot(d)) return '';
    const t = fmtN(v) + ' denied ' + (v === 1 ? 'request' : 'requests');
    const row = denialIndex++;

    const px = 594;
    const py = 66 + ((bypassN ? 1 : 0) + (blockedN ? 1 : 0) + row) * 24;
    return linePill(px, py, t, 'var(--red)', keyFor(ROUTES.filter(r => r.denied && r.to === d && !offGw(r) && (!L.many || r.denied.at === at)), 'denied', d), t + ' on the way to ' + destName(d) + '. Open').replace('<g class="linepill"', '<g class="linepill" data-at="' + at + '"');
  };
  const pills = !showHist ? '' : Object.keys(DEST).sort((a, b) => deniedTo(b) - deniedTo(a)).map(d => L.boxes.map(b => pillFor(d, b.id)).join('')).join('');
  const boxOf = id => L.boxes.find(b => b.id === id);
  const gaps = live ? `<rect x="18" y="640" width="1158" height="48" rx="13" style="fill:var(--glass2);stroke:var(--hair)"/>
    <g data-open="gaps" tabindex="0" role="button" aria-label="Data gaps"><text x="36" y="669" font-size="12" font-weight="600" style="fill:var(--ink)">Data gaps (${M.unavailable.length}) ›</text><title>Items with no source, listed with the reason</title></g>
    <g data-open="trace:0" tabindex="0" role="button" aria-label="Requests traced end to end"><rect x="820" y="649" width="340" height="30" rx="9" style="fill:transparent;stroke:var(--hair)"/><text x="836" y="669" font-size="12" font-weight="600" style="fill:var(--ink)">${M.traces.length ? `End-to-end trace: ${plural(M.traces.length, 'request')} linked ›` : 'End-to-end trace: not linked yet ›'}<title>${esc(M.traceNote || 'The agent spans and the gateway spans do not share a trace ID yet.')}</title></text></g>`
    : `<rect x="18" y="640" width="1158" height="48" rx="13" style="fill:var(--glass2);stroke:var(--hair)"/>
    <text x="36" y="669" font-size="11" font-weight="600" letter-spacing="1" style="fill:var(--muted)">SUBSTRATE IDENTITY AND EGRESS</text>
    ${[['workload-issuer', 'agent identity'], ['k8s-credential-provider', 'credentials'], ['sign-in-issuer', 'user sign-in'], ['atenet-egress', 'outbound path']].map(([n, s], i) => `<g data-open="identity:${n}" tabindex="0" role="button" aria-label="${n}"><rect x="${[280, 492, 742, 938][i]}" y="649" width="${[208, 244, 190, 204][i]}" height="30" rx="9" style="fill:transparent;stroke:transparent"/><g transform="translate(${[292, 504, 754, 950][i]},664)"><circle cx="0" cy="0" r="4" style="fill:var(--ok)"/><text x="12" y="4.5" font-size="12.5" font-weight="600" style="fill:var(--ink)">${n}<tspan font-weight="400" font-size="11" dx="7" style="fill:var(--muted)">${s}</tspan></text></g></g>`).join('')}`;

  // What the canvas says about itself: how many agents are drawn, and why an agent has no line.
  const idle = filtered && TA.length && TA.every(a => !routesOf(a.id).length);
  const note = lod ? 'Namespace bar: blue running, red agents with denied requests, grey suspended or idle' : filtered ? `${TA.length === 1 ? esc(TA[0].name) : `${fmtN(TA.length)} of ${fmtN(AGENTS.length)} agents`} · filter on` : `${plural(TA.length, 'agent')}${long ? ' · scroll for more' : ''}`;
  // Live with nothing happening: the boxes stay, and old traffic is not drawn.
  const liveLn = nowOnly ? (lod ? lodTrunksLive() : liveN) : 0;
  const lnote = linesNote(liveLn);
  const forced = topoForced() && !topoFilter();
  const ctl = `<div class="topoctl"><div class="seg mini topogroup" role="group" aria-label="Draw the Topology by">${[['agents', 'Agents', forced ? `More than ${TOPO_FORCE} agents are always grouped by namespace` : 'One box per agent'], ['ns', 'Namespaces', 'One box per namespace. Open a namespace to see its agents']].map(([k, n, tip]) => `<button type="button" data-topogroup="${k}" class="${(k === 'ns') === lod ? 'on' : ''}" aria-pressed="${(k === 'ns') === lod}" title="${tip}"${k === 'agents' && forced ? ' disabled' : ''}${filtered ? ' disabled' : ''}>${n}</button>`).join('')}</div>${lod ? `<button type="button" class="pill topoexpand" data-topoexpand="${plan.allOpen ? 'none' : 'all'}">${plan.allOpen ? 'Collapse all' : 'Expand all'}</button>` : ''}
    ${topoSearch()}
    <div class="toponote faint" id="lodnote" title="${esc(note.replace(/<[^>]+>/g, ''))}">${note}</div>${nowOnly ? `<div class="toponote faint" id="linesnote" title="${esc(lnote)}">${lnote}</div>` : ''}</div>`;
  return `<div class="abs glass topo${long ? ' long' : ''}${phoneTopo() && !phoneDiagram ? ' phone-list' : ''}" style="left:calc(348px + var(--dx,0px) * .18);top:332px;width:calc(1196px + var(--dx,0px) * .57);height:calc(724px + var(--dy,0px))">
  <div class="row sp" style="padding:16px 18px 0"><h2 class="row">${ic('link')}Topology</h2>
    <div class="row muted topolegend" style="gap:9px;font-size:12px">
      <span class="row"><svg width="26" height="8"><path d="M0 4H26" style="stroke:var(--muted)" stroke-width="2"/></svg>via gateway</span>
      <span class="row"><svg width="26" height="8"><path d="M0 4H26" style="stroke:var(--amber)" stroke-width="2" stroke-dasharray="6 4"/></svg>gateway bypass</span>
      ${egressRoutes.length ? '<span class="row"><svg width="26" height="8"><path d="M0 4H26" style="stroke:var(--red)" stroke-width="2" stroke-dasharray="6 4"/></svg>egress blocked</span>' : ''}<span class="row" title="Credential injected by atenet-egress (or backend auth at agentgateway)"><svg width="14" height="12" viewBox="0 0 14 12"><circle cx="4.5" cy="6" r="2.7" fill="none" style="stroke:var(--accent)" stroke-width="1.5"/><path d="M7.2 6H13M10.5 6V8.5M12.5 6V8" style="stroke:var(--accent)" stroke-width="1.4" stroke-linecap="round"/></svg>cred injected</span><span class="row" title="Call with no credential injected"><svg width="14" height="12" viewBox="0 0 14 12"><circle cx="4.5" cy="6" r="2.7" fill="none" style="stroke:var(--muted)" stroke-width="1.3" stroke-dasharray="2 1.5"/><path d="M7.2 6H12" style="stroke:var(--muted)" stroke-width="1.3" stroke-dasharray="2 1.5"/></svg>not injected</span><span class="row"><b style="color:var(--red)">×</b>denied</span>${lod ? '<span class="row"><i class="key" style="background:var(--accent)"></i>running<i class="key" style="background:var(--red)"></i>with denials<i class="key" style="background:var(--faint);opacity:.35"></i>suspended</span>' : ''}${nowOnly && !lod ? `<span class="row" id="livekey"><svg width="26" height="10"><path d="M0 5H26" style="stroke:var(--muted)" stroke-width="2"/><circle cx="13" cy="5" r="3.4" style="fill:var(--accent)"/></svg>live now (${LIVE_SECS} s)</span>${HIST ? `<span class="row" id="histkey"><svg width="26" height="8"><path d="M0 4H26" style="stroke:var(--muted);opacity:.45" stroke-width="2"/></svg>history (${M.span.replace(/^last (?=\d)/, '')})</span>` : ''}` : ''}<span id="litchip"></span>${histToggle()}</div></div>
  ${replayBar()}${ctl}${!live && (lod || long || (phoneTopo() && !phoneDiagram)) ? instanceSummary() : ''}${phoneTopo() ? (phoneDiagram ? '<button type="button" class="pill tm-switch" data-phone-diagram>Show readable list</button>' : phoneTopology(lod, TA, L)) : ''}<div class="toposcroll" tabindex="-1"><svg id="topo" width="1194" height="${Math.round(672 * H / 704)}" viewBox="0 0 1194 ${H}" data-agents="${TA.length}" data-lines="${nowOnly ? (HIST ? 'live+history' : 'live') : 'window'}" data-live="${liveLn}" data-mode="${lod ? 'ns' : filtered ? 'filter' : 'agents'}">
    ${kagentBoxes.map(b => {
      if (b.outside) {
        return '<g class="outsidebox"><title>' + (b.key === 'Not from an agent (source unknown)' ? 'Calls that are not from an agent, and whose source workload could not be resolved' : 'Workload in this namespace, not a kagent agent') + '</title><rect x="10" y="' + b.y0 + '" width="210" height="' + (b.y1 - b.y0) + '" rx="14" stroke-width="1.1"/><text x="20" y="' + (b.y0 + 17) + '" font-size="10.5" font-weight="600" style="fill:var(--ink)">' + esc(b.key) + '</text><text x="20" y="' + (b.y1 - 8) + '" font-size="9.5" style="fill:var(--muted)">' + (b.key === 'Not from an agent (source unknown)' ? 'source not resolved' : 'workload, not an agent') + '</text></g>';
      }
      const clash = b.hasIssClash ? 'shared issuer' : b.hasNameClash ? 'name clash' : '';
      const host = b.issuer ? b.issuer.replace('https://', '').replace('http://', '') : b.key;
      const clashWhy = b.hasNameClash && !b.hasIssClash ? clashDetail(b.agents) : '';
      const tip = 'kagent instance ' + b.key + ' (issuer: ' + (b.issuer || host) + ')' + (clashWhy ? '. ' + clashWhy : '');
      const bh = instanceHeader(b, clash);
      const badgeY = b.y0 + 17 + (bh.lines.length - 1 + (bh.stacked ? 1 : 0)) * 14;
      return `<g class="kagentbox" data-instance="${esc(b.key)}"><title>${esc(tip)}</title><rect x="10" y="${b.y0}" width="210" height="${b.y1 - b.y0}" rx="14" stroke-width="1.1"/>${bh.lines.map((line, i) => '<text x="20" y="' + (b.y0 + 17 + i * 14) + '" font-size="10.5" font-weight="600" style="fill:var(--ink)">' + esc(line) + '<title>' + esc(tip) + '</title></text>').join('')}${clash ? '<text x="212" y="' + badgeY + '" text-anchor="end" font-size="9.5" font-weight="600" style="fill:var(--amber)">' + clash + (clashWhy ? '<title>' + esc(clashWhy) + '</title>' : '') + '</text>' : ''}<g class="footchips"><title>Identity issuer, credential provider and atenet-egress</title><rect x="18" y="${b.y1 - 18}" width="46" height="13" rx="6" style="fill:var(--track)"/><text x="24" y="${b.y1 - 8}" font-size="8.5" style="fill:var(--muted)">issuer<title>Identity issuer for this kagent instance</title></text><rect x="68" y="${b.y1 - 18}" width="62" height="13" rx="6" style="fill:var(--track)"/><text x="73" y="${b.y1 - 8}" font-size="8.5" style="fill:var(--muted)">cred-provider<title>Supplies tool credentials when the gateway asks</title></text><rect x="134" y="${b.y1 - 18}" width="70" height="13" rx="6" style="fill:var(--track)"/><text x="139" y="${b.y1 - 8}" font-size="8.5" style="fill:var(--muted)">atenet-egress<title>Outbound path out of Agent Substrate</title></text></g></g>`;
    }).join('')}
    ${D.gateways.map(g => gwBox(g, G1[0], G1[1], boxOf(g.id).y0, boxOf(g.id).y1, L.many)).join('')}
    <defs><clipPath id="offgw"><path clip-rule="evenodd" d="M0,0H1194V${H}H0Z${L.boxes.map(b => `M${G1[0]},${b.y0}H${G1[1]}V${b.y1}H${G1[0]}Z`).join('')}"/></clipPath></defs>
    ${lod ? lodPaths() : ''}
    ${paths.map((o, i) => `<path id="ln${i}" class="ln${o.hist ? ' hist' : ''}" data-a="${o.a}" data-gw="${o.gw}" data-to="${esc(o.to)}" data-key="${edgeKey(o.a, o.to, o.dash)}" d="${o.p}" fill="none" style="stroke:${o.c};color:${o.c};--w:${o.thin ? 1.2 : o.dash ? 2 : 1.5}px;pointer-events:none" stroke-width="${o.thin ? 1.2 : o.dash ? 2 : 1.5}" ${o.dash ? `stroke-dasharray="${o.thin ? '3 5' : '7 5'}"` : ''}/>`).join('')}
    ${paths.map((o, i) => o.hist ? '' : [0, 1, 2].slice(0, o.calls > 20 ? 3 : o.calls > 7 ? 2 : 1).map(k => `<g id="d${i}_${k}" class="pk" data-a="${o.a}" style="pointer-events:none"><circle r="8" style="fill:${o.c};opacity:.22"/><circle r="3.4" style="fill:${o.c}"/><circle r="1.4" fill="#fff"/></g>`).join('')).join('')}
    ${paths.filter(o => o.end).map(o => `<path class="end${o.hist ? ' hist' : ''}" data-a="${o.a}" d="M${o.end[0] - 4.5},${o.end[1] - 4.5}l9,9m0,-9l-9,9" style="stroke:var(--red)" stroke-width="2.4" stroke-linecap="round"/>`).join('')}
    ${(() => { const keyIcon = (x, y, col, tip, a) => `<g class="credkey" data-a="${a}" transform="translate(${x},${y})" style="pointer-events:none"><circle cx="0" cy="0" r="6" style="fill:var(--solid);stroke:${col}" stroke-width="1.2"/><circle cx="-1.8" cy="0" r="1.7" fill="none" style="stroke:${col}" stroke-width="1.2"/><path d="M0 0H3.6M2 0V1.8M3.4 0V1.5" style="stroke:${col}" stroke-width="1.1" stroke-linecap="round"/><title>${tip}</title></g>`; const seenA = new Set(), seenG = new Set(); return paths.filter(o => !o.hist).map(o => { let out = ""; if (o.cred === "injected" && !seenA.has(o.a)) { seenA.add(o.a); out += keyIcon(AX + 14 + (!tall && nh < 29 && innerWidth > 600 && view === 'overview' ? 44 : 0), Math.round(o.ay), "var(--accent)", "Credential injected by atenet-egress", o.a); } if (o.bauth && !seenG.has(o.to)) { seenG.add(o.to); out += keyIcon(G1[1] + 10, Math.round(o.ly), "var(--accent2,var(--accent))", "Backend auth credential added by agentgateway", o.a); } return out; }).join(""); })()}
    ${[...paths].sort((a, b) => (a.dash && !a.egress ? 1 : 0) - (b.dash && !b.egress ? 1 : 0)).map(o => hitLine(edgeKey(o.a, o.to, o.dash), o.p, o.c, edgeLabel(o.a, o.to, o.dash, o.calls), 'offgw')).join('')}
    ${bypassN && showHist ? linePill(594, 64, `bypass · ${agentsIn(bypassRoutes).length === 1 ? agentsIn(bypassRoutes)[0].name : plural(agentsIn(bypassRoutes).length, 'agent')} · ${reqs(bypassN)}`, 'var(--amber)', keyFor(bypassRoutes, 'direct'), `Gateway bypass, ${reqs(bypassN)}. Open`) : ''}
    ${blockedN && showHist ? linePill(594, bypassN ? 88 : 64, `egress blocked · ${agentsIn(blockedOut).length === 1 ? agentsIn(blockedOut)[0].name : plural(agentsIn(blockedOut).length, 'agent')} · ${reqs(blockedN)}`, 'var(--red)', keyFor(blockedOut, 'egress'), `Egress blocked by atenet-egress, ${reqs(blockedN)}. Open`) : ''}
    ${pills}
    ${lod ? `<g id="lodnodes">${lodNodes()}</g>${TA.map(a => small(a, 34)).join('')}${plan.more.map(m => `<text class="lodmore" x="46" y="${m.y + 3.5}" font-size="10.5" style="fill:var(--muted)">and ${fmtN(m.n)} more in the Agents panel</text>`).join('')}` : TA.length ? TA.map(a => tall ? node('agent:' + a.id, 18, AY[a.id], 194, 62, a.c, a.name, countLines(routesOf(a.id))[0], !a.running ? 'suspended · snapshot' : a.id === 'fraud-screener' ? 'egress: atenet-egress' : RUNTIME[a.id], a.denied, typeof approvalBadgeMarkup === 'function' ? approvalBadgeMarkup(a, 18, AY[a.id], 62) : '') : small(a)).join('') : '<text x="18" y="110" font-size="12" style="fill:var(--muted)">' + (!filtered && typeof tlaIdleWindow === 'function' && tlaIdleWindow() ? 'No agents active in this window' : 'No agent matches the filter') + '</text>'}
    ${idle ? `<text id="topoidle" x="18" y="${Math.round(colEnd + 26)}" font-size="12" style="fill:var(--muted)">${TA.length === 1 ? 'This agent' : 'These agents'} made no request in the ${M.span}, so there is no line to draw.</text>` : ''}
    ${L.list.map(destNode).join('')}
    ${!lod && CTX && AY[CTX] != null ? (() => { const h = Math.min(22, Math.max(16, nh)); const above = AY[CTX] - (tall ? 31 : nh / 2) - h / 2 - 4; const py = above > 8 ? above : AY[CTX] + (tall ? 31 : nh / 2) + h / 2 + 4; return openPill(CTX, 18, py, h) + (typeof kagentPill === 'function' ? kagentPill(CTX, 72, py, h) : ''); })() : ''}
    ${gwPolicyTips}
    <g id="topofoot"${EXT ? ` transform="translate(0,${EXT})"` : ''}>${gaps}</g>
  </svg></div>
  </div>`;
}
const fleetSeg = () => `<div class="seg glass fleet" role="group" aria-label="Fleet size"><span class="segl">Fleet</span>${FLEETS.map(n => `<button data-fleet="${n}" class="${n === FLEET ? 'on' : ''}" aria-pressed="${n === FLEET}">${fleetName(n)}</button>`).join('')}</div>`;
const rangeSeg = () => `<div class="seg glass" role="group" aria-label="${isLive() ? 'Time range' : 'Time range for worker pool history'}">${RANGES.map(([k, n]) => `<button data-range="${k}" class="${k === (isLive() ? dataRange : range) ? 'on' : ''}" aria-pressed="${k === (isLive() ? dataRange : range)}">${n}</button>`).join('')}</div>`;
const overview = () => topbar('Overview') +
  title('Overview', `${fmtN(realAgents().length)} agents · ${plural(SERVERS.length, 'MCP server')} · ${isLive() ? plural(M.llms.length, 'model route') : '2 LLM providers'} · ${D.gateways.length !== 1 ? `${D.gateways.length} agentgateways` : 'one agentgateway'}`, `<div class="row" style="gap:12px">${isLive() ? '' : '<span class="row simextras" style="gap:12px"><button type="button" class="pill" data-story>Finance story (simulated)</button>' + fleetSeg() + '</span>'}${rangeSeg()}</div>`, 'overview') +
  kpis() + poolCard() + agentsPanel() + (typeof timelinePanel === 'function' ? timelinePanel() : '') + topology() + eventsPanel();

/* ---------- detail used by the modals ---------- */
let EVENTS = [], FIXES = {}, WIDE = [];
const orList = l => l.length > 2 ? `${l.slice(0, 2).join(', ')} and ${plural(l.length - 2, 'other')}` : l.join(' and ');
const unusedTools = s => (D.tools[s] || []).filter(t => !routesTool(s, t).length);
const IDENT = {
  'workload-issuer': ['Agent identity', 'Issues the identity an agent on Agent Substrate presents to the gateway.', 'shield'],
  'k8s-credential-provider': ['Credentials', 'Supplies tool credentials from the cluster when the gateway asks for them.', 'key'],
  'sign-in-issuer': ['User sign-in', 'Signs users in and issues the token that says who the request is for.', 'link'],
  'atenet-egress': ['Outbound path', 'The route traffic takes out of Agent Substrate towards the gateway.', 'gate'],
};
const destKey = id => `${DEST[id].type}:${id}`;

/* ---------- modal building blocks ---------- */
const open = key => `data-open="${key}" tabindex="0" role="button"`;
const closeBtn = (s = 'right:22px;top:24px') => `<button class="abs x" data-close aria-label="Close" style="${s};z-index:2">${ic('x')}</button>`;
const head = (icon, title, sub, pills = '', c = 'var(--accent)') => `${closeBtn('right:24px;top:32px')}
  <div class="row" style="gap:16px;padding-right:44px">
    <div class="x" style="width:54px;height:54px;border-radius:16px">${ic(icon, `width:24px;height:24px;color:${c}`)}</div>
    <div><div style="font-size:26px;font-weight:700;letter-spacing:-.02em">${title}</div><div class="muted">${sub}</div></div>
    <div class="row" style="margin-left:auto">${ctxChip()}${pills}</div></div>${ctxNote}`;
const stats = l => `<div style="display:grid;grid-template-columns:repeat(${l.length},1fr);gap:12px;margin-top:18px">${l.map(([n, k, c, s]) => [typeof n === 'number' ? fmtN(n) : n, k, c, s]).map(([v, k, c, s]) => `<div class="tile"><div class="lab">${k}</div><div style="font-size:24px;font-weight:700;white-space:nowrap;${c ? `color:${c}` : ''}">${v}</div>${s ? `<div class="muted" style="font-size:11.5px">${s}</div>` : ''}</div>`).join('')}</div>`;
const section = t => `<div class="cap" style="margin:20px 0 8px">${t}</div>`;
/* A clickable line: dot or icon, name, small print, value, optional bar. */
const line = ({ key, c, icon, name, sub, right, pct, bad }) => `<div class="hit" ${key ? open(key) : ''} style="border-top:1px solid var(--hair);padding:9px 8px;margin:0 -8px">
  <div class="row sp" style="gap:14px"><div class="row" style="min-width:0">${icon ? ic(icon, 'color:var(--muted)') : c ? dot(c) : ''}<div><b>${name}</b>${sub ? `<div class="faint" style="font-size:11.5px">${sub}</div>` : ''}</div></div>
  <div class="row" style="${bad ? 'color:var(--red);' : ''}white-space:nowrap">${right || ''}${key ? '<span class="faint" aria-hidden="true">›</span>' : ''}</div></div>
  ${pct === undefined ? '' : `<div class="bar" style="margin-top:6px"><i style="width:${pct}%;${bad ? 'background:var(--red)' : c ? `background:${c}` : ''}"></i></div>`}</div>`;
const tileOf = (inner, s = '') => `<div class="tile" style="padding-top:6px;padding-bottom:6px;${s}">${inner}</div>`;
const MANY = 8;
const byCalls = routes => { const m = new Map(); for (const r of routes) { if (!m.has(r.agent)) m.set(r.agent, []); m.get(r.agent).push(r); } return [...m].map(([id, r]) => [A[id], r, callsOf(r)]).sort((x, y) => y[2] - x[2]); };
const moreRow = n => n > 0 ? `<div class="faint" style="border-top:1px solid var(--hair);padding:8px 0 2px;font-size:12px">and ${plural(n, 'more agent')}; the Agents panel lists them all</div>` : '';
/* Up to eight agents are plain rows. More than that is the scrolling list with its search box, so no agent is left out. */
const agentLines = (routes, extra) => { const all = byCalls(routes); if (all.length > MANY) return agentList(agentRows(routes, extra), { height: 300 }); return all.slice(0, MANY).map(([a, r]) => {
  const d = denOf(r);
  return line({ key: 'agent:' + a.id, c: a.c, name: a.name, sub: extra ? extra(a, r) : RUNTIME[a.id], right: `<b>${fmtN(callsOf(r))}</b> ${callsOf(r) === 1 ? 'request' : 'requests'}${d ? ` · <span style="color:var(--red)">${denied(d)}</span>` : ''}` });
}).join('') + moreRow(all.length - MANY); };
const wrap = html => `<div class="stag" style="padding:28px 32px 30px">${html}</div>`;
/* Denials split by gateway and policy, with the agents underneath. */
function breakdown(here) {
  const cols = D.gateways.map(g => {
    const R = deniedAt(g.id), pols = [...new Set(R.map(r => r.denied.policy))];
    return `<div class="tile" data-gw="${g.id}" style="padding:10px 14px;${g.id === here ? 'border-color:color-mix(in srgb,var(--accent) 60%,transparent)' : ''}">
      <div class="row sp"><b>${gwLabel(g)}${g.id === here ? ' (this one)' : ''}</b><b style="color:var(--red)">${denied(callsOf(R))}</b></div>
      ${pols.map(p => { const P = R.filter(r => r.denied.policy === p); return `<div style="border-top:1px solid var(--hair);margin-top:7px;padding-top:6px"><div class="muted" style="font-size:12px">Policy ${p}: ${denied(callsOf(P))}, ${fromAgents(P, false)}</div>
        <div class="row" style="flex-wrap:wrap;margin-top:5px">${byCalls(P).slice(0, 4).map(([a, , n]) => `<span class="pill hit" ${open('agent:' + a.id)}>${dot(a.c)}${a.id}: ${denied(n)}</span>`).join('')}${agentsIn(P).length > 4 ? `<span class="muted" style="font-size:12px">+${plural(agentsIn(P).length - 4, 'more agent')}</span>` : ''}</div></div>`; }).join('')}
    </div>`;
  });
  const out = deniedAt('egress');
  if (out.length) cols.push(`<div class="tile" data-gw="egress" style="padding:10px 14px"><div class="row sp"><b>atenet-egress</b><b style="color:var(--red)">${denied(callsOf(out))}</b></div><div class="muted" style="font-size:12px">direct connections refused on the way out</div></div>`);
  return `${section(`Where requests were denied: ${denied(DENIED)} in total${DENIED ? ', ' + fromAgents(ROUTES, false) : ''}`)}<div style="display:grid;grid-template-columns:repeat(${Math.max(1, cols.length)},1fr);gap:12px">${cols.join('')}</div>`;
}

/* ---------- agent ---------- */
function pathSvg(a) {
  const c = a.c, R = routesOf(a.id);
  if (!R.length) return `<div class="empty" style="margin:28px">No calls by this agent in the ${M.span}.</div>`;
  // The gateways this agent's calls went through, in the page's order. Each gets a box round its own rows.
  const used = D.gateways.map(g => g.id).filter(g => R.some(r => !offGw(r) && gwOf(r) === g));
  const home = d => { const r = R.find(x => x.to === d && !offGw(x)); return r ? used.indexOf(gwOf(r)) : used.length; };
  const ids = Object.keys(DEST).filter(d => R.some(r => r.to === d)).sort((x, y) => callsOf(R.filter(r => r.to === y)) - callsOf(R.filter(r => r.to === x))).slice(0, 7);
  if (used.length > 1) ids.sort((x, y) => home(x) - home(y));
  const bypass = R.some(r => r.bypass), top = R.some(offGw) ? 34 : 8;
  const rowY = i => top + 58 + i * 44 + (used.length > 1 ? Math.min(home(ids[i]), used.length - 1) * 40 : 0), H = Math.max(rowY(ids.length - 1) + 30, top + 96), mid = (rowY(0) + rowY(ids.length - 1)) / 2;
  const sub = !isLive() && a.id === 'fraud-screener';
  const AX = 128, GWW = 150, G1 = sub ? 420 : 346, DX = 714, DW = 208;
  const fit = (t, n) => t.length > n ? t.slice(0, n - 1) + '…' : t;
  const box = (key, x, y, w, h, name, s, col, sc) => `<g ${open(key)} aria-label="${name}"><rect x="${x}" y="${y - h / 2}" width="${w}" height="${h}" rx="11" style="fill:var(--glass2);stroke:${col || 'var(--hair)'}"/>
    <text x="${x + w / 2}" y="${y - 3}" text-anchor="middle" font-size="12" font-weight="600" style="fill:var(--ink)">${fit(name, Math.floor(w / 7))}<title>${name}</title></text>
    <text x="${x + w / 2}" y="${y + 12}" text-anchor="middle" font-size="10.5" style="fill:${sc || 'var(--muted)'}">${s}</text></g>`;
  const gwBox = (id, x) => { const g = D.gateways.find(y => y.id === id); if (!g) return '';
    const rows = ids.map((d, i) => [d, i]).filter(([d]) => home(d) === used.indexOf(id)).map(([, i]) => rowY(i));
    const y0 = used.length > 1 && rows.length ? Math.min(...rows) - 50 : top, y1 = used.length > 1 && rows.length ? Math.max(...rows) + 24 : H - 4;
    return `<g ${open('gateway:' + id)} data-pathgw="${id}" aria-label="${gwLabel(g)}"><rect x="${x}" y="${y0}" width="${GWW}" height="${y1 - y0}" rx="14" style="fill:var(--glass2);stroke:color-mix(in srgb,var(--accent) 55%,transparent)"/>
    <text x="${x + GWW / 2}" y="${y0 + 17}" text-anchor="middle" font-size="11.5" font-weight="600" style="fill:var(--ink)">agentgateway</text>
    <text x="${x + GWW / 2}" y="${y0 + 30}" text-anchor="middle" font-size="10.5" style="fill:var(--muted)">${g.name === 'agentgateway' ? carries(g) : fit(g.name, 24)}<title>${g.name}</title></text></g>`; };
  const P = [], X = [], Y = [], C = [], boxes = [];
  ids.forEach((d, i) => {
    const r = R.filter(x => x.to === d), den = r.find(x => x.denied), y = rowY(i), direct = r.every(offGw), out = direct && r.every(isEgress);
    const FX = sub ? 256 : AX;
    let p;
    C.push(out ? (den ? 'var(--red)' : 'var(--muted)') : direct ? 'var(--amber)' : c);
    if (out && r.every(x => x.denied)) { p = `M64,${mid - 21}C64,14 110,14 180,14L${DX - 70},14`; X.push([DX - 62, 14]); }
    else if (direct) p = `M64,${mid - 21}C64,14 110,14 180,14L${DX - 60},14C${DX - 10},14 ${DX - 30},${y} ${DX},${y}`;
    else {
      p = (sub ? `M${AX},${mid}L${FX},${mid}` : `M${FX},${mid}`) + `C${FX + (sub ? 22 : 60)},${mid} ${G1 - (sub ? 22 : 60)},${y} ${G1},${y}`;
      if (den) { p += `L${G1 + GWW - 24},${y}`; X.push([G1 + GWW - 18, y]); }
      else p += `L${DX},${y}`;
    }
    P.push(p); Y.push(direct);
    boxes.push(box(destKey(d), DX, y, DW, 36, DEST[d].name, den ? `${denied(denOf(r))} · ${den.denied.policy}` : `${reqs(callsOf(r))}${out ? ' allowed out' : direct ? ' direct' : ' allowed'}`, '', den ? 'var(--red)' : out ? '' : direct ? 'var(--amber)' : ''));
  });
  const id = 'pm' + (++uid);
  anim.push(t => P.forEach((_, i) => {
    const el = document.getElementById(id + 'p' + i); if (!el) return;
    const q = el.getPointAtLength(((t * .4 + i * .31 + .2) % 1) * el.getTotalLength());
    document.getElementById(id + 'd' + i).setAttribute('transform', `translate(${q.x},${q.y})`);
  }));
  // A destination reached both through the gateway and around it also gets the amber line.
  const byR = R.filter(r => r.bypass), byKey = bypass ? keyFor(byR, 'direct') : '';
  const mixed = bypass && !Y.some(Boolean) ? `<path class="pline" data-key="${byKey}" d="M64,${mid - 21}C64,14 110,14 180,14L${DX - 60},14C${DX - 10},14 ${DX - 30},${rowY(0) - 9} ${DX},${rowY(0) - 9}" fill="none" style="stroke:var(--amber);color:var(--amber);--w:2px" stroke-width="2" stroke-dasharray="7 5"/>` : '';
  const mixedD = bypass && !Y.some(Boolean) ? `M64,${mid - 21}C64,14 110,14 180,14L${DX - 60},14C${DX - 10},14 ${DX - 30},${rowY(0) - 9} ${DX},${rowY(0) - 9}` : '';
  const hits = P.map((d, i) => hitLine(edgeKey(a.id, ids[i], Y[i]), d, C[i], edgeLabel(a.id, ids[i], Y[i], callsOf(R.filter(r => r.to === ids[i] && offGw(r) === Y[i]))))).join('') + (mixedD ? hitLine(byKey, mixedD, 'var(--amber)', `Gateway bypass, ${reqs(callsOf(byR))}. Open`) : '');
  const by = bypass ? mixed + linePill((G1 + GWW + DX) / 2 + 20, 14, `bypass · ${reqs(callsOf(byR))}`, 'var(--amber)', byKey, `Gateway bypass, ${reqs(callsOf(byR))}. Open`) : '';
  return `<svg class="path" width="924" height="${H}" viewBox="0 0 924 ${H}">${used.map(g => gwBox(g, G1)).join('')}
    ${P.map((d, i) => `<path id="${id}p${i}" class="pline" data-key="${edgeKey(a.id, ids[i], Y[i])}" d="${d}" fill="none" style="stroke:${C[i]};color:${C[i]};--w:2px" stroke-width="2" ${Y[i] ? 'stroke-dasharray="7 5"' : ''}/><g id="${id}d${i}" style="pointer-events:none"><circle r="8" style="fill:${C[i]};opacity:.25"/><circle r="3.5" style="fill:${C[i]}"/></g>`).join('')}
    ${X.map(([x, y]) => `<path d="M${x - 5},${y - 5}l10,10m0,-10l-10,10" style="stroke:var(--red)" stroke-width="2.6" stroke-linecap="round"/>`).join('')}${hits}${by}
    ${box('agent:' + a.id, 0, mid, AX, 42, a.name, 'this agent', c)}
    ${sub ? box('identity:atenet-egress', 156, mid, 100, 42, 'atenet-egress', 'outbound') : ''}${boxes.join('')}</svg>`;
}

function agentModal(id) {
  const a = A[id], c = a.c, R = routesOf(id), live = isLive(), isFraud = !live && id === 'fraud-screener', fixes = FIXES[id] || [];
  const tools = R.filter(isMCP).sort((x, y) => y.calls - x.calls), tok = live ? a.tokens?.total : M.tokens[id], seed = window.hashOf(id) % 97 / 10;
  const offered = live ? Object.values(a.offers || {}).reduce((n, l) => n + l.length, 0) : 0;
  const dens = EVENTS.map((e, i) => [e, i]).filter(([e]) => e[1] === id && e[4] === 1);
  const recent = EVENTS.map((e, i) => [e, i]).filter(([e]) => e[1] === id);
  const max = Math.max(1, ...tools.map(x => x.calls));
  const den = ([e, i]) => `<div class="hit" ${open('event:' + i)} style="display:grid;grid-template-columns:62px 1fr auto;gap:8px;border-top:1px solid var(--hair);padding:6.5px 8px;margin:0 -8px"><span class="faint">${e[0]}</span><span style="font-weight:500">${e[2]}</span><span style="color:${e[4] === 1 ? 'var(--red)' : e[4] === 2 ? 'var(--amber)' : 'var(--muted)'}">${e[4] === 1 ? e[3].split(' · ')[0] : e[3].split(' · ')[0]}</span></div>`;
  const kv = (k, v, s, key) => `<div class="row sp hit" ${open(key)} style="border-top:1px solid var(--hair);padding:6.5px 8px;margin:0 -8px"><span class="row">${ic(s, 'color:var(--muted)')}<b style="font-weight:500">${k}</b></span><span class="muted">${v}</span></div>`;
  const kind = isFraud ? 'Guard' : a.namespace[0].toUpperCase() + a.namespace.slice(1);
  const creds = live ? [
    kv('Agent identity', a.identity ? `<span data-agent-identity>${esc(a.identity.subject)} · ${esc(identityShort(a.identity))} ›</span>` : a.jwtSeen ? 'a JWT was on its calls' : 'no token seen on its calls', 'shield', a.identity ? 'agentid:' + a.id : 'gaps'),
    kv('Provider or upstream key in its spec', a.env.length ? a.env.map(esc).join(', ') : 'none found', 'key', 'gaps'),
    ...((a.gatewayKey || []).length ? [kv('Shared gateway key', a.gatewayKey.map(esc).join(', '), 'gate', 'idchecks')] : []),
    kv('Credentials resolved for it', `${fmtN(a.credentialResolutions)} seen`, 'link', 'gaps'),
    kv('Reaches agentgateway for', a.gatewayOf.join(' and ') || 'nothing in its spec', 'gate', 'gateway:' + gwOf(routesOf(a.id).find(r => !offGw(r)) || {})),
  ].join('') : `${kv('Agent identity', isFraud ? 'workload-issuer' : 'service account token', 'shield', isFraud ? 'identity:workload-issuer' : 'policy:gw-a:jwt-auth')}${kv('Tool credentials', 'k8s-credential-provider', 'key', 'identity:k8s-credential-provider')}${kv('User sign-in', 'sign-in-issuer', 'link', 'identity:sign-in-issuer')}${kv('Model provider keys', 'held by agentgateway', 'gate', 'policy:gw-a:provider-keys')}`;
  const tokenTile = live ? `<div class="tile" ${open('tokens:' + id)} style="height:184px"><div class="row sp"><h2>Tokens</h2><span class="faint">${M.span} ›</span></div>
          ${a.tokens ? `<div style="font-size:30px;font-weight:700;margin-top:8px">${fmtN(a.tokens.total)}</div>
          <div class="muted">${fmtN(a.tokens.input)} input · ${fmtN(a.tokens.output)} output · ${plural(a.tokens.calls, 'model call')}</div>` : '<div class="empty" style="margin-top:12px">No model call with a span in this window</div>'}
          <div style="margin-top:10px">${seriesSpark(420, 36, c, a.series)}</div><div class="faint" style="font-size:11px">requests over the window</div></div>`
    : `<div class="tile" ${open('tokens:' + id)} style="height:184px"><div class="row sp"><h2>Tokens</h2><span style="${isFraud ? 'color:var(--red);font-weight:600' : 'color:var(--faint)'}">${isFraud ? 'budget reached 14:05' : 'no budget set'} ›</span></div>
          <div style="margin:12px 0 10px">${spark(420, 70, c, seed, isFraud ? u => u < .62 ? 1 : Math.max(.03, 1 - (u - .62) * 9) : null)}</div>
          <div class="row sp muted" style="margin-bottom:5px"><span>${isFraud ? 'Daily budget' : 'Used today'}</span><span><b style="color:var(--ink)">${fmtN(tok)}</b>${isFraud ? ' of 200,000' : ' tokens'}</span></div>${isFraud ? '<div class="bar"><i style="width:100%;background:linear-gradient(90deg,var(--g2),var(--red))"></i></div>' : ''}</div>`;
  return { w: 1440, c, label: id, html: `
    <div class="abs hero art art-${ART[id]}" style="--c:${c};left:0;top:0;bottom:0;width:460px">${avatar(id)}
      <div class="abs shade" style="left:0;right:0;bottom:0;height:400px"></div>
      <div class="abs stag" style="left:28px;right:24px;bottom:28px;color:var(--ink)">
        <div class="row">${dot(c, true)}<span class="sub" style="font-size:12px;font-weight:500">${kind} agent · <span data-runstate="${id}">${a.running ? 'running' : 'suspended'}</span></span></div>
        <div style="font-size:34px;font-weight:700;letter-spacing:-.02em;margin:6px 0 2px;overflow-wrap:anywhere">${a.name}</div>
        <div class="sub">${RUNTIME[id]} · namespace ${a.namespace}</div>
        <div class="hosted" data-hosted="${id}">${hostedOn(id)}</div>${typeof kagentLink === 'function' && kagentLink(a) ? `<div class="hosted">${kagentLink(a)}</div>` : ''}
        <div class="row" style="gap:34px;margin-top:16px">${[[a.calls, 'requests'], [a.denied, a.denied === 1 ? 'request denied' : 'requests denied'], isFraud ? ['100%', 'token budget used'] : [tok === undefined ? 'n/a' : tok < 1000 ? tok : Math.round(tok / 1000) + 'k', live ? 'tokens' : 'tokens today']].map(([v, l]) => `<div><div style="font-size:24px;font-weight:700">${v}</div><div class="lbl" style="font-size:11.5px">${l}</div></div>`).join('')}</div>
      </div>
      <div class="abs" style="right:0;top:0;bottom:0;width:3px;background:${c}"></div>
    </div>
    ${closeBtn('right:20px;top:18px')}
    <div class="stag" style="margin-left:484px;width:932px;padding:24px 0 24px">
      <div class="row" style="min-height:26px;flex-wrap:wrap;row-gap:6px"><h2 class="row" style="font-size:18px">${dot(c)}Path through agentgateway</h2><span class="faint" style="margin-left:8px">${M.span}</span><span style="margin-left:auto;margin-right:44px">${window.wtAgentLink?.(id) || ''}${ctxChip()}</span></div>
      <div class="tile" style="margin-top:10px;padding:8px 4px;display:flex;justify-content:center">${pathSvg(a)}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-top:14px">
        ${tokenTile}
        <div class="tile" style="height:184px;padding-top:12px;padding-bottom:6px"><div class="row sp" style="margin-bottom:3px"><h2>MCP calls</h2><span class="faint">${reqs(callsOf(tools))}, ${live ? `${tools.length} of ${offered} tools in its spec` : plural(tools.length, 'tool')}</span></div>
          ${tools.slice(0, tools.length > 4 ? 3 : 4).map(x => `<div class="hit" ${open(`tool:${x.to}:${x.item}`)} style="padding:3px 8px 4px;margin:0 -8px"><div class="row sp" style="margin-bottom:3px;font-size:12.5px"><span style="font-weight:500">${destName(x.to)} · ${x.item}</span><span style="color:${x.denied ? 'var(--red)' : 'var(--muted)'}">${reqs(x.calls)} ${x.denied ? 'denied' : 'allowed'} ›</span></div><div class="bar" style="height:4px"><i style="width:${x.calls / max * 100}%;${x.denied ? 'background:var(--red)' : ''}"></i></div></div>`).join('')}${tools.length > 4 ? `<div class="faint" style="font-size:12px;padding-top:2px">and ${plural(tools.length - 3, 'more tool')}, ${reqs(callsOf(tools.slice(3)))}</div>` : ''}</div>
        <div class="tile" style="height:186px;padding-top:12px"><div class="row sp" style="margin-bottom:6px"><h2>${dens.length ? 'Recent denials' : 'Recent activity'}</h2><span class="faint">${a.denied ? denied(a.denied) + ' in the ' + M.span : 'no requests denied'}</span></div>
          ${(dens.length ? dens : recent).slice(0, 4).map(den).join('')}</div>
        <div class="tile" style="height:186px;padding-top:12px"><div class="row sp" style="margin-bottom:6px"><h2>Credentials</h2><span class="faint">${!live ? 'no secrets held by the agent' : a.env.length ? `${a.env.length} held by the agent` : 'none found in its spec'}</span></div>
          ${creds}</div>
      </div>
      <div class="tile" style="margin-top:14px;padding-bottom:6px;border-color:color-mix(in srgb,var(--accent) 45%,transparent)">
        <div class="row sp" style="margin-bottom:6px"><h2 class="row">${ic('wand', 'color:var(--accent)')}Advisor fixes</h2><span style="color:var(--accent2);font-weight:600">${fixes.length} suggested</span></div>
        ${fixes.map(([, t, d, w], i) => `<div class="row sp hit" ${open(`fix:${id}:${i}`)} style="border-top:1px solid var(--hair);padding:8px;margin:0 -8px;gap:16px"><div><b>${t}</b><div class="muted" style="font-size:12px">${d}</div></div><div class="row">${where(w)}<span class="pill">Preview change</span></div></div>`).join('')}
      </div>
    </div>` };
}

/* ---------- MCP server and tool ---------- */
function toolModal(s, name) {
  const R = routesTool(s, name), n = callsOf(R), d = denOf(R);
  const ev = EVENTS.map((e, i) => [e, i]).filter(([e]) => e[5] === s && e[6] === name);
  return { w: 720, c: d ? 'var(--red)' : 'var(--accent)', label: name, html: wrap(`
    ${head('tool', name, `tool on ${destName(s)}`)}
    ${stats([[n, `Requests, ${M.span}`], [reqs(d), 'Denied', d ? 'var(--red)' : '', d ? fromAgents(R) : ''], [n > d ? M.lat[s] || 'n/a' : 'n/a', isLive() ? 'Latency, p95 of this server' : 'Latency, p95']])}
    ${n ? `${isLive() ? '' : `<div class="tile" style="margin-top:12px"><div class="lab" style="margin-bottom:8px">Requests over the hour</div>${spark(622, 70, d ? 'var(--red)' : 'var(--accent)', name.length)}</div>`}
    ${section('Called by')}${tileOf(agentLines(R))}` : waiting(`Requests, ${M.span}`, `Never called in the ${M.span}. It is still offered or allowed; consider removing it.`)}
    ${section('Policy')}${tileOf(toolPolicy(s, name, n, d) + line({ key: 'mcp:' + s, icon: 'tool', name: destName(s), sub: 'MCP server', right: 'open server' }))}
    ${ev.length ? section('Recent events') + tileOf(ev.slice(0, 5).map(([e, i]) => line({ key: 'event:' + i, c: A[e[1]].c, name: e[1], sub: e[0], right: e[3], bad: e[4] === 1 })).join('')) : ''}`) };
}

/* The rule that decides who may call a tool. In Live it is the gateway's own allow list, if it has one. */
function toolPolicy(s, name, n, d) {
  if (!isLive()) return line({ key: polKey('tool-authz', gwOf(routesTo(s).find(r => !offGw(r)) || {})), icon: 'shield', name: 'tool-authz', sub: 'agentgateway', right: d ? `<span style="color:var(--red)">${d < n ? 'denies some requests' : 'denies these requests'}</span>` : n ? 'allows these requests' : 'allows this tool' });
  const list = DEST[s]?.allowed;
  return line({ icon: 'shield', name: 'Gateway allow list', sub: 'the tool rule on this route at agentgateway', right: !list ? 'none on this server' : list.includes(name) ? 'allows this tool' : '<span style="color:var(--red)">does not list this tool</span>' });
}

/* ---------- LLM, models ---------- */
function llmModal(which) {
  const all = which === 'all';
  const model = (name, bars) => {
    const { sub, tps, share, seed } = M.models[name], idle = !tps;
    return `<div class="hit" ${open('model:' + name)} style="display:grid;grid-template-columns:250px 1fr 130px;gap:22px;align-items:center;padding:11px 8px;margin:0 -8px;border-top:1px solid var(--hair)">
    <div><div class="row">${dot(idle ? 'var(--faint)' : 'var(--ok)', !idle)}<b style="font-size:15px">${name}</b></div><div class="muted" style="margin-left:17px;font-size:12px">${sub}</div></div>
    <div>${eq(bars, 28, 60, seed, idle ? .1 : .5 + share / 120)}<div class="bar" style="margin-top:7px"><i style="width:${share}%"></i></div></div>
    <div style="text-align:right"><b style="font-size:20px">${idle ? '0' : ticker(tps, tps * .07, seed)}</b> <span class="muted">tok/s</span><div class="faint" style="font-size:11.5px">${share}% of tokens</div></div></div>`;
  };
  const R = ROUTES.filter(r => isLLM(r) && (all || r.to === which));
  const provs = all ? ['llm-a', 'llm-b'] : [which];
  const tps = provs.reduce((n, p) => n + Object.values(M.models).filter(m => m.dest === p).reduce((s, m) => s + m.tps, 0), 0);
  return { w: 1080, c: 'var(--g1)', label: all ? 'LLM' : destName(which), html: wrap(`
    ${head('spark', all ? 'LLM' : destName(which), 'behind agentgateway, which holds the provider keys')}
    <div class="row sp" style="margin-top:14px;align-items:flex-end;border-top:1px solid var(--hair);padding-top:14px">
      <div><div class="lab">Token throughput${all ? ', all models' : ''}</div><div style="font-size:${all ? 68 : 56}px;font-weight:700;letter-spacing:-.04em;line-height:1.2">${ticker(tps, tps * .07, 1)}<span class="muted" style="font-size:22px;font-weight:500;letter-spacing:0;margin-left:10px">tok/s</span></div></div>
      <div class="row llmstats" style="gap:36px;padding-bottom:10px">${[[callsOf(R) - denOf(R), 'requests answered'], [denOf(R), `requests denied by token-budget${denOf(R) ? ', ' + fromAgents(R) : ''}`], [all ? 2 : 1, all ? 'provider keys held' : 'provider key held']].map(([v, l]) => `<div style="text-align:right"><div style="font-size:24px;font-weight:700">${fmtN(v)}</div><div class="muted" style="font-size:12px">${l}</div></div>`).join('')}</div>
    </div>
    <div style="margin-top:10px">${eq(1014, all ? 84 : 100, 84, 2.1)}</div>
    ${all ? `<div ${open('policy:gw-a:token-budget')} class="hit" style="margin:10px -8px 0;padding:4px 8px"><div class="row sp" style="margin-bottom:6px"><span class="muted">Shared token budget today</span><span><b>63%</b> <span class="muted">used ›</span></span></div><div class="bar" style="height:8px"><i style="width:63%"></i></div></div>` : ''}
    ${provs.map(p => `<div class="row sp hit" ${all ? open('llm:' + p) : ''} style="margin:12px -8px 4px;padding:3px 8px"><span class="cap">${destName(p)}</span><span class="muted" style="font-size:12px">key held by the gateway${all ? ' ›' : ''}</span></div>
      ${Object.keys(M.models).filter(m => M.models[m].dest === p).map(m => model(m, 572)).join('')}`).join('')}
    ${all ? '' : section('Agents using this provider') + tileOf(agentLines(R))}`) };
}
function modelModal(name) {
  if (!M.models[name]) return llmModal('all');
  const { dest: p, sub, tps, share, seed } = M.models[name], R = ROUTES.filter(r => isLLM(r) && r.item === name);
  return { w: 720, c: 'var(--g1)', label: name, html: wrap(`
    ${head('spark', name, `${destName(p)} · ${sub}`)}
    ${stats([[tps ? fmtN(tps) + ' tok/s' : '0 tok/s', 'Throughput'], [share + '%', 'Share of tokens'], [callsOf(R), 'Requests, last hour']])}
    <div class="tile" style="margin-top:12px">${eq(622, 80, 56, seed, tps ? .9 : .1)}</div>
    ${R.length ? section('Requested by') + tileOf(agentLines(R, (a, r) => 'asks for ' + [...new Set(r.map(x => x.ask))].join(', '))) : waiting('Requested by', 'Configured but idle. No agent has asked for it in the last hour.')}
    ${section('Provider')}${tileOf(line({ key: 'llm:' + p, icon: 'spark', name: destName(p), sub: 'key held by agentgateway', right: 'open provider' }))}`) };
}

/* ---------- gateways, policies, identity, A2A ---------- */
function gatewayModal(id) {
  const g = D.gateways.find(x => x.id === id);
  const R = gwRoutes(id), here = deniedAt(id);
  const shown = gwSeen(id);
  const dests = Object.keys(DEST).filter(k => R.some(r => r.to === k));
  return { w: 1320, c: 'var(--accent)', label: 'agentgateway', html: wrap(`
    ${head('gate', gwLabel(g), `carries ${carries(g)} · ${g.sub} · ${g.how}`, `<span class="pill">${dot('var(--ok)', true)}Healthy</span>`)}
    ${stats([[callsOf(R), 'Requests, last hour'], [reqs(denOf(here)), 'Denied here', denOf(here) ? 'var(--red)' : '', fromAgents(here)], [agentsIn(R).length, 'Agents sending requests'], [g.latency, 'Added latency']])}
    ${breakdown(id)}
    ${section('Policies')}<div style="display:grid;grid-template-columns:repeat(${Math.min(4, g.policies.length)},1fr);gap:10px">${g.policies.map(p => `<div class="tile" style="padding:9px 12px" ${open(`policy:${id}:${p.name}`)}><div class="row sp"><b>${p.name}</b><span class="faint">›</span></div><div class="muted" style="font-size:12px">${p.type}${p.stat ? ' · ' + p.stat : ''}</div></div>`).join('')}</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
      <div>${section('Agents sending requests')}${tileOf(agentLines(shown))}</div>
      <div>${section('Destinations')}${tileOf(dests.map(k => line({ key: destKey(k), icon: DEST[k].icon, name: DEST[k].name, sub: DEST[k].sub, right: `<b>${fmtN(callsOf(R.filter(r => r.to === k)))}</b> requests` })).join(''))}</div>
    </div>`) };
}
function policyModal(gw, name) {
  const g = D.gateways.find(x => x.id === gw), p = g.policies.find(x => x.name === name);
  let R = gwRoutes(gw);
  if (name === 'tool-authz') R = R.filter(isMCP);
  // Credentials are only added to requests that tool-authz let through.
  if (name === 'credential-inject') R = R.filter(r => isMCP(r) && !r.denied);
  if (['provider-keys', 'model-routing', 'token-budget', 'prompt-guard'].includes(name)) R = R.filter(isLLM);
  const refused = R.filter(r => r.denied && r.denied.policy === name), d = callsOf(refused);
  return { w: 720, c: d ? 'var(--red)' : 'var(--accent)', label: name, html: wrap(`
    ${head('shield', name, `${p.type} policy on ${gwLabel(g)}`)}
    <div class="tile" style="margin-top:18px;font-size:14px">${p.text}</div>
    ${stats([[callsOf(R), 'Requests checked'], [reqs(d), 'Denied', d ? 'var(--red)' : '', fromAgents(refused)], [p.stat || 'on', 'Status']])}
    ${section('Agents it applies to')}${tileOf(agentLines(R.map(r => r.denied && r.denied.policy !== name ? { ...r, denied: undefined } : r)))}
    ${section('Gateway')}${tileOf(line({ key: 'gateway:' + gw, icon: 'gate', name: gwLabel(g), sub: g.sub, right: 'open gateway' }))}`) };
}
function identityModal(n) {
  const [role, text, icon] = IDENT[n];
  const users = (n === 'workload-issuer' || n === 'atenet-egress' ? ['fraud-screener'] : AGENTS.map(a => a.id)).filter(id => !CTX || id === CTX);
  return { w: 720, c: 'var(--ok)', label: n, html: wrap(`
    ${head(icon, n, `${role} · Substrate identity and egress`, `<span class="pill">${dot('var(--ok)', true)}Healthy</span>`, 'var(--ok)')}
    <div class="tile" style="margin-top:18px;font-size:14px">${text}<div class="faint" style="font-size:12px;margin-top:6px">Role inferred from the component name. Not checked against Substrate.</div></div>
    ${section(users.length > 1 ? 'Agents using it' : 'Agent using it')}${tileOf((users.length ? '' : '<div class="empty" style="margin:10px">Not used by this agent.</div>') + users.slice(0, MANY).map(id => line({ key: 'agent:' + id, c: A[id].c, name: id, sub: RUNTIME[id], right: 'open agent' })).join('') + moreRow(users.length - MANY))}`) };
}
function a2aModal(id) {
  const R = routesTo(id);
  return { w: 720, c: 'var(--blue)', label: id, html: wrap(`
    ${head('bot', id, 'remote agent · reached over A2A through agentgateway', `<span class="pill">${dot('var(--ok)', true)}Healthy</span>`, 'var(--blue)')}
    ${stats([[callsOf(R), 'Tasks, last hour'], [0, 'Failed'], [M.lat[id], 'Latency, p95']])}
    <div class="tile" style="margin-top:12px"><div class="lab" style="margin-bottom:8px">Tasks over the hour</div>${spark(622, 70, 'var(--blue)', 6)}</div>
    ${section('Skill')}<div class="tile"><b>verify_customer</b><div class="muted">Know-your-customer check, called as an A2A task.</div></div>
    ${section('Called by')}${tileOf(agentLines(R))}
    ${EVENTS.some(e => e[5] === id) ? section('Recent events') + tileOf(line({ key: 'event:' + EVENTS.findIndex(e => e[5] === id), c: A['credit-analyst'].c, name: 'credit-analyst', sub: '14:30:57', right: 'completed · 1.9 s' })) : ''}`) };
}


/* Workload behind a gateway bypass or a call that is not from an agent. */
function callerBlock(sources) {
  const list = (sources || []).filter(Boolean);
  if (!list.length) return '';
  const when = ts => { if (!ts) return 'n/a'; const d = new Date(ts); return Number.isNaN(+d) ? 'n/a' : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }); };
  const one = c => {
    if (!c.pod) return `<div class="tile" data-caller style="margin-top:8px"><b>Source not resolved</b><div class="muted" style="margin-top:4px">${esc(c.why || 'The source could not be resolved.')}${c.podIp ? ` Source IP ${esc(c.podIp)}.` : ''}</div></div>`;
    const owner = c.owner ? `${esc(c.ownerKind || 'owner')} ${esc(c.owner)}` : 'no owner recorded';
    const cmd = c.kubectl || '';
    return `<div class="tile" data-caller style="margin-top:8px">
      <div class="row sp"><b>${esc(c.namespace)}/${esc(c.pod)}</b><button type="button" class="pill" data-caller-traffic="${esc(c.namespace + '/' + c.pod)}">Other traffic from this workload</button></div>
      <div class="muted" style="margin-top:6px;font-size:12.5px">${owner} · service account ${esc(c.serviceAccount || 'not recorded')} · pod IP ${esc(c.podIp || 'not recorded')} · node ${esc(c.node || 'not recorded')}</div>
      <div class="muted" style="margin-top:4px;font-size:12.5px">${fmtN(c.count || 0)} ${(c.count || 0) === 1 ? 'request' : 'requests'} · first seen ${esc(when(c.firstSeen))} · last seen ${esc(when(c.lastSeen))}${c.gone ? ' · ' + esc(c.why || 'pod has since gone') : ''}</div>
      ${cmd ? `<div class="row" style="margin-top:8px;gap:8px"><code data-caller-cmd style="font-size:12px;overflow-wrap:anywhere">${esc(cmd)}</code><button type="button" class="pill" data-copy-cmd="${esc(cmd)}">Copy</button></div>` : ''}
    </div>`;
  };
  return `<div class="cap" style="margin:14px 0 4px">Source workload</div>${list.map(one).join('')}`;
}

/* ---------- one path: an agent, a destination, through the gateway or round it ---------- */
const viaText = (R, direct) => {
  const via = [...new Set(R.flatMap(r => r.via))].map(g => D.gateways.find(x => x.id === g)).filter(Boolean);
  if (!direct) return via.length ? `via ${via.map(g => esc(gwLabel(g))).join(' then ')}` : 'no gateway recorded on this path';
  return 'went round agentgateway';
};
const POLS = 12;
function edgeModal(ea, et, kind) {
  const id = decodeURIComponent(ea), to = decodeURIComponent(et), direct = kind === 'direct', a = A[id], d = DEST[to], live = isLive();
  const R = routesOf(id).filter(r => r.to === to && offGw(r) === direct).sort((x, y) => y.calls - x.calls);
  const eg = d?.type === 'egress';
  const c = eg ? (R.some(r => r.denied) ? 'var(--red)' : 'var(--accent)') : direct ? 'var(--amber)' : a?.c || 'var(--accent)', name = `${esc(a?.name || id)} → ${esc(d?.name || to)}`;
  if (eg && a && R.length) return egressEdge(a, d, to, R, c, name);
  if (!a || !d || !R.length) return { w: 760, c, label: 'path', html: wrap(`${head('link', name, eg ? 'direct egress' : direct ? 'gateway bypass' : 'through the gateway', '', c)}<div class="tile" data-edge-empty style="margin-top:16px">No request on this path in the ${M.span}.</div>`) };
  const via = [...new Set(R.flatMap(r => r.via))].map(g => D.gateways.find(x => x.id === g)).filter(Boolean), skipped = direct ? D.gateways.filter(g => !via.includes(g)) : [];
  const n = callsOf(R), den = denOf(R), errs = R.reduce((s, r) => s + (r.errors || 0), 0);
  const ev = EVENTS.map((e, i) => [e, i]).filter(([e]) => e[1] === id && e[5] === to && e[4] !== 3 && (e[4] === 2) === direct);
  const last = Math.max(0, ...R.map(r => r.last ? +new Date(r.last) : 0));
  const seen = last ? [hhmmss(last), new Date(last).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })] : ev.length ? [ev[0][0][0], live ? 'newest record in the feed' : 'simulated clock'] : ['n/a', 'no record with a time'];
  const refusedAt = g => R.filter(r => r.denied && r.denied.at === g);
  const steps = [{ key: 'agent:' + id, c: a.c, name: esc(a.name), sub: 'sends the request' }];
  for (const g of skipped) steps.push({ key: 'gateway:' + g.id, icon: 'gate', name: esc(gwLabel(g)), sub: 'not on this path: skipped', right: '<span style="color:var(--amber);font-weight:600">skipped</span>' });
  for (const g of via) { const x = refusedAt(g.id); steps.push({ key: 'gateway:' + g.id, icon: 'gate', name: esc(gwLabel(g)), sub: x.length ? `refused ${reqs(callsOf(x))} · ${[...new Set(x.map(r => esc(r.denied.policy)))].join(', ')}` : direct ? 'reached directly' : 'passed', bad: !!x.length }); }
  const out = refusedAt('egress');
  if (out.length || (live && direct)) steps.push({ key: live ? '' : 'identity:atenet-egress', icon: 'gate', name: 'atenet-egress', sub: out.length ? `blocked ${reqs(callsOf(out))} on the way out${n > callsOf(out) ? `, let ${reqs(n - callsOf(out))} through` : ''}` : `let ${reqs(n)} through`, bad: !!out.length });
  steps.push({ key: destKey(to), icon: d.icon, name: esc(d.name), sub: den === n ? 'no request arrived' : `${reqs(n - den)} arrived` });
  const destNames = new Set(R.flatMap(r => [r.to, r.item, String(r.to || '').replace(/^bypass-/, ''), String(r.to || '').replace(/^egress-/, '')]).filter(Boolean).map(x => String(x).toLowerCase()));
  const policyApplies = p => !(p.routes || []).length || (p.routes || []).some(rt => { const s = String(rt).toLowerCase(); return [...destNames].some(n => n && (s === n || s.includes(n) || n.includes(s))); });
  const pols = skipped.flatMap(g => g.policies.filter(policyApplies).map(p => [g, p]));
  const what = live ? `${R[0].kind === 'llm' ? 'a model provider' : R[0].kind === 'mcp' ? 'an MCP server' : 'a destination'} at <b>${esc(R[0].item)}</b>` : `<b>${esc(d.name)}</b> (${R.map(r => esc(r.item)).join(', ')})`;
  const why = !direct ? '' : `<div class="tile" data-edge-bypass style="margin-top:12px;border-color:color-mix(in srgb,var(--amber) 55%,transparent)">
      <div class="cap" style="margin-bottom:6px;color:var(--amber)">What was called directly</div>
      <div>${esc(a.name)} called ${what} without going through agentgateway. ${reqs(n)} in the ${M.span}.</div>
      <div class="cap" style="margin:12px 0 6px;color:var(--amber)">Policies that would have applied</div>
      ${pols.length ? `<div class="row" style="flex-wrap:wrap;row-gap:6px">${pols.slice(0, POLS).map(([g, p]) => `<span class="pill hit" ${open(`policy:${g.id}:${p.name}`)}>${ic('shield', 'width:12px;height:12px')}${esc(p.name)}</span>`).join('')}${pols.length > POLS ? `<span class="muted" style="font-size:12px">and ${pols.length - POLS} more, listed on the gateway below</span>` : ''}</div>
      <div class="muted" style="margin-top:8px;font-size:12.5px">${plural(pols.length, 'policy').replace('policys', 'policies')} on ${skipped.map(g => esc(gwLabel(g))).join(' and ')} are attached to this destination and would have applied if the call had gone through agentgateway. The gateway has no record of these requests.</div>`
      : `<div class="muted" style="font-size:12.5px">${skipped.length ? `No policy on ${skipped.map(g => esc(gwLabel(g))).join(' or ')} is attached to ${esc(R[0].item || d.name)}. Those policies apply to the gateway's own MCP, LLM and A2A routes, so none of them would have run on this call.` : 'No gateway is in this view.'}</div>`}
      ${out.length ? `<div class="muted" style="margin-top:8px;font-size:12.5px">atenet-egress blocked ${reqs(callsOf(out))} of them on the way out of the sandbox.</div>` : ''}</div>`;
  const itemKey = r => direct || r.item === '(no tool)' ? '' : r.kind === 'mcp' ? `tool:${to}:${r.item}` : r.kind === 'llm' ? 'model:' + r.item : '';
  const row = ([e, i]) => `<div class="row sp edgeev" style="border-top:1px solid var(--hair);gap:10px"><div class="hit" ${open('event:' + i)} style="flex:1;min-width:0;display:grid;grid-template-columns:62px 1fr auto;gap:8px;padding:6.5px 8px;margin:0 -8px"><span class="faint">${e[0]}</span><span style="font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(e[2])}</span><span style="color:${e[4] === 1 ? 'var(--red)' : e[4] === 2 ? 'var(--amber)' : 'var(--muted)'};white-space:nowrap">${esc(e[3].split(' · ')[0])}</span></div>${e[7] ? `<a class="tracelink" data-trace="${esc(e[7])}" href="?mode=replay&trace=${encodeURIComponent(e[7])}" title="Replay trace ${esc(e[7])}">trace ${esc(e[7].slice(0, 8))} ›</a>` : `<span class="faint" style="font-size:11.5px;white-space:nowrap">${live ? 'no trace id' : 'simulated, no trace'}</span>`}</div>`;
  return { w: 760, c, label: `${a.name} to ${d.name}`, html: wrap(`
    ${head('link', name, `${direct ? 'gateway bypass · ' : ''}${viaText(R, direct)}`, '', c)}
    <div data-edge="${esc(id)}" data-edge-to="${esc(to)}" data-edge-kind="${direct ? 'direct' : 'gw'}">${stats([[n, `Requests, ${M.span}`], [den, 'Denied', den ? 'var(--red)' : ''], [seen[0], 'Last seen', '', seen[1]]])}</div>
    ${errs ? `<div class="tile muted" style="margin-top:12px">${reqs(errs)} got through and then failed upstream.</div>` : ''}
    ${why}
    ${section('The path')}${tileOf(steps.map((s, k) => line({ ...s, right: `<span class="faint">step ${k + 1}</span>${s.right ? ' · ' + s.right : ''}` })).join(''))}
    ${section(direct ? 'Called directly' : 'What it asked for')}${tileOf(R.slice(0, MANY).map(r => line({ key: itemKey(r), icon: r.kind === 'llm' ? 'spark' : r.kind === 'mcp' ? 'tool' : 'bot', name: esc(r.item), sub: r.denied ? `refused by ${esc(r.denied.policy)}` : r.kind === 'llm' && r.ask && r.ask !== r.item ? `asks for ${esc(r.ask)}` : '', right: `<b>${fmtN(r.calls)}</b> ${r.calls === 1 ? 'request' : 'requests'}${r.denied ? ' denied' : ''}`, bad: !!r.denied })).join('') + (R.length > MANY ? `<div class="faint" style="border-top:1px solid var(--hair);padding:8px 0 2px;font-size:12px">and ${R.length - MANY} more</div>` : ''))}
    ${section('Recent requests on this path')}${tileOf(ev.length ? ev.slice(0, 6).map(row).join('') : `<div class="muted" style="padding:6px 0">None of the ${fmtN(EVENTS.length)} newest records ${live ? 'held by the server' : 'in the sample'} is on this path.</div>`)}
    ${(direct || id === OUTSIDERS) ? callerBlock(R.flatMap(r => r.sources || [])) : ''}
    ${section('Agent')}${tileOf(line({ key: 'agent:' + id, c: a.c, name: esc(a.name), sub: RUNTIME[id], right: 'open agent' }))}`) };
}
/* Direct egress: a connection out of the sandbox that is neither a model nor an MCP call. atenet-egress
   lets it through when an EgressPolicy grants the destination, and refuses it otherwise. */
function egressEdge(a, d, to, R, c, name) {
  const live = isLive(), n = callsOf(R), den = denOf(R);
  const ev = EVENTS.map((e, i) => [e, i]).filter(([e]) => e[1] === a.id && e[5] === to && e[4] !== 3);
  const last = Math.max(0, ...R.map(r => r.last ? +new Date(r.last) : 0));
  const seen = last ? [hhmmss(last), new Date(last).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })] : ev.length ? [ev[0][0][0], 'newest record in the feed'] : ['n/a', 'no record with a time'];
  const verdict = den === n ? 'blocked by atenet-egress: no EgressPolicy grants this destination' : den ? `atenet-egress blocked ${reqs(den)} and allowed ${reqs(n - den)}` : 'allowed by atenet-egress';
  const steps = [{ key: 'agent:' + a.id, c: a.c, name: esc(a.name), sub: 'opens the connection from its sandbox' },
    { key: live ? '' : 'identity:atenet-egress', icon: 'gate', name: 'atenet-egress', sub: den ? `blocked ${reqs(den)}${n > den ? `, let ${reqs(n - den)} through` : ''}` : `let ${reqs(n)} through`, bad: !!den },
    { key: '', icon: d.icon, name: esc(d.name), sub: den === n ? 'no request arrived' : `${reqs(n - den)} arrived` }];
  const row = ([e, i]) => `<div class="row sp edgeev" style="border-top:1px solid var(--hair);gap:10px"><div class="hit" ${open('event:' + i)} style="flex:1;min-width:0;display:grid;grid-template-columns:62px 1fr auto;gap:8px;padding:6.5px 8px;margin:0 -8px"><span class="faint">${e[0]}</span><span style="font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(e[2])}</span><span style="color:${e[4] === 1 ? 'var(--red)' : 'var(--muted)'};white-space:nowrap">${esc(e[3].split(' · ')[0])}</span></div></div>`;
  return { w: 760, c, label: `${a.name} to ${d.name}`, html: wrap(`
    ${head('link', name, `direct egress · ${den === n ? 'blocked' : den ? 'partly blocked' : 'allowed'}`, '', c)}
    <div data-edge="${esc(a.id)}" data-edge-to="${esc(to)}" data-edge-kind="direct" data-edge-egress="${den ? 'blocked' : 'allowed'}">${stats([[n, `Requests, ${M.span}`], [den, 'Blocked', den ? 'var(--red)' : ''], [seen[0], 'Last seen', '', seen[1]]])}</div>
    <div class="tile" data-egress-verdict style="margin-top:12px;${den ? 'border-color:color-mix(in srgb,var(--red) 55%,transparent)' : ''}">
      <div class="cap" style="margin-bottom:6px;${den ? 'color:var(--red)' : ''}">${den === n ? 'Egress blocked' : den ? 'Egress partly blocked' : 'Egress allowed'}</div>
      <div>${esc(a.name)} tried to reach <b>${esc(R[0].item)}</b> directly from its sandbox. It was ${verdict}.</div>
      <div class="muted" style="margin-top:8px;font-size:12.5px">There is no evidence of a completed direct connection to a model, MCP server or external destination. ${den ? 'To allow it, add an EgressPolicy for the destination and reference it from the agent.' : 'An EgressPolicy grants this destination.'}</div></div>
    ${section('The path')}${tileOf(steps.map((s, k) => line({ ...s, right: `<span class="faint">step ${k + 1}</span>${s.right ? ' · ' + s.right : ''}` })).join(''))}
    ${section('Recent requests on this path')}${tileOf(ev.length ? ev.slice(0, 6).map(row).join('') : `<div class="muted" style="padding:6px 0">None of the ${fmtN(EVENTS.length)} newest records held by the server is on this path.</div>`)}
    ${a.id === OUTSIDERS ? callerBlock(R.flatMap(r => r.sources || [])) : ''}
    ${section('Agent')}${tileOf(line({ key: 'agent:' + a.id, c: a.c, name: esc(a.name), sub: RUNTIME[a.id], right: 'open agent' }))}`) };
}
/* Several paths behind one label or one trunk. Each row opens its own path. */
function pathsModal(what, ev) {
  const v = decodeURIComponent(ev || ''), ns = what === 'ns' ? new Set((lodGroups.find(g => g.ns === v)?.agents || AGENTS.filter(a => a.namespace === v)).map(a => a.id)) : null;
  const f = { direct: r => r.bypass, egress: r => isEgress(r) && r.denied, to: r => r.to === v && !offGw(r), denied: r => r.to === v && r.denied && !offGw(r), ns: r => ns.has(r.agent) }[what] || (() => false);
  const [title, sub, c] = { direct: ['Gateway bypass', 'requests that went round agentgateway', 'var(--amber)'], egress: ['Egress blocked', 'direct connections atenet-egress refused', 'var(--red)'], to: [`Paths to ${esc(destName(v))}`, 'through agentgateway', 'var(--accent)'], denied: [`Denied on the way to ${esc(destName(v))}`, 'refused by a policy on agentgateway', 'var(--red)'], ns: [`Paths from ${esc(v)}`, 'every agent in the namespace', 'var(--accent)'] }[what] || ['Paths', '', 'var(--accent)'];
  const R = ROUTES.filter(f), l = pairsOf(R);
  return { w: 760, c, label: title, html: wrap(`
    ${head('link', title, sub, '', c)}
    <div data-paths="${what}">${stats([[callsOf(R), `Requests, ${M.span}`], [denOf(R), 'Denied', denOf(R) ? 'var(--red)' : ''], [l.length, l.length === 1 ? 'Path' : 'Paths'], [agentsIn(R).length, 'Agents']])}</div>
    ${section('Paths, busiest first')}${tileOf(l.length ? l.slice(0, 12).map(x => { const r = x.R[0], dn = denOf(x.R); return line({ key: x.key, c: r.bypass ? 'var(--amber)' : isEgress(r) ? 'var(--red)' : A[r.agent]?.c, name: `${esc(A[r.agent]?.name || r.agent)} → ${esc(destName(r.to))}`, sub: isEgress(r) ? 'direct egress, blocked by atenet-egress' : viaText(x.R, r.bypass), right: `<b>${fmtN(x.n)}</b> ${x.n === 1 ? 'request' : 'requests'}${dn ? ` · <span style="color:var(--red)">${fmtN(dn)} denied</span>` : ''}` }); }).join('') + (l.length > 12 ? `<div class="faint" style="border-top:1px solid var(--hair);padding:8px 0 2px;font-size:12px">and ${plural(l.length - 12, 'more path')}; select an agent to see its own</div>` : '') : `<div class="muted" style="padding:6px 0">No request in the ${M.span}.</div>`)}`) };
}

/* ---------- events, fixes, tokens ---------- */
function eventModal(i) {
  const [tm, ag, what, det, k, dest, item] = tlDetailEvent(+i), a = A[ag], llm = dest.startsWith('llm-');
  const policyText = n => D.gateways.flatMap(g => g.policies).find(p => p.name === n).text;
  const bypass = k === 2, refused = k === 1, pol = llm ? 'token-budget' : 'tool-authz';
  const steps = [{ key: 'agent:' + ag, c: a.c, name: ag === OUTSIDERS ? 'Direct call (no agent)' : esc(A[ag]?.name || ag), sub: 'sends the request' }];
  if (ag === 'fraud-screener') steps.push({ key: 'identity:atenet-egress', icon: 'gate', name: 'atenet-egress', sub: 'leaves Agent Substrate' });
  // The gateway this request went through, from its route. A bypass skipped the one its destination sits behind.
  const rt = ROUTES.find(r => r.agent === ag && r.to === dest && r.item === item && !r.bypass) || ROUTES.find(r => r.to === dest && !r.bypass), gid = gwOf(rt || {}), gw = D.gateways.find(g => g.id === gid) || D.gateways[0];
  steps.push(bypass ? { key: 'gateway:' + gw.id, icon: 'gate', name: gwLabel(gw), sub: 'not on this path: skipped', right: '<span style="color:var(--amber);font-weight:600">skipped</span>' }
    : { key: 'gateway:' + gw.id, icon: 'gate', name: gwLabel(gw), sub: refused ? `refused by ${pol}` : 'identity checked, policies passed', bad: refused });
  if (!refused) steps.push({ key: destKey(dest), icon: DEST[dest].icon, name: DEST[dest].name, sub: `${llm ? 'model ' : ''}${item}` });
  return { w: 720, c: k === 1 ? 'var(--red)' : k === 2 ? 'var(--amber)' : a.c, label: what, html: wrap(`
    ${head('pulse', what, `${tm} · ${ag === OUTSIDERS ? 'Direct call (no agent)' : esc(A[ag]?.name || ag)}`, '', k === 1 ? 'var(--red)' : k === 2 ? 'var(--amber)' : a.c)}
    ${stats([[k === 1 ? 'Denied' : k === 2 ? 'Bypass' : 'Allowed', 'Decision', k === 1 ? 'var(--red)' : k === 2 ? 'var(--amber)' : 'var(--ok)'], [k === 1 ? '3 ms' : M.lat[dest], 'Duration'], [det.includes('tokens') ? det.split(' ')[0] : llm ? (k === 1 ? '0' : '1,240') : 'n/a', 'Tokens']])}${window.wtEventLink?.(i, 'modal') || ''}
    ${section('Path of this request')}${tileOf(steps.map((s, n) => line({ ...s, right: `<span class="faint">step ${n + 1}</span>${s.right ? ' · ' + s.right : ''}` })).join(''))}
    ${refused ? section('Policy that refused it') + tileOf(line({ key: polKey(pol, gw.id), icon: 'shield', name: pol, sub: policyText(pol), right: '' })) : ''}
    ${!llm && dest.endsWith('-mcp') ? section('Tool') + tileOf(line({ key: `tool:${dest}:${item}`, icon: 'tool', name: item, sub: dest, right: 'open tool' })) : ''}`) };
}
function fixModal(who, i) {
  const [kind, title, desc, w, before, after, ev, , yaml] = (who === 'wide' ? WIDE : FIXES[who])[+i];
  return { w: 760, c: 'var(--accent)', label: 'fix preview', html: wrap(`
    ${head('wand', 'Preview change', `Advisor · ${kind} · ${who === 'wide' ? 'gateway-wide' : who}`)}
    <div style="margin-top:18px"><b style="font-size:17px">${title}</b><div class="muted" style="margin-top:3px">${desc}</div><div class="row" style="margin-top:10px"><span class="faint">fix in</span>${where(w)}</div></div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:16px">
      <div class="tile"><div class="cap" style="margin-bottom:6px">Now</div>${before}</div>
      <div class="tile" style="border-color:color-mix(in srgb,var(--ok) 55%,transparent)"><div class="cap" style="margin-bottom:6px;color:var(--ok)">After the change</div>${after}</div></div>
    <div class="tile" style="margin-top:12px"><div class="cap" style="margin-bottom:4px">Evidence</div>${ev}</div>
    ${yaml ? `<div class="tile" style="margin-top:12px"><div class="cap" style="margin-bottom:6px">Snippet${isLive() ? ' · effect UNVERIFIED, it has not been applied' : ''}</div><pre class="yaml">${esc(yaml)}</pre></div>` : ''}
    <div class="row" style="margin-top:16px;gap:12px"><button type="button" class="pill fixgo" data-fixit="${who === 'wide' ? 'start' : 'agent:' + who}">Fix it, step by step ›</button><span class="muted" style="font-size:12px">Nothing is applied from this card. Fix it shows the exact change and asks before anything is written.</span></div>
    ${who === 'wide' ? '' : section('Agent') + tileOf(line({ key: 'agent:' + who, c: A[who].c, name: who, sub: RUNTIME[who], right: 'open agent' }))}`) };
}
function tokensModal(id) {
  const a = A[id], tok = M.tokens[id], seed = window.hashOf(id) % 97 / 10, R = routesOf(id).filter(isLLM), f = id === 'fraud-screener';
  return { w: 720, c: a.c, label: 'tokens', html: wrap(`
    ${head('spark', 'Tokens', `${id} · today`, '', a.c)}
    ${stats([[fmtN(tok), 'Used today'], [f ? '200,000' : 'none', 'Daily budget'], [callsOf(R), 'LLM requests, last hour']])}
    <div class="tile" style="margin-top:12px">${spark(622, 120, a.c, seed, f ? u => u < .62 ? 1 : Math.max(.03, 1 - (u - .62) * 9) : null)}${f ? '<div style="color:var(--red);font-weight:600;margin-top:8px">Budget reached at 14:05. Further calls are denied.</div>' : ''}</div>
    ${section('Models used')}${tileOf(R.map(r => line({ key: 'model:' + r.item, icon: 'spark', name: r.item, sub: `asks for ${r.ask}${r.bypass ? ' · direct to the provider' : ''}`, right: `<b>${r.calls}</b> ${r.calls === 1 ? 'request' : 'requests'}` })).join(''))}
    ${section('Limit')}${tileOf(line({ key: 'policy:gw-a:token-budget', icon: 'shield', name: 'token-budget', sub: 'agentgateway', right: f ? 'reached' : 'shared budget 63% used', bad: f }))}`) };
}

/* ---------- KPI cards ---------- */
function kpiModal(k) {
  const big = (v, label, c, seed, series) => `<div class="tile" style="margin-top:18px"><div class="row sp"><div class="lab">${label}</div><span class="faint">${M.span}</span></div><div style="font-size:44px;font-weight:700;letter-spacing:-.03em;white-space:nowrap">${v}</div>${isLive() ? (series ? seriesSpark(822, 96, c, series) : '') : spark(822, 96, c, seed)}</div>`;
  const out = (icon, title, sub, body, c = 'var(--accent)') => ({ w: 920, c, label: title, html: wrap(head(icon, title, sub, '', c) + body) });
  if (k === 'tokens') return (isLive() ? liveLlmModal : llmModal)('all');
  if (k === 'requests') return out('pulse', 'Requests', `${realAgents().length} agents through agentgateway`, big(fmtN(TOTAL), isLive() ? 'Requests' : 'Requests, 12% on the previous hour', 'var(--accent)', 1.9, M.series?.requests) + section(`By agent · all ${fmtN(AGENTS.length)}`) +
    tileOf(agentList(AGENTS.map(a => ({ a, n: a.calls, d: a.denied })), { height: 380, bar: true })));
  if (k === 'mcp') return mcpAllModal();
  if (k === 'denied') return out('shield', 'Denied requests', 'refused by a gateway policy or on egress', big(`<span style="display:flex;align-items:baseline;gap:10px"><span>${fmtN(DENIED)}</span><small style="font-size:22px;white-space:normal;line-height:1.2;min-width:0">requests denied ${fromAgents(ROUTES)}</small></span>`, 'Denied requests', 'var(--red)', 7.6, M.series?.denied) + breakdown() + section('By agent') + tileOf(agentList(agentRows(ROUTES.filter(r => r.denied)).map(x => ({ ...x, right: `<b style="color:var(--red)">${denied(x.n)}</b>` })), { height: 220 }) || '') + section('By agent and policy') +
    tileOf(`<div class="alscroll" style="max-height:230px" tabindex="0" data-scroll="denied">` + ROUTES.filter(r => r.denied).sort((a, b) => b.calls - a.calls).map(r => { const ev = EVENTS.findIndex(e => e[1] === r.agent && e[5] === r.to && e[4] === 1); return line({ key: ev < 0 ? 'agent:' + r.agent : 'event:' + ev, c: A[r.agent].c, name: r.agent, sub: `${isLLM(r) ? 'LLM call · ' + r.ask : destName(r.to) + ' · ' + r.item} · ${r.denied.policy}`, right: `<b>${denied(r.calls)}</b>`, pct: r.calls / DENIED * 100, bad: true }); }).join('') + '</div>'), 'var(--red)');
  return out('pulse', 'Latency, p95', 'by destination, gateway time included', big(isLive() ? M.p95 : '1.84 <small style="font-size:22px">s</small>', isLive() ? `${plural(M.p95Calls, 'gateway call')} timed` : 'All requests', 'var(--blue)', 9.5) + section(`By destination · all ${fmtN(Object.keys(DEST).length)}`) +
    tileOf(`<div class="alscroll" style="max-height:250px" tabindex="0" data-scroll="latency">` + Object.keys(DEST).map(d => line({ key: destKey(d), icon: DEST[d].icon, name: DEST[d].name, sub: DEST[d].sub, right: `<b>${M.lat[d] || 'n/a'}</b>` })).join('') + '</div>') +
    section('Agents sending these requests') + tileOf(agentList(agentRows(ROUTES.filter(r => !offGw(r))), { height: 230 })), 'var(--blue)');
}

const either = (live, sample) => (...args) => (isLive() ? live : sample)(...args);
const BUILD_BASE = {
  kpi: kpiModal, agent: agentModal, agentid: id => agentIdentityModal(id), idchecks: () => idChecksModal(), edge: edgeModal, paths: pathsModal, tool: toolModal, fix: fixModal, identity: identityModal, gaps: () => gapsModal(), trace: i => traceModal(i),
  llm: either(id => liveLlmModal(id), llmModal), model: either(n => liveModelModal(n), modelModal), gateway: either(id => liveGatewayModal(id), gatewayModal),
  policy: either((g, n) => livePolicyModal(g, n), policyModal), a2a: either(id => liveDestModal(id), a2aModal), bypass: id => liveDestModal(id), egress: id => liveDestModal(id),
  event: either(i => liveEventModal(i), eventModal), tokens: either(id => liveTokensModal(id), tokensModal),
};

/* ---------- empty states, replay and party ---------- */
const waiting = (title, note) => `<div class="tile" style="margin-top:12px"><div class="lab" style="margin-bottom:8px">${title}</div>
  <div class="empty">Waiting for traffic...</div><div class="muted" style="margin-top:8px">${note}</div></div>`;
const eventRow = (ev, i) => { const [tm, a, w, s, k] = ev; const src = ev[15]; return `<div class="hit evrow" ${open('event:' + i)}>
  ${dot(A[a]?.c || 'var(--faint)')}<b style="font-size:12.5px">${a === OUTSIDERS ? 'Direct call (no agent)' : A[a]?.name || a}</b><span class="faint" style="font-size:11px">${tm}</span>
  <span></span><span style="grid-column:2/4;font-weight:500;color:${k === 1 ? 'var(--red)' : k === 2 ? 'var(--amber)' : 'var(--ink)'}">${w}</span>
  <span></span><span class="faint" style="grid-column:2/4;font-size:11.5px">${s}${src ? ' · ' + esc(src.pod ? src.namespace + '/' + src.pod : (src.why || 'source not resolved')) : ''}</span>${window.wtEventLink?.(i, 'row') || ''}</div>`; };
let mode = 'live';
/* Replay and the Exploded view are drawn by the stage app (classic.html), inside this page and under this
   header. REPLAY is the Replay mode; STAGEVIEW is which of its views is up when there is one: the stacked floors,
   or its flow (the finance story in Simulated). */
let REPLAY = false, RECORDED = false, STAGEVIEW = '', embedEl = null, embedLink = { trace: '', span: '' }, embedAsked = null;
const embedOn = () => !!STAGEVIEW || !!document.getElementById('finance');
const embedMode = () => REPLAY ? 'replay' : mode === 'party' ? 'party' : 'live';
const themeNow = () => root.classList.contains('dark') ? 'dark' : 'light';
const tellEmbed = msg => embedEl?.contentWindow?.postMessage({ afui: 'set', ...msg }, location.origin);
function paintMode() {
  const shown = REPLAY ? 'replay' : mode;
  root.classList.toggle('party', mode === 'party');
  document.querySelectorAll('button[data-mode]').forEach(b => { const on = b.dataset.mode === shown; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
}
/* The address says what is open, so a link or a reload comes back to it. */
function writeEmbedURL() {
  const u = new URL(location.href), set = (k, v) => v ? u.searchParams.set(k, v) : u.searchParams.delete(k);
  set('view', ''); set('mode', RECORDED ? 'replay' : STAGEVIEW === 'flow' ? 'party' : '');
  set('trace', REPLAY ? embedLink.trace : ''); set('span', REPLAY ? embedLink.span : '');
  if (u.href !== location.href) history.replaceState(null, '', u.pathname + u.search + u.hash);
}
/* The stage app sits under the header and takes the rest of the window. */
function placeEmbed() {
  if (!embedEl) return;
  let top = 76;
  if (root.classList.contains('narrow')) { page.scrollTop = 0; const s = stage.getBoundingClientRect(); top = Math.max(...[...page.querySelectorAll('.tb, .tb > *')].map(e => e.getBoundingClientRect().bottom - s.top), 0) + 8; }
  root.style.setProperty('--embtop', Math.round(top) + 'px');
}
function syncEmbed(first = '') {
  const on = embedOn(), was = root.classList.contains('embedded');
  root.classList.toggle('embedded', on);
  if (!on) { embedEl?.remove(); document.getElementById('embednote')?.remove(); embedEl = null; embedAsked = null; embedLink = { trace: '', span: '' }; }
  else if (!embedEl) {
    closeAll();
    embedEl = document.createElement('iframe');
    embedEl.id = 'embed'; embedEl.title = 'Replay and the Exploded view';
    embedEl.src = `classic.html?embed=1&view=flow&mode=${embedMode()}&theme=${themeNow()}${first}`;
    stage.insertBefore(embedEl, layers);
  } else { embedAsked = { view: 'flow', mode: embedMode(), at: Date.now() }; tellEmbed(embedAsked); }
  // The header says which page is up, and the page behind is redrawn at its real size on the way back.
  if (on !== was && BY) show(view); else { paintMode(); paintStatus(); }
  placeEmbed(); writeEmbedURL();
}
const leaveEmbed = () => { window.endFinance?.(); if (embedOn()) { REPLAY = false; STAGEVIEW = ''; syncEmbed(); } };
/* The stage app says when it changed view or mode by itself, as Replay last trace does. */
addEventListener('message', e => {
  if (!embedEl || e.source !== embedEl.contentWindow || e.origin !== location.origin || e.data?.afui !== 'state') return;
  // While it is still on its way to what the header asked for (the floors take a moment to fold), the header stands.
  if (embedAsked && Date.now() - embedAsked.at < 4000 && (e.data.view !== embedAsked.view || e.data.mode !== embedAsked.mode)) return;
  embedAsked = null;
  REPLAY = e.data.mode === 'replay'; STAGEVIEW = REPLAY ? '' : 'flow';
  embedLink = { trace: e.data.trace || '', span: e.data.span || '' };
  paintMode(); paintStatus(); writeEmbedURL();
});
/* Live and Simulated end Replay, and the flow that only Replay or the finance story shows. */
const leaveReplay = () => { REPLAY = false; RECORDED = false; if (STAGEVIEW === 'flow') STAGEVIEW = ''; };
let REPLAY_STATE = { traceIdx: 0, step: 0, playing: false, speed: 1, timer: null };
function replayTraces() {
  if (M && Array.isArray(M.traces) && M.traces.length) {
    return M.traces.map((t, i) => ({
      id: t.traceId || "trace-" + i,
      label: (t.traceId || "trace-" + i).slice(0, 12) + " · " + (t.spans?.length || 0) + " spans",
      steps: (t.spans || []).map(sp => ({ agent: sp.service || "", title: sp.op || sp.name || "span", detail: `${Math.round(sp.durMs || 0)} ms`, verdict: sp.error ? "denied" : "allowed" })),
    }));
  }
  const simSteps = (ROUTES || []).slice(0, 10).map(r => ({
    agent: r.agent,
    title: `${r.agent} → ${destName(r.to)} (${r.item})`,
    detail: r.denied ? `denied by ${r.denied.policy}` : r.cred === "none" ? "no credential injected" : "credential injected by atenet-egress",
    verdict: r.denied ? "denied" : r.bypass ? "bypass" : "allowed",
  }));
  return [{ id: "finance-replay", label: "Finance story replay (" + simSteps.length + " hops)", steps: simSteps }];
}
function replayBar() {
  if (!RECORDED) return "";
  const traces = replayTraces();
  const ti = Math.min(REPLAY_STATE.traceIdx, Math.max(0, traces.length - 1));
  const tr = traces[ti] || { id: "", label: "No traces", steps: [] };
  const si = Math.min(REPLAY_STATE.step, Math.max(0, tr.steps.length - 1));
  const cur = tr.steps[si];
  return `<div id="replaybar" class="replaybar row sp" role="region" aria-label="Replay controls">
    <div class="row" style="gap:6px;flex-wrap:wrap">
      <span class="pill" style="font-weight:600;color:var(--accent)">Replay</span>
      <select class="pill" data-replay-trace aria-label="Recorded trace">${traces.map((t, i) => `<option value="${i}"${i === ti ? " selected" : ""}>${esc(t.label)}</option>`).join("")}</select>
      <button type="button" class="pill" data-replay-prev aria-label="Previous step"${si <= 0 ? " disabled" : ""}>‹ Step</button>
      <button type="button" class="pill" data-replay-play>${REPLAY_STATE.playing ? "Pause" : "Play"}</button>
      <button type="button" class="pill" data-replay-next aria-label="Next step"${si >= tr.steps.length - 1 ? " disabled" : ""}>Step ›</button>
      <button type="button" class="pill" data-replay-speed>${REPLAY_STATE.speed}x</button>
    </div>
    <div class="row muted" style="gap:8px;font-size:12px;min-width:0">
      <span class="faint">${tr.steps.length ? `Step ${si + 1} of ${tr.steps.length}` : "0 steps"}</span>
      ${cur ? `<b style="color:${cur.verdict === "denied" ? "var(--red)" : cur.verdict === "bypass" ? "var(--amber)" : "var(--ink)"};overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(cur.title)}</b><span class="faint">· ${esc(cur.detail)}</span>` : ""}
    </div>
  </div>`;
}
function replayStopTimer() { if (REPLAY_STATE.timer) { clearInterval(REPLAY_STATE.timer); REPLAY_STATE.timer = null; } REPLAY_STATE.playing = false; }
function replayApplyStep() {
  const traces = replayTraces(), tr = traces[Math.min(REPLAY_STATE.traceIdx, Math.max(0, traces.length - 1))];
  const cur = tr?.steps?.[REPLAY_STATE.step];
  if (cur?.agent && A[cur.agent]) raise(cur.agent);
  const bar = document.getElementById("replaybar");
  if (bar) bar.outerHTML = replayBar();
}
function replayStep(delta) {
  const traces = replayTraces(), tr = traces[Math.min(REPLAY_STATE.traceIdx, Math.max(0, traces.length - 1))];
  const max = Math.max(0, (tr?.steps?.length || 1) - 1);
  REPLAY_STATE.step = Math.max(0, Math.min(max, REPLAY_STATE.step + delta));
  replayApplyStep();
}
function replayTogglePlay() {
  if (REPLAY_STATE.playing) { replayStopTimer(); replayApplyStep(); return; }
  REPLAY_STATE.playing = true; replayApplyStep();
  REPLAY_STATE.timer = setInterval(() => {
    const traces = replayTraces(), tr = traces[Math.min(REPLAY_STATE.traceIdx, Math.max(0, traces.length - 1))];
    const max = Math.max(0, (tr?.steps?.length || 1) - 1);
    if (REPLAY_STATE.step >= max) { replayStopTimer(); replayApplyStep(); return; }
    REPLAY_STATE.step++; replayApplyStep();
  }, Math.round(1400 / REPLAY_STATE.speed));
}
function openRecorded() {
  window.endFinance?.();
  RECORDED = true; REPLAY = true; replayStopTimer(); REPLAY_STATE.step = 0; view = 'overview'; show(view);
  paintMode(); writeEmbedURL(); replayApplyStep();
}
function setMode(m) {
  window.endFinance?.();
  if (m !== 'recorded' && m !== 'replay' && typeof ACT !== 'undefined') {
    tlStop(); ACT.at = null; ACT.frozen = null; ACT.zoom = null; ACT.zoomHistory = []; ACT.dragWindow = null; tlClearTopo();
  }
  if (m === 'recorded') return openRecorded();
  if (m !== 'replay') RECORDED = false;
  if (m === 'replay') { REPLAY = true; replayStopTimer(); REPLAY_STATE.step = 0; view = 'overview'; show(view); if (typeof paintTimeline === 'function') paintTimeline(); return; }
  replayStopTimer();
  leaveReplay();
  if (m === 'party') { if (mode !== 'party') enterParty(); } else enterLive();
  syncEmbed();
}

/* ---------- command palette ---------- */
function paletteItems() {
  const it = [];
  const add = (group, key, title, sub, action, icon, c) => it.push({ group, key, title, sub, action, icon, c });
  AGENTS.forEach(a => add('agent', 'agent:' + a.id, a.name, `Agent · ${a.namespace} · ${agentState(a)[0]} · ${RUNTIME[a.id]} · ${reqs(a.calls)}${a.denied ? ` · ${denied(a.denied)}` : ''}`, 'Open', '', a.c));
  namespaceStats(AGENTS).forEach(g => add('ns', 'ns:' + g.ns, g.ns, `Namespace · ${plural(g.agents.length, 'agent')} · ${fmtN(g.running)} running`, 'Filter', 'layers'));
  Object.keys(D.tools).forEach(s => add('mcp', 'mcp:' + s, destName(s), `MCP server · ${D.tools[s].length} tools`, 'Open', 'tool'));
  Object.keys(D.tools).forEach(s => D.tools[s].forEach(n => { const c = callsOf(routesTool(s, n)); add('tool', `tool:${s}:${n}`, n, `Tool on ${destName(s)} · ${c ? reqs(c) : 'never called'}`, 'Open', 'tool'); }));
  D.gateways.forEach(g => add('gateway', 'gateway:' + g.id, gwLabel(g), `carries ${carries(g)} · ${g.sub}`, 'Open', 'gate'));
  D.gateways.forEach(g => g.policies.forEach(p => add('policy', `policy:${g.id}:${p.name}`, p.name, `Policy · ${gwLabel(g)}`, 'Open', 'shield')));
  if (isLive()) { add('trace', 'trace:0', 'A request traced end to end', 'Agent and gateway spans, joined by trace id', 'Open', 'pulse'); add('gaps', 'gaps', 'Unavailable in Live', 'What has no source', 'Open', 'shield'); }
  Object.entries(FIXES).concat([['wide', WIDE]]).forEach(([who, l]) => l.forEach((f, i) => add('fix', `fix:${who}:${i}`, f[1], `${f[0]} · ${who === 'wide' ? 'gateway-wide' : who}`, 'Advisor', 'wand')));
  return it;
}
const suggested = all => {
  if (!isLive()) return ['agent:fraud-screener', 'agent:credit-analyst', 'mcp:github-mcp', 'tool:ledger-mcp:post_journal', 'gateway:gw-a', 'policy:gw-a:token-budget', 'fix:credit-analyst:0'].map(k => all.find(x => x.key === k)).filter(Boolean);
  const top = [...AGENTS].sort((a, b) => b.calls - a.calls).slice(0, 2).map(a => all.find(x => x.key === 'agent:' + a.id));
  return [...top, ...all.filter(x => x.group === 'gateway' || x.group === 'trace'), all.find(x => x.group === 'fix'), all.find(x => x.group === 'mcp')].filter(Boolean);
};
let palette = null;
function openPalette() {
  if (palette) return;
  const el = document.createElement('div');
  el.id = 'palette';
  el.innerHTML = `<div class="veil"></div><div class="cmdk" role="dialog" aria-modal="true" aria-label="Command palette">
    <div class="q">${ic('search', 'width:19px;height:19px')}<input role="combobox" aria-expanded="true" aria-controls="cmdlist" autocomplete="off" spellcheck="false" placeholder="Find agents, namespaces, MCP servers, tools, gateways and policies" aria-label="Find agents, namespaces, MCP servers, tools, gateways and policies"><kbd>esc</kbd></div>
    <div class="cmdchips" aria-live="polite"></div>
    <div id="cmdlist" role="listbox"></div></div>`;
  const back = document.activeElement;
  stage.appendChild(el);
  page.inert = layers.inert = true;
  const input = el.querySelector('input'), list = el.querySelector('#cmdlist'), all = paletteItems();
  palette = { el, input, list, back, at: 0, rows: [], draw: () => draw() };
  const draw = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = words.length ? all.filter(x => words.every(w => `${x.title} ${x.sub}`.toLowerCase().includes(w))) : suggested(all);
    // Typed text is answered in labelled groups: namespaces first, then agents, then everything else.
    const G = [['ns', 'Namespaces'], ['agent', 'Agents'], ['', 'Everything else']], of = k => found.filter(x => k ? x.group === k : x.group !== 'ns' && x.group !== 'agent');
    const cap = k => k === 'ns' ? 6 : k === 'agent' ? 30 : 30;
    palette.rows = words.length ? G.flatMap(([k]) => of(k).slice(0, cap(k))) : found;
    palette.at = 0;
    let n = 0;
    const row = x => { const i = n++, pickable = x.group === 'ns' || x.group === 'agent', on = pickable && AG.sel.some(y => taKey(y) === x.group + ':' + x.key.split(':').slice(1).join(':')); return `<button role="option" id="cmd${i}" data-go="${x.key}" tabindex="-1">
      <span class="mark">${x.icon ? ic(x.icon) : dot(x.c)}</span><span class="txt"><b>${x.title}</b><span>${x.sub}</span></span>${pickable ? `<span class="act add${on ? ' on' : ''}" data-padd="${x.key}" title="Add to the Agents filter and keep searching (Shift Enter)">${on ? '✓ in filter' : '+ filter'}</span>` : ''}<span class="act">${x.action}</span></button>`; };
    list.innerHTML = !palette.rows.length ? '<div class="none">Nothing matches. Try an agent, namespace, tool or policy name.</div>'
      : words.length ? G.map(([k, name]) => of(k).length ? `<div class="cmdgroup" role="group" aria-label="${name}"><div class="cmdhead">${name} <b>${fmtN(of(k).length)}</b></div>${of(k).slice(0, cap(k)).map(row).join('')}</div>` : '').join('') : palette.rows.map(row).join('');
    el.querySelector('.cmdchips').innerHTML = AG.sel.length ? `<span class="faint">Agents filter:</span>${AG.sel.map(x => `<span class="tachip">${x.type === 'ns' ? '<small>ns</small>' : ''}<b>${esc(x.type === 'ns' ? x.id : A[x.id]?.name || x.id)}</b><button type="button" data-pdrop="${esc(taKey(x))}" aria-label="Remove ${esc(x.id)} from the filter">×</button></span>`).join('')}` : '';
    list.scrollTop = 0;
    move(0);
  };
  input.addEventListener('input', draw);
  draw();
  input.focus({ preventScroll: true });
}
function move(d) {
  const n = palette.rows.length;
  palette.at = n ? (palette.at + d + n) % n : 0;
  [...palette.list.querySelectorAll('[role=option]')].forEach((r, i) => { r.classList.toggle('on', i === palette.at); r.setAttribute('aria-selected', i === palette.at); if (i === palette.at && d) r.scrollIntoView({ block: 'nearest' }); });
  palette.input.setAttribute('aria-activedescendant', n ? 'cmd' + palette.at : '');
}
function closePalette() {
  if (!palette) return;
  const { el, back } = palette;
  palette = null;
  el.remove();
  layers.inert = false;
  sync();
  if (back && back.isConnected) back.focus({ preventScroll: true });
}
/* A namespace, or an agent with Shift Enter or "+ filter", joins the Agents filter. Several can be picked. */
function paletteFilter(key, stay) {
  const [type, ...rest] = key.split(':'), x = { type, id: rest.join(':') }, k = taKey(x);
  if (AG.sel.some(y => taKey(y) === k)) AG.sel = AG.sel.filter(y => taKey(y) !== k); else AG.sel.push(x);
  if (stay) { const at = palette.at, top = palette.list.scrollTop; palette.draw(); palette.at = Math.min(at, palette.rows.length - 1); palette.list.scrollTop = top; move(0); palette.input.focus({ preventScroll: true }); }
  else closePalette();
  if (view !== 'overview' && !stay) go('overview');
  paintAgents(true); repaintTopo(); window.onAgFilter?.();
}
function choose(key, stay) {
  if (key.startsWith('ns:') || (stay && key.startsWith('agent:'))) return paletteFilter(key, stay);
  closePalette();
  closeAll();
  openModal(key, null);
}
function paletteKey(e) {
  if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
  else if (e.key === 'Enter') { e.preventDefault(); const r = palette.rows[palette.at]; if (r) choose(r.key, e.shiftKey); }
  else if (e.key === 'Backspace' && !palette.input.value && AG.sel.length) { e.preventDefault(); paletteFilter(taKey(AG.sel[AG.sel.length - 1]), true); }
  else if (e.key === 'Tab') e.preventDefault();
}

/* ---------- settings: backdrop, artwork, accent, glass, motion (kept in localStorage) ---------- */
/* BACKDROPS, BG_TINY and bgUrl come from backdrop.js, which runs in the head. */
const OPTIONS = {
  art: [['orbs', 'Glass orbs'], ['icons', 'Simple icons'], ['initials', 'Initials']],
  accent: [['purple', 'Solo purple'], ['blue', 'Blue'], ['teal', 'Teal'], ['graphite', 'Graphite']],
  glass: [['subtle', 'Subtle'], ['standard', 'Standard'], ['strong', 'Strong']],
  motion: [['on', 'On'], ['reduced', 'Reduced'], ['off', 'Off']],
};
const DEFAULTS = { fleet: 5, theme: 'light', bgLight: 'mountains', bgDark: 'mountains', art: 'orbs', accent: 'purple', glass: 'standard', motion: 'on' };
const STORE = 'afv5.settings';
const S = { ...DEFAULTS };
try {
  const saved = JSON.parse(localStorage.getItem(STORE)) || {};
  const valid = { fleet: FLEETS, theme: ['light', 'dark'], bgLight: BACKDROPS.light.map(x => x[0]), bgDark: BACKDROPS.dark.map(x => x[0]), ...Object.fromEntries(Object.entries(OPTIONS).map(([k, l]) => [k, l.map(x => x[0])])) };
  for (const k in DEFAULTS) if (valid[k].includes(saved[k])) S[k] = saved[k];
} catch { /* storage blocked or damaged: keep the defaults */ }
const store = () => { try { localStorage.setItem(STORE, JSON.stringify(S)); } catch { /* not saved */ } };
const bgFile = theme => BACKDROPS[theme].find(x => x[0] === S[theme === 'dark' ? 'bgDark' : 'bgLight'])[2];

function applySettings() {
  root.dataset.accent = S.accent; root.dataset.glass = S.glass; root.dataset.art = S.art; root.dataset.motion = motion();
  paintBackdrop();
}
/* The theme on screen gets its picture at once. The other theme keeps its placeholder until the page is up
   or the theme is changed, so it does not compete with the first load. */
function paintBackdrop(all = window.ready) {
  const on = root.classList.contains('dark') ? 'dark' : 'light';
  for (const [theme, id] of [['light', 'bg-l'], ['dark', 'bg-d']]) {
    const el = document.getElementById(id), f = bgFile(theme);
    el.classList.toggle('plain', !f);
    // A frozen snapshot is one file with no server behind it, so it keeps the placeholder.
    el.style.backgroundImage = !f ? 'none' : !window.SNAPSHOT && (all || theme === on) ? `url(${bgUrl(f)}),url(${BG_TINY[f]})` : `url(${BG_TINY[f]})`;
  }
}

let sheet = null;
function sheetBody() {
  const theme = root.classList.contains('dark') ? 'dark' : 'light', bk = theme === 'dark' ? 'bgDark' : 'bgLight';
  const btn = (k, v, label, inner, cls = '') => `<button class="opt ${cls}" data-set="${k}:${v}" aria-pressed="${(k === 'theme' ? theme : S[k]) === v}">${inner || ''}<span>${label}</span></button>`;
  const group = (title, cols, html) => `<div><div class="cap" style="margin:14px 0 7px">${title}</div><div class="opts" style="grid-template-columns:repeat(${cols},1fr)">${html}</div></div>`;
  const art = (id, cls) => `<i class="art art-${ART[id]} ${cls}" style="--c:${COL[id]}">${avatar(id)}</i>`;
  const f = bgFile(theme);
  const by = [...realAgents()].sort((a, b) => b.denied - a.denied || b.calls - a.calls), s = by[0], others = by.slice(1, 5);
  return `<div class="row sp"><h2 class="row" style="font-size:20px">${ic('gear', 'width:19px;height:19px')}Settings</h2><button class="x" data-settings-close aria-label="Close settings">${ic('x')}</button></div>
    <div class="preview ${f ? '' : 'plain'}" style="${f ? `background-image:url(${bgUrl(f, true)})` : ''}" aria-label="Live preview">
      <div class="glass" style="padding:10px 12px;border-radius:14px">
        ${s ? `<div class="row sp"><div class="row">${art(s.id, 'thumb')}<div><b>${s.name}</b><div class="muted" style="font-size:11.5px">${reqs(s.calls)}</div></div></div>${badge(denied(s.denied), 'var(--red)')}</div>` : ''}
        <div class="bar" style="margin:8px 0"><i style="width:64%"></i></div>
        <div class="row sp"><div class="row">${others.map(a => art(a.id, 'mini')).join('')}</div><span style="color:var(--amber);font-weight:600;font-size:12px">bypass</span><span class="cta">Preview change</span></div>
      </div></div>
    ${group('Theme', 2, btn('theme', 'light', 'Light') + btn('theme', 'dark', 'Dark'))}
    ${group(`Backdrop, ${theme} theme`, 2, BACKDROPS[theme].map(([v, l, file]) => btn(bk, v, l, `<i class="thumbbg ${file ? '' : 'plain'}" style="${file ? `background-image:url(${bgUrl(file, true)})` : ''}"></i>`)).join(''))}
    ${group('Agent artwork', 3, OPTIONS.art.map(([v, l]) => btn('art', v, l, `<i class="sample" data-art="${v}">${s ? art((others[0] || s).id, 'thumb') : ''}</i>`)).join(''))}
    ${group('Accent', 4, OPTIONS.accent.map(([v, l]) => btn('accent', v, l, `<i class="swatch" data-swatch="${v}"></i>`)).join(''))}
    ${group('Glass strength', 3, OPTIONS.glass.map(([v, l]) => btn('glass', v, l)).join(''))}
    ${group('Animation', 3, OPTIONS.motion.map(([v, l]) => btn('motion', v, l)).join(''))}
    ${reduced.matches ? '<div class="muted" style="font-size:12px;margin-top:8px">Your system asks for reduced motion, so animation stays off.</div>' : ''}
    ${gatewaySettings()}
    <div class="row sp" style="margin-top:14px"><span class="faint" style="font-size:11.5px">Saved in this browser.</span><button class="opt" data-settings-reset style="padding:6px 12px"><span>Reset to defaults</span></button></div>`;
}
function openSettings() {
  if (sheet) return;
  const el = document.createElement('div');
  el.id = 'settings';
  el.innerHTML = `<div class="dim"></div><aside class="sheet" role="dialog" aria-modal="true" aria-label="Settings">${sheetBody()}</aside>`;
  const back = document.activeElement;
  stage.appendChild(el);
  sheet = { el, box: el.querySelector('.sheet'), back };
  page.inert = layers.inert = true;
  if (motion() === 'on') tween(sheet.box, [{ transform: 'translateX(100%)' }, { transform: 'translateX(0%)' }], 320, { easing: 'cubic-bezier(.22,1,.36,1)' });
  if (motion() !== 'off') tween(el.querySelector('.dim'), [{ opacity: 0 }, { opacity: 1 }], motion() === 'on' ? 320 : 150);
  if (motion() === 'reduced') tween(sheet.box, [{ opacity: 0 }, { opacity: 1 }], 150);
  el.querySelector('[data-settings-close]').focus({ preventScroll: true });
}
function closeSettings(instant) {
  if (!sheet) return;
  const { el, box, back } = sheet, m = motion();
  sheet = null;
  el.style.pointerEvents = 'none'; el.removeAttribute('id'); el.className = 'leaving';
  layers.inert = false;
  sync();
  if (back && back.isConnected) back.focus({ preventScroll: true });
  if (instant || m === 'off') return el.remove();
  tween(el.querySelector('.dim'), [{ opacity: 1 }, { opacity: 0 }], 240, { keep: true });
  tween(box, m === 'on' ? [{ transform: 'translateX(0%)' }, { transform: 'translateX(100%)' }] : [{ opacity: 1 }, { opacity: 0 }], m === 'on' ? 240 : 150, { keep: true, easing: 'ease-in', done: () => el.remove() });
}
function change(key, value) {
  const focus = `[data-set="${key}:${value}"]`;
  if (key === 'theme') setTheme(value);
  else { S[key] = value; store(); applySettings(); }
  if (key === 'motion') { run(); window.frame(now); }
  sheet.box.innerHTML = sheetBody();
  sheet.box.querySelector(focus)?.focus({ preventScroll: true });
}

/* ---------- page, modal stack, motion ---------- */
const root = document.documentElement, stage = document.getElementById('stage');
const page = document.getElementById('page'), layers = document.getElementById('layers');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const stack = [], running = [];
let raf = 0, t0 = null;
/* 'on', 'reduced' or 'off'. The system's reduced-motion preference always wins. */
const motion = () => reduced.matches ? 'off' : S.motion;
let manual = false, now = 3.2, picked = null, view = 'overview', pageAnims = 0;

/* Selection is a list of agent ids: one agent, or everyone on a pool or worker. */
const asList = v => !v ? [] : Array.isArray(v) ? v : [v];
function raise(v) {
  const svg = document.getElementById('topo'); if (!svg) return;
  const ids = asList(v), set = new Set(ids);
  if (lodOn()) return lodRaise(ids);
  svg.classList.toggle('sel', !!ids.length);
  svg.querySelectorAll('[data-a]').forEach(e => e.classList.toggle('hi', set.has(e.dataset.a)));
  // Bring the raised lines above the others.
  if (ids.length) svg.querySelectorAll('.ln.hi').forEach(e => e.parentNode.insertBefore(e, svg.querySelector('.pk')));
}
function pick(v, label) {
  picked = asList(v).length ? asList(v) : null;
  const set = new Set(picked);
  document.querySelectorAll('.agentrow').forEach(r => r.classList.toggle('picked', set.has(r.dataset.id)));
  raise(picked);
  const chip = document.getElementById('litchip');
  if (chip) chip.innerHTML = label && picked ? `<button class="pill" data-unlit>${label} ×</button>` : '';
}
window.frame = t => {
  now = t;
  root.style.setProperty('--ps', (.8 + .9 * ((t * .8) % 1)).toFixed(3));
  root.style.setProperty('--po', (.7 * (1 - ((t * .8) % 1))).toFixed(3));
  if (embedOn() && !stack.length) return;
  const speed = motion() === 'reduced' ? .35 : mode === 'party' && !stack.length ? 2.6 : 1;
  (stack.length ? stack[stack.length - 1].anims : anim).forEach(f => f(t * speed));
  ambient(t);
};

/* In capture mode animations are stepped by hand, so every video frame is exact. */
function tween(el, keys, ms, { easing = 'ease-out', delay = 0, done, keep } = {}) {
  const a = el.animate(keys, { duration: ms, delay, easing, fill: 'both' });
  const end = () => { if (!keep) a.cancel(); done && done(); };
  if (manual) { a.pause(); running.push({ a, t0: now, ms: ms + delay, end }); } else a.onfinish = end;
  return a;
}
window.step = t => {
  window.frame(t);
  for (const r of [...running]) {
    const ms = (t - r.t0) * 1000;
    if (ms >= r.ms) { running.splice(running.indexOf(r), 1); r.end(); } else r.a.currentTime = Math.max(0, ms);
  }
};

// Position of an element in stage coordinates.
function stageRect(el) {
  const s = stage.getBoundingClientRect(), k = s.width / stage.offsetWidth, r = el.getBoundingClientRect();
  return { x: (r.left - s.left) / k, y: (r.top - s.top) / k, w: r.width / k, h: r.height / k };
}
const sync = () => {
  page.inert = stack.length > 0;
  stack.forEach((l, i) => { l.el.classList.toggle('under', i < stack.length - 1); l.el.inert = i < stack.length - 1; });
};

function openModal(key, from) {
  const histId = String(key).slice(String(key).indexOf(':') + 1);
  if (/^(bypass|mcp|llm|egress|a2a):/.test(String(key)) && DEST[histId]?.historicalGateway && D.gateways.length) key = 'gateway:' + (D.gateways.find(g => g.kind === 'external') || D.gateways[0]).id;
  const [type, ...args] = key.split(':');
  if (!BUILD[type]) return;
  if (stack.length && stack[stack.length - 1].key === key) return;
  closeSettings(true);
  // Opening an agent makes it the context: every card from here on is that agent's. Cards under it were
  // drawn for the old filter, so they go.
  // A path's card does the same for the agent at the start of the line.
  const who = type === 'agent' ? args[0] : type === 'edge' ? decodeURIComponent(args[0]) : '';
  if (who && A[who] && who !== CTX) {
    stack.splice(0).forEach(r => drop(r, true));
    setContext(who, true);
    from = page.querySelector(`[data-open="${CSS.escape(key)}"][tabindex]`) || page.querySelector(`[data-open="${CSS.escape(key)}"]`);
  }
  ctxNote = CTX && untouched(type, args) ? `<div class="tile ctxempty" data-ctxempty>${esc(ctxName())} made no request through this in the ${M.span}. Other agents’ traffic is hidden while the filter is on.</div>` : '';
  // Going to a card that is already open below goes back to it, so the stack cannot loop.
  // A worker is the same card whichever of its slots is highlighted.
  const id = k => k.startsWith('worker:') ? k.split(':').slice(0, 2).join(':') : k;
  const seen = stack.findIndex(l => id(l.key) === id(key));
  if (seen >= 0) { while (stack.length > seen + 1) closeTop(); stack[seen].reselect?.(args[1]); return; }
  const origin = from ? stageRect(from) : null;
  if (who && A[who]) pick(who);
  if (type === 'pool' && args[0] !== 'all') pick(hostedAgents(args[0]), `Agents on ${args[0]}`);
  if (type === 'worker') pick(args[1] ? [args[1]] : workerAgents(args[0]), `Agents on ${args[0]}`);
  const mark = anim.length, m = BUILD[type](...args);
  ctxNote = '';
  const el = document.createElement('div');
  el.className = 'layer';
  el.innerHTML = `<div class="veil"></div><div class="modal" role="dialog" aria-modal="true" aria-label="${m.label}" style="width:${m.w}px;--mc:${m.c}">${type === 'pool' || type === 'worker' ? '' : '<nav class="crumbs lvcrumbs incard"></nav>'}${m.html}</div>`;
  layers.appendChild(el);
  const box = el.querySelector('.modal'), veil = el.querySelector('.veil');
  m.mount?.(box);
  mountAgentLists(box);
  const slim = root.classList.contains('narrow'), W = stage.offsetWidth, H = stage.offsetHeight;
  const w = Math.min(m.w, W - 16);
  box.style.width = w + 'px';
  if (slim) { box.style.maxHeight = H - (stack.length ? 62 : 16) + 'px'; box.style.overflowY = 'auto'; }
  // A path's card grows with the path, also after it opens. Taller than the canvas, it scrolls.
  else if (type === 'edge' || type === 'paths') { box.style.maxHeight = H - (stack.length ? 74 : 32) + 'px'; box.style.overflowY = 'auto'; }
  const h = box.offsetHeight, x = (W - w) / 2, y = slim ? (stack.length ? 54 : 8) : Math.max(stack.length ? 58 : 16, (H - h) / 2);
  box.style.left = x + 'px'; box.style.top = y + 'px';
  const nested = stack.length > 0;
  if (nested) {
    el.querySelector('.veil').classList.add('nested');
    el.insertAdjacentHTML('beforeend', `<button class="abs back" data-back style="left:${x}px;top:${y - 42}px">‹ Back to ${stack[stack.length - 1].label}</button>`);
  }
  const rec = { key, el, label: m.label, from, origin, nested, x, y, w, h, anims: anim.slice(mark), refresh: m.refresh && (() => m.refresh(box)), reselect: m.reselect && (v => m.reselect(box, v)) };
  stack.push(rec);
  lvPaint();
  sync(); window.frame(now);
  const go = () => {
    if (!el.isConnected || !stack.includes(rec)) return;
    box.style.visibility = veil.style.visibility = '';
    enter(rec, box, veil);
    (el.querySelector('[data-close]') || box).focus({ preventScroll: true });
  };
  if (manual || motion() === 'off') go();
  else { box.style.visibility = veil.style.visibility = 'hidden'; requestAnimationFrame(() => requestAnimationFrame(go)); }
}

/* With the filter on: did the agent send anything through the thing this card is about? */
function untouched(type, args) {
  const [a, b] = args, llm = ROUTES.filter(isLLM);
  const R = { gateway: () => gwRoutes(a), policy: () => gwRoutes(a), mcp: () => routesTo(a), a2a: () => routesTo(a), bypass: () => routesTo(a), egress: () => routesTo(a), tool: () => routesTool(a, b),
    llm: () => a === 'all' ? llm : llm.filter(r => r.to === a), model: () => llm.filter(r => r.item === a) }[type];
  return R ? !R().length : false;
}
/* The transform that lays the modal exactly over the card it came from. */
function atCard(rec, r) {
  const sx = r.w / rec.w, sy = r.h / rec.h;
  return { transformOrigin: '0 0', transform: `translate(${r.x - rec.x}px,${r.y - rec.y}px) scale(${sx},${sy})`, borderRadius: `${Math.min(18 / sx, rec.w / 2)}px / ${Math.min(18 / sy, rec.h / 2)}px` };
}
const FULL = { transformOrigin: '0 0', transform: 'translate(0px,0px) scale(1,1)', borderRadius: '26px / 26px' };
const small = { transformOrigin: '50% 50%', transform: 'scale(.94)' }, rest = { transformOrigin: '50% 50%', transform: 'scale(1)' };
function veilKeys(veil) {
  const cs = getComputedStyle(veil);
  return [{ backgroundColor: 'rgba(0,0,0,0)', backdropFilter: 'blur(0px)' }, { backgroundColor: cs.backgroundColor, backdropFilter: cs.backdropFilter }];
}
function enter(rec, box, veil) {
  const m = motion();
  if (m === 'off') return;
  if (m === 'reduced') { for (const e of [veil, box]) tween(e, [{ opacity: 0 }, { opacity: 1 }], 150); return; }
  tween(veil, veilKeys(veil), 320);
  if (rec.nested) tween(box, [{ transform: `translateX(${stage.offsetWidth - rec.x}px)`, opacity: .4 }, { transform: 'translateX(0px)', opacity: 1 }], 320, { easing: 'cubic-bezier(.22,1,.36,1)' });
  else {
    const card = !!rec.origin, ease = 'cubic-bezier(.22,1.16,.36,1)';
    tween(box, card ? [atCard(rec, rec.origin), FULL] : [small, rest], 320, { easing: ease });
    tween(box, [{ opacity: card ? .5 : 0 }, { opacity: 1 }], 140);
  }
  // Sections fade in and rise, 30 ms apart.
  box.querySelectorAll('.stag > *').forEach((s, i) => tween(s, [{ opacity: 0, translate: '0 8px' }, { opacity: 1, translate: '0 0' }], 220, { delay: 90 + i * 30 }));
}

function drop(rec, instant, target = rec) {
  const remove = () => { rec.el.remove(); rec.anims.forEach(f => { const i = anim.indexOf(f); if (i >= 0) anim.splice(i, 1); }); };
  rec.el.style.pointerEvents = 'none';
  rec.el.classList.add('closing');
  const m = motion();
  if (instant || m === 'off') return remove();
  rec.el.querySelector('[data-back]')?.remove();
  const box = rec.el.querySelector('.modal'), veil = rec.el.querySelector('.veil');
  // Start from wherever an unfinished opening had got to.
  const cs = getComputedStyle(box), from = { transform: cs.transform, opacity: cs.opacity };
  box.getAnimations().forEach(a => a.cancel());
  box.style.visibility = veil.style.visibility = '';
  const out = { keep: true, easing: 'cubic-bezier(.4,0,.2,1)' };
  if (m === 'reduced') { tween(veil, [{ opacity: 1 }, { opacity: 0 }], 150, { keep: true }); tween(box, [{ opacity: from.opacity }, { opacity: 0 }], 150, { keep: true, done: remove }); return; }
  tween(veil, veilKeys(veil).reverse(), 240, out);
  if (rec.nested && target === rec) { tween(box, [{ transform: from.transform }, { transform: `translateX(${stage.offsetWidth - rec.x}px)` }], 240, { ...out, done: remove }); return; }
  // Back into the card. The card may have been redrawn (Replay), so fall back to where it was.
  const card = target.from && target.from.isConnected ? stageRect(target.from) : target.origin;
  const open = card ? { ...FULL, transform: from.transform === 'none' ? FULL.transform : from.transform, transformOrigin: '0 0' } : rest;
  [...box.children].forEach(c => tween(c, [{ opacity: 1 }, { opacity: 0 }], 150, { keep: true }));
  tween(box, [{ opacity: from.opacity }, { opacity: .9, offset: .65 }, { opacity: 0 }], 240, { keep: true, easing: 'linear' });
  tween(box, [open, card ? atCard(rec, card) : small], 240, { ...out, done: remove });
}
const afterClose = () => { if (!stack.length && ctxPending && mode === 'live') { ctxPending = false; loadLive(true); } };
function closeTop() {
  const rec = stack.pop(); if (!rec) return;
  drop(rec); sync(); afterClose(); lvPaint();
  if (rec.from && rec.from.isConnected) rec.from.focus({ preventScroll: true });
}
function closeAll() {
  if (!stack.length) return;
  const first = stack[0], top = stack.pop();
  stack.splice(0).forEach(r => drop(r, true));
  drop(top, false, first); sync(); afterClose();
  if (first.from && first.from.isConnected) first.from.focus({ preventScroll: true });
}

function setTheme(t, save = true) {
  root.classList.toggle('dark', t === 'dark');
  paintBackdrop();
  document.querySelectorAll('[data-theme-set]').forEach(b => { const on = b.dataset.themeSet === t; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  if (save) { S.theme = t; store(); }
  tellEmbed({ theme: t });
}

function show(v) {
  view = v;
  anim.splice(0, pageAnims);
  const keep = anim.splice(0);
  page.innerHTML = v === 'advisor' ? advisor() : v === 'approvals' ? approvalsPage() : overview();
  mountPage();
  window.mountToolbar?.();
  pageAnims = anim.length;
  anim.push(...keep);
  setTheme(root.classList.contains('dark') ? 'dark' : 'light', false);
  if (picked) pick(picked);
  paintMode(); placeEmbed();
  // With motion off no frame follows, and the new drawing's travelling dots would all sit at its top left corner.
  if (window.ready && (manual || motion() === 'off')) window.frame(now);
}

stage.addEventListener('click', e => {
  const t = e.target;
  if (sheet) {
    const b = t.closest('[data-set]');
    if (b) return change(...b.dataset.set.split(':'));
    if (t.closest('[data-settings-reset]')) { for (const [k, v] of Object.entries(DEFAULTS)) if (k !== 'theme' && k !== 'fleet') S[k] = v; store(); applySettings(); run(); window.frame(now); sheet.box.innerHTML = sheetBody(); return sheet.box.querySelector('[data-settings-reset]').focus({ preventScroll: true }); }
    if (t.closest('[data-settings-close]') || t.classList.contains('dim')) closeSettings();
    return;
  }
  if (t.closest('[data-settings]')) return openSettings();
  if (palette) {
    const drop = t.closest('[data-pdrop]'); if (drop) return paletteFilter(drop.dataset.pdrop, true);
    const addf = t.closest('[data-padd]'); if (addf) return paletteFilter(addf.dataset.padd, true);
    const row = t.closest('[data-go]');
    if (row) return choose(row.dataset.go);
    if (!t.closest('.cmdk')) closePalette();
    return;
  }
  if (t.closest('[data-palette]')) return openPalette();
  if (t.closest('[data-ctx-clear]')) return setContext(null);
  if (t.closest('[data-recorded]')) return openRecorded();
  const md = t.closest('button[data-mode]'); if (md) return setMode(md.dataset.mode);
  if (t.closest('[data-replay-play]')) return replayTogglePlay();
  if (t.closest('[data-replay-prev]')) { replayStopTimer(); return replayStep(-1); }
  if (t.closest('[data-replay-next]')) { replayStopTimer(); return replayStep(1); }
  if (t.closest('[data-replay-speed]')) { REPLAY_STATE.speed = REPLAY_STATE.speed === 1 ? 2 : 1; if (REPLAY_STATE.playing) { replayTogglePlay(); replayTogglePlay(); } else replayApplyStep(); return; }
  if (t.closest('[data-help]')) return openHelp();
  if (t.closest('[data-story]')) return startFinance();
  const fl = t.closest('[data-fleet]'); if (fl) return setFleet(+fl.dataset.fleet);
  if (modalClick(t, e)) return;
  if (t.closest('[data-close]')) return closeAll();
  if (t.closest('[data-back]')) return closeTop();
  if (t.classList.contains('veil')) return closeAll();
  const th = t.closest('[data-theme-set]'); if (th) return setTheme(th.dataset.themeSet);
  const ob = t.closest('[data-agent-open]'); if (ob) return openModal('agent:' + ob.dataset.agentOpen, ob);
  const o = t.closest('[data-open]');
  if (agentCard(o)) return agentClick(o, e);
  if (o) return openModal(o.dataset.open, o);
  const v = t.closest('[data-view]'); if (v) return go(v.dataset.view);
  if (pageClick(t, e)) return;
  if (!stack.length) clearSelection();
});
// Clicking the backdrop outside the 16:9 stage also closes.
document.body.addEventListener('click', e => { if (sheet) { if (e.target === document.body || e.target.classList.contains('bg')) closeSettings(); return; } if (palette) { if (e.target === document.body || e.target.classList.contains('bg')) closePalette(); return; } if (e.target === document.body || e.target.classList.contains('bg')) stack.length ? closeAll() : clearSelection(); });
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); closeSettings(true); return palette ? closePalette() : openPalette(); }
  if (sheet) { if (e.key === 'Escape') closeSettings(); return; }
  if (palette) return paletteKey(e);
  if (viewKey(e)) return;
  if (e.key === 'Escape') return stack.length ? closeTop() : clearSelection();
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-open]:not(button)')) {
    e.preventDefault();
    // On an agent's card Space selects (or clears) and Enter opens.
    if (e.key === ' ' && agentCard(e.target)) { const id = e.target.dataset.open.slice(6); return setContext(id === CTX ? null : id); }
    return openModal(e.target.dataset.open, e.target);
  }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('g[data-agent-open]')) { e.preventDefault(); return openModal('agent:' + e.target.dataset.agentOpen, e.target); }
  // With an agent selected and nothing else focused, Enter opens it.
  if (e.key === 'Enter' && CTX && !stack.length && view === 'overview' && !embedOn() && e.target === document.body) { e.preventDefault(); openModal('agent:' + CTX, page.querySelector(`.agentrow[data-id="${CSS.escape(CTX)}"]`)); }
});
stage.addEventListener('mouseover', e => {
  if (typeof M === 'undefined' || !M) return; // a hover can arrive before model.js has loaded
  const o = e.target.closest('#page [data-open^="agent:"]');
  if (!stack.length) raise(o ? o.dataset.open.slice(6) : picked);
});

/* A line lights up under the pointer or the keyboard, together with the label that opens the same card. */
/* The line itself is what lights up: its own colour, a little thicker, with a soft glow, while the others
   step back. The wide hit path that takes the pointer stays invisible. */
function hotLine(el) {
  const key = el?.closest?.('.lnhit,.linepill[data-open]')?.dataset.open || '';
  stage.querySelectorAll('.hot,.lnhit.hov,.linepill.hov').forEach(e => e.classList.remove('hot', 'hov'));
  stage.querySelectorAll('svg.hovering').forEach(e => e.classList.remove('hovering'));
  if (!key) return;
  const k = CSS.escape(key);
  stage.querySelectorAll(`.lnhit[data-open="${k}"],.linepill[data-open="${k}"]`).forEach(e => e.classList.add('hov'));
  stage.querySelectorAll(`[data-key="${k}"]`).forEach(e => { e.classList.add('hot'); e.closest('svg')?.classList.add('hovering'); });
}
stage.addEventListener('mouseover', e => hotLine(e.target));
stage.addEventListener('mouseleave', () => hotLine(null));
stage.addEventListener('focusin', e => hotLine(e.target));
stage.addEventListener('focusout', () => hotLine(null));

/* Wide windows get the 1920 px canvas, scaled. At 16:9 it is 1080 px tall; in a taller window the canvas grows
   downwards by --dy so the panels reach the bottom of the window, and in a window wider than 16:9 it grows
   sideways by --dx so they reach its right edge: the cards along the top share the extra width, as do the
   Agents, Topology and Events panels. Narrow ones (phones, and tablets either way up) get a scrolling page at full size: below
   1100 px the canvas would be scaled to under 58%, too small to read or to touch. */
function fit() {
  const slim = innerWidth < 1100, was = root.classList.contains('narrow'), grew = DY, wider = DX;
  const availableHeight = innerHeight - (typeof approvalToastReserved === 'function' ? approvalToastReserved() : 0);
  root.classList.toggle('narrow', slim);
  if (slim) {
    DY = DX = 0;
    root.style.setProperty('--vx', '0px'); root.style.setProperty('--vy', '0px'); root.style.setProperty('--dy', '0px'); root.style.setProperty('--dx', '0px');
    stage.style.transform = 'none'; stage.style.width = innerWidth + 'px'; stage.style.height = innerHeight + 'px';
  } else {
    const k = Math.min(innerWidth / 1920, availableHeight / 1080), H = Math.max(1080, Math.round(availableHeight / k)), W = Math.max(1920, Math.round(innerWidth / k));
    DY = H - 1080; DX = W - 1920;
    stage.style.width = W + 'px'; stage.style.height = H + 'px';
    root.style.setProperty('--dy', DY + 'px'); root.style.setProperty('--dx', DX + 'px');
    root.style.setProperty('--vx', Math.max(0, Math.ceil((innerWidth / k - W) / 2)) + 'px');
    root.style.setProperty('--vy', Math.max(0, Math.ceil((availableHeight / k - H) / 2)) + 'px');
    stage.style.transform = `translate(${Math.max(0, (innerWidth - W * k) / 2)}px,${Math.max(0, (availableHeight - H * k) / 2)}px) scale(${k})`;
  }
  // Widths measured by the virtual lists change between the two layouts.
  if (BY && was !== slim) { closeAll(); show(view); }
  // A taller or shorter canvas: the page is drawn again at its new height and an open card is centred again.
  else if (BY && !slim && (grew !== DY || wider !== DX)) { show(view); recentre(); }
  placeEmbed();
}
/* Open cards keep their place across the window: each is put back in the middle of the canvas it now has. */
function recentre() {
  const H = stage.offsetHeight, W = stage.offsetWidth;
  stack.forEach((rec, i) => {
    const box = rec.el.querySelector('.modal'); if (!box) return;
    rec.x = (W - box.offsetWidth) / 2; box.style.left = rec.x + 'px';
    if (box.style.maxHeight) box.style.maxHeight = H - (i ? 74 : 32) + 'px';
    rec.h = box.offsetHeight; rec.y = Math.max(i ? 58 : 16, (H - rec.h) / 2);
    box.style.top = rec.y + 'px';
    const back = rec.el.querySelector(':scope > [data-back]'); if (back) { back.style.top = rec.y - 42 + 'px'; back.style.left = rec.x + 'px'; }
  });
}
addEventListener('resize', fit);
// Decode the artwork once the page is up, so the first agent card opens without a stall and the first load is not slowed.
window.loadArt = () => window.art ||= ['finance', 'refund', 'analyst', 'guard', 'support'].flatMap(n => [`v5/agent-${n}.jpg`, `v5/agent-${n}-light.jpg`]).map(src => { const i = new Image(); i.src = src; i.decode().catch(() => {}); return i; });
const loop = ms => { t0 ??= ms - now * 1000; window.frame((ms - t0) / 1000); raf = requestAnimationFrame(loop); };
function run() { cancelAnimationFrame(raf); t0 = null; if (motion() !== 'off' && !manual) raf = requestAnimationFrame(loop); }
reduced.addEventListener('change', () => { applySettings(); run(); });

window.addEventListener('finance-topology', e => {
  leaveReplay();
  enterParty(5);
  if (view !== 'overview') show('overview');
  if (TG.grouped && !topoForced()) { TG.grouped = false; tgSave(); repaintTopo(); }
  document.querySelector('.topo')?.scrollIntoView({ block: 'start' });
});
function startFinance() {
  if (window.showFinance) return window.showFinance();
  window.addEventListener('finance-ready', () => window.showFinance(), { once: true });
}

stage.addEventListener('change', e => { const sel = e.target.closest('[data-replay-trace]'); if (!sel) return; replayStopTimer(); REPLAY_STATE.traceIdx = +sel.value || 0; REPLAY_STATE.step = 0; replayApplyStep(); });

/* Show the full policy list on hover or keyboard focus; tapping opens the gateway's policy list. */
for (const type of ['mouseover', 'focusin']) stage.addEventListener(type, e => {
  const p = e.target.closest?.('#topo .gwpolicy');
  stage.querySelectorAll('#topo .gwpoltip').forEach(t => t.classList.toggle('show', !!p && t.dataset.gwpoltip === p.dataset.gwpolicy));
});
for (const type of ['mouseleave', 'focusout']) stage.addEventListener(type, () => {
  stage.querySelectorAll('#topo .gwpoltip').forEach(t => t.classList.remove('show'));
});
