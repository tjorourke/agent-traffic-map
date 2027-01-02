/* The one model the views draw. It is built two ways: from /api/v5 (Live, real data only) and from the
   sample data and fleet generator in data.js (Party, simulated). A view never asks which one it has,
   except where Live has no source for something and has to say so. */
let M = null;
const HUES = ['var(--a-inv)', 'var(--a-ref)', 'var(--a-cre)', 'var(--a-fra)', 'var(--a-tic)', 'var(--a-6)', 'var(--a-7)', 'var(--a-8)'];
const ARTS = ['finance', 'refund', 'analyst', 'guard', 'support'];
const hhmmss = d => new Date(d).toLocaleTimeString('en-GB', { hour12: false });

/* The agent context. While CTX names an agent, everything a view reads (routes, events, tokens, models,
   advisories, traces) is that agent's alone; only the agent list keeps the others, so it can be changed. */
let BASE = null, CTX = null, ALLROUTES = [];
const NOSTAT = { calls: 0, denied: 0, bypass: 0 };
function scopeModel(m, id) {
  if (!id || !m.agents.some(a => a.id === id)) return m;
  // Live: the server filters before it caps the feed and works out latency, so its answer is used when it is in.
  const sv = m.live && liveScoped && liveScoped.agentFilter === id && liveScoped.range === m.range ? liveModel(liveScoped) : null;
  const src = sv || m, me = m.agents.find(a => a.id === id);
  const routes = src.routes.filter(r => r.agent === id), events = src.events.filter(e => e[1] === id);
  const stat = {};
  for (const r of m.routes) { const s = stat[r.agent] ||= { ...NOSTAT }; s.calls += r.calls; if (r.denied) s.denied += r.calls; if (r.bypass) s.bypass += r.calls; }
  const sumOf = l => l.reduce((n, r) => n + r.calls, 0), llm = name => r => r.kind === 'llm' && r.item === name;
  const out = { ...m, ctx: id, stat, routes, events, fixes: src.fixes[id] ? { [id]: src.fixes[id] } : {}, wide: [], tokens: id in m.tokens ? { [id]: m.tokens[id] } : {},
    traces: (src.traces || []).filter(t => t.spans.some(s => s.service === id)), eventTotal: sv ? sv.eventTotal : events.length };
  if (m.live) {
    const deniedBy = name => sumOf(routes.filter(r => r.denied && r.denied.policy === name));
    Object.assign(out, {
      tokenTotal: sv ? sv.tokenTotal : { input: 0, output: 0, total: 0, calls: 0, unreported: 0, ...(me.tokens || {}) },
      series: sv ? sv.series : { requests: me.series }, p95: sv ? sv.p95 : 'n/a', p95Calls: sv ? sv.p95Calls : 0, lat: sv ? sv.lat : {}, unavailable: src.unavailable, traceNote: src.traceNote,
      models: sv ? sv.models : Object.fromEntries([...new Set(routes.filter(r => r.kind === 'llm').map(r => r.item))].map((name, i) => [name, { dest: routes.find(llm(name)).to, sub: `${fmtN(sumOf(routes.filter(llm(name))))} gateway requests`, tokens: 0, share: 0, seed: i + 1 }])),
      gateways: m.gateways.map(g => ({ ...g, policies: g.policies.map(p => ({ ...p, stat: deniedBy(p.name) ? `${deniedBy(p.name)} denied` : '' })) })),
    });
  } else {
    // The sample throughput of a model is shared out by this agent's part of its requests.
    const models = {};
    for (const [name, x] of Object.entries(m.models)) { const mine = sumOf(routes.filter(llm(name))), all = sumOf(m.routes.filter(llm(name))); if (mine) models[name] = { ...x, tps: Math.round(x.tps * mine / all) }; }
    const tps = Object.values(models).reduce((n, x) => n + x.tps, 0);
    for (const x of Object.values(models)) x.share = tps ? Math.round(x.tps / tps * 100) : 0;
    const a = routes.filter(r => r.via.includes(GW)), st = { 'jwt-auth': `${fmtN(sumOf(a))} ok`, 'credential-inject': `${fmtN(sumOf(a.filter(r => r.kind === 'mcp' && !r.bypass && !r.denied)))} added` };
    Object.assign(out, { models, gateways: m.gateways.map(g => ({ ...g, policies: g.policies.map(p => ({ ...p, stat: st[p.name] || p.stat })) })) });
  }
  return out;
}

function useModel(base) {
  BASE = base; ALLROUTES = base.routes;
  if (CTX && !base.agents.some(a => a.id === CTX)) CTX = null;
  const m = scopeModel(base, CTX);
  M = m;
  D = { gateways: m.gateways, tools: m.tools };
  SERVERS = Object.keys(m.tools); NTOOLS = SERVERS.reduce((n, s) => n + m.tools[s].length, 0);
  DEST = m.dests; ROUTES = m.routes; SUB = m.sub; EVENTS = m.events; FIXES = m.fixes; WIDE = m.wide;
  BY = { agent: new Map(), to: new Map(), tool: new Map() };
  const put = (x, k, v) => { const l = x.get(k); if (l) l.push(v); else x.set(k, [v]); };
  for (const r of ROUTES) { put(BY.agent, r.agent, r); put(BY.to, r.to, r); put(BY.tool, r.to + ':' + r.item, r); }
  const shortInst = iss => {
    if (!iss) return m.cluster || 'default';
    try { const h = new URL(iss).hostname; return h.split('.')[0] || h; } catch { return iss.replace('spiffe://', '').split('/')[0] || iss; }
  };
  const nameMap = new Map();
  for (const a of m.agents) {
    const sp = a.identity?.spiffeId ? a.identity.spiffeId.replace('spiffe://', '').split('/')[0] : '';
    const iss = a.issuer || a.identity?.issuer || sp || m.cluster || 'default';
    const inst = a.instance || shortInst(iss);
    a.issuer = iss; a.instance = inst; a.instanceKey = `${iss}/${a.namespace}/${a.name}`;
    const nk = `${a.namespace}/${a.name}`;
    const set = nameMap.get(nk) || new Set(); set.add(inst); nameMap.set(nk, set);
  }
  for (const a of m.agents) {
    const nk = `${a.namespace}/${a.name}`;
    a.nameClash = (nameMap.get(nk)?.size || 0) > 1;
  }
  AGENTS = m.agents.map(a => {
    const k = window.hashOf(a.id);
    COL[a.id] = m.colours?.[a.id] || HUES[k % HUES.length];
    ART[a.id] = m.art?.[a.id] || ARTS[k % ARTS.length];
    AICON[a.id] = m.icons?.[a.id] || 'bot';
    RUNTIME[a.id] = a.runtime;
    const r = routesOf(a.id);
    return { ...a, c: COL[a.id], calls: callsOf(r), denied: denOf(r), bypass: callsOf(r.filter(x => x.bypass)), all: m.ctx ? m.stat[a.id] || NOSTAT : null, get running() { return SUB.actors[this.id].running; } };
  });
  A = Object.fromEntries(AGENTS.map(a => [a.id, a]));
  FLEET = m.fleet;
  TOTAL = callsOf(ROUTES); DENIED = denOf(ROUTES); TOOLCALLS = sum(isMCP);
}

/* Live can report several gateways. The example fleet shares a single gateway. */
const GW = 'gw-a';
const CARRY = { llm: 'LLM', mcp: 'MCP', a2a: 'A2A' };
const carries = g => Object.keys(CARRY).filter(k => !g.carries?.length || g.carries.includes(k)).map(k => CARRY[k] || k).join(', ').replace(/, ([^,]*)$/, ' and $1');
const gwLabel = g => g.name === 'agentgateway' ? 'agentgateway' : `agentgateway · ${g.name}`;

/* ---------- Party: the prototype's sample data, simulated ---------- */
const SAMPLE_AGENTS = {
  'invoice-triage': ['kagent', 'finance', 'doc', HUES[0]], 'refund-assistant': ['kagent', 'refund', 'undo', HUES[1]], 'credit-analyst': ['LangGraph', 'analyst', 'chart', HUES[2]],
  'fraud-screener': ['kagent on Agent Substrate', 'guard', 'shield', HUES[3]], 'ticket-router': ['CrewAI', 'support', 'ticket', HUES[4]],
};
const SAMPLE_GW = {
  'gw-a': { short: 'in cluster', carries: ['llm', 'mcp', 'a2a'], sub: 'in sample environment', how: 'found through Gateway API', latency: '3 ms' },
};
const SAMPLE_POLICY = {
  'jwt-auth': 'Checks the identity token on every request before anything else runs.', 'credential-inject': 'Adds the credential a tool needs, so agents never hold it.',
  'tool-authz': 'Decides which agent may call which MCP tool. Refused calls stop here.', 'prompt-guard': 'Screens prompts and replies for content that should not pass.',
  'provider-keys': 'Holds the model provider keys. Agents never see them.', 'model-routing': 'Maps aliases such as chat-default and fast to real models.',
  'rate-limit': 'Limits how fast each agent can send requests, and the request rate to each provider.', 'token-budget': 'Counts tokens and refuses calls once a budget is used up.',
};
const partyCache = new Map();
function partyModel(n) {
  const cacheKey = n;
  if (partyCache.has(cacheKey)) return partyCache.get(cacheKey);
  const S = window.SAMPLE, extra = n > 5 ? window.makeFleet(n) : { agents: [], routes: [] };
  const routes = S.routes.concat(S.a2a, extra.routes).map(r => ({ ...r, kind: r.to.startsWith('llm-') ? 'llm' : S.tools[r.to] ? 'mcp' : 'a2a', bypass: !r.via.length && r.kind !== 'egress' }));
  const sampleInstances = [...new Set(S.agents.map(a => a.instance).filter(Boolean))];
  const all = S.agents.concat(extra.agents).map((a, i) => {
    const generated = i >= S.agents.length && sampleInstances.length > 1
      ? sampleInstances[(i - S.agents.length) % sampleInstances.length] : null;
    const instance = a.instance || generated || 'cluster-a';
    const source = S.agents.find(x => x.instance === instance);
    return { id: a.id, name: a.name, namespace: a.namespace, runtime: SAMPLE_AGENTS[a.id]?.[0] || a.runtime, issuer: a.issuer || (generated && source?.issuer) || 'https://cluster-a.idp.example.com', instance };
  });
  const sample = k => Object.fromEntries(Object.entries(SAMPLE_AGENTS).map(([id, v]) => [id, v[k]]));
  const dests = {
    'llm-a': { name: 'LLM provider A', sub: 'alias chat-default', icon: 'spark', type: 'llm' }, 'llm-b': { name: 'LLM provider B', sub: 'alias fast', icon: 'spark', type: 'llm' },
    'github-mcp': { name: 'github-mcp', sub: 'SaaS', icon: 'tool', type: 'mcp' }, 'ledger-mcp': { name: 'ledger-mcp', sub: 'sample environment', icon: 'tool', type: 'mcp' },
    'crm-mcp': { name: 'crm-mcp', sub: 'sample environment', icon: 'tool', type: 'mcp' }, 'kyc-agent': { name: 'kyc-agent', sub: 'remote agent', icon: 'bot', type: 'a2a' },
    'egress-tax.example.net': { name: 'tax.example.net', sub: 'allowed by atenet-egress', icon: 'link', type: 'egress' }, 'egress-paste.example.net': { name: 'paste.example.net', sub: 'blocked by atenet-egress', icon: 'link', type: 'egress' },
  };
  const sub = window.makeSubstrate(all, n);
  const m = {
    live: false, fleet: n, cluster: '', span: 'last hour', agents: all, routes, dests, tools: S.tools, sub,
    colours: sample(3), art: sample(1), icons: sample(2),
    gateways: S.gateways.map(g => ({ id: g.id, name: g.name, ...SAMPLE_GW[g.id], policies: g.policies.map(p => ({ ...p, text: SAMPLE_POLICY[p.name] })) })),
    lat: { 'llm-a': '1.62 s', 'llm-b': '480 ms', 'github-mcp': '340 ms', 'ledger-mcp': '212 ms', 'crm-mcp': '188 ms', 'kyc-agent': '1.9 s' },
    models: { 'model-large': { dest: 'llm-a', sub: 'alias chat-default', tps: 742, share: 58, seed: 1.3 }, 'model-reasoning': { dest: 'llm-a', sub: 'requested by name, no alias', tps: 318, share: 25, seed: 3.9 },
      'model-small': { dest: 'llm-b', sub: 'alias fast', tps: 224, share: 17, seed: 5.2 }, 'model-medium': { dest: 'llm-b', sub: 'configured, idle', tps: 0, share: 0, seed: 7 } },
    tokens: { 'invoice-triage': 412600, 'refund-assistant': 88300, 'credit-analyst': 301200, 'fraud-screener': 200000, 'ticket-router': 64900, 'invoice-triage@cluster-b': 24100 },
    unavailable: [], traces: [], traceNote: '', p95: '1.84 s',
  };
  m.events = sampleEvents(extra, n);
  const held = CTX; CTX = null; // built once, from every agent
  useModel(m); // the fix texts read the totals
  for (const a of extra.agents) m.tokens[a.id] = callsOf(routesOf(a.id).filter(isLLM)) * 1180 + window.hashOf(a.id + 'fix') % 900;
  Object.assign(m, sampleFixes(extra));
  const st = policyStats();
  m.gateways.forEach(g => g.policies.forEach(p => { if (st[p.name]) p.stat = st[p.name]; }));
  partyCache.set(cacheKey, m); CTX = held;
  return m;
}
const BASE_EVENTS = [
  ['14:32:05', 'fraud-screener', 'LLM call denied', 'token-budget · agentgateway', 1, 'llm-b', 'model-small'],
  ['14:31:58', 'invoice-triage', 'ledger-mcp · create_invoice', 'allowed · 212 ms', 0, 'ledger-mcp', 'create_invoice'],
  ['14:31:44', 'ticket-router', 'github-mcp · add_comment', 'allowed · 340 ms', 0, 'github-mcp', 'add_comment'],
  ['14:31:30', 'refund-assistant', 'issue_refund denied', 'tool-authz · agentgateway', 1, 'ledger-mcp', 'issue_refund'],
  ['14:31:12', 'credit-analyst', 'Gateway bypass seen', 'direct to the provider', 2, 'llm-a', 'model-large'],
  ['14:30:57', 'credit-analyst', 'kyc-agent · A2A task', 'completed · 1.9 s', 0, 'kyc-agent', 'verify_customer'],
  ['14:30:41', 'fraud-screener', 'post_journal denied', 'tool-authz · agentgateway', 1, 'ledger-mcp', 'post_journal'],
  ['14:30:20', 'invoice-triage', 'chat-default → model-large', '1,902 tokens', 0, 'llm-a', 'model-large'],
  ['14:30:02', 'ticket-router', 'fast → model-small', '418 tokens', 0, 'llm-b', 'model-small'],
  ['14:29:13', 'fraud-screener', 'LLM call denied', 'token-budget · agentgateway', 1, 'llm-b', 'model-small'],
  ['14:27:50', 'fraud-screener', 'post_journal denied', 'tool-authz · agentgateway', 1, 'ledger-mcp', 'post_journal'],
  ['14:24:02', 'refund-assistant', 'create_issue denied', 'tool-authz · agentgateway', 1, 'github-mcp', 'create_issue'],
];
function sampleEvents(extra, n) {
  const l = extra.routes, step = Math.max(1, Math.floor(l.length / 4000)), pickd = l.filter((r, i) => i % step === 0 || r.denied);
  const R = window.seeded(99 + n);
  const gen = pickd.map(r => ({ r, s: Math.floor(R() * 2900) })).sort((a, b) => a.s - b.s).map(({ r, s }) => {
    const at = 14 * 3600 + 23 * 60 + 59 - s, tm = [at / 3600, at / 60 % 60, at % 60].map(v => String(Math.floor(v)).padStart(2, '0')).join(':');
    const llm = r.to.startsWith('llm-'), by = !r.via.length;
    return r.denied ? [tm, r.agent, llm ? 'LLM call denied' : `${r.item} denied`, `${r.denied.policy} · agentgateway`, 1, r.to, r.item]
      : by ? [tm, r.agent, 'Gateway bypass seen', 'direct to the provider', 2, r.to, r.item]
      : [tm, r.agent, llm ? `${r.ask} → ${r.item}` : `${r.to} · ${r.item}`, llm ? `${fmtN(200 + s % 1800)} tokens` : `allowed · ${120 + s % 300} ms`, 0, r.to, r.item];
  });
  return BASE_EVENTS.concat(gen);
}
/* Sample advisories. Each entry: kind, title, desc, fix location, before, after, evidence, severity, snippet. */
function sampleFixes(extra) {
  const fixes = {}, wide = [];
  const fix = (kind, title, desc, loc, before, after, evidence) => [kind, title, desc, loc, before, after, evidence, { 'Gateway bypass': 3, 'Tool access': 3, 'Token budget': 2, Credentials: 2 }[kind] || 1, ''];
  const n4 = (agent, item) => callsOf(routesOf(agent).filter(r => r.item === item));
  const gh = agentsIn(routesTo('github-mcp')).length;
  const used = new Set(routesOf('invoice-triage').filter(r => r.to === 'ledger-mcp' && !r.denied).map(r => r.item)).size;
  const all = D.tools['ledger-mcp'].length;
  fixes['invoice-triage'] = [fix('Token budget', 'No token limit on this agent', 'It uses the most model-large tokens and has no ceiling.', 'agentgateway', 'No daily token limit for invoice-triage.', 'A daily token limit for invoice-triage, with a warning at 90%.', `${fmtN(M.tokens['invoice-triage'])} tokens today, no budget`),
    fix('Unused tools', `Scope ledger-mcp to the ${used} tools it uses`, 'post_journal and issue_refund are reachable but never needed.', 'both', `All ${all} ledger-mcp tools are offered to the agent.`, `Only the ${used} tools it used in the last hour are offered and allowed.`, `${all} tools offered, ${used} used`)];
  fixes['refund-assistant'] = [fix('Tool access', `${reqs(n4('refund-assistant', 'issue_refund'))} for issue_refund denied`, 'Decide whether it should refund; then allow it or remove the tool.', 'both', 'The agent offers issue_refund. The gateway refuses every call.', 'Either tool-authz allows issue_refund, or the agent stops offering it.', `${reqs(n4('refund-assistant', 'issue_refund'))} for issue_refund denied by tool-authz`),
    fix('Tool access', `${reqs(n4('refund-assistant', 'create_issue'))} for create_issue denied`, 'The tool is offered to the agent but the gateway refuses it.', 'kagent', 'create_issue is in the agent tool list.', 'create_issue is removed from the agent tool list.', `${reqs(n4('refund-assistant', 'create_issue'))} for create_issue denied by tool-authz`)];
  const direct = callsOf(routesOf('credit-analyst').filter(r => r.bypass));
  fixes['credit-analyst'] = [fix('Gateway bypass', `${reqs(direct)} to an LLM skip agentgateway`, 'Point the agent at agentgateway and let its egress reach nothing else.', 'kagent', 'The agent holds a provider key and calls the model provider itself.', 'The agent calls agentgateway, which holds the key. Its egress allows only agentgateway.', `${reqs(direct)} direct to the provider`),
    fix('Model routing', 'Asks for model-reasoning by name', 'Add an alias so the model can be changed in one place.', 'agentgateway', 'The agent asks for model-reasoning directly.', 'The agent asks for an alias, and the gateway maps it to model-reasoning.', 'requests by model name')];
  fixes['fraud-screener'] = [fix('Token budget', 'Add a fallback for when the token budget is reached', 'Route to a smaller model at 90% so screening does not stop.', 'agentgateway', 'At 200,000 tokens every further model call is denied.', 'At 90% of budget, calls go to a smaller model.', 'budget used up'),
    fix('Tool access', 'Stop offering post_journal to this agent', 'Every attempt is denied. Remove it from the agent and keep the gateway rule.', 'both', 'post_journal is offered to the agent and denied by tool-authz.', 'post_journal is removed from the agent. The gateway rule stays.', `${reqs(n4('fraud-screener', 'post_journal'))} for post_journal denied`)];
  fixes['ticket-router'] = [fix('Credentials', `github-mcp token shared by ${fmtN(gh)} agents`, 'Issue a narrower credential for ticket work.', 'agentgateway', `One github-mcp token is added for all ${fmtN(gh)} agents.`, 'ticket-router gets its own token limited to issues and comments.', 'one token, shared with other agents')];
  for (const [server, key] of [['github-mcp', 'open_pull_request'], ['crm-mcp', 'update_contact']]) {
    const u = D.tools[server].filter(t => !routesTool(server, t).length);
    wide.push(fix('Unused tools', `${plural(u.length, server + ' tool')} never called`, `Including ${key}.`, 'agentgateway', `All ${u.length} are allowed for agents that reach ${server}.`, `All ${u.length} are removed from the allow list.`, `${plural(u.length, 'tool')} on ${server} with no requests`));
  }
  for (const a of extra.agents) {
    const R = routesOf(a.id), h = window.hashOf(a.id + 'fix'), f = [];
    const den = R.find(r => r.denied && isMCP(r)), llm = R.find(isLLM);
    if (den) f.push(fix('Tool access', `${reqs(den.calls)} for ${den.item} denied`, `${den.to} offers it, and tool-authz refuses it.`, h % 2 ? 'kagent' : 'both', `${den.item} is in the agent tool list.`, `${den.item} is removed from the agent tool list.`, `${reqs(den.calls)} denied`));
    if (llm.denied) f.push(fix('Token budget', 'Token budget reached', 'Add a fallback to a smaller model.', 'agentgateway', 'Further model calls are denied.', 'At 90% of budget, calls go to a smaller model.', `${reqs(llm.calls)} denied`));
    else if (llm.calls > 15 && h % 3 === 0) f.push(fix('Token budget', 'No token limit on this agent', `${reqs(llm.calls)} to ${llm.item} with no ceiling.`, 'agentgateway', 'No daily token limit.', 'A daily token limit with a warning at 90%.', 'no budget'));
    if (llm.bypass) f.push(fix('Gateway bypass', `${reqs(llm.calls)} to an LLM skip agentgateway`, 'Point the agent at agentgateway and let its egress reach nothing else.', 'kagent', 'The agent calls the model provider itself.', 'The agent calls agentgateway. Its egress allows only agentgateway.', `${reqs(llm.calls)} direct`));
    const tool = R.find(r => isMCP(r) && !r.denied);
    if (tool && h % 17 === 1) f.push(fix('Unused tools', `Scope ${tool.to} to the tools it uses`, `It is offered all ${D.tools[tool.to].length} tools on ${tool.to}.`, 'both', 'Every tool is offered to the agent.', 'Only the tools it uses are offered and allowed.', `${D.tools[tool.to].length} tools offered`));
    if (tool && h % 53 === 3) f.push(fix('Credentials', `${tool.to} token is shared`, 'Issue a narrower credential for this agent.', 'agentgateway', 'One token is shared by many agents.', 'The agent gets its own token.', 'one token, shared'));
    if (f.length) fixes[a.id] = f;
  }
  return { fixes, wide };
}

/* ---------- Live: /api/v5 ---------- */
const SPANS = { '1h': 'last hour', '24h': 'last 24 hours', '7d': 'last 7 days', '30d': 'last 30 days', custom: 'custom period' };
const msText = ms => !ms ? 'n/a' : ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : Math.round(ms) + ' ms';
function liveModel(v) {
  const dests = {}, tools = {};
  for (const l of v.llms) dests[l.id] = { name: 'LLM · ' + l.name, sub: l.backend || 'provider behind the gateway', icon: 'spark', type: 'llm' };
  for (const s of v.servers) {
    tools[s.id] = s.tools;
    dests[s.id] = { name: s.name, sub: s.viaGateway ? 'MCP via agentgateway' : 'MCP, direct in cluster', icon: 'tool', type: 'mcp', allowed: s.allowed };
  }
  for (const r of v.routes) {
    if (dests[r.to]) continue;
    if (r.to.startsWith('a2a-')) dests[r.to] = { name: r.to.slice(4), sub: 'agent, over A2A', icon: 'bot', type: 'a2a' };
    else if (r.bypass) dests[r.to] = { name: r.item, sub: 'reached without agentgateway', icon: 'link', type: 'bypass' };
    else if (r.kind === 'egress') { const R = v.routes.filter(x => x.to === r.to), den = R.filter(x => x.denied).length; dests[r.to] = { name: r.item, sub: !den ? 'allowed by atenet-egress' : den === R.length ? 'blocked by atenet-egress' : 'partly blocked by atenet-egress', icon: 'link', type: 'egress' }; }
    else dests[r.to] = { name: r.to, sub: r.kind, icon: r.kind === 'llm' ? 'spark' : 'tool', type: r.kind };
  }
  for (const r of v.routes) {
    if (r.historicalGateway && dests[r.to]) dests[r.to] = { ...dests[r.to], name: 'History: agentgateway', sub: 'earlier requests to agentgateway', historicalGateway: true };
  }
  const gateways = v.gateways.map(g => ({
    ...g, short: g.kind === 'external' ? 'standalone' : 'in cluster', sub: (g.kind === 'external' ? (g.detail || 'standalone agentgateway').replace('standalone agentgateway', 'home lab') : g.detail || '').replace(/\bMac[ -]mini\b/gi, 'home lab'), how: g.kind === 'external' ? 'registered in the external-gateways ConfigMap' : 'found through Gateway API',
    policies: g.policies.map(p => ({ name: p.name, type: p.type, routes: p.routes || [], stat: p.denied ? `${p.denied} denied` : '' })),
  }));
  const sub = { pools: [], workers: [], actors: {} };
  for (const p of v.pools) {
    const pool = { id: p.id, runtimeClass: p.runtimeClass || 'not recorded', workers: [] };
    for (const w of p.workers) {
      const slots = Array(Math.max(w.capacity, w.agents.length)).fill(null);
      w.agents.forEach((a, i) => { slots[i] = a; });
      const wk = { id: w.id, pool: p.id, slots, used: w.used, cpu: w.cpu, memory: w.memory };
      pool.workers.push(wk); sub.workers.push(wk);
    }
    sub.pools.push(pool);
  }
  for (const a of v.agents) {
    const wk = sub.workers.find(w => w.id === a.worker), slot = wk ? wk.slots.indexOf(a.id) : -1;
    sub.actors[a.id] = { worker: wk ? wk.id : null, slot: slot < 0 ? null : slot, running: a.running, since: a.since, resumeMs: a.resumeMs || 0, pool: sub.pools.find(p => p.id === a.pool || p.id.endsWith('/' + a.pool))?.id || null };
  }
  const events = v.events.map(e => [hhmmss(e.ts), e.agent, e.title, [e.detail, e.ms ? msText(e.ms) : '', e.tokens ? e.tokens.toLocaleString('en-GB') + ' tokens' : ''].filter(Boolean).join(' · '), e.kind, e.to || '', e.item || '', e.traceId || '', e.ms || 0, e.tokens || 0, e.spanId || '', e.session || '', e.ts || '', e.agentId ? { agent: e.agentId, uid: e.agentUid || '', session: e.agentSession || '', source: e.identitySource || '' } : e.identitySource ? { agent: '', uid: '', session: '', source: e.identitySource } : null, e.caller || null]);
  const fixes = {}, wide = [];
  for (const x of v.advisories) {
    const f = [x.kind, x.title, x.desc, x.loc, x.before, x.after, x.evidence, x.sev, x.yaml || ''];
    if (x.who === 'wide') wide.push(f); else (fixes[x.who] ||= []).push(f);
  }
  const total = v.models.reduce((n, x) => n + x.total, 0);
  const llmRoute = new Map(v.routes.filter(r => r.kind === 'llm').map(r => [r.item, r.to]));
  const models = {};
  v.models.forEach((x, i) => { models[x.model || 'model not recorded'] = { dest: llmRoute.get(x.model) || v.llms[0]?.id, sub: `${fmtN(x.calls)} model calls${x.unreported ? `, ${fmtN(x.unreported)} with no usage reported` : ''}`, tokens: x.total, share: total ? Math.round(x.total / total * 100) : 0, seed: i + 1 }; });
  // Models seen at the gateway but with no token record in ClickHouse.
  for (const r of v.routes) if (r.kind === 'llm' && !models[r.item]) models[r.item] = { dest: r.to, sub: 'no token record for this name', tokens: 0, share: 0, seed: 9 };
  return {
    live: true, fleet: v.agents.length, cluster: v.cluster, range: v.range, span: SPANS[v.range], agents: v.agents, routes: v.routes.map(r => ({ ...r, ask: r.item })), dests, tools, sub, gateways, events, fixes, wide,
    lat: Object.fromEntries(Object.entries(v.p95By).map(([k, x]) => [k, msText(x)])), p95: msText(v.p95Ms), p95Calls: v.p95Calls, models,
    tokens: Object.fromEntries(v.agents.filter(a => a.tokens).map(a => [a.id, a.tokens.total])), tokenTotal: v.tokens, series: v.series,
    unavailable: v.unavailable, traces: v.traces, traceNote: v.traceNote || '', sources: v.sources, eventTotal: v.eventTotal, at: v.generatedAt, llms: v.llms, registryError: v.gatewayRegistryError || '', checks: v.identityChecks || [],
  };
}
