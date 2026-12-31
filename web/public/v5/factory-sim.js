/* Simulated records for the Factory tools, built from the same sample fleet Party draws. Seeded, so
   the same story comes out every time. Everything here is invented and the page says so. */
(function () {
  const NOW = Date.UTC(2026, 11, 30, 14, 32, 8);
  const cache = new Map();
  window.simData = () => {
    if (cache.has(FLEET)) return cache.get(FLEET);
    const R = window.seeded(4242), spans = [], events = [], lifecycle = [], resumes = [], sessions = {};
    let n = 0;
    const id = () => (++n).toString(16).padStart(16, '0');
    const agents = AGENTS.filter(a => a.id !== 'not-an-agent');
    const nsOf = a => A[a]?.namespace || 'sim';
    // At most a few hundred routes, so ten thousand agents stay quick.
    const step = Math.max(1, Math.floor(ALLROUTES.length / 300));
    const routes = ALLROUTES.filter((r, i) => i % step === 0 || i < 40);
    routes.forEach((r, i) => {
      const session = 'session-sim-' + r.agent;
      sessions[session] = r.agent;
      for (let k = 0; k < Math.min(6, Math.max(1, Math.ceil(r.calls / 40))); k++) {
        // The older two days are the baseline; the last day is what is compared with it.
        const t = NOW - Math.floor(R() * (k % 3 ? 70 : 23) * 3600000), trace = 'sim' + id().slice(3) + id().slice(3);
        const run = id(), llm = r.kind === 'llm', ms = llm ? 900 + Math.floor(R() * 1800) : 80 + Math.floor(R() * 400);
        spans.push({ t, trace, span: run, svc: r.agent, scope: 'agent', name: 'invoke_agent ' + r.agent, ms: ms + 60, conv: 'sim-' + r.agent });
        const gate = (svc, parent, extra) => { const s = { t: t + 20, trace, span: id(), parent, svc, scope: 'agentgateway', route: llm ? 'llm-v1' : r.kind === 'a2a' ? 'sample-a2a' : 'mcp-' + r.to, name: llm ? 'POST /v1/*' : r.kind === 'a2a' ? 'a2a ' + r.to : 'tools/call ' + r.item, protocol: r.kind, ms, sub: `actor/${nsOf(r.agent)}/${session}`, status: r.denied ? 403 : 200, ...extra }; spans.push(s); return s; };
        const price = llm ? { in: 900 + Math.floor(R() * 2400), out: 100 + Math.floor(R() * 700), model: r.item } : { tool: r.kind === 'mcp' ? r.item : undefined, target: r.to, path: r.kind === 'a2a' ? `/agents/sim/${r.to}/` : undefined };
        if (llm) price.cost = +(price.in * 3e-6 + price.out * 15e-6).toFixed(6);
        const denial = r.denied ? { reason: /budget/.test(r.denied.policy) ? 'BudgetExceeded' : 'Authorization', in: 0, out: 0, cost: 0 } : {};
        // A bypass never reaches agentgateway, so no gateway span exists for it: only the egress log saw it leave.
        if (r.bypass) events.push({ t: t + ms, ms, kind: 'egress', agent: r.agent, session, space: nsOf(r.agent), host: (llm ? 'api.' + r.to + '.example.sim' : r.to + '.example.sim') + ':443', verdict: 'allow', trace });
        else gate('agentgateway', run, { ...price, ...denial, guard: llm ? '[{"action":"allow"}]' : undefined });
        if (i % 7 === 0 && !r.denied && !r.bypass) events.push({ t: t + ms, kind: 'egress', agent: r.agent, session, space: nsOf(r.agent), host: ['code.example:443', 'weather.example:443', 'ledger.internal.sim:8443'][i % 3], verdict: 'allow', trace });
        if (i % 11 === 0) events.push({ t: t - 5, kind: 'cred', agent: r.agent, session, space: nsOf(r.agent), verdict: 'info', trace, detail: 'resolving credential (sim)' });
      }
    });
    // A known destination two days ago, then one new destination and one blocked call in the last hour.
    events.push({ t: NOW - 40 * 3600000, kind: 'egress', agent: agents[0].id, session: 'session-sim-' + agents[0].id, space: agents[0].namespace, host: 'code.example:443', verdict: 'allow' });
    events.push({ t: NOW - 600000, kind: 'egress', agent: agents[0].id, session: 'session-sim-' + agents[0].id, space: agents[0].namespace, host: 'paste.example.sim:443', verdict: 'allow' });
    events.push({ t: NOW - 500000, kind: 'egress', agent: agents[0].id, session: 'session-sim-' + agents[0].id, space: agents[0].namespace, host: 'blocked.example.sim:443', verdict: 'block', policy: 'atenet-egress', detail: 'CONNECT blocked: NoMatchingEgressPolicy' });
    agents.slice(0, 120).forEach((a, i) => {
      for (let k = 0; k < 4; k++) {
        const t = NOW - Math.floor(R() * 20 * 3600000), actor = `actor-${a.id}-${k}`;
        lifecycle.push({ ts: String(t * 1e6), actor, template: a.id, op: 'resume', state: 'running' }, { ts: String((t + 60000 + R() * 600000) * 1e6), actor, template: a.id, op: 'suspend', state: 'suspended' });
        resumes.push({ ts: String(t * 1e6), actor, resume: 'triggered', seconds: String((.18 + R() * (i % 9 === 0 ? 1.4 : .35)).toFixed(3)) });
      }
    });
    const obj = (kind, namespace, name, spec, secrets, changed = NOW - 6 * 86400000) => ({ kind, namespace, name, spec, secrets, created: new Date(NOW - 20 * 86400000).toISOString(), changed: new Date(changed).toISOString(), hash: kind + name + changed, yaml: `# simulated\nkind: ${kind}\nmetadata:\n  name: ${name}\n  namespace: ${namespace}\n` });
    const servers = Object.keys(D.tools);
    const objects = [
      ...agents.slice(0, 200).map(a => obj('Agent', a.namespace, a.id, { template: { inline: { modelConfig: { name: 'sim-model' }, tools: servers.filter(s => ALLROUTES.some(r => r.agent === a.id && r.to === s)).map(s => ({ mcp: { server: { name: s } } })) } } }, [])),
      obj('ModelConfig', agents[0].namespace, 'sim-model', { openAI: { baseUrl: 'http://agentgateway.sim/v1' } }, [{ secret: agents[0].namespace + '/sim-gateway-key', key: 'OPENAI_API_KEY', via: 'apiKeySecret' }]),
      obj('AgentgatewayPolicy', 'sim', 'tool-authz', { targetRefs: [{ kind: 'AgentgatewayBackend', name: 'ledger-mcp' }] }, [], NOW - 3 * 3600000),
      obj('AgentgatewayPolicy', 'sim', 'provider-keys', { targetRefs: [{ kind: 'AgentgatewayBackend', name: 'llm-egress' }] }, [{ secret: 'sim/provider-key', key: 'key', via: 'backend.auth.secretRef' }]),
    ];
    const workloads = servers.map(s => ({ workload: 'sim/' + s, namespace: 'sim', app: s, secrets: [{ secret: `sim/${s}-token`, key: 'token', via: 'env TOKEN' }] }));
    const items = Object.fromEntries(objects.map(o => [`${o.kind}/${o.namespace}/${o.name}`, o.hash]));
    for (const w of workloads) items['Credential/' + w.secrets[0].secret] = 'h1';
    const before = { ...items, 'AgentgatewayPolicy/sim/tool-authz': 'old', 'HTTPRoute/sim/legacy-route': 'x' };
    delete before[`Agent/${agents[agents.length - 1].namespace}/${agents[agents.length - 1].id}`];
    const pools = SUB.pools.map(p => ({ id: p.id, workers: p.workers.map(w => ({ id: w.id, capacity: w.slots.length, used: w.slots.filter(Boolean).length })) }));
    const out = { sim: true, now: NOW, records: { spans: spans.sort((a, b) => b.t - a.t), events, sessions, lifecycle, resumes, notes: ['Simulated data. Nothing here happened.'] },
      config: { at: new Date(NOW).toISOString(), objects, workloads }, snaps: [{ at: new Date(NOW - 2 * 86400000).toISOString(), items: before }, { at: new Date(NOW - 3600000).toISOString(), items }], pools };
    cache.set(FLEET, out);
    return out;
  };
})();
