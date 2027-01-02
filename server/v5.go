package main

// GET /api/v5: one model for the Live view, built only from what the cluster,
// the gateways and ClickHouse report. Anything with no source is listed in
// `unavailable` with the reason, and no figure is estimated.

import (
	"context"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	gwMain    = "gw-a" // the first gateway: a call whose record names none is drawn through it
	outsiders = "not-an-agent"
	buckets   = 24
)

var v5Ranges = map[string]time.Duration{"1h": time.Hour, "24h": 24 * time.Hour, "7d": 7 * 24 * time.Hour}

type V5Agent struct {
	ID        string              `json:"id"`
	Name      string              `json:"name"`
	Namespace string              `json:"namespace"`
	Runtime   string              `json:"runtime"`
	Issuer    string              `json:"issuer,omitempty"`
	Instance  string              `json:"instance,omitempty"`
	Pool      string              `json:"pool,omitempty"`
	Running   bool                `json:"running"`
	State     string              `json:"state"`
	Worker    string              `json:"worker,omitempty"`
	Since     int                 `json:"since"` // minutes since the last lifecycle record, -1 when none
	ResumeMs  int64               `json:"resumeMs,omitempty"`
	Series    []int               `json:"series"`
	Offers    map[string][]string `json:"offers"` // server id -> tools in the agent's spec
	Tokens    *TokenCount         `json:"tokens,omitempty"`
	Env       []string            `json:"env"` // provider or upstream credential env names the agent holds
	// GatewayKey lists the env names of a key that only opens agentgateway (the
	// gateway's own client key). It is a note, not a warning.
	GatewayKey []string `json:"gatewayKey"`
	Gateway    []string `json:"gatewayOf"` // how it reaches a gateway: model, mcp
	Creds      int      `json:"credentialResolutions"`
	JWT        bool     `json:"jwtSeen"`
	// Identity is who the agent is to the gateway. Nil for callers that are not agents.
	Identity *V5Identity `json:"identity,omitempty"`
}

type V5Worker struct {
	ID       string   `json:"id"`
	Capacity int64    `json:"capacity"`
	Used     int64    `json:"used"`
	CPU      *int     `json:"cpu"`
	Memory   *int     `json:"memory"`
	Agents   []string `json:"agents"`
}

type V5Pool struct {
	ID      string     `json:"id"`
	Runtime string     `json:"runtimeClass"`
	Workers []V5Worker `json:"workers"`
}

type V5Server struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Via     bool     `json:"viaGateway"`
	Tools   []string `json:"tools"`
	Allowed []string `json:"allowed"` // the gateway's allow list, null when it has none
	Namespaces []string `json:"namespaces,omitempty"` // namespaces of the RemoteMCPServer objects served here
}

type V5Llm struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Backend string   `json:"backend"`
	Via     []string `json:"via"`
}

type V5Denied struct {
	At     string `json:"at"`
	Policy string `json:"policy"`
	Reason string `json:"reason,omitempty"` // limit | guard, when the gateway's own reason says so
}

type V5Route struct {
	Agent             string         `json:"agent"`
	To                string         `json:"to"`
	Kind              string         `json:"kind"` // llm | mcp | a2a | egress
	Item              string         `json:"item"`
	Calls             int            `json:"calls"`
	Via               []string       `json:"via"`
	Denied            *V5Denied      `json:"denied,omitempty"`
	Bypass            bool           `json:"bypass,omitempty"`
	Errors            int            `json:"errors,omitempty"`
	Last              time.Time      `json:"last"`
	Sources           []CallerSource `json:"sources,omitempty"`
	HistoricalGateway bool           `json:"historicalGateway,omitempty"`
}

type V5Event struct {
	Ts      time.Time `json:"ts"`
	Agent   string    `json:"agent"`
	Title   string    `json:"title"`
	Detail  string    `json:"detail"`
	Kind    int       `json:"kind"` // 0 allowed, 1 denied, 2 bypass, 3 lifecycle
	To      string    `json:"to,omitempty"`
	Item    string    `json:"item,omitempty"`
	TraceID string    `json:"traceId,omitempty"`
	SpanID  string    `json:"spanId,omitempty"`  // the record's own span, for /api/wholetrace?span=
	Session string    `json:"session,omitempty"` // the sandbox, for /api/wholetrace?session=&at= when there is no trace id
	Ms      int64     `json:"ms,omitempty"`
	Tokens  int64     `json:"tokens,omitempty"`
	// Who the gateway says made a model call, and how it knew.
	AgentID      string        `json:"agentId,omitempty"`
	AgentUID     string        `json:"agentUid,omitempty"`
	AgentSession string        `json:"agentSession,omitempty"`
	Source       string        `json:"identitySource,omitempty"`
	Caller       *CallerSource `json:"caller,omitempty"`
	Route        *V5Route      `json:"route,omitempty"`
}

type V5Policy struct {
	Name   string   `json:"name"`
	Type   string   `json:"type"`
	Denied int      `json:"denied"`
	Routes []string `json:"routes,omitempty"`
}

type V5Gateway struct {
	ID            string      `json:"id"`
	Name          string      `json:"name"`
	Kind          string      `json:"kind"` // in-cluster | external
	Detail        string      `json:"detail"`
	Carries       []string    `json:"carries"` // llm, mcp, a2a: what its routes serve
	Policies      []V5Policy  `json:"policies"`
	Error         string      `json:"error,omitempty"`
	Summary       *AGWSummary `json:"summary,omitempty"`
	Traffic       string      `json:"trafficUrl,omitempty"`
	Admin         string      `json:"adminUrl,omitempty"`
	Secret        string      `json:"secretRef,omitempty"`
	HistoryCalls  int         `json:"historyCalls,omitempty"`
	HistoryDenied int         `json:"historyDenied,omitempty"`
	// UIURL is the gateway's own web UI, for a link. Empty when none is registered.
	UIURL string `json:"uiUrl,omitempty"`
}

type V5Span struct {
	Service  string  `json:"service"`
	Name     string  `json:"name"`
	SpanID   string  `json:"spanId"`
	ParentID string  `json:"parentId"`
	StartMs  float64 `json:"startMs"`
	DurMs    float64 `json:"durMs"`
}

type V5Trace struct {
	TraceID string    `json:"traceId"`
	At      time.Time `json:"at"`
	Spans   []V5Span  `json:"spans"`
}

type V5Gap struct {
	What string `json:"what"`
	Why  string `json:"why"`
}

type V5 struct {
	GeneratedAt time.Time        `json:"generatedAt"`
	Discovery   []Evidence       `json:"discovery"`
	Cluster     string           `json:"cluster"`
	Range       string           `json:"range"`
	Window      *windowInfo      `json:"window,omitempty"`
	Agents      []V5Agent        `json:"agents"`
	Pools       []V5Pool         `json:"pools"`
	Servers     []V5Server       `json:"servers"`
	Llms        []V5Llm          `json:"llms"`
	Gateways    []V5Gateway      `json:"gateways"`
	Routes      []V5Route        `json:"routes"`
	Events      []V5Event        `json:"events"`
	EventTotal  int              `json:"eventTotal"`
	Series      map[string][]int `json:"series"`
	P95Ms       int64            `json:"p95Ms"`
	P95Calls    int              `json:"p95Calls"`
	P95By       map[string]int64 `json:"p95By"`
	Tokens      TokenCount       `json:"tokens"`
	Models      []TokenRow       `json:"models"`
	Advisories  []Advisory       `json:"advisories"`
	// Checks are the identity checks, passing ones included.
	Checks       []V5Check               `json:"identityChecks"`
	Traces       []V5Trace               `json:"traces"`
	TraceNote    string                  `json:"traceNote,omitempty"`
	Unavailable  []V5Gap                 `json:"unavailable"`
	Sources      map[string]SourceHealth `json:"sources"`
	GatewayError string                  `json:"gatewayRegistryError,omitempty"`
	// Set when the answer is held to one agent. Agents still covers every agent,
	// so the list can be used to change the filter.
	AgentFilter string `json:"agentFilter,omitempty"`
	// KagentUIURL is the base address of the kagent UI (KAGENT_UI_URL), for the
	// "Open in kagent" links. Empty hides them.
	KagentUIURL string `json:"kagentUiUrl,omitempty"`
}

// v5Input is everything the model is built from.
type v5Input struct {
	now      time.Time
	window   time.Duration
	agents   []Agent
	pools    []Pool
	events   []Event
	policies policyIndex
	lister   Lister
	external []GatewayState
	tokens   TokenReport
	posture  Posture
	workerOf map[string]string // sandbox -> worker pod
	clusters clusterSnapshot
	timeline bool
	agent    string // when set, only this agent's calls and events are counted
}

var toolRule = regexp.MustCompile(`mcp\.tool\.name\s+in\s+\[([^\]]*)\]`)
var quoted = regexp.MustCompile(`"([^"]+)"|'([^']+)'`)

// allowLists reads the tool names each MCP backend's authorisation policy allows.
func allowLists(l Lister) map[string][]string {
	out := map[string][]string{}
	for _, o := range append(l.List("policies"), l.List("entpolicies")...) {
		authz := asMap(asMap(asMap(asMap(o.Object["spec"])["backend"])["mcp"])["authorization"])
		exprs, _ := asMap(authz["policy"])["matchExpressions"].([]any)
		var names []string
		for _, e := range exprs {
			s, _ := e.(string)
			for _, m := range toolRule.FindAllStringSubmatch(s, -1) {
				for _, q := range quoted.FindAllStringSubmatch(m[1], -1) {
					names = append(names, q[1]+q[2])
				}
			}
		}
		if len(names) == 0 {
			continue
		}
		for _, t := range items(o.Object, "spec", "targetRefs") {
			out[str(t, "name")] = append(out[str(t, "name")], names...)
		}
	}
	// A standalone gateway's tool rules. A rule that names no tool allows none.
	for _, r := range standaloneRoutes() {
		if _, had := out[r.ID]; !had && r.ToolRule {
			out[r.ID] = append([]string{}, r.Tools...)
		}
	}
	return out
}

var mcpRoutePath = regexp.MustCompile(`^/mcp/([^/]+)/?$`)

// serverID names a RemoteMCPServer: the gateway route when its URL goes through
// agentgateway, so both namespaces' objects are one server.
func serverID(name, rawURL string) (id string, via bool) {
	u, err := url.Parse(rawURL)
	if err != nil || !isGateway(urlAddress(u)) {
		return "direct-" + name, false
	}
	if r, ok := currentRegistry().routeAt(u); ok {
		return r.id, true
	}
	seg := ""
	if m := mcpRoutePath.FindStringSubmatch(u.Path); m != nil {
		seg = m[1]
	}
	guess := "mcp-" + orDefault(seg, name)
	return orDefault(standaloneServer(currentRegistry().byEndpoint[urlAddress(u)], guess, seg, "mcp-"+name, name), guess), true
}

func modelConfigName(agent, template map[string]any) string {
	if n := str(agent, "spec", "template", "inline", "modelConfig", "name"); n != "" {
		return n
	}
	return str(template, "spec", "modelConfig", "name")
}

// specs reads what each agent is given: its MCP tools and where its model and
// tool calls are addressed.
func specs(l Lister) (offers map[string]map[string][]string, reaches map[string][]string, servers map[string]*V5Server) {
	offers, reaches, servers = map[string]map[string][]string{}, map[string][]string{}, map[string]*V5Server{}
	remote := map[string]string{} // ns/name -> server id
	gatewayed := map[string]bool{}
	for _, o := range l.List("mcpservers") {
		id, via := serverID(o.GetName(), str(o.Object, "spec", "url"))
		remote[o.GetNamespace()+"/"+o.GetName()] = id
		gatewayed[id] = via
		if servers[id] == nil {
			servers[id] = &V5Server{ID: id, Name: o.GetName(), Via: via, Tools: []string{}}
		}
		if ns := o.GetNamespace(); ns != "" && !slices.Contains(servers[id].Namespaces, ns) {
			servers[id].Namespaces = append(servers[id].Namespaces, ns)
			sort.Strings(servers[id].Namespaces)
		}
	}
	templates, models := map[string]map[string]any{}, map[string]string{}
	for _, o := range l.List("agenttemplates") {
		templates[o.GetNamespace()+"/"+o.GetName()] = o.Object
	}
	for _, o := range l.List("modelconfigs") {
		models[o.GetNamespace()+"/"+o.GetName()] = str(o.Object, "spec", "openAI", "baseUrl") + str(o.Object, "spec", "anthropic", "baseUrl")
	}
	for _, o := range l.List("agents") {
		ns, name := o.GetNamespace(), o.GetName()
		t := templates[ns+"/"+str(o.Object, "spec", "template", "ref", "name")]
		tools := items(o.Object, "spec", "template", "inline", "tools")
		if len(tools) == 0 && t != nil {
			tools = items(t, "spec", "tools")
		}
		mine := map[string][]string{}
		for _, x := range tools {
			server := str(x, "mcp", "server", "name")
			id := remote[ns+"/"+server]
			if id == "" {
				continue
			}
			list, _ := asMap(x["mcp"])["tools"].([]any)
			for _, n := range list {
				if s, ok := n.(string); ok && !slices.Contains(mine[id], s) {
					mine[id] = append(mine[id], s)
				}
			}
			if gatewayed[id] && !slices.Contains(reaches[name], "mcp") {
				reaches[name] = append(reaches[name], "mcp")
			}
		}
		offers[name] = mine
		if u, err := url.Parse(models[ns+"/"+modelConfigName(o.Object, t)]); err == nil && isGateway(urlAddress(u)) {
			reaches[name] = append(reaches[name], "model")
		}
	}
	return offers, reaches, servers
}

// llmBackends maps each LLM route to the host its backend sends to.
func llmBackends(l Lister) map[string]string {
	hosts := map[string]string{}
	for _, o := range l.List("backends") {
		if h := str(o.Object, "spec", "ai", "provider", "host"); h != "" {
			port, _ := asMap(asMap(asMap(o.Object["spec"])["ai"])["provider"])["port"].(int64)
			hosts[o.GetName()] = h + ":" + strconv.FormatInt(port, 10)
		} else if asMap(asMap(o.Object["spec"])["ai"]) != nil {
			hosts[o.GetName()] = ""
		}
	}
	out := map[string]string{}
	for _, r := range l.List("httproutes") {
		for _, rule := range items(r.Object, "spec", "rules") {
			for _, b := range items(rule, "backendRefs") {
				if h, ok := hosts[str(b, "name")]; ok {
					out[r.GetName()] = h
				}
			}
		}
	}
	for _, r := range standaloneRoutes() {
		if _, had := out[r.ID]; !had && r.Kind == FlowLLM {
			out[r.ID] = plural(r.Models, "model") + " behind the gateway"
		}
	}
	return out
}

func percent(s Slots) *int {
	if !s.Known || s.Capacity == 0 {
		return nil
	}
	p := int(s.Used * 100 / s.Capacity)
	return &p
}

func buildV5(in v5Input) V5 {
	in = withClusters(in)
	from := in.now.Add(-in.window)
	out := V5{
		GeneratedAt: in.now, Cluster: clusterName, Agents: []V5Agent{}, Pools: []V5Pool{}, Servers: []V5Server{}, Llms: []V5Llm{},
		Gateways: []V5Gateway{}, Routes: []V5Route{}, Events: []V5Event{}, P95By: map[string]int64{}, Models: in.tokens.Models,
		Tokens: in.tokens.Total, Advisories: []Advisory{}, Traces: []V5Trace{}, Unavailable: []V5Gap{},
		Series: map[string][]int{"requests": make([]int, buckets), "mcp": make([]int, buckets), "denied": make([]int, buckets)},
	}
	if in.agent != "" {
		// Token rows are per agent and model, so the filter is exact.
		out.Tokens, out.Models = TokenCount{}, nil
		mine := []TokenRow{}
		for _, r := range in.tokens.Rows {
			if r.Agent == in.agent {
				mine = append(mine, r)
				out.Tokens.add(r.TokenCount)
			}
		}
		out.Models = rollup(mine, func(r TokenRow) TokenRow { return TokenRow{Model: r.Model} })
	}
	if out.Models == nil {
		out.Models = []TokenRow{}
	}
	offers, reaches, servers := specs(in.lister)
	allow := allowLists(in.lister)
	llms := llmBackends(in.lister)

	// Each gateway's id, in the order they are listed: in-cluster first, then the
	// registry. A call is drawn through the gateway its record names (Event.Gateway),
	// failing that the one gateway that has its route, failing that the first.
	gwNames := []string{}
	clusterGateways := slices.Clone(in.lister.List("gateways"))
	sort.Slice(clusterGateways, func(i, j int) bool {
		a, b := clusterGateways[i], clusterGateways[j]
		return a.GetNamespace()+"/"+a.GetName() < b.GetNamespace()+"/"+b.GetName()
	})
	mine := agentgatewayClass(in.lister)
	for _, o := range clusterGateways {
		if mine(str(o.Object, "spec", "gatewayClassName")) {
			gwNames = append(gwNames, o.GetNamespace()+"/"+o.GetName())
		}
	}
	for _, x := range in.external {
		gwNames = append(gwNames, x.Name)
	}
	gwID := map[string]string{}
	for i, n := range gwNames {
		id := gwMain
		if i > 0 {
			id = "gw-" + strconv.Itoa(i+1)
		}
		if _, had := gwID[n]; !had {
			gwID[n] = id
		}
	}
	routeOwner := map[string]string{} // route id -> gateway name, "" when two gateways have it
	for _, r := range standaloneRoutes() {
		if had, ok := routeOwner[r.ID]; ok && had != r.Gateway {
			routeOwner[r.ID] = ""
		} else {
			routeOwner[r.ID] = r.Gateway
		}
	}
	gwFor := func(recorded, route string) string {
		if id := gwID[recorded]; id != "" {
			return id
		}
		if id := gwID[routeOwner[route]]; id != "" {
			return id
		}
		return gwMain
	}
	for route, host := range llms {
		out.Llms = append(out.Llms, V5Llm{ID: route, Name: route, Backend: host, Via: []string{gwFor("", route)}})
	}
	sort.Slice(out.Llms, func(i, j int) bool { return out.Llms[i].ID < out.Llms[j].ID })
	// An agent's own span names the model and no route. It is drawn on the
	// configured route that the gateway's records show in most use, else the first.
	defaultLLM, inUse := "", map[string]int{}
	for _, e := range in.events {
		if e.FlowType == FlowLLM && strings.HasPrefix(e.Hop, "agent>gateway") && !e.Ts.Before(from) {
			inUse[e.Target]++
		}
	}
	for _, l := range out.Llms {
		if defaultLLM == "" || inUse[l.ID] > inUse[defaultLLM] {
			defaultLLM = l.ID
		}
	}

	agents := map[string]*V5Agent{}
	creds, gwKeys := map[string][]string{}, map[string][]string{}
	for _, x := range in.posture.Exposures {
		if x.Role != "agent" {
			continue
		}
		into := creds
		if x.GatewayOnly {
			into = gwKeys
		}
		if !slices.Contains(into[x.Name], x.Via) {
			into[x.Name] = append(into[x.Name], x.Via)
		}
	}
	ids := agentIdentities(in)
	localIssuer := inferLocalIssuer(in)
	localUIDs := map[string]bool{}
	for _, o := range in.lister.List("agents") {
		if u := string(o.GetUID()); u != "" {
			localUIDs[u] = true
		}
	}
	tokens := map[string]TokenCount{}
	for _, r := range in.tokens.Agents {
		t := tokens[r.Agent]
		t.add(r.TokenCount)
		tokens[r.Agent] = t
	}
	for _, a := range in.agents {
		x := &V5Agent{ID: a.Name, Name: a.Name, Namespace: a.Namespace, Runtime: "kagent on Agent Substrate", Pool: a.Pool,
			Running: a.Running > 0, State: a.State, Since: -1, Series: make([]int, buckets), Offers: offers[a.Name],
			Env: creds[a.Name], GatewayKey: gwKeys[a.Name], Gateway: reaches[a.Name]}
		if x.GatewayKey == nil {
			x.GatewayKey = []string{}
		}
		if x.Offers == nil {
			x.Offers = map[string][]string{}
		}
		if x.Env == nil {
			x.Env = []string{}
		}
		if x.Gateway == nil {
			x.Gateway = []string{}
		}
		if t, ok := tokens[a.Name]; ok {
			x.Tokens = &t
		}
		x.Identity = ids[a.Name]
		iss := in.clusters.LocalIssuer
		if iss == "" && x.Identity != nil {
			iss = x.Identity.Issuer
		}
		if iss == "" {
			iss = localIssuer
		}
		if iss != "" {
			x.Issuer = iss
			x.Instance = shortInstance(iss)
			if x.Identity != nil && x.Identity.Issuer == "" {
				x.Identity.Issuer = iss
			}
		}
		agents[a.Name] = x
	}
	addRemoteInventory(in, agents)
	sessions := map[string]string{} // sandbox -> agent
	for _, p := range in.pools {
		for _, s := range append(slices.Clone(p.Using), p.Recent...) {
			sessions[s.Name] = s.Agent
		}
	}
	for session, worker := range in.workerOf {
		if a := agents[sessions[session]]; a != nil && a.Worker == "" {
			a.Worker = worker
		}
	}
	for _, p := range in.pools {
		pool := V5Pool{ID: p.Namespace + "/" + p.Name, Runtime: p.Runtime, Workers: []V5Worker{}}
		for _, w := range p.Workers {
			wk := V5Worker{ID: w.Pod, Capacity: w.Slots.Capacity, Used: w.Slots.Used, CPU: percent(p.CPU), Memory: percent(p.Memory), Agents: []string{}}
			if len(p.Workers) > 1 {
				wk.CPU, wk.Memory = nil, nil // only the pool's totals are reported
			}
			for _, s := range p.Using {
				if in.workerOf[s.Name] == w.Pod && agents[s.Agent] != nil {
					wk.Agents = append(wk.Agents, s.Agent)
					agents[s.Agent].Worker, agents[s.Agent].Running = w.Pod, true
				}
			}
			pool.Workers = append(pool.Workers, wk)
		}
		out.Pools = append(out.Pools, pool)
	}

	// ---- calls ----
	routes := map[string]*V5Route{}
	lat := map[string][]int64{}
	var all []int64
	touch := func(agent string) string {
		if agents[agent] != nil {
			return agent
		}
		return outsiders
	}
	bucket := func(t time.Time) int {
		return min(buckets-1, max(0, int(t.Sub(from)*buckets/in.window)))
	}
	addServer := func(id string) *V5Server {
		if servers[id] == nil {
			servers[id] = &V5Server{ID: id, Name: strings.TrimPrefix(strings.TrimPrefix(id, "mcp-"), "direct-"), Via: !strings.HasPrefix(id, "direct-"), Tools: []string{}}
		}
		return servers[id]
	}
	observed := map[string]map[string]bool{}
	serverOfTool := func(agent, tool string) string {
		if a := agents[agent]; a != nil {
			for id, list := range a.Offers {
				if slices.Contains(list, tool) {
					return id
				}
			}
		}
		return ""
	}
	unplaced := 0
	for _, e := range in.events {
		if e.Ts.Before(from) || e.Ts.After(in.now.Add(time.Minute)) {
			continue
		}
		gate, runtime := strings.HasPrefix(e.Hop, "agent>gateway"), strings.HasPrefix(e.Hop, "runtime>")
		actorKey := e.Actor
		var localID *V5Identity
		if la := agents[e.Actor]; la != nil {
			localID = la.Identity
		}
		inventoryAgent := agents[e.Actor] != nil && agents[e.Actor].ID == e.Actor && e.Actor != e.Agent && agents[e.Actor].Name == e.Agent && in.clusters.Remote != nil
		if inventoryAgent {
			ra := agents[e.Actor]
			if ra.Identity != nil && e.FlowType == FlowLLM && strings.HasPrefix(e.Hop, "agent>gateway") && e.AgentID != "" {
				id := ra.Identity
				if e.AgentSource == agentIDPlugin {
					id.Resolved++
				}
				if id.Seen == nil || !e.Ts.Before(*id.Seen) {
					ts := e.Ts
					id.Seen = &ts
					id.GatewayUID, id.Session = e.AgentUID, e.AgentSession
					if e.Session != "" && e.Atespace != "" {
						id.Actor = "actor/" + e.Atespace + "/" + e.Session
					}
					if e.AgentSource == agentIDPlugin {
						id.Source, id.SourceText = agentIDPlugin, sourceAgentID
					}
				}
			}
		} else if (isRemoteInstanceEvent(e, localIssuer, localUIDs, localID) || (agents[e.Actor] == nil && e.AgentID != "" && e.Issuer != "")) && e.Issuer != "" {
			ns, name, ok := strings.Cut(e.AgentID, "/")
			if !ok || name == "" {
				ns, name = orDefault(e.Atespace, "default"), e.Actor
			}
			inst := shortInstance(e.Issuer)
			remoteID := name + "@" + inst
			ra := agents[remoteID]
			if ra == nil {
				ra = &V5Agent{
					ID: remoteID, Name: name, Namespace: ns, Runtime: "kagent on Agent Substrate",
					Running: true, State: "running", Since: -1, Series: make([]int, buckets),
					Offers: map[string][]string{}, Env: []string{}, GatewayKey: []string{}, Gateway: []string{"model"},
					Issuer: e.Issuer, Instance: inst,
					Identity: &V5Identity{
						Subject: ns + "/" + name, Issuer: e.Issuer, LLMAuth: authActorJWT,
						Source: agentIDPlugin, SourceText: sourceAgentID,
						Audiences: []string{}, Limits: []V5Limit{},
					},
				}
				agents[remoteID] = ra
			}
			if ra.Identity != nil && e.FlowType == FlowLLM && gate {
				if e.AgentSource == agentIDPlugin {
					ra.Identity.Resolved++
				}
				if ra.Identity.Seen == nil || !e.Ts.Before(*ra.Identity.Seen) {
					ts := e.Ts
					ra.Identity.Seen = &ts
					if e.AgentUID != "" {
						ra.Identity.GatewayUID = e.AgentUID
					}
					if e.AgentSession != "" {
						ra.Identity.Session = e.AgentSession
					}
					if e.Session != "" && e.Atespace != "" {
						ra.Identity.Actor = "actor/" + e.Atespace + "/" + e.Session
					}
				}
			}
			actorKey = remoteID
		}
		who := touch(actorKey)
		skip := in.agent != "" && who != in.agent
		if a := agents[actorKey]; a != nil {
			a.JWT = a.JWT || (e.Auth == "JWT" && e.Verdict != VerdictBlock)
			if e.FlowType == FlowCred {
				a.Creds++
			}
			if e.FlowType == FlowSubstrate {
				if m := int(in.now.Sub(e.Ts).Minutes()); a.Since < 0 || m < a.Since {
					a.Since = m
				}
				if strings.Contains(e.Detail, "resumed") && e.LatencyMs > 0 {
					a.ResumeMs = e.LatencyMs
				}
				if !skip {
					out.Events = append(out.Events, V5Event{Ts: e.Ts, Agent: actorKey, Title: e.Detail, Detail: "Agent Substrate", Kind: 3, Ms: e.LatencyMs, TraceID: e.TraceID, SpanID: eventSpanID(e.ID), Session: e.Session})
				}
				continue
			}
		}
		if e.FlowType == FlowApproval {
			if !skip {
				kind := 0
				title := "Approval granted: " + e.Tool
				if e.Verdict == VerdictBlock {
					kind = 1
					title = "Approval rejected: " + e.Tool
				}
				out.Events = append(out.Events, V5Event{Ts: e.Ts, Agent: who, Title: title, Detail: e.Detail, Kind: kind, Item: e.Tool})
			}
			continue
		}
		if skip {
			continue
		}
		var r V5Route
		switch {
		case e.Bypass != "":
			host := bareHost(e.Target)
			r = V5Route{To: "bypass-" + host, Kind: e.Bypass, Item: host, Via: []string{}, Bypass: true}
			if e.Verdict == VerdictBlock {
				r.Denied = &V5Denied{At: "egress", Policy: "atenet-egress"}
			}
		case e.FlowType == FlowMCP && gate:
			if e.Tool == "" && e.Verdict != VerdictBlock {
				continue // discovery and keepalives are not tool calls
			}
			addServer(e.Target)
			r = V5Route{To: e.Target, Kind: "mcp", Item: orDefault(e.Tool, "(no tool)"), Via: []string{gwFor(e.Gateway, e.Target)}}
		case e.FlowType == FlowMCP && runtime:
			id := serverOfTool(actorKey, e.Tool)
			if id == "" {
				unplaced++
				continue
			}
			r = V5Route{To: id, Kind: "mcp", Item: e.Tool, Via: []string{}}
			if addServer(id).Via {
				r.Via = []string{gwFor("", id)}
			}
		case e.FlowType == FlowLLM && gate:
			r = V5Route{To: e.Target, Kind: "llm", Item: orDefault(e.Model, "model not recorded"), Via: []string{gwFor(e.Gateway, e.Target)}}
		case e.FlowType == FlowLLM && runtime:
			if agents[actorKey] == nil || defaultLLM == "" || !slices.Contains(agents[actorKey].Gateway, "model") {
				continue
			}
			r = V5Route{To: defaultLLM, Kind: "llm", Item: orDefault(e.Model, "model not recorded"), Via: []string{gwFor("", defaultLLM)}}
		case e.FlowType == FlowA2A && gate && who != outsiders && agents[e.Target] != nil:
			r = V5Route{To: "a2a-" + e.Target, Kind: "a2a", Item: "task", Via: []string{gwFor(e.Gateway, e.Route)}}
		case (e.FlowType == FlowEgressBlock || (e.FlowType == FlowEgressAllow && e.External)) && who != outsiders:
			// A sandbox connection that is neither a model nor an MCP server: allowed out,
			// or refused because no EgressPolicy grants the destination.
			host := bareHost(e.Target)
			r = V5Route{To: "egress-" + host, Kind: "egress", Item: host, Via: []string{}}
			if e.Verdict == VerdictBlock {
				r.Denied = &V5Denied{At: "egress", Policy: "atenet-egress"}
			}
		default:
			continue
		}
		if e.Verdict == VerdictBlock && r.Denied == nil {
			at := gwMain
			if len(r.Via) > 0 {
				at = r.Via[0]
			}
			r.Denied = &V5Denied{At: at, Policy: orDefault(e.Policy, "policy not recorded")}
			switch {
			case limitedBy(e):
				r.Denied.Reason = "limit"
			case guardedBy(e):
				r.Denied.Reason = "guard"
			}
		}
		r.Agent, r.Calls, r.Last = who, 1, e.Ts
		if e.Verdict == VerdictError {
			r.Errors = 1
		}
		if r.Kind == "mcp" && r.Item != "(no tool)" && !r.Bypass {
			if observed[r.To] == nil {
				observed[r.To] = map[string]bool{}
			}
			observed[r.To][r.Item] = true
		}
		key := strings.Join([]string{r.Agent, r.To, r.Item, strings.Join(r.Via, ",")}, "|")
		if r.Denied != nil {
			key += "|" + r.Denied.Policy + "|" + r.Denied.Reason
		}
		if have := routes[key]; have == nil {
			x := r
			routes[key] = &x
		} else {
			have.Calls++
			have.Errors += r.Errors
			if r.Last.After(have.Last) {
				have.Last = r.Last
			}
		}
		i := bucket(e.Ts)
		out.Series["requests"][i]++
		if r.Kind == "mcp" {
			out.Series["mcp"][i]++
		}
		if r.Denied != nil {
			out.Series["denied"][i]++
		}
		if a := agents[who]; a != nil {
			a.Series[i]++
		}
		if gate && r.Denied == nil && e.LatencyMs > 0 {
			all = append(all, e.LatencyMs)
			lat[r.To] = append(lat[r.To], e.LatencyMs)
		}
		ev := V5Event{Ts: e.Ts, Agent: who, To: r.To, Item: r.Item, TraceID: e.TraceID, SpanID: eventSpanID(e.ID), Session: e.Session, Ms: e.LatencyMs, Tokens: e.Tokens}
		if r.Kind == "llm" && gate {
			ev.AgentID, ev.AgentUID, ev.AgentSession = e.AgentID, e.AgentUID, e.AgentSession
			switch {
			case e.AgentSource == agentIDPlugin:
				ev.Source = sourceAgentID
			case e.Key != "":
				ev.Source = "API key " + e.Key
			}
		}
		label := strings.TrimPrefix(r.To, "mcp-") + " · " + r.Item
		if r.Kind == "llm" {
			label = "LLM call · " + r.Item
		}
		switch {
		case r.Kind == "egress" && r.Denied != nil:
			ev.Kind, ev.Title, ev.Detail = 1, "Egress to "+r.Item+" blocked", "atenet-egress: no EgressPolicy grants it"
		case r.Kind == "egress":
			ev.Title, ev.Detail = "Egress to "+r.Item, "allowed by atenet-egress"
		case r.Bypass:
			ev.Kind, ev.Title, ev.Detail = 2, "Gateway bypass: "+r.Item, "atenet-egress "+map[bool]string{true: "blocked it", false: "let it through"}[r.Denied != nil]
		case r.Denied != nil:
			ev.Kind, ev.Title, ev.Detail = 1, label+" denied", r.Denied.Policy
		default:
			ev.Title, ev.Detail = label, "allowed"
			if e.Verdict == VerdictError {
				ev.Detail = "failed upstream"
			}
			if runtime {
				ev.Detail += ", from the agent's span"
			}
		}
		if r.Bypass || who == outsiders {
			logKind := "gateway"
			if e.Stage == "egress" {
				logKind = "egress"
			}
			c := resolveCaller(in.lister, e.SrcAddr, e.Ts, logKind)
			c.FirstSeen, c.LastSeen, c.Count = e.Ts, e.Ts, 1
			ev.Caller = c
			if have := routes[key]; have != nil {
				addCaller(have, c)
			}
		}
		if in.timeline {
			x := r
			ev.Route = &x
		}
		out.Events = append(out.Events, ev)
	}
	p95 := func(l []int64) int64 {
		if len(l) == 0 {
			return 0
		}
		slices.Sort(l)
		return l[(len(l)*95+99)/100-1]
	}
	out.P95Ms, out.P95Calls = p95(all), len(all)
	for k, l := range lat {
		out.P95By[k] = p95(l)
	}
	for _, r := range routes {
		out.Routes = append(out.Routes, *r)
	}
	sort.Slice(out.Routes, func(i, j int) bool {
		a, b := out.Routes[i], out.Routes[j]
		return a.Agent+"|"+a.To+"|"+a.Item+"|"+strings.Join(a.Via, ",") < b.Agent+"|"+b.To+"|"+b.Item+"|"+strings.Join(b.Via, ",")
	})
	// A model route that only older records name: the in-cluster gateway's, from
	// before it was removed. It is listed so those calls have somewhere to go.
	for _, r := range out.Routes {
		if r.Kind == "llm" && !r.Bypass && !slices.ContainsFunc(out.Llms, func(l V5Llm) bool { return l.ID == r.To }) {
			out.Llms = append(out.Llms, V5Llm{ID: r.To, Name: r.To, Backend: "observed in traffic", Via: slices.Clone(r.Via)})
		}
	}
	sort.SliceStable(out.Events, func(i, j int) bool { return out.Events[i].Ts.After(out.Events[j].Ts) })
	out.EventTotal = len(out.Events)
	if !in.timeline {
		out.Events = out.Events[:min(len(out.Events), 300)]
	}

	listed, twice := map[string]string{}, []string{}
	for _, a := range in.agents {
		if ns, had := listed[a.Name]; had {
			if ns != a.Namespace && !slices.Contains(twice, a.Name) {
				twice = append(twice, a.Name)
			}
			continue
		}
		listed[a.Name] = a.Namespace
		out.Agents = append(out.Agents, *agents[a.Name])
	}
	remoteIDs := []string{}
	for id := range agents {
		if _, ok := listed[id]; !ok {
			remoteIDs = append(remoteIDs, id)
		}
	}
	sort.Strings(remoteIDs)
	for _, id := range remoteIDs {
		out.Agents = append(out.Agents, *agents[id])
	}
	placeOutsiders(&out)
	out.Agents = append(out.Agents, workloadAgents(&out, buckets)...)

	// ---- servers and tool lists ----
	for id, s := range servers {
		if !s.Via && !strings.HasPrefix(id, "direct-") {
			s.Via = true
		}
		set := map[string]bool{}
		for _, a := range agents {
			for _, t := range a.Offers[id] {
				set[t] = true
			}
		}
		for t := range observed[id] {
			set[t] = true
		}
		if l, ok := allow[id]; ok {
			// A rule that names no tool is an empty list, not a missing one.
			s.Allowed = append([]string{}, slices.Compact(slices.Sorted(slices.Values(l)))...)
			for _, t := range l {
				set[t] = true
			}
		}
		s.Tools = []string{}
		for t := range set {
			s.Tools = append(s.Tools, t)
		}
		sort.Strings(s.Tools)
		out.Servers = append(out.Servers, *s)
	}
	sort.Slice(out.Servers, func(i, j int) bool { return out.Servers[i].ID < out.Servers[j].ID })

	// ---- gateways ----
	denies := map[string]int{} // gateway id and policy -> refused calls
	for _, r := range out.Routes {
		if r.Denied != nil {
			denies[r.Denied.At+"|"+r.Denied.Policy] += r.Calls
		}
	}
	routesOf := map[string][]gatewayRoute{}
	for _, r := range standaloneRoutes() {
		routesOf[r.Gateway] = append(routesOf[r.Gateway], r)
	}
	nextID := func() string {
		if n := len(out.Gateways); n > 0 {
			return "gw-" + strconv.Itoa(n+1)
		}
		return gwMain
	}
	// With more than one gateway, a route is the gateway's own when it is listed for
	// it; a policy read from the cluster belongs to the in-cluster one.
	clusterAttached := clusterRoutes(in.lister)
	for _, o := range clusterGateways {
		class := str(o.Object, "spec", "gatewayClassName")
		if !mine(class) {
			continue
		}
		g := V5Gateway{ID: nextID(), Name: o.GetName(), Kind: "in-cluster", Detail: "class " + class + " · namespace " + o.GetNamespace(),
			Carries: []string{}, Policies: []V5Policy{}}
		name := o.GetNamespace() + "/" + o.GetName()
		here, elsewhere := map[string][]string{}, map[string]bool{} // policy -> this gateway's routes it covers
		for _, x := range clusterAttached {
			on := slices.Contains(x.gateways, name)
			if on && x.kind != "" && !slices.Contains(g.Carries, x.kind) {
				g.Carries = append(g.Carries, x.kind)
			}
			for _, p := range in.policies.routeTarget[x.id] {
				if on {
					here[p] = append(here[p], x.id)
				} else {
					elsewhere[p] = true
				}
			}
		}
		sort.Strings(g.Carries)
		for _, p := range in.policies.list {
			if _, standalone := standaloneKinds[p.Name]; standalone || slices.ContainsFunc(g.Policies, func(x V5Policy) bool { return x.Name == p.Name }) {
				continue
			}
			// Only on routes of another gateway: not this one's.
			if len(here[p.Name]) == 0 && elsewhere[p.Name] {
				continue
			}
			g.Policies = append(g.Policies, V5Policy{Name: p.Name, Type: p.Kind, Denied: denies[g.ID+"|"+p.Name], Routes: here[p.Name]})
		}
		out.Gateways = append(out.Gateways, g)
	}
	for _, x := range in.external {
		g := V5Gateway{ID: nextID(), Name: x.Name, Kind: "external", Detail: "standalone agentgateway", Carries: []string{}, Policies: []V5Policy{},
			Error: x.Error, Summary: x.Summary, Traffic: x.TrafficURL, Admin: x.AdminURL, Secret: x.Token.Name, UIURL: linkURL(x.UIURL)}
		ports, on := []string{}, map[string][]string{}
		for _, r := range routesOf[x.Name] {
			if r.Kind != "" && !slices.Contains(g.Carries, r.Kind) {
				g.Carries = append(g.Carries, r.Kind)
			}
			if !slices.Contains(ports, r.Port) {
				ports = append(ports, r.Port)
			}
			for _, k := range r.Policies {
				on[k] = append(on[k], r.ID)
			}
		}
		sort.Strings(g.Carries)
		sort.Strings(ports)
		if len(ports) > 0 {
			g.Detail += " · listeners on " + strings.Join(ports, ", ")
		}
		for _, k := range slices.Sorted(maps.Keys(on)) {
			g.Policies = append(g.Policies, V5Policy{Name: k, Type: standaloneKinds[k] + " · " + plural(len(on[k]), "route"), Denied: denies[g.ID+"|"+k], Routes: on[k]})
		}
		out.Gateways = append(out.Gateways, g)
	}

	// ---- what has no source ----
	gap := func(what, why string) { out.Unavailable = append(out.Unavailable, V5Gap{what, why}) }
	gap("Worker slot history", "no source keeps it: the Substrate dashboard reports only the current counts")
	gap("Token rate per second", "kagent records tokens per call, not a rate, so totals for the window are shown")
	if !slices.ContainsFunc(in.agents, func(a Agent) bool {
		return ids[a.Name] != nil && slices.ContainsFunc(ids[a.Name].Limits, func(l V5Limit) bool { return l.Kind == "budget" })
	}) {
		gap("Per-agent token budgets", "no budget of a registered gateway counts an agent's calls, or its configuration could not be read")
	}
	if len(in.external) == 0 {
		gap("External gateway", "none is registered in ConfigMap "+gatewayNamespace+"/"+gatewayConfigMap)
	}
	for _, x := range in.external {
		if x.Error != "" {
			gap("External gateway "+x.Name, x.Error)
		}
	}
	if len(out.Gateways) == 0 {
		gap("agentgateway", "no Gateway of an agentgateway class is in the cluster and no external gateway is registered")
	}
	for _, n := range twice {
		gap("Agents named "+n, "agents of this name are in more than one namespace. Records name an agent and not always its namespace, so they are shown as one")
	}
	if unplaced > 0 {
		gap(strconv.Itoa(unplaced)+" tool calls", "the agent's span names a tool that no MCP server in its spec offers, such as a built-in tool")
	}
	markHistoricalGateways(in, &out)
	return out
}

// Traces that hold a gateway span and a span of the agent that made the call:
// one request, seen from both ends.
const joinedQuery = "SELECT TraceId, toString(toUnixTimestamp64Nano(max(Timestamp))) AS ts FROM otel_traces_json WHERE " +
	"Timestamp >= fromUnixTimestamp64Nano({from:Int64}) AND Timestamp <= fromUnixTimestamp64Nano({to:Int64}) GROUP BY TraceId " +
	"HAVING countIf(ScopeName = 'agentgateway' AND (empty({listeners:Array(String)}) OR toString(SpanAttributes.listener) IN {listeners:Array(String)} " +
	"OR notEmpty(toString(SpanAttributes.gateway)))) > 0 AND " +
	"countIf(ScopeName != 'agentgateway') > 0 ORDER BY max(Timestamp) DESC LIMIT 6"

const traceSpansQuery = "SELECT toString(toUnixTimestamp64Nano(Timestamp)) AS ts, TraceId, SpanId, ParentSpanId, toString(SpanName) AS SpanName, " +
	"toString(ServiceName) AS ServiceName, toString(Duration) AS Duration FROM otel_traces_json WHERE TraceId IN {ids:Array(String)} AND " +
	"Timestamp >= fromUnixTimestamp64Nano({from:Int64}) AND Timestamp <= fromUnixTimestamp64Nano({to:Int64}) ORDER BY Timestamp LIMIT 400"

var listenerName = regexp.MustCompile(`^[A-Za-z0-9._/-]+$`)

func (b *Builder) joinedTraces(ctx context.Context, from, to time.Time) ([]V5Trace, string) {
	if !b.Scope.All() {
		return []V5Trace{}, "Joined traces are hidden while watched namespaces are limited."
	}
	if !b.CH.Configured() {
		return []V5Trace{}, "ClickHouse is not configured."
	}
	p := map[string]string{"from": strconv.FormatInt(from.UnixNano(), 10), "to": strconv.FormatInt(to.Add(time.Minute).UnixNano(), 10)}
	names := []string{}
	for l := range currentRegistry().listeners {
		if listenerName.MatchString(l) {
			names = append(names, "'"+l+"'")
		}
	}
	sort.Strings(names)
	p["listeners"] = "[" + strings.Join(names, ",") + "]"
	rows, err := b.CH.query(ctx, joinedQuery, p)
	if err != nil {
		return []V5Trace{}, "ClickHouse did not answer the trace query."
	}
	if len(rows) == 0 {
		return []V5Trace{}, "No trace in this window holds both an agent's spans and the gateway's. The join needs a request an agent made through the gateway, with trace export on for each."
	}
	ids := []string{}
	for _, r := range rows {
		if traceIDRe.MatchString(r["TraceId"]) {
			ids = append(ids, "'"+r["TraceId"]+"'")
		}
	}
	p["ids"] = "[" + strings.Join(ids, ",") + "]"
	spans, err := b.CH.query(ctx, traceSpansQuery, p)
	if err != nil {
		return []V5Trace{}, "ClickHouse did not answer the span query."
	}
	out := []V5Trace{}
	for _, r := range rows {
		t := V5Trace{TraceID: r["TraceId"], At: nanos(r["ts"]), Spans: []V5Span{}}
		for _, s := range spans {
			if s["TraceId"] == t.TraceID {
				t.Spans = append(t.Spans, V5Span{Service: s["ServiceName"], Name: stripQuery(s["SpanName"]), SpanID: s["SpanId"], ParentID: s["ParentSpanId"],
					StartMs: ms(nanos(s["ts"])), DurMs: float64(atoi(s["Duration"])) / 1e6})
			}
		}
		out = append(out, t)
	}
	return out, ""
}

func (s *Server) v5(w http.ResponseWriter, r *http.Request) {
	if s.v5Window(w, r) {
		return
	}
	name := r.URL.Query().Get("range")
	window, ok := v5Ranges[name]
	if !ok {
		name, window = "24h", 24*time.Hour
	}
	b := s.Builder
	now := time.Now().UTC()
	events := b.visibility().Events(b.Store.Recent(maxEvents))
	agents := b.Agents(events)
	pools, _ := b.Pools(agents)
	// The registry first: the policy index is built from what it last read.
	external, regErr := b.external(r.Context())
	idx := buildPolicies(b.Lister)
	events = slices.Clone(events)
	idx.annotate(events)
	workerOf := map[string]string{}
	uid := map[string]string{}
	for _, p := range b.Lister.List("pods") {
		uid[string(p.GetUID())] = p.GetName()
	}
	for session, p := range b.Store.Placements() {
		if n := uid[p.WorkerUID]; n != "" {
			workerOf[session] = n
		}
	}
	tokens := s.tokenTotals(r.Context(), name)
	in := v5Input{now: now, window: window, agents: agents, pools: pools, events: events, policies: idx, lister: b.Lister,
		external: external, tokens: tokens, posture: b.posture(), workerOf: workerOf, clusters: b.Clusters.snapshot()}
	out := buildV5(in)
	// One agent: the same events, held to the calls that agent made. Who made a
	// call is decided where the event is built (sandbox subject, or the agent's own
	// span in the same trace), so the filter adds no rule of its own.
	agent := r.URL.Query().Get("agent")
	if len(agent) > 253 {
		agent = ""
	}
	full := out
	if agent != "" {
		in.agent = agent
		out = buildV5(in)
		out.AgentFilter, out.Agents = agent, full.Agents
	}
	out.Range, out.GatewayError = name, regErr
	out.Discovery = currentRegistry().evidence
	out.KagentUIURL = s.KagentUIURL
	out.Sources = b.Store.Health()
	for src, h := range out.Sources {
		if !h.OK {
			out.Unavailable = append(out.Unavailable, V5Gap{"Source " + src, h.Error})
		}
	}
	if tokens.Error != "" || !tokens.Configured {
		out.Unavailable = append(out.Unavailable, V5Gap{"Token totals", orDefault(tokens.Error, "ClickHouse is not configured")})
	}
	if held := b.Store.Recent(maxEvents); len(held) >= maxEvents && held[0].Ts.After(now.Add(-window)) {
		out.Unavailable = append(out.Unavailable, V5Gap{"Calls before " + held[0].Ts.Format("2 January 15:04 UTC"), "the server holds its newest " + strconv.Itoa(maxEvents) + " events"})
	}
	out.Traces, out.TraceNote = b.joinedTraces(r.Context(), now.Add(-window), now)
	full.Range = name
	out.Advisories = advise(full, b.Lister, events, b.posture().Exposures)
	found, checks := identityChecks(full, events, name)
	out.Checks = checks
	out.Advisories = append(out.Advisories, found...)
	sort.SliceStable(out.Advisories, func(i, j int) bool { return out.Advisories[i].Sev > out.Advisories[j].Sev })
	if agent != "" {
		out.Advisories = slices.DeleteFunc(out.Advisories, func(a Advisory) bool { return a.Who != agent })
		out.Traces = slices.DeleteFunc(out.Traces, func(t V5Trace) bool {
			return !slices.ContainsFunc(t.Spans, func(sp V5Span) bool { return sp.Service == agent })
		})
		if len(out.Traces) == 0 && out.TraceNote == "" {
			out.TraceNote = "No trace of this agent in this window also holds the gateway's spans."
		}
	}
	writeJSON(w, 200, out)
}
