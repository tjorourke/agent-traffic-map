package main

// What the cluster's own Gateway API objects say about a route: which gateway it
// is on, what it serves and where it is addressed. Route names are free text, so
// a prefix in one is only a fallback for a record nothing else describes.

import (
	"net/url"
	"slices"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// agentgatewayClass says whether a GatewayClass name is served by agentgateway:
// one of the names it installs itself, or a class whose controller is agentgateway.
func agentgatewayClass(l Lister) func(string) bool {
	mine := map[string]bool{"agentgateway": true, "enterprise-agentgateway": true}
	for _, c := range l.List("gatewayclasses") {
		if strings.Contains(strings.ToLower(str(c.Object, "spec", "controllerName")), "agentgateway") {
			mine[c.GetName()] = true
		}
	}
	return func(name string) bool { return mine[name] }
}

// clusterRoute is one HTTPRoute attached to an in-cluster agentgateway.
type clusterRoute struct {
	id       string
	kind     string   // llm | mcp | a2a | "" when its backends do not say
	gateways []string // namespace/name of each agentgateway it is attached to
	hosts    []string
	paths    []string
}

func clusterRoutes(l Lister) []clusterRoute {
	class, gateways := agentgatewayClass(l), map[string]bool{}
	for _, g := range l.List("gateways") {
		if class(str(g.Object, "spec", "gatewayClassName")) {
			gateways[g.GetNamespace()+"/"+g.GetName()] = true
		}
	}
	backends := map[string]string{}
	for _, b := range l.List("backends") {
		kind := ""
		if spec := asMap(b.Object["spec"]); spec["ai"] != nil {
			kind = FlowLLM
		} else if spec["mcp"] != nil {
			kind = FlowMCP
		}
		backends[b.GetNamespace()+"/"+b.GetName()] = kind
	}
	services := map[string]*unstructured.Unstructured{}
	for _, s := range l.List("services") {
		services[s.GetNamespace()+"/"+s.GetName()] = s
	}
	out := []clusterRoute{}
	for _, r := range l.List("httproutes") {
		x := clusterRoute{id: routeID(r.GetName()), hosts: stringList(asMap(r.Object["spec"])["hostnames"])}
		for _, p := range items(r.Object, "spec", "parentRefs") {
			id := orDefault(str(p, "namespace"), r.GetNamespace()) + "/" + str(p, "name")
			if gateways[id] && orDefault(str(p, "kind"), "Gateway") == "Gateway" && !slices.Contains(x.gateways, id) {
				x.gateways = append(x.gateways, id)
			}
		}
		if len(x.gateways) == 0 {
			continue
		}
		kinds := map[string]bool{}
		for _, rule := range items(r.Object, "spec", "rules") {
			for _, m := range items(rule, "matches") {
				if p := str(m, "path", "value"); p != "" {
					x.paths = append(x.paths, p)
				}
			}
			for _, b := range items(rule, "backendRefs") {
				key := orDefault(str(b, "namespace"), r.GetNamespace()) + "/" + str(b, "name")
				if orDefault(str(b, "kind"), "Service") != "Service" {
					kinds[backends[key]] = true
				} else if s := services[key]; s != nil {
					for _, p := range items(s.Object, "spec", "ports") {
						if strings.HasSuffix(str(p, "appProtocol"), "/a2a") {
							kinds[FlowA2A] = true
						}
					}
				}
			}
		}
		// A route that serves two kinds is left to what each record says.
		if len(kinds) == 1 {
			for k := range kinds {
				x.kind = k
			}
		}
		out = append(out, x)
	}
	return out
}

func hostMatches(pattern, host string) bool {
	pattern = canonical(pattern)
	if suffix, ok := strings.CutPrefix(pattern, "*"); ok {
		return strings.HasSuffix(host, suffix) && host != suffix
	}
	return pattern == host
}

// routeAt is the in-cluster route a URL is served by: on the gateway the address
// belongs to, with a matching hostname and the longest matching path.
func (r *gatewayRegistry) routeAt(u *url.URL) (clusterRoute, bool) {
	gw, host := r.byEndpoint[urlAddress(u)], canonical(u.Hostname())
	path := "/" + strings.Trim(u.Path, "/")
	best, score := clusterRoute{}, -1
	for _, x := range r.routes {
		if !slices.Contains(x.gateways, gw) {
			continue
		}
		named := 0
		if len(x.hosts) > 0 {
			if !slices.ContainsFunc(x.hosts, func(h string) bool { return hostMatches(h, host) }) {
				continue
			}
			named = 1
		}
		paths := x.paths
		if len(paths) == 0 {
			paths = []string{"/"}
		}
		for _, p := range paths {
			p = "/" + strings.Trim(p, "/")
			if p != "/" && path != p && !strings.HasPrefix(path, p+"/") {
				continue
			}
			if n := len(p)*2 + named; n > score {
				best, score = x, n
			}
		}
	}
	return best, score >= 0
}

// kindOfRoute is what a route serves: from its backends, else from its name.
func kindOfRoute(route string) string {
	if k := currentRegistry().routeKind[route]; k != "" {
		return k
	}
	switch {
	case strings.HasPrefix(route, "mcp-"):
		return FlowMCP
	case strings.HasPrefix(route, "llm-"):
		return FlowLLM
	case strings.HasSuffix(route, "-a2a"):
		return FlowA2A
	}
	return ""
}

// recordFlow is what a gateway record carried. The record's own protocol decides;
// one refused before a protocol was known is told by its route.
func recordFlow(f map[string]string) string {
	switch p := f["protocol"]; p {
	case FlowMCP, FlowLLM, FlowA2A:
		return p
	}
	return kindOfRoute(routeID(f["route"]))
}

// standaloneServer finds the route of a standalone gateway that a RemoteMCPServer
// is served by. The gateway's summary lists route names and no paths, so a name is
// matched, and a gateway with one MCP route has only one it can be.
func standaloneServer(gateway string, names ...string) string {
	ids := []string{}
	for _, r := range standaloneRoutes() {
		if r.Gateway == gateway && r.Kind == FlowMCP && !slices.Contains(ids, r.ID) {
			ids = append(ids, r.ID)
		}
	}
	for _, n := range names {
		if n != "" && slices.Contains(ids, n) {
			return n
		}
	}
	if len(ids) == 1 {
		return ids[0]
	}
	return ""
}

// limitedBy and guardedBy say why the gateway refused a call, from the reason it
// recorded. A policy's or a tool's name says nothing about it.
func limitedBy(e Event) bool {
	return slices.ContainsFunc([]string{"blocked: RateLimit", "blocked: budget spent", "blocked: Budget"}, func(s string) bool { return strings.Contains(e.Detail, s) }) ||
		slices.Contains([]string{"RateLimit", "Budget", "BudgetExceeded"}, e.Policy)
}

func guardedBy(e Event) bool {
	return e.Guardrail == "reject" || e.Policy == "Guardrail" || strings.Contains(e.Detail, "blocked: Guardrail")
}
