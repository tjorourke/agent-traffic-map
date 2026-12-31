package main

import (
	"testing"
	"time"
)

func TestActivity(t *testing.T) {
	withCluster(t)
	at := func(s int) time.Time { return time.Date(2026, 12, 27, 21, 0, s, 0, time.UTC) }
	info := map[string]agentInfo{"release": {namespace: "orchard", tools: map[string]string{"trigger_build": "mcp-ci"}}, "quiet": {namespace: "orchard"}}
	events := []Event{
		{Ts: at(0), Actor: "release", Agent: "release", FlowType: FlowSubstrate, Detail: "sandbox resumed", Hop: "substrate>sandbox"},
		{Ts: at(1), Actor: "release", Target: "mcp-ci", FlowType: FlowMCP, Hop: "agent>gateway>services", Verdict: VerdictAllow, Detail: "tools/list", TraceID: "a"},
		{Ts: at(2), Actor: "release", Target: "trigger_build", Tool: "trigger_build", FlowType: FlowMCP, Hop: "runtime>tool", Verdict: VerdictError, TraceID: "a"},
		{Ts: at(3), Actor: "release", Target: "bash", Tool: "bash", FlowType: FlowMCP, Hop: "runtime>tool", Verdict: VerdictAllow, TraceID: "a"},
		{Ts: at(4), Actor: "release", Target: "orchard-router.orchard:8081", FlowType: FlowEgressAllow, Hop: "sandbox>egress>internal", Verdict: VerdictAllow},
		{Ts: at(5), Actor: "Someone", Target: "release", FlowType: FlowA2A, Hop: "agent>gateway>services", Verdict: VerdictAllow, TraceID: "b"},
		{Ts: at(6), Actor: "release", Agent: "release", FlowType: FlowSubstrate, Detail: "sandbox suspended", Hop: "substrate>sandbox"},
	}
	agents, servers := activityFrom(events, info)
	a := agents["release"]
	if a.Discovery != 1 || a.GatewayEgress != 1 || a.Total != 3 || a.Actions[0].Kind != "called" || a.Actions[1].Kind != "tool" || a.Actions[2].Target != "mcp-ci" {
		t.Fatalf("actions: %+v", a)
	}
	if a.TraceID != "a" || a.LastSuspended == nil || !a.LastSuspended.Equal(at(6)) {
		t.Fatalf("trace and lifecycle: %+v", a)
	}
	u := servers["mcp-ci"]
	if len(u) != 1 || u[0].Calls != 1 || u[0].Errors != 1 || u[0].Listed != 1 || u[0].Tools[0].Name != "trigger_build" {
		t.Fatalf("mcp use: %+v", u)
	}
	if agents["Someone"] != nil || agents["quiet"] != nil {
		t.Fatal("only agents with records are listed")
	}
}
