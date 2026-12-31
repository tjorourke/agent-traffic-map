package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// inCluster is a cluster with two agentgateways of a class the user named, route
// names that follow no convention, and no standalone gateway.
func inCluster() fakeLister {
	return fakeLister{
		"gatewayclasses": {obj(`{"metadata":{"name":"house-proxy"},"spec":{"controllerName":"agentgateway.dev/agentgateway"}}`),
			obj(`{"metadata":{"name":"other"},"spec":{"controllerName":"example.com/envoy"}}`)},
		"gateways": {
			obj(`{"metadata":{"name":"tools","namespace":"edge"},"spec":{"gatewayClassName":"house-proxy","listeners":[{"name":"http","port":8080}]},"status":{"addresses":[{"value":"203.0.113.20"}]}}`),
			obj(`{"metadata":{"name":"models","namespace":"edge"},"spec":{"gatewayClassName":"house-proxy","listeners":[{"name":"ai","port":8090}]}}`),
			obj(`{"metadata":{"name":"web","namespace":"edge"},"spec":{"gatewayClassName":"other","listeners":[{"name":"http","port":80}]}}`)},
		"services": {
			obj(`{"metadata":{"name":"tools","namespace":"edge"},"spec":{"clusterIP":"10.1.1.1","ports":[{"port":8080}]}}`),
			obj(`{"metadata":{"name":"models","namespace":"edge"},"spec":{"clusterIP":"10.1.1.2","ports":[{"port":8090}]}}`)},
		"backends": {
			obj(`{"metadata":{"name":"gh","namespace":"edge"},"spec":{"mcp":{"targets":[]}}}`),
			obj(`{"metadata":{"name":"tickets","namespace":"edge"},"spec":{"mcp":{"targets":[]}}}`),
			obj(`{"metadata":{"name":"provider","namespace":"edge"},"spec":{"ai":{"provider":{"host":"api.provider.example","port":443}}}}`)},
		"httproutes": {
			obj(`{"metadata":{"name":"github","namespace":"edge"},"spec":{"hostnames":["agents.example","api.provider.example","*.wild.example"],"parentRefs":[{"name":"tools"}],"rules":[{"matches":[{"path":{"value":"/github"}}],"backendRefs":[{"kind":"AgentgatewayBackend","name":"gh"}]}]}}`),
			obj(`{"metadata":{"name":"ticketing","namespace":"edge"},"spec":{"parentRefs":[{"name":"tools"}],"rules":[{"matches":[{"path":{"value":"/"}}],"backendRefs":[{"kind":"AgentgatewayBackend","name":"tickets"}]}]}}`),
			obj(`{"metadata":{"name":"chat","namespace":"edge"},"spec":{"parentRefs":[{"name":"models"}],"rules":[{"backendRefs":[{"kind":"AgentgatewayBackend","name":"provider"}]}]}}`)},
		"policies": {
			obj(`{"kind":"AgentgatewayPolicy","metadata":{"name":"slow-down","namespace":"edge"},"spec":{"targetRefs":[{"kind":"HTTPRoute","name":"chat"}],"traffic":{"rateLimit":{}}}}`),
			obj(`{"kind":"AgentgatewayPolicy","metadata":{"name":"gh-tools","namespace":"edge"},"spec":{"targetRefs":[{"kind":"HTTPRoute","name":"github"}],"backend":{"mcp":{"authorization":{}}}}}`)},
	}
}

func withLister(t *testing.T, l Lister, lookup lookupHost) *gatewayRegistry {
	t.Helper()
	old := registry.Load()
	t.Cleanup(func() { registry.Store(old) })
	r := buildRegistry(nil)
	r.cluster(l, nil)
	if lookup != nil {
		r.resolve(context.Background(), lookup)
	}
	registry.Store(r)
	return r
}

func TestInClusterRoutesNeedNoNamingConvention(t *testing.T) {
	r := withLister(t, inCluster(), func(_ context.Context, h string) ([]string, error) {
		return map[string][]string{"agents.example": {"203.0.113.20"}}[h], nil
	})
	if !r.clusterNames["edge/tools"] || !r.clusterNames["edge/models"] || r.clusterNames["edge/web"] {
		t.Fatalf("gateways by class controller: %v", r.clusterNames)
	}
	for raw, want := range map[string]string{
		"http://agents.example:8080/github/mcp": "github",    // its hostname, and the longest path
		"http://tools.edge:8080/github/mcp":     "ticketing", // not a hostname the github route answers
		"http://agents.example:8080/githubx":    "ticketing", // a prefix ends at a segment
		"http://tools.edge:8080/mcp":            "ticketing",
	} {
		if id, via := serverID("anything", raw); id != want || !via {
			t.Errorf("%s: %q via %v, want %q", raw, id, via, want)
		}
	}
	rec := func(gateway, route, protocol string) map[string]string {
		return map[string]string{"gateway": gateway, "route": route, "protocol": protocol, "span.id": "1", "reason": "RateLimit"}
	}
	// Refused before a protocol was read: the route's backend says what it was.
	if e, ok := proxyEvent(time.Now(), rec("edge/models", "edge/chat", ""), "loki"); !ok || e.FlowType != FlowLLM {
		t.Errorf("chat: %v %+v", ok, e)
	}
	if e, ok := proxyEvent(time.Now(), rec("edge/tools", "edge/github", "http"), "loki"); !ok || e.FlowType != FlowMCP {
		t.Errorf("github: %v %+v", ok, e)
	}
	// The record's own protocol wins over what a name looks like.
	if e, _ := proxyEvent(time.Now(), rec("edge/models", "edge/mcp-models", "llm"), "loki"); e.FlowType != FlowLLM {
		t.Errorf("a name beat the protocol: %+v", e)
	}
}

func TestRouteHostnameIsTheGatewayOnlyWhereItResolvesToIt(t *testing.T) {
	withLister(t, inCluster(), func(_ context.Context, h string) ([]string, error) {
		return map[string][]string{"agents.example": {"203.0.113.20"}, "api.provider.example": {"198.51.100.9"}}[h], nil
	})
	if !isGateway("agents.example:8080") || bypassKind("agents.example:8080", "/github/mcp", nil) != "" {
		t.Error("a call to the gateway by its route's hostname reads as a bypass")
	}
	if isGateway("api.provider.example:443") || isGateway("api.provider.example") || bypassKind("api.provider.example:443", "/v1/chat/completions", nil) != FlowLLM {
		t.Error("a route named for the provider hides direct calls to the provider")
	}
}

func TestInClusterGatewayCards(t *testing.T) {
	l := inCluster()
	withLister(t, l, nil)
	now := time.Now().UTC()
	call := func(target string, n int) []Event {
		out := []Event{}
		for range n {
			out = append(out, Event{Ts: now.Add(-time.Minute), Actor: "a", FlowType: FlowLLM, Target: target, Hop: "agent>gateway>services", Verdict: VerdictBlock, Policy: "slow-down", Detail: "m blocked: RateLimit", Gateway: "edge/models"})
		}
		return out
	}
	v := buildV5(v5Input{now: now, window: time.Hour, lister: l, policies: buildPolicies(l), events: call("chat", 2),
		agents: []Agent{{Name: "a", Namespace: "north"}, {Name: "a", Namespace: "south"}}})
	if len(v.Gateways) != 2 {
		t.Fatalf("gateways: %+v", v.Gateways)
	}
	for _, g := range v.Gateways {
		names := []string{}
		for _, p := range g.Policies {
			names = append(names, p.Name)
		}
		want := map[string][2]string{"tools": {"mcp", "gh-tools"}, "models": {"llm", "slow-down"}}[g.Name]
		if strings.Join(g.Carries, ",") != want[0] || strings.Join(names, ",") != want[1] {
			t.Errorf("%s carries %v with policies %v", g.Name, g.Carries, names)
		}
	}
	if len(v.Routes) != 1 || v.Routes[0].Denied == nil || v.Routes[0].Denied.Reason != "limit" {
		t.Errorf("a limit must be known by its reason, not its policy's name: %+v", v.Routes)
	}
	if len(v.Agents) != 1 || !slices.ContainsFunc(v.Unavailable, func(g V5Gap) bool { return g.What == "Agents named a" }) {
		t.Errorf("one name in two namespaces: %d agents, %v", len(v.Agents), v.Unavailable)
	}
}

func TestStandaloneServerByItsOnlyRoute(t *testing.T) {
	withRegistry(t, []GatewayState{{ExternalGateway: ExternalGateway{Name: "pale", TrafficURL: "http://pale.example:3000"}, Summary: &AGWSummary{
		Listeners: []AGWListener{{Name: "l", Port: "3000", Routes: []AGWRoute{{Name: "default/everything", Backends: []string{"/b"}}}}},
		Backends:  []AGWBackend{{Name: "b", Kind: "mcp"}}}}})
	if id, via := serverID("github", "http://pale.example:3000/mcp"); id != "everything" || !via {
		t.Fatal(id, via)
	}
	if kindOfRoute("everything") != FlowMCP {
		t.Fatal("the route's backend says it is MCP")
	}
}

func TestSpanSides(t *testing.T) {
	withCluster(t)
	info := map[string]agentInfo{"blog": {namespace: "orchard"}}
	span := func(kind, host, path string) map[string]string {
		return map[string]string{"TraceId": kind + host, "ServiceName": "blog", "SpanKind": kind, "server.address": host, "url.path": path, "ts": "1"}
	}
	rows := bypassRows(nil, []map[string]string{
		span("Client", "one.example", "/info"), span("SPAN_KIND_CLIENT", "two.example", "/info"),
		span("Server", "web-mcp.orchard", "/mcp"), span("SPAN_KIND_SERVER", "web-mcp.orchard", "/mcp"), span("Internal", "three.example", "/info"),
	}, info, nil)
	if len(rows) != 2 || rows[0].Kind != "external" || rows[1].Kind != "external" {
		t.Fatalf("rows: %+v", rows)
	}
}

func TestExternalAddresses(t *testing.T) {
	withLister(t, fakeLister{"services": {
		obj(`{"metadata":{"name":"lb","namespace":"n"},"spec":{"clusterIP":"10.0.0.9"},"status":{"loadBalancer":{"ingress":[{"ip":"203.0.113.77"}]}}}`),
		obj(`{"metadata":{"name":"saas","namespace":"n"},"spec":{"type":"ExternalName","externalName":"api.saas.example"}}`)}}, nil)
	for h, want := range map[string]bool{"203.0.113.77:443": false, "100.64.3.4:80": false, "10.0.0.9": false, "saas.n": false, "api.saas.example": true, "198.51.100.1": true} {
		if isExternal(h) != want {
			t.Errorf("isExternal(%s) = %v", h, !want)
		}
	}
}

func TestLimitAdvisoryIgnoresNames(t *testing.T) {
	now := time.Now().UTC()
	v := V5{GeneratedAt: now, Range: "1h", Agents: []V5Agent{{ID: "a"}}}
	e := Event{Ts: now, Actor: "a", Hop: "agent>gateway>services", FlowType: FlowMCP, Verdict: VerdictBlock, Tool: "generate_report", Policy: "corporate-rules", Detail: "tools/call generate_report blocked: Authorization"}
	has := func(events ...Event) bool {
		return slices.ContainsFunc(postureChecks(v, events, nil, "x"), func(a Advisory) bool { return strings.Contains(a.Title, "stopped by a limit") })
	}
	if has(e) {
		t.Error("generate_report is not a rate limit")
	}
	e.Detail = "tools/call x blocked: RateLimit"
	if !has(e) {
		t.Error("a rate limit was missed")
	}
}

func TestLiteralSecretNames(t *testing.T) {
	for name, want := range map[string]bool{
		"GITHUB_TOKEN": true, "OPENAI_API_KEY": true, "PGPASSWORD": true, "CLIENT_SECRET": true, "AWS_SECRET_ACCESS_KEY": true, "TOKEN": true,
		"MAX_TOKENS": false, "TOKENIZERS_PARALLELISM": false, "TOKEN_URL": false, "SECRET_NAME": false, "API_KEY_FILE": false, "SECRETARY": false,
	} {
		if literalSecret(name, "some-value") != want {
			t.Errorf("%s = %v", name, !want)
		}
	}
	if literalSecret("USE_TOKEN", "true") {
		t.Error("a switch is not a credential")
	}
	if got := podExposures(obj(`{"volumes":[{"name":"creds","projected":{"sources":[{"configMap":{"name":"c"}},{"secret":{"name":"s"}}]}},{"name":"sa","projected":{"sources":[{"serviceAccountToken":{}}]}}]}`).Object); len(got) != 1 || got[0] != "volume creds" {
		t.Errorf("projected volumes: %v", got)
	}
}

func TestPluginCheckJudgesOnlyTheGatewaysAgentsUse(t *testing.T) {
	gw := func(name string, plugins ...string) GatewayState {
		return GatewayState{ExternalGateway: ExternalGateway{Name: name}, Summary: &AGWSummary{LLM: &AGWLLM{Plugins: plugins, Keys: []string{name + "-key"}}}}
	}
	withRegistry(t, []GatewayState{gw("used", agentIDPlugin), gw("other")})
	v := V5{GeneratedAt: time.Now(), Range: "1h", Agents: []V5Agent{{ID: "a", Identity: &V5Identity{LLMAuth: authActorJWT, Gateway: "used", Audiences: []string{resolveAudience}}}}}
	missing := func() bool {
		found, _ := identityChecks(v, nil, "1h")
		return slices.ContainsFunc(found, func(a Advisory) bool { return a.Title == "Gateway has no agentid plugin" })
	}
	if missing() {
		t.Error("a gateway no agent uses failed the check")
	}
	v.Agents[0].Identity.Gateway = "other"
	if !missing() {
		t.Error("the agent's own gateway has no plugin")
	}
}

func TestRedirectsStayOnTheHost(t *testing.T) {
	for _, c := range []struct {
		from, to string
		follow   bool
	}{
		{"http://a.example/mcp", "http://a.example/mcp/", true}, {"http://a.example/x", "https://a.example/x", true},
		{"https://a.example/x", "http://a.example/x", false}, {"http://a.example/x", "http://b.example/x", false}, {"http://a.example/x", "http://a.example:81/x", false},
	} {
		from, _ := url.Parse(c.from)
		to, _ := url.Parse(c.to)
		if got := followSameHost(&http.Request{URL: to}, []*http.Request{{URL: from}}) == nil; got != c.follow {
			t.Errorf("%s to %s: %v", c.from, c.to, got)
		}
	}
}

// Every POST that spends money, writes, or sends a sign-in needs an admin.
func TestActionsNeedAnAdmin(t *testing.T) {
	app := newFixApp(t)
	app.s.Recorder = nil
	h := app.s.Handler()
	for _, p := range []string{"/api/factory/demo", "/api/factory/ask", "/api/record/start", "/api/record/stop", "/api/fixit/verify", "/api/fixit/apply", "/api/fixit/undo", "/api/egress/apply", "/api/egress/revert", "/api/gateways"} {
		for name, who := range map[string][2]string{"visitor": {}, "viewer": app.viewer, "admin without CSRF": {app.admin[0], ""}} {
			r := httptest.NewRequest("POST", "http://"+testHost+p, strings.NewReader(`{}`))
			r.Header.Set("Content-Type", "application/json")
			if who[0] != "" {
				r.AddCookie(&http.Cookie{Name: sessionCookie, Value: who[0]})
				r.Header.Set("X-CSRF-Token", who[1])
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != 401 && w.Code != 403 {
				t.Errorf("%s as %s: %d %s", p, name, w.Code, w.Body)
			}
		}
	}
}

func TestFixPlanFitsTheTopology(t *testing.T) {
	app := newFixApp(t)
	withCluster(t) // in-cluster gateway only
	plan := func(issue, agent string) map[string]any {
		_, p := app.as([2]string{}, "POST", "/api/fixit/plan", map[string]any{"namespace": "example-pairs", "agent": agent, "issue": issue})
		return p
	}
	for _, issue := range []string{"limit", "mcp-secret"} {
		if p := plan(issue, "bypass-bad"); p["where"] != "cluster-gateway" || strings.Contains(mustJSON(t, p), "config file") {
			t.Errorf("%s with no standalone gateway: %v", issue, p)
		}
	}
	withRegistry(t, standaloneFixture())
	if p := plan("limit", "bypass-bad"); p["where"] != "standalone" {
		t.Errorf("limit with a standalone gateway: %v", p)
	}
	// An agent built from a template has nothing this panel can change, and is not fixed.
	o, _ := app.kube.Resource(agentGVR).Namespace("example-pairs").Get(t.Context(), "bypass-bad", metav1.GetOptions{})
	o.Object["spec"] = map[string]any{"template": map[string]any{"ref": map[string]any{"name": "shared"}}}
	if err := app.kube.Tracker().Update(agentGVR, o, "example-pairs"); err != nil {
		t.Fatal(err)
	}
	if p := plan("bypass", "bypass-bad"); p["changed"] != false || !strings.Contains(mustJSON(t, p["notes"]), "AgentTemplate shared") || strings.Contains(p["summary"].(string), "already") {
		t.Errorf("template agent: %v", p)
	}
	if _, c := app.as([2]string{}, "POST", "/api/fixit/check", map[string]any{"namespace": "example-pairs", "agent": "bypass-bad", "issue": "bypass"}); c["fixed"] != false {
		t.Errorf("a template agent reads as fixed: %v", c)
	}
}
