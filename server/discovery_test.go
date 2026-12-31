package main

import (
	"context"
	"os"
	"testing"
	"time"
)

func TestDiscoverGatewayAddresses(t *testing.T) {
	old := registry.Load()
	t.Cleanup(func() { registry.Store(old) })
	l := fakeLister{
		"gateways": {obj(`{"metadata":{"name":"north","namespace":"orchard"},"spec":{"gatewayClassName":"enterprise-agentgateway","listeners":[{"port":52391,"name":"tools","hostname":"tools.example"}]},"status":{"addresses":[{"value":"192.0.2.18"}]}}`),
			obj(`{"metadata":{"name":"south","namespace":"orchard"},"spec":{"gatewayClassName":"agentgateway","listeners":[{"port":9193,"name":"web"}]},"status":{"addresses":[{"value":"south.example"}]}}`),
			obj(`{"metadata":{"name":"other","namespace":"orchard"},"spec":{"gatewayClassName":"unrelated","listeners":[{"port":9193,"hostname":"other.example"}]}}`)},
		"nodes": {obj(`{"metadata":{"name":"worker"},"status":{"addresses":[{"address":"10.1.0.4"}]}}`)},
		"services": {obj(`{"metadata":{"name":"pear","namespace":"orchard","labels":{"gateway.networking.k8s.io/gateway-name":"north"}},"spec":{"type":"LoadBalancer","clusterIP":"10.0.3.2","ports":[{"name":"tools","port":443,"nodePort":32557,"targetPort":52391}]},"status":{"loadBalancer":{"ingress":[{"ip":"203.0.113.8"},{"hostname":"edge.example"}]}}}`),
			obj(`{"metadata":{"name":"south","namespace":"orchard"},"spec":{"type":"ExternalName","externalName":"relay.example","ports":[{"port":9193}]}}`)},
		"endpointslices": {obj(`{"metadata":{"name":"ends","namespace":"orchard","labels":{"kubernetes.io/service-name":"pear"}},"ports":[{"name":"tools","port":52391}],"endpoints":[{"addresses":["10.9.6.1","2001:db8::7"]}]}`)},
	}
	r := buildRegistry(nil)
	r.cluster(l, nil)
	r.resolve(context.Background(), func(_ context.Context, h string) ([]string, error) {
		if h == "edge.example" {
			return []string{"192.0.2.1"}, nil
		}
		return nil, nil
	})
	registry.Store(r)
	for _, h := range []string{"pear:443", "pear.orchard:443", "pear.orchard.svc.corp.example:443", "10.0.3.2:443", "203.0.113.8:443", "edge.example.:443", "192.0.2.1:443", "10.1.0.4:32557", "10.9.6.1:52391", "[2001:db8::7]:52391", "192.0.2.18:52391", "TOOLS.EXAMPLE:52391", "relay.example:9193", "south.example:9193"} {
		if !isGateway(h) || bypassKind(h, "/mcp", nil) != "" {
			t.Errorf("missed %s", h)
		}
	}
	for _, h := range []string{"other.example:9193", "agentgateway-imposter.example", "10.0.3.2:52391", "10.9.6.1:443", "10.1.0.4:443", "203.0.113.8:444"} {
		if isGateway(h) || bypassKind(h, "/v1/messages", nil) != FlowLLM {
			t.Errorf("wrongly trusted %s", h)
		}
	}
	if len(r.evidence) == 0 || gatewayOf(map[string]string{"gateway": "orchard/south"}) != "orchard/south" {
		t.Fatal("missing evidence or gateway ownership")
	}
}
func TestDiscoveryEmptyAndStandalone(t *testing.T) {
	old := registry.Load()
	t.Cleanup(func() { registry.Store(old) })
	r := buildRegistry(nil)
	r.cluster(fakeLister{}, nil)
	registry.Store(r)
	if isGateway("agentgateway") || bypassKind("unrelated", "/health", nil) != "" {
		t.Fatal("empty cluster created traffic")
	}
	e, _ := egressEvent(time.Now(), egressLine("192.0.2.12:57439", "/mcp"))
	if e.Bypass != FlowMCP {
		t.Fatal("direct MCP call missed")
	}
	r = buildRegistry([]GatewayState{{ExternalGateway: ExternalGateway{Name: "pale", TrafficURL: "https://weird-gate.example:34271"}, Summary: &AGWSummary{Listeners: []AGWListener{{Name: "custom", Port: "57439"}}}}})
	r.resolve(context.Background(), func(context.Context, string) ([]string, error) { return []string{"192.0.2.12"}, nil })
	registry.Store(r)
	idx := buildPolicies(fakeLister{})
	events := []Event{e}
	idx.annotate(events)
	if events[0].Bypass != "" || !isGateway("weird-gate.example:57439") {
		t.Fatal("stale bypass after discovery")
	}
	rows := bypassRows(nil, []map[string]string{
		{"server.address": "weird-gate.example", "server.port": "57439", "url.path": "/mcp"},
		{"server.address": "alias.example", "network.peer.address": "192.0.2.12", "server.port": "57439", "url.path": "/mcp"},
		{"server.address": "weird-gate.example", "server.port": "57440", "url.path": "/mcp"}}, nil, nil)
	if len(rows) != 1 || rows[0].Host != "weird-gate.example:57440" {
		t.Fatalf("span ports: %+v", rows)
	}
	e, _ = egressEvent(time.Now(), egressLine("api.public.example:447", "/products"))
	if e.Bypass != "external" {
		t.Error("external request missed")
	}
}

func TestMountedStandalone(t *testing.T) {
	path := t.TempDir() + "/listeners.yaml"
	if err := os.WriteFile(path, []byte("binds:\n- port: 37691\n  listeners:\n  - name: tools\n    hostname: other.example\nllm:\n  port: 37934\n"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("STANDALONE_CONFIG", path)
	t.Setenv("STANDALONE_TRAFFIC_URL", "https://relay.example:41392")
	g := mountedGateway()
	if g == nil || g.Error != "" {
		t.Fatal("cannot read standalone configuration")
	}
	r := buildRegistry([]GatewayState{*g})
	for _, key := range []string{"relay.example:41392", "relay.example:37934", "relay.example:37691", "other.example:37691"} {
		if !r.endpoints[key] {
			t.Errorf("missing %s", key)
		}
	}
}

func TestTelemetryDiscovery(t *testing.T) {
	const key = "AFUI_TEST_SOURCE_URL"
	l := fakeLister{"services": {obj(`{"metadata":{"name":"events","namespace":"observations","labels":{"app":"loki"}},"spec":{"ports":[{"name":"http-query","port":21874},{"name":"grpc","port":23776}]}}`)}}
	if got := telemetryURL(l, key, "loki"); got != "http://events.observations.svc:21874" {
		t.Fatal(got)
	}
	l["services"] = append(l["services"], l["services"][0])
	if telemetryURL(l, key, "loki") != "" {
		t.Fatal("ambiguous service")
	}
	t.Setenv(key, "https://override.example")
	if telemetryURL(l, key, "loki") != "https://override.example" {
		t.Fatal("override ignored")
	}
}

func TestBypassDeliveryAndInternalEgress(t *testing.T) {
	old := registry.Load()
	t.Cleanup(func() { registry.Store(old) })
	r := buildRegistry(nil)
	r.cluster(fakeLister{"services": {obj(`{"metadata":{"name":"probe","namespace":"orchard"},"spec":{"clusterIP":"10.97.4.2"}}`)}}, nil)
	registry.Store(r)
	for _, tc := range []struct{ host, endpoint, path, verdict, want string }{
		{"probe.orchard.svc.corp", "10.97.4.2:80", "/", VerdictAllow, ""},
		{"public.example", "203.0.113.8:443", "/info", VerdictAllow, "external"},
		{"public.example", "203.0.113.8:443", "/mcp", VerdictBlock, ""},
		{"probe.orchard.svc.corp", "10.97.4.2:7791", "/mcp", VerdictAllow, FlowMCP},
	} {
		e := Event{Target: tc.host, Endpoint: tc.endpoint, RequestPath: tc.path, Verdict: tc.verdict}
		e.classify(nil)
		if e.Bypass != tc.want {
			t.Errorf("%s %s got %q", tc.host, tc.path, e.Bypass)
		}
	}
}

func TestKnownPeerAndBlockedConnectionsDoNotResurfaceAsBypasses(t *testing.T) {
	old := registry.Load()
	t.Cleanup(func() { registry.Store(old) })
	setRegistry([]GatewayState{{ExternalGateway: ExternalGateway{Name: "x", TrafficURL: "https://192.0.2.9:49281"}}})
	e, ok := egressEvent(time.Now(), map[string]string{"ate.actor.name": "session", "http.host": "unlisted.example", "network.peer.address": "192.0.2.9", "server.port": "49281", "http.path": "/mcp", "trace.id": "first"})
	if !ok || e.Bypass != "" || e.External {
		t.Fatal("missed gateway peer")
	}
	block := e
	block.Verdict = VerdictBlock
	block.TraceID = "second"
	block.Endpoint = "192.0.2.30:49281"
	rows := bypassRows([]Event{e, block}, []map[string]string{
		{"TraceId": "first", "server.address": "unlisted.example", "url.path": "/mcp"},
		{"TraceId": "second", "server.address": "unlisted.example", "url.path": "/mcp"},
		{"TraceId": "first", "server.address": "unlisted.example", "server.port": "49282", "url.path": "/mcp"},
	}, nil, nil)
	if len(rows) != 1 || rows[0].Host != "unlisted.example:49282" || rows[0].Count != 1 {
		t.Fatal("unexpected direct calls")
	}
}
