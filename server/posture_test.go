package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func postureObj(ns, name string, body map[string]any) *unstructured.Unstructured {
	body["metadata"] = map[string]any{"namespace": ns, "name": name}
	return &unstructured.Unstructured{Object: body}
}

func TestPostureNamesWhatAnAgentHoldsAndNoSecretNames(t *testing.T) {
	withCluster(t)
	l := fakeLister{
		"agents":         {postureObj("a", "bot", map[string]any{"spec": map[string]any{"template": map[string]any{"ref": map[string]any{"name": "t"}}}})},
		"agenttemplates": {postureObj("a", "t", map[string]any{"spec": map[string]any{"modelConfig": map[string]any{"name": "m"}}})},
		"modelconfigs": {postureObj("a", "m", map[string]any{"spec": map[string]any{"apiKeySecret": "hidden-name", "apiKeySecretKey": "OPENAI_API_KEY",
			"openAI": map[string]any{"baseUrl": "http://orchard-router/v1"}}})},
		"pods": {postureObj("orchard", "x-mcp-1", map[string]any{"spec": map[string]any{"containers": []any{map[string]any{"env": []any{
			map[string]any{"name": "GITHUB_TOKEN", "valueFrom": map[string]any{"secretKeyRef": map[string]any{"name": "hidden-name", "key": "k"}}},
			map[string]any{"name": "DB_PASSWORD", "value": "hidden-value"},
			map[string]any{"name": "LOG_LEVEL", "value": "info"},
		}}}}})},
	}
	p := (&Builder{Lister: l, Store: NewStore()}).posture()
	if len(p.Exposures) != 3 {
		t.Fatalf("want 3 exposures, got %+v", p.Exposures)
	}
	first := p.Exposures[0]
	if first.Name != "bot" || first.Via != "env OPENAI_API_KEY" || !first.GatewayOnly {
		t.Fatalf("agent exposure: %+v", first)
	}
	b, _ := json.Marshal(p)
	if strings.Contains(string(b), "hidden") {
		t.Fatalf("a secret name or value left the server: %s", b)
	}
}

func TestReadableClaimsNameACaller(t *testing.T) {
	withCluster(t)
	const sub = "203d0a56-d637-4586-a2ca-8a0ec4117ce7"
	for want, f := range map[string]map[string]string{
		"OIDC client (c4117ce7)": {},
		"sam":                    {"jwt.preferred_username": "sam", "jwt.azp": "ui"},
		"ui":                     {"jwt.azp": "ui"},
	} {
		f["gateway"], f["span.id"], f["protocol"], f["route"], f["jwt.sub"] = proxyGateway, "1", "mcp", "x/mcp-a", sub
		e, ok := proxyEvent(time.Now(), f, "loki")
		if !ok || e.Actor != want || e.Auth != "JWT" {
			t.Fatalf("want %q, got %q auth %q", want, e.Actor, e.Auth)
		}
	}
}

// agentgateway gives rate limits and spent budgets the same reason.
func TestRateLimitIsABlock(t *testing.T) {
	if v := verdictFor(map[string]string{"reason": "RateLimit", "http.status": "429"}); v != VerdictBlock {
		t.Fatalf("got %v", v)
	}
}
