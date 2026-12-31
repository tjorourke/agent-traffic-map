/* The sums behind the Factory tools. No DOM, so node can test it. Real and Simulated data have the
   same shape, and nothing here makes up a figure: what a record does not say stays empty. */
(function (root) {
  const DAY = 86400000, HOUR = 3600000;
  const sum = (l, f) => l.reduce((n, x) => n + (f(x) || 0), 0);
  const uniq = l => [...new Set(l)];
  const group = (l, f) => { const m = new Map(); for (const x of l) { const k = f(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; };
  const short = s => String(s || '').split('/').pop();
  const sessionOf = sub => (/^actor\/[^/]+\/(.+)$/.exec(sub || '') || [])[1] || '';

  const isGateway = s => s.scope === 'agentgateway';
  /* A gateway's server span is one request; its outbound children repeat it. */
  const isCall = s => isGateway(s) && !!s.route;

  function kindOf(s) {
    const r = short(s.route);
    if (s.protocol === 'llm' || s.model || r.startsWith('llm')) return 'llm';
    if (s.protocol === 'a2a' || r.includes('a2a')) return 'a2a';
    if (s.protocol === 'mcp' || s.method || r.startsWith('mcp') || /mcp/.test(s.route)) return 'mcp';
    return 'http';
  }

  const REFUSALS = new Set(['JwtAuth', 'APIKeyAuth', 'Guardrail', 'RateLimit', 'Authorization', 'ExtAuth', 'BudgetExceeded', 'CSRF', 'Budget']);
  function outcome(s) {
    const code = +s.status || 0;
    if (code === 401 || code === 403 || code === 429 || s.budget === 'true' || (s.reason && REFUSALS.has(s.reason))) return 'denied';
    if (code >= 400 || s.failed || s.mcperr) return 'error';
    return 'ok';
  }
  const why = s => s.reason || (s.budget === 'true' ? 'token budget' : s.status >= 400 ? 'HTTP ' + s.status : '');

  /* agentOf: trace id -> agent, from the agent's own spans first, then the sandbox that signed the call. */
  function index(records) {
    const spans = records.spans || [], sessions = { ...(records.sessions || {}) };
    for (const s of spans) if (!isGateway(s) && s.conv) sessions['session-' + s.conv] = s.svc;
    const traces = group(spans.filter(s => s.trace), s => s.trace);
    const agentOf = new Map();
    for (const [id, list] of traces) {
      const own = list.filter(s => !isGateway(s)).sort((a, b) => a.t - b.t)[0];
      const signed = list.map(s => sessions[sessionOf(s.sub || s.user)]).find(Boolean);
      const a = own?.svc || signed;
      if (a) agentOf.set(id, a);
    }
    const calls = spans.filter(isCall).map(s => {
      const signed = sessions[sessionOf(s.sub || s.user)];
      const who = signed || agentOf.get(s.trace) || (s.key ? 'key:' + s.key : 'caller not identified');
      const kind = kindOf(s);
      let target = short(s.route);
      if (kind === 'a2a') target = (/\/agents\/[^/]+\/([^/]+)/.exec(s.path || '') || [])[1] || target;
      if (kind === 'mcp' && s.target) target = s.target;
      return { t: s.t, trace: s.trace, span: s.span, parent: s.parent, gw: s.svc || 'agentgateway', agent: who, identified: !!(signed || agentOf.get(s.trace)), kind,
        route: short(s.route), target, tool: s.tool || '', method: s.method || '', model: s.model || '', status: +s.status || 0,
        outcome: outcome(s), reason: why(s), ms: s.ms || 0, in: s.in || 0, out: s.out || 0, cost: s.cost || 0, key: s.key || '',
        sub: s.sub || '', endpoint: s.endpoint || '' };
    }).sort((a, b) => a.t - b.t);
    // A gateway forwarding a request to another gateway produces nested spans.
    // Keep independent requests in the same trace separate.
    const forwarded = new Set(calls.filter(c => c.kind === 'llm' && c.parent).map(c => c.trace + '/' + c.parent));
    for (const c of calls) c.counted = !(c.kind === 'llm' && forwarded.has(c.trace + '/' + c.span));
    return { spans, sessions, traces, agentOf, calls, events: records.events || [], records };
  }

  /* ---------- one agent ---------- */
  /* Who made a call, in the order index() tries: the sandbox subject that signed it (jwt.sub or
     agentgateway.user, actor/<space>/<session>, looked up in the session table), then the agent whose own span
     shares the trace id. A call with neither is nobody's, whatever key it carried. */
  const actorAgent = ix => {
    const m = new Map(Object.entries(ix.sessions));
    for (const l of ix.records.lifecycle || []) if (l.template && !m.has(l.actor)) m.set(l.actor, l.template.replace(/-[0-9a-f]{12}$/, ''));
    return m;
  };
  /* The same index held to one agent: its calls, the traces it took part in, its own spans, its egress and
     credential events, its sandboxes. A trace is kept whole, so a waterfall still shows the full request. */
  function scope(ix, agent) {
    if (!agent) return ix;
    const calls = ix.calls.filter(c => c.agent === agent), spanIds = new Set(calls.map(c => c.span)), ids = new Set(calls.map(c => c.trace));
    for (const [id, a] of ix.agentOf) if (a === agent) ids.add(id);
    for (const s of ix.spans) if (!isGateway(s) && s.svc === agent && s.trace) ids.add(s.trace);
    const traces = new Map([...ix.traces].filter(([id]) => ids.has(id)));
    const who = actorAgent(ix);
    const records = { ...ix.records, lifecycle: (ix.records.lifecycle || []).filter(l => who.get(l.actor) === agent), resumes: (ix.records.resumes || []).filter(r => who.get(r.actor) === agent) };
    return { ...ix, agent, full: ix, calls, traces, records, spans: ix.spans.filter(s => isGateway(s) ? spanIds.has(s.span) : s.svc === agent),
      agentOf: new Map([...ix.agentOf].filter(([id]) => ids.has(id))), events: ix.events.filter(e => e.agent === agent) };
  }
  /* What the filter cannot place: calls no agent can be named for, and how many of them carried only a key name. */
  function unplaced(ix) {
    const l = ix.calls.filter(c => !c.identified);
    return { total: l.length, keyed: l.filter(c => c.key).length, byGateway: [...group(l, c => c.gw)].map(([gw, x]) => ({ gw, n: x.length, keyed: x.filter(c => c.key).length })) };
  }

  /* ---------- request waterfall ---------- */
  function stageOf(s) {
    if (s.kind === 'egress') return 'egress';
    if (s.kind === 'cred') return 'credential';
    if (!isGateway(s)) return /tool/.test(s.name) ? 'mcp' : /generate_content|chat/.test(s.name) ? 'llm' : 'agent';
    const k = kindOf(s);
    return k === 'llm' ? 'llm' : k === 'mcp' ? 'mcp' : k === 'a2a' ? 'agent' : 'gateway';
  }
  function waterfall(ix, id) {
    const list = [...(ix.traces.get(id) || [])];
    for (const e of ix.events) if (e.trace === id) list.push({ t: e.t - (e.ms || 0), ms: e.ms || 0, kind: e.kind, name: e.kind === 'egress' ? 'egress to ' + e.host : 'credential resolved', svc: e.kind === 'egress' ? 'atenet-egress' : 'k8s-credential-provider', span: 'ev' + e.t + e.host, verdict: e.verdict, reason: e.verdict === 'block' ? e.detail : '' });
    if (!list.length) return null;
    list.sort((a, b) => a.t - b.t || (b.ms || 0) - (a.ms || 0));
    const byId = new Map(list.map(s => [s.span, s]));
    const depth = s => { let d = 0, p = byId.get(s.parent); const seen = new Set(); while (p && d < 10 && !seen.has(p)) { seen.add(p); d++; p = byId.get(p.parent); } return d; };
    const start = Math.min(...list.map(s => s.t)), end = Math.max(...list.map(s => s.t + (s.ms || 0)));
    const rows = list.map(s => {
      // Self time: what no shorter step inside it accounts for. A forwarding hop often is not the parent of what it waits on.
      const end_ = s.t + (s.ms || 0);
      let used = 0, edge = s.t;
      for (const k of list) {
        if (k === s || (k.ms || 0) >= (s.ms || 0) || k.kind === 'egress') continue;
        const lo = Math.max(k.t, edge), hi = Math.min(k.t + (k.ms || 0), end_);
        if (k.t < end_ && hi > lo) { used += hi - lo; edge = hi; }
      }
      const denied = s.verdict === 'block' || (isGateway(s) && outcome(s) === 'denied');
      const error = !denied && (s.failed || (isGateway(s) && outcome(s) === 'error'));
      const guard = s.guard ? (/^(reject|block)$|"reject"|"block"/.test(s.guard) ? 'guardrail rejected' : 'guardrail passed') : '';
      return { span: s.span, name: s.name, svc: s.svc, gw: isGateway(s) ? s.svc : '', stage: stageOf(s), depth: depth(s), at: s.t - start, ms: s.ms || 0,
        self: Math.max(0, (s.ms || 0) - used), denied, error, reason: denied || error ? (s.reason || why(s)) : '', guard };
    });
    const slowest = rows.reduce((m, r) => !m || r.self > m.self ? r : m, null);
    return { id, start, total: Math.max(1, end - start), rows, slowest: slowest?.span, deniedAt: rows.find(r => r.denied)?.span || null,
      agent: ix.agentOf.get(id) || '', gateways: uniq(rows.map(r => r.gw).filter(Boolean)) };
  }
  /* Traces worth listing, newest first. */
  function traceList(ix, limit = 100) {
    const out = [];
    for (const [id, list] of ix.traces) {
      const calls = list.filter(isCall);
      if (!calls.length) continue;
      const gws = uniq(calls.map(s => s.svc || 'agentgateway'));
      out.push({ id, t: Math.min(...list.map(s => s.t)), spans: list.length, gateways: gws, agent: ix.agentOf.get(id) || (calls[0].key ? 'key:' + calls[0].key : ''),
        what: uniq(calls.map(s => kindOf(s) === 'llm' ? 'LLM ' + (s.model || '') : short(s.route) + (s.tool ? ' ' + s.tool : ''))).slice(0, 3).join(', '),
        denied: calls.some(s => outcome(s) === 'denied'), error: calls.some(s => outcome(s) === 'error'), ms: Math.max(...list.map(s => (s.ms || 0))) });
    }
    return out.sort((a, b) => b.t - a.t).slice(0, limit);
  }

  /* ---------- time travel ---------- */
  /* The configuration at a moment: the last snapshot taken at or before it. */
  const snapAt = (snaps, t) => [...snaps].reverse().find(s => Date.parse(s.at) <= t) || null;
  function diff(a, b) {
    const out = [];
    for (const k of uniq([...Object.keys(a || {}), ...Object.keys(b || {})]).sort()) {
      const [kind, ns, ...name] = k.split('/');
      const change = !(k in a) ? 'added' : !(k in b) ? 'removed' : a[k] !== b[k] ? 'changed' : '';
      if (change) out.push({ key: k, kind, ns, name: name.join('/'), change });
    }
    return out;
  }
  /* What can still be said about a moment before snapshots began: objects created or rewritten since. */
  function sinceObjects(objects, from, to) {
    return objects.filter(o => Date.parse(o.changed) > from && Date.parse(o.changed) <= to)
      .map(o => ({ key: `${o.kind}/${o.namespace}/${o.name}`, kind: o.kind, ns: o.namespace, name: o.name, change: Date.parse(o.created) > from ? 'added' : 'changed' }));
  }
  const latestChange = objects => [...(objects || [])].sort((a, b) => Date.parse(b.changed) - Date.parse(a.changed))[0] || null;

  /* ---------- incident ---------- */
  function incident(ix, config, workers, from) {
    const bad = ix.calls.filter(c => c.t >= from && c.outcome !== 'ok');
    const blocked = ix.events.filter(e => e.t >= from && e.verdict === 'block');
    const full = (workers || []).filter(w => w.capacity > 0 && w.used >= w.capacity);
    const agents = uniq(bad.map(c => c.agent).concat(blocked.map(e => e.agent).filter(Boolean)));
    return { agents: agents.map(a => ({ agent: a, denied: bad.filter(c => c.agent === a && c.outcome === 'denied').length, errors: bad.filter(c => c.agent === a && c.outcome === 'error').length, egress: blocked.filter(e => e.agent === a).length, last: Math.max(...bad.filter(c => c.agent === a).map(c => c.t), ...blocked.filter(e => e.agent === a).map(e => e.t)) })).sort((a, b) => b.last - a.last),
      denials: bad.filter(c => c.outcome === 'denied').reverse(), errors: bad.filter(c => c.outcome === 'error').reverse(), blocked, full, change: latestChange(config?.objects) };
  }

  /* ---------- identity path ---------- */
  function identityPath(ix, agent) {
    const mine = ix.calls.filter(c => c.agent === agent);
    const signed = mine.filter(c => sessionOf(c.sub));
    const creds = ix.events.filter(e => e.kind === 'cred' && e.agent === agent);
    const user = ix.calls.filter(c => c.kind === 'a2a' && c.target === agent && c.outcome !== 'denied');
    const tools = uniq(mine.filter(c => c.kind === 'mcp' && c.tool).map(c => c.target + ' · ' + c.tool));
    return [
      { id: 'sign-in-issuer', name: 'sign-in-issuer', what: 'signs the user in', n: user.length, evidence: user.length ? `${user.length} A2A calls to this agent passed the Keycloak JWT policy` : 'no user-signed call recorded' },
      { id: 'workload-issuer', name: 'workload-issuer', what: 'issues the sandbox identity', n: signed.length, evidence: signed.length ? `${signed.length} gateway calls signed as this agent's sandbox` : 'no sandbox-signed call recorded' },
      { id: 'k8s-credential-provider', name: 'k8s-credential-provider', what: 'supplies Secrets (atenet-egress injects)', n: creds.length, evidence: creds.length ? `${creds.length} credential resolutions` : 'no credential resolution recorded' },
      { id: 'tool', name: 'tool', what: tools.slice(0, 3).join(', ') || 'MCP tools', n: tools.length, evidence: tools.length ? `${tools.length} tools called` : 'no tool call recorded' },
    ];
  }

  /* ---------- cost ---------- */
  function spend(ix, from, to) {
    const minutes = Math.max(1, (to - from) / 60000), by = new Map();
    for (const c of ix.calls) {
      if (c.kind !== 'llm' || !c.counted || c.t < from || c.t > to) continue;
      const x = by.get(c.agent) || { agent: c.agent, cost: 0, tokens: 0, calls: 0, priced: 0 };
      x.cost += c.cost; x.tokens += c.in + c.out; x.calls++; x.priced += c.cost > 0 ? 1 : 0; by.set(c.agent, x);
    }
    // Agents whose tokens only their own spans report.
    for (const s of ix.spans) {
      if (isGateway(s) || s.t < from || s.t > to || !(s.in || s.out) || !/generate_content|chat/.test(s.op || s.name)) continue;
      if (ix.calls.some(c => c.trace === s.trace && c.kind === 'llm' && (c.in || c.out))) continue;
      const x = by.get(s.svc) || { agent: s.svc, cost: 0, tokens: 0, calls: 0, priced: 0 };
      x.tokens += (s.in || 0) + (s.out || 0); x.calls++; by.set(s.svc, x);
    }
    const rows = [...by.values()].map(x => ({ ...x, costPerMin: x.cost / minutes, tokensPerMin: x.tokens / minutes }));
    const priced = sum(rows, r => r.cost) > 0;
    const value = r => priced ? r.costPerMin : r.tokensPerMin;
    const max = Math.max(0, ...rows.map(value));
    rows.forEach(r => { r.heat = max ? value(r) / max : 0; });
    return { rows: rows.sort((a, b) => value(b) - value(a)), priced, max };
  }

  /* ---------- budgets and forecast ---------- */
  function forecast(ix, teamOf, now) {
    const d = new Date(now), monthStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1), monthEnd = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    const llm = ix.calls.filter(c => c.kind === 'llm' && c.counted && c.outcome === 'ok' && c.t >= monthStart && c.t <= now);
    const first = llm.length ? llm[0].t : now;
    const days = Math.max(1, (now - first) / DAY), left = Math.max(0, (monthEnd - now) / DAY);
    const roll = key => [...group(llm, key)].map(([name, l]) => {
      const tokens = sum(l, c => c.in + c.out), cost = sum(l, c => c.cost);
      return { name, tokens, cost, calls: l.length, perDay: tokens / days, projected: Math.round(tokens + tokens / days * left), projectedCost: cost + cost / days * left };
    }).sort((a, b) => b.tokens - a.tokens);
    return { from: first, days, daysLeft: left, monthEnd, teams: roll(c => teamOf(c.agent)), agents: roll(c => c.agent), models: roll(c => c.model || 'model not recorded') };
  }

  /* ---------- anomalies ---------- */
  function anomalies(ix, now, windowMs = DAY) {
    const cut = now - windowMs, out = [];
    const everyone = uniq(ix.calls.map(c => c.agent).concat(ix.events.map(e => e.agent).filter(Boolean)));
    for (const agent of everyone) {
      const calls = ix.calls.filter(c => c.agent === agent), past = calls.filter(c => c.t < cut), recent = calls.filter(c => c.t >= cut);
      const egP = ix.events.filter(e => e.kind === 'egress' && e.agent === agent && e.t < cut), egR = ix.events.filter(e => e.kind === 'egress' && e.agent === agent && e.t >= cut);
      if (!past.length && !egP.length) continue; // nothing to compare with
      const span = Math.max(1, (cut - Math.min(...past.map(c => c.t), ...egP.map(e => e.t))) / windowMs);
      const add = (type, title, baseline, seen, call) => out.push({ agent, type, title, baseline, seen, trace: call?.trace || '', t: call?.t || now });
      const tok = l => sum(l.filter(c => c.counted), c => c.in + c.out);
      const base = tok(past) / span, nowTok = tok(recent);
      if (nowTok > 1000 && nowTok > 3 * base) add('tokens', 'Token use is far above its baseline', `${Math.round(base).toLocaleString('en-GB')} per window`, `${nowTok.toLocaleString('en-GB')}`, recent.find(c => c.in));
      const known = new Set(past.filter(c => c.tool).map(c => c.target + ' · ' + c.tool));
      for (const t of uniq(recent.filter(c => c.tool).map(c => c.target + ' · ' + c.tool))) if (known.size && !known.has(t)) add('tools', 'A tool it has not used before', `${known.size} known tools`, t, recent.find(c => c.target + ' · ' + c.tool === t));
      const rate = l => l.length ? l.filter(c => c.outcome === 'denied').length / l.length : 0;
      if (recent.length >= 3 && rate(recent) > rate(past) + .2) add('denials', 'More of its calls are being refused', `${Math.round(rate(past) * 100)}% refused`, `${Math.round(rate(recent) * 100)}% refused`, [...recent].reverse().find(c => c.outcome === 'denied'));
      const hosts = new Set(egP.map(e => e.host));
      for (const h of uniq(egR.map(e => e.host))) if (hosts.size && !hosts.has(h)) add('egress', 'A new egress destination', `${hosts.size} known destinations`, h, egR.find(e => e.host === h));
    }
    return out.sort((a, b) => b.t - a.t);
  }

  /* ---------- credential blast radius ---------- */
  function credentials(config) {
    const m = new Map();
    const add = (secret, h) => { if (!m.has(secret)) m.set(secret, []); m.get(secret).push(h); };
    for (const o of config.objects || []) for (const u of o.secrets || []) add(u.secret, { type: o.kind, ns: o.namespace, name: o.name, key: u.key || '', via: u.via });
    for (const w of config.workloads || []) for (const u of w.secrets) add(u.secret, { type: 'Workload', ns: w.namespace, name: w.app, key: u.key || '', via: u.via });
    return [...m].map(([secret, holders]) => ({ secret, holders })).sort((a, b) => a.secret.localeCompare(b.secret));
  }
  function blast(config, ix, secret) {
    const holders = credentials(config).find(c => c.secret === secret)?.holders || [];
    const objects = config.objects || [];
    const of = kind => objects.filter(o => o.kind === kind);
    const agents = new Map(), servers = new Set(), providers = new Set(), egress = new Set();
    const addAgent = (name, why) => { if (!agents.has(name)) agents.set(name, why); };
    for (const h of holders) {
      if (h.type === 'ModelConfig') {
        for (const a of of('Agent')) if (a.namespace === h.ns && a.spec?.template?.inline?.modelConfig?.name === h.name) addAgent(a.name, `its model config ${h.name}`);
        const url = objects.find(o => o.kind === 'ModelConfig' && o.name === h.name && o.namespace === h.ns)?.spec?.openAI?.baseUrl;
        if (url) providers.add('LLM via ' + url.replace(/^https?:\/\//, '').split('/')[0]);
      }
      if (h.type === 'Agent') addAgent(h.name, h.via);
      if (h.type === 'Workload') servers.add(h.ns + '/' + h.name);
      if (h.type === 'RemoteMCPServer') servers.add(h.ns + '/' + h.name);
      if (h.type === 'EgressPolicy' || h.type === 'EnterpriseEgressPolicy') {
        for (const d of o2(objects, h)?.spec?.destinations || []) egress.add(d.origin);
        for (const a of of('Agent')) if (a.namespace === h.ns) addAgent(a.name, `egress policy ${h.name} in ${h.ns}`);
      }
      if (h.type === 'AgentgatewayPolicy' || h.type === 'EnterpriseAgentgatewayPolicy') {
        const p = o2(objects, h);
        for (const t of p?.spec?.targetRefs || []) {
          const be = of('AgentgatewayBackend').find(b => b.name === t.name);
          if (t.kind === 'AgentgatewayBackend') { const host = be?.spec?.ai?.provider?.host; providers.add(host ? `${t.name} (${host})` : t.name); }
          else providers.add(`${t.kind} ${t.name}`);
        }
      }
      if (h.type === 'AgentgatewayBackend') providers.add(h.name);
    }
    // Who can reach a server or route that holds it: agents that list it as a tool server, or have called it.
    const names = [...servers].map(s => s.split('/')[1].replace(/-mcp$/, ''));
    for (const a of of('Agent')) for (const t of a.spec?.template?.inline?.tools || []) { const s = t.mcp?.server?.name; if (s && names.includes(s)) addAgent(a.name, `uses MCP server ${s}`); }
    for (const c of ix.calls) if (c.identified && c.kind === 'mcp' && names.includes(c.target)) addAgent(c.agent, `has called ${c.target}`);
    const related = c => (c.identified && agents.has(c.agent)) || names.includes(c.target) || names.includes(c.route.replace(/^mcp-/, ''));
    const used = ix.calls.filter(c => c.outcome === 'ok' && related(c));
    const lastOf = a => Math.max(0, ...ix.calls.filter(c => c.agent === a && c.outcome === 'ok').map(c => c.t));
    return { secret, holders, agents: [...agents].map(([name, why]) => ({ name, why, last: lastOf(name) })), servers: [...servers], providers: [...providers], egress: [...egress], last: used.length ? used[used.length - 1].t : 0 };
  }
  const o2 = (objects, h) => objects.find(o => o.kind === h.type && o.namespace === h.ns && o.name === h.name);
  /* Named gateway keys seen in traces: who used each and when. */
  function keyUse(ix) {
    return [...group(ix.calls.filter(c => c.key), c => c.key)].map(([key, l]) => ({ key, calls: l.length, last: l[l.length - 1].t, routes: uniq(l.map(c => c.route)), models: uniq(l.map(c => c.model).filter(Boolean)), agents: uniq(l.filter(c => c.identified).map(c => c.agent)), denied: l.filter(c => c.outcome === 'denied').length }));
  }

  /* ---------- A2A delegation ---------- */
  function delegation(ix) {
    const edges = new Map();
    const add = (from, to, trace, t) => {
      if (!from || !to || from === to) return;
      const k = from + '>' + to, e = edges.get(k) || { from, to, n: 0, cost: 0, tokens: 0, traces: new Set(), last: 0 };
      e.n++; e.traces.add(trace); e.last = Math.max(e.last, t); edges.set(k, e);
    };
    for (const c of ix.calls) if (c.kind === 'a2a' && c.outcome === 'ok') add(c.identified ? c.agent : 'user or client', c.target.replace(/_/g, '-'), c.trace, c.t);
    for (const [id, list] of ix.traces) {
      const byId = new Map(list.map(s => [s.span, s]));
      for (const s of list) {
        if (isGateway(s)) continue;
        let p = byId.get(s.parent), hops = 0;
        while (p && isGateway(p) && hops++ < 8) p = byId.get(p.parent);
        if (p && p.svc !== s.svc) add(p.svc, s.svc, id, s.t);
      }
    }
    // An agent's own spend, then the spend of everything it delegated to.
    const own = new Map();
    for (const r of spend(ix, 0, Number.MAX_SAFE_INTEGER).rows) own.set(r.agent, r);
    const next = group([...edges.values()], e => e.from);
    const loops = [], seenLoop = new Set();
    const chain = (a, seen) => {
      let cost = own.get(a)?.cost || 0, tokens = own.get(a)?.tokens || 0;
      for (const e of next.get(a) || []) {
        if (seen.includes(e.to)) {
          const cycle = seen.slice(seen.indexOf(e.to)), key = [...cycle].sort().join();
          if (!seenLoop.has(key)) { seenLoop.add(key); loops.push([...cycle, e.to]); }
          continue;
        }
        const c = chain(e.to, [...seen, e.to]); cost += c.cost; tokens += c.tokens;
      }
      return { cost, tokens };
    };
    const list = [...edges.values()].map(e => ({ ...e, traces: [...e.traces] }));
    for (const e of list) Object.assign(e, chain(e.to, [e.from, e.to]));
    const callees = new Set(list.map(e => e.to));
    const roots = uniq(list.map(e => e.from)).filter(a => !callees.has(a));
    return { edges: list.sort((a, b) => b.n - a.n), loops, roots: roots.map(a => ({ agent: a, ...chain(a, [a]) })) };
  }
  /* Delegation as one agent sees it: the edges into and out of it, read from every record. */
  function delegationOf(ix, agent) {
    const d = delegation(ix.full || ix);
    if (!agent) return d;
    return { edges: d.edges.filter(e => e.from === agent || e.to === agent), loops: d.loops.filter(l => l.includes(agent)), roots: d.roots.filter(r => r.agent === agent) };
  }

  /* ---------- egress allowlist ---------- */
  function destinations(ix, nsOf) {
    const m = new Map();
    for (const e of ix.events) {
      if (e.kind !== 'egress' || !e.host || e.verdict === 'block') continue;
      const ns = e.space || nsOf(e.agent) || 'unknown';
      if (!m.has(ns)) m.set(ns, new Map());
      const h = m.get(ns), x = h.get(e.host) || { host: e.host, n: 0, agents: new Set(), last: 0 };
      x.n++; if (e.agent) x.agents.add(e.agent); x.last = Math.max(x.last, e.t); h.set(e.host, x);
    }
    return [...m].map(([ns, h]) => ({ ns, hosts: [...h.values()].map(x => ({ ...x, agents: [...x.agents] })).sort((a, b) => a.host.localeCompare(b.host)) })).sort((a, b) => a.ns.localeCompare(b.ns));
  }
  /* The record holds host and port, not the scheme: 443 is https, anything else http. */
  const origin = host => { const [h, p] = host.split(':'); return p === '443' ? `https://${h}` : p && p !== '80' ? `http://${h}:${p}` : `http://${h}`; };
  function egressYaml(groups) {
    return groups.filter(g => g.ns !== 'unknown').map(g => `apiVersion: api.kagent.dev/v1alpha3
kind: EgressPolicy
metadata:
  name: observed-egress
  namespace: ${g.ns}
spec:
  destinations:
${uniq(g.hosts.map(x => origin(x.host))).map(o => `    - origin: "${o.replace(/["\\\n]/g, '')}"`).join('\n')}
`).join('---\n');
  }

  /* ---------- slots ---------- */
  function slots(ix, pools) {
    const times = (ix.records.resumes || []).filter(r => r.resume === 'triggered' && +r.seconds > 0).map(r => +r.seconds * 1000).sort((a, b) => a - b);
    const pct = p => times.length ? times[Math.min(times.length - 1, Math.ceil(times.length * p) - 1)] : null;
    const life = [...(ix.records.lifecycle || [])].map(l => ({ ...l, t: +l.ts / 1e6 })).sort((a, b) => a.t - b.t);
    const running = new Map(), samples = [];
    let peak = 0, busy = 0, last = null;
    for (const l of life) {
      if (last !== null) busy += running.size * (l.t - last);
      last = l.t;
      if (l.state === 'running') running.set(l.actor, l.t); else if (l.state === 'suspended' || l.state === 'crashed' || l.op === 'delete') running.delete(l.actor);
      peak = Math.max(peak, running.size); samples.push(running.size);
    }
    const span = life.length > 1 ? life[life.length - 1].t - life[0].t : 0;
    const average = span ? busy / span : 0;
    const capacity = sum(pools || [], p => sum(p.workers || [], w => w.capacity));
    const recommended = peak ? Math.ceil(peak * 1.5) : null;
    return { restores: times.length, p50: pct(.5), p95: pct(.95), max: times.length ? times[times.length - 1] : null, peak, average, span, capacity,
      recommended, idleSlots: Math.max(0, capacity - average), idleSlotHours: Math.max(0, capacity - average) * span / HOUR, events: life.length };
  }

  /* ---------- what-if ---------- */
  /* Reads the rule out of an Advisor fix. Returns null when the change cannot be replayed. */
  function parseFix(yaml) {
    if (!yaml) return null;
    const name = (/metadata:[\s\S]*?\n\s+name:\s*["']?([\w.-]+)/.exec(yaml) || [])[1] || '';
    const targets = [...yaml.matchAll(/kind:\s*(HTTPRoute|AgentgatewayBackend)\s*\n\s*name:\s*([\w.-]+)|name:\s*([\w.-]+)\s*\n\s*kind:\s*(HTTPRoute|AgentgatewayBackend)/g)].map(m => m[2] || m[3]);
    const tools = /mcp\.tool\.name\s+in\s+\[([^\]]*)\]/.exec(yaml);
    if (tools) return { type: 'tools', targets, allow: [...tools[1].matchAll(/["']([^"'\\]+)\\?["']/g)].map(m => m[1]) };
    const rate = /requests:\s*(\d+)[\s\S]{0,60}?unit:\s*(\w+)/.exec(yaml) || /unit:\s*(\w+)[\s\S]{0,60}?requests:\s*(\d+)/.exec(yaml);
    if (rate) { const n = +(rate[1].match(/\d/) ? rate[1] : rate[2]), unit = rate[1].match(/\d/) ? rate[2] : rate[1]; return { type: 'rate', targets, limit: n, unit }; }
    if (/jwtAuthentication:[\s\S]*?mode:\s*Strict/.test(yaml)) return { type: 'jwt', targets };
    if (/kind:\s*Agent\b/.test(yaml) && /tools:/.test(yaml)) return { type: 'agent', agent: name, keep: [...yaml.matchAll(/^\s+- ([a-z][\w-]*)\s*$/gm)].map(m => m[1]) };
    return null;
  }
  /* Replays recorded calls against the rule. Only decisions that would differ are returned. */
  function whatIf(calls, rule, from) {
    const hit = c => !rule.targets?.length || rule.targets.includes(c.route) || rule.targets.includes(c.target) || rule.targets.includes('mcp-' + c.target);
    const scope = calls.filter(c => c.t >= from && c.counted !== false && (rule.type === 'agent' ? c.agent === rule.agent && c.kind === 'mcp' : hit(c)));
    const newlyDenied = [], newlyAllowed = [];
    const window = { seconds: 1000, minutes: 60000, hours: HOUR, Seconds: 1000, Minutes: 60000, Hours: HOUR }[rule.unit] || 60000;
    const passed = [];
    for (const c of scope) {
      let deny = false;
      if (rule.type === 'tools' || rule.type === 'agent') {
        if (!c.tool) continue;
        deny = !(rule.type === 'tools' ? rule.allow : rule.keep).includes(c.tool);
        if (!deny && c.outcome === 'denied' && c.reason === 'Authorization') newlyAllowed.push(c);
      } else if (rule.type === 'jwt') deny = !c.sub;
      else if (rule.type === 'rate') {
        while (passed.length && c.t - passed[0] >= window) passed.shift();
        deny = passed.length >= rule.limit;
        if (!deny) passed.push(c.t);
      }
      if (deny && c.outcome === 'ok') newlyDenied.push(c);
    }
    return { checked: scope.length, newlyDenied, newlyAllowed };
  }
  const RULE_TEXT = r => !r ? '' : r.type === 'tools' ? `allow only ${r.allow.length} tools on ${r.targets.join(', ') || 'every MCP route'}` : r.type === 'rate' ? `${r.limit} requests per ${r.unit.toLowerCase().replace(/s$/, '')} on ${r.targets.join(', ') || 'every route'}` : r.type === 'jwt' ? 'require a signed token' : `${r.agent} keeps ${r.keep.length} tools`;

  /* A unified line diff, small enough for manifests. */
  function lineDiff(a, b) {
    const x = a ? a.replace(/\n$/, '').split('\n') : [], y = b ? b.replace(/\n$/, '').split('\n') : [];
    const L = Array.from({ length: x.length + 1 }, () => new Array(y.length + 1).fill(0));
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out = []; let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { out.push(' ' + x[i]); i++; j++; }
      else if (j < y.length && (i >= x.length || L[i][j + 1] >= L[i + 1][j])) out.push('+' + y[j++]);
      else out.push('-' + x[i++]);
    }
    return out.join('\n');
  }

  /* A ZIP with nothing compressed, so a bundle needs no library. */
  const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc32 = b => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  function zip(files) {
    const enc = new TextEncoder(), parts = [], central = []; let at = 0;
    const rec = (len, fill) => { const b = new Uint8Array(len); fill(new DataView(b.buffer), b); return b; };
    for (const [name, text] of files) {
      const n = enc.encode(name), data = enc.encode(text), crc = crc32(data);
      const local = rec(30 + n.length, (v, b) => { v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint32(14, crc, true); v.setUint32(18, data.length, true); v.setUint32(22, data.length, true); v.setUint16(26, n.length, true); b.set(n, 30); });
      const offset = at;
      central.push(rec(46 + n.length, (v, b) => { v.setUint32(0, 0x02014b50, true); v.setUint16(4, 20, true); v.setUint16(6, 20, true); v.setUint32(16, crc, true); v.setUint32(20, data.length, true); v.setUint32(24, data.length, true); v.setUint16(28, n.length, true); v.setUint32(42, offset, true); b.set(n, 46); }));
      parts.push(local, data); at += local.length + data.length;
    }
    const size = sum(central, c => c.length);
    const end = rec(22, v => { v.setUint32(0, 0x06054b50, true); v.setUint16(8, central.length, true); v.setUint16(10, central.length, true); v.setUint32(12, size, true); v.setUint32(16, at, true); });
    const all = [...parts, ...central, end], out = new Uint8Array(sum(all, p => p.length)); let o = 0;
    for (const p of all) { out.set(p, o); o += p.length; }
    return out;
  }

  const FX = { sum, uniq, group, short, sessionOf, index, scope, unplaced, outcome, kindOf, waterfall, traceList, snapAt, diff, sinceObjects, latestChange, incident, identityPath, spend, forecast, anomalies, credentials, blast, keyUse, delegation, delegationOf, destinations, origin, egressYaml, slots, parseFix, whatIf, RULE_TEXT, lineDiff, crc32, zip };
  if (typeof module !== 'undefined') module.exports = FX;
  root.FX = FX;
})(typeof window !== 'undefined' ? window : globalThis);
