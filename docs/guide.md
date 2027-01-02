# kagent Traffic Map: guide

The full reference for deploying and using the app. The [README](../README.md) has the short version.

Live discovers Agent Substrate, kagent and agentgateway resources in the selected Kubernetes context.
Replay uses recorded data. Simulated runs in the browser with one gateway and a separate Finance story.
The logo and title return to Overview and clear the URL. The question mark opens contextual page and tool help.

## Deploy

Use `./deploy.sh` with the current kubectl context or set `KUBE_CONTEXT`. A kind context builds locally
with Docker and loads the image into the corresponding cluster. Set `KIND_CLUSTER` if the context has
a custom name. For other clusters set `IMAGE` to a published image. The script needs Python 3,
and the recording volume needs a default storage class. `./expose.sh` starts a loopback port-forward.
Use `PORT` to choose the local port. Protect any shared endpoint because read access is open.

The deployment uses namespace `agent-flow-ui`. It creates an empty `external-gateways` ConfigMap
on first installation and preserves later entries. The optional `agent-flow-ui-settings` ConfigMap
supplies environment variables. Restart the deployment after changing settings.
`WATCH_NAMESPACES` limits the agent view. Cluster infrastructure remains discoverable.
Set `WRITE_NAMESPACES` to a comma-separated list at deploy time to grant Agent and EgressPolicy
writes in those namespaces. Omitting a previous grant does not revoke it. Review old RoleBindings on upgrades.
The cluster read role includes Services, EndpointSlices, Nodes and Namespaces. The gateway role also
has Secret permissions in the app namespace. Keep unrelated credentials elsewhere.

### Connections

The three `connect-*.sh` helpers each accept a path to a private kubectl env file, create or
update the matching Secret and restart the deployment. Keep these files outside the repository.
Provision accounts, roles and read-only database permissions separately.

* `connect-auth.sh` takes `AUTH_ISSUER`, `AUTH_CLIENT_ID`, `AUTH_REDIRECT_URL` and, as needed,
  `AUTH_INTERNAL_ISSUER`, `AUTH_CLIENT_SECRET`, `AUTH_SESSION_KEY` and `AUTH_ADMIN_ROLE`.
  The endpoints follow the Keycloak OIDC convention. Sign-in stays hidden until configured.
* `connect-clickhouse.sh` takes `CLICKHOUSE_URL`, `CLICKHOUSE_DATABASE`, `CLICKHOUSE_USER` and
  `CLICKHOUSE_PASSWORD`. Use a dedicated read-only login. The database falls back to `default`.
* `connect-demo.sh` takes `DEMO_TOKEN_URL`, `DEMO_CLIENT_ID`, `DEMO_USERNAME`, `DEMO_PASSWORD`,
  `DEMO_GATEWAY_URL` and optionally `DEMO_CLIENT_SECRET`. Ask a question requires `ANALYST_PATH`.
  The five-step demo also requires `DEMO_MCP_URL`, `DEMO_DENIED_PATH` and both the `DEMO_ALLOWED_`
  and `DEMO_DENIED_` variants of `SERVER` and `TOOL`. Only configure safe test targets.
  Good vs Bad uses `DEMO_NAMESPACE` and a single-line JSON array in `DEMO_STEPS`.
  An optional lab scenario and its specific browser checks live under `scripts/antipatterns/`.
  Its allowed egress check calls an internal HTTP probe. Earlier installations that called an external site directly will show that traffic as a bypass. The app and deployment do not run the sample scripts.

Set `LOKI_URL`, `TEMPO_URL`, `PROM_URL` and `DASHBOARD_URL` to override Service discovery.
An explicitly empty value disables that adapter. See [data sources](../SOURCES.md).

## Discovery and bypass

Open **Environment** in Live or **Fleet** in Explore to inspect each source, gateway, listener,
address, issuer and namespace. The header uses the deployment context or the local kubeconfig.
Set `CLUSTER_NAME` when running the binary directly without kubeconfig context information.

Kubernetes Gateway API objects, linked Services, EndpointSlices and DNS answers join the same
address registry as the gateways added from Settings. Standalone entries use `trafficUrl`,
optional `trafficUrls`, `adminUrl` and `tokenSecret`. A gateway can also be supplied through
`STANDALONE_CONFIG` pointing to a mounted YAML or JSON file, `STANDALONE_NAME` and
`STANDALONE_TRAFFIC_URL`. Supply the reachable traffic URL for a wildcard bind.
Use unique gateway names. The optional admin proxy needs `NET`, `PORT` and `UPSTREAM_ADMIN`.
It accepts `UPSTREAM_STATS` and `ADMIN_SECRET`. Never put credentials into URLs.

Direct model and MCP requests and successful external egress are bypasses when neither the
requested address nor the connected peer matches a gateway. Blocked egress is separate.
An explicit port must match. Records with no port can only be matched by host.
Discovery refreshes every 30 seconds. Historical events are checked against the current inventory.
An old listener can be kept in `trafficUrls` for historical classification.

### Adding a gateway from the website

**Settings**, **External gateways** lists the registry for everyone. After signing in (top right) an
account that holds the Keycloak role `agent-flow-ui-admin` also gets **Add gateway**, **Change** and
**Remove**. The form takes the name, the traffic URLs, the listeners, the key names, the admin URL,
the admin token and an optional **Gateway UI address** (`uiUrl`). **Test connection** has to pass before **Save** is offered, and changing the admin URL
or the token asks for another test. Saving writes an entry to the ConfigMap in the registry and puts
the token in a Secret called `agw-gw-<name>`, labelled `agent-flow-ui/gateway-token=true`.

The token is write-only. It goes into the Secret and to the admin URL, and no answer, page or log line
carries it afterwards; **Change** shows an empty field, and leaving it empty keeps the stored token. A
stored token is only ever sent to the admin host it was saved for. The server updates and deletes only
Secrets that carry its label, so a Secret someone else made is left alone
when its gateway is removed.

## Using the map

The signed-in chip shows an avatar with initials, and on a wide screen the first name and the role (admin or
read only). Clicking it opens a menu with the full name, the role and **Sign out**. Under 1000px wide only the
avatar shows. Signed out it is a **Sign in** link, and with sign-in not set up it is not there at all.

On the Overview, one click selects an agent. The selected agent has a small **Open** pill beside its box in the
Topology, as well as **Open** on its row in the Agents panel and **Open details** beside the filter chip; each
opens the agent's card, and so do a double click and Enter.

Every line in the Topology can be clicked, and so can the labels on it (`bypass · <agent> · N requests`,
`N denied requests`, `via gateway`). The hit area is wider than the line and stays invisible. Under the pointer
or the keyboard focus (Tab, then Enter) the line itself keeps its colour, gets 1.5px thicker with a soft glow,
and the other lines dim. A line opens the card of that path: which agent, which target, the
gateways it went through or that it went round them, requests, denied, last seen, what was asked for and the
recent requests on it, each with a link that opens its trace in Replay when the record carries a trace id. It
also makes that agent the page's filter. For a bypass the card says what was called directly and lists the
policies on the skipped gateway that never ran. A label that stands for several paths, and a trunk in the
Topology drawn by namespace, opens the list of those paths. The lines in an agent's own card work
the same way. The lines inside Replay are not
clickable yet.

### The Agents panel

The panel on the left of the Overview lists every agent: in Live that is every kagent Agent in the watched
namespaces, whether or not it has traffic. No card is faded. Each has a status badge instead: **Running**,
**Suspended** or **Idle**, plus a red badge with the denied count and an amber **bypass** badge where they
apply. Suspended means the agent has sandboxes and none of them is running (the server calls that state
`Idle`). Idle means it has no sandbox at all (the server's `Ready`). The mapping is `agentState` in
`web/public/v5/typeahead.js`, over the states set in `server/snapshot.go`.

The list is grouped by namespace by default, each namespace under a header that collapses and shows its agent
count; **By namespace** turns the grouping off and on, and the sort (most active, most denied, name) is
still there. The panel header reads, for example, `36 agents · 0 running`, and the pills are **Running**,
**Suspended**, **Idle**, **Denied** and **Bypass**, each with its count.

The cards behind the KPIs (Requests, Tokens, MCP tool calls, Denied, Latency) and the **Agents** page list
every agent too. The old "and N more agents" cut-off is gone: a card with more than eight agents shows them in
a scrolling list with a **Find an agent or namespace** box, a namespace select and a sort (most requests, most
denied, name), and a line under it says how many of the agents are showing.

### Finance story

Select Simulated and open Finance story, or use `/?story=finance`. Previous, Next and Play
step through the browser-only scenario. The three panels show sandbox occupancy, the current
request and its outcome, and recent activity. Escape returns to the map.

### The classic app (Replay)

Inside Replay, the first row holds the KPIs (Sandboxes, Requests allowed,
Requests denied, Egress blocked, Gateway bypass), **Present**, **Animation**, the actor to worker pressure dial
and **Filters** (pool, Top-N, window and flow types; Top-N is not offered in Simulated). Under it a caption band
says what the current step is doing, with its outcome and step number; on a refusal it turns red and names the
policy and reason. Then comes playback.

* **Flow** (Replay): the **Agents** column, **Gateway** (agentgateway), **Destinations** (MCP tools, A2A
  agents, LLMs) and **Egress** (`atenet-egress`). agentgateway shows its three stages in order, with
  workload and sign-in issuers as chips inside **Auth / JWT** and `k8s-credential-provider` as a chip
  inside **Credential injection**. The column has full cards for running and transitional agents, one-line
  chips for suspended and idle ones (`+N more` expands in place) and a slot count with a capacity bar. The
  current step is drawn as one path down the gateway's rail of three checks, with a tick at each check
  passed, or a stop mark where it was refused and the policy and reason on that card. Each check lists its
  policies; the ones the call's record names are ticked. Everything off the path steps back. A suspended agent never has a live path.
  The frame has the home page's glass look and follows the backdrop and the accessibility mode chosen on the
  main page (solid surfaces, no picture, no blur); a system set to more contrast or less transparency gets the
  same.

### Agent colours and paths

Each agent has one colour, picked from twelve by a hash of its namespace and name, so it is the same after a
reload. It is a dot beside the name wherever an agent is listed, and the colour of every
line that agent's calls draw, from its card through agentgateway to the MCP server, model, A2A callee or
egress. Agents that share a stretch run side by side. Past twelve agents colours repeat, and some pairs are
close for colour-blind readers, so the name is always beside the dot. State is written in a separate badge.

* Every agent's route is always drawn, pale (about 30%) in its own colour. Lines are bundled: agents of a namespace
  join, the bundles go into agentgateway together, and one trunk leaves it for each kind of destination, as wide as
  its share of the calls. No line goes from an agent to a server or model except through agentgateway.
* Selecting an agent, MCP server, tool or policy draws its lines in full and drops the rest to about 10%. In Party
  and Replay the step on screen is drawn in full too.
* A denied call has a red cross where it was refused, and is dashed from there to where it was going.
* A call that skipped agentgateway is dashed amber, or red on a selected line that `atenet-egress` blocked.
* In Live the pale lines come from every event the server still holds (up to 1,500), not only the chosen window,
  so a quiet hour still shows who calls what. Beyond 200 distinct routes the busiest are drawn.

### Movement

Lines are drawn whole and never animate. Dots travel along them from agent to gateway to destination, at a rate in
proportion to the calls: the last five minutes in Live, the scenario in Party and Replay. With no recent calls there
are no dots. A new event sends a brighter dot at once, an allowed request may send a ring back, and a refused one
stops at the hop that refused it with a red flash. Running workers breathe, counts roll when they change and the
newest event slides into Events. **Animation** in the header turns this off; it is also off when the system asks for
reduced motion. Present always animates, a little slower.

### Design

Solo brand is the only design, in light and dark (the header's sun and moon). There is no design switcher, and a
`?skin=` in an old link is dropped. Solo purple is an accent only: the agentgateway header, selection, the active
tab and the pressed buttons. The panels inside Replay are the home page's glass, a little
more solid and without the live blur.

The tab icon (`favicon.svg`, `favicon.ico`), `apple-touch-icon.png` and the web manifest `site.webmanifest`
(which names `icon-192.png`, `icon-512.png` and a maskable one) are in `web/public` and linked from both
`index.html` and `classic.html`.

The inspector dock folds away when it has fewer than three records to show, a dock along the bottom is only as tall
as its content, and a dock moved down for a grid goes back afterwards.

### The inspector dock

One dock with a single tab bar: **Activity**, **Events**, **Agents**, **Usage & Coverage** and **Telemetry**,
plus **Hardening**, plus closable tabs for a drill-down, the agents that used an MCP server, or an agent's
history. It sits on the right or along the bottom, collapses, and can be resized by dragging its edge (or
with the arrow keys). Position and size are saved in the browser. Below 1180px wide it is a drawer under
the canvas, shut until a tab is picked.

### Clicking in the dock

A click in a dock tab narrows that tab and never changes tab. The filter shows as a chip (**Agent: name ×**,
**MCP: server ×**, **Trace ×**) and the agent is highlighted on the canvas. **Open in Activity** beside an agent
chip, and **Open in Inspector** beside a trace chip, are how you go further. The agent filter is shared by the
tabs; the MCP filter applies to **Usage & Coverage** and **Hardening**. In Usage & Coverage an MCP filter shows
the agents that called the server, with all of their model, egress and guardrail records.

The **Agents** tab is a grid: namespace, worker, state, last active, LLM calls, tokens, MCP calls, denied, and
a mark for a gateway key in the pod or a bypass. Headers sort. In the right dock it keeps name, state and last
active.

### Finding an agent

On the home page every **Find an agent or namespace** box works the same way: the one in the Agents panel, the
ones above the agent lists inside cards, and the header search (⌘K). As you type, the matches come in two
labelled groups, **Namespaces** and **Agents**, each with its count; a namespace row says how many agents it
has and how many are running, and an agent row shows its namespace and status badge. Up and Down move, **Enter**
picks, **Esc** closes the list and a second **Esc** clears the box. A pick becomes a chip, and several chips
can be combined, namespaces and agents together: the list then shows anything that matches any of them. A
namespace chip means every agent in it. **Backspace** in an empty box removes the last chip.

In the header search, typed text is answered in the groups Namespaces, Agents and Everything else. **Enter** on
an agent opens its card, and on a namespace adds it to the Agents panel's filter. **Shift+Enter**, or the
**+ filter** mark on a row, adds a namespace or an agent to that filter and keeps the search open, so several
can be added in one go.

In the classic app (Replay), type part of an agent or namespace name in the search box at
the top of the Agents column, or in the **Agents** tab. What is drawn narrows as you type,
and a list shows the matches with their namespace and state. **Enter** (arrow keys choose) or a click focuses
that agent and opens its Activity tab (from the search box inside the **Agents** tab it narrows that tab). **×** or **Esc** clears the
text. The namespace selector next to it applies the same way. Going to
an agent the filters hide, such as an A2A callee in the Activity tab, clears them.

### Timeline and agents

During replay or scrubbing, agents with events at the playhead are outlined in the Topology and the Agents panel, and the other agents are dimmed. Each Topology agent row has a small activity line covering the same window as the timeline; phones hide these lines.

Tap a timeline bar to list the agents in that interval with their event counts. Tap an agent in that list to scroll to and highlight it in the Topology and the Agents panel. Tapping an agent itself filters the timeline to that agent; remove the **Timeline** chip to show all agents. **Show agents** expands rows for the busiest agents in the visible window.

To move the timeline left or right without changing the zoom, swipe sideways on the strip with one finger. With a mouse or trackpad, scroll horizontally or hold Shift while scrolling. The ‹ and › buttons beside **Back** move the window by half its width, as do the Left and Right arrow keys when the timeline has focus. **Back** returns to the window before a continuous pan. The timeline stops at the beginning of the recorded data and at the present.

When the timeline is zoomed, panned or set to a selected period, the Agents list hides agents with no events in that window. During replay, the window is the playhead interval, even inside a zoom, and Events lists that same interval. **Show N idle agents** brings those agents back. The same control appears beside the agent count in the Topology, and hides idle agents there too. If the playhead interval has events but no requests through the gateway, the banner says so, for example "34 events, none through the gateway". If the requests in the interval were all made by a caller that is not an agent, the banner adds "none from an agent". **Reset** or **Back to live** restores the full list.

### Focus and drill-down

Click an agent card or slot to focus it. The connectors, stages, chips and destinations it used are lit, the
destination boxes list only what it called, everything else dims, and each agent it called over A2A is ringed
and badged, including ones that are suspended or idle. The **Activity** tab shows its workload identity
(namespace, service account or SPIFFE ID, runtime class), the credentials verified or injected, its MCP
tools and LLM calls with token totals, A2A callees (click one to switch to it), direct egress and one
timeline with durations. It covers what is on screen: the current window in Live, and up to the
current position in Party and Replay. **Close (Esc)**, a second click or a click on empty canvas clears it.

Click a KPI, a component box or an identity chip for its drill-down: the records behind it, with the matching
agents and connectors highlighted. Credential records show names and scopes, never a secret value.

A drill-down with refusals opens on **Denied**, with **Allowed** and **All** beside it, a text filter (agent,
destination, tool, reason), one-line records that expand, and ten records a page.

Cards carry an `MCP` or `A2A` badge when the agent has called one, and a small shield when it has a
hardening finding.

### A suspended or idle agent's past

The Activity tab of any agent lists its last actions over 30 days, newest first (model calls and tokens, MCP
tool calls, A2A, egress, injected credentials), and when it last ran and was suspended. The telemetry holds
no reason for a suspension, and the tab says so. **Replay journey** replays its most recent trace on
Flow while the Activity tab stays open. An agent with nothing recorded says `No recorded activity`.
Gateway traces are kept for 7 days, so an older action has no replay.

### Agents that used an MCP server

Click a server in the **MCP tools** box. The agents that used it are outlined,
suspended and idle ones included, and the dock lists them along the bottom with namespace, state, calls,
tools, allowed, denied, errors and last call. Columns sort, the box filters, and a row narrows the grid to that agent.
A `tools/list` request is not counted as a call. **Call records** opens the drill-down for the window.

### Hardening (Part 7)

A dock tab with a sub-tab and count for each check, each a filterable grid with the reason. A row narrows
every count and grid to that agent (an MCP server row, to that server) and highlights it on the canvas. Red
means a call was denied; records where a control held are listed without being counted.

| Sub-tab | Finds |
|---|---|
| Gateway bypass | calls to a model, MCP server or external destination that left the sandbox without going through agentgateway. Live lists the past 30 days, as far as Loki goes back. A row narrows the tab to that agent and draws that path |
| No JWT | MCP calls made with an API key, or with no `jwt.sub` |
| MCP tool rules | tool calls on a route with no tool rules; calls the rules refused |
| Guard / limits | model calls with no guardrail pass, guard rejections, rate or budget limits |
| Direct egress | `atenet-egress` connections that skip agentgateway |
| Gateway key in agent environment | agents whose ModelConfig mounts agentgateway's key as `OPENAI_API_KEY` in the pod. It is the gateway key, not the model provider key |
| Upstream secrets in MCP servers | MCP server pods holding the secret for the service behind them |
| Other keys and workload ID | any other key in an agent's environment; no identity or injected credential |

In Party, `expense-approver` (mounted API key) and `tax-withholding` (no prompt guard, goes to the model
provider directly) fail these on purpose.

### Usage & Coverage

A dock tab: exact LLM tokens (input, output, total) per agent, per model and per namespace for the window,
top agents, top MCP servers and tools by call count (there are no per-MCP-server token figures), whether egress and
guardrail records are arriving, where keys and injected credentials are, and a 24 hour activity map. In Live the credential list is read from
`ModelConfig`, template and pod specs: names of environment variables and volumes only, never a Secret.

Token counts come from `genai_spans` through `/api/tokens`. A model call that reported no usage is counted
as unreported rather than as zero tokens. The LLMs box in Flow shows the namespace totals and each agent's
total.

Events, the Activity tab, the drill-downs and Telemetry hide allowed MCP discovery and keepalive calls
(`tools/list`, `prompts/list`, `resources/list`, `server/discover`, `subscriptions/listen`, `initialize`,
`ping`). A pill says how many, and switches them back on.

### Lifecycle states

The six states are `STARTING`, `RUNNING`, `SNAPSHOTTING`, `SUSPENDED`, `RESUMING` and `IDLE`. In live data they
are folded from kagent's agent state and `ateapi`'s actor state (`SUSPENDING` reads Snapshotting). The dial is
green below 70% of worker slots held, amber to 89% and red from 90%.

### Replay

Under **Find trace**, choose a range (15 minutes to 7 days, or custom dates in your time zone), filter by agent or outcome,
or paste a trace ID or span ID. A span ID finds its trace wherever it is in the last 7 days and jumps
to that hop. **Play / Pause**, **Prev / Next hop**, the timeline and 0.5x to 4x step through it. A hop
is shown for at least 1.6 seconds and the caption gives the measured time. A layer with no record in
the trace says so (for example `No identity span recorded`). **Recordings** plays or captures a
recording and opens the **Telemetry** tab.

A stage counts as applied when the call carried a verified issuer, when a policy of that kind is
attached to the route it took, or when it refused the call. Calls reported only from inside a sandbox
have no gateway evidence, so no path is drawn for them. On a call refused by guard and limits,
authentication follows the policies attached to the route, and an attached upstream credential reads
`evidence unknown` because the call was never forwarded.

The Activity tab's **Inspector and replay history** opens an agent in its own dock tab, with **Live** (its events)
and **Replay history** (its ClickHouse sessions, each with a replay). It reads 24 hours first and widens to
7 days if that is empty; 7 days takes about 15 seconds. Verified data sources are in
[SOURCES.md](../SOURCES.md).

### Agents or namespaces in the Topology

The Topology draws one box per agent by default, however many there are up to 60: past what fits, the canvas
scrolls down inside the panel. **Agents / Namespaces**, top left of the canvas, switches to one box per
namespace. A namespace box opens in place (click it, or Enter) to show its agents with their own lines; several
can be open at once, **Expand all / Collapse all** does them all, and the choice and the open boxes are
remembered per browser (localStorage `afv5.topo`) and carried in the address (`?topo=ns&groups=a,b`). The Open
pill and every clickable line work for agents inside an open namespace. More than 60 agents are always grouped.
A namespace with issues carries an amber **! n** badge that opens **Fix it** for it.

With a filter on (one agent, chips or typed text) the Topology draws only those agents, one box each, never
the namespace boxes. An agent with no traffic in the range says so beside the filter chip and under its box,
and the figures, events and worker pool show that agent's zeroes.

### Levels: from the fleet down to one record

Every area starts far out and goes in one level at a time, and a trail at the top of every card and page says
where you are. Each level above is one click away, and the address carries the level (`?open=` for the cards,
`?ctx=` and `?ags=` for the filter, `?trace=` and `?span=` for a trace, `#advisor?type=&ns=` for the Advisor).

| Area | Levels |
|---|---|
| Topology and agents | fleet, namespace, agent, path (a line), request, whole trace, record, raw attributes |
| Gateways | fleet, gateway, policy, the denied requests, the request |
| MCP | MCP servers, server, tool, the calls |
| LLM | all providers, provider or model, the callers, the calls |
| Advisor | all advisories, category, namespace, agent, evidence, Fix it |

The trail is built in `web/public/v5/levels.js` from the card's own key and the cards under it. A gateway's
listeners and routes are listed inside the gateway's card and do not have a level of their own yet.

### Fix it

**Fix it** is a four-step panel from an issue to a change. It opens from the Advisor (**Fix it** in the bar,
and on each agent's card and each previewed advisory), from the red and amber badges on an agent in the Agents
panel, and from the amber badge on a namespace box in the Topology. `?fixit=step~namespace~agents` opens it
at the same place.

1. **Pick a namespace**: every namespace with its count of issues.
2. **Pick agents**: each agent's issues with the evidence (count, last seen, an example trace) and why it is
   a problem. The issues: gateway bypass, a key in the environment, an upstream secret in an MCP pod, an MCP
   route with no rate limit or no tool rules, requests stopped by a limit, egress blocked, prompt guard
   refusals, a tool the gateway refuses.
3. **Fix**: the exact change and where it goes: **(a) kagent config** (an Agent or an EgressPolicy in the
   cluster), **(b) standalone agentgateway** (a file on the gateway's host), or **(c) in-cluster agentgateway
   policy** (OSS `AgentgatewayPolicy` and Enterprise `EnterpriseAgentgatewayPolicy`, both shown). A cluster
   object gets a before and after diff, the whole YAML to copy and a server-side dry run. **Apply** is for a
   signed-in admin only (the same Keycloak role and CSRF token as the gateway and egress writes), dry-runs
   again, writes, and keeps the object as it was for **Undo**. The app has no access to the standalone
   gateway's host: it shows the fragment for the operator to apply, and **Check again** reads the gateway back and says whether the fix landed.
4. **Verify**: sends the agent the same message `quick.sh test` sends it and reads back whether each issue
   is still present. Only the sample agents have a test request.

RBAC for this: `update` and `patch` on `agents.api.kagent.dev` in the namespaces that hold agents, beside the
EgressPolicy verbs. No create and no delete. The applied changes are kept in `fixit-history.json` in the
data directory.

### Agent filter

One click (or tap) on an agent, in the Agents panel or in the Topology, selects it as the context for the
whole page. No card opens. From then on the headline figures, the topology counts and lines, the events
feed, the worker pool, every card and every tab of the Explore drawer show that agent alone, its lines are drawn
in full with its traffic moving along them, and a chip reading **Filtered: name ×** sits on the page, in
each card and in the drawer. The agent list keeps every agent with its own totals so you can switch. A box
or line the agent never used says so and shows nothing of anyone else's. `?ctx=<agent>` in the address
carries the filter.

| To | Do |
|---|---|
| Select an agent | click or tap it; **Space** on a focused agent |
| Open its card | **Open** on the selected agent's row, **Open details** beside the chip, a double click, or **Enter** |
| Clear the selection | the chip's ×, **Esc** with no card open, a click on the selected agent again, or a click on empty space (the page background, the title area, a blank part of the Topology) |

**Esc** closes an open card first and keeps the agent selected; a second **Esc** clears it. On a phone the
gaps between cards are too narrow to hit, so use the ×, the title area or the agent again.

Each agent's colour comes from eight tokens (`--a-inv` to `--a-8` in `proto.css`), picked by a hash of its
name. A token with no value draws nothing at all, because an SVG stroke with an unknown variable falls back
to `none`; `e2e/select.mjs` fails if any line on the page has no colour.

Which record names the agent on each hop:

| Hop | Named by |
|---|---|
| agentgateway, a model call with an actor token | The `agent` the gateway logged (`<namespace>/<name>`, resolved by its agentid plugin). |
| agentgateway, with a JWT | `jwt.sub` of the form `actor/<space>/<session>`, the sandbox identity; the session is matched to its agent through `substrate_actor_lifecycle`. Failing that, a trace id shared with the agent's own spans (`ServiceName` is the agent). |
| agentgateway, with an API key (model calls) | Only a trace id shared with the agent's spans. On its own the span carries `agentgateway.keyName` and no caller, so a call that arrives with a key and no shared trace cannot be given to an agent and is hidden while the filter is on. |
| Egress and credential events | The sandbox session in the record, matched to its agent the same way. |

**Ask a question** reads the recorded activity of every agent, so it is not offered while the filter is on. Gateway
policies, routes and worker capacity are shared and are not split by agent. In Live the overview reads
the app's event store (24 hours from ClickHouse, older from Loki), where the Explore tabs read ClickHouse
directly, so for traffic older than a day the two can differ.

## Explore

Use the page toolbar to open **Explore**. The categories group investigation, cost and capacity,
policy changes, and fleet and sharing tools. Fleet uses the current map window. Other tools can
load their own trace range. Run demo opens a panel where you choose and start the calls. Run demo, Ask, recording and the Verify
run of Fix it make real calls or write on the server, so each needs a signed-in admin and the CSRF token;
without sign-in configured they are off and the panel says so.

### Whole trace

A whole trace is everything recorded under one request, as a tree. It opens from a row of the Request
waterfall, from an event, from an agent's card (**Open whole trace**, its newest run) and from Replay, and
the address keeps `trace` and `span` so the link reopens it. In Simulated the same view is built from the
sample fleet. In Live it reads `GET /api/wholetrace?trace=<id>` (also `?span=<span id>`, and
`?session=<sandbox>&at=<RFC 3339>` for a record with no trace id). It shows:

* who started the trace: a person, from the readable claim the gateway records beside `jwt.sub` on its JWT
  routes; an API key, by its name; an agent sandbox, from a `jwt.sub` of the form `actor/<atespace>/<session>`;
  the platform, when only Agent Substrate records carry the trace id; or unknown. It names the record this was
  read from and lists what is not recorded;
* the full tree with timings: agent runs, A2A hops, model calls, tool and MCP calls, egress and refusals;
* the pieces of the same request that have another trace id, each with how it was matched;
* what does not join.

### Egress allow and deny

The **Egress builder** tab lists, per namespace, the destinations its sandboxes reached and the ones that were
blocked, each with **Allow** and **Deny**. **Preview** builds the kagent `EgressPolicy`
(`api.kagent.dev/v1alpha3`), sends it to the API server as a dry run and shows the difference from the live
object. Listing and previewing need no sign-in. **Apply** needs a signed-in admin and the CSRF token, and
writes only what was previewed: if the policy changed in between, or the preview is more than five minutes
old, it asks for another preview. **Revert** puts a policy back to what it was before a change, with a preview
first. Each applied change is a revision in **History**, kept in `$DATA_DIR/egress-history.json` (the newest
200). In Simulated the tab runs over sample data and writes nothing.

What the server will and will not do (`server/egresspolicy.go`):

* An `EgressPolicy` is an allow list and has no deny field. Deny means taking the origin out of the list. A
  host that a wildcard grants cannot be taken out on its own, and a host no policy grants has nothing to
  remove.
* The app creates and updates policies and never deletes one. When the last host goes, the policy keeps the
  placeholder `https://no-egress.invalid`, which never resolves, because the schema wants at least one
  destination.

| Endpoint | Purpose |
|---|---|
| `GET /api/factory/records?range=1h\|24h\|7d\|30d` | gateway spans, egress and credential events, sessions, lifecycle |
| `GET /api/factory/config` | inventory with redacted specs and secret names, never values |
| `GET /api/factory/snapshots` | configuration snapshots for time travel |
| `POST /api/factory/demo`, `/api/factory/ask` | run the demo (`{"mode":"goodbad"}` for Good vs Bad); ask a question |

## Development

Build from the repository root with `(cd web && npm ci && npm run build)`, then `go run ./server`.
Use `API` for the development server proxy. Run `go test ./...` and `(cd web && node --test e2e/*.test.mjs)`.
From `web/` run `node e2e/generic.mjs <deployment-origin> <screenshot-directory> [expected-bypass-agent]`
with Playwright Chromium installed. With a sample agent argument this checks that its traffic accounts
for all bypasses in the last hour. The script reads data without starting a demo or writing policy.

Run demo (five steps) and Ask a question call the configured analyst agent, whose model may cost money.
`e2e/factory.mjs` batches 1 and 4 start them, so they first read `GET /api/factory/demo` (`analyst`, `analystModel`)
and stop before any call unless the model name matches `MOCK_MODEL_PATTERN` (default `mock`); `ALLOW_REAL_MODEL=1`
is the deliberate way past. With the sample installed, `scripts/antipatterns/mock-analyst.sh on` points the app at a
mock analyst for a test run and `off` puts the app's own analyst back. Run the live suites one at a time.
`node e2e/shots.mjs <deployment-origin> <directory>` takes one screenshot of each main view at 1280, 1440 and 1920,
light and dark, and changes nothing.

## API

| Endpoint | Purpose |
|---|---|
| `GET /healthz` | liveness |
| `GET /api/snapshot?limit=` | KPIs, pools, agents, recent events, source health, watched namespaces |
| `GET /api/activity` | the last 30 days per agent (actions, lifecycle, newest trace) and per MCP server (which agents, how often); cached for a minute |
| `GET /api/timeline?range=` | `1h`, `24h`, `7d` (default) or `30d`:  all normalised events and their routes for the Overview timeline, replay Topology and Events, with the earliest event and any shorter source retention; cached for a minute. Use `from` and `to` (RFC 3339) instead of `range` to load a specific window within the last 30 days. |
| `GET /api/tokens?range=15m\|1h\|6h\|24h\|7d` | exact LLM tokens per agent, model and namespace; default `1h` |
| `GET /api/events` | SSE: `hello`, `flow`, `heartbeat` |
| `GET /api/trace/{id}` | events and allow-listed span attributes for one trace |
| `GET /api/wholetrace?trace=<id>` | one trace as a tree: who started it (`initiator`, with the record it was read from and what is not recorded), every record in tree order (`spans`: agent invocations, A2A hops, model calls, tool and MCP calls, egress, refusals), the pieces of the same request that have another trace id (`joins`, each with how it was matched) and what does not join (`missing`). Also `?span=<span id>`, and `?session=<sandbox>&at=<RFC 3339>` for a record that has no trace id |
| `GET /api/telemetry/sessions`, `/traces` | past runs; `range=15m\|1h\|6h\|24h\|7d` or `from`, `to` (RFC 3339), `agent`, `outcome=ok\|blocked\|error`, `active=1`, `limit`, `offset` |
| `GET /api/telemetry/traces` | also returns `traces` summaries (`traceId`, `rootSpanId`, `startTime`, `durationMs`, `agent`, `outcome`, `spanCount`, `hopSummary`); with `spanId`, `traceId` or `include=spans` each carries its ordered `spans`, the asked one marked `matched` |
| `GET /api/telemetry/replay` | events, spans and source coverage for a window, `trace_id` (or `traceId`), `spanId`, `session_id` or `agent` |
| `GET /api/telemetry/spans` | the newest spans; with any of `from`, `to`, `range`, `spanId`, `traceId`, `agent`, `outcome`, spans and trace summaries from history |
| `GET /api/replay/recordings` | fixtures and recordings |
| `POST /api/replay/start` `{"id":...}` | returns a recording for this viewer to play |
| `POST /api/replay/stop` | back to live |
| `POST /api/record/start`, `/api/record/stop` | capture live events to JSON (signed-in admin) |
| `GET /api/status?window=&alerts=&since=&fleet=1` | (bearer token) the roll-up for a phone: state, reasons, counts and the newest alerts, and with `fleet=1` every agent and the worker pools. See [Status](#status) |
| `POST /api/status/mock?scenario=healthy\|warning\|incident` | (bearer token) only when the server runs with `MOCK=1`: switch the invented scenario |
| `GET /api/phone/connect` | (signed-in session, same origin, CSRF token) the link and QR code that connect the phone app: `server`, `host`, `link`, `qr` (an SVG). Never cached |

| `GET /api/auth/me` | whether sign-in is set up, who is signed in, whether they may write, and the session's CSRF token |
| `GET /auth/login`, `GET /auth/callback`, `POST /auth/logout` | sign-in through Keycloak and back; sign out |
| `GET /api/gateways` | the registry: names, URLs, listeners, key names, the token Secret's name and whether it holds a token. Never a token |
| `POST /api/gateways/test` | (admin) read a gateway's admin URL with the token given, or the stored one for the same host |
| `POST /api/gateways`, `PUT`, `DELETE /api/gateways/{name}` | (admin) add, change, remove |
| `GET /api/egress?range=15m\|1h\|6h\|24h\|7d&namespace=` | per namespace: the destinations sandboxes reached and the ones blocked, the EgressPolicies and their origins, and whether the namespace may be changed; default `24h` |
| `POST /api/egress/preview` `{"namespace","policy","allow":[],"deny":[]}` | the EgressPolicy the change leads to, the API server's dry run, the diff against the live object and, when the dry run passed, a `previewToken`. Writes nothing and needs no sign-in |
| `POST /api/egress/apply` `{"namespace","previewToken"}` | (admin) write what was previewed, if the live policy is still the one previewed; returns the revision |
| `GET /api/egress/history?namespace=` | the applied changes, newest first, each with the state it replaced |
| `POST /api/egress/revert` `{"namespace","revision","preview"}` | (admin) put a policy back to what it was before a revision; with `"preview": true` only show what that would do |
| `POST /api/fixit/plan` `{"namespace","agent","issue","target","item"}` | the change for one issue: where it applies, the diff and dry run for a cluster object, or the fragment and command for a standalone gateway |
| `POST /api/fixit/apply` `{"previewToken"}`, `POST /api/fixit/undo` `{"id"}` | (admin) write the previewed change to the Agent; put it back |
| `POST /api/fixit/check` | read the object or the gateway again and say whether the fix is in place |
| `POST /api/fixit/verify`, `GET /api/fixit/verify?agent=` | send a sample agent its test request again; the result and the records since |
| `GET /api/fixit/history?namespace=` | the changes applied from Fix it, newest first |

POSTs need `Content-Type: application/json` and refuse cross-origin requests. The gateway writes, the
egress apply and revert and the Fix it apply and undo also need a signed-in admin and `X-CSRF-Token`.

### Status

`GET /api/status` needs `Authorization: Bearer <token>` and nothing else: no session cookie. The
token is `STATUS_TOKEN` (the Secret `agent-flow-ui-status-token`, key `token`, made by `deploy.sh`),
or one the server makes and keeps in `DATA_DIR/status-token`. A missing or wrong token gets `401`
with `WWW-Authenticate: Bearer`. The token opens this endpoint only.

```sh
kubectl -n agent-flow-ui get secret agent-flow-ui-status-token -o jsonpath='{.data.token}' | base64 -d
```

| Field | Meaning |
|---|---|
| `mode` | `live`, or `simulated` when the server runs with `MOCK=1`. Replay and the page's own Simulated mode are per viewer and happen in the browser, so the server never reports them |
| `state` | `incident` when a call went around the gateway or a gateway is down; `warning` when a call was denied or a budget or rate limit was hit; else `healthy` |
| `reason`, `short` | the worst reason as a sentence, and in at most 28 characters |
| `reasons` | every reason, worst first: `severity`, `kind` (`bypass`, `gateway`, `denied`, `budget`), `text`, `count` |
| `windowMinutes` | the window the counts cover: `window`, 5 to 1440, default 60 |
| `counts` | `denied`, `bypass`, `budgetHits`, `gatewaysDown`, `gatewaysTotal`, `agentsWithErrors`, `agents`, `calls`. A call that failed upstream is counted in `agentsWithErrors` and does not change the state |
| `traffic` | `callsLastMinute` and `deniedLastMinute`; 0 means idle |
| `alerts` | the newest `alerts` entries (default 20, at most 100) with `seq` above `since`, newest first |
| `cursor` | the highest `seq` given out so far |
| `fleet` | only with `fleet=1`: `agents` and `pools`, described below |

An alert has `seq`, `id`, `at`, `severity`, `kind`, `resolved`, `title`, `reason`, `agent`,
`namespace`, `gateway`, `target`, `policy` and `link`. `link` is a path on this site: `/?ctx=<agent>`
opens the page filtered to that agent, `/?ags=ns:<namespace>` filters the Agents panel to a
namespace, and `/` is used when the alert names neither.

The server looks every 20 seconds and on every request, always over the last 60 minutes whatever
`window` a request asks for. Something new that is wrong is written once with the next `seq`: an
agent and destination that bypassed the gateway, a gateway that went down, an agent refused at a
target by a policy, or by a budget or rate limit. It is marked `resolved` when it is no longer true
(for a call, when the last one has left the window) and written again, as a new entry, only if it
comes back. A change of the overall state is an entry of `kind` `state`, whose `severity` is the
new state (`healthy` included). The last 500 entries are kept in `DATA_DIR/status-outbox.json`, so
`seq` goes on after a restart. Marking an entry resolved does not give it a new `seq`: ask without
`since` to see which of the older alerts have closed.

`fleet=1` adds the agents and the worker pools, for the phone app's Agents and Workers tabs. They are
a projection of the model `GET /api/v5` builds over the same `window`, so the phone and the page show
the same thing; token totals and traces are left out, so nothing extra is read from ClickHouse or Tempo.

* An agent has `name`, `namespace`, `state`, `pool`, `worker`, `sinceMinutes`, `requests`, `denied`,
  `bypass`, `series`, `events` and `link`. `state` is the badge the Agents panel shows (`running`,
  `suspended`, `idle`, `starting`, `pending` or `unknown`). `sinceMinutes` is the time since its last
  resume or suspend record, `-1` when there is none. `series` is its requests over the window in 24
  buckets, oldest first. `events` are its newest eight, each with `at`, `kind` (`allowed`, `denied`,
  `bypass` or `lifecycle`), `title` and `detail`.
* A pool has `id` (`namespace/name`), `runtimeClass`, `slots`, `used` and `workers`; a worker has `id`,
  `slots`, `used` and the `agents` holding a slot on it. `used` is what the worker reports, which can
  be more than the agents it names. These are current values: no source keeps slot history.

With `MOCK=1` the four invented agents run in two pools of four slots, one agent is suspended, and the
`incident` scenario fills the finance pool.

Bypasses are the ones the Live view shows, found in the egress log. The ones only an agent's own
span shows (the Bypass report's ClickHouse rows) are not part of the status.

## Limits

* Recordings and configuration snapshots live on the PVC `agent-flow-ui-data`; removing the namespace removes them.
* Live back-fill comes from Loki (7 days, newest 1,000 lines per source) and ClickHouse (24 hours).
* Telemetry history is limited to 7 days, 25,000 events and 30,000 Loki lines per source. A wide
  window can hit these; the panel and banner say so. Narrow the window or pick a run.
* Pool capacity and counters in a replay show the cluster now, not at the time.
* Egress and credential records are not in ClickHouse; history takes them from Loki.
* A blocked egress is one of two things: a destination no EgressPolicy grants (`actor egress policy denied
  destination`), or a credential injection refused by the provider. Both follow the Egress blocked switch;
  turning Credentials off only removes the credential hop. A `403` from an upstream carries no gateway
  block reason and counts as allowed.
* The dashboard says how many slots are used, not which. The slot matrix groups cells by state.

* agentgateway records `reason=RateLimit` for both rate limits and spent budgets. A budget refusal is told
  apart by its span's `agw.ai.budgets.blocked`, or by `Budget exceeded` in the gateway's log line; a record
  with neither reads as a rate limit.
* The Topology drawn by namespace draws its trunks through the first gateway only.

* Policy names on allowed events are the policy kinds on the route at the gateway; the record does
  not say which of them was evaluated. A refusal is named by matching its `reason` to the route's
  policies, and keeps the raw reason when the route has no policy of that kind to read (seen once: an
  `Authorization` refusal on the model route).
