package main

import (
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
)

func TestParseFallsBackToIssuerAttribute(t *testing.T) {
	withRegistry(t, twoGateways())
	ev, ok := proxyEvent(time.Now().UTC(), map[string]string{
		"gateway":      "default/default",
		"listener":     "cli",
		"route":        "internal/llm:request",
		"http.status":  "200",
		"http.path":    "/v1/chat/completions",
		"protocol":     "llm",
		"jwt.sub":      "actor/kagent/session-01a2cd95",
		"agent":        "kagent/factory-analyst",
		"agent_source": "agentid",
		"atespace":     "kagent",
		"issuer":       "https://idp-solobot-b.ate-system.svc",
		"llm_auth":     "actorJwt",
	}, "test")
	if !ok {
		t.Fatal("expected gateway record to parse")
	}
	if ev.Issuer != "https://idp-solobot-b.ate-system.svc" {
		t.Fatalf("Issuer = %q, want https://idp-solobot-b.ate-system.svc", ev.Issuer)
	}
	if ev.AgentID != "kagent/factory-analyst" {
		t.Fatalf("AgentID = %q, want kagent/factory-analyst", ev.AgentID)
	}
}

func TestV5SeparatesSameNamedAgentsByIssuer(t *testing.T) {
	now := time.Date(2026, 12, 31, 19, 30, 0, 0, time.UTC)
	localAgent := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "api.kagent.dev/v1alpha3",
		"kind":       "Agent",
		"metadata":   map[string]any{"name": "factory-analyst", "namespace": "kagent", "uid": "uid-local-a"},
	}}
	localAgent.SetUID(types.UID("uid-local-a"))

	v := buildV5(v5Input{
		now:    now,
		window: time.Hour,
		lister: fakeLister{"agents": {localAgent}},
		agents: []Agent{{Name: "factory-analyst", Namespace: "kagent", State: "running", Running: 1}},
		events: []Event{
			{
				Ts: now.Add(-2 * time.Minute), Actor: "factory-analyst", Agent: "factory-analyst",
				AgentID: "kagent/factory-analyst", AgentUID: "uid-local-a", AgentSource: agentIDPlugin,
				Atespace: "kagent", Session: "session-a", Issuer: "https://idp-solobot-a.ate-system.svc",
				FlowType: FlowLLM, Target: "llm-request", Model: "showcase-guarded",
				Verdict: VerdictAllow, Hop: "agent>gateway>llm", Auth: "JWT",
			},
			{
				Ts: now.Add(-1 * time.Minute), Actor: "factory-analyst", Agent: "factory-analyst",
				AgentID: "kagent/factory-analyst", AgentUID: "uid-remote-b", AgentSource: agentIDPlugin,
				Atespace: "kagent", Session: "session-b", Issuer: "https://idp-solobot-b.ate-system.svc",
				FlowType: FlowLLM, Target: "llm-request", Model: "showcase-guarded",
				Verdict: VerdictAllow, Hop: "agent>gateway>llm", Auth: "JWT",
			},
			{
				Ts: now.Add(-30 * time.Second), Actor: "cluster-b-inspector", Agent: "cluster-b-inspector",
				AgentID: "kagent/cluster-b-inspector", AgentUID: "uid-inspector-b", AgentSource: agentIDPlugin,
				Atespace: "kagent", Session: "session-b2", Issuer: "https://idp-solobot-b.ate-system.svc",
				FlowType: FlowLLM, Target: "llm-request", Model: "showcase-guarded",
				Verdict: VerdictAllow, Hop: "agent>gateway>llm", Auth: "JWT",
			},
		},
	})

	byID := map[string]V5Agent{}
	for _, a := range v.Agents {
		byID[a.ID] = a
	}
	aLocal, ok := byID["factory-analyst"]
	if !ok {
		t.Fatalf("missing local factory-analyst; got %v", byID)
	}
	if aLocal.Issuer != "https://idp-solobot-a.ate-system.svc" || aLocal.Instance != "idp-solobot-a" {
		t.Fatalf("local factory-analyst issuer/instance = %q / %q", aLocal.Issuer, aLocal.Instance)
	}
	if aLocal.Identity == nil || aLocal.Identity.GatewayUID != "uid-local-a" {
		t.Fatalf("local factory-analyst identity polluted: %+v", aLocal.Identity)
	}

	aRemote, ok := byID["factory-analyst@idp-solobot-b"]
	if !ok {
		t.Fatalf("missing remote factory-analyst@idp-solobot-b; got %v", byID)
	}
	if aRemote.Name != "factory-analyst" || aRemote.Namespace != "kagent" || aRemote.Issuer != "https://idp-solobot-b.ate-system.svc" {
		t.Fatalf("remote factory-analyst fields unexpected: %+v", aRemote)
	}

	bInsp, ok := byID["cluster-b-inspector@idp-solobot-b"]
	if !ok {
		t.Fatalf("missing remote cluster-b-inspector@idp-solobot-b; got %v", byID)
	}
	if bInsp.Name != "cluster-b-inspector" || bInsp.Instance != "idp-solobot-b" {
		t.Fatalf("remote cluster-b-inspector fields unexpected: %+v", bInsp)
	}

	routeAgents := map[string]bool{}
	for _, r := range v.Routes {
		routeAgents[r.Agent] = true
	}
	for _, want := range []string{"factory-analyst", "factory-analyst@idp-solobot-b", "cluster-b-inspector@idp-solobot-b"} {
		if !routeAgents[want] {
			t.Errorf("missing route for %q; got %v", want, routeAgents)
		}
	}
}
