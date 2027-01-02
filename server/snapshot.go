package main

import (
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func str(o map[string]any, path ...string) string {
	s, _, _ := unstructured.NestedString(o, path...)
	return s
}

func num(o map[string]any, path ...string) int64 {
	n, _, _ := unstructured.NestedInt64(o, path...)
	return n
}

func items(o map[string]any, path ...string) []map[string]any {
	l, _, _ := unstructured.NestedSlice(o, path...)
	out := []map[string]any{}
	for _, x := range l {
		if m, ok := x.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

func conditionTrue(o map[string]any, t string) (string, bool) {
	for _, c := range items(o, "status", "conditions") {
		if c["type"] == t {
			s, _ := c["status"].(string)
			return s, true
		}
	}
	return "", false
}

// ---- policies ----

type policyIndex struct {
	list        []Policy
	routeTarget map[string][]string // route -> attached policy names
	byRoute     map[string]map[string]string
	hosts       map[string]string // backend host -> llm or mcp
}

var categories = []struct {
	path []string
	name string
}{
	{[]string{"traffic", "jwtAuthentication"}, "JWT"},
	{[]string{"traffic", "apiKeyAuthentication"}, "API key"},
	{[]string{"traffic", "authorization"}, "Authorisation"},
	{[]string{"traffic", "rateLimit"}, "Rate limit"},
	{[]string{"traffic", "entRateLimit"}, "Rate limit"},
	{[]string{"traffic", "entBudgetEnforcement"}, "Budget"},
	{[]string{"backend", "ai", "promptGuard"}, "Prompt guard"},
	{[]string{"backend", "mcp", "authorization"}, "Tool authorisation"},
	{[]string{"backend", "auth"}, "Credential injection"},
}

// buildPolicies resolves which policies apply to each route, via the route
// itself, its backends and its parent listener. Names and scope only.
func buildPolicies(l Lister) policyIndex {
	idx := policyIndex{list: []Policy{}, routeTarget: map[string][]string{}, byRoute: map[string]map[string]string{}, hosts: backendHosts(l)}
	targets := map[string][]Policy{} // "Kind/name" -> policies
	for _, o := range append(l.List("policies"), l.List("entpolicies")...) {
		scope := []string{}
		for _, t := range items(o.Object, "spec", "targetRefs") {
			key := str(t, "kind") + "/" + str(t, "name")
			if s := str(t, "sectionName"); s != "" {
				key += "/" + s
			}
			scope = append(scope, key)
		}
		// One resource can do several jobs, e.g. JWT and authorisation.
		for _, c := range categories {
			if _, ok, _ := unstructured.NestedFieldNoCopy(o.Object, append([]string{"spec"}, c.path...)...); !ok {
				continue
			}
			p := Policy{Name: o.GetName(), Kind: c.name, Scope: scope}
			for _, k := range scope {
				key := o.GetNamespace() + "/" + k
				targets[key] = append(targets[key], p)
			}
			idx.list = append(idx.list, p)
		}
	}
	for _, r := range l.List("httproutes") {
		keys := []string{r.GetNamespace() + "/HTTPRoute/" + r.GetName()}
		for _, pr := range items(r.Object, "spec", "parentRefs") {
			keys = append(keys, orDefault(str(pr, "namespace"), r.GetNamespace())+"/Gateway/"+str(pr, "name"))
			if s := str(pr, "sectionName"); s != "" {
				keys = append(keys, orDefault(str(pr, "namespace"), r.GetNamespace())+"/Gateway/"+str(pr, "name")+"/"+s)
			}
		}
		for _, rule := range items(r.Object, "spec", "rules") {
			for _, b := range items(rule, "backendRefs") {
				keys = append(keys, orDefault(str(b, "namespace"), r.GetNamespace())+"/"+orDefault(str(b, "kind"), "AgentgatewayBackend")+"/"+str(b, "name"))
			}
		}
		names, byCat := []string{}, map[string]string{}
		for _, k := range keys {
			for _, p := range targets[k] {
				if !slices.Contains(names, p.Name) {
					names = append(names, p.Name)
				}
				byCat[p.Kind] = p.Name
			}
		}
		sort.Strings(names)
		idx.routeTarget[r.GetName()], idx.byRoute[r.GetName()] = names, byCat
	}
	// A registered gateway outside the cluster has no policy objects. Its policies
	// are the kinds each route carries, named as the gateway names them.
	scope := map[string][]string{}
	for _, r := range standaloneRoutes() {
		if _, known := idx.byRoute[r.ID]; known {
			continue
		}
		byCat := map[string]string{}
		for _, k := range r.Policies {
			byCat[standaloneKinds[k]] = k
			scope[k] = append(scope[k], r.ID)
		}
		idx.routeTarget[r.ID], idx.byRoute[r.ID] = r.Policies, byCat
	}
	for k, routes := range scope {
		idx.list = append(idx.list, Policy{Name: k, Kind: standaloneKinds[k], Scope: routes})
	}
	sort.SliceStable(idx.list, func(i, j int) bool { return idx.list[i].Name < idx.list[j].Name })
	return idx
}

var reasonCategory = map[string][]string{
	"JwtAuth": {"JWT"}, "APIKeyAuth": {"API key"}, "Guardrail": {"Prompt guard"}, "RateLimit": {"Rate limit", "Budget"},
	"Authorization": {"Authorisation", "Tool authorisation"}, "Budget": {"Budget"}, "BudgetExceeded": {"Budget"},
}

// annotate names the policy behind a proxy event, and marks a sandbox connection
// that went straight to a server agentgateway fronts.
func (p policyIndex) annotate(events []Event) {
	for i := range events {
		e := &events[i]
		if e.Endpoint != "" {
			e.classify(p.hosts)
		} else if e.Bypass == "" && strings.HasPrefix(e.Hop, "sandbox>egress") && e.Verdict != VerdictBlock {
			e.Bypass = bypassKind(e.Target, "", p.hosts)
		}
		if !strings.HasPrefix(e.Hop, "agent>gateway") {
			continue
		}
		route := e.Target
		if e.FlowType == FlowA2A {
			route = e.Route
		}
		if e.Verdict == VerdictBlock {
			for _, c := range reasonCategory[e.Policy] {
				if n := p.byRoute[route][c]; n != "" {
					e.Policy = n
					break
				}
			}
			continue
		}
		e.Policy = strings.Join(p.routeTarget[route], ", ")
		// A route that demands an API key was reached with one.
		if e.Auth == "" && p.byRoute[route]["API key"] != "" {
			e.Auth = "API key"
		}
	}
}

// ---- pods ----

func podState(o map[string]any) string {
	switch str(o, "status", "phase") {
	case "Pending":
		for _, c := range items(o, "status", "conditions") {
			if c["type"] == "PodScheduled" && c["status"] == "True" {
				return "Initialising"
			}
		}
		return "Pending"
	case "Running":
		if s, ok := conditionTrue(o, "Ready"); ok && s == "True" {
			return "Ready"
		}
		return "Initialising"
	case "Succeeded":
		return ""
	}
	return "Failed"
}

func podRole(ns, name string, lbl map[string]string) string {
	switch {
	case lbl["ate.dev/worker-pool"] != "":
		return "worker"
	case lbl["app"] == "atelet" || lbl["app"] == "atenet-router" || lbl["app"] == "atenet-egress":
		return "substrate"
	case lbl["agent-flow-ui/role"] == "identity":
		return "identity"
	case lbl["gateway.networking.k8s.io/gateway-name"] != "":
		return "gateway"
	case strings.Contains(name, "-mcp-") || lbl["agent-flow-ui/role"] == "mcp":
		// By name in any namespace, or by the label a namespace's own servers carry.
		return "mcp"
	case strings.HasPrefix(lbl["app.kubernetes.io/name"], "kagent"):
		return "kagent"
	}
	return ""
}

// ---- snapshot ----

type Builder struct {
	CH       *ClickHouse
	Lister   Lister
	Store    *Store
	Dash     *Dash
	Prom     *Prom
	Scope    Scope
	Clusters *clusterCollector
	ext      externalCache
}

func resource(w dashWorker, name string) (int64, int64, bool) {
	for _, r := range w.Resources {
		if r.Name == name {
			c, e1 := strconv.ParseInt(r.Capacity, 10, 64)
			a, e2 := strconv.ParseInt(r.Allocated, 10, 64)
			return c, a, e1 == nil && e2 == nil
		}
	}
	return 0, 0, false
}

const maxRecent = 24

func (b *Builder) Pools(agents []Agent) ([]Pool, []Sandbox) {
	dash := b.Dash.Get()
	placements := b.Store.Placements()
	states, atespaces := map[string]string{}, map[string]string{}
	if dash != nil {
		for _, a := range dash.Actors {
			states[a.Name], atespaces[a.Name] = a.State, a.Atespace
		}
	}
	sandbox := func(name string) Sandbox {
		p := placements[name]
		st := states[name]
		if st == "" {
			st = "UNKNOWN"
		}
		space := p.Atespace
		return Sandbox{Name: name, Atespace: space, Agent: p.Agent, State: st, LastSeen: p.At}
	}
	// pod UID -> pool, for attributing past placements.
	uidPool := map[string]string{}
	for _, p := range b.Lister.List("pods") {
		if n := p.GetLabels()["ate.dev/worker-pool"]; n != "" {
			uidPool[string(p.GetUID())] = p.GetNamespace() + "/" + n
		}
	}

	pools := []Pool{}
	for _, o := range b.Lister.List("workerpools") {
		if !b.Scope.Has(o.GetNamespace()) {
			continue
		}
		key := o.GetNamespace() + "/" + o.GetName()
		p := Pool{
			Namespace: o.GetNamespace(), Name: o.GetName(),
			Replicas: num(o.Object, "spec", "replicas"), Ready: num(o.Object, "status", "readyReplicas"),
			Image:   last(str(o.Object, "spec", "workerImage")),
			Workers: []Worker{}, Using: []Sandbox{}, Recent: []Sandbox{}, BoundAgents: []string{},
		}
		for _, c := range items(o.Object, "spec", "sandboxClasses") {
			p.Runtime = str(c, "name")
			p.Config = str(c, "configRef", "name")
		}
		using := map[string]bool{}
		if dash != nil {
			for _, w := range dash.Workers {
				if w.Namespace+"/"+w.Pool != key {
					continue
				}
				wk := Worker{Pod: w.Pod, Node: w.Node, State: w.State}
				if c, a, ok := resource(w, "actors"); ok {
					wk.Slots.add(c, a)
					p.Slots.add(c, a)
				}
				if c, a, ok := resource(w, "cpu"); ok {
					p.CPU.add(c, a)
				}
				if c, a, ok := resource(w, "memory"); ok {
					p.Memory.add(c, a)
				}
				for _, n := range w.ActorNames {
					using[n] = true
					// A sandbox outside the scope still holds its slot, but is not named.
					if x := sandbox(n); x.Atespace == "" || b.Scope.Has(x.Atespace) {
						p.Using = append(p.Using, x)
					}
				}
				p.Workers = append(p.Workers, wk)
			}
		}
		p.HiddenInUse = max(0, p.Slots.Used-int64(len(p.Using)))
		for name, pl := range placements {
			if uidPool[pl.WorkerUID] == key && !using[name] && b.Scope.Has(pl.Atespace) {
				p.Recent = append(p.Recent, sandbox(name))
			}
		}
		sort.Slice(p.Recent, func(i, j int) bool { return p.Recent[i].LastSeen.After(p.Recent[j].LastSeen) })
		p.RecentTotal = len(p.Recent)
		p.Recent = p.Recent[:min(len(p.Recent), maxRecent)]
		for _, a := range agents {
			if a.Pool == key {
				p.BoundAgents = append(p.BoundAgents, a.Name)
			}
		}
		pools = append(pools, p)
	}
	sort.Slice(pools, func(i, j int) bool { return pools[i].Namespace < pools[j].Namespace })

	all := []Sandbox{}
	for name := range states {
		x := sandbox(name)
		if space := orDefault(x.Atespace, atespaces[name]); space == "" || b.Scope.Has(space) {
			all = append(all, x)
		}
	}
	return pools, all
}

func (b *Builder) Agents(events []Event) []Agent {
	harnessPool := map[string]string{}
	for _, h := range b.Lister.List("harnesses") {
		if n := str(h.Object, "spec", "substrate", "workerPoolRef", "name"); n != "" {
			harnessPool[h.GetNamespace()+"/"+h.GetName()] = h.GetNamespace() + "/" + n
		}
	}
	dash := b.Dash.Get()
	placements := b.Store.Placements()
	lastSeen := map[string]time.Time{}
	for _, e := range events {
		for _, n := range []string{e.Actor, e.Target} {
			if e.Ts.After(lastSeen[n]) {
				lastSeen[n] = e.Ts
			}
		}
	}
	out := []Agent{}
	for _, o := range b.Lister.List("agents") {
		if !b.Scope.Has(o.GetNamespace()) {
			continue
		}
		a := Agent{
			Namespace: o.GetNamespace(), Name: o.GetName(),
			Pool:     harnessPool[o.GetNamespace()+"/"+str(o.Object, "spec", "harnessRef", "name")],
			LastSeen: lastSeen[o.GetName()],
		}
		resuming := 0
		for name, p := range placements {
			if p.Agent != a.Name || p.Atespace != a.Namespace {
				continue
			}
			a.Sandboxes++
			if p.At.After(a.LastSeen) {
				a.LastSeen = p.At
			}
			if dash == nil {
				continue
			}
			for _, x := range dash.Actors {
				if x.Name != name {
					continue
				}
				switch x.State {
				case "RUNNING":
					a.Running++
				case "RESUMING":
					resuming++
				}
			}
		}
		accepted, has := conditionTrue(o.Object, "Accepted")
		ready, hasReady := conditionTrue(o.Object, "Ready")
		switch {
		case has && accepted != "True", !has && !hasReady:
			a.State = "Pending"
		case hasReady && ready != "True", resuming > 0:
			a.State = "Initialising"
		case a.Running > 0:
			a.State = "Solving"
		case a.Sandboxes > 0:
			a.State = "Idle"
		default:
			a.State = "Ready"
		}
		out = append(out, a)
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].LastSeen.Equal(out[j].LastSeen) {
			return out[i].LastSeen.After(out[j].LastSeen)
		}
		return out[i].Namespace+out[i].Name < out[j].Namespace+out[j].Name
	})
	return out
}

func (b *Builder) Build(maxReturn int) Snapshot {
	all := b.visibility().Events(b.Store.Recent(maxEvents))
	agents := b.Agents(all)
	pools, sandboxes := b.Pools(agents)
	idx := buildPolicies(b.Lister)
	events := all[max(0, len(all)-maxReturn):]
	idx.annotate(events)

	s := Snapshot{
		GeneratedAt: time.Now().UTC(), Cluster: clusterName, Pools: pools, Agents: agents,
		Pods: []PodInfo{}, McpServers: []Target{}, LlmBackends: []Target{}, EgressPolicies: []string{},
		Policies: idx.list, Events: events, Sources: b.Store.Health(), Telemetry: b.CH.Telemetry(), Scope: b.Scope.List(),
	}
	for _, p := range b.Lister.List("pods") {
		role := podRole(p.GetNamespace(), p.GetName(), p.GetLabels())
		shared := role != "worker" && role != "mcp" && role != "kagent"
		if st := podState(p.Object); role != "" && st != "" && (shared || b.Scope.Has(p.GetNamespace())) {
			s.Pods = append(s.Pods, PodInfo{p.GetNamespace(), p.GetName(), role, st})
		}
	}
	sort.Slice(s.Pods, func(i, j int) bool { return s.Pods[i].Namespace+s.Pods[i].Name < s.Pods[j].Namespace+s.Pods[j].Name })
	for route, pol := range idx.routeTarget {
		switch kindOfRoute(route) {
		case FlowMCP:
			s.McpServers = append(s.McpServers, Target{route, pol})
		case FlowLLM:
			s.LlmBackends = append(s.LlmBackends, Target{route, pol})
		}
	}
	sort.Slice(s.McpServers, func(i, j int) bool { return s.McpServers[i].Name < s.McpServers[j].Name })
	for _, p := range append(b.Lister.List("egresspolicies"), b.Lister.List("entegresspolicies")...) {
		if b.Scope.Has(p.GetNamespace()) {
			s.EgressPolicies = append(s.EgressPolicies, p.GetNamespace()+"/"+p.GetName())
		}
	}

	s.KPIs.TotalSandboxes = len(sandboxes)
	for _, x := range sandboxes {
		if x.State == "RUNNING" || x.State == "RESUMING" {
			s.KPIs.ActiveSandboxes++
		}
	}
	var total Slots
	for _, p := range pools {
		if p.Slots.Known {
			total.add(p.Slots.Capacity, p.Slots.Used)
		}
	}
	if total.Known {
		s.KPIs.CapacityLeft, s.KPIs.CapacityTotal = &total.Free, &total.Capacity
	}
	_, s.KPIs.EgressBlocked = b.Prom.Values()
	// Requests a minute at agentgateway, from its own records of the last five.
	recent, since := 0.0, time.Now().Add(-5*time.Minute)
	for i := len(all) - 1; i >= 0 && all[i].Ts.After(since); i-- {
		if strings.HasPrefix(all[i].Hop, "agent>gateway") {
			recent++
		}
	}
	recent /= 5
	s.KPIs.RequestsPerMin = &recent
	s.Posture = b.posture()
	return s
}
