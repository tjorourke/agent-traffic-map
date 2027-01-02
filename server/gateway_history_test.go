package main

import (
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"testing"
)

func TestHistoricalGatewayDestinations(t *testing.T) {
	goneMu.Lock()
	previous := goneNames
	goneNames = map[string]bool{"removed-system/removed-gateway": true}
	goneMu.Unlock()
	defer func() { goneMu.Lock(); goneNames = previous; goneMu.Unlock() }()

	live := obj("{\"metadata\":{\"name\":\"current-gateway\",\"namespace\":\"removed-system\"},\"spec\":{\"gatewayClassName\":\"agentgateway\"}}")
	service := obj("{\"metadata\":{\"name\":\"controller-gateway\",\"namespace\":\"removed-system\"}}")
	in := v5Input{lister: fakeLister{"services": []*unstructured.Unstructured{service}}}
	old := "removed-gateway.removed-system.svc.cluster.local"
	out := V5{
		Gateways: []V5Gateway{{ID: "gw-a", Name: "standalone", Kind: "external"}},
		Routes: []V5Route{
			{To: "bypass-" + old, Bypass: true, Calls: 5},
			{To: "bypass-earlier-gateway.removed-system.svc.cluster.local", Bypass: true, Calls: 3, Denied: &V5Denied{At: "egress"}},
			{To: "bypass-tools-mcp.other.svc.cluster.local", Bypass: true, Calls: 7},
			{To: "bypass-controller-gateway.removed-system.svc.cluster.local", Bypass: true, Calls: 2},
			{To: "bypass-database.removed-system.svc.cluster.local", Bypass: true, Calls: 1},
			{To: "video-studio-mcp-route", Calls: 36},
		},
		Events: []V5Event{{To: "bypass-" + old, Title: "Gateway bypass: " + old, Item: old}},
	}
	markHistoricalGateways(in, &out)
	for i, want := range []bool{true, true, false, false, false, false} {
		if out.Routes[i].HistoricalGateway != want {
			t.Errorf("%s historical = %v, want %v", out.Routes[i].To, out.Routes[i].HistoricalGateway, want)
		}
	}
	if len(out.Gateways) != 1 || out.Gateways[0].HistoryCalls != 8 || out.Gateways[0].HistoryDenied != 3 {
		t.Errorf("gateway history: %+v", out.Gateways)
	}
	if out.Events[0].Title != "History: agentgateway" {
		t.Errorf("event title: %s", out.Events[0].Title)
	}
	goneMu.Lock()
	goneNames["removed-system/current-gateway"] = true
	goneMu.Unlock()
	in.lister = fakeLister{"gateways": []*unstructured.Unstructured{live}}
	if historicalGatewayHosts(in)("current-gateway.removed-system.svc.cluster.local") {
		t.Error("a current gateway was treated as deleted")
	}
}
