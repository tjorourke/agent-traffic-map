/* Live: fetches /api/v5, keeps the page current, and holds the views that differ from the sample ones.
   Nothing here makes a figure up: where there is no source, it says so. */
const OUTSIDERS = 'not-an-agent';
let dataRange = '7d', liveData = null, liveScoped = null, liveError = '', liveStamp = '';
const isLive = () => !!(M && M.live);
/* The Topology draws every agent by default. It groups by namespace when asked to, and always when there are
   more agents to draw than fit even with scrolling. A filter (an agent, chips or typed text) draws just those agents. */
const TOPO_FORCE = 60, TG_KEY = 'afv5.topo';
const TG = { grouped: false, open: new Set() };
try { const t = JSON.parse(localStorage.getItem(TG_KEY)) || {}; TG.grouped = !!t.grouped; TG.open = new Set(Array.isArray(t.open) ? t.open : []); } catch { /* storage blocked: defaults */ }
{ const q = new URLSearchParams(location.search); if (q.get('topo') === 'ns') TG.grouped = true; else if (q.get('topo') === 'agents') TG.grouped = false; if (q.get('groups')) TG.open = new Set(q.get('groups').split(',').filter(Boolean)); }
function tgSave() {
  try { localStorage.setItem(TG_KEY, JSON.stringify({ grouped: TG.grouped, open: [...TG.open] })); } catch { /* not saved */ }
  const u = new URL(location.href); TG.grouped ? u.searchParams.set('topo', 'ns') : u.searchParams.delete('topo');
  TG.grouped && TG.open.size ? u.searchParams.set('groups', [...TG.open].join(',')) : u.searchParams.delete('groups');
  if (u.href !== location.href) history.replaceState(null, '', u.pathname + u.search + u.hash);
}
/* In Live the Topology draws a line only for traffic that is happening now: a path with a request in the
   last LIVE_SECS seconds, by the server's clock. The window's older paths are history: drawn only when asked
   for, faded and still. The choice is kept in the address (?history=1). Simulated and Replay are not affected. */
const LIVE_SECS = 30;
let HIST = new URLSearchParams(location.search).get('history') === '1';
const liveLines = () => isLive() && mode === 'live' && !(typeof tlScrubbed === 'function' && tlScrubbed());
const recent = r => { const at = Date.parse(M.at), last = Date.parse(r.last); return at - last <= LIVE_SECS * 1000 && at - last > -60000; };
const liveRoutes = () => ROUTES.filter(recent);
function histSave() {
  const u = new URL(location.href); HIST ? u.searchParams.set('history', '1') : u.searchParams.delete('history');
  if (u.href !== location.href) history.replaceState(null, '', u.pathname + u.search + u.hash);
}
function setHistory(on) { HIST = !!on; histSave(); repaintTopo(); document.querySelector('.topo [data-history]')?.focus({ preventScroll: true }); }
const histToggle = () => liveLines() ? `<button type="button" class="pill histtoggle${HIST ? ' on' : ''}" data-history aria-pressed="${HIST}" title="${HIST ? 'Hide' : 'Draw'} the paths used in the ${M.span} as faded, still lines. Lines with moving dots are requests from the last ${LIVE_SECS} seconds">${ic('clock', 'width:13px;height:13px')}Show traffic history</button>` : '';
/* What the lines stand for, under the controls. */
const linesNote = n => !liveLines() ? '' : n ? `${plural(n, 'live path')} (last ${LIVE_SECS} s) · counts${HIST ? ' and faded lines' : ''}: ${M.span}` : `counts${HIST ? ' and faded lines' : ''}: ${M.span}`;
/* The Topology's own search, beside its Agents / Namespaces switch. It matches an agent's name, namespace or
   kagent instance, and narrows only the Topology. It is kept in the address (?topoq=) across refreshes. */
const TQ = { q: new URLSearchParams(location.search).get('topoq') || '' };
function tqSave() {
  const u = new URL(location.href); TQ.q.trim() ? u.searchParams.set('topoq', TQ.q.trim()) : u.searchParams.delete('topoq');
  if (u.href !== location.href) history.replaceState(null, '', u.pathname + u.search + u.hash);
}
const tqMatch = a => { const q = TQ.q.trim().toLowerCase(); return !q || [a.name, a.namespace, a.instance].some(v => String(v || '').toLowerCase().includes(q)); };
const topoFilter = () => {
  const base = CTX ? [CTX] : AG.q.trim() || AG.sel.length ? matchAgents().map(a => a.id) : null;
  if (!TQ.q.trim()) return base;
  return (base ? base.map(id => A[id]).filter(Boolean) : AGENTS).filter(tqMatch).map(a => a.id);
};
const topoAgents = () => { const f = topoFilter(); const list = f ? f.map(id => A[id]).filter(Boolean) : AGENTS; return typeof tlaTopoWithoutIdle === 'function' ? tlaTopoWithoutIdle(list) : list; };
const topoForced = () => AGENTS.length > TOPO_FORCE;
const lodOn = () => { const f = topoFilter(); return f ? f.length > TOPO_FORCE : topoForced() || (TG.grouped && AGENTS.length > 1); };
const realAgents = () => AGENTS.filter(a => a.id !== OUTSIDERS);
const destName = d => DEST[d]?.name || d;
const spanText = () => M.span;
const msgPage = (title, text) => `${topbar('Overview')}<div class="abs glass" style="left:calc(560px + var(--dx,0px) / 2);top:380px;width:800px;padding:36px 40px;text-align:center"><h2 style="font-size:22px">${title}</h2><div class="muted" style="margin-top:8px">${text}</div></div>`;

/* A plain line through real bucket counts. No smoothing, no motion. */
function seriesSpark(w, h, color, series) {
  if (!series || !series.some(v => v)) return `<svg width="${w}" height="${h}"><path d="M0,${h - 2}H${w}" style="stroke:var(--hair)" stroke-width="1.5"/></svg>`;
  const max = Math.max(1, ...series), pts = series.map((v, i) => `${(i * w / (series.length - 1)).toFixed(1)},${(h - 2 - v / max * (h - 5)).toFixed(1)}`).join(' ');
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="Requests over the ${spanText()}"><polygon points="0,${h} ${pts} ${w},${h}" style="fill:${color};opacity:.14"/><polyline points="${pts}" fill="none" style="stroke:${color}" stroke-width="1.8"/></svg>`;
}

/* ---------- loading and refreshing ---------- */
async function fetchLive() {
  const res = await fetch(`api/v5?${typeof lfQuery === 'function' ? lfQuery() : 'range=' + dataRange}`, { cache: 'no-store', signal: AbortSignal.timeout(typeof dataRange === 'string' && ['30d', 'custom'].includes(dataRange) ? 150000 : 30000) });
  if (!res.ok) throw new Error(`/api/v5 answered ${res.status}`);
  return res.json();
}
/* The same answer held to one agent. A frozen snapshot has no server, so it is filtered in the page. */
async function fetchScoped(agent) {
  if (window.SNAPSHOT) return null;
  const res = await fetch(`api/v5?${typeof lfQuery === 'function' ? lfQuery() : 'range=' + dataRange}&agent=${encodeURIComponent(agent)}`, { cache: 'no-store', signal: AbortSignal.timeout(typeof dataRange === 'string' && ['30d', 'custom'].includes(dataRange) ? 150000 : 30000) });
  if (!res.ok) throw new Error(`/api/v5 answered ${res.status}`);
  return res.json();
}
const busy = () => (typeof TD !== 'undefined' && TD.dragging()) || stack.length || document.getElementById('moremenu')?.hidden === false || sheet || palette || document.activeElement?.matches('input,select') || mode !== 'live';
let loading = 0, livePending = 0;
async function loadLive(force) {
  // A 30 day or custom window can take longer to read than the 10 second refresh.
  // Do not let a background refresh cancel it before it arrives.
  if (!force && livePending && typeof dataRange === 'string' && ['30d', 'custom'].includes(dataRange)) return;
  const ticket = ++loading;
  livePending++;
  try {
    const agent = CTX, [v, sc] = await Promise.all([fetchLive(), agent ? fetchScoped(agent) : null]);
    if (ticket !== loading || mode !== 'live' || agent !== CTX) return;
    liveError = '';
    const stamp = JSON.stringify([{ ...v, generatedAt: 0, sources: 0 }, sc && { ...sc, generatedAt: 0, sources: 0 }]);
    if (!force && (busy() || stamp === liveStamp)) return;
    liveData = v; liveScoped = sc; liveStamp = stamp;
    redraw(liveModel(v));
  } catch (e) {
    if (ticket !== loading || mode !== 'live') return;
    liveError = e.message;
    if (!liveData) page.innerHTML = msgPage('Live data is unavailable', `${esc(liveError)}. The app server did not answer. Retrying every 10 seconds.`);
    else paintStatus();
    window.mountToolbar?.();
  } finally {
    livePending--;
  }
}
function redraw(model) {
  const scroll = [...document.querySelectorAll('.vl[data-vl]')].map(e => [e.dataset.vl, e.scrollTop]);
  // The page is rebuilt, so the card that had the keyboard is found again afterwards.
  const had = page.contains(document.activeElement) ? document.activeElement : null, key = had?.dataset.open, where = had?.closest('#topo') ? '#topo ' : '';
  useModel(model);
  show(view);
  for (const [k, top] of scroll) { const b = document.querySelector(`.vl[data-vl="${k}"]`); if (b) b.scrollTop = top; }
  if (key) page.querySelector(`${where}[data-open="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}
function paintStatus() {
  const el = document.getElementById('status'); if (el) { el.innerHTML = statusText(); el.classList.toggle('sr', !(liveError && !REPLAY && mode === 'live')); }
}
const statusText = () => REPLAY ? 'Recorded data' : !isLive() ? 'Simulated data' : liveError ? `${dot('var(--red)', false)} stale: ${esc(liveError)}` : 'Live data';
function enterLive() {
  if (mode === 'live' && isLive()) return;
  mode = 'live'; history.replaceState(null, '', location.pathname); histSave();
  closeAll(); closeSettings(true); picked = null; CTX = null; liveScoped = null; AG.q = ''; AG.sel = []; AG.f.clear(); AG.shut = null; AG.group = null; ADV.page = 0;
  if (liveData) redraw(liveModel(liveData));
  else { M = null; page.innerHTML = msgPage('Connecting', 'Reading the cluster…'); window.mountToolbar?.(); }
  paintMode();
  return loadLive(true);
}
function enterParty(n = S.fleet) {
  mode = 'party'; history.replaceState(null, '', location.pathname + '?fleet=' + fleetName(n) + (location.hash || ''));
  closeAll(); closeSettings(true); picked = null; ambientId = null; CTX = null; AG.q = ''; AG.sel = []; AG.f.clear(); AG.shut = null; AG.group = null; ADV.page = 0;
  derive(n);
  show(view);
}
setInterval(() => { if (mode === 'live') loadLive(false); }, 10000);

/* ---------- what has no source, and requests traced from the agent to the gateway ---------- */
function gapsModal() {
  return { w: 820, c: 'var(--amber)', label: 'unavailable', html: wrap(`
    ${head('shield', 'Unavailable in Live', 'shown as unavailable rather than estimated', '', 'var(--amber)')}
    <div class="tile" style="margin-top:16px">${M.unavailable.map(g => `<div style="border-top:1px solid var(--hair);padding:9px 0"><b>${esc(g.what)}</b><div class="muted" style="font-size:12.5px">${esc(g.why)}</div></div>`).join('') || '<div class="empty">Every panel has a source.</div>'}</div>`) };
}
const SERVICE_COLOURS = ['var(--accent)', 'var(--blue)', 'var(--ok)', 'var(--amber)'];
function traceModal(i = 0) {
  const t = M.traces[+i];
  if (!t) return { w: 760, c: 'var(--accent)', label: 'traces', html: wrap(`${head('pulse', 'One request, end to end', 'agent and gateway spans, joined by trace id in ClickHouse')}<div class="tile" style="margin-top:16px">${esc(M.traceNote || 'No joined trace in this window.')}</div>`) };
  const start = Math.min(...t.spans.map(s => s.startMs)), end = Math.max(...t.spans.map(s => s.startMs + s.durMs)), total = Math.max(1, end - start);
  const services = [...new Set(t.spans.map(s => s.service))];
  const byId = new Map(t.spans.map(s => [s.spanId, s])), depth = s => { let d = 0, p = byId.get(s.parentId); while (p && d < 8) { d++; p = byId.get(p.parentId); } return d; };
  return { w: 1080, c: 'var(--accent)', label: 'trace', html: wrap(`
    ${head('pulse', 'One request, end to end', `trace ${t.traceId} · ${new Date(t.at).toLocaleString('en-GB')} · joined by trace id in ClickHouse`)}
    ${stats([[t.spans.length, 'Spans'], [services.length, 'Services'], [msText(total), 'End to end']])}
    <div class="row" style="gap:16px;margin-top:14px;flex-wrap:wrap">${services.map((s, n) => `<span class="row"><i class="dot" style="--c:${SERVICE_COLOURS[n % 4]}"></i><b>${esc(s)}</b></span>`).join('')}</div>
    <div class="tile tracebox" style="margin-top:10px;max-height:380px;overflow:auto">${t.spans.map(s => `<div class="span" style="display:grid;grid-template-columns:340px 1fr 76px;gap:12px;align-items:center;border-top:1px solid var(--hair);padding:6px 0" data-service="${esc(s.service)}">
      <div style="padding-left:${depth(s) * 14}px;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"><b style="font-size:12.5px">${esc(s.name)}</b><div class="faint" style="font-size:11px">${esc(s.service)}</div></div>
      <div style="position:relative;height:10px;background:var(--track);border-radius:5px"><i style="position:absolute;top:0;bottom:0;border-radius:5px;left:${((s.startMs - start) / total * 100).toFixed(2)}%;width:${Math.max(.6, s.durMs / total * 100).toFixed(2)}%;background:${SERVICE_COLOURS[services.indexOf(s.service) % 4]}"></i></div>
      <span class="muted" style="text-align:right">${msText(s.durMs)}</span></div>`).join('')}</div>
    ${M.traces.length > 1 ? section('Other joined traces') + tileOf(M.traces.map((x, n) => n === +i ? '' : line({ key: 'trace:' + n, icon: 'pulse', name: x.traceId.slice(0, 16), sub: new Date(x.at).toLocaleString('en-GB'), right: `${x.spans.length} spans` })).join('')) : ''}`) };
}

/* ---------- Live versions of the drill-downs ---------- */
function liveLlmModal(which) {
  const all = which === 'all', ids = all ? M.llms.map(l => l.id) : [which];
  const R = ROUTES.filter(r => isLLM(r) && ids.includes(r.to));
  const models = Object.entries(M.models).filter(([, m]) => all || m.dest === which);
  const t = M.tokenTotal;
  return { w: 1080, c: 'var(--g1)', label: all ? 'LLM' : destName(which), html: wrap(`
    ${head('spark', all ? 'LLM' : destName(which), all ? `${plural(M.llms.length, 'model route')} on agentgateway` : DEST[which]?.sub || '')}
    ${stats([[fmtN(t.total), `Tokens, ${spanText()}, all models`, '', `${fmtN(t.input)} in · ${fmtN(t.output)} out`], [fmtN(t.calls), 'Model calls with a span', '', t.unreported ? `${fmtN(t.unreported)} with no usage reported` : ''], [callsOf(R) - denOf(R), 'Requests answered'], [denOf(R), 'Requests denied', denOf(R) ? 'var(--red)' : '']])}
    ${section('Models, by tokens in kagent spans')}${tileOf(models.map(([name, m]) => line({ key: 'model:' + name, icon: 'spark', name, sub: m.sub, right: `<b>${fmtN(m.tokens)}</b> tokens`, pct: m.share })).join('') || '<div class="empty" style="margin:10px">No model call recorded in this window.</div>')}
    ${section(all ? 'Model routes' : 'Path')}${tileOf(M.llms.filter(l => ids.includes(l.id)).map(l => line({ key: all ? 'llm:' + l.id : 'gateway:' + l.via[l.via.length - 1], icon: 'gate', name: l.name, sub: l.backend ? esc(l.backend) : 'backend not read from the gateway', right: 'through agentgateway' })).join(''))}
    ${section('Agents calling')}${tileOf(agentLines(R) || '<div class="empty" style="margin:10px">No agent call in this window.</div>')}`) };
}
function liveModelModal(name) {
  const m = M.models[name], R = ROUTES.filter(r => isLLM(r) && r.item === name);
  if (!m) return liveLlmModal('all');
  return { w: 720, c: 'var(--g1)', label: name, html: wrap(`
    ${head('spark', esc(name), m.sub)}
    ${stats([[fmtN(m.tokens), `Tokens, ${spanText()}`], [m.share + '%', 'Share of tokens'], [callsOf(R), 'Gateway requests']])}
    ${R.length ? section('Requested by') + tileOf(agentLines(R)) : ''}`) };
}
function summaryBlock(g) {
  if (g.error) return `<div class="tile" style="margin-top:12px;color:var(--red)">Admin read failed: ${esc(g.error)}</div>`;
  const s = g.summary; if (!s) return '';
  const sumOf = l => (l || []).reduce((n, x) => n + x.count, 0);
  const routes = (s.listeners || []).flatMap(l => (l.routes || []).map(r => ({ ...r, port: l.port })));
  const req = new Map(); for (const x of s.requests || []) req.set(x.status || 'no status', (req.get(x.status || 'no status') || 0) + x.count);
  return `${section(`Read from its admin endpoint, since it started${s.version ? ' · version ' + esc(s.version) : ''}`)}
    ${stats([[routes.length, 'Routes'], [(s.backends || []).length, 'Backends'], [sumOf(s.requests), 'Requests counted'], [sumOf(s.tokens), 'Tokens counted'], [sumOf(s.mcp), 'MCP calls counted']])}
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px">
      <div>${section('Routes')}<div class="tile" style="max-height:200px;overflow:auto">${routes.map(r => `<div style="border-top:1px solid var(--hair);padding:6px 0"><b>${esc(r.name)}</b><div class="faint" style="font-size:11.5px">port ${esc(r.port)}${r.backends?.length ? ' · ' + r.backends.map(esc).join(', ') : ''}</div></div>`).join('') || 'none'}</div></div>
      <div>${section('Backends')}<div class="tile" style="max-height:200px;overflow:auto">${(s.backends || []).map(b => `<div style="border-top:1px solid var(--hair);padding:6px 0"><b>${esc(b.name)}</b><div class="faint" style="font-size:11.5px">${esc(b.kind)}${b.targets?.length ? ' · ' + b.targets.map(esc).join(', ') : ''}</div></div>`).join('') || 'none'}</div></div>
      <div>${section('Responses by status')}<div class="tile" style="max-height:200px;overflow:auto">${[...req].sort((a, b) => b[1] - a[1]).map(([k, n]) => `<div class="row sp" style="border-top:1px solid var(--hair);padding:6px 0"><b>${esc(k)}</b><span>${fmtN(n)}</span></div>`).join('') || 'none counted'}</div></div></div>`;
}
function liveGatewayModal(id) {
  // A link saved when there were two gateways still opens the one there is now.
  if (!D.gateways.some(x => x.id === id)) id = GW;
  const g = D.gateways.find(x => x.id === id), R = gwRoutes(id), here = deniedAt(id), dests = Object.keys(DEST).filter(k => R.some(r => r.to === k));
  return { w: 1320, c: 'var(--accent)', label: 'agentgateway', html: wrap(`
    ${head('gate', esc(gwLabel(g)), `carries ${carries(g)} · ${esc(g.sub)}${D.gateways.length === 1 && g.kind === 'external' ? '' : ' · ' + g.how}`, (g.kind === 'external' ? (g.error ? badge('admin unreachable', 'var(--red)') : badge('admin read ok', 'var(--ok)')) : '') + (typeof gatewayUiLink === 'function' ? gatewayUiLink(g) : ''))}
    ${stats([[callsOf(R), `Requests, ${spanText()}`, '', 'seen by this app'], [denOf(here), 'Denied here', denOf(here) ? 'var(--red)' : ''], [agentsIn(R).filter(a => a.id !== OUTSIDERS).length, 'Agents sending requests'], [g.policies.length, 'Policies']])}
    ${g.kind !== 'external' ? '' : CTX ? '<div class="tile muted" style="margin-top:12px">This gateway’s own counters (routes, backends, responses since it started) are not split by caller, so they are hidden while the page is filtered to one agent. A call is given to an agent here only when it shares a trace id with that agent.</div>' : summaryBlock(g)}
    ${section('Policies')}<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;max-height:190px;overflow:auto">${g.policies.map(p => `<div class="tile" style="padding:9px 12px" ${open(`policy:${id}:${p.name}`)}><div class="row sp"><b>${esc(p.name)}</b><span class="faint">›</span></div><div class="muted" style="font-size:12px">${esc(p.type)}${p.stat ? ' · ' + p.stat : ''}</div></div>`).join('') || '<div class="tile muted">None read.</div>'}</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
      <div>${section('Agents sending requests')}${tileOf(agentLines(gwSeen(id)) || '<div class="empty" style="margin:10px">None in this window.</div>')}</div>
      <div>${section('Destinations')}${tileOf(dests.slice(0, 8).map(k => line({ key: destKey(k), icon: DEST[k].icon, name: destName(k), sub: DEST[k].sub, right: `<b>${fmtN(callsOf(R.filter(r => r.to === k)))}</b> requests` })).join('') || '<div class="empty" style="margin:10px">None in this window.</div>')}</div>
    </div>
    ${(() => { const H = ROUTES.filter(r => r.historicalGateway); return H.length && (D.gateways.length === 1 || D.gateways.find(x => x.kind === 'external')?.id === g.id) ? section('History') + '<div class="tile" data-gateway-history>' + esc(reqs(callsOf(H))) + ' to agentgateway, ' + fmtN(denOf(H)) + ' denied · ' + esc(M.span || '') + '<div class="muted" style="margin-top:6px">' + [...new Set(H.map(r => r.agent))].map(id => esc(A[id]?.name || id) + ': ' + esc(reqs(callsOf(H.filter(r => r.agent === id))))).join('<br>') + '</div></div>' : ''; })()}
    ${section('Traces') + tileOf(line({ key: 'trace:0', icon: 'pulse', name: 'One request, from the agent through the gateway', sub: M.traces.length ? `${plural(M.traces.length, 'joined trace')}` : esc(M.traceNote), right: 'open' }))}`) };
}
/* What each kind of policy on the gateway does. The names are the gateway's own. */
const POLICY_TEXT = {
  apiKey: 'A model call must carry one of the gateway’s API keys. With none, or a wrong one, it is refused with 401.',
  jwtAuth: 'The route takes a request only with a valid JWT from an issuer it trusts. Without one it is refused with 401.',
  authorization: 'A rule over the verified token and the request decides whether the call may pass. If not, it is refused with 403.',
  mcpAuthorization: 'Tool rules: which MCP tools may be called on the route. A tool the rules do not allow is refused.',
  localRateLimit: 'Requests and tokens a minute, counted at the gateway. A call made with an actor token is counted for its agent, which the agentid plugin resolves through kagent; a call made with an API key is counted for that key.',
  enterpriseBudget: 'Token budgets over a rolling window, for each agent, each atespace or each API key. Once one is spent, further model calls it covers are blocked.',
  promptGuard: 'Prompts and replies are screened on the model backends that carry a guard, and a match is rejected.',
};
function livePolicyModal(gw, name) {
  const g = D.gateways.find(x => x.id === gw), p = g.policies.find(x => x.name === name) || { name, type: 'policy' };
  const refused = ROUTES.filter(r => r.denied && r.denied.policy === name);
  return { w: 720, c: refused.length ? 'var(--red)' : 'var(--accent)', label: name, html: wrap(`
    ${head('shield', esc(name), `${esc(p.type)} on ${esc(gwLabel(g))}`)}
    ${stats([[callsOf(refused), `Requests denied, ${spanText()}`, refused.length ? 'var(--red)' : ''], [agentsIn(refused).filter(a => a.id !== OUTSIDERS).length, 'Agents refused']])}
    ${POLICY_TEXT[name] ? `<div class="tile" data-policy-text style="margin-top:12px;font-size:14px">${POLICY_TEXT[name]}</div>` : ''}
    <div class="tile muted" style="margin-top:12px">The gateway does not report how many requests a policy checked, only the ones it refused.</div>
    ${p.routes?.length ? section(`On ${plural(p.routes.length, 'route')}`) + `<div class="tile row" data-policy-routes style="flex-wrap:wrap;row-gap:6px">${p.routes.map(r => `<span class="pill">${esc(r)}</span>`).join('')}</div>` : ''}
    ${refused.length ? section('Refused') + tileOf(agentLines(refused)) : ''}
    ${section('Gateway')}${tileOf(line({ key: 'gateway:' + gw, icon: 'gate', name: esc(gwLabel(g)), sub: g.sub, right: 'open gateway' }))}`) };
}
function liveDestModal(id) {
  const R = routesTo(id), d = DEST[id];
  const eg = d.type === 'egress', c = d.type === 'bypass' ? 'var(--amber)' : eg && denOf(R) ? 'var(--red)' : 'var(--blue)';
  const note = !eg || !callsOf(R) ? '' : `<div class="tile" data-egress-dest style="margin-top:12px;${denOf(R) ? 'border-color:color-mix(in srgb,var(--red) 55%,transparent)' : ''}">${denOf(R) ? `atenet-egress blocked ${reqs(denOf(R))} to <b>${esc(d.name)}</b>: no EgressPolicy grants this destination.${denOf(R) < callsOf(R) ? ` It allowed ${reqs(callsOf(R) - denOf(R))}.` : ''}` : `atenet-egress allowed every connection to <b>${esc(d.name)}</b>. An EgressPolicy grants it.`} This is direct egress, not a gateway bypass: the destination is neither a model nor an MCP server.</div>`;
  return { w: 720, c, label: d.name, html: wrap(`
    ${head(d.icon, esc(d.name), d.sub, '', c)}
    ${stats([[callsOf(R), d.type === 'bypass' || eg ? 'Connections' : 'Tasks'], [denOf(R), eg ? 'Blocked' : 'Refused', denOf(R) ? 'var(--red)' : ''], [M.lat[id] || 'n/a', 'Latency, p95']])}
    ${note}
    ${section(eg ? 'Opened by' : 'Called by')}${tileOf(agentLines(R))}`) };
}
/* ---------- who an agent is to the gateway ---------- */
const SCOPE_TEXT = {
  agent: 'this agent alone, under a rule written for it', 'each-agent': 'this agent alone, under the rule every agent gets',
  atespace: 'shared by every agent of its atespace', 'all-actor-tokens': 'shared by every caller with an actor token',
};
const identityShort = id => id.source === 'agentid' ? 'resolved by the agentid plugin' : id.source === 'apiKey' ? `API key ${id.key}` : id.source === 'direct' ? 'not through the gateway' : id.llmAuth === 'actorJwt' ? 'actor token, no call in this window' : 'no call in this window';
const limitText = l => `${fmtN(l.amount)} ${l.unit}${l.kind === 'rateLimit' ? ' a ' : ' per '}${l.window === '1m' ? 'minute' : l.window}`;
const idRow = (k, v, note = '', attr = '') => `<div class="idrow" ${attr} style="display:grid;grid-template-columns:210px 1fr;gap:14px;border-top:1px solid var(--hair);padding:8px 0;align-items:baseline"><b style="font-weight:500">${k}</b><span style="min-width:0;overflow-wrap:anywhere">${v}${note ? `<div class="faint" style="font-size:11.5px">${note}</div>` : ''}</span></div>`;
const mono = t => `<span class="mono" style="font-size:12.5px">${esc(t)}</span>`;
function agentIdentityModal(id) {
  const a = A[id], x = a?.identity;
  if (!x) return { w: 720, c: 'var(--accent)', label: 'identity', html: wrap(`${head('shield', 'Agent identity', esc(a?.name || id))}<div class="tile" style="margin-top:16px">Nothing identifies this caller as an agent.</div>`) };
  const uid = x.uid || x.gatewayUid;
  const uidNote = x.uid && x.gatewayUid ? (x.uid === x.gatewayUid ? 'the Agent object’s UID, and the UID the gateway logged on its latest model call' : `the Agent object’s UID. The gateway logged ${esc(x.gatewayUid)} on its latest model call`) : x.uid ? 'the Agent object’s UID. No model call in this window carries one' : 'the UID the gateway logged on its latest model call';
  const seen = x.seen ? `latest model call ${new Date(x.seen).toLocaleString('en-GB')}` : '';
  const rates = x.limits.filter(l => l.kind === 'rateLimit'), budgets = x.limits.filter(l => l.kind === 'budget');
  const limit = l => `<div class="idlimit" data-limit="${l.kind}" style="display:grid;grid-template-columns:1fr auto;gap:12px;border-top:1px solid var(--hair);padding:8px 0;align-items:baseline"><span><b>${limitText(l)}</b>${l.name ? ` <span class="muted">· budget ${esc(l.name)}</span>` : ''}<div class="faint" style="font-size:11.5px">${SCOPE_TEXT[l.scope] || esc(l.scope)}${l.subject ? ` · counted for ${mono(l.subject)}` : ''}</div></span><span class="muted" style="font-size:12px">${esc(l.gateway)}</span></div>`;
  const none = x.llmAuth === 'actorJwt' ? 'The gateway’s configuration lists none that counts this agent, or it could not be read.' : x.llmAuth === 'direct' ? 'None: its model calls do not go through agentgateway, so no gateway limit or budget counts them.' : 'None is keyed on this agent: the gateway’s per-agent limits and budgets only count calls made with an actor token.';
  return { w: 980, c: a.c, label: 'identity', html: wrap(`
    ${head('shield', 'Agent identity', `${esc(a.name)} · who the gateway takes it for, and what it holds it to`, x.source === 'agentid' ? badge('resolved by agentid', 'var(--ok)') : x.source === 'apiKey' ? badge('API key', 'var(--amber)') : x.source === 'direct' ? badge('not through the gateway', 'var(--amber)') : '', a.c)}
    <div class="tile" data-identity="${esc(id)}" style="margin-top:16px;padding-top:4px;padding-bottom:4px">
      ${idRow('Agent identity', mono(x.subject), 'namespace/name: what the gateway’s limits, budgets and request log are keyed on', 'data-id="subject"')}
      ${idRow('Kubernetes UID', uid ? mono(uid) : 'not recorded', uid ? uidNote : '', 'data-id="uid"')}
      ${idRow('kagent session', x.session ? mono(x.session) : 'no model call in this window carries one', x.session ? seen : '', 'data-id="session"')}
      ${x.actor ? idRow('Token subject', mono(x.actor), 'jwt.sub of the Agent Substrate actor token on that call', 'data-id="actor"') : ''}
      ${idRow('SPIFFE ID', x.spiffeId ? mono(x.spiffeId) : 'no record in this window carries it', x.spiffeDerived ? 'the actor’s trust domain, as k8s-credential-provider logged it for another actor here, and the token subject on its latest model call' : x.spiffeId ? `the actor, as k8s-credential-provider logged it${x.spiffeSeen ? ' on ' + new Date(x.spiffeSeen).toLocaleString('en-GB') : ''}${x.actor && !x.spiffeId.endsWith('/' + x.actor) ? '. That was an earlier sandbox of this agent than the one on its latest model call' : ''}` : 'k8s-credential-provider logs it when it resolves a credential for the actor, and no model call in this window carries a token subject', 'data-id="spiffe"')}
      ${idRow('Agent identity source', esc(x.sourceText), x.source === 'agentid' ? `${plural(x.resolved, 'model call')} resolved this way in the ${M.span}` : '', 'data-id="source"')}
      ${idRow('ModelConfig', x.modelConfig ? `${esc(x.modelConfig)}${x.llmAuth === 'actorJwt' ? ` · actorJwt, audiences ${x.audiences.map(esc).join(', ') || 'none'}` : x.llmAuth === 'sharedKey' ? ' · holds a gateway API key' : x.llmAuth === 'direct' ? ' · points at the model, not at agentgateway' : ''}` : 'not read', x.llmAuth === 'actorJwt' ? 'agents may share a ModelConfig: the token names the actor, and kagent tells the gateway which agent that is' : '', 'data-id="modelconfig"')}
    </div>
    ${section('Per-agent policy at the gateway')}
    ${x.admission ? `<div class="tile row" data-id="admission" style="margin-bottom:12px;gap:10px;align-items:flex-start">${ic('shield', 'color:var(--ok);flex:none;margin-top:2px')}<span>${esc(x.admission)} For this agent that namespace is <b>${esc(a.namespace)}</b>.</span></div>` : ''}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
      <div class="tile" data-id="rates" style="padding-bottom:6px"><div class="row sp" style="margin-bottom:6px"><h2>Rate limits</h2><span class="faint">${rates.length} that count its calls</span></div>${rates.map(limit).join('') || `<div class="muted" style="padding:6px 0">${none}</div>`}</div>
      <div class="tile" data-id="budgets" style="padding-bottom:6px"><div class="row sp" style="margin-bottom:6px"><h2>Budgets</h2><span class="faint">${budgets.length} that count its calls</span></div>${budgets.map(limit).join('') || `<div class="muted" style="padding:6px 0">${none}</div>`}</div>
    </div>
    <div class="faint" style="font-size:12px;margin-top:10px">Figures are the gateway’s own configuration, read through its read-only admin front. Spend against a budget is not reported there.</div>
    ${section('Checked')}${tileOf(line({ key: 'idchecks', icon: 'shield', name: 'Identity checks', sub: checksSummary(), right: 'open' }) + line({ key: 'agent:' + id, c: a.c, name: esc(a.name), sub: RUNTIME[id], right: 'open agent' }))}`) };
}
const checksSummary = () => { const l = M.checks || [], bad = l.filter(c => !c.ok).length, unk = l.filter(c => c.ok && c.unknown).length; return !l.length ? 'not available' : `${l.length - bad - unk} of ${l.length} pass${bad ? `, ${bad} failing` : ''}${unk ? `, ${unk} not checked` : ''}`; };
const idChecksPill = () => !isLive() || !(M.checks || []).length ? '' : `<button type="button" class="pill" data-open="idchecks" data-idchecks title="How agents prove who they are to the model listener">${ic('shield', `width:13px;height:13px;vertical-align:-2px;margin-right:4px;color:${M.checks.some(c => !c.ok) ? 'var(--red)' : 'var(--ok)'}`)}Identity checks: ${checksSummary()} ›</button>`;
function idChecksModal() {
  const l = M.checks || [];
  const state = c => !c.ok ? badge(`${c.failing} failing`, 'var(--red)') : c.unknown ? badge('not checked', 'var(--amber)') : badge('pass', 'var(--ok)');
  return { w: 860, c: l.some(c => !c.ok) ? 'var(--red)' : 'var(--ok)', label: 'identity checks', html: wrap(`
    ${head('shield', 'Identity checks', `how agents prove who they are to the model listener · ${checksSummary()}`, '', l.some(c => !c.ok) ? 'var(--red)' : 'var(--ok)')}
    <div class="tile muted" style="margin-top:16px">An agent calls the model with its Agent Substrate actor token. The gateway verifies it, and its agentid plugin asks kagent which agent the token belongs to. Agents may share one ModelConfig: that is not a finding.</div>
    ${l.map((c, n) => `<div class="tile idcheck" data-check="${esc(c.id)}" data-ok="${c.ok && !c.unknown}" style="margin-top:12px"><div class="row sp"><b style="font-size:15px">${n + 1}. ${esc(c.title)}</b>${state(c)}</div><div class="muted" style="margin-top:4px">${esc(c.detail)}</div></div>`).join('') || '<div class="tile" style="margin-top:12px">The checks are made on live data only.</div>'}
    ${l.some(c => !c.ok) ? `<div class="faint" style="font-size:12px;margin-top:10px">Each failing check has its advisories in the Advisor, under Identity and Credentials.</div>` : ''}`) };
}
function eventIdentity(ev) {
  const x = ev && ev[13]; if (!x) return '';
  return `<div class="tile" data-event-identity style="margin-top:12px;padding-top:4px;padding-bottom:4px"><div class="cap" style="margin:8px 0 4px">Who the gateway took this call for</div>
    ${x.agent ? idRow('Agent identity', mono(x.agent)) : ''}${x.uid ? idRow('Kubernetes UID', mono(x.uid)) : ''}${x.session ? idRow('kagent session', mono(x.session)) : ''}${ev[11] ? idRow('Sandbox (actor)', mono(ev[11])) : ''}
    ${idRow('Agent identity source', esc(x.source || 'not recorded on this call'))}</div>`;
}
function liveEventModal(i) {
  const [tm, ag, what, det, k, dest, item, trace, ms, tok] = tlDetailEvent(+i), a = A[ag], c = k === 1 ? 'var(--red)' : k === 2 ? 'var(--amber)' : a?.c || 'var(--accent)';
  const route = ROUTES.find(r => r.agent === ag && r.to === dest && r.item === item && (k !== 1 || r.denied));
  const steps = [{ key: 'agent:' + ag, c: a?.c, name: a?.name || ag, sub: k === 3 ? 'actor' : 'sends the request' }];
  for (const id of route?.via || []) { const g = D.gateways.find(x => x.id === id); if (g) steps.push({ key: 'gateway:' + id, icon: 'gate', name: esc(gwLabel(g)), sub: route.denied?.at === id ? 'refused by ' + route.denied.policy : 'passed', bad: route.denied?.at === id }); if (route.denied?.at === id) break; }
  if (route?.denied?.at === 'egress') steps.push({ key: '', icon: 'gate', name: 'atenet-egress', sub: 'blocked on the way out: no EgressPolicy grants this destination', bad: true });
  if (route && !route.denied && DEST[dest]) steps.push({ key: destKey(dest), icon: DEST[dest].icon, name: destName(dest), sub: item });
  const t = M.traces.findIndex(x => x.traceId === trace);
  return { w: 720, c, label: what, html: wrap(`
    ${head('pulse', esc(what), `${tm} · ${a?.name || ag}`, '', c)}
    ${stats([[['Allowed', 'Denied', 'Bypass', 'Lifecycle'][k], 'Decision', k === 1 ? 'var(--red)' : k === 2 ? 'var(--amber)' : 'var(--ok)'], [ms ? msText(ms) : 'n/a', 'Duration'], [tok ? fmtN(tok) : 'n/a', 'Tokens']])}
    <div class="tile muted" style="margin-top:12px">${esc(det)}${trace ? ` · trace <span class="mono">${esc(trace)}</span>` : ' · no trace id recorded'}</div>${window.wtEventLink?.(i, 'modal') || ''}
    ${eventIdentity(tlDetailEvent(+i))}
    ${section('Path of this request')}${tileOf(steps.map((s, n) => line({ ...s, right: `<span class="faint">step ${n + 1}</span>` })).join(''))}
    ${t >= 0 ? tileOf(line({ key: 'trace:' + t, icon: 'pulse', name: 'Traced end to end', sub: 'open the joined trace', right: 'open' })) : ''}
    ${route?.kind === 'mcp' && !route.bypass ? section('Tool') + tileOf(line({ key: `tool:${dest}:${item}`, icon: 'tool', name: item, sub: destName(dest), right: 'open tool' })) : ''}`) };
}
function liveTokensModal(id) {
  const a = A[id], t = a.tokens, R = routesOf(id).filter(isLLM);
  return { w: 720, c: a.c, label: 'tokens', html: wrap(`
    ${head('spark', 'Tokens', `${a.name} · ${spanText()}`, '', a.c)}
    ${t ? stats([[fmtN(t.total), 'Total'], [fmtN(t.input), 'Input'], [fmtN(t.output), 'Output'], [fmtN(t.calls), 'Model calls']]) : '<div class="tile" style="margin-top:12px">No model call by this agent has a span in this window.</div>'}
    ${(() => { const b = (a.identity?.limits || []).filter(l => l.kind === 'budget'); return b.length
      ? `<div class="tile" data-agent-budgets style="margin-top:12px" ${open('agentid:' + id)}><div class="row sp"><b>Budgets that count its calls</b><span class="faint">identity and policy ›</span></div>${b.map(l => `<div class="muted" style="margin-top:4px">${esc(l.name)}: ${limitText(l)}, ${SCOPE_TEXT[l.scope] || esc(l.scope)}</div>`).join('')}</div>`
      : '<div class="tile muted" style="margin-top:12px">No budget at the gateway counts this agent’s calls, or its configuration was not read.</div>'; })()}
    ${R.length ? section('Models asked for') + tileOf(R.map(r => line({ key: 'model:' + r.item, icon: 'spark', name: r.item, sub: destName(r.to), right: `<b>${fmtN(r.calls)}</b> ${r.calls === 1 ? 'request' : 'requests'}` })).join('')) : ''}`) };
}

/* The External gateways section of Settings is in gwadmin.js. */
