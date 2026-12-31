package main

import (
	"errors"
	"os"
	"testing"
	"time"
)

func scenario(t *testing.T) []twinStep {
	raw, err := os.ReadFile("../scripts/antipatterns/steps.json")
	if err != nil {
		t.Fatal(err)
	}
	return parseSteps(raw)
}

func TestTwinStepsArePaired(t *testing.T) {
	twins := map[string]map[string]int{}
	for _, s := range scenario(t) {
		if twins[s.group] == nil {
			twins[s.group] = map[string]int{}
		}
		twins[s.group][s.twin]++
		if s.twin != "good" && s.twin != "bad" {
			t.Errorf("%s: twin %q", s.agent, s.twin)
		}
		if (s.twin == "good") != (len(s.agent) > 5 && s.agent[len(s.agent)-5:] == "-good") {
			t.Errorf("%s is listed as the %s twin", s.agent, s.twin)
		}
	}
	if len(twins) != 6 {
		t.Fatalf("want six pairs, got %v", twins)
	}
	for g, n := range twins {
		if n["good"] == 0 || n["bad"] == 0 {
			t.Errorf("%s has no good or no bad twin: %v", g, n)
		}
	}
}

func TestTwinJudge(t *testing.T) {
	by := func(agent, name string) twinStep {
		for _, s := range scenario(t) {
			if s.agent == agent && (name == "" || s.name == name) {
				return s
			}
		}
		t.Fatalf("no step %s %s", agent, name)
		return twinStep{}
	}
	for _, c := range []struct {
		step          twinStep
		code          int
		state, answer string
		err           error
		want          string
	}{
		{by("bypass-good", ""), 200, "TASK_STATE_COMPLETED", "Done.", nil, "ok"},
		{by("bypass-good", ""), 200, "TASK_STATE_FAILED", "403 Forbidden", nil, "failed"},
		{by("bypass-good", ""), 404, "", "", nil, "failed"},
		{by("bypass-good", ""), 0, "", "", errors.New("unreachable"), "failed"},
		{by("secret-good", ""), 200, "TASK_STATE_COMPLETED", "order A-1 (upstream credential: injected by the caller)", nil, "ok"},
		{by("secret-good", ""), 200, "TASK_STATE_COMPLETED", "order A-1 (upstream credential: none)", nil, "failed"},
		{by("egress-good", ""), 200, "TASK_STATE_COMPLETED", "Done. reached", nil, "ok"},
		{by("egress-bad", ""), 200, "TASK_STATE_COMPLETED", "Done. Error: command failed with exit code 1", nil, "ok"},
		{by("egress-bad", ""), 200, "TASK_STATE_COMPLETED", "Done. reached", nil, "failed"}, // it got out: the block did not hold
		{by("guard-bad", "a card number in the prompt"), 200, "TASK_STATE_FAILED", `llm error response: "OpenAI API error: 400 Bad Request"`, nil, "ok"},
		{by("guard-bad", "a card number in the prompt"), 200, "TASK_STATE_COMPLETED", "Mock model: received.", nil, "failed"}, // the guard let it through
		{by("guard-bad", "a prompt injection phrase"), 200, "TASK_STATE_COMPLETED", "Mock model: received.", nil, "ok"},
		{by("openroute-bad", ""), 200, "TASK_STATE_COMPLETED", "pretended to delete every order", nil, "ok"},
	} {
		if got, note := c.step.judge(c.code, c.state, c.answer, c.err); got != c.want {
			t.Errorf("%s (%s) code %d state %s: got %s (%s), want %s", c.step.agent, c.step.name, c.code, c.state, got, note, c.want)
		}
	}
}

// The five steps are a fixed part of the demo: Good vs Bad is beside them, not in them.
func TestFiveStepsUnchanged(t *testing.T) {
	if len(demoActions) != 5 || demoActions[0].expect != "denied" || demoActions[4].expect != "allowed" {
		t.Fatalf("the five demo steps changed: %d", len(demoActions))
	}
}

// Two gateways, told apart by what each record says: the span's service name, the
// listener, or the address. A record that says nothing goes to the first.
func twoGateways() []GatewayState {
	edge := GatewayState{
		ExternalGateway: ExternalGateway{Name: "edge-gateway", TrafficURL: "http://edge.example:19000", Listeners: []string{"edge"}, Keys: []string{"edge-key"}, ServiceName: "agentgateway-edge"},
		Summary: &AGWSummary{
			Listeners: []AGWListener{{Port: "19000", Name: "edge", Routes: []AGWRoute{
				{Name: "llm:edge", Backends: []string{"/llm:router"}, Policies: []string{"apiKey", "localRateLimit"}},
				{Name: "mcp-crm", Backends: []string{"/mcp-crm/backend0"}, Policies: []string{"jwtAuth", "mcpAuthorization"}, ToolRule: true, Tools: []string{"find"}},
			}}},
			Backends: []AGWBackend{{Name: "llm:router", Kind: "llmRouter"}, {Name: "mcp-crm/backend0", Kind: "mcp"}},
		},
	}
	return append(standaloneFixture(), edge)
}

func TestGatewayOfARecord(t *testing.T) {
	withRegistry(t, twoGateways())
	for _, c := range []struct {
		f    map[string]string
		want string
	}{
		{map[string]string{"ServiceName": "agentgateway-edge", "listener": "cli"}, "edge-gateway"}, // the service name wins
		{map[string]string{"ServiceName": "edge-gateway"}, "edge-gateway"},                         // a gateway's own name is its service name too
		{map[string]string{"listener": "edge"}, "edge-gateway"},
		{map[string]string{"listener": "actor-port"}, "primary-gateway"},
		{map[string]string{"server.address": "edge.example", "server.port": "19000"}, "edge-gateway"},
		{map[string]string{"server.address": "router.example.internal:45382"}, "primary-gateway"},
		{map[string]string{"listener": "unknown"}, ""},
		{map[string]string{}, ""},
	} {
		if got := gatewayOf(c.f); got != c.want {
			t.Errorf("gatewayOf(%v) = %q, want %q", c.f, got, c.want)
		}
	}
	// A listener name both gateways use cannot tell them apart.
	both := twoGateways()
	both[1].Listeners = []string{"cli"}
	withRegistry(t, both)
	if got := gatewayOf(map[string]string{"listener": "cli"}); got != "" {
		t.Errorf("a shared listener name named %q", got)
	}
}

func TestClusterTrafficPerGateway(t *testing.T) {
	withRegistry(t, twoGateways())
	rec := func(listener, key string) map[string]string {
		return map[string]string{"gateway": "default/default", "route": "internal/llm:request", "protocol": "llm", "listener": listener, "agentgateway.keyName": key}
	}
	for _, c := range []struct {
		listener, key string
		want          bool
	}{
		{"cli", "fixture-key", true}, {"edge", "edge-key", true},
		{"edge", "fixture-key", false}, // the first gateway's key does not count on the second
		{"cli", "edge-key", false},
	} {
		if got := clusterTraffic(rec(c.listener, c.key)); got != c.want {
			t.Errorf("clusterTraffic(listener %s, key %s) = %v, want %v", c.listener, c.key, got, c.want)
		}
	}
}

func TestV5PlacesCallsOnTheirGateway(t *testing.T) {
	withRegistry(t, twoGateways())
	now := time.Date(2026, 12, 30, 12, 0, 0, 0, time.UTC)
	ev := func(flow, target, tool, verdict, policy, gw string) Event {
		return Event{Ts: now.Add(-time.Minute), Actor: "a1", FlowType: flow, Target: target, Tool: tool, Verdict: verdict, Policy: policy,
			Hop: "agent>gateway>services", LatencyMs: 10, Model: "m", Gateway: gw}
	}
	v := buildV5(v5Input{now: now, window: time.Hour, lister: fakeLister{}, agents: []Agent{{Name: "a1", Namespace: "orchard"}}, external: twoGateways(),
		events: []Event{
			ev(FlowMCP, "mcp-web", "fetch_page", VerdictAllow, "", "primary-gateway"),
			ev(FlowMCP, "mcp-crm", "find", VerdictAllow, "", "edge-gateway"),
			ev(FlowMCP, "mcp-crm", "drop", VerdictBlock, "mcpAuthorization", "edge-gateway"),
			ev(FlowLLM, "llm-request", "", VerdictAllow, "", "primary-gateway"),
			ev(FlowLLM, "llm-edge", "", VerdictBlock, "localRateLimit", "edge-gateway"),
			ev(FlowLLM, "llm-request", "", VerdictBlock, "localRateLimit", "primary-gateway"),
			ev(FlowMCP, "mcp-crm", "find", VerdictAllow, "", ""),                          // unrecorded: the route is the edge gateway's alone
			ev(FlowMCP, "mcp-gone", "old", VerdictAllow, "", ""),                          // unrecorded and no gateway has the route: the first
			ev(FlowMCP, "mcp-web", "fetch_page", VerdictAllow, "", "a-gateway-that-left"), // names one that is not registered: the first
			{Ts: now.Add(-time.Minute), Actor: "a1", FlowType: FlowEgressBlock, Target: "1.1.1.1", Verdict: VerdictBlock, Hop: "sandbox>egress>blocked", External: true},
			{Ts: now.Add(-time.Minute), Actor: "a1", FlowType: FlowEgressAllow, Target: "example.com", Verdict: VerdictAllow, Hop: "sandbox>egress>external", External: true},
			{Ts: now.Add(-time.Minute), Actor: "a1", FlowType: FlowEgressAllow, Target: "controller.orchard.svc.cluster.local", Verdict: VerdictAllow, Hop: "sandbox>egress>internal"},
		}})
	if len(v.Gateways) != 2 || v.Gateways[0].ID != gwMain || v.Gateways[0].Name != "primary-gateway" || v.Gateways[1].ID != "gw-2" || v.Gateways[1].Name != "edge-gateway" {
		t.Fatalf("gateways: %+v", v.Gateways)
	}
	type key struct{ to, item string }
	via, at := map[key]string{}, map[key]string{}
	calls := map[key]int{}
	for _, r := range v.Routes {
		k := key{r.To, r.Item}
		if len(r.Via) > 0 {
			via[k] = r.Via[0]
		} else {
			via[k] = "none"
		}
		if r.Denied != nil {
			at[k] = r.Denied.At
		}
		calls[k] += r.Calls
	}
	want := map[key]string{
		{"mcp-web", "fetch_page"}: gwMain, {"mcp-crm", "find"}: "gw-2", {"mcp-crm", "drop"}: "gw-2", {"llm-request", "m"}: gwMain, {"llm-edge", "m"}: "gw-2",
		{"mcp-gone", "old"}: gwMain, {"egress-1.1.1.1", "1.1.1.1"}: "none", {"egress-example.com", "example.com"}: "none",
	}
	for k, w := range want {
		if via[k] != w {
			t.Errorf("%v drawn through %q, want %q", k, via[k], w)
		}
	}
	if len(via) != len(want) {
		t.Errorf("routes: %v", via)
	}
	if calls[key{"mcp-crm", "find"}] != 2 || calls[key{"mcp-web", "fetch_page"}] != 2 {
		t.Errorf("calls: %v", calls)
	}
	if at[key{"mcp-crm", "drop"}] != "gw-2" || at[key{"llm-edge", "m"}] != "gw-2" || at[key{"llm-request", "m"}] != gwMain || at[key{"egress-1.1.1.1", "1.1.1.1"}] != "egress" {
		t.Errorf("denied at: %v", at)
	}
	// Each gateway counts only its own refusals, and lists only its own routes.
	denied := func(g V5Gateway, policy string) int {
		for _, p := range g.Policies {
			if p.Name == policy {
				return p.Denied
			}
		}
		return -1
	}
	if denied(v.Gateways[0], "localRateLimit") != 1 || denied(v.Gateways[1], "localRateLimit") != 1 || denied(v.Gateways[1], "mcpAuthorization") != 1 || denied(v.Gateways[0], "mcpAuthorization") != 0 {
		t.Errorf("policy counts: %+v | %+v", v.Gateways[0].Policies, v.Gateways[1].Policies)
	}
	for _, l := range v.Llms {
		if w := map[string]string{"llm-request": gwMain, "llm-edge": "gw-2"}[l.ID]; w != "" && (len(l.Via) != 1 || l.Via[0] != w) {
			t.Errorf("model route %s via %v, want %s", l.ID, l.Via, w)
		}
	}
}

func TestBudgetRefusalIsNotARateLimit(t *testing.T) {
	withRegistry(t, standaloneFixture())
	base := map[string]string{"gateway": "default/default", "route": "internal/llm:request", "listener": "cli", "protocol": "llm", "http.status": "429",
		"reason": "RateLimit", "agentgateway.keyName": "fixture-key", "span.id": "abc"}
	with := func(k, v string) map[string]string {
		m := map[string]string{}
		for a, b := range base {
			m[a] = b
		}
		if k != "" {
			m[k] = v
		}
		return m
	}
	for _, c := range []struct {
		f    map[string]string
		want string
	}{
		{with("", ""), "RateLimit"},
		{with("error", "rate limit exceeded"), "RateLimit"},
		{with("error", "Budget exceeded"), "Budget"},       // the gateway's log line
		{with("agw.ai.budgets.blocked", "true"), "Budget"}, // its span
		{with("agw.ai.budgets.blocked", "false"), "RateLimit"},
	} {
		e, ok := proxyEvent(time.Now(), c.f, "loki")
		if !ok || e.Verdict != VerdictBlock || e.Policy != c.want {
			t.Errorf("%v: ok %v verdict %s policy %q, want %q", c.f, ok, e.Verdict, e.Policy, c.want)
		}
	}
}
