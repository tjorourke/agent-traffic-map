package main

// The Advisor's checks. Each one is a fact read from the objects, the gateway
// records or the egress log. A snippet is the live object with one change; it is
// never applied by this app.

import (
	"fmt"
	"slices"
	"sort"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"sigs.k8s.io/yaml"
)

type Advisory struct {
	Who      string `json:"who"` // agent name, or "wide"
	Kind     string `json:"kind"`
	Title    string `json:"title"`
	Desc     string `json:"desc"`
	Loc      string `json:"loc"` // agentgateway | kagent | both
	Before   string `json:"before"`
	After    string `json:"after"`
	Evidence string `json:"evidence"`
	Sev      int    `json:"sev"`
	YAML     string `json:"yaml,omitempty"`
}

// manifest is an object as it would be applied: identity and spec, nothing that
// the cluster adds.
func manifest(o *unstructured.Unstructured, spec any) string {
	meta := map[string]any{"name": o.GetName(), "namespace": o.GetNamespace()}
	if l := o.GetLabels(); len(l) > 0 {
		labels := map[string]any{}
		for k, v := range l {
			labels[k] = v
		}
		meta["labels"] = labels
	}
	b, err := yaml.Marshal(map[string]any{"apiVersion": o.GetAPIVersion(), "kind": o.GetKind(), "metadata": meta, "spec": redact(spec)})
	if err != nil {
		return ""
	}
	if strings.Contains(string(b), "<redacted>") {
		return "# <redacted> marks a value this app does not show. Put the real one back before applying.\n" + string(b)
	}
	return string(b)
}

// withoutTool is an agent's inline tool list with one tool of one server taken out.
func withoutTool(agent *unstructured.Unstructured, drop map[string][]string, l Lister) string {
	c := agent.DeepCopy()
	tools, ok, _ := unstructured.NestedSlice(c.Object, "spec", "template", "inline", "tools")
	if !ok {
		return ""
	}
	remote := map[string]string{}
	for _, o := range l.List("mcpservers") {
		if o.GetNamespace() == agent.GetNamespace() {
			id, _ := serverID(o.GetName(), str(o.Object, "spec", "url"))
			remote[o.GetName()] = id
		}
	}
	kept := []any{}
	for _, t := range tools {
		m := asMap(t)
		mcp := asMap(m["mcp"])
		if mcp == nil {
			kept = append(kept, t)
			continue
		}
		id := remote[str(m, "mcp", "server", "name")]
		list, _ := mcp["tools"].([]any)
		left := []any{}
		for _, n := range list {
			if s, _ := n.(string); !slices.Contains(drop[id], s) {
				left = append(left, n)
			}
		}
		if len(left) == len(list) {
			kept = append(kept, t)
		} else if len(left) > 0 {
			mcp["tools"] = left
			kept = append(kept, t)
		}
	}
	if unstructured.SetNestedSlice(c.Object, kept, "spec", "template", "inline", "tools") != nil {
		return ""
	}
	return manifest(c, c.Object["spec"])
}

// allowPolicy is the gateway policy that holds a server's tool allow list.
func allowPolicy(l Lister, server string) *unstructured.Unstructured {
	for _, o := range append(l.List("policies"), l.List("entpolicies")...) {
		if _, ok, _ := unstructured.NestedFieldNoCopy(o.Object, "spec", "backend", "mcp", "authorization"); !ok {
			continue
		}
		for _, t := range items(o.Object, "spec", "targetRefs") {
			if str(t, "name") == server {
				return o
			}
		}
	}
	return nil
}

func narrowedPolicy(l Lister, server string, keep []string) string {
	o := allowPolicy(l, server)
	if o == nil || len(keep) == 0 {
		return ""
	}
	c := o.DeepCopy()
	quotedList := make([]string, len(keep))
	for i, k := range keep {
		quotedList[i] = fmt.Sprintf("%q", k)
	}
	expr := []any{"mcp.tool.name in [" + strings.Join(quotedList, ", ") + "]"}
	if unstructured.SetNestedSlice(c.Object, expr, "spec", "backend", "mcp", "authorization", "policy", "matchExpressions") != nil {
		return ""
	}
	return manifest(c, c.Object["spec"])
}

func plural(n int, word string) string {
	if n == 1 {
		return "1 " + word
	}
	return fmt.Sprintf("%d %ss", n, word)
}

func advise(v V5, l Lister, events []Event, exposures []Exposure) []Advisory {
	out := []Advisory{}
	rng := map[string]string{"1h": "the last hour", "24h": "the last 24 hours", "7d": "the last 7 days"}[v.Range]
	objs := map[string]*unstructured.Unstructured{}
	for _, o := range l.List("agents") {
		objs[o.GetName()] = o
	}
	servers := map[string]V5Server{}
	for _, s := range v.Servers {
		servers[s.ID] = s
	}
	used := map[string]map[string]int{} // server -> tool -> calls
	for _, r := range v.Routes {
		if r.Kind != "mcp" || r.Bypass {
			continue
		}
		if used[r.To] == nil {
			used[r.To] = map[string]int{}
		}
		used[r.To][r.Item] += r.Calls
	}
	short := func(id string) string { return strings.TrimPrefix(id, "mcp-") }
	snippet := func(agent string, server, tool string) string {
		if o := objs[agent]; o != nil {
			return withoutTool(o, map[string][]string{server: {tool}}, l)
		}
		return ""
	}

	// Calls the gateway refused, for a tool the agent is still given.
	done := map[string]bool{}
	for _, r := range v.Routes {
		if r.Kind != "mcp" || r.Denied == nil || objs[r.Agent] == nil || r.Item == "(no tool)" {
			continue
		}
		done[r.Agent+"|"+r.To+"|"+r.Item] = true
		out = append(out, Advisory{Who: r.Agent, Kind: "Tool access", Sev: 3, Loc: "both",
			Title:  plural(r.Calls, "request") + " for " + r.Item + " denied",
			Desc:   "Decide whether it should call this tool; then allow it at the gateway or remove it from the agent.",
			Before: r.Item + " on " + short(r.To) + " is called and refused by " + r.Denied.Policy + ".",
			After:  "The agent no longer has the tool. The gateway rule stays.", Evidence: plural(r.Calls, "request") + " denied by " + r.Denied.Policy + " in " + rng,
			YAML: snippet(r.Agent, r.To, r.Item)})
	}
	// Tools the agent is given that the gateway's allow list refuses.
	for _, a := range v.Agents {
		for id, tools := range a.Offers {
			s := servers[id]
			if s.Allowed == nil {
				continue
			}
			for _, t := range tools {
				if slices.Contains(s.Allowed, t) || done[a.ID+"|"+id+"|"+t] {
					continue
				}
				out = append(out, Advisory{Who: a.ID, Kind: "Tool access", Sev: 2, Loc: "kagent",
					Title:  t + " is offered but the gateway would refuse it",
					Desc:   "The agent's tool list and the gateway's allow list disagree.",
					Before: t + " is in the agent's tools for " + short(id) + " and not in the gateway's allow list.",
					After:  "The agent's tool list matches what the gateway allows.", Evidence: "agent spec and the policy on " + id,
					YAML: snippet(a.ID, id, t)})
			}
		}
	}
	// Bypass, from the egress log.
	bypass := map[string]int{}
	hosts := map[string][]string{}
	for _, r := range v.Routes {
		if r.Bypass && !r.HistoricalGateway && objs[r.Agent] != nil {
			bypass[r.Agent] += r.Calls
			if !slices.Contains(hosts[r.Agent], r.Item) {
				hosts[r.Agent] = append(hosts[r.Agent], r.Item)
			}
		}
	}
	for a, n := range bypass {
		out = append(out, Advisory{Who: a, Kind: "Gateway bypass", Sev: 3, Loc: "kagent",
			Title:  plural(n, "call") + " skipped agentgateway",
			Desc:   "Point the agent at the gateway and restrict its egress to it.",
			Before: "The sandbox connected straight to " + strings.Join(hosts[a], ", ") + ".",
			After:  "Egress allows only agentgateway.", Evidence: "atenet-egress log, " + rng})
	}
	// Keys in the agent's own environment. A provider or upstream key is a warning.
	// The gateway's own client key is one of the identity checks (identity.go).
	for _, a := range v.Agents {
		if len(a.Env) > 0 {
			out = append(out, Advisory{Who: a.ID, Kind: "Credentials", Sev: 2, Loc: "both",
				Title:  "Holds a key in its environment",
				Desc:   "A provider or upstream key sits in the sandbox. Keep it at the gateway, so the agent holds none.",
				Before: "env " + strings.Join(a.Env, ", ") + " is mounted in the sandbox.",
				After:  "The gateway authenticates the agent by identity and adds upstream credentials itself.", Evidence: "names from ModelConfig and pod specs; no value is read"})
		}
	}
	// Allow-listed tools nobody called, on servers that were used.
	for _, s := range v.Servers {
		if s.Allowed == nil || len(used[s.ID]) == 0 {
			continue
		}
		unused, keep := []string{}, []string{}
		for _, t := range s.Allowed {
			if used[s.ID][t] == 0 {
				unused = append(unused, t)
			} else {
				keep = append(keep, t)
			}
		}
		if len(unused) == 0 {
			continue
		}
		out = append(out, Advisory{Who: "wide", Kind: "Unused tools", Sev: 1, Loc: "agentgateway",
			Title:    plural(len(unused), short(s.ID)+" tool") + " never called",
			Desc:     "Including " + strings.Join(unused[:min(3, len(unused))], ", ") + ".",
			Before:   "The allow list of " + short(s.ID) + " permits " + strings.Join(unused, ", ") + ".",
			After:    "The allow list holds only the tools called in " + rng + ". Check a longer window before narrowing it.",
			Evidence: plural(len(unused), "tool") + " on " + s.ID + " with no requests in " + rng, YAML: narrowedPolicy(l, s.ID, keep)})
	}
	// MCP routes with no tool rules, and with no rate limit.
	open, unlimited := []string{}, []string{}
	idx := buildPolicies(l)
	for _, s := range v.Servers {
		if !s.Via {
			continue
		}
		if _, known := idx.byRoute[s.ID]; !known {
			continue
		}
		// A route-level authorisation rule on an MCP route can also be a tool rule.
		if idx.byRoute[s.ID]["Tool authorisation"] == "" && idx.byRoute[s.ID]["Authorisation"] == "" {
			open = append(open, short(s.ID))
		}
		if idx.byRoute[s.ID]["Rate limit"] == "" {
			unlimited = append(unlimited, s.ID)
		}
	}
	if len(open) > 0 {
		out = append(out, Advisory{Who: "wide", Kind: "Tool access", Sev: 3, Loc: "agentgateway",
			Title: plural(len(open), "MCP route") + " with no tool rules", Desc: "Any caller the route admits can call every tool on it.",
			Before: "No tool authorisation on " + strings.Join(open, ", ") + ".", After: "Each has an allow list.", Evidence: "policies on the gateway's routes"})
	}
	if len(unlimited) > 0 {
		_, standalone := findRoute(unlimited[0])
		out = append(out, Advisory{Who: "wide", Kind: "Rate limits", Sev: 1, Loc: "agentgateway",
			Title: plural(len(unlimited), "MCP route") + " with no rate limit", Desc: "A looping agent can call these as fast as it likes.",
			Before: "No rate limit on " + strings.Join(unlimited, ", ") + ".", After: "Each has a limit. The snippet shows one route.",
			Evidence: "policies on the gateway's routes", YAML: rateLimitSnippet(routeNamespace(l, unlimited[0]), unlimited[0], standalone)})
	}
	out = append(out, postureChecks(v, events, exposures, rng)...)
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Sev != b.Sev {
			return a.Sev > b.Sev
		}
		return a.Who+a.Kind+a.Title < b.Who+b.Kind+b.Title
	})
	return out
}

// postureChecks are the checks the classic Hardening tab makes that the ones
// above do not: identity on calls, prompt guard and limits, and secrets held by
// MCP server pods. Only calls a gateway itself recorded are judged.
func postureChecks(v V5, events []Event, exposures []Exposure, rng string) []Advisory {
	type seen struct {
		calls, noJWT, unguarded, limited int
		identified                       bool
	}
	agents := map[string]*seen{}
	for _, a := range v.Agents {
		if a.ID != outsiders {
			agents[a.ID] = &seen{}
		}
	}
	from := v.GeneratedAt.Add(-v5Ranges[v.Range])
	for _, e := range events {
		s := agents[e.Actor]
		if s == nil || e.Ts.Before(from) {
			continue
		}
		if e.Issuer != "" || e.Auth == "JWT" || e.FlowType == FlowCred {
			s.identified = true
		}
		if !strings.HasPrefix(e.Hop, "agent>gateway") {
			continue
		}
		s.calls++
		blocked := e.Verdict == VerdictBlock
		if blocked && limitedBy(e) {
			s.limited++
		}
		jwt := e.Auth == "JWT" || (e.Auth == "" && (e.Issuer != "" || e.Identity != ""))
		if e.FlowType == FlowMCP && !blocked && !jwt {
			s.noJWT++
		}
		if e.FlowType == FlowLLM && !blocked && e.Guardrail != "passed" {
			s.unguarded++
		}
	}
	out := []Advisory{}
	for name, s := range agents {
		if s.noJWT > 0 {
			out = append(out, Advisory{Who: name, Kind: "Identity", Sev: 3, Loc: "agentgateway",
				Title: plural(s.noJWT, "MCP call") + " without a JWT", Desc: "The gateway cannot tell who asked, so no rule can depend on it.",
				Before: "MCP calls were allowed with an API key or with no jwt.sub.", After: "The route requires a JWT and refuses anything else.",
				Evidence: "gateway records, " + rng})
		}
		if s.calls > 0 && !s.identified {
			out = append(out, Advisory{Who: name, Kind: "Identity", Sev: 2, Loc: "both",
				Title: "No workload identity seen", Desc: "No call carried a verified identity or had a credential injected.",
				Before: "Its gateway calls show no workload identity.", After: "The agent presents its workload identity and the gateway verifies it.",
				Evidence: plural(s.calls, "gateway call") + " in " + rng})
		}
		if s.unguarded > 0 {
			out = append(out, Advisory{Who: name, Kind: "Guardrails", Sev: 2, Loc: "agentgateway",
				Title: plural(s.unguarded, "model call") + " with no prompt guard pass", Desc: "Nothing recorded that these prompts were screened.",
				Before: "No agw.ai.guardrails pass on these calls.", After: "A prompt guard policy covers the model route.",
				Evidence: "gateway records, " + rng})
		}
		if s.limited > 0 {
			out = append(out, Advisory{Who: name, Kind: "Guardrails", Sev: 1, Loc: "agentgateway",
				Title: plural(s.limited, "request") + " stopped by a limit", Desc: "Check the limit is the one you meant.",
				Before: "A rate or budget limit refused calls.", After: "The limit matches the agent's real need.", Evidence: "gateway records, " + rng})
		}
	}
	held := []string{}
	for _, x := range exposures {
		if x.Role == "mcp" {
			if n := x.Name + " (" + x.Via + ")"; !slices.Contains(held, n) {
				held = append(held, n)
			}
		}
	}
	if len(held) > 0 {
		sort.Strings(held)
		out = append(out, Advisory{Who: "wide", Kind: "Credentials", Sev: 2, Loc: "both",
			Title: plural(len(held), "upstream secret") + " held by MCP server pods", Desc: "Each server holds the key for the service behind it.",
			Before: strings.Join(held, ", ") + ".", After: "The gateway adds the credential, so the pod holds none.", Evidence: "pod specs; names only, no value is read"})
	}
	return out
}

func routeNamespace(l Lister, route string) string {
	ns := ""
	for _, o := range l.List("httproutes") {
		if o.GetName() == route {
			if ns != "" && ns != o.GetNamespace() {
				return "<route namespace>"
			}
			ns = o.GetNamespace()
		}
	}
	return orDefault(ns, "<route namespace>")
}

func rateLimitSnippet(ns, route string, standalone bool) string {
	if standalone {
		// A standalone gateway is configured in its own file, not with policy objects.
		return `# standalone agentgateway: add to the policies of the route ` + route + `
localRateLimit:
  - maxTokens: 60
    tokensPerFill: 60
    fillInterval: 60s
`
	}
	return `apiVersion: agentgateway.dev/v1alpha1
kind: AgentgatewayPolicy
metadata:
  name: ` + route + `-rate
  namespace: ` + ns + `
spec:
  targetRefs:
    - group: gateway.networking.k8s.io
      kind: HTTPRoute
      name: ` + route + `
  traffic:
    rateLimit:
      local:
        - requests: 60
          unit: Minutes
`
}
