package main

import (
	"context"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/dynamic/fake"
)

func clusterAgent(name, uid string) *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "api.kagent.dev/v1alpha3", "kind": "Agent",
		"metadata": map[string]any{"name": name, "namespace": "kagent", "uid": uid},
		"status": map[string]any{"conditions": []any{
			map[string]any{"type": "Accepted", "status": "True"},
			map[string]any{"type": "Ready", "status": "True"},
		}},
	}}
}

func TestClusterInventoryWithoutTraffic(t *testing.T) {
	a, b := "https://idp-solobot-a.ate-system.svc", "https://idp-solobot-b.ate-system.svc"
	local := clusterAgent("factory-analyst", "uid-a")
	v := buildV5(v5Input{
		now: time.Now(), window: time.Hour,
		lister: fakeLister{"agents": {local}},
		agents: []Agent{{Name: "factory-analyst", Namespace: "kagent"}},
		clusters: clusterSnapshot{LocalIssuer: a, Remote: []clusterInventory{{
			Name: "second", Issuer: b,
			Data: map[string][]*unstructured.Unstructured{"agents": {
				clusterAgent("factory-analyst", "uid-b"), clusterAgent("cluster-b-inspector", "uid-inspector"),
			}},
		}}},
	})
	want := map[string]string{"factory-analyst": a, "factory-analyst@idp-solobot-b": b, "cluster-b-inspector@idp-solobot-b": b}
	for _, x := range v.Agents {
		if issuer, ok := want[x.ID]; ok {
			if x.Issuer != issuer || x.Instance != shortInstance(issuer) {
				t.Errorf("%s: issuer %q, instance %q", x.ID, x.Issuer, x.Instance)
			}
			delete(want, x.ID)
		}
	}
	if len(want) != 0 {
		t.Errorf("missing agents: %v", want)
	}
}

func TestClusterHistoryRestoresIssuersWithoutDuplicatingCalls(t *testing.T) {
	now := time.Now().UTC()
	a, b := "https://idp-solobot-a.ate-system.svc", "https://idp-solobot-b.ate-system.svc"
	call := func(id, name, uid, issuer string) Event {
		return Event{ID: id, TraceID: "trace-" + id, Ts: now.Add(-time.Minute), Actor: name, Agent: name,
			AgentID: "kagent/" + name, AgentUID: uid, AgentSource: agentIDPlugin, Auth: "JWT", Session: "session-" + id, Issuer: issuer,
			FlowType: FlowLLM, Target: "llm-request", Model: "model", Hop: "agent>gateway>llm", Verdict: VerdictAllow}
	}
	h1 := call("one", "factory-analyst", "uid-a", a)
	h2 := call("two", "factory-analyst", "uid-b", b)
	h3 := call("three", "cluster-b-inspector", "uid-inspector", b)
	stored := h1
	stored.Issuer = ""
	events := []Event{stored}
	in := v5Input{
		now: now, window: 7 * 24 * time.Hour,
		lister: fakeLister{"agents": {clusterAgent("factory-analyst", "uid-a")}},
		agents: []Agent{{Name: "factory-analyst", Namespace: "kagent"}},
		events: events,
		clusters: clusterSnapshot{LocalIssuer: a, IssuerCalls: []Event{h1, h2, h3}, Remote: []clusterInventory{{
			Name: "second", Issuer: b,
			Data: map[string][]*unstructured.Unstructured{"agents": {
				clusterAgent("factory-analyst", "uid-b"), clusterAgent("cluster-b-inspector", "uid-inspector"),
			}},
		}}},
	}
	if got := withClusters(in); len(got.events) != 3 || got.events[0].Issuer == "" {
		t.Fatalf("restored events: %+v", got.events)
	}
	v := buildV5(in)
	calls := map[string]int{}
	for _, r := range v.Routes {
		calls[r.Agent] += r.Calls
	}
	for _, id := range []string{"factory-analyst", "factory-analyst@idp-solobot-b", "cluster-b-inspector@idp-solobot-b"} {
		if calls[id] != 1 {
			t.Errorf("%s: %d calls, want 1; all calls %v", id, calls[id], calls)
		}
	}
	for _, x := range v.Agents {
		if x.ID == "factory-analyst" && x.Identity != nil && x.Identity.GatewayUID != "uid-a" {
			t.Errorf("local identity polluted: %+v", x.Identity)
		}
	}
	if events[0].Issuer != "" || events[0].Actor != "factory-analyst" {
		t.Error("stored events were changed")
	}
}

func TestReadClusterIssuer(t *testing.T) {
	cm := func(ns, name, key, value string) *unstructured.Unstructured {
		return &unstructured.Unstructured{Object: map[string]any{
			"apiVersion": "v1", "kind": "ConfigMap",
			"metadata": map[string]any{"name": name, "namespace": ns},
			"data":     map[string]any{key: value},
		}}
	}
	fallback := cm("kagent", "kagent-controller", "controller.yaml", "substrate:\n  actorJwtIssuer: https://fallback.example/\n")
	primary := cm("ate-system", "ate-api-server-envvars", "ATE_API_ACTOR_JWT_ISSUER", "https://primary.example/")
	for _, tc := range []struct {
		objects []k8sruntime.Object
		want    string
	}{
		{[]k8sruntime.Object{fallback}, "https://fallback.example"},
		{[]k8sruntime.Object{fallback, primary}, "https://primary.example"},
	} {
		c := fake.NewSimpleDynamicClient(k8sruntime.NewScheme(), tc.objects...)
		got, err := readClusterIssuer(context.Background(), c)
		if err != nil || got != tc.want {
			t.Errorf("issuer = %q, %v; want %q", got, err, tc.want)
		}
	}
}
