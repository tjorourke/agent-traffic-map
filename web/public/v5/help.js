/* Page and tool descriptions live in Help. */
const HELP_GROUPS = ['Pages', 'Views and switches', 'Explore: Investigate', 'Explore: Cost and capacity', 'Explore: Policy changes', 'Explore: Fleet and sharing'];
const HELP = {
  overview: ['Pages', 'Overview', 'The home page: headline figures, the worker pool, every agent, the Topology of who calls what through agentgateway, and the newest events. Click an agent to hold the whole page to it, or click any figure, box or line to open its card.'],
  agents: ['Pages', 'Agents', 'Opens the Requests card: every agent with its requests and denials. Filter by agent or namespace, sort the list, and click a row to open that agent.'],
  mcp: ['Pages', 'MCP', 'Opens the MCP tool calls card: each MCP server and every tool on them, most used first. Search, narrow to allowed, denied or unused tools, and click one for its card.'],
  llm: ['Pages', 'LLM', 'Opens the LLM card: tokens and model calls in the window, by model and by model route on agentgateway, with the agents that call them. In Simulated it shows sample throughput.'],
  advisor: ['Pages', 'Advisor', 'Changes suggested from the traffic and the configuration that was read, such as a gateway bypass, an unused tool or a missing limit. Filter by type, by namespace or by where the fix goes and open one to preview it. Nothing is applied from this page; Fix it walks through the change.'],
  mode: ['Views and switches', 'Live / Simulated', 'Live reads this cluster and its agentgateway and refreshes every ten seconds. Simulated draws sample agents and traffic made up in the browser: none of it is real and nothing is sent to the server.'],
  exploded: ['Views and switches', 'Exploded', 'The same Topology as three floors: agents on top, agentgateway in the middle, destinations below. Drag the background to turn and tilt it, drag a floor to raise or lower it, and press Flow or Esc to go back.'],
  topogroup: ['Views and switches', 'Agents / Namespaces', 'How the Topology is drawn: one box per agent (the default, scrolling when there are many), or one box per namespace. A namespace box opens in place to show its agents and their lines; Expand all opens every one. With a filter on, only the filtered agents are drawn.'],
  levels: ['Views and switches', 'The trail on every card', 'Every card says where it sits: fleet, namespace, agent, request, then the record. Click any level in the trail to go back up to it. The address carries the level, so a copied link opens the same place.'],
  fixit: ['Views and switches', 'Fix it', 'Four steps from an issue to a change: pick a namespace, pick agents, see the exact change and where it applies, then verify. A change to a kagent object is dry-run and can be applied by a signed-in admin, with Undo. A standalone gateway gets a fragment and a command to run on its host, and Check again reads it back.'],
  replay: ['Views and switches', 'Replay', 'Steps through one recorded trace, hop by hop. Pick it under Find trace, then play or step; each hop shows which gateway check passed it or refused it.'],
  story: ['Views and switches', 'Finance story', 'A made-up story of 20 finance agents sharing ten sandbox slots, played in a loop. It is Simulated only, and nothing in it is recorded.'],
  demo: ['Views and switches', 'Run demo', 'Sends a short set of live, read-only calls through agentgateway so there is fresh traffic to look at: Five steps, or Good vs Bad against the sample namespace. It runs in Live only.'],
  'fx.waterfall': ['Explore: Investigate', 'Request waterfall', 'One recorded request as a timeline: each step (agent, gateway, model call, MCP tool, egress, credential) is a bar, with the slowest step and any denial marked. Pick a trace on the left; Whole trace opens its full tree and who started it.'],
  'fx.diff': ['Explore: Investigate', 'Time travel', 'Compares the configuration at two moments and lists what was added, removed or changed: agents, policies, routes and credentials. It uses saved snapshots where there are two, and the objects’ own creation and change times otherwise.'],
  'fx.incident': ['Explore: Investigate', 'Incident', 'What is failing in the last 24 hours: agents with denials or errors, blocked egress, workers with no free slot, and the latest configuration change. The button holds the whole page to the failing agents.'],
  'fx.alerts': ['Explore: Investigate', 'Alerts', 'Compares each agent’s last 24 hours with its earlier records from the last 7 days and lists what differs from that baseline. Alerts stay on this page; nothing is sent anywhere.'],
  'fx.blast': ['Explore: Investigate', 'Blast radius', 'Pick a Secret or token and see who could use it: the objects that hold it, the agents, MCP servers, providers and egress destinations it reaches, and when it was last used. Only names are read, never a value.'],
  'fx.a2a': ['Explore: Investigate', 'Delegation', 'Which agent handed work to which over A2A, drawn as a graph with loops marked, and the tokens and cost each chain used.'],
  'fx.cost': ['Explore: Cost and capacity', 'Cost heat', 'Model spend per agent for the range, from the cost agentgateway recorded on each call, or tokens per minute where no price is recorded. The button recolours the page by spend.'],
  'fx.budgets': ['Explore: Cost and capacity', 'Budgets', 'Month-end token and cost forecasts per team, agent and model, from the rate so far. A planning figure you type is kept in this browser and enforced nowhere.'],
  'fx.slots': ['Explore: Cost and capacity', 'Slot sizing', 'Sandbox slot figures from Agent Substrate lifecycle records: restore times, peak and average actors running, idle slots and a recommended pool size. Enter a price per slot-hour to see what the idle slots cost.'],
  'fx.whatif': ['Explore: Policy changes', 'What-if and PR', 'Replays the last 24 hours of recorded requests against a fix the Advisor proposes and counts what would be newly denied or newly allowed. Download the change as a pull request bundle; nothing is applied.'],
  'fx.egress': ['Explore: Policy changes', 'Egress builder', 'The destinations sandboxes reached and the ones that were blocked, per namespace, each with Allow and Deny. Preview builds the egress policy, dry-runs it on the API server and shows the difference from the live object; Apply and Revert need a signed-in admin.'],
  'fx.fleet': ['Explore: Fleet and sharing', 'Fleet', 'This cluster’s requests, denials and model cost for the last 24 hours on one row. The environment section lists discovered addresses, issuers and namespaces with their sources.'],
  'fx.ask': ['Explore: Fleet and sharing', 'Ask a question', 'Type a question about the traces in plain words. A read-only agent writes one SQL SELECT, the server runs it as a read-only user, and the SQL and the rows are shown. It works in Live only.'],
  'fx.demo': ['Explore: Fleet and sharing', 'Run demo', 'Sends a short set of live, read-only calls through agentgateway so there is fresh traffic to look at: Five steps, or Good vs Bad against the sample namespace. It runs in Live only.'],
  'fx.share': ['Explore: Fleet and sharing', 'Share', 'Copy a link that reopens this view, or export the page with its data as one read-only HTML file. Accessibility mode and the on-call phone view are switched on here too.'],
  'fx.keys': ['Explore: Fleet and sharing', 'Shortcuts', 'The keyboard shortcuts for the page.'],
  wholetrace: ['Explore: Investigate', 'Whole trace', 'Everything recorded under one trace: who started it, then every agent run, A2A hop, model call, MCP tool call, egress and denial in order, with timings. Where a hop is not recorded, or the trace breaks between services, the card says so.'],
};
const helpText = k => HELP[k]?.[2] || '';

const escH = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/* ---------- the ? panel ---------- */
let helpEl = null, helpBack = null;
function openHelp() {
  if (helpEl) return;
  helpBack = document.activeElement;
  helpEl = document.createElement('div');
  helpEl.id = 'helppanel';
  const group = g => { const l = Object.entries(HELP).filter(([k, h]) => h[0] === g && k !== 'fx.demo'); return `<section><h3>${g}</h3><dl>${l.map(([k, h]) => `<div data-help-item="${k}"><dt>${escH(h[1])}</dt><dd>${escH(h[2])}</dd></div>`).join('')}</dl></section>`; };
  helpEl.innerHTML = `<div class="helpveil" data-help-close></div><div class="helpbox" role="dialog" aria-modal="true" aria-label="Help">
    <header><h2>What is on this page</h2><span class="muted">Press <kbd>?</kbd> to open this, <kbd>Esc</kbd> to close. The keyboard shortcuts are under Explore, Shortcuts.</span><button type="button" class="x" data-help-close aria-label="Close help">×</button></header>
    <div class="helpbody" tabindex="0">${HELP_GROUPS.map(group).join('')}</div></div>`;
  document.body.appendChild(helpEl);
  helpEl.querySelector('button[data-help-close]').focus({ preventScroll: true });
}
function closeHelp() {
  if (!helpEl) return;
  helpEl.remove(); helpEl = null;
  if (helpBack?.isConnected) helpBack.focus({ preventScroll: true });
}
document.addEventListener('click', e => {
  if (e.target.closest?.('[data-help-close]')) { e.stopPropagation(); return closeHelp(); }
  if (e.target.closest?.('[data-help]')) { e.stopPropagation(); e.preventDefault(); return helpEl ? closeHelp() : openHelp(); }
}, true);
/* Registered before the page's and the drawer's own key handlers, so ? and Esc reach the panel first. */
document.addEventListener('keydown', e => {
  if (helpEl) {
    if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); e.stopImmediatePropagation(); return closeHelp(); }
    if (e.key === 'Tab') { const f = [...helpEl.querySelectorAll('button,[tabindex="0"]')], i = f.indexOf(document.activeElement); e.preventDefault(); f[(i + (e.shiftKey ? f.length - 1 : 1)) % f.length].focus(); }
    e.stopImmediatePropagation();
    return;
  }
  if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.target.matches?.('input,select,textarea')) { e.preventDefault(); e.stopImmediatePropagation(); openHelp(); }
}, true);
