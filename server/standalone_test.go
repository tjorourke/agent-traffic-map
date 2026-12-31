package main

import (
	"slices"
	"strings"
	"testing"
	"time"
)

// The registry entry and summary of a standalone gateway shaped like the lab's.
func standaloneFixture() []GatewayState {
	return []GatewayState{{
		ExternalGateway: ExternalGateway{Name: "primary-gateway", TrafficURL: "http://router.example.internal:45371",
			TrafficURLs: []string{"http://router.example.internal:45381", "http://router.example.internal:45382"},
			Listeners:   []string{"cli", "orchard", "actor-port"}, Keys: []string{"fixture-key"}},
		Summary: &AGWSummary{
			Listeners: []AGWListener{
				{Port: "45371", Name: "cli", Routes: []AGWRoute{{Name: "llm:request", Backends: []string{"/llm:router"}, Policies: []string{"apiKey", "localRateLimit", "retry"}}}},
				{Port: "45372", Name: "mcp", Routes: []AGWRoute{{Name: "/mcp", Backends: []string{"/mcp:/mcp"}, Policies: []string{"apiKey"}}}},
				{Port: "45381", Name: "orchard", Routes: []AGWRoute{
					{Name: "tasks-a2a", Backends: []string{"/gateway/orchard/default/tasks-a2a/backend0"}, Policies: []string{"jwtAuth", "authorization", "a2a"}},
					{Name: "mcp-utils", Backends: []string{"/gateway/orchard/default/mcp-utils/backend0"}, Policies: []string{"jwtAuth", "mcpAuthorization"}, ToolRule: true},
				}},
				{Port: "45382", Name: "actor-port", Routes: []AGWRoute{
					{Name: "mcp-web", Backends: []string{"/gateway/actor-port/default/mcp-web/backend0"}, Policies: []string{"jwtAuth", "mcpAuthorization"}, ToolRule: true, Tools: []string{"web_search", "fetch_page"}},
				}},
			},
			Backends: []AGWBackend{
				{Name: "llm:router", Kind: "llmRouter"},
				{Name: "llm:model:test-model:13", Kind: "ai", Policies: []string{"health", "promptGuard"}},
				{Name: "llm:model:low:1", Kind: "ai"},
				{Name: "mcp:/mcp", Kind: "mcp"},
				{Name: "gateway/orchard/default/tasks-a2a/backend0", Kind: "host"},
				{Name: "gateway/orchard/default/mcp-utils/backend0", Kind: "mcp"},
				{Name: "gateway/actor-port/default/mcp-web/backend0", Kind: "mcp"},
			},
			Policies: []AGWPolicy{{Target: "gateway default", Kinds: []string{"accessLog"}}, {Target: "gateway default", Kinds: []string{"enterpriseBudget"}}},
		},
	}}
}

const proxyGateway = "orchard/orchard-router"

func withCluster(t *testing.T) {
	t.Helper()
	withRegistry(t, nil)
}
func withRegistry(t *testing.T, list []GatewayState) {
	t.Helper()
	old := registry.Load()
	r := buildRegistry(list)
	r.clusterNames[proxyGateway] = true
	for _, h := range []string{"orchard-router", "orchard-router.orchard", "orchard-router.orchard.svc", "relay.example"} {
		for _, p := range []string{"80", "4000", "8081", "8082"} {
			r.endpoint(proxyGateway, h, p, "", "test fixture")
		}
	}
	registry.Store(r)
	t.Cleanup(func() { registry.Store(old) })
}

func TestGatewayEndpoints(t *testing.T) {
	withRegistry(t, standaloneFixture())
	for host, want := range map[string]bool{
		"router.example.internal:45371": true, "router.example.internal:45381": true, "ROUTER.example.internal:45382": true,
		"router.example.internal":       true, // no port in the record: nothing says it is not the gateway
		"router.example.internal:45372": true, // a listener the registry does not list: the gateway reports it
		"router.example.internal:11434": false, "models.public.example:443": false, "": false,
		"orchard-router.orchard.svc.cluster.local:8081": true,
	} {
		if got := isGateway(host); got != want {
			t.Errorf("isGateway(%q) = %v, want %v", host, got, want)
		}
	}
}

// A sandbox that calls a gateway listener went through the gateway. One that
// calls anything else for a model or MCP did not, on the same host too.
func TestBypassWithStandaloneGateway(t *testing.T) {
	withRegistry(t, standaloneFixture())
	line := func(endpoint, host, path string) map[string]string {
		return map[string]string{"ate.actor.name": "session-1", "ate.atespace": "orchard", "http.host": host, "endpoint": endpoint,
			"http.path": path, "http.method": "POST", "http.status": "200", "span.id": endpoint + path}
	}
	for _, c := range []struct {
		endpoint, host, path, want string
	}{
		{"router.example.internal:45371", "router.example.internal", "/v1/chat/completions", ""},
		{"router.example.internal:45381", "router.example.internal", "/mcp/github-live/", ""},
		{"router.example.internal:45382", "router.example.internal", "/mcp/web/", ""},
		{"router.example.internal:45372", "router.example.internal", "/mcp", ""}, // the gateway's own MCP listener
		{"router.example.internal:45373", "router.example.internal", "/mcp", FlowMCP},
		{"router.example.internal:11434", "router.example.internal", "/v1/chat/completions", FlowLLM},
		{"models.public.example:443", "models.public.example", "/v1/chat/completions", FlowLLM},
		{"utils.orchard.svc.cluster.local:8080", "utils.orchard.svc.cluster.local", "/mcp", FlowMCP},
		{"", "router.example.internal", "/v1/chat/completions", ""},
	} {
		e, ok := egressEvent(time.Now(), line(c.endpoint, c.host, c.path))
		if !ok || e.Bypass != c.want {
			t.Errorf("%s %s: bypass %q, want %q", c.endpoint, c.path, e.Bypass, c.want)
		}
	}
	// With no gateway registered the same host is not a gateway at all.
	setRegistry(nil)
	if e, _ := egressEvent(time.Now(), line("router.example.internal:45371", "router.example.internal", "/v1/chat/completions")); e.Bypass != FlowLLM {
		t.Errorf("unregistered host: bypass %q", e.Bypass)
	}
}

func TestStandaloneRecords(t *testing.T) {
	withRegistry(t, standaloneFixture())
	span := func(kv ...string) map[string]string {
		f := map[string]string{"gateway": "default/default", "span.id": "s", "http.path": "/", "http.status": "200"}
		for i := 0; i < len(kv); i += 2 {
			f[kv[i]] = kv[i+1]
		}
		return f
	}
	now := time.Now()
	cases := []struct {
		name string
		f    map[string]string
		ok   bool
		flow string
		to   string
	}{
		{"the cluster's model call", span("listener", "cli", "route", "internal/llm:request", "protocol", "llm", "agentgateway.keyName", "fixture-key", "gen_ai.request.model", "m"), true, FlowLLM, "llm-request"},
		{"someone else's model call", span("listener", "cli", "route", "internal/llm:request", "protocol", "llm", "agentgateway.keyName", "mac-mini"), false, "", ""},
		{"bad key sent to the cluster's address", span("listener", "cli", "route", "internal/llm:request", "protocol", "http", "reason", "APIKeyAuth", "http.status", "401", "server.address", "router.example.internal"), true, FlowLLM, "llm-request"},
		{"bad key sent to another address", span("listener", "cli", "route", "internal/llm:request", "protocol", "http", "reason", "APIKeyAuth", "server.address", "127.0.0.1"), false, "", ""},
		{"MCP on the actor listener", span("listener", "actor-port", "route", "default/mcp-web", "protocol", "mcp", "jwt.sub", "actor/orchard/session-1", "gen_ai.tool.name", "web_search"), true, FlowMCP, "mcp-web"},
		{"MCP refused before the protocol was read", span("listener", "orchard", "route", "default/mcp-utils", "protocol", "http", "reason", "JwtAuth", "http.status", "401"), true, FlowMCP, "mcp-utils"},
		{"A2A", span("listener", "orchard", "route", "default/tasks-a2a", "protocol", "a2a", "http.path", "/agents/orchard/bot/"), true, FlowA2A, "bot"},
		{"a listener that is not the cluster's", span("listener", "mcp", "route", "internal//mcp", "protocol", "mcp"), false, "", ""},
		{"the removed in-cluster gateway", map[string]string{"gateway": proxyGateway, "route": "orchard/llm-v1", "protocol": "llm", "span.id": "s"}, true, FlowLLM, "llm-v1"},
	}
	for _, c := range cases {
		e, ok := proxyEvent(now, c.f, "clickhouse")
		if ok != c.ok || (ok && (e.FlowType != c.flow || e.Target != c.to || e.Hop[:13] != "agent>gateway")) {
			t.Errorf("%s: ok %v flow %q target %q hop %q", c.name, ok, e.FlowType, e.Target, e.Hop)
		}
	}
	if e, _ := proxyEvent(now, cases[0].f, "clickhouse"); e.Auth != "API key" || e.Actor != "API client" {
		t.Errorf("model call: auth %q actor %q", e.Auth, e.Actor)
	}
	if e, _ := proxyEvent(now, cases[5].f, "clickhouse"); e.Verdict != VerdictBlock || e.Policy != "JwtAuth" {
		t.Errorf("refused MCP call: %+v", e)
	}
	setRegistry(nil)
	if _, ok := proxyEvent(now, cases[0].f, "clickhouse"); ok {
		t.Error("a record of an unregistered gateway was taken")
	}
}

func TestStandaloneRoutesAndPolicies(t *testing.T) {
	withRegistry(t, standaloneFixture())
	by := map[string]gatewayRoute{}
	for _, r := range standaloneRoutes() {
		by[r.ID] = r
	}
	if len(by) != 4 || by["-mcp"].ID != "" {
		t.Fatalf("routes: %+v", by)
	}
	if r := by["llm-request"]; r.Kind != FlowLLM || !slices.Equal(r.Policies, []string{"apiKey", "enterpriseBudget", "localRateLimit", "promptGuard"}) || r.Models != 2 {
		t.Errorf("llm route: %+v", r)
	}
	if r := by["tasks-a2a"]; r.Kind != FlowA2A || !slices.Equal(r.Policies, []string{"authorization", "jwtAuth"}) {
		t.Errorf("a2a route: %+v", r)
	}
	if r := by["mcp-web"]; r.Kind != FlowMCP || r.Port != "45382" || !slices.Equal(r.Policies, []string{"jwtAuth", "mcpAuthorization"}) {
		t.Errorf("mcp route: %+v", r)
	}

	idx := buildPolicies(fakeLister{})
	if idx.byRoute["mcp-utils"]["Tool authorisation"] != "mcpAuthorization" || idx.byRoute["llm-request"]["Budget"] != "enterpriseBudget" ||
		idx.byRoute["llm-request"]["Prompt guard"] != "promptGuard" || idx.byRoute["tasks-a2a"]["JWT"] != "jwtAuth" {
		t.Errorf("policies by route: %+v", idx.byRoute)
	}
	// A refusal is named after the policy of that kind on its route.
	events := []Event{
		{Hop: "agent>gateway>blocked", FlowType: FlowMCP, Target: "mcp-utils", Verdict: VerdictBlock, Policy: "Authorization"},
		{Hop: "agent>gateway>blocked", FlowType: FlowA2A, Route: "tasks-a2a", Target: "bot", Verdict: VerdictBlock, Policy: "Authorization"},
		{Hop: "agent>gateway>blocked", FlowType: FlowLLM, Target: "llm-request", Verdict: VerdictBlock, Policy: "Guardrail"},
		{Hop: "agent>gateway>services", FlowType: FlowLLM, Target: "llm-request", Verdict: VerdictAllow},
	}
	idx.annotate(events)
	if events[0].Policy != "mcpAuthorization" || events[1].Policy != "authorization" || events[2].Policy != "promptGuard" ||
		events[3].Policy != "apiKey, enterpriseBudget, localRateLimit, promptGuard" || events[3].Auth != "API key" {
		t.Errorf("annotated: %q %q %q %q %q", events[0].Policy, events[1].Policy, events[2].Policy, events[3].Policy, events[3].Auth)
	}

	allow := allowLists(fakeLister{})
	if !slices.Equal(allow["mcp-web"], []string{"web_search", "fetch_page"}) || allow["mcp-utils"] == nil || len(allow["mcp-utils"]) != 0 {
		t.Errorf("allow lists: %#v", allow)
	}
	if _, has := allow["tasks-a2a"]; has {
		t.Error("a route with no tool rule got an allow list")
	}
}

// One gateway: every call is drawn through it, whichever record it came from.
func TestOneGateway(t *testing.T) {
	list := standaloneFixture()
	withRegistry(t, list)
	now := time.Now().UTC()
	ev := func(actor, flow, target, tool, verdict, policy string) Event {
		return Event{Ts: now.Add(-time.Minute), Actor: actor, FlowType: flow, Target: target, Tool: tool, Verdict: verdict, Policy: policy, Hop: "agent>gateway>services"}
	}
	idx := buildPolicies(fakeLister{})
	events := []Event{
		ev("a1", FlowLLM, "llm-request", "", VerdictAllow, ""),
		ev("a1", FlowLLM, "llm-v1", "", VerdictAllow, ""), // recorded by the removed in-cluster gateway
		ev("a1", FlowMCP, "mcp-utils", "current_time", VerdictBlock, "Authorization"),
		ev("a1", FlowMCP, "mcp-web", "web_search", VerdictAllow, ""),
		{Ts: now.Add(-time.Minute), Actor: "a1", FlowType: FlowEgressAllow, Target: "models.public.example", Bypass: FlowLLM, Hop: "sandbox>egress>external"},
	}
	idx.annotate(events)
	v := buildV5(v5Input{now: now, window: time.Hour, agents: []Agent{{Name: "a1", Namespace: "orchard"}}, events: events, policies: idx, lister: fakeLister{}, external: list})
	if len(v.Gateways) != 1 || v.Gateways[0].ID != gwMain || v.Gateways[0].Kind != "external" || !slices.Equal(v.Gateways[0].Carries, []string{"a2a", "llm", "mcp"}) {
		t.Fatalf("gateways: %+v", v.Gateways)
	}
	names := []string{}
	denied := 0
	for _, p := range v.Gateways[0].Policies {
		names = append(names, p.Name)
		denied += p.Denied
	}
	if !slices.Equal(names, []string{"apiKey", "authorization", "enterpriseBudget", "jwtAuth", "localRateLimit", "mcpAuthorization", "promptGuard"}) || denied != 1 {
		t.Errorf("policies %v, denied %d", names, denied)
	}
	bypass := 0
	for _, r := range v.Routes {
		switch {
		case r.Bypass:
			bypass++
			if len(r.Via) != 0 {
				t.Errorf("a bypass was drawn through a gateway: %+v", r)
			}
		case !slices.Equal(r.Via, []string{gwMain}):
			t.Errorf("route not through the one gateway: %+v", r)
		}
		if r.Denied != nil && (r.Denied.At != gwMain || r.Denied.Policy != "mcpAuthorization") {
			t.Errorf("refusal: %+v", r.Denied)
		}
	}
	if bypass != 1 {
		t.Errorf("bypass routes: %d", bypass)
	}
	if len(v.Llms) != 2 || v.Llms[0].ID != "llm-request" || v.Llms[1].ID != "llm-v1" {
		t.Errorf("model routes: %+v", v.Llms)
	}
	for _, s := range v.Servers {
		if s.ID == "mcp-web" && (!s.Via || !slices.Equal(s.Allowed, []string{"fetch_page", "web_search"})) {
			t.Errorf("mcp-web: %+v", s)
		}
	}
}

func TestConfigDumpPolicies(t *testing.T) {
	dump := `{"binds":[{"address":"[::]:45382","listeners":{"gateway/actor-port":{"listenerName":"actor-port","routes":{"r":{"name":"mcp-web",
	  "inlinePolicies":[{"jwtAuth":{"mode":"strict"}}],
	  "backends":[{"backend":"/b","inlinePolicies":[{"mcpAuthorization":{"rules":{"allow":["mcp.tool.name in [\"web_search\", \"fetch_page\"]"]}}}]}]}}}}}],
	 "backends":[{"backend":{"ai":{"name":"llm:model:x:1","target":{"providers":[]}}},"inlinePolicies":[{"health":{}},{"ai":{"promptGuard":{"request":[{"regex":"secret"}]}}}]}],
	 "policies":[{"target":{"gateway":{"gatewayName":"default"}},"policy":{"traffic":{"phase":"x","enterpriseBudget":{}}}}]}`
	s := newSummary()
	if err := parseConfigDump([]byte(dump), s); err != nil {
		t.Fatal(err)
	}
	r := s.Listeners[0].Routes[0]
	if !r.ToolRule || !slices.Equal(r.Tools, []string{"web_search", "fetch_page"}) || !slices.Equal(r.Policies, []string{"jwtAuth", "mcpAuthorization"}) {
		t.Errorf("route: %+v", r)
	}
	if b := s.Backends[0]; !slices.Equal(b.Policies, []string{"health", "promptGuard"}) {
		t.Errorf("backend: %+v", b)
	}
	if out := mustJSON(t, s); containsAny(out, "secret", "strict") {
		t.Errorf("a policy value reached the summary: %s", out)
	}
	if p := s.Policies[0]; p.Target != "gateway default" || !slices.Equal(p.Kinds, []string{"enterpriseBudget"}) {
		t.Errorf("policy: %+v", p)
	}
}

func containsAny(s string, words ...string) bool {
	return slices.ContainsFunc(words, func(w string) bool { return strings.Contains(s, w) })
}
