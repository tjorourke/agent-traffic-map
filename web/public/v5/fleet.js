/* Scale: virtualised Agents and Events panels, grouped topology for large fleets, and the fleet size control. */
const AG = { q: '', sel: [], f: new Set(), sort: 'active', group: null, shut: null };
const AG_STATES = ['running', 'suspended', 'idle'];
function agentFilterMeta(a) {
  const R = (typeof BY !== 'undefined' && BY?.agent?.get(a.id)) || [];
  const live = typeof isLive === 'function' && isLive();
  let cred = 'unknown';
  if ((a.credentialResolutions || 0) > 0 || R.some(r => r.cred === 'injected')) cred = 'injected';
  else if (R.some(r => r.cred === 'none') || (a.identity?.llmAuth === 'direct')) cred = 'none';
  else if (!live && R.length) cred = R.every(r => r.bypass) ? 'none' : 'injected';
  const tools = R.some(r => r.kind === 'mcp' && r.calls > 0) ? 'yes' : 'no';
  const egressAllowed = R.some(r => r.kind === 'egress' && !r.denied) || (!live && R.some(r => !r.denied && !r.bypass));
  const egressDenied = R.some(r => (r.kind === 'egress' && !!r.denied) || r.denied?.at === 'egress');
  return { cred, tools, egressAllowed, egressDenied };
}
const AG_FILTERS = [
  ['running', 'Running', a => a.running],
  ['suspended', 'Suspended', a => agentState(a)[0] === 'Suspended'],
  ['idle', 'Idle', a => agentState(a)[0] === 'Idle'],
  ['denied', 'Denied', a => a.denied > 0],
  ['bypass', 'Bypass', a => a.bypass > 0],
  ['cred-inj', 'Cred injected', a => agentFilterMeta(a).cred === 'injected'],
  ['cred-none', 'Not injected', a => agentFilterMeta(a).cred === 'none'],
  ['cred-unk', 'Cred unknown', a => agentFilterMeta(a).cred === 'unknown'],
  ['tools-yes', 'Used tools', a => agentFilterMeta(a).tools === 'yes'],
  ['tools-no', 'No tool calls', a => agentFilterMeta(a).tools === 'no'],
  ['egress-ok', 'Egress allowed', a => agentFilterMeta(a).egressAllowed],
  ['egress-den', 'Egress denied', a => agentFilterMeta(a).egressDenied],
];
function agfLoadURL() {
  const raw = new URLSearchParams(location.search).get('agf') || '';
  const valid = new Set(AG_FILTERS.map(f => f[0]));
  for (const k of raw.split(',').filter(Boolean)) if (valid.has(k)) AG.f.add(k);
}
function agfSaveURL() {
  const u = new URL(location.href);
  if (AG.f.size) u.searchParams.set('agf', [...AG.f].join(',')); else u.searchParams.delete('agf');
  if (u.href !== location.href) history.replaceState(null, '', u.pathname + u.search + u.hash);
}
agfLoadURL();
function applyTopoFilterFade() {
  const svg = document.getElementById('topo'); if (!svg) return;
  const active = AG.f.size > 0 || !!AG.q.trim() || AG.sel.length > 0;
  const okIds = new Set(agMatches.map(a => a.id));
  svg.querySelectorAll('[data-a]').forEach(el => el.classList.toggle('faded', active && !okIds.has(el.dataset.a)));
  svg.querySelectorAll('g[data-open^="agent:"]').forEach(el => {
    const id = el.dataset.open.slice(6);
    el.classList.toggle('faded', active && !okIds.has(id));
  });
}
const AG_SORTS = [['active', 'Most active', (a, b) => b.calls - a.calls], ['denied', 'Most denied', (a, b) => b.denied - a.denied || b.calls - a.calls], ['name', 'Name', (a, b) => a.id.localeCompare(b.id)]];
const ROW = 104, HEAD = 46, HEADD = 60;
/* The list is how the filter is changed, so its rows keep each agent's own totals while one is filtered to. */
const listed = a => a.all ? { ...a, ...a.all, running: a.running } : a;
const counted = () => CTX ? AGENTS.filter(a => a.id === CTX) : AGENTS;
/* Every agent is listed, running or not, so the header gives both figures. */
const liveCount = () => `${plural(realAgents().length, 'agent')} · ${fmtN(realAgents().filter(a => a.running).length)} running`;
const grouped = () => AG.group ?? true;
let agItems = [], agTotal = 0, agMatches = [];

function namespaceStats(list) {
  const m = new Map();
  for (const a of list) {
    let g = m.get(a.namespace);
    if (!g) m.set(a.namespace, g = { ns: a.namespace, agents: [], running: 0, denied: 0, deniedAgents: 0, calls: 0 });
    g.agents.push(a); g.calls += a.calls; g.denied += a.denied; if (a.denied) g.deniedAgents++; if (a.running) g.running++;
  }
  return [...m.values()].sort((a, b) => b.calls - a.calls || a.ns.localeCompare(b.ns));
}
function matchAgents() {
  const fs = AG_FILTERS.filter(f => AG.f.has(f[0]));
  return AGENTS.map(listed).filter(a => taMatch(a, AG) && fs.every(f => f[2](a))).sort(AG_SORTS.find(x => x[0] === AG.sort)[2]);
}
function buildAgItems() {
  agMatches = matchAgents();
  agItems = []; let y = 0;
  const add = (o, h) => { agItems.push({ ...o, y, h }); y += h; };
  if (!grouped()) agMatches.forEach(a => add({ a }, ROW));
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
const rowSpark = (a, t) => { if (isLive()) { const max = Math.max(1, ...a.series); return a.series.map((v, i) => `${(i * 150 / (a.series.length - 1)).toFixed(1)},${(21 - v / max * 19).toFixed(1)}`).join(' '); } const n = 16, seed = window.hashOf(a.id) % 97; return Array.from({ length: n }, (_, i) => `${(i * 150 / (n - 1)).toFixed(1)},${(22 - wave(i + Math.floor(t * 1.6) - (t * 1.6 % 1), seed) * 19).toFixed(1)}`).join(' '); };
/* A card at full contrast whatever the agent is doing: its state is a badge, never a fade. */
const agentRow = (a, y) => `<div class="agentrow${picked?.includes(a.id) ? ' picked' : ''}${a.id === CTX ? ' ctx' : ''}" data-id="${a.id}" data-open="agent:${a.id}" tabindex="0" role="button" aria-label="${a.id}, ${agentState(a)[0]}" style="--c:${a.c};top:${y + 3}px;height:${ROW - 6}px">
  <div class="row" style="gap:7px">${dot(a.c, a.running)}<b class="nm">${a.name}</b><span class="row" style="margin-left:auto;gap:6px;flex:none">${stateBadge(a)}${a.id === CTX ? openBtn(a.id) : ''}</span></div>
  <div class="sub row" style="gap:6px"><span class="rt" title="${esc(RUNTIME[a.id] + ' · ' + a.namespace)}">${RUNTIME[a.id]} · ${a.namespace}</span>${typeof kagentLink === 'function' ? kagentLink(a, 'kagent') : ''}</div>
  <div class="sub row" style="gap:5px">${hostChip(a.id)}${a.denied ? `<span class="badge fixbadge" data-flag="denied" data-fixit="agent:${a.id}" role="button" tabindex="0" title="Fix it: see why and what to change" style="--b:var(--red);margin-left:auto;flex:none">${fmtN(a.denied)} denied</span>` : ''}${a.bypass ? `<span class="badge fixbadge" data-flag="bypass" data-fixit="agent:${a.id}" role="button" tabindex="0" title="Fix it: see why and what to change" style="--b:var(--amber);flex:none${a.denied ? '' : ';margin-left:auto'}">bypass</span>` : ''}</div>
  <div class="row sp" style="margin-left:16px;align-items:flex-end"><svg class="sp" data-a="${a.id}" width="150" height="22"><polyline fill="none" style="stroke:${a.c}" stroke-width="1.6" points="${rowSpark(a, now)}"/></svg><span style="white-space:nowrap"><b style="font-size:15px">${fmtN(a.calls)}</b> <span class="sub2">${a.calls === 1 ? 'request' : 'requests'}</span></span></div></div>`;
const groupRow = ({ g, shut, y, h }) => `<button class="grouprow" data-group="${g.ns}" aria-expanded="${!shut}" style="top:${y}px;height:${h}px">
  <span class="row sp"><b><i class="tw" aria-hidden="true">${shut ? '▸' : '▾'}</i> ${g.ns}</b><b class="gcount">${plural(g.agents.length, 'agent')}</b></span>
  <span class="gsub">${fmtN(g.running)} running · ${fmtN(g.agents.length - g.running)} not running</span>${g.denied ? `<span style="color:var(--red)">${denied(g.denied)} from ${plural(g.deniedAgents, 'agent')}</span>` : ''}</button>`;
/* Only the rows in view (and a few either side) exist in the page. */
function windowed(box, items, total, draw, force) {
  const pad = box.firstElementChild, top = box.scrollTop, h = box.clientHeight || 600;
  let lo = 0, hi = items.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (items[m].y + items[m].h < top - 160) lo = m + 1; else hi = m; }
  let end = lo; while (end < items.length && items[end].y < top + h + 160) end++;
  const key = lo + ':' + end;
  if (!force && pad.dataset.win === key) return;
  pad.dataset.win = key; pad.style.height = total + 'px';
  pad.innerHTML = items.slice(lo, end).map(draw).join('');
}
function paintAgentRows(force) {
  const box = document.querySelector('.vl[data-vl=agents]'); if (!box) return;
  const had = box.contains(document.activeElement) ? document.activeElement.dataset.open || null : null;
  windowed(box, agItems, agTotal, it => it.g ? groupRow(it) : agentRow(it.a, it.y), force);
  if (!agItems.length) box.firstElementChild.innerHTML = '<div class="empty" style="margin-top:12px">No agents match</div>';
  if (had) box.querySelector(`[data-open="${had}"]`)?.focus({ preventScroll: true });
}
/* The whole panel body: counts, pills and list. */
function paintAgents(reset) {
  const el = document.querySelector('.agents'); if (!el) return;
  buildAgItems();
  el.querySelector('.livecount').textContent = liveCount();
  el.querySelector('.agpills').innerHTML = AG_FILTERS.map(([k, n, f]) => `<button data-agf="${k}" class="${AG.f.has(k) ? 'on' : ''}" aria-pressed="${AG.f.has(k)}" title="${n}: ${fmtN(counted().filter(f).length)}">${n}<b>${fmtN(counted().filter(f).length)}</b></button>`).join('') + (AG.f.size || AG.q || AG.sel.length ? '<button type="button" data-agf-clear class="agclear" title="Clear all agent filters">Clear all</button>' : '');
  el.querySelector('.agmatch').textContent = AG.q || AG.f.size || AG.sel.length ? `${plural(agMatches.length, 'match').replace('matchs', 'matches')}` : '';
  const ta = el.querySelector('[data-ta]'); if (ta && document.activeElement !== ta.querySelector('input')) taPaint(ta);
  const g = el.querySelector('[data-aggroup]'); g.classList.toggle('on', grouped()); g.setAttribute('aria-pressed', grouped());
  const box = el.querySelector('.vl');
  if (reset) box.scrollTop = 0;
  paintAgentRows(true);
  applyTopoFilterFade();
}
function agentsPanel() {
  return `<div class="abs glass agents" style="left:32px;top:332px;width:calc(300px + var(--dx,0px) * .18);height:calc(724px + var(--dy,0px));padding:14px 16px 10px">
  <div class="row sp"><h2 class="row">${ic('bot')}Agents</h2><span class="faint livecount"></span></div>
  ${(taBind('agpanel', AG, () => { paintAgents(true); repaintTopo(); window.onAgFilter?.(); }), taHtml('agpanel', 'Find an agent or namespace', 'agsearch'))}
  <div class="agpills" role="group" aria-label="Filter agents"></div>
  <div class="row sp agtools"><label class="faint">Sort <select data-agsort>${AG_SORTS.map(([k, n]) => `<option value="${k}"${AG.sort === k ? ' selected' : ''}>${n}</option>`).join('')}</select></label><span class="faint agmatch" aria-live="polite"></span><button class="pill" data-aggroup>By namespace</button></div>
  <div class="vl" data-vl="agents"><div class="vlpad"></div></div></div>`;
}

/* ---------- events ---------- */
const EVH = 77;
function eventsPanel() {
  return `<div class="abs glass events" style="left:calc(1560px + var(--dx,0px) * .75);top:332px;width:calc(328px + var(--dx,0px) * .25);height:calc(724px + var(--dy,0px));padding:14px 16px 8px">
  <div class="row sp"><h2 class="row">${ic('pulse')}Events</h2><span class="faint">${isLive() && M.eventTotal > EVENTS.length ? `newest ${EVENTS.length} of ${fmtN(M.eventTotal)}` : `${fmtN(EVENTS.length)} · newest first`}</span></div>
  ${EVENTS.length ? '' : `<div class="empty" style="margin-top:12px">No events ${CTX ? 'for ' + esc(ctxName()) + ' ' : ''}in the ${M.span}</div>`}
  <div id="evlist" class="vl" data-vl="events"></div></div>`;
}
function paintEvents(force) {
  const box = document.getElementById('evlist'); if (!box) return;
  if (force || !box.firstElementChild?.classList.contains('vlpad')) box.innerHTML = '<div class="vlpad"></div>';
  const top = box.scrollTop, lo = Math.max(0, Math.floor(top / EVH) - 2), end = Math.min(EVENTS.length, Math.ceil((top + (box.clientHeight || 660)) / EVH) + 2), pad = box.firstElementChild;
  if (!force && pad.dataset.win === lo + ':' + end) return;
  pad.dataset.win = lo + ':' + end; pad.style.height = EVENTS.length * EVH + 'px';
  pad.innerHTML = `<div style="position:absolute;left:8px;right:8px;top:${lo * EVH}px">${EVENTS.slice(lo, end).map((e, i) => eventRow(e, lo + i)).join('')}</div>`;
}

/* ---------- topology, grouped by namespace ---------- */
let lodPathsData = [], lodGroups = [], lodIds = [];
const LOD_MAX = 30, NSN = 11;
function lodNamespaces() {
  const all = namespaceStats(AGENTS);
  if (all.length <= NSN + 1) return all;
  const rest = all.slice(NSN);
  return all.slice(0, NSN).concat({ ns: `${rest.length} others`, more: true, agents: rest.flatMap(g => g.agents), running: rest.reduce((n, g) => n + g.running, 0), denied: rest.reduce((n, g) => n + g.denied, 0), deniedAgents: rest.reduce((n, g) => n + g.deniedAgents, 0), calls: rest.reduce((n, g) => n + g.calls, 0) });
}
/* Where each namespace box sits, and the agents of the open ones under it. Closed, the boxes spread down the
   column as before. With one open the column is as long as it needs and the canvas scrolls. */
const LOD_OPEN = 40;
let lodY = [], lodOpenSet = new Set(), lodPlanNow = null;
const nsY = i => lodY[i] ?? 86;
const lodIsOpen = g => !g.more && TG.open.has(g.ns);
function lodPlan() {
  lodGroups = lodNamespaces();
  const any = lodGroups.some(lodIsOpen), ay = {}, agents = [], more = [];
  lodY = [];
  if (!any) lodGroups.forEach((_, i) => { lodY[i] = 86 + i * Math.min(92, (528 + TOPO.GROW) / Math.max(1, lodGroups.length - 1)); });
  let y = 96, end = 0;
  if (any) lodGroups.forEach((g, i) => {
    lodY[i] = y; y += 32;
    if (lodIsOpen(g)) {
      const list = [...g.agents].sort((a, b) => b.calls - a.calls || a.id.localeCompare(b.id)).slice(0, LOD_OPEN);
      list.forEach(a => { ay[a.id] = y; agents.push(a); y += 20; });
      if (g.agents.length > list.length) { more.push({ y, n: g.agents.length - list.length }); y += 18; }
      y += 4;
    }
    y += 22;
  });
  end = any ? y - 30 : (lodY[lodY.length - 1] || 86) + 20;
  lodOpenSet = new Set(agents.map(a => a.id));
  return lodPlanNow = { ay, agents, more, end, allOpen: lodGroups.filter(g => !g.more).every(lodIsOpen) };
}
function lodNodes() {
  return lodGroups.map((g, i) => {
    const y = nsY(i), n = g.agents.length, dn = g.deniedAgents, run = Math.max(0, g.running - g.agents.filter(a => a.running && a.denied).length), W = 184;
    const seg = [[run, 'var(--accent)'], [dn, 'var(--red)'], [n - run - dn, 'var(--faint)']];
    let x = 28;
    const isOpen = lodIsOpen(g), issues = typeof nsIssueCount === 'function' ? nsIssueCount(g.ns) : 0;
    return `<g class="nsnode${isOpen ? ' open' : ''}" data-ns="${g.ns}" tabindex="0" role="button" aria-expanded="${isOpen}" aria-label="${g.ns}: ${n} agents. ${g.more ? 'Select' : isOpen ? 'Collapse' : 'Expand'}"><rect x="18" y="${y - 20}" width="204" height="40" rx="10" style="fill:var(--glass2);stroke:var(--hair)"/>
      ${g.more ? '' : `<text class="chev" x="27" y="${y - 3.5}" font-size="11" style="fill:var(--muted)">${isOpen ? '▾' : '▸'}</text>`}
      <text x="${g.more ? 28 : 40}" y="${y - 4}" font-size="12" font-weight="600" style="fill:var(--ink)">${g.ns.length > 17 ? g.ns.slice(0, 16) + '…' : g.ns}<title>${g.ns}</title></text>${issues ? `<g class="nsfix" data-fixit="ns:${esc(g.ns)}" tabindex="0" role="button" aria-label="${issues} issues in ${g.ns}. Open Fix it"><rect x="226" y="${y - 9}" width="38" height="18" rx="9"/><text x="245" y="${y + 4}" text-anchor="middle" font-size="10.5" font-weight="700">! ${issues}</text></g>` : ''}<text class="count" x="212" y="${y - 4}" font-size="11" text-anchor="end" style="fill:var(--muted)">${fmtN(n)} ${n === 1 ? 'agent' : 'agents'}</text>
      ${seg.map(([v, c]) => { const w = v / n * W, r = `<rect x="${x.toFixed(1)}" y="${y + 6}" width="${w.toFixed(1)}" height="7" rx="2" style="fill:${c};opacity:${c === 'var(--faint)' ? .35 : .9}"/>`; x += w; return r; }).join('')}</g>`;
  }).join('');
}
const LANE = {}, DEST_Y = {};
const bezier = (x0, y0, x1, y1) => { const m = (x0 + x1) / 2; return `C${m},${y0} ${m},${y1} ${x1},${y1}`; };
let lodLayout = null;
/* Trunks: one per namespace into agentgateway, then one per destination onwards. */
function lodTrunks() {
  if (!lodPlanNow) lodPlan();
  lodLayout = topoLayout();
  const shut = r => !lodOpenSet.has(r.agent), shutGroup = g => !lodIsOpen(g);
  for (const d of Object.keys(DEST)) { const o = lodLayout.spot(d); if (o) { LANE[d] = lodLayout.lane(d); DEST_Y[d] = o.y; } }
  const drawn = lodLayout.list.filter(o => o.id !== 'more').map(o => o.id);
  const out = [], maxNs = Math.max(1, ...lodGroups.map(g => g.calls)), maxD = Math.max(1, ...drawn.map(d => callsOf(routesTo(d))));
  const width = (n, max) => 1.2 + Math.sqrt(n / max) * 7;
  const L = lodLayout, atGw = r => r.denied && r.denied.at !== 'egress';
  const nsRoutes = (g, gw) => { const ids = new Set(g.agents.map(a => a.id)); return ROUTES.filter(r => ids.has(r.agent) && !offGw(r) && (!gw || gwOf(r) === gw)); };
  if (!L.many) lodGroups.forEach((g, i) => shutGroup(g) && out.push({ R: nsRoutes(g), p: `M222,${nsY(i)}${bezier(222, nsY(i), TOPO.G1[0], (L.boxes[0].lane0 + (lodGroups.length > 1 ? i * (L.boxes[0].lane1 - L.boxes[0].lane0) / (lodGroups.length - 1) : 0)))}`, c: 'var(--accent)', w: width(g.calls, maxNs), n: g.calls, kind: 'ns', key: pathsKey('ns', g.ns), label: `Paths from ${g.ns}, ${reqs(g.calls)}. Open` }));
  // Several gateways: a namespace's trunk forks, one branch into each gateway its agents used.
  else lodGroups.forEach((g, i) => { if (!shutGroup(g)) return; const ids = new Set(g.agents.map(a => a.id)); L.boxes.forEach(b => {
    const n = callsOf(ROUTES.filter(r => ids.has(r.agent) && !offGw(r) && gwOf(r) === b.id)); if (!n) return;
    const y = b.lane0 + (lodGroups.length > 1 ? i * (b.lane1 - b.lane0) / (lodGroups.length - 1) : 0);
    out.push({ R: nsRoutes(g, b.id), p: `M222,${nsY(i)}${bezier(222, nsY(i), TOPO.G1[0], y)}`, c: 'var(--accent)', w: width(n, maxNs), n, kind: 'ns', gw: b.id, key: pathsKey('ns', g.ns), label: `Paths from ${g.ns}, ${reqs(n)}. Open` });
  }); });
  for (const d of drawn) for (const b of L.many ? L.boxes : [{ id: '' }]) {
    const R = routesTo(d).filter(r => shut(r) && !offGw(r) && !atGw(r) && (!b.id || gwOf(r) === b.id)), n = callsOf(R); if (!n) continue;
    const ly = b.id ? L.lane(d, b.id) : LANE[d], y = DEST_Y[d], [g0, g1] = TOPO.G1;
    out.push({ R, p: `M${g0},${ly}L${g1},${ly}${bezier(g1, ly, 978, y)}`, c: 'var(--accent)', w: width(n, maxD), n, kind: 'dest', gw: b.id, key: pathsKey('to', d), label: `Paths to ${destName(d)}, ${reqs(n)}. Open` });
  }
  // Direct egress: one trunk per destination, over the top. A blocked one stops at its cross.
  for (const d of drawn) {
    if (DEST[d].type !== 'egress') continue;
    const R = routesTo(d).filter(r => isEgress(r) && shut(r)), n = callsOf(R), den = R.length && R.every(r => r.denied); if (!n) continue;
    const { p, end } = routePath(L, R[0], 80, 0, den);
    out.push({ R, p: p.replace(`M${TOPO.AX},`, 'M222,'), c: den ? 'var(--red)' : 'var(--muted)', w: den ? 2 : 1.2, n, kind: 'egress', dash: true, end, key: keyFor(R, 'egress'), label: `Egress to ${destName(d)}, ${den ? 'blocked by atenet-egress' : 'allowed'}, ${reqs(n)}. Open` });
  }
  const byp = ROUTES.filter(r => r.bypass && shut(r)), o = byp.length && lodLayout.spot(byp[0].to);
  if (o) out.push({ R: byp, p: `M222,80 C290,80 262,44 372,44 L884,44 C940,44 930,${o.y - 14} 978,${o.y - 14}`, c: 'var(--amber)', w: 2, n: callsOf(byp), kind: 'bypass', dash: true, key: keyFor(byp, 'direct'), label: `Gateway bypass, ${reqs(callsOf(byp))}. Open` });
  // Live draws the trunks with a request in the last seconds; the others are history, when that is asked for.
  if (liveLines()) { for (const o of out) o.hist = !o.R.some(recent); return HIST ? out : out.filter(o => !o.hist); }
  return out;
}
const lodTrunksLive = () => lodTrunks().filter(o => !o.hist).length;
function lodPaths() {
  lodPathsData = lodTrunks();
  const showHist = !liveLines() || HIST;
  return lodPathsData.map((o, i) => `<path class="trunk ${o.kind}${o.hist ? ' hist' : ''}" id="tr${i}" data-key="${o.key}" d="${o.p}" fill="none" style="stroke:${o.c};color:${o.c};--w:${o.w.toFixed(1)}px;pointer-events:none" stroke-width="${o.w.toFixed(1)}" stroke-linecap="round" ${o.dash ? 'stroke-dasharray="7 5"' : ''}/>`).join('')
    + lodPathsData.map(o => hitLine(o.key, o.p, o.c, o.label, 'offgw')).join('')
    + '<g id="lodsel" style="pointer-events:none"></g>'
    + lodPathsData.map((o, i) => o.hist ? '' : Array.from({ length: o.kind === 'ns' ? 2 : 4 }, (_, k) => `<circle class="lodpk" id="lp${i}_${k}" r="3" style="fill:${o.c};pointer-events:none"/>`).join('')).join('')
    + lodPathsData.filter(o => o.end).map(o => `<path class="end${o.hist ? ' hist' : ''}" d="M${o.end[0] - 4.5},${o.end[1] - 4.5}l9,9m0,-9l-9,9" style="stroke:var(--red)" stroke-width="2.4" stroke-linecap="round"/>`).join('')
    + (!showHist ? [] : lodLayout.list.filter(o => o.id !== 'more')).map(o => lodLayout.boxes.filter(b => sum(r => r.denied && r.to === o.id && r.denied.at === b.id && !offGw(r))).map(b => `<path class="end${liveLines() ? ' hist' : ''}" data-at="${b.id}" d="M${TOPO.G1[1] - 24.5},${lodLayout.lane(o.id, b.id) - 4.5}l9,9m0,-9l-9,9" style="stroke:var(--red)" stroke-width="2.4" stroke-linecap="round"/>`).join('')).join('');
}
/* Dots follow points sampled once, so a frame costs a few dozen attribute writes at any fleet size. */
let lodPts = [];
/* Sampled again whenever the trunks move (the Exploded view moves them). */
function lodSample() {
  lodPts = lodPathsData.map((_, i) => { const el = document.getElementById('tr' + i); if (!el) return { len: 1, p: [], dots: [] }; const len = el.getTotalLength(); return { len, p: Array.from({ length: 101 }, (_, k) => el.getPointAtLength(len * k / 100)), dots: [...document.querySelectorAll(`[id^="lp${i}_"]`)] }; });
}
const lodTick = t => lodPts.forEach((o, i) => o.p.length && o.dots.forEach((d, k) => {
  const u = ((t * (110 / o.len) + k / o.dots.length + i * .173) % 1) * 100, a = o.p[Math.floor(u)], b = o.p[Math.min(100, Math.floor(u) + 1)], f = u % 1;
  d.setAttribute('cx', a.x + (b.x - a.x) * f); d.setAttribute('cy', a.y + (b.y - a.y) * f);
}));
function mountLOD() {
  lodSample();
  lodRaise(asList(picked));
}
/* Draw the Topology again in place: the filter, the grouping or an open namespace changed. The rest of the
   page, and whatever is being typed, stays as it is. */
function repaintTopo() {
  const el = page.querySelector('.topo'); if (!el || view !== 'overview') return;
  const top = el.querySelector('.toposcroll')?.scrollTop || 0, had = document.activeElement?.closest?.('.topo') ? ['data-ns', 'data-topogroup', 'data-topoexpand', 'data-history'].map(a => document.activeElement.hasAttribute(a) && `.topo [${a}="${CSS.escape(document.activeElement.getAttribute(a))}"]`).find(Boolean) : '';
  TOPO_PARTIAL = true;
  let html; try { html = topology(); } finally { TOPO_PARTIAL = false; }
  el.outerHTML = html;
  lodPts = [];
  if (lodOn()) mountLOD();
  tzMount();
  if (!lodOn()) raise(picked);
  const sc = page.querySelector('.toposcroll'); if (sc) sc.scrollTop = top;
  if (had) page.querySelector(had)?.focus({ preventScroll: true });
  window.frame?.(now);
}
function setTopoGrouped(on) { if (topoForced() && !on) return; TG.grouped = on; tgSave(); repaintTopo(); }
function toggleNamespace(ns) { TG.open.has(ns) ? TG.open.delete(ns) : TG.open.add(ns); tgSave(); repaintTopo(); }
function expandAll(on) { TG.open = new Set(on ? lodGroups.filter(g => !g.more).map(g => g.ns) : []); tgSave(); repaintTopo(); }
/* One line per destination for each selected agent. */
function lodRaise(ids) {
  const g = document.getElementById('lodsel'); if (!g) return;
  const list = (ids.length ? ids : AG.q.trim() || AG.sel.length ? agMatches.map(a => a.id) : []).filter(id => A[id]);
  // An agent of an open namespace already has its own lines: they are lit, not drawn again.
  const lit = new Set(list.filter(id => lodOpenSet.has(id)));
  lodIds = list.filter(id => !lit.has(id)).slice(0, LOD_MAX);
  const svg = document.getElementById('topo');
  svg.classList.toggle('sel', !!list.length);
  svg.querySelectorAll('.ln[data-a]:not(#lodsel *), .pk[data-a], .ingroup').forEach(e => e.classList.toggle('hi', lit.has(e.dataset.a || e.dataset.open?.slice(6))));
  const note = document.getElementById('lodnote');
  if (note) note.textContent = list.length ? `showing ${fmtN(lodIds.length + lit.size)} of ${fmtN(list.length)} selected agents` : `${plural(lodGroups.length, 'namespace')} · open one to see its agents`;
  // Drawn again only when the selection changed: a hover must not replace a line between press and release.
  const sig = lodIds.join('|'); if (g.dataset.sig === sig) return;
  g.dataset.sig = sig;
  g.innerHTML = lodIds.map((id, k) => {
    const a = A[id], i = Math.max(0, lodGroups.findIndex(x => x.ns === a.namespace || (x.more && x.agents.some(y => y.id === id)))), y0 = nsY(i), off = (k % 9 - 4) * 2;
    return [...new Set(routesOf(id).map(r => r.to))].map(d => {
      const r = routesOf(id).filter(x => x.to === d), old = liveLines() && !r.some(recent);
      if (old && !HIST) return '';
      const hi = old ? 'ln hi hist' : 'ln hi';
      const den = r.every(x => x.denied) && r[0].denied, ly = lodLayout.lane(d, den && den.at !== 'egress' ? den.at : gwOf(r.find(x => !offGw(x)) || r[0])), [g0, g1] = TOPO.G1;
      if (r.every(isEgress)) { const o = routePath(lodLayout, r[0], y0, 0, !!den), ep = o.p.replace(`M${TOPO.AX},`, 'M222,'), ec = den ? 'var(--red)' : 'var(--muted)'; return `<path class="${hi}" data-a="${id}" data-key="${edgeKey(id, d, true)}" d="${ep}" fill="none" style="stroke:${ec};color:${ec};--w:1.8px" stroke-width="1.8" stroke-dasharray="7 5"/>${hitLine(edgeKey(id, d, true), ep, ec, edgeLabel(id, d, true, callsOf(r)), 'offgw')}`; }
      if (r.every(x => x.bypass)) return `<path class="${hi}" data-a="${id}" data-key="${edgeKey(id, d, true)}" d="M222,${y0} C290,${y0} 262,44 372,44 L884,44 C940,44 930,${DEST_Y[d] - 14} 978,${DEST_Y[d] - 14}" fill="none" style="stroke:var(--amber);color:var(--amber);--w:1.8px" stroke-width="1.8" stroke-dasharray="7 5"/>${hitLine(edgeKey(id, d, true), `M222,${y0} C290,${y0} 262,44 372,44 L884,44 C940,44 930,${DEST_Y[d] - 14} 978,${DEST_Y[d] - 14}`, 'var(--amber)', edgeLabel(id, d, true, callsOf(r)), 'offgw')}`;
      let p = `M222,${y0}${bezier(222, y0, g0, ly)}`;
      p += den && den.at !== 'egress' ? `L${g1 - 26},${ly}` : `L${g1},${ly}${bezier(g1, ly, 978, DEST_Y[d])}`;
      return `<path class="${hi}" data-a="${id}" data-key="${edgeKey(id, d, false)}" d="${p}" fill="none" style="stroke:${a.c};color:${a.c};--w:1.8px" stroke-width="1.8"/>${hitLine(edgeKey(id, d, false), p, a.c, edgeLabel(id, d, false, callsOf(r.filter(x => !x.bypass))), 'offgw')}${den && den.at !== 'egress' ? `<path d="M${g1 - 26},${ly - 4}l8,8m0,-8l-8,8" style="stroke:var(--red)" stroke-width="2" fill="none"/>` : ''}`;
    }).join('');
  }).join('');
  if (typeof TD !== 'undefined') TD.refresh();
}
function paintTopoLOD() {
  if (lodPlanNow && lodPlanNow.agents.length) return; // open namespaces keep their place until the next full draw
  lodPlan();
  const g = document.getElementById('lodnodes'); if (g) g.innerHTML = lodNodes();
}

/* ---------- page wiring ---------- */
function mountPage() {
  if (view === 'advisor') return mountAdvisor();
  if (view === 'approvals') return typeof mountApprovalsPage === 'function' ? mountApprovalsPage() : undefined;
  const agents = page.querySelector('.agents'), box = agents.querySelector('.vl'), ev = document.getElementById('evlist');
  box.addEventListener('scroll', () => paintAgentRows());
  ev.addEventListener('scroll', () => paintEvents());
  taPaint(agents.querySelector('[data-ta]'));
  agents.querySelector('[data-agsort]').addEventListener('change', e => { AG.sort = e.target.value; paintAgents(true); });
  paintAgents(); paintEvents(true);
  anim.push(t => { if (lodPts.length) lodTick(t); });
  lodPts = [];
  if (lodOn()) mountLOD();
  tzMount();
  // Only the rows on screen animate.
  let last = -1;
  if (!isLive()) anim.push(t => { const f = Math.floor(t * 12); if (f === last) return; last = f; box.querySelectorAll('svg.sp').forEach(s => s.firstElementChild.setAttribute('points', rowSpark(A[s.dataset.a], t))); });
  const card = page.querySelector('.poolcard');
  card.addEventListener('mouseover', e => { const c = e.target.closest('[data-lit]'); if (c && !stack.length) raise(hostedAgents(c.dataset.lit)); });
  card.addEventListener('mouseout', e => { if (e.target.closest('[data-lit]') && !stack.length) raise(picked); });
}
/* A namespace box opens in place to show its agents. The box that stands for the rest ("N others") selects them. */
function pickNamespace(ns) {
  const g = lodGroups.find(x => x.ns === ns); if (!g) return;
  if (g.more) return pick(g.agents.map(a => a.id), `Namespace ${ns}`);
  toggleNamespace(ns);
}
function pageClick(t) {
  if (view === 'advisor') return advisorClick(t);
  const f = t.closest('[data-agf]');
  if (t.closest('[data-agf-clear]')) { AG.f.clear(); AG.q = ''; AG.sel = []; agfSaveURL(); paintAgents(true); return true; }
  if (f) { const k = f.dataset.agf; AG.f.has(k) ? AG.f.delete(k) : AG.f.add(k); if (AG_STATES.includes(k) && AG.f.has(k)) AG_STATES.filter(x => x !== k).forEach(x => AG.f.delete(x)); agfSaveURL(); paintAgents(true); return true; }
  if (t.closest('[data-aggroup]')) { AG.group = !grouped(); paintAgents(true); return true; }
  const gr = t.closest('[data-group]');
  if (gr) { const k = gr.dataset.group; AG.shut.has(k) ? AG.shut.delete(k) : AG.shut.add(k); paintAgents(); document.querySelector(`[data-group="${k}"]`)?.focus({ preventScroll: true }); return true; }
  const r = t.closest('[data-range]');
  if (r && isLive()) { dataRange = r.dataset.range; page.querySelectorAll('[data-range]').forEach(b => b.classList.toggle('on', b === r)); loadLive(true); return true; }
  if (r) { range = r.dataset.range; page.querySelectorAll('[data-range]').forEach(b => { const on = b.dataset.range === range; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }); page.querySelector('.poolcard').innerHTML = poolCardBody(); return true; }
  if (t.closest('[data-history]')) { setHistory(!HIST); return true; }
  const tg = t.closest('[data-topogroup]'); if (tg) { setTopoGrouped(tg.dataset.topogroup === 'ns'); return true; }
  const te = t.closest('[data-topoexpand]'); if (te) { expandAll(te.dataset.topoexpand === 'all'); return true; }
  const ns = t.closest('[data-ns]'); if (ns) { pickNamespace(ns.dataset.ns); return true; }
  if (t.closest('[data-unlit]')) { pick(null); return true; }
  // Clicking inside a list or a control must not clear the selection.
  return !!t.closest('.agents,.events,input,select,.pnote,.xpbar,.topoctl');
}
function modalClick(t) {
  const up = t.closest('[data-resume]'), down = t.closest('[data-suspend]');
  if (up || down) { setRunning((up || down).dataset[up ? 'resume' : 'suspend'], !!up); ambientAt = now; return true; }
  return toolClick(t);
}
function viewKey(e) {
  if (toolKey(e)) return true;
  if (stack.length) return false;
  if (view === 'advisor') return advisorKey(e);
  const ns = e.target.closest?.('[data-ns]');
  if (ns && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); pickNamespace(ns.dataset.ns); return true; }
  if (e.key === '/' && !e.target.matches('input')) { e.preventDefault(); page.querySelector('.agents [data-taq]')?.focus(); return true; }
  return false;
}
function setFleet(n) {
  if (n === FLEET) return;
  closeAll(); closeSettings(true);
  S.fleet = n; store();
  enterParty(n);
  document.querySelector(`[data-fleet="${n}"]`)?.focus({ preventScroll: true });
}

/* ---------- the Topology on a narrow screen ---------- */
/* A tablet or a phone shows the whole map, scaled to the width of the panel, so nothing is cut off at the right.
   Two fingers zoom it, one finger (or the scroll bars) moves it, and the buttons zoom in, out and back to fit.
   The two view switches share one strip with the legend, which wraps on to a line of its own when it does not fit.
   The zoom and the place are kept across the page's own refreshes. */
const TZ = { z: 0, x: 0, y: 0, max: 2.2 };
const tzFit = sc => Math.max(.2, (sc.clientWidth || innerWidth - 24) / 1194);
function tzApply(sc, svg, z, cx, cy) {
  const fit = tzFit(sc), old = svg.getBoundingClientRect().width / 1194 || fit;
  z = Math.min(TZ.max, Math.max(fit, z || fit));
  const vb = svg.viewBox.baseVal, r = sc.getBoundingClientRect();
  // The point under the fingers (or the middle) stays where it is.
  const px = cx == null ? sc.clientWidth / 2 : cx - r.left, py = cy == null ? Math.min(sc.clientHeight, innerHeight) / 2 : cy - r.top;
  const ux = (sc.scrollLeft + px) / old, uy = (sc.scrollTop + py) / old;
  svg.style.width = Math.round(1194 * z) + 'px'; svg.style.height = Math.round(vb.height * 1194 / (vb.width || 1194) * z) + 'px';
  sc.scrollLeft = ux * z - px; sc.scrollTop = uy * z - py;
  TZ.z = z <= fit * 1.02 ? 0 : z; TZ.x = sc.scrollLeft; TZ.y = sc.scrollTop;
  const pct = document.getElementById('tzpct'); if (pct) pct.textContent = TZ.z ? Math.round(z / fit * 100) + '%' : 'Fit';
  sc.classList.toggle('zoomed', !!TZ.z);
}
function tzMount() {
  if (typeof TD !== "undefined") TD.mount();
  const topo = page.querySelector('.topo'), sc = topo?.querySelector('.toposcroll'), svg = document.getElementById('topo');
  if (!topo || !sc || !svg) return;
  if (!root.classList.contains('narrow')) {
    if (svg.classList.contains('xp')) { svg.style.width = '100%'; svg.style.height = 'auto'; }
    else svg.style.width = svg.style.height = '';
    return;
  }
  // One strip: Flow / Exploded, Agents / Namespaces, then the legend.
  if (!topo.querySelector('.topostrip')) {
    const strip = document.createElement('div'); strip.className = 'topostrip';
    const head = topo.querySelector(':scope > .row'), legend = topo.querySelector('.topolegend'), ctl = topo.querySelector('.topoctl');
    for (const el of [ctl?.querySelector('.topogroup'), ctl?.querySelector('.topoexpand')]) if (el) strip.appendChild(el);
    if (legend) { const hist = legend.querySelector('.histtoggle'); if (hist) head.appendChild(hist); legend.classList.add('instrip'); strip.appendChild(legend); }
    const zoom = document.createElement('div'); zoom.className = 'seg mini tzctl'; zoom.setAttribute('role', 'group'); zoom.setAttribute('aria-label', 'Zoom the map');
    zoom.innerHTML = '<button type="button" data-tz="out" aria-label="Zoom out" title="Zoom out">−</button><button type="button" data-tz="fit" aria-label="Fit the map to the screen" title="Fit to the screen"><span id="tzpct">Fit</span></button><button type="button" data-tz="in" aria-label="Zoom in" title="Zoom in">+</button>';
    head.appendChild(zoom);
    head.after(strip);
  }
  const z = TZ.z, x = TZ.x, y = TZ.y;
  tzApply(sc, svg, z);
  if (z) { sc.scrollLeft = x; sc.scrollTop = y; TZ.x = x; TZ.y = y; }
  if (sc.dataset.zoombound) return;
  sc.dataset.zoombound = '1';
  sc.addEventListener('scroll', () => { TZ.x = sc.scrollLeft; TZ.y = sc.scrollTop; }, { passive: true });
  // Two fingers: the distance between them sets the zoom. One finger scrolls, which the browser does itself.
  const pts = new Map(); let start = null;
  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const mid = () => { const [a, b] = [...pts.values()]; return [(a.x + b.x) / 2, (a.y + b.y) / 2]; };
  sc.addEventListener('pointerdown', e => { if (e.pointerType !== 'touch') return; pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (pts.size === 2) { start = { d: dist(), z: svg.getBoundingClientRect().width / 1194 }; sc.classList.add('pinching'); } });
  sc.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2 && start && start.d > 0) { e.preventDefault(); const [cx, cy] = mid(); tzApply(sc, document.getElementById('topo'), start.z * dist() / start.d, cx, cy); }
  });
  const up = e => { pts.delete(e.pointerId); if (pts.size < 2) { start = null; sc.classList.remove('pinching'); } };
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) sc.addEventListener(t, up);
  // Safari reports a pinch as a gesture of its own, and would otherwise zoom the whole page.
  let g0 = 0;
  sc.addEventListener('gesturestart', e => { e.preventDefault(); g0 = svg.getBoundingClientRect().width / 1194; });
  sc.addEventListener('gesturechange', e => { e.preventDefault(); if (!start) tzApply(sc, document.getElementById('topo'), g0 * e.scale, e.clientX, e.clientY); });
  sc.addEventListener('gestureend', e => e.preventDefault());
}
function tzStep(how) {
  const sc = page.querySelector('.toposcroll'), svg = document.getElementById('topo'); if (!sc || !svg) return;
  const now = svg.getBoundingClientRect().width / 1194;
  tzApply(sc, svg, how === 'fit' ? 0 : now * (how === 'in' ? 1.4 : 1 / 1.4));
  if (how === 'fit') { sc.scrollLeft = 0; TZ.x = 0; }
}
document.addEventListener('click', e => { const b = e.target.closest?.('[data-tz]'); if (b) { e.preventDefault(); e.stopPropagation(); tzStep(b.dataset.tz); } }, true);
addEventListener('resize', () => { if (typeof page !== 'undefined' && page.querySelector?.('.topo')) tzMount(); });
