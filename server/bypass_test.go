package main

import (
	"testing"
	"time"
)

func TestBypassKind(t *testing.T) {
	withCluster(t)
	known := map[string]string{"web-mcp.orchard.svc.cluster.local": FlowMCP, "router.example.internal": ""}
	for _, c := range []struct{ host, path, want string }{
		{"router.example.internal", "/v1/chat/completions", FlowLLM},
		{"router.example.internal", "/mcp", FlowMCP},
		{"router.example.internal", "/health", ""},
		{"models.example:443", "", ""},
		{"runtime.example", "/model/x/invoke", FlowLLM},
		{"notprovider.example.example.net", "/", ""},
		{"web-mcp.orchard.svc.cluster.local:8093", "/", FlowMCP},
		{"orchard-router.orchard.svc.cluster.local", "/v1/chat/completions", ""},
		{"orchard-router.orchard.svc.cluster.local:8081", "/mcp/web/", ""},
		{"controller.orchard.svc.cluster.local", "/orchard.runtime.v1.TaskStoreService/GetTask", ""},
		{"controller.orchard.svc.cluster.local", "/mcp", FlowMCP},
		{"api.bank.example.com", "/v1/messages-archive", ""},
	} {
		if got := bypassKind(c.host, c.path, known); got != c.want {
			t.Errorf("%s%s: got %q, want %q", c.host, c.path, got, c.want)
		}
	}
}

func TestBypassRows(t *testing.T) {
	ts, f := access(t, lineDirect)
	e, _ := egressEvent(ts, f)
	if e.Bypass != FlowLLM {
		t.Fatalf("a direct model call is not marked: %+v", e)
	}
	e.Actor, e.TraceID = "blog", "t1"
	blocked := e
	blocked.Verdict, blocked.Ts = VerdictBlock, ts.Add(time.Second)
	if _, g := access(t, lineCred); g != nil {
		if c, _ := egressEvent(ts, g); c.Bypass != "" {
			t.Fatal("a refused call to agentgateway is not a bypass")
		}
	}
	spans := []map[string]string{
		{"TraceId": "t1", "ServiceName": "blog", "server.address": "router.example.internal", "url.path": "/v1/chat/completions", "ts": "1"}, // the same call
		{"TraceId": "t2", "ServiceName": "blog", "url.full": "https://provider.example/v1/responses?key=x", "ts": "2"},
		{"TraceId": "t3", "ServiceName": "blog", "server.address": "orchard-router.orchard", "ts": "3"},
	}
	rows := bypassRows([]Event{e, e, blocked}, spans, nil, nil)
	if len(rows) != 2 || rows[0].Egress != "allowed" || rows[0].Count != 2 || rows[1].Egress != "unseen" || rows[1].Host != "provider.example:443" {
		t.Fatalf("rows: %+v", rows)
	}
}
