package main

import (
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const dump = `{"binds":[{"address":"[::]:45371","key":"bind/45371","listeners":{"gateway/cli":{"listenerName":"cli","routes":{"r":{"name":"llm:request","backends":[{"backend":"/llm"}],"inlinePolicies":[{"apiKey":{"keys":["TOPSECRET"]}}]}}}}}],
"backends":[{"backend":{"host":{"name":"a","target":"user:pw@host.example:443/mcp?key=TOPSECRET"}}}],
"policies":[{"target":{"gateway":{"listenerName":"ui"}},"policy":{"traffic":{"phase":"gateway","oidc":{"clientSecret":"TOPSECRET"}}}}],"version":{"version":"1.2.3"}}`

func TestSummaryCarriesNoValues(t *testing.T) {
	s := newSummary()
	if err := parseConfigDump([]byte(dump), s); err != nil {
		t.Fatal(err)
	}
	parseMetrics([]byte(`agentgateway_requests_total{route="x",status="200",reason="Upstream",listener="cli",api_key="TOPSECRET"} 4`), s)
	b := mustJSON(t, s)
	if strings.Contains(b, "TOPSECRET") || strings.Contains(b, "user:pw") {
		t.Fatalf("a value leaked: %s", b)
	}
	if s.Version != "1.2.3" || len(s.Listeners) != 1 || s.Listeners[0].Port != "45371" || s.Backends[0].Targets[0] != "host.example:443" || s.Requests[0].Count != 4 {
		t.Fatalf("unexpected summary: %s", b)
	}
}

func TestAdminProxyNeedsTheToken(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(dump)) }))
	defer up.Close()
	sum := sha256.Sum256([]byte("good"))
	p := httptest.NewServer(adminProxyHandler(sum[:], up.URL, up.URL))
	defer p.Close()
	for _, c := range []struct {
		method, path, token string
		want                int
	}{
		{"GET", "/summary", "", 401}, {"GET", "/summary", "bad", 401}, {"GET", "/summary", "good", 200},
		{"POST", "/summary", "good", 405}, {"GET", "/config_dump", "good", 403},
	} {
		req, _ := http.NewRequest(c.method, p.URL+c.path, nil)
		if c.token != "" {
			req.Header.Set("Authorization", "Bearer "+c.token)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != c.want {
			t.Errorf("%s %s token %q: got %d want %d", c.method, c.path, c.token, res.StatusCode, c.want)
		}
	}
}

func TestV5RoutesAndChain(t *testing.T) {
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	l := fakeLister{}
	ev := func(agent, flow, target, tool, verdict, policy string) Event {
		return Event{Ts: now.Add(-time.Minute), Actor: agent, FlowType: flow, Target: target, Tool: tool, Verdict: verdict, Policy: policy,
			Hop: "agent>gateway>services", LatencyMs: 10, Model: "medium"}
	}
	v := buildV5(v5Input{now: now, window: time.Hour, lister: l, agents: []Agent{{Name: "a1", Namespace: "orchard"}},
		external: []GatewayState{{ExternalGateway: ExternalGateway{Name: "ext", TrafficURL: "http://router.example.internal:45371"}}},
		events: []Event{
			ev("a1", FlowMCP, "mcp-web", "fetch_page", VerdictAllow, ""),
			ev("a1", FlowMCP, "mcp-web", "fetch_page", VerdictAllow, ""),
			ev("a1", FlowMCP, "mcp-web", "delete", VerdictBlock, "mcp-tools-web"),
			ev("a1", FlowMCP, "mcp-web", "", VerdictAllow, ""), // discovery
			ev("API client", FlowMCP, "mcp-web", "web_search", VerdictAllow, ""),
		}})
	got := map[string]int{}
	for _, r := range v.Routes {
		got[r.Agent+" "+r.Item] = r.Calls
	}
	if len(got) != 3 || got["a1 fetch_page"] != 2 || got["a1 delete"] != 1 || got[outsiders+" web_search"] != 1 {
		t.Fatalf("routes: %v", got)
	}
	if v.P95Calls != 3 || v.Series["denied"][buckets-1] != 1 {
		t.Fatalf("p95 calls %d, denied series %v", v.P95Calls, v.Series["denied"])
	}
}

func TestV5AgentFilter(t *testing.T) {
	withCluster(t)
	now := time.Date(2026, 12, 30, 12, 0, 0, 0, time.UTC)
	ev := func(agent, flow, target, tool, verdict string) Event {
		return Event{Ts: now.Add(-time.Minute), Actor: agent, FlowType: flow, Target: target, Tool: tool, Verdict: verdict, Policy: "p",
			Hop: "agent>gateway>services", LatencyMs: 10, Model: "medium"}
	}
	in := v5Input{now: now, window: time.Hour, lister: fakeLister{}, agents: []Agent{{Name: "a1", Namespace: "orchard"}, {Name: "a2", Namespace: "orchard"}},
		tokens: TokenReport{Rows: []TokenRow{{Agent: "a1", Model: "m", TokenCount: TokenCount{Total: 5, Calls: 1}}, {Agent: "a2", Model: "m", TokenCount: TokenCount{Total: 7, Calls: 2}}}},
		events: []Event{
			ev("a1", FlowMCP, "mcp-web", "fetch_page", VerdictAllow),
			ev("a2", FlowMCP, "mcp-web", "fetch_page", VerdictAllow),
			ev("a2", FlowMCP, "mcp-web", "delete", VerdictBlock),
			ev("a2", FlowLLM, "llm-v1", "", VerdictAllow),
			ev("API client", FlowMCP, "mcp-web", "web_search", VerdictAllow),
			{Ts: now.Add(-time.Minute), Actor: "a1", FlowType: FlowSubstrate, Detail: "sandbox resumed"},
		}}
	in.agent = "a2"
	v := buildV5(in)
	calls := 0
	for _, r := range v.Routes {
		if r.Agent != "a2" {
			t.Fatalf("a route of %s got through the filter", r.Agent)
		}
		calls += r.Calls
	}
	for _, e := range v.Events {
		if e.Agent != "a2" {
			t.Fatalf("an event of %s got through the filter", e.Agent)
		}
	}
	if calls != 3 || len(v.Events) != 3 || v.Series["requests"][buckets-1] != 3 || v.Series["denied"][buckets-1] != 1 || v.P95Calls != 2 {
		t.Fatalf("calls %d events %d series %v p95 calls %d", calls, len(v.Events), v.Series, v.P95Calls)
	}
	if v.Tokens.Total != 7 || len(v.Models) != 1 || v.Models[0].Total != 7 {
		t.Fatalf("tokens %+v models %+v", v.Tokens, v.Models)
	}
	// An agent with no calls gets an empty answer, not everyone's.
	in.agent = "nobody"
	if v := buildV5(in); len(v.Routes) != 0 || len(v.Events) != 0 || v.Tokens.Total != 0 {
		t.Fatalf("an unknown agent saw %d routes, %d events", len(v.Routes), len(v.Events))
	}
}

func TestServerID(t *testing.T) {
	withCluster(t)
	if id, via := serverID("web", "http://orchard-router.orchard.svc.cluster.local:8082/mcp/web/"); id != "mcp-web" || !via {
		t.Fatal(id)
	}
	if id, via := serverID("kagent-api", "http://controller.orchard.svc.cluster.local:8083/mcp"); id != "direct-kagent-api" || via {
		t.Fatal(id)
	}
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
