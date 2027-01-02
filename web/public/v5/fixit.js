/* Fix it: a guided panel from an issue to a change. Four steps: pick a namespace, pick agents, see the fix
   and where it goes, then run the agent again and see whether the issue is gone.
   The issues are read from what the page already has (routes, advisories, events). The change itself comes
   from the server (/api/fixit/plan): a kagent object is dry-run and can be applied by a signed-in admin, an
   EgressPolicy goes through /api/egress, and a standalone gateway gets a fragment and a command to run on its
   host, with Check again to read the gateway back. */
const FIX = { el: null, back: null, step: 1, ns: '', agents: new Set(), plans: {}, state: {}, verify: {}, timers: {}, pin: new Map() };
const fxE = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const WHY = {
  bypass: 'Calls that go round agentgateway are seen by no policy: no sign-in check, no prompt guard, no limit and no record at the gateway.',
  'key-env': 'A provider or upstream key in the sandbox can be read by anything the agent runs, and leaks with it. Kept at the gateway, the agent never holds it.',
  'mcp-secret': 'The MCP server pod holds the key of the service behind it, so anyone who reaches the pod can use it. The gateway can add the credential instead.',
  'no-rate-limit': 'With no rate limit a looping agent can call this route as fast as it likes.',
  'no-tool-rules': 'With no tool rules any caller the route admits can call every tool on it, including the destructive ones.',
  limit: 'A rate limit or budget refused these calls. Either the agent is looping, or the limit is lower than its real need.',
  egress: 'The sandbox tried to reach an address no EgressPolicy grants, and atenet-egress refused it. Either the agent should not call it, or the policy is missing a grant.',
  guard: 'The prompt guard refused these prompts because they carried something that looks like a card number or a credential.',
  tool: 'The agent is given a tool the gateway refuses, so every call to it fails.',
  advice: 'The Advisor read this from the objects and the records.',
};
/* What kind of refusal this was: the server's reason, or for older data the policy's name. */
const refusedBy = (r, why) => !!r.denied && (r.denied.reason ? r.denied.reason === why : (why === 'limit' ? /ratelimit|budget/i : /guard/i).test(r.denied.policy || ''));
const WHERE = { kagent: ['a', 'kagent config'], standalone: ['b', 'standalone agentgateway'], 'cluster-gateway': ['c', 'in-cluster agentgateway policy'], none: ['', 'no change'] };
const fixAuth = () => (typeof AUTH === 'object' && AUTH) || { signedIn: false, admin: false, csrf: '', name: '' };
/* Why Apply or a test run is not offered to this visitor; empty for an admin. */
const fixWho = what => { const a = fixAuth(); return !a.configured ? `Sign-in is not set up on this server (connect-auth.sh), so nobody can ${what} from here.` : !a.signedIn ? `Sign in as an admin to ${what}. Previewing needs no sign-in.` : !a.admin ? `This account may not ${what}: that needs the Keycloak role ${a.adminRole || 'agent-flow-ui-admin'}.` : ''; };
const fixKey = x => [x.agent, x.id, x.target || '', x.item || ''].join('|');

/* Every issue the page can see, by agent. "wide" holds the ones not tied to one agent. */
function fixIssues() {
  const out = new Map(), add = x => { if (!out.has(x.agent)) out.set(x.agent, []); const l = out.get(x.agent); if (!l.some(y => fixKey(y) === fixKey(x))) l.push({ ...x, ns: A[x.agent]?.namespace || '', key: fixKey(x) }); };
  const trace = f => { const e = EVENTS.find(f); return e ? { trace: e[7] || '', seen: e[0] || '' } : { trace: '', seen: '' }; };
  const last = R => { const t = R.map(r => r.last).filter(Boolean).sort().pop(); return t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''; };
  const by = (R, f) => { const m = new Map(); for (const r of R) { const k = f(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; };
  const real = r => A[r.agent] && r.agent !== OUTSIDERS;
  for (const [id, R] of by(ROUTES.filter(r => r.bypass && real(r)), r => r.agent))
    add({ id: 'bypass', agent: id, sev: 3, title: `${plural(callsOf(R), 'call')} skipped agentgateway`, evidence: `went straight to ${[...new Set(R.map(r => destName(r.to)))].join(', ')}`, count: callsOf(R), last: last(R), ...trace(e => e[1] === id && e[4] === 2) });
  for (const [k, R] of by(ROUTES.filter(r => isEgress(r) && r.denied && real(r)), r => r.agent + '|' + r.to))
    add({ id: 'egress', agent: R[0].agent, sev: 2, target: destName(R[0].to), title: `Egress to ${destName(R[0].to)} blocked`, evidence: `${plural(callsOf(R), 'connection')} refused by atenet-egress`, count: callsOf(R), last: last(R), ...trace(e => e[1] === R[0].agent && e[4] === 1 && e[5] === R[0].to) });
  for (const [id, R] of by(ROUTES.filter(r => refusedBy(r, 'limit') && real(r)), r => r.agent))
    add({ id: 'limit', agent: id, sev: 1, title: `${plural(callsOf(R), 'request')} stopped by a limit`, evidence: `refused by ${[...new Set(R.map(r => r.denied.policy))].join(' and ')}`, count: callsOf(R), last: last(R), ...trace(e => e[1] === id && e[4] === 1) });
  for (const [id, R] of by(ROUTES.filter(r => refusedBy(r, 'guard') && real(r)), r => r.agent))
    add({ id: 'guard', agent: id, sev: 1, title: `${plural(callsOf(R), 'prompt')} refused by the prompt guard`, evidence: `refused by ${R[0].denied.policy}`, count: callsOf(R), last: last(R), ...trace(e => e[1] === id && e[4] === 1) });
  for (const R of by(ROUTES.filter(r => isMCP(r) && r.denied && r.item && r.item !== '(no tool)' && !refusedBy(r, 'limit') && !refusedBy(r, 'guard') && real(r)), r => r.agent + '|' + r.to + '|' + r.item).values())
    add({ id: 'tool', agent: R[0].agent, sev: 3, target: R[0].to, item: R[0].item, title: `${R[0].item} on ${destName(R[0].to)} is refused`, evidence: `${plural(callsOf(R), 'request')} denied by ${R[0].denied.policy}`, count: callsOf(R), last: last(R), ...trace(e => e[1] === R[0].agent && e[4] === 1 && e[6] === R[0].item) });
  for (const a of AGENTS) if ((a.env || []).length) add({ id: 'key-env', agent: a.id, sev: 2, title: 'Holds a key in its environment', evidence: a.env.join(', ') + ' in the sandbox; names only, no value is read', count: a.env.length, last: '', trace: '', seen: '' });
  // Gateway-wide advisories that name a route: they belong to the agents that call that route.
  for (const f of WIDE) {
    const id = /with no tool rules/.test(f[1]) ? 'no-tool-rules' : /with no rate limit/.test(f[1]) ? 'no-rate-limit' : /held by MCP server pods/.test(f[1]) ? 'mcp-secret' : '';
    if (!id) continue;
    if (id === 'mcp-secret') { add({ id, agent: 'wide', sev: 2, title: f[1], evidence: f[4], count: 0, last: '', trace: '', seen: '' }); continue; }
    const named = f[4].replace(/^No [a-z ]+ on /, '').replace(/\.$/, '').split(', ').map(s => s.trim());
    for (const s of SERVERS) {
      if (!named.includes(s) && !named.includes(s.replace(/^mcp-/, ''))) continue;
      const users = [...new Set(routesTo(s).filter(real).map(r => r.agent))];
      for (const u of users.length ? users : ['wide']) add({ id, agent: u, sev: id === 'no-tool-rules' ? 3 : 1, target: s, title: `${destName(s)}: MCP route with ${id === 'no-tool-rules' ? 'no tool rules' : 'no rate limit'}`, evidence: u === 'wide' ? 'no agent called it in this range' : `${plural(callsOf(routesTo(s).filter(r => r.agent === u)), 'call')} by this agent through it`, count: callsOf(routesTo(s).filter(r => r.agent === u)), last: last(routesTo(s).filter(r => r.agent === u)), ...trace(e => e[1] === u && e[5] === s) });
    }
  }
  // What the Advisor found that none of the above covers. The gateway key note is not an issue.
  for (const [who, l] of Object.entries(FIXES)) for (const f of l) {
    if (f[7] === 0 || /skipped agentgateway|Holds a key|stopped by a limit|denied$|would refuse/.test(f[1])) continue;
    add({ id: 'advice', agent: who, sev: f[7], target: f[1], title: f[1], evidence: f[6], count: 0, last: '', trace: '', seen: '', adv: f });
  }
  for (const l of out.values()) l.sort((a, b) => b.sev - a.sev || a.title.localeCompare(b.title));
  return out;
}
/* How many issues a namespace has, for the badge on its box in the grouped Topology. */
let fixCache = null, fixFor = null;
const fixAll = () => { if (fixFor !== ROUTES) { fixFor = ROUTES; fixCache = fixIssues(); } return fixCache; };
const nsIssueCount = ns => { let n = 0; for (const [id, l] of fixAll()) if (A[id]?.namespace === ns) n += l.length; return n; };
const nsIssueWhy = ns => {
  const kinds = new Map();
  for (const [id, l] of fixAll()) if (A[id]?.namespace === ns) for (const x of l) kinds.set(x.id, (kinds.get(x.id) || 0) + 1);
  const label = { bypass: 'bypass', egress: 'egress blocked', limit: 'limit', guard: 'prompt guard', tool: 'denied', 'key-env': 'key in environment', 'no-tool-rules': 'no tool rules', 'no-rate-limit': 'no rate limit', advice: 'advice' };
  const parts = [...kinds].map(([k, n]) => `${n} ${label[k] || k}`);
  const total = parts.length ? [...kinds.values()].reduce((a, b) => a + b, 0) : 0;
  return total ? `${total} ${total === 1 ? 'issue' : 'issues'}: ${parts.join(', ')}` : '';
};
const agentIssueCount = id => (fixAll().get(id) || []).length;

function fixNamespaces() {
  const m = new Map();
  for (const a of AGENTS) if (a.id !== OUTSIDERS) { if (!m.has(a.namespace)) m.set(a.namespace, { ns: a.namespace, agents: 0, bad: 0, issues: 0 }); const g = m.get(a.namespace), n = agentIssueCount(a.id); g.agents++; g.issues += n; if (n) g.bad++; }
  return [...m.values()].sort((a, b) => b.issues - a.issues || a.ns.localeCompare(b.ns));
}

/* ---------- drawing ---------- */
const fixCopy = (text, label = 'Copy') => `<button type="button" class="fix-btn small" data-fixcopy="${fxE(text)}">${label}</button>`;
const fixDiff = d => `<pre class="fix-diff" tabindex="0">${fxE(d).split('\n').map(l => /^\+(?!\+\+)/.test(l) ? `<i class="add">${l}</i>` : /^-(?!--)/.test(l) ? `<i class="del">${l}</i>` : /^@@/.test(l) ? `<i class="hunk">${l}</i>` : l).join('\n')}</pre>`;
const fixSteps = () => `<ol class="fix-steps" aria-label="Steps">${['Pick a namespace', 'Pick agents', 'Fix', 'Verify'].map((n, i) => { const k = i + 1, can = k < FIX.step || (k === 2 && FIX.ns) || (k >= 3 && FIX.agents.size); return `<li class="${k === FIX.step ? 'on' : k < FIX.step ? 'done' : ''}"><button type="button" data-fixstep="${k}" ${can ? '' : 'disabled'} ${k === FIX.step ? 'aria-current="step"' : ''}><b>${k}</b>${n}</button></li>`; }).join('')}</ol>`;
const fixName = id => id === 'wide' ? 'Gateway-wide' : A[id]?.name || id;
const fixCrumb = () => `<nav class="crumbs fix-crumbs" aria-label="Where you are">${[['1', 'Fix it'], FIX.ns && ['2', FIX.ns], FIX.agents.size && FIX.step >= 3 && ['3', FIX.agents.size === 1 ? fixName([...FIX.agents][0]) : plural(FIX.agents.size, 'agent')], FIX.step === 4 && ['4', 'verify']].filter(Boolean).map(([k, n], i, l) => i === l.length - 1 ? `<b aria-current="page">${fxE(n)}</b>` : `<button type="button" data-fixstep="${k}">${fxE(n)}</button><i aria-hidden="true">›</i>`).join('')}</nav>`;

function fixStep1() {
  const l = fixNamespaces();
  return `<p class="fix-lead">Namespaces, with the issues the map can see in the ${fxE(M.span)}. Pick one.</p>
    <div class="fix-list">${l.map(g => `<button type="button" class="fix-row${g.ns === FIX.ns ? ' on' : ''}" data-fixns="${fxE(g.ns)}"><b>${fxE(g.ns)}</b><span class="muted">${plural(g.agents, 'agent')}${g.bad ? `, ${g.bad} with issues` : ''}</span><span class="fix-count${g.issues ? ' bad' : ''}">${g.issues ? plural(g.issues, 'issue') : 'no issues'}</span></button>`).join('') || '<div class="empty">No agents.</div>'}</div>`;
}
const issueRow = x => `<li class="fix-issue" data-issue="${fxE(x.id)}"><div class="row sp"><b>${fxE(x.title)}</b><span class="fix-sev s${x.sev}">${{ 3: 'High', 2: 'Medium', 1: 'Low', 0: 'Note' }[x.sev]}</span></div>
  <div class="fix-ev"><span>Evidence: ${fxE(x.evidence)}${x.count ? ` · count ${fmtN(x.count)}` : ''}${x.last ? ` · last seen ${fxE(x.last)}` : ''}</span>${x.trace ? ` <a href="?trace=${encodeURIComponent(x.trace)}" data-fixtrace="${fxE(x.trace)}">example trace ›</a>` : ''}</div>
  <div class="fix-why"><b>Why this is a problem:</b> ${fxE(WHY[x.id])}</div></li>`;
function fixStep2() {
  const all = fixAll(), mine = AGENTS.filter(a => a.namespace === FIX.ns && a.id !== OUTSIDERS).sort((a, b) => agentIssueCount(b.id) - agentIssueCount(a.id) || a.id.localeCompare(b.id));
  const wide = all.get('wide') || [];
  return `<p class="fix-lead">Agents in <b>${fxE(FIX.ns)}</b>. Tick one or more, then go to the fix.</p>
    <div class="fix-list">${mine.map(a => { const l = all.get(a.id) || [], on = FIX.agents.has(a.id); return `<div class="fix-agent${on ? ' on' : ''}${l.length ? '' : ' clean'}"><label class="fix-pick"><input type="checkbox" data-fixagent="${fxE(a.id)}" ${on ? 'checked' : ''} ${l.length ? '' : 'disabled'}><b>${fxE(a.name)}</b><span class="fix-count${l.length ? ' bad' : ''}">${l.length ? plural(l.length, 'issue') : 'no issues seen'}</span></label>${l.length ? `<ul>${l.map(issueRow).join('')}</ul>` : ''}</div>`; }).join('')}
    ${wide.length ? `<div class="fix-agent wide${FIX.agents.has('wide') ? ' on' : ''}"><label class="fix-pick"><input type="checkbox" data-fixagent="wide" ${FIX.agents.has('wide') ? 'checked' : ''}><b>Not tied to one agent</b><span class="fix-count bad">${plural(wide.length, 'issue')}</span></label><ul>${wide.map(issueRow).join('')}</ul></div>` : ''}</div>`;
}
/* The issues of the ticked agents. Once the fix step has shown an issue it stays in the panel until the panel
   closes, even after the map stops seeing it: a fixed issue must not vanish from under Apply, Undo and Verify. */
const agentIssues = id => { const now = fixAll().get(id) || [], keys = new Set(now.map(x => x.key)); return now.concat([...FIX.pin.values()].filter(x => x.agent === id && !keys.has(x.key))); };
const chosenIssues = () => [...FIX.agents].flatMap(agentIssues);
const fixPin = () => { for (const x of chosenIssues()) if (!FIX.pin.has(x.key)) FIX.pin.set(x.key, x); };
const stillSeen = x => (fixAll().get(x.agent) || []).some(y => y.key === x.key);
function planBody(x) {
  const p = FIX.plans[x.key], st = FIX.state[x.key] || {};
  if (x.id === 'advice') return `<div class="fix-where"><span class="fix-tag">${fxE(x.adv[3])}</span> ${fxE(x.adv[2])}</div><div class="fix-two"><div><h5>Now</h5>${fxE(x.adv[4])}</div><div><h5>After the change</h5>${fxE(x.adv[5])}</div></div>${x.adv[8] ? `<h5>YAML ${fixCopy(x.adv[8])}</h5><pre class="fix-yaml" tabindex="0">${fxE(x.adv[8])}</pre>` : ''}<p class="muted">The Advisor describes this one. There is no change the panel can apply for it.</p>`;
  if (!isLive()) return `<p class="muted">Simulated: the sample has no cluster behind it, so there is no change to build. Switch to Live to see the real fix.</p>`;
  if (!p) return '<p class="muted">Building the change…</p>';
  if (p.error) return `<p class="fix-bad">The change could not be built: ${fxE(p.error)}</p>`;
  const [letter, name] = WHERE[p.where] || ['', ''];
  let h = `<div class="fix-where"><span class="fix-tag w-${fxE(p.where)}">${letter ? `(${letter}) ` : ''}${fxE(name)}</span> Where it applies: <b>${fxE(p.whereLabel)}</b></div><p>${fxE(p.summary)}</p>`;
  if (p.object && p.changed) {
    h += `<h5>Before and after</h5>${fixDiff(p.diff)}<details><summary>The whole object after the change</summary><div class="row" style="justify-content:flex-end">${fixCopy(p.after, 'Copy YAML')}</div><pre class="fix-yaml" tabindex="0">${fxE(p.after)}</pre></details>
      <div class="fix-dry ${p.dryRun.passed ? 'ok' : 'bad'}">Server-side dry run: ${p.dryRun.passed ? 'passed' : 'refused. ' + fxE(p.dryRun.error || '')}</div>`;
    const why = !p.dryRun.passed ? 'The dry run has to pass first.' : fixWho('apply changes');
    h += st.applied ? `<div class="fix-done">Applied${st.user ? ' by ' + fxE(st.user) : ''}. The object as it was is kept. ${st.undone ? '<b>Undone: the agent is as it was.</b>' : `<button type="button" class="fix-btn" data-fixundo="${fxE(x.key)}" ${st.busy ? 'disabled' : ''}>Undo</button>`}</div>`
      : `<div class="fix-act"><button type="button" class="fix-btn primary" data-fixapply="${fxE(x.key)}" ${why || st.busy ? 'disabled' : ''}>Apply to the cluster</button><span class="muted">${fxE(why || 'Dry run again, then write. The agent as it is now is kept for Undo.')}</span></div>`;
  } else if (p.object) h += `<div class="fix-dry ok">${fxE(p.summary)}</div>`;
  if (p.egress) {
    const e = st.egress, host = st.host ?? (p.egress.allow[0] || '');
    h += `<div class="fix-act fix-name"><label>DNS name to allow in EgressPolicy ${fxE(p.egress.namespace)}/${fxE(p.egress.policy)} <input type="text" data-fixhost="${fxE(x.key)}" value="${fxE(host)}" placeholder="for example api.example.com" autocomplete="off" spellcheck="false"></label><button type="button" class="fix-btn" data-fixpreview="${fxE(x.key)}" ${st.busy ? 'disabled' : ''}>Preview the grant</button></div>`;
    h += !e ? (p.egress.needsName ? '<p class="muted">Type the name the agent should call, then Preview: the policy is built, dry-run on the API server and shown as a diff. Nothing is written until Apply.</p>' : '<p class="muted">Building the policy change…</p>') : e.error ? `<p class="fix-bad">${fxE(e.error)}</p>` : `<h5>Before and after: EgressPolicy ${fxE(p.egress.namespace)}/${fxE(p.egress.policy)}</h5>${e.changed ? fixDiff(e.diff) : '<div class="fix-dry ok">The policy already grants it.</div>'}
      ${e.changed ? `<details><summary>The whole policy after the change</summary><div class="row" style="justify-content:flex-end">${fixCopy(e.yaml, 'Copy YAML')}</div><pre class="fix-yaml" tabindex="0">${fxE(e.yaml)}</pre></details><div class="fix-dry ${e.dryRun.passed ? 'ok' : 'bad'}">Server-side dry run: ${e.dryRun.passed ? 'passed' : 'refused. ' + fxE(e.dryRun.error || '')}</div>` : ''}`;
    if (e && !e.error && (e.changed || st.applied)) {
      const why = !e.dryRun?.passed ? 'The dry run has to pass first.' : fixWho('apply changes');
      h += st.applied ? `<div class="fix-done">Applied. The policy as it was is kept as a revision. ${st.undone ? '<b>Undone: the policy is as it was.</b>' : `<button type="button" class="fix-btn" data-fixundo="${fxE(x.key)}" ${st.busy ? 'disabled' : ''}>Undo</button>`}</div>`
        : `<div class="fix-act"><button type="button" class="fix-btn primary" data-fixapply="${fxE(x.key)}" ${why || st.busy ? 'disabled' : ''}>Apply to the cluster</button><span class="muted">${fxE(why || 'Dry run again, then write. The policy as it is now is kept for Undo.')}</span></div>`;
    }
  }
  if (p.fragment) h += `<h5>YAML fragment ${fixCopy(p.fragment)}</h5><pre class="fix-yaml" tabindex="0">${fxE(p.fragment)}</pre>`;
  if (p.command) h += `<h5>${p.where === 'standalone' ? "Run on the gateway host" : 'Run with kubectl'} ${fixCopy(p.command)}</h5><pre class="fix-cmd" tabindex="0">${fxE(p.command)}</pre>${p.undoCommand ? `<div class="muted">To take it out again: <code>${fxE(p.undoCommand)}</code> ${fixCopy(p.undoCommand)}</div>` : ''}`;
  for (const v of p.variants || []) h += `<h5>${fxE(v.label)} ${fixCopy(v.yaml)}</h5>${v.note ? `<div class="muted">${fxE(v.note)}</div>` : ''}<pre class="fix-yaml" tabindex="0">${fxE(v.yaml)}</pre>`;
  if (st.error) h += `<p class="fix-bad" role="alert">${fxE(st.error)}</p>`;
  if (p.canCheck) h += `<div class="fix-act"><button type="button" class="fix-btn" data-fixcheck="${fxE(x.key)}" ${st.checking ? 'disabled' : ''}>Check again</button>${st.check ? `<span class="fix-check ${st.check.fixed ? 'ok' : 'bad'}" role="status">${st.check.fixed ? 'In place.' : 'Not in place yet.'} ${fxE(st.check.detail || '')}</span>` : '<span class="muted">Reads it back now and says whether the fix is in place.</span>'}</div>`;
  if ((p.notes || []).length) h += `<ul class="fix-notes">${p.notes.map(n => `<li>${fxE(n)}</li>`).join('')}</ul>`;
  return h;
}
function fixStep3() {
  const l = chosenIssues();
  return `<p class="fix-lead">Each issue, the exact change, and where it goes: <span class="fix-tag w-kagent">(a) kagent config</span> <span class="fix-tag w-standalone">(b) standalone agentgateway</span> <span class="fix-tag w-cluster-gateway">(c) in-cluster agentgateway policy</span></p>
    ${l.map(x => `<section class="fix-plan" data-plan="${fxE(x.key)}" data-issue="${fxE(x.id)}"><h4>${fxE(A[x.agent]?.name || 'Gateway-wide')}: ${fxE(x.title)}</h4><div class="fix-body">${planBody(x)}</div></section>`).join('') || '<div class="empty">No issue chosen.</div>'}`;
}
function fixStep4() {
  const ids = [...FIX.agents];
  return `<p class="fix-lead">Run each agent's own test request again, then read back whether the issue is still there. The agents are the sample's; another agent has no test request, so send it one yourself and use Check again.</p>
    ${ids.map(id => { const v = FIX.verify[id], l = agentIssues(id);
      return `<section class="fix-plan" data-verify="${fxE(id)}"><h4>${fxE(fixName(id))}</h4>
        ${id === 'wide' ? '' : `<div class="fix-act"><button type="button" class="fix-btn primary" data-fixrun="${fxE(id)}" ${v?.running || !isLive() || fixWho('run it') ? 'disabled' : ''}>${v ? 'Run again' : 'Run its test request'}</button><span class="muted" role="status">${v ? (v.error ? `<span class="fix-bad">${fxE(v.error)}</span>` : v.running ? fxE(v.phase) + '…' : 'Done.') : fxE(fixWho('run it') || 'Sends the same message quick.sh test sends this agent.')}</span></div>`}
        ${v && v.steps ? `<ul class="fix-runs">${v.steps.map(s => `<li class="${fxE(s.state)}"><b>${fxE(s.name)}</b><span>${s.state === 'answered' ? 'Answered' : s.state === 'different' ? 'Answered differently' : fxE(s.state)}${s.note ? ': ' + fxE(s.note) : ''}</span>${s.traceId && s.state !== 'waiting' ? ` <a href="?trace=${encodeURIComponent(s.traceId)}" data-fixtrace="${fxE(s.traceId)}">trace ›</a>` : ''}</li>`).join('')}</ul>` : ''}
        ${v && v.since && !v.running ? `<div class="fix-since">Records since the run began: ${fmtN(v.since.records)} in all · ${fmtN(v.since.gateway)} through agentgateway (${fmtN(v.since.blocked)} refused) · ${fmtN(v.since.bypass)} round it · egress ${fmtN(v.since.egressAllowed)} allowed, ${fmtN(v.since.egressBlocked)} blocked. Records can take up to a minute to arrive.</div>${l.some(x => x.id === 'bypass') ? `<div class="fix-rec ${v.since.bypass ? 'bad' : v.since.records ? 'ok' : ''}" data-rec="bypass">${v.since.bypass ? `From the records: ${plural(v.since.bypass, 'call')} in this run went round agentgateway.` : v.since.records ? 'From the records: nothing in this run went round agentgateway, so far.' : 'From the records: nothing has arrived yet for this run.'}</div>` : ''}` : ''}
        <ul class="fix-verdicts">${l.filter(x => x.id !== 'advice').map(x => { const c = FIX.state[x.key]?.check; return `<li><span>${fxE(x.title)}</span>${c ? `<b class="${c.fixed ? 'ok' : 'bad'}">${c.fixed ? 'Cleared' : 'Still present'}</b><small>${fxE(c.detail || '')} ${stillSeen(x) ? 'The map still lists it for the ' + fxE(M.span) + '.' : 'The map no longer lists it.'}</small>` : '<small class="muted">not checked yet</small>'}<button type="button" class="fix-btn small" data-fixcheck="${fxE(x.key)}">Check again</button></li>`; }).join('')}</ul></section>`; }).join('')}`;
}
function fixPaint() {
  if (!FIX.el) return;
  const body = FIX.el.querySelector('.fix-main'), top = body.scrollTop;
  FIX.el.querySelector('.fix-head').innerHTML = `${fixCrumb()}<h2>Fix it</h2><button type="button" class="x" data-fixclose aria-label="Close Fix it">×</button>${fixSteps()}`;
  body.innerHTML = [fixStep1, fixStep2, fixStep3, fixStep4][FIX.step - 1]();
  const next = FIX.step === 1 ? !!FIX.ns : FIX.step === 2 ? FIX.agents.size > 0 : FIX.step === 3;
  FIX.el.querySelector('.fix-foot').innerHTML = `<span class="muted">${fixAuth().signedIn ? `Signed in as ${fxE(fixAuth().name)}${fixAuth().admin ? ' (admin)' : ' (read only)'}` : 'Not signed in: every step can be read, and Apply needs an admin.'}</span>
    <span class="row" style="gap:8px">${FIX.step > 1 ? '<button type="button" class="fix-btn" data-fixstep="' + (FIX.step - 1) + '">‹ Back</button>' : ''}${FIX.step < 4 ? `<button type="button" class="fix-btn primary" data-fixnext ${next ? '' : 'disabled'}>${['Pick agents', 'See the fix', 'Verify'][FIX.step - 1]} ›</button>` : '<button type="button" class="fix-btn primary" data-fixclose>Done</button>'}</span>`;
  body.scrollTop = top;
  fixURL();
}
/* The address says which step, namespace and agents, so the link opens the same place. */
function fixURL() {
  const u = new URL(location.href);
  if (FIX.el) u.searchParams.set('fixit', [FIX.step, FIX.ns, [...FIX.agents].join(',')].join('~')); else u.searchParams.delete('fixit');
  if (u.href !== location.href) history.replaceState(null, '', u.pathname + u.search + u.hash);
}

/* ---------- the server ---------- */
async function fixPost(path, body, admin) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(admin ? { 'X-CSRF-Token': fixAuth().csrf || '' } : {}) }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
const fixReq = (x, own) => ({ namespace: x.ns || FIX.ns, agent: x.agent === 'wide' ? '' : x.agent, issue: x.id, target: (own && FIX.state[x.key]?.host) || x.target || '', item: x.item || '' });
async function fixLoadPlans(again) {
  if (!isLive()) return;
  await Promise.all(chosenIssues().filter(x => x.id !== 'advice' && (again || !FIX.plans[x.key])).map(async x => {
    try {
      const p = FIX.plans[x.key] = await fixPost('api/fixit/plan', fixReq(x));
      if (p.egress && p.egress.allow.length && !FIX.state[x.key]?.applied) await fixEgressPreview(x.key, p.egress.allow[0], true);
    } catch (e) { FIX.plans[x.key] = { error: e.message }; }
  }));
  fixPaint();
}
async function fixEgressPreview(key, host, quiet) {
  const p = FIX.plans[key], st = FIX.state[key] ||= {};
  st.host = host.trim(); st.error = '';
  if (!st.host) { st.egress = { error: 'Type a DNS name first.' }; return fixPaint(); }
  try { st.egress = await fixPost('api/egress/preview', { namespace: p.egress.namespace, policy: p.egress.policy, allow: [st.host], deny: [] }); } catch (e) { st.egress = { error: e.message }; }
  if (!quiet) fixPaint();
}
const fixFind = key => FIX.pin.get(key) || [...fixAll().values()].flat().find(x => x.key === key);
async function fixApply(key) {
  const x = fixFind(key), p = FIX.plans[key], st = FIX.state[key] ||= {};
  st.busy = true; st.error = ''; fixPaint();
  try {
    if (p.egress) { const r = await fixPost('api/egress/apply', { namespace: p.egress.namespace, previewToken: st.egress.previewToken }, true); st.applied = true; st.rev = r.revision?.id; st.egressNs = p.egress.namespace; }
    else { const r = await fixPost('api/fixit/apply', { previewToken: p.previewToken }, true); st.applied = true; st.rev = r.revision?.id; st.user = r.revision?.user; }
    st.undone = false;
  } catch (e) { st.error = 'Nothing was written. ' + e.message; }
  st.busy = false; fixPaint();
  if (st.applied && x) fixCheck(key);
}
async function fixUndo(key) {
  const p = FIX.plans[key], st = FIX.state[key] ||= {};
  st.busy = true; st.error = ''; fixPaint();
  try {
    if (p.egress) await fixPost('api/egress/revert', { namespace: st.egressNs, revision: st.rev }, true); else await fixPost('api/fixit/undo', { id: st.rev }, true);
    st.undone = true;
  } catch (e) { st.error = 'Not undone. ' + e.message; }
  st.busy = false; fixPaint();
  if (st.undone) fixCheck(key);
}
async function fixCheck(key) {
  const x = fixFind(key); if (!x) return;
  const st = FIX.state[key] ||= {};
  st.checking = true; fixPaint();
  try { st.check = await fixPost('api/fixit/check', fixReq(x, true)); } catch (e) { st.check = { fixed: false, detail: e.message }; }
  st.checking = false; fixPaint();
}
async function fixRun(id) {
  try { FIX.verify[id] = await fixPost('api/fixit/verify', { namespace: A[id]?.namespace || FIX.ns, agent: id }, true); } catch (e) { FIX.verify[id] = { error: e.message, steps: [] }; return fixPaint(); }
  fixPaint(); fixPoll(id, 2500);
}
/* Follows a run until it ends. Closing the panel stops it; opening the Verify step again takes it up. */
function fixPoll(id, wait) {
  clearTimeout(FIX.timers[id]);
  const poll = async () => {
    if (!FIX.el) return;
    try {
      const r = await fetch('api/fixit/verify?agent=' + encodeURIComponent(id));
      if (r.ok) FIX.verify[id] = await r.json();
      else if (r.status === 404) FIX.verify[id] = { ...FIX.verify[id], running: false, error: 'The server no longer has this run: it restarted. Run it again.' };
    } catch { /* next time */ }
    fixPaint();
    if (FIX.verify[id]?.running) FIX.timers[id] = setTimeout(poll, 3000);
    else { agentIssues(id).filter(x => x.id !== 'advice').forEach(x => fixCheck(x.key)); setTimeout(async () => { try { const r = await fetch('api/fixit/verify?agent=' + encodeURIComponent(id)); if (r.ok && FIX.el) { FIX.verify[id] = await r.json(); fixPaint(); } } catch { /* stays */ } }, 45000); }
  };
  FIX.timers[id] = setTimeout(poll, wait);
}
const fixResume = () => { if (FIX.step === 4) for (const id of FIX.agents) if (FIX.verify[id]?.running) fixPoll(id, 0); };

/* ---------- open, close, events ---------- */
function openFixit(o = {}) {
  if (!FIX.el) {
    FIX.back = document.activeElement;
    FIX.el = document.createElement('div'); FIX.el.id = 'fixit';
    FIX.el.innerHTML = `<div class="fix-veil" data-fixclose></div><div class="fix-box" role="dialog" aria-modal="true" aria-label="Fix it"><header class="fix-head"></header><div class="fix-main" tabindex="0"></div><footer class="fix-foot"></footer></div>`;
    document.body.appendChild(FIX.el);
  }
  if (o.ns !== undefined) { if (o.ns !== FIX.ns) FIX.agents.clear(); FIX.ns = o.ns; }
  if (o.agents) { FIX.agents = new Set(o.agents.filter(id => (A[id] || id === 'wide') && agentIssueCount(id))); if (!FIX.ns && o.agents[0]) FIX.ns = A[o.agents[0]]?.namespace || ''; }
  FIX.step = o.step || (FIX.agents.size ? 3 : FIX.ns ? 2 : 1);
  if (FIX.step >= 3 && !FIX.agents.size) FIX.step = FIX.ns ? 2 : 1;
  if (FIX.step >= 3) fixPin();
  fixPaint();
  if (FIX.step >= 3) fixLoadPlans();
  fixResume();
  FIX.el.querySelector('.fix-main').focus({ preventScroll: true });
}
function closeFixit() {
  if (!FIX.el) return;
  Object.values(FIX.timers).forEach(clearTimeout); FIX.timers = {};
  FIX.el.remove(); FIX.el = null; FIX.pin.clear(); fixURL();
  if (FIX.back?.isConnected) FIX.back.focus({ preventScroll: true });
}
function fixGo(step) {
  FIX.step = Math.max(1, Math.min(4, step));
  if (FIX.step >= 2 && !FIX.ns) FIX.step = 1;
  if (FIX.step >= 3 && !FIX.agents.size) FIX.step = 2;
  if (FIX.step >= 3) fixPin();
  fixPaint();
  if (FIX.step === 3) fixLoadPlans();
  fixResume();
  FIX.el.querySelector('.fix-main').scrollTop = 0;
}
document.addEventListener('click', e => {
  const t = e.target;
  const opener = t.closest?.('[data-fixit]');
  if (opener) {
    e.preventDefault(); e.stopPropagation();
    const [kind, ...rest] = opener.dataset.fixit.split(':'), v = rest.join(':');
    return openFixit(kind === 'ns' ? { ns: v, step: 2 } : kind === 'agent' ? { ns: A[v]?.namespace || '', agents: [v] } : { step: 1 });
  }
  if (!FIX.el || !FIX.el.contains(t)) return;
  e.stopPropagation();
  if (t.closest('[data-fixclose]')) return closeFixit();
  const copy = t.closest('[data-fixcopy]'); if (copy) { navigator.clipboard?.writeText(copy.dataset.fixcopy).then(() => { const was = copy.textContent; copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = was; }, 1200); }); return; }
  const tr = t.closest('[data-fixtrace]'); if (tr) { e.preventDefault(); closeFixit(); return window.openWholeTrace ? openWholeTrace({ trace: tr.dataset.fixtrace }) : (location.href = tr.getAttribute('href')); }
  const st = t.closest('[data-fixstep]'); if (st) return fixGo(+st.dataset.fixstep);
  if (t.closest('[data-fixnext]')) return fixGo(FIX.step + 1);
  const ns = t.closest('[data-fixns]'); if (ns) { if (FIX.ns !== ns.dataset.fixns) FIX.agents.clear(); FIX.ns = ns.dataset.fixns; return fixGo(2); }
  const pv = t.closest('[data-fixpreview]'); if (pv) return fixEgressPreview(pv.dataset.fixpreview, FIX.el.querySelector(`[data-fixhost="${CSS.escape(pv.dataset.fixpreview)}"]`)?.value || '');
  const ap = t.closest('[data-fixapply]'); if (ap) return fixApply(ap.dataset.fixapply);
  const un = t.closest('[data-fixundo]'); if (un) return fixUndo(un.dataset.fixundo);
  const ch = t.closest('[data-fixcheck]'); if (ch) return fixCheck(ch.dataset.fixcheck);
  const run = t.closest('[data-fixrun]'); if (run) return fixRun(run.dataset.fixrun);
}, true);
document.addEventListener('input', e => { const i = e.target.closest?.('[data-fixhost]'); if (i && FIX.el) (FIX.state[i.dataset.fixhost] ||= {}).host = i.value; });
document.addEventListener('change', e => {
  const c = e.target.closest?.('[data-fixagent]'); if (!c || !FIX.el) return;
  c.checked ? FIX.agents.add(c.dataset.fixagent) : FIX.agents.delete(c.dataset.fixagent);
  fixPaint();
});
document.addEventListener('keydown', e => {
  if (!FIX.el) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); return closeFixit(); }
  // Keys typed in the panel are the panel's: the page's shortcuts stay out of it.
  if (!e.metaKey && !e.ctrlKey && e.key.length === 1 && !e.target.matches('input,textarea,select')) e.stopImmediatePropagation();
}, true);
/* A link with ?fixit=step~namespace~agents opens the panel there once the data is in. */
window.fixRestore = () => {
  const q = new URLSearchParams(location.search).get('fixit'); if (!q || FIX.el) return;
  const [step, ns, ids] = q.split('~');
  openFixit({ ns: ns || '', agents: (ids || '').split(',').filter(Boolean), step: +step || 1 });
};
