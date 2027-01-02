/* Levels: every part of the page starts far out and goes in one level at a time, the same way everywhere.
   fleet -> namespace -> agent -> request or path -> span (model call, tool call, A2A hop, egress) -> raw record.
   Every card carries a trail of the levels above it. Any level in the trail is one click away, and the address
   (?open=, ?ctx=, ?trace=, ?span=, #advisor?...) says the same thing, so a link opens the same level. */
const LV_CAP = {
  agent: 'Agent', edge: 'Path', paths: 'Paths', event: 'Request', kpi: 'Fleet total', gateway: 'Gateway', policy: 'Policy', mcp: 'MCP server', tool: 'Tool',
  llm: 'Provider', model: 'Model', fix: 'Evidence and fix', advice: 'Advisories', tokens: 'Tokens', trace: 'Trace', identity: 'Identity', gaps: 'Not recorded',
  agentid: 'Agent identity', idchecks: 'Identity checks', a2a: 'A2A agent', bypass: 'Direct destination', egress: 'Egress destination', pool: 'Pool', worker: 'Worker',
};
const lvDec = s => { try { return decodeURIComponent(s || ''); } catch { return s || ''; } };
const lvFleet = () => ({ cap: 'Fleet', t: 'All agents', act: 'fleet' });
const lvNs = ns => ({ cap: 'Namespace', t: ns, key: pathsKey('ns', ns) });
const lvAgent = id => ({ cap: 'Agent', t: A[id]?.name || id, key: 'agent:' + id });
const lvOfAgent = id => A[id] ? [lvFleet(), lvNs(A[id].namespace), lvAgent(id)] : [lvFleet()];
const lvGwName = id => { const g = D.gateways.find(x => x.id === id); return g ? gwLabel(g) : id; };

/* The name a card goes by in the trail. */
function lvName(key, label) {
  const [type, ...a] = key.split(':');
  switch (type) {
    case 'agent': return A[a[0]]?.name || a[0];
    case 'edge': return `${A[lvDec(a[0])]?.name || lvDec(a[0])} to ${destName(lvDec(a[1]))}`;
    case 'paths': return a[0] === 'ns' ? lvDec(a[1]) : label;
    case 'event': return tlDetailEvent(+a[0]) ? `${tlDetailEvent(+a[0])[2]} · ${tlDetailEvent(+a[0])[0]}` : label;
    case 'kpi': return ({ requests: 'Requests', tokens: 'Tokens', mcp: 'MCP servers', denied: 'Denied', latency: 'Latency' })[a[0]] || label;
    case 'gateway': return lvGwName(a[0]);
    case 'policy': return a[1];
    case 'mcp': case 'a2a': case 'bypass': case 'egress': return destName(a.join(':'));
    case 'tool': return a[a.length - 1];
    case 'llm': return a[0] === 'all' ? 'All providers' : destName(a.join(':'));
    case 'model': return a.join(':');
    case 'fix': { const f = (a[0] === 'wide' ? WIDE : FIXES[a[0]] || [])[+a[1]]; return f ? f[1] : label; }
    case 'advice': return a[0] === 'wide' ? 'Gateway-wide' : A[a[0]]?.name || a[0];
    case 'tokens': return 'Tokens';
    case 'agentid': return 'Identity';
    case 'idchecks': return 'All four';
    default: return label;
  }
}
const lvCap = key => { const [type, a, b] = key.split(':'); return type === 'paths' && a === 'ns' ? 'Namespace' : type === 'llm' && a === 'all' ? 'LLM' : type === 'kpi' && a === 'mcp' ? 'MCP' : type === 'advice' ? 'Agent' : LV_CAP[type] || 'Card'; };

/* The levels above a card, from the top. */
function lvAbove(key) {
  const [type, ...a] = key.split(':');
  const adv = (who, i) => { const f = (who === 'wide' ? WIDE : FIXES[who] || [])[+i], l = [{ cap: 'Advisor', t: 'All advisories', act: 'advisor' }];
    if (f) l.push({ cap: 'Category', t: f[0], act: 'advkind:' + f[0] });
    if (who !== 'wide' && A[who]) l.push({ cap: 'Namespace', t: A[who].namespace, act: 'advns:' + A[who].namespace }); else l.push({ cap: 'Scope', t: 'Gateway-wide', act: 'advisor' });
    return l; };
  switch (type) {
    case 'agent': return lvOfAgent(a[0]).slice(0, -1);
    case 'edge': return lvOfAgent(lvDec(a[0]));
    case 'event': return tlDetailEvent(+a[0]) ? lvOfAgent(tlDetailEvent(+a[0])[1]) : [lvFleet()];
    case 'tokens': return lvOfAgent(a[0]);
    case 'agentid': return lvOfAgent(a[0]);
    case 'idchecks': return [{ cap: 'Advisor', t: 'All advisories', act: 'advisor' }];
    case 'gateway': return [lvFleet()];
    case 'policy': return [lvFleet(), { cap: 'Gateway', t: lvGwName(a[0]), key: 'gateway:' + a[0] }];
    case 'mcp': return [lvFleet(), { cap: 'MCP', t: 'MCP servers', key: 'kpi:mcp' }];
    case 'tool': { const s = a.slice(0, -1).join(':'); return [lvFleet(), { cap: 'MCP', t: 'MCP servers', key: 'kpi:mcp' }, { cap: 'MCP server', t: destName(s), key: 'mcp:' + s }]; }
    case 'llm': return a[0] === 'all' ? [lvFleet()] : [lvFleet(), { cap: 'LLM', t: 'All providers', key: 'llm:all' }];
    case 'model': return [lvFleet(), { cap: 'LLM', t: 'All providers', key: 'llm:all' }];
    case 'advice': return adv(a[0], a[1]);
    case 'fix': return adv(a[0], a[1]).concat(a[0] !== 'wide' && A[a[0]] ? [{ cap: 'Agent', t: A[a[0]].name, key: 'advice:' + a[0] + ':' + a[1] }] : []);
    default: return [lvFleet()];
  }
}
/* The whole trail of the card on top: what is above the first card, then every card opened since. */
function lvTrail() {
  if (!stack.length) return [];
  const out = lvAbove(stack[0].key);
  stack.forEach((r, i) => { const at = out.findIndex(x => x.key === r.key); if (at >= 0) out.splice(at); out.push({ cap: lvCap(r.key), t: lvName(r.key, r.label), stack: i }); });
  return out;
}
const lvHtml = (l, cls = '') => `<nav class="crumbs lvcrumbs ${cls}" aria-label="Where you are">${l.map((x, i) => `${i ? '<span class="lvsep" aria-hidden="true">›</span>' : ''}${i === l.length - 1
  ? `<span class="lvnow" aria-current="page"><small>${esc(x.cap)}</small><b>${esc(x.t)}</b></span>`
  : `<button type="button" class="crumb lvup" data-lv="${i}" title="Back up to ${esc(x.cap.toLowerCase())}: ${esc(x.t)}"><small>${esc(x.cap)}</small>${esc(x.t)}</button>`}`).join('')}</nav>`;
/* Drawn again on every card whenever the stack moves, so a card left under another still tells the truth. */
function lvPaint() {
  if (!stack.length) return;
  const top = stack[stack.length - 1], nav = top.el.querySelector('.modal > .lvcrumbs'); if (!nav) return;
  nav.outerHTML = lvHtml(lvTrail(), 'incard');
}
function lvGo(i) {
  const x = lvTrail()[i]; if (!x) return;
  if (x.stack != null) { while (stack.length > x.stack + 1) closeTop(); return lvPaint(); }
  stack.splice(0).forEach(r => drop(r, true)); sync();
  if (x.act === 'fleet') { if (view !== 'overview') go('overview'); return; }
  if (x.act === 'advisor') { if (view !== 'advisor') go('advisor'); return; }
  if (x.act?.startsWith('advkind:')) { ADV.types = new Set([x.act.slice(8)]); ADV.ns = ''; ADV.page = 0; if (view !== 'advisor') go('advisor'); else { writeHash(); paintAdvisor(true); } return; }
  if (x.act?.startsWith('advns:')) { ADV.ns = x.act.slice(6); ADV.page = 0; if (view !== 'advisor') go('advisor'); else { writeHash(); paintAdvisor(true); } return; }
  if (x.key) openModal(x.key, null);
}
/* The page's own trail: the fleet, then the namespace and the agent the filter is on. */
function pageTrail() {
  const one = AG.sel.length === 1 ? AG.sel[0] : null, ns = CTX ? A[CTX]?.namespace : one?.type === 'ns' ? one.id : one ? A[one.id]?.namespace : '';
  const agent = CTX || (one?.type === 'agent' ? one.id : '');
  if (!ns && !agent) return '';
  const l = [{ cap: 'Fleet', t: `All agents (${fmtN(realAgents().length)})`, lvp: 'fleet' }];
  if (ns) l.push({ cap: 'Namespace', t: ns, lvp: 'ns:' + ns });
  if (agent) l.push({ cap: 'Agent', t: A[agent]?.name || agent, lvp: '' });
  return `<nav class="crumbs lvcrumbs onpage" aria-label="Where you are">${l.map((x, i) => `${i ? '<span class="lvsep" aria-hidden="true">›</span>' : ''}${i === l.length - 1 ? `<span class="lvnow" aria-current="page"><small>${x.cap}</small><b>${esc(x.t)}</b></span>` : `<button type="button" class="crumb lvup" data-lvp="${esc(x.lvp)}"><small>${x.cap}</small>${esc(x.t)}</button>`}`).join('')}</nav>`;
}
function pageLevel(v) {
  if (v === 'fleet') { AG.sel = []; AG.q = ''; if (CTX) setContext(null); else show(view); window.onAgFilter?.(); return; }
  const ns = v.slice(3);
  AG.sel = [{ type: 'ns', id: ns }]; AG.q = '';
  if (CTX) setContext(null); else show(view);
  window.onAgFilter?.();
}
document.addEventListener('click', e => {
  const b = e.target.closest?.('[data-lv]'); if (b) { e.preventDefault(); e.stopPropagation(); return lvGo(+b.dataset.lv); }
  const p = e.target.closest?.('[data-lvp]'); if (p) { e.preventDefault(); e.stopPropagation(); return pageLevel(p.dataset.lvp); }
}, true);
