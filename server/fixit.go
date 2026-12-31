package main

// Fix it: the step-by-step panel that takes one issue of one agent to a change.
//
// A change to a kagent Agent is built from the live object, dry-run on the API
// server, and applied only for a signed-in admin; the object as it was is kept so
// the change can be undone. An EgressPolicy change goes through the egress
// endpoints (server/egresspolicy.go), which do the same. A standalone gateway is
// configured in a file on its host, which this app cannot and must not write: the
// plan is a YAML fragment and a command to run there, and "check" reads the
// gateway again to see whether it landed.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/dynamic"
)

const (
	fixHistoryFile  = "fixit-history.json"
	fixPreviewTTL   = 10 * time.Minute
	maxFixRevisions = 100
)

var agentGVR = gvr("api.kagent.dev", "v1alpha3", "agents")

type fixAdmin struct {
	mu     sync.Mutex
	revs   []FixRevision
	loaded bool
	dir    string
	verify map[string]*FixVerify // by agent
}

// FixRevision is one applied change, with the object's spec before and after.
type FixRevision struct {
	ID        string         `json:"id"`
	Time      time.Time      `json:"time"`
	User      string         `json:"user"`
	Issue     string         `json:"issue"`
	Kind      string         `json:"kind"`
	Namespace string         `json:"namespace"`
	Name      string         `json:"name"`
	Summary   string         `json:"summary"`
	Previous  map[string]any `json:"previous"`
	Applied   map[string]any `json:"applied"`
	UndoOf    string         `json:"undoOf,omitempty"`
	Undone    bool           `json:"undone,omitempty"`
}

func (f *fixAdmin) path() string {
	return filepath.Join(orDefault(f.dir, env("DATA_DIR", os.TempDir())), fixHistoryFile)
}

// load reads the history once. The caller holds mu.
func (f *fixAdmin) load() {
	if f.loaded {
		return
	}
	f.loaded = true
	if b, err := os.ReadFile(f.path()); err == nil {
		if json.Unmarshal(b, &f.revs) != nil {
			f.revs = nil
		}
	}
}

func (f *fixAdmin) save() {
	b, err := json.Marshal(f.revs)
	if err == nil {
		if err = os.WriteFile(f.path()+".tmp", b, 0o600); err == nil {
			err = os.Rename(f.path()+".tmp", f.path())
		}
	}
	if err != nil {
		log.Printf("fixit: history: %v", err)
	}
}

type fixRequest struct {
	Namespace string `json:"namespace"`
	Agent     string `json:"agent"`
	Issue     string `json:"issue"`  // bypass | key-env | tool | egress | no-tool-rules | no-rate-limit | limit | guard | mcp-secret
	Target    string `json:"target"` // the route, server or host the issue is about
	Item      string `json:"item"`   // the tool, for a tool issue
}

type fixObject struct {
	Kind       string `json:"kind"`
	APIVersion string `json:"apiVersion"`
	Namespace  string `json:"namespace"`
	Name       string `json:"name"`
}

type fixVariant struct {
	Label string `json:"label"`
	YAML  string `json:"yaml"`
	Note  string `json:"note,omitempty"`
}

type fixEgress struct {
	Namespace string   `json:"namespace"`
	Policy    string   `json:"policy"`
	Allow     []string `json:"allow"`
	NeedsName bool     `json:"needsName,omitempty"`
}

// FixPlan is what step 3 shows for one issue.
type FixPlan struct {
	Issue      string `json:"issue"`
	Where      string `json:"where"` // kagent | standalone | cluster-gateway | none
	WhereLabel string `json:"whereLabel"`
	Summary    string `json:"summary"`
	// A cluster object the app can change.
	Object     *fixObject   `json:"object,omitempty"`
	Changed    bool         `json:"changed"`
	Before     string       `json:"before,omitempty"`
	After      string       `json:"after,omitempty"`
	Diff       string       `json:"diff,omitempty"`
	DryRun     egressDryRun `json:"dryRun"`
	Token      string       `json:"previewToken,omitempty"`
	Applicable bool         `json:"applicable"`
	// An EgressPolicy change, made through /api/egress.
	Egress *fixEgress `json:"egress,omitempty"`
	// A change outside the cluster, or one the app may not make.
	Gateway  string       `json:"gateway,omitempty"`
	Route    string       `json:"route,omitempty"`
	Fragment string       `json:"fragment,omitempty"`
	Command  string       `json:"command,omitempty"`
	Undo     string       `json:"undoCommand,omitempty"`
	Variants []fixVariant `json:"variants,omitempty"`
	CanCheck bool         `json:"canCheck"`
	Notes    []string     `json:"notes"`
}

type fixClaim struct {
	Req  fixRequest `json:"req"`
	RV   string     `json:"rv"`
	Hash string     `json:"hash"`
	Exp  int64      `json:"exp"`
}

func (s *Server) fixClient() (dynamic.Interface, error) { return s.egressClient() }

func specHash(spec any, rv string) string {
	b, _ := json.Marshal(spec)
	h := sha256.Sum256(append(b, []byte("|"+rv)...))
	return hex.EncodeToString(h[:])
}

// gatewayURL says whether a URL is addressed to agentgateway.
func gatewayURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Host != "" && (isGateway(urlAddress(u)))
}

func modelBase(m map[string]any) string {
	return str(m, "spec", "openAI", "baseUrl") + str(m, "spec", "anthropic", "baseUrl")
}

func (s *Server) findObject(kind, ns, name string) *unstructured.Unstructured {
	for _, o := range s.Builder.Lister.List(kind) {
		if o.GetNamespace() == ns && o.GetName() == name {
			return o
		}
	}
	return nil
}

// agentTools is the agent's inline MCP tool entries: server name and tools.
func agentTools(agent map[string]any) []map[string]any {
	return items(agent, "spec", "template", "inline", "tools")
}

func mcpToolNames(t map[string]any) []string {
	out := []string{}
	l, _ := asMap(t["mcp"])["tools"].([]any)
	for _, n := range l {
		if x, ok := n.(string); ok {
			out = append(out, x)
		}
	}
	sort.Strings(out)
	return out
}

// planAgent builds the new spec of the Agent for an issue, and says what changed.
func (s *Server) planAgent(req fixRequest, live *unstructured.Unstructured) (spec map[string]any, changes, notes []string) {
	c := live.DeepCopy()
	ns := req.Namespace
	switch req.Issue {
	case "bypass":
		if t := str(c.Object, "spec", "template", "ref", "name"); t != "" {
			notes = append(notes, "The agent takes its model and tools from AgentTemplate "+t+", which this panel does not change. Point that template's ModelConfig and MCP servers at agentgateway: every agent that uses it changes with it.")
			break
		}
		// The model: a ModelConfig of the namespace that points at agentgateway.
		cur := str(c.Object, "spec", "template", "inline", "modelConfig", "name")
		if m := s.findObject("modelconfigs", ns, cur); cur != "" && m != nil && !gatewayURL(modelBase(m.Object)) {
			pick, used := "", map[string]int{}
			for _, a := range s.Builder.Lister.List("agents") {
				if a.GetNamespace() == ns {
					used[str(a.Object, "spec", "template", "inline", "modelConfig", "name")]++
				}
			}
			for _, o := range s.Builder.Lister.List("modelconfigs") {
				if o.GetNamespace() == ns && gatewayURL(modelBase(o.Object)) && (pick == "" || used[o.GetName()] > used[pick]) {
					pick = o.GetName()
				}
			}
			if pick == "" {
				notes = append(notes, "No ModelConfig in "+ns+" points at agentgateway, so there is none to switch to. Make one first.")
			} else if unstructured.SetNestedField(c.Object, pick, "spec", "template", "inline", "modelConfig", "name") == nil {
				changes = append(changes, "model through agentgateway: ModelConfig "+cur+" becomes "+pick)
			}
		}
		// The tools: a RemoteMCPServer that goes through agentgateway and that another
		// agent of the namespace already uses for the same tools.
		tools, _, _ := unstructured.NestedSlice(c.Object, "spec", "template", "inline", "tools")
		for i, raw := range tools {
			t := asMap(raw)
			name := str(t, "mcp", "server", "name")
			srv := s.findObject("mcpservers", ns, name)
			if name == "" || srv == nil || gatewayURL(str(srv.Object, "spec", "url")) {
				continue
			}
			want, pick := mcpToolNames(t), ""
			for _, a := range s.Builder.Lister.List("agents") {
				if a.GetNamespace() != ns || a.GetName() == live.GetName() {
					continue
				}
				for _, ot := range agentTools(a.Object) {
					on := str(ot, "mcp", "server", "name")
					o := s.findObject("mcpservers", ns, on)
					if o == nil || !gatewayURL(str(o.Object, "spec", "url")) {
						continue
					}
					have := mcpToolNames(ot)
					if !slices.ContainsFunc(want, func(w string) bool { return !slices.Contains(have, w) }) {
						pick = on
					}
				}
			}
			if pick == "" {
				notes = append(notes, "No server in "+ns+" that goes through agentgateway is already used for "+strings.Join(want, ", ")+", so "+name+" is left as it is. Register one behind the gateway and point the agent at it.")
				continue
			}
			asMap(asMap(t["mcp"])["server"])["name"] = pick
			tools[i] = t
			changes = append(changes, "tools through agentgateway: MCP server "+name+" becomes "+pick)
		}
		if len(tools) > 0 {
			_ = unstructured.SetNestedSlice(c.Object, tools, "spec", "template", "inline", "tools")
		}
	case "tool":
		if y := withoutTool(live, map[string][]string{req.Target: {req.Item}}, s.Builder.Lister); y != "" {
			tools, _, _ := unstructured.NestedSlice(c.Object, "spec", "template", "inline", "tools")
			remote := map[string]string{}
			for _, o := range s.Builder.Lister.List("mcpservers") {
				if o.GetNamespace() == ns {
					id, _ := serverID(o.GetName(), str(o.Object, "spec", "url"))
					remote[o.GetName()] = id
				}
			}
			kept := []any{}
			for _, raw := range tools {
				t := asMap(raw)
				mcp := asMap(t["mcp"])
				if mcp == nil || remote[str(t, "mcp", "server", "name")] != req.Target {
					kept = append(kept, raw)
					continue
				}
				l, _ := mcp["tools"].([]any)
				left := slices.DeleteFunc(slices.Clone(l), func(n any) bool { x, _ := n.(string); return x == req.Item })
				if len(left) == len(l) {
					kept = append(kept, raw)
					continue
				} else {
					changes = append(changes, "tool "+req.Item+" taken out of the agent's list for "+req.Target)
				}
				if len(left) > 0 {
					mcp["tools"] = left
					kept = append(kept, t)
				}
			}
			_ = unstructured.SetNestedSlice(c.Object, kept, "spec", "template", "inline", "tools")
		}
	}
	spec, _ = c.Object["spec"].(map[string]any)
	return spec, changes, notes
}

func (s *Server) fixNamespace(ns string) error {
	agents, _ := s.egressAgents()
	if s.egressEditable(ns, agents) != "" {
		return &apiError{http.StatusForbidden, "changes are made only in a namespace that holds kagent Agents"}
	}
	return nil
}

func tokensFragment(tools []string) string {
	q := make([]string, len(tools))
	for i, t := range tools {
		q[i] = fmt.Sprintf("%q", t)
	}
	return "mcpAuthorization:\n  rules:\n    # only the tools that should be callable through this route\n    - 'mcp.tool.name in [" + strings.Join(q, ", ") + "]'\n"
}

const rateFragment = "localRateLimit:\n  - maxTokens: 60\n    tokensPerFill: 60\n    fillInterval: 60s\n    type: requests\n"

// policyVariants is the same rule as an in-cluster policy, for both editions.
func policyVariants(ns, route, kind string, tools []string) []fixVariant {
	body := "  traffic:\n    rateLimit:\n      local:\n        - requests: 60\n          unit: Minutes\n"
	if kind == "no-tool-rules" {
		q := make([]string, len(tools))
		for i, t := range tools {
			q[i] = fmt.Sprintf("%q", t)
		}
		body = "  backend:\n    mcp:\n      authorization:\n        action: Allow\n        policy:\n          matchExpressions:\n            - 'mcp.tool.name in [" + strings.Join(q, ", ") + "]'\n"
	}
	one := func(api, k string) string {
		return "apiVersion: " + api + "\nkind: " + k + "\nmetadata:\n  name: " + route + "-" + strings.TrimPrefix(kind, "no-") + "\n  namespace: " + ns + "\nspec:\n  targetRefs:\n    - group: gateway.networking.k8s.io\n      kind: HTTPRoute\n      name: " + route + "\n" + body
	}
	return []fixVariant{
		{Label: "OSS: AgentgatewayPolicy", YAML: one("agentgateway.dev/v1alpha1", "AgentgatewayPolicy")},
		{Label: "Enterprise: EnterpriseAgentgatewayPolicy", YAML: one("enterpriseagentgateway.solo.io/v1alpha1", "EnterpriseAgentgatewayPolicy"), Note: "the same fields; only the group and kind differ"},
	}
}

// anyStandalone says whether a gateway configured by a file is registered. Without
// one, advice about a config file on a host would send the reader nowhere.
func anyStandalone() bool { return len(currentRegistry().list) > 0 }

// findRoute is the registered gateway's route with this id, read from its admin summary.
func findRoute(id string) (gatewayRoute, bool) {
	for _, r := range standaloneRoutes() {
		if r.ID == id {
			return r, true
		}
	}
	return gatewayRoute{}, false
}

// offeredOn lists the tools agents are given on a server, from their specs.
func (s *Server) offeredOn(server string) []string {
	out := []string{}
	for _, a := range s.Builder.Lister.List("agents") {
		for _, t := range agentTools(a.Object) {
			o := s.findObject("mcpservers", a.GetNamespace(), str(t, "mcp", "server", "name"))
			if o == nil {
				continue
			}
			if id, _ := serverID(o.GetName(), str(o.Object, "spec", "url")); id == server {
				for _, n := range mcpToolNames(t) {
					if !slices.Contains(out, n) {
						out = append(out, n)
					}
				}
			}
		}
	}
	sort.Strings(out)
	return out
}

func (s *Server) fixPlan(ctx context.Context, req fixRequest, dry bool) (*FixPlan, *unstructured.Unstructured, map[string]any, error) {
	p := &FixPlan{Issue: req.Issue, Notes: []string{}}
	switch req.Issue {
	case "bypass", "tool":
		if err := s.fixNamespace(req.Namespace); err != nil {
			return nil, nil, nil, err
		}
		c, err := s.fixClient()
		if err != nil {
			return nil, nil, nil, err
		}
		live, err := c.Resource(agentGVR).Namespace(req.Namespace).Get(ctx, req.Agent, metav1.GetOptions{})
		if err != nil {
			if apierrors.IsNotFound(err) {
				return nil, nil, nil, &apiError{http.StatusNotFound, "no such agent"}
			}
			return nil, nil, nil, egressKubeErr("reading the agent", err)
		}
		spec, changes, notes := s.planAgent(req, live)
		p.Where, p.WhereLabel = "kagent", "kagent config: Agent "+req.Namespace+"/"+req.Agent+", in the cluster"
		p.Object = &fixObject{Kind: live.GetKind(), APIVersion: live.GetAPIVersion(), Namespace: req.Namespace, Name: req.Agent}
		p.Notes = append(p.Notes, notes...)
		p.Before, p.After = manifest(live, live.Object["spec"]), manifest(live, spec)
		p.Changed = p.Before != p.After
		p.Summary = strings.Join(changes, "; ")
		if !p.Changed {
			p.Summary = "Nothing to change: the agent already has this fix."
			if req.Issue == "bypass" {
				p.Summary = "The agent's spec already sends its model and tool calls through agentgateway. If new calls still go round it, the agent's own code makes them: restrict its egress to the gateway."
			}
			if len(notes) > 0 {
				p.Summary = "There is no change this panel can make for the agent. See the notes."
			}
			p.CanCheck = true
			return p, live, spec, nil
		}
		p.Diff = unifiedDiff(p.Before, p.After, "live "+req.Namespace+"/"+req.Agent+" (resourceVersion "+live.GetResourceVersion()+")", "proposed "+req.Namespace+"/"+req.Agent)
		p.Applicable, p.CanCheck = true, true
		p.Notes = append(p.Notes, "kagent builds the agent's sandbox again after the change, which takes a few minutes before it answers.")
		if dry {
			obj := live.DeepCopy()
			obj.Object["spec"] = spec
			if _, err := c.Resource(agentGVR).Namespace(req.Namespace).Update(ctx, obj, metav1.UpdateOptions{DryRun: []string{metav1.DryRunAll}}); err != nil {
				p.DryRun.Error = strings.Replace(dryRunText(err), "EgressPolicy", "Agent", 1)
			} else {
				p.DryRun.Passed = true
				exp := s.auth.now().Add(fixPreviewTTL)
				p.Token = s.auth.seal("fix-preview", fixClaim{Req: req, RV: live.GetResourceVersion(), Hash: specHash(spec, live.GetResourceVersion()), Exp: exp.Unix()})
			}
		}
		return p, live, spec, nil
	case "key-env":
		// The key comes from the agent's Harness. An Agent's harnessRef cannot be changed
		// once set (the API server refuses it as immutable), so the change is to the Harness.
		if err := s.fixNamespace(req.Namespace); err != nil {
			return nil, nil, nil, err
		}
		a := s.findObject("agents", req.Namespace, req.Agent)
		if a == nil {
			return nil, nil, nil, &apiError{http.StatusNotFound, "no such agent"}
		}
		name := str(a.Object, "spec", "harnessRef", "name")
		h := s.findObject("harnesses", req.Namespace, name)
		p.Where, p.WhereLabel = "kagent", "kagent config: Harness "+req.Namespace+"/"+orDefault(name, "(none)")+", in the cluster"
		p.CanCheck = true
		ops, held := []string{}, []string{}
		if h != nil {
			env := items(h.Object, "spec", "env")
			for i := len(env) - 1; i >= 0; i-- {
				if len(podExposures(map[string]any{"containers": []any{map[string]any{"env": []any{env[i]}}}})) > 0 {
					n := str(env[i], "name")
					held = append(held, n)
					ops = append(ops, fmt.Sprintf(`{"op":"test","path":"/spec/env/%d/name","value":%q},{"op":"remove","path":"/spec/env/%d"}`, i, n, i))
				}
			}
		}
		if len(held) == 0 {
			mc := str(a.Object, "spec", "template", "inline", "modelConfig", "name")
			if m := s.findObject("modelconfigs", req.Namespace, mc); m != nil && str(m.Object, "spec", "apiKeySecret") != "" && !gatewayURL(modelBase(m.Object)) {
				p.Changed = true
				p.Where, p.WhereLabel = "kagent", "kagent config: Agent "+req.Namespace+"/"+req.Agent+" and its ModelConfig "+mc+", in the cluster"
				p.Summary = "The key is the provider key of ModelConfig " + mc + ", which calls the provider directly. The gateway bypass fix for this agent moves it to a ModelConfig that goes through agentgateway, and the provider key goes with it."
				p.Notes = append(p.Notes, "There is no separate change here: apply the gateway bypass fix above, then Check again.")
				return p, nil, nil, nil
			}
			p.Summary = "Nothing to change: neither the agent's Harness nor its ModelConfig gives it a provider or upstream key."
			return p, nil, nil, nil
		}
		slices.Sort(held)
		p.Changed = true
		p.Summary = "Take " + strings.Join(held, ", ") + " out of Harness " + name + ", so the sandbox holds no provider or upstream key."
		p.Fragment = "# Harness " + req.Namespace + "/" + name + ": remove from spec.env\n"
		for _, n := range held {
			p.Fragment += "- name: " + n + "\n  value: <not read>\n"
		}
		p.Command = "kubectl -n " + req.Namespace + " patch harness " + name + " --type=json -p '[" + strings.Join(ops, ",") + "]'"
		users := []string{}
		for _, o := range s.Builder.Lister.List("agents") {
			if o.GetNamespace() == req.Namespace && str(o.Object, "spec", "harnessRef", "name") == name {
				users = append(users, o.GetName())
			}
		}
		p.Notes = append(p.Notes,
			"An Agent's harnessRef cannot be changed once it is set (the API server refuses it: immutable), so the agent cannot simply be moved to a Harness with no key. The variable comes out of the Harness instead.",
			"The app may not change a Harness, so this is a kubectl command. Add --dry-run=server to try it first. Every agent on this Harness is affected: "+strings.Join(users, ", ")+".",
			"Only the variable's name is read. Its value is never read or shown.")
		return p, nil, nil, nil
	case "egress":
		if err := s.fixNamespace(req.Namespace); err != nil {
			return nil, nil, nil, err
		}
		a := s.findObject("agents", req.Namespace, req.Agent)
		if a == nil {
			return nil, nil, nil, &apiError{http.StatusNotFound, "no such agent"}
		}
		policy := ""
		for _, r := range items(a.Object, "spec", "egressPolicyRefs") {
			if policy == "" {
				policy = str(r, "name")
			}
		}
		p.Where, p.WhereLabel = "kagent", "kagent config: EgressPolicy in "+req.Namespace+", in the cluster"
		if policy == "" {
			p.Summary = "The agent names no EgressPolicy, so there is none to add the destination to."
			p.Notes = append(p.Notes, "Give the agent an egressPolicyRefs entry first, then allow the destination in that policy from Explore, Egress builder.")
			return p, nil, nil, nil
		}
		if h, _, err := net.SplitHostPort(req.Target); net.ParseIP(strings.Trim(req.Target, "[]")) != nil || (err == nil && net.ParseIP(strings.Trim(h, "[]")) != nil) {
			p.Egress = &fixEgress{Namespace: req.Namespace, Policy: policy, Allow: []string{}, NeedsName: true}
			p.Applicable, p.CanCheck = true, true
			p.Summary = req.Target + " is an IP address, and an EgressPolicy grants DNS names only, so this address cannot be granted. If the agent should not reach it there is nothing to change: atenet-egress is doing its job. If it should, have the agent call the service by its name and grant that name in EgressPolicy " + policy + "."
			p.Notes = append(p.Notes, "Every agent that names "+policy+" gets the same grant.", "A name no policy grants does not resolve in the sandbox, so a blocked name leaves no record: only calls to bare addresses show up as blocked.")
			return p, nil, nil, nil
		}
		p.Egress = &fixEgress{Namespace: req.Namespace, Policy: policy, Allow: []string{req.Target}}
		p.Applicable, p.CanCheck = true, true
		p.Summary = "Allow " + req.Target + " in EgressPolicy " + policy + ", if the agent should reach it. If it should not, there is nothing to change: atenet-egress is doing its job."
		p.Notes = append(p.Notes, "Every agent that names "+policy+" gets the same grant.")
		return p, nil, nil, nil
	case "no-tool-rules", "no-rate-limit":
		tools := s.offeredOn(req.Target)
		rt, standalone := findRoute(req.Target)
		p.Route = req.Target
		if standalone {
			p.Where, p.Gateway = "standalone", rt.Gateway
			p.WhereLabel = "standalone agentgateway config: route " + rt.ID + " of " + rt.Gateway + " (a file on the gateway's host, outside the cluster)"
			p.Fragment = "# under policies: of the route " + rt.ID + "\n" + map[string]string{"no-tool-rules": tokensFragment(tools), "no-rate-limit": rateFragment}[req.Issue]
			p.Summary = map[string]string{"no-tool-rules": "Add tool rules to the route, so only the listed tools can be called through it.", "no-rate-limit": "Add a rate limit to the route."}[req.Issue]
			p.CanCheck = true
			p.Notes = append(p.Notes, "This app has no access to the gateway's host. Run the command there, then press Check again: the gateway is read again and the route's policies are listed.")
			p.Command = "agentgateway --validate-only -f <the gateway's config file>"
			p.Notes = append(p.Notes, "Add the fragment to the route in the gateway's config file by hand, then validate it with the command. The gateway reloads the file when it changes.")
			if req.Issue == "no-tool-rules" && len(tools) > 0 {
				p.Notes = append(p.Notes, "The list starts from the tools agents are given on this route today ("+strings.Join(tools, ", ")+"). Keep only the ones that should be callable.")
			}
			return p, nil, nil, nil
		}
		p.Where = "cluster-gateway"
		p.WhereLabel = "in-cluster agentgateway policy: a policy object on the HTTPRoute " + req.Target + " (OSS or Enterprise)"
		p.Variants = policyVariants(routeNamespace(s.Builder.Lister, req.Target), req.Target, req.Issue, tools)
		p.Summary = "Add a policy that targets the route."
		p.Notes = append(p.Notes, "The app has no write access to gateway policies, so this one is copied and applied with kubectl. Try it first with kubectl apply --dry-run=server: which fields exist depends on the version installed.")
		return p, nil, nil, nil
	case "limit":
		p.Summary = "No change is proposed. A limit refused these calls, which is what it is for. Check it is the limit you meant."
		if !anyStandalone() {
			p.Where, p.WhereLabel = "cluster-gateway", "in-cluster agentgateway policy: the rate limit or budget on the route this agent calls"
			p.Notes = append(p.Notes, "If the agent is looping, fix the agent. If it truly needs more, raise spec.traffic.rateLimit in the policy on its route, or its budget.")
			return p, nil, nil, nil
		}
		p.Where, p.WhereLabel = "standalone", "standalone agentgateway config: the rate limit and budget of the key this agent uses"
		p.Fragment = "# the limit is keyed on the API key's name, under localRateLimit: of the model listener\n- maxTokens: <requests per fill>\n  tokensPerFill: <requests per fill>\n  fillInterval: 60s\n  type: requests\n  key: 'apiKey.name == \"<key name>\" ? \"<key name>\" : uuid()'\n"
		p.Notes = append(p.Notes, "If the agent is looping, fix the agent. If it truly needs more, raise the limit for its key in the gateway's config file.")
		return p, nil, nil, nil
	case "guard":
		p.Where, p.WhereLabel = "none", "nothing to change at the gateway or in kagent"
		p.Summary = "No change is proposed. The prompt guard refused these prompts, which is what it is for."
		p.Notes = append(p.Notes, "Fix the caller: the prompt carried something that looks like a card number or a credential.")
		return p, nil, nil, nil
	case "mcp-secret":
		p.Summary = "Let the gateway add the upstream credential, then take it out of the MCP server's pod."
		if !anyStandalone() {
			p.Where, p.WhereLabel = "cluster-gateway", "in-cluster agentgateway policy on the server's backend, then the MCP server's Deployment"
			p.Fragment = "# in an AgentgatewayPolicy whose targetRefs name the server's AgentgatewayBackend\nspec:\n  backend:\n    auth:\n      secretRef:\n        name: <Secret with the upstream credential, in the policy's namespace>\n"
			p.Notes = append(p.Notes, "Try it first with kubectl apply --dry-run=server. After the gateway adds the credential, remove the env variable from the server's Deployment. The app does not change Deployments.")
			return p, nil, nil, nil
		}
		p.Where, p.WhereLabel = "standalone", "standalone agentgateway config (the route's backend), then the MCP server's Deployment in the cluster"
		p.Fragment = "# under the MCP target of the route, in the gateway's config file\npolicies:\n  backendAuth:\n    key:\n      value:\n        file: <path to the token on the gateway's host>\n      location:\n        header:\n          name: <the header the upstream expects>\n"
		p.Notes = append(p.Notes, "After the gateway adds it, remove the env variable from the server's Deployment. The app does not change Deployments.")
		return p, nil, nil, nil
	}
	return nil, nil, nil, &apiError{http.StatusBadRequest, "unknown issue"}
}

func (s *Server) fixPlanHandler(w http.ResponseWriter, r *http.Request) {
	var req fixRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		fail(w, 400, errors.New("invalid JSON"))
		return
	}
	p, _, _, err := s.fixPlan(r.Context(), req, true)
	if err != nil {
		failAPI(w, err)
		return
	}
	writeJSON(w, 200, p)
}

func (s *Server) fixApply(w http.ResponseWriter, r *http.Request) {
	var in struct {
		PreviewToken string `json:"previewToken"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.PreviewToken == "" {
		fail(w, 400, errors.New("previewToken is required: preview the change first"))
		return
	}
	var claim fixClaim
	if !s.auth.open("fix-preview", in.PreviewToken, &claim) {
		fail(w, http.StatusForbidden, errors.New("the preview token is not one this server issued; preview again"))
		return
	}
	if s.auth.now().Unix() >= claim.Exp {
		fail(w, http.StatusConflict, errors.New("the preview has expired; preview again"))
		return
	}
	s.fix.mu.Lock()
	defer s.fix.mu.Unlock()
	p, live, spec, err := s.fixPlan(r.Context(), claim.Req, false)
	if err != nil {
		failAPI(w, err)
		return
	}
	if live == nil || !p.Changed || live.GetResourceVersion() != claim.RV || specHash(spec, live.GetResourceVersion()) != claim.Hash {
		fail(w, http.StatusConflict, errors.New("the agent changed since the preview; preview again"))
		return
	}
	rev := FixRevision{Issue: claim.Req.Issue, Summary: p.Summary}
	res, err := s.fixCommit(r, live, spec, rev)
	if err != nil {
		failAPI(w, err)
		return
	}
	writeJSON(w, 200, res)
}

// fixCommit dry-runs once more, writes, and keeps the spec as it was. The caller holds fix.mu.
func (s *Server) fixCommit(r *http.Request, live *unstructured.Unstructured, spec map[string]any, rev FixRevision) (map[string]any, error) {
	c, err := s.fixClient()
	if err != nil {
		return nil, err
	}
	ns := live.GetNamespace()
	obj := live.DeepCopy()
	obj.Object["spec"] = spec
	if _, err := c.Resource(agentGVR).Namespace(ns).Update(r.Context(), obj, metav1.UpdateOptions{DryRun: []string{metav1.DryRunAll}}); err != nil {
		return nil, &apiError{http.StatusUnprocessableEntity, "the dry run was refused: " + strings.Replace(dryRunText(err), "EgressPolicy", "Agent", 1)}
	}
	prev, _ := live.DeepCopy().Object["spec"].(map[string]any)
	rev.ID, rev.Time, rev.User = randomHex(8), time.Now().UTC(), orDefault(sessionOf(r).Name, sessionOf(r).Sub)
	rev.Kind, rev.Namespace, rev.Name, rev.Previous, rev.Applied = live.GetKind(), ns, live.GetName(), prev, spec
	done, err := c.Resource(agentGVR).Namespace(ns).Update(r.Context(), obj, metav1.UpdateOptions{})
	if err != nil {
		return nil, egressKubeErr("writing the agent", err)
	}
	s.fix.load()
	s.fix.revs = append(s.fix.revs, rev)
	if len(s.fix.revs) > maxFixRevisions {
		s.fix.revs = s.fix.revs[len(s.fix.revs)-maxFixRevisions:]
	}
	s.fix.save()
	log.Printf("fixit: %s applied %q to %s %s/%s (revision %s)", rev.User, rev.Summary, rev.Kind, ns, rev.Name, rev.ID)
	rev.Previous, rev.Applied = nil, nil
	return map[string]any{"applied": true, "revision": rev, "resourceVersion": done.GetResourceVersion()}, nil
}

// fixUndo puts an object's spec back to what it was before a revision.
func (s *Server) fixUndo(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.ID == "" {
		fail(w, 400, errors.New("id is required"))
		return
	}
	s.fix.mu.Lock()
	defer s.fix.mu.Unlock()
	s.fix.load()
	i := slices.IndexFunc(s.fix.revs, func(x FixRevision) bool { return x.ID == in.ID })
	if i < 0 {
		fail(w, http.StatusNotFound, errors.New("no such revision"))
		return
	}
	old := s.fix.revs[i]
	if old.Undone {
		fail(w, http.StatusConflict, errors.New("that change was already undone"))
		return
	}
	if err := s.fixNamespace(old.Namespace); err != nil {
		failAPI(w, err)
		return
	}
	c, err := s.fixClient()
	if err != nil {
		failAPI(w, err)
		return
	}
	live, err := c.Resource(agentGVR).Namespace(old.Namespace).Get(r.Context(), old.Name, metav1.GetOptions{})
	if err != nil {
		failAPI(w, egressKubeErr("reading the agent", err))
		return
	}
	if specHash(live.Object["spec"], "") != specHash(old.Applied, "") {
		fail(w, http.StatusConflict, errors.New("the agent was changed again after this fix, so it is not put back automatically"))
		return
	}
	res, err := s.fixCommit(r, live, deepMap(old.Previous), FixRevision{Issue: old.Issue, Summary: "undo: " + old.Summary, UndoOf: old.ID})
	if err != nil {
		failAPI(w, err)
		return
	}
	// Appending the undo can evict the oldest revision and shift every index.
	for j := range s.fix.revs {
		if s.fix.revs[j].ID == old.ID {
			s.fix.revs[j].Undone = true
			break
		}
	}
	s.fix.save()
	writeJSON(w, 200, res)
}

func (s *Server) fixHistory(w http.ResponseWriter, r *http.Request) {
	s.fix.mu.Lock()
	defer s.fix.mu.Unlock()
	s.fix.load()
	out := []FixRevision{}
	for i := len(s.fix.revs) - 1; i >= 0; i-- {
		x := s.fix.revs[i]
		if !s.Builder.Scope.Has(x.Namespace) {
			continue
		}
		if ns := r.URL.Query().Get("namespace"); ns != "" && x.Namespace != ns {
			continue
		}
		// The specs stay on the server: the list says what was done and by whom.
		x.Previous, x.Applied = nil, nil
		out = append(out, x)
	}
	writeJSON(w, 200, map[string]any{"revisions": out})
}

// fixCheck reads the thing again and says whether the fix is in place.
func (s *Server) fixCheck(w http.ResponseWriter, r *http.Request) {
	var req fixRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		fail(w, 400, errors.New("invalid JSON"))
		return
	}
	out := map[string]any{"issue": req.Issue, "checkedAt": time.Now().UTC()}
	switch req.Issue {
	case "no-tool-rules", "no-rate-limit":
		// The registry is read again now, not from the last answer.
		if _, e := s.Builder.externalWithin(r.Context(), 2*time.Second); e != "" {
			out["error"] = e
		}
		rt, ok := findRoute(req.Target)
		if !ok {
			out["fixed"], out["detail"] = false, "The gateway's summary has no route "+req.Target+" now."
			break
		}
		want := map[string]string{"no-tool-rules": "mcpAuthorization", "no-rate-limit": "localRateLimit"}[req.Issue]
		has := slices.Contains(rt.Policies, want) || (want == "localRateLimit" && slices.Contains(rt.Policies, "remoteRateLimit")) || (want == "mcpAuthorization" && rt.ToolRule)
		out["fixed"], out["policies"] = has, rt.Policies
		out["detail"] = "Route " + rt.ID + " of " + rt.Gateway + " now carries: " + orDefault(strings.Join(rt.Policies, ", "), "no policy") + "."
	case "key-env":
		p, _, _, err := s.fixPlan(r.Context(), req, false)
		if err != nil {
			failAPI(w, err)
			return
		}
		out["fixed"] = !p.Changed
		out["detail"] = map[bool]string{true: "The agent's Harness mounts no provider or upstream key.", false: "Still there. " + p.Summary}[!p.Changed]
	case "bypass", "tool":
		p, _, _, err := s.fixPlan(r.Context(), req, false)
		if err != nil {
			failAPI(w, err)
			return
		}
		out["fixed"] = !p.Changed && len(p.Notes) == 0
		out["detail"] = map[bool]string{true: p.Summary, false: "The agent's spec still needs the change: " + orDefault(p.Summary, strings.Join(p.Notes, " "))}[!p.Changed && len(p.Notes) == 0]
	case "egress":
		rep := s.egressReport(time.Now().UTC(), "24h", req.Namespace)
		granted := false
		want := strings.TrimPrefix(strings.TrimPrefix(req.Target, "http://"), "https://")
		for _, n := range rep.Namespaces {
			// A name just granted has no traffic yet, so the policies themselves are read too.
			for _, pol := range n.Policies {
				for _, raw := range pol.Origins {
					if u, err := url.Parse(raw); err == nil && (u.Host == want || u.Hostname() == want) {
						granted = true
					}
				}
			}
			for _, d := range n.Destinations {
				if d.Host == req.Target || strings.HasPrefix(req.Target, d.Host+":") || d.Host == strings.TrimPrefix(strings.TrimPrefix(req.Target, "http://"), "https://") {
					granted = granted || d.Granted
				}
			}
		}
		out["fixed"] = granted
		out["detail"] = map[bool]string{true: req.Target + " is granted by an EgressPolicy of " + req.Namespace + " now.", false: "No EgressPolicy of " + req.Namespace + " grants " + req.Target + "."}[granted]
	default:
		out["fixed"], out["detail"] = false, "There is nothing to read back for this kind of issue."
	}
	writeJSON(w, 200, out)
}

// FixVerify is one run of an agent's own sample step after a fix.
type FixVerify struct {
	Agent     string     `json:"agent"`
	Running   bool       `json:"running"`
	Phase     string     `json:"phase"`
	StartedAt time.Time  `json:"startedAt"`
	Error     string     `json:"error,omitempty"`
	Steps     []DemoStep `json:"steps"`
	// What the records say since the run started (filled in when read).
	Since map[string]int `json:"since,omitempty"`
}

func (s *Server) agentReady(ctx context.Context, ns, name string) bool {
	c, err := s.fixClient()
	if err != nil {
		return true
	}
	o, err := c.Resource(agentGVR).Namespace(ns).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return false
	}
	for _, cond := range items(o.Object, "status", "conditions") {
		if str(cond, "type") == "Ready" {
			gen, _ := cond["observedGeneration"].(int64)
			return str(cond, "status") == "True" && (gen == 0 || gen == o.GetGeneration())
		}
	}
	return false
}

func (s *Server) fixVerifyStart(w http.ResponseWriter, r *http.Request) {
	var req fixRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		fail(w, 400, errors.New("invalid JSON"))
		return
	}
	steps := []twinStep{}
	for _, t := range twinSteps {
		if sampleNamespace != "" && s.Builder.Scope.Has(req.Namespace) && t.agent == req.Agent && req.Namespace == sampleNamespace {
			steps = append(steps, t)
		}
	}
	if len(steps) == 0 {
		fail(w, http.StatusConflict, errors.New("no test request is defined for this agent. Send it a request yourself, then use Check again"))
		return
	}
	c, ok := demoSettings()
	if !ok {
		fail(w, 503, errors.New("the demo login is not mounted (see connect-demo.sh)"))
		return
	}
	s.fix.mu.Lock()
	if s.fix.verify == nil {
		s.fix.verify = map[string]*FixVerify{}
	}
	if v := s.fix.verify[req.Agent]; v != nil && v.Running {
		s.fix.mu.Unlock()
		fail(w, 429, errors.New("a run for this agent is already going"))
		return
	}
	v := &FixVerify{Agent: req.Agent, Running: true, Phase: "waiting for the agent to be ready", StartedAt: time.Now().UTC()}
	for _, t := range steps {
		v.Steps = append(v.Steps, DemoStep{Name: t.agent + ": " + t.name, Expect: t.expect, State: "waiting", Group: t.group, Twin: t.twin, Agent: t.agent})
	}
	initial := *v
	initial.Steps = slices.Clone(v.Steps)
	s.fix.verify[req.Agent] = v
	s.fix.mu.Unlock()
	set := func(f func(*FixVerify)) { s.fix.mu.Lock(); f(v); s.fix.mu.Unlock() }
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Minute)
		defer cancel()
		defer set(func(v *FixVerify) { v.Running = false })
		// After a change to the Agent, kagent builds its sandbox again.
		for start := time.Now(); !s.agentReady(ctx, req.Namespace, req.Agent); {
			if time.Since(start) > 8*time.Minute {
				set(func(v *FixVerify) { v.Error = "the agent did not become ready in 8 minutes" })
				return
			}
			time.Sleep(5 * time.Second)
		}
		token, err := c.token(ctx)
		if err != nil {
			set(func(v *FixVerify) { v.Error = err.Error() })
			return
		}
		set(func(v *FixVerify) { v.Phase = "asking the agent" })
		for i, t := range steps {
			trace := randomHex(16)
			set(func(v *FixVerify) { v.Steps[i].State, v.Steps[i].TraceID = "running", trace })
			code, state, answer, err := c.askTask(ctx, "/agents/"+sampleNamespace+"/"+t.agent+"/", token, trace, t.text)
			st, note := t.judge(code, state, answer, err)
			// The answer alone does not say whether the issue is gone (a bypassing agent answers too):
			// the records since the run began and Check again do. The step only says the agent answered.
			if st == "ok" {
				note = "the agent answered as the sample expects (" + t.expect + ")"
			}
			set(func(v *FixVerify) {
				v.Steps[i].Status, v.Steps[i].State, v.Steps[i].Note = code, map[string]string{"ok": "answered", "failed": "different"}[st], note
			})
		}
		set(func(v *FixVerify) { v.Phase = "done" })
	}()
	writeJSON(w, 202, initial)
}

func (s *Server) fixVerifyGet(w http.ResponseWriter, r *http.Request) {
	agent := r.URL.Query().Get("agent")
	s.fix.mu.Lock()
	v := s.fix.verify[agent]
	var out FixVerify
	if v != nil {
		out = *v
		out.Steps = slices.Clone(v.Steps)
	}
	s.fix.mu.Unlock()
	if v == nil {
		fail(w, http.StatusNotFound, errors.New("no run for this agent"))
		return
	}
	// The records that arrived since the run began, for this agent.
	out.Since = map[string]int{"records": 0, "bypass": 0, "blocked": 0, "gateway": 0, "egressBlocked": 0, "egressAllowed": 0}
	for _, e := range s.Builder.visibility().Events(s.Builder.Store.Recent(maxEvents)) {
		if (e.Actor != agent && e.Agent != agent) || e.Ts.Before(out.StartedAt) {
			continue
		}
		out.Since["records"]++
		blocked := e.Verdict == VerdictBlock
		switch {
		case e.Bypass != "":
			out.Since["bypass"]++
		case e.Stage == "egress" && blocked:
			out.Since["egressBlocked"]++
		case e.Stage == "egress":
			out.Since["egressAllowed"]++
		case strings.HasPrefix(e.Hop, "agent>gateway"):
			out.Since["gateway"]++
			if blocked {
				out.Since["blocked"]++
			}
		}
	}
	writeJSON(w, 200, out)
}

func (s *Server) fixRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/fixit/plan", guard(s.fixPlanHandler))
	mux.HandleFunc("POST /api/fixit/check", guard(s.fixCheck))
	mux.HandleFunc("POST /api/fixit/apply", s.auth.admin(s.fixApply))
	mux.HandleFunc("POST /api/fixit/undo", s.auth.admin(s.fixUndo))
	mux.HandleFunc("GET /api/fixit/history", s.fixHistory)
	mux.HandleFunc("POST /api/fixit/verify", guard(s.auth.admin(s.fixVerifyStart)))
	mux.HandleFunc("GET /api/fixit/verify", s.fixVerifyGet)
}
