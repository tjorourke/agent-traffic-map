package main

// The gateway the cluster's traffic goes through when it runs outside the
// cluster: a standalone agentgateway registered in the external-gateways
// ConfigMap. It has no Gateway API objects, so its listeners, routes and policies
// are read from its admin summary, and its endpoints from the registry entry.

import (
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"sync"

	"slices"
	"sort"
	"strings"
	"sync/atomic"
)

// toolNames returns the tool names an authorisation rule allows by name.
func toolNames(rule string) []string {
	var out []string
	for _, m := range toolRule.FindAllStringSubmatch(rule, -1) {
		for _, q := range quoted.FindAllStringSubmatch(m[1], -1) {
			out = append(out, q[1]+q[2])
		}
	}
	return out
}

// gatewayRegistry is what the registered gateways say about themselves.
type gatewayRegistry struct {
	evidence               []Evidence
	internal, clusterNames map[string]bool
	list                   []GatewayState
	endpoints              map[string]bool // host:port of every listener of a registered gateway
	hosts                  map[string]bool // those hosts, for a record that names no port
	listeners              map[string]bool // listener names that carry the cluster's traffic
	keys                   map[string]bool // API key names the cluster's model calls arrive with
	// Which gateway a record belongs to. A name that two gateways share is left
	// out (it maps to ""), because it cannot tell them apart.
	byListener map[string]string
	byService  map[string]string
	byEndpoint map[string]string
	byName     map[string]*GatewayState
	routes     []clusterRoute      // the in-cluster gateways' HTTPRoutes
	routeKind  map[string]string   // route id -> llm, mcp or a2a; "" when two routes disagree
	candidates map[string][]string // an HTTPRoute hostname -> the gateways it is served by
}

var registry atomic.Pointer[gatewayRegistry]

func setRegistry(list []GatewayState) { registry.Store(buildRegistry(list)) }
func buildRegistry(list []GatewayState) *gatewayRegistry {
	r := &gatewayRegistry{list: list, internal: map[string]bool{}, clusterNames: map[string]bool{}, endpoints: map[string]bool{}, hosts: map[string]bool{}, listeners: map[string]bool{}, keys: map[string]bool{},
		byListener: map[string]string{}, byService: map[string]string{}, byEndpoint: map[string]string{}, byName: map[string]*GatewayState{},
		routeKind: map[string]string{}, candidates: map[string][]string{}}
	for i, g := range list {
		r.byName[g.Name] = &list[i]
		r.standalone(g)
		for _, l := range g.Listeners {
			r.listeners[l] = true
			own(r.byListener, l, g.Name)
		}
		// Every listener the gateway reports is its own, named for the cluster or not:
		// a record that arrived on one came from this gateway.
		if g.Summary != nil {
			for _, l := range g.Summary.Listeners {
				own(r.byListener, l.Name, g.Name)
			}
		}
		for _, k := range g.Keys {
			r.keys[k] = true
		}
		own(r.byService, g.Name, g.Name)
		own(r.byService, g.ServiceName, g.Name)
	}
	for _, x := range r.standaloneRoutes() {
		if x.Kind != "" {
			own(r.routeKind, x.ID, x.Kind)
		}
	}
	return r
}

// gatewayOf names the registered gateway a record came from: by the service name
// its span carries, then the listener it arrived on, then the address it was sent
// to. It is empty when nothing in the record says, or when what it says fits more
// than one gateway.
// formerClusterName maps a log line that still names an in-cluster gateway by an
// earlier name to the gateway that now stands in that namespace, when the
// namespace has exactly one agentgateway Gateway. Neither name is hard-coded.
func (r *gatewayRegistry) formerClusterName(name string) string {
	ns, _, ok := strings.Cut(name, "/")
	if !ok || ns == "" || r.clusterNames[name] {
		return ""
	}
	found := ""
	for id := range r.clusterNames {
		if strings.HasPrefix(id, ns+"/") {
			if found != "" {
				return ""
			}
			found = id
		}
	}
	return found
}

// goneClusterNames remembers every in-cluster agentgateway Gateway seen, by
// namespace/name, so access-log lines written under a gateway that was later
// renamed or deleted still count as that cluster's gateway traffic.
var (
	goneMu    sync.Mutex
	goneNames map[string]bool
)

func goneNamesPath() string {
	return filepath.Join(env("DATA_DIR", os.TempDir()), "agent-traffic-gateway-names.json")
}

func rememberClusterGateways(current map[string]bool) {
	goneMu.Lock()
	defer goneMu.Unlock()
	if goneNames == nil {
		goneNames = map[string]bool{}
		if b, err := os.ReadFile(goneNamesPath()); err == nil {
			var list []string
			if json.Unmarshal(b, &list) == nil {
				for _, n := range list {
					goneNames[n] = true
				}
			}
		}
	}
	changed := false
	for n := range current {
		if !goneNames[n] {
			goneNames[n] = true
			changed = true
		}
	}
	if changed {
		list := make([]string, 0, len(goneNames))
		for n := range goneNames {
			list = append(list, n)
		}
		sort.Strings(list)
		if b, err := json.Marshal(list); err == nil {
			_ = os.WriteFile(goneNamesPath(), b, 0o600)
		}
	}
}

// historicalClusterGateway says a record names an in-cluster gateway that is no
// longer there, under its current or an earlier name.
func (r *gatewayRegistry) historicalClusterGateway(name string) bool {
	ns, _, ok := strings.Cut(name, "/")
	if !ok || ns == "" || r.clusterNames[name] {
		return false
	}
	goneMu.Lock()
	defer goneMu.Unlock()
	if goneNames[name] {
		return true
	}
	// An earlier name in a namespace that had an in-cluster gateway.
	for n := range goneNames {
		if strings.HasPrefix(n, ns+"/") {
			return true
		}
	}
	return false
}

func gatewayOf(f map[string]string) string {
	r := currentRegistry()
	if r.clusterNames[f["gateway"]] {
		return f["gateway"]
	}
	if n := r.formerClusterName(f["gateway"]); n != "" {
		return n
	}
	if n := r.byService[f["ServiceName"]]; n != "" {
		return n
	}
	if n := r.byListener[f["listener"]]; n != "" {
		return n
	}
	return r.byEndpoint[address(f["server.address"], f["server.port"])]
}

func currentRegistry() *gatewayRegistry {
	if r := registry.Load(); r != nil {
		return r
	}
	return &gatewayRegistry{}
}

// A missing port can match a known host. An explicit port must match exactly.
func isGateway(host string) bool {
	r := currentRegistry()
	h, p, err := net.SplitHostPort(host)
	if err != nil {
		h = host
	}
	h = canonical(h)
	if short, _, ok := strings.Cut(h, ".svc."); ok && r.hosts[short+".svc"] {
		h = short + ".svc"
	}
	if p == "" {
		return r.hosts[h]
	}
	return r.endpoints[address(h, p)]
}

// clusterTraffic says whether a record from a registered gateway is the
// cluster's: a model call made with an Agent Substrate actor token, on whichever
// listener it arrived; otherwise one on a listener named for the cluster and, for
// a model call, with one of its keys. A model call refused for its key or its
// token names neither, so it counts when it was addressed the way the cluster
// addresses the gateway.
func clusterTraffic(f map[string]string) bool {
	r := currentRegistry()
	if r.clusterNames[f["gateway"]] {
		return f["route"] != ""
	}
	if len(r.list) == 0 || f["gateway"] == "" || f["route"] == "" {
		return false
	}
	llm := recordFlow(f) == FlowLLM
	// An actor token is only issued to a sandbox in the cluster, so the listener's
	// name does not have to be known: the model listener can be renamed or moved.
	if _, sess, _ := splitSubject(f["jwt.sub"]); llm && (sess != "" || actorAgent(f) != "") {
		return true
	}
	listeners, keys := r.listeners, r.keys
	if g := r.byName[gatewayOf(f)]; g != nil && len(r.list) > 1 {
		// More than one gateway: the record is held to the lists of the one it came from.
		listeners, keys = map[string]bool{}, map[string]bool{}
		for _, l := range g.Listeners {
			listeners[l] = true
		}
		for _, k := range g.Keys {
			keys[k] = true
		}
	}
	if len(listeners) > 0 && !listeners[f["listener"]] {
		return false
	}
	if len(keys) == 0 || !llm {
		return true
	}
	if k := f["agentgateway.keyName"]; k != "" {
		return keys[k]
	}
	return (f["reason"] == "APIKeyAuth" || f["reason"] == "JwtAuth") && r.hosts[strings.ToLower(bareHost(f["server.address"]))]
}

// routeID is a route's short name, safe to use as an id: "internal/llm:request"
// is "llm-request", "default/mcp-web" is "mcp-web".
func routeID(route string) string { return strings.ReplaceAll(last(route), ":", "-") }

// The policy kinds a standalone gateway reports, and what each one is.
var standaloneKinds = map[string]string{
	"apiKey": "API key", "jwtAuth": "JWT", "authorization": "Authorisation", "mcpAuthorization": "Tool authorisation",
	"localRateLimit": "Rate limit", "remoteRateLimit": "Rate limit", "enterpriseBudget": "Budget", "promptGuard": "Prompt guard",
}

// gatewayRoute is one route of a registered gateway that the cluster uses.
type gatewayRoute struct {
	ID       string
	Gateway  string
	Listener string
	Port     string
	Kind     string   // llm | mcp | a2a | ""
	Policies []string // policy kinds, as the gateway names them
	ToolRule bool
	Tools    []string
	Models   int
}

// standaloneRoutes lists the routes of the registered gateways on the listeners
// that carry the cluster's traffic.
func standaloneRoutes() []gatewayRoute { return currentRegistry().standaloneRoutes() }

func (r *gatewayRegistry) standaloneRoutes() []gatewayRoute {
	out := []gatewayRoute{}
	for _, g := range r.list {
		if g.Summary == nil {
			continue
		}
		backends := map[string]AGWBackend{}
		guard, models := false, 0
		for _, b := range g.Summary.Backends {
			backends[b.Name] = b
			if b.Kind == "ai" {
				guard = guard || slices.Contains(b.Policies, "promptGuard")
				if strings.HasPrefix(b.Name, "llm:model:") {
					models++
				}
			}
		}
		var wide []string // policies set on the whole gateway
		for _, p := range g.Summary.Policies {
			if strings.HasPrefix(p.Target, "gateway ") || p.Target == "gateway" {
				wide = append(wide, p.Kinds...)
			}
		}
		for _, l := range g.Summary.Listeners {
			// The gateway's own list of listeners, so one gateway's names do not let
			// another's listener of the same name through.
			if len(g.Listeners) > 0 && !slices.Contains(g.Listeners, l.Name) {
				continue
			}
			for _, rt := range l.Routes {
				x := gatewayRoute{ID: routeID(rt.Name), Gateway: g.Name, Listener: l.Name, Port: l.Port, ToolRule: rt.ToolRule, Tools: rt.Tools}
				for _, name := range rt.Backends {
					switch backends[strings.TrimPrefix(name, "/")].Kind {
					case "mcp":
						x.Kind = FlowMCP
					case "ai", "llmRouter":
						x.Kind = FlowLLM
					}
				}
				if x.Kind == "" && slices.Contains(rt.Policies, "a2a") {
					x.Kind = FlowA2A
				}
				kinds := slices.Clone(rt.Policies)
				if x.Kind == FlowLLM {
					x.Models = models
					if guard {
						kinds = append(kinds, "promptGuard")
					}
					if slices.Contains(wide, "enterpriseBudget") {
						kinds = append(kinds, "enterpriseBudget")
					}
				}
				for _, k := range kinds {
					if standaloneKinds[k] != "" && !slices.Contains(x.Policies, k) {
						x.Policies = append(x.Policies, k)
					}
				}
				sort.Strings(x.Policies)
				out = append(out, x)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}
