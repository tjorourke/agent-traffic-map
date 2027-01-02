package main

// How each agent proves who it is to the model listener, and what the gateway
// keys on that identity. An agent calls with its Agent Substrate actor token; the
// gateway's agentid plugin asks kagent which agent the token belongs to and logs
// <namespace>/<name>, the agent's UID and its session on every model call. Read
// from the agent's ModelConfig, the RemoteMCPServers in its tool list, the
// gateway's access records and the registered gateway's own summary. Only names,
// audiences and limit figures are used; no token or key is read.

import (
	"maps"
	"net/url"
	"os"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
)

const (
	authActorJWT  = "actorJwt"
	authSharedKey = "sharedKey"
	authDirect    = "direct"

	// The audience kagent's AgentIdentityService asks for. A token without it
	// cannot be resolved to an agent, and the gateway answers 403.
	resolveAudience = "kagent-agent-info"
	// The gateway plugin that resolves an actor token to its agent, and the value
	// of agent_source on a call it resolved.
	agentIDPlugin = "agentid"
)

// agentIdentity is what an agent's spec says about its model credentials.
type agentIdentity struct {
	ModelConfig string
	LLMAuth     string   // actorJwt | sharedKey | direct | ""
	Audiences   []string // the ModelConfig's actorJwt audiences
	Gateway     string   // the registered gateway its model URL is on, when one is
	// MCPAudiences maps each RemoteMCPServer in its tool list that carries an
	// actorJwt to that server's audiences.
	MCPAudiences map[string][]string
}

func stringList(v any) []string {
	out := []string{}
	list, _ := v.([]any)
	for _, x := range list {
		if s, ok := x.(string); ok && s != "" {
			out = append(out, s)
		}
	}
	return out
}

// onGateway says whether a model URL is an agentgateway listener.
func onGateway(base string) bool {
	return gatewayURL(base)
}

// identities resolves every agent's ModelConfig (inline, or through its
// AgentTemplate) and reads the identity it calls the model with. Keys are
// namespace/name.
func identities(l Lister) map[string]agentIdentity {
	templates, models, servers := map[string]map[string]any{}, map[string]map[string]any{}, map[string][]string{}
	for _, o := range l.List("agenttemplates") {
		templates[o.GetNamespace()+"/"+o.GetName()] = o.Object
	}
	for _, o := range l.List("modelconfigs") {
		models[o.GetNamespace()+"/"+o.GetName()] = o.Object
	}
	for _, o := range l.List("mcpservers") {
		if a := stringList(asMap(asMap(o.Object["spec"])["actorJwt"])["audiences"]); len(a) > 0 {
			servers[o.GetNamespace()+"/"+o.GetName()] = a
		}
	}
	out := map[string]agentIdentity{}
	for _, o := range l.List("agents") {
		ns := o.GetNamespace()
		t := templates[ns+"/"+str(o.Object, "spec", "template", "ref", "name")]
		id := agentIdentity{ModelConfig: modelConfigName(o.Object, t), Audiences: []string{}, MCPAudiences: map[string][]string{}}
		if m := models[ns+"/"+id.ModelConfig]; m != nil {
			base := modelBase(m)
			spec := asMap(m["spec"])
			_, actor := spec["actorJwt"].(map[string]any)
			id.Audiences = stringList(asMap(spec["actorJwt"])["audiences"])
			switch {
			case !onGateway(base):
				id.LLMAuth = authDirect
			case actor:
				id.LLMAuth = authActorJWT
			case str(m, "spec", "apiKeySecret") != "":
				id.LLMAuth = authSharedKey
			}
			if u, err := url.Parse(base); err == nil {
				id.Gateway = currentRegistry().byEndpoint[urlAddress(u)]
			}
		}
		tools := items(o.Object, "spec", "template", "inline", "tools")
		if len(tools) == 0 && t != nil {
			tools = items(t, "spec", "tools")
		}
		for _, x := range tools {
			name := str(x, "mcp", "server", "name")
			if a := servers[ns+"/"+name]; a != nil {
				id.MCPAudiences[name] = a
			}
		}
		out[ns+"/"+o.GetName()] = id
	}
	return out
}

// V5Limit is one rate limit or budget of the gateway that counts an agent's
// model calls.
type V5Limit struct {
	Kind string `json:"kind"`           // rateLimit | budget
	Name string `json:"name,omitempty"` // a budget's name
	// Scope says whose calls share the count: agent (this agent alone, under a rule
	// written for it), each-agent (this agent alone, under the rule every agent
	// gets), all-actor-tokens (every caller with an actor token), atespace (every
	// agent of its atespace).
	Scope   string `json:"scope"`
	Subject string `json:"subject,omitempty"`
	Amount  int64  `json:"amount"`
	Unit    string `json:"unit"`   // requests | tokens
	Window  string `json:"window"` // 1m, 24h
	Gateway string `json:"gateway"`
}

var (
	// agentid.agent is the <namespace>/<name> the agentid plugin resolved.
	celAgentKey  = regexp.MustCompile(`\bagentid\.agent\b`)
	celAgentIs   = regexp.MustCompile(`\bagentid\.agent\s*==\s*"([^"]+)"`)
	celNamespace = regexp.MustCompile(`agentid\.agent\.startsWith\(\s*jwt\["actor\.ate\.dev"\]\.atespace\s*\+\s*"/"\s*\)`)
)

// rateScope reads what a rate limit's key expression counts by. An expression
// that mentions agentid.agent counts per agent; one that compares it with a
// name counts that one agent.
func rateScope(key string) (scope, subject string) {
	switch {
	case strings.Contains(key, "apiKey."):
		return "key", ""
	case celAgentKey.MatchString(key):
		if m := celAgentIs.FindStringSubmatch(key); m != nil {
			return "agent", m[1]
		}
		return "each-agent", ""
	case strings.Contains(key, "jwt."):
		return "all-actor-tokens", ""
	}
	return "", ""
}

// shortWindow writes a duration the way a person would: 1m0s is 1m, 24h0m0s is 24h.
func shortWindow(s string) string {
	d, err := time.ParseDuration(s)
	if err != nil || d <= 0 {
		return s
	}
	out := d.String()
	for _, z := range []string{"m0s", "h0m"} {
		if strings.HasSuffix(out, z) {
			out = strings.TrimSuffix(out, z[1:])
		}
	}
	return out
}

// limitsFor lists the gateway's rate limits and budgets that count this agent's
// model calls. They only apply to a caller with an actor token. subject is the
// agent as the gateway names it, <namespace>/<name>; its atespace is its
// namespace.
func limitsFor(id agentIdentity, subject, atespace string, gateways []GatewayState) []V5Limit {
	out := []V5Limit{}
	if id.LLMAuth != authActorJWT {
		return out
	}
	for _, g := range gateways {
		if g.Summary == nil || g.Summary.LLM == nil || (id.Gateway != "" && id.Gateway != g.Name) {
			continue
		}
		for _, r := range g.Summary.LLM.RateLimits {
			scope, who := rateScope(r.Key)
			switch {
			case scope == "agent" && who == subject, scope == "each-agent" && subject != "":
				who = subject
			case scope == "all-actor-tokens":
				who = ""
			default:
				continue
			}
			out = append(out, V5Limit{Kind: "rateLimit", Scope: scope, Subject: who, Amount: r.Max, Unit: r.Type, Window: shortWindow(r.Interval), Gateway: g.Name})
		}
		for _, b := range g.Summary.LLM.Budgets {
			l := V5Limit{Kind: "budget", Name: b.Name, Amount: b.Amount, Unit: b.Unit, Window: shortWindow(b.Window), Gateway: g.Name}
			agent, byAgent := b.Subject["agent"]
			space, bySpace := b.Subject["atespace"]
			switch {
			case byAgent && subject != "" && agent == "*":
				l.Scope, l.Subject = "each-agent", subject
			case byAgent && subject != "" && agent == subject:
				l.Scope, l.Subject = "agent", subject
			case bySpace && atespace != "" && (space == "*" || space == atespace):
				l.Scope, l.Subject = "atespace", atespace
			default:
				continue
			}
			out = append(out, l)
		}
	}
	rank := map[string]int{"agent": 0, "each-agent": 1, "atespace": 2, "all-actor-tokens": 3}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Kind != b.Kind {
			return a.Kind > b.Kind // rate limits, then budgets
		}
		if rank[a.Scope] != rank[b.Scope] {
			return rank[a.Scope] < rank[b.Scope]
		}
		return a.Unit < b.Unit
	})
	return out
}

// V5Identity is who an agent is to the gateway, and what the gateway holds it to.
type V5Identity struct {
	Subject string `json:"subject"`       // <namespace>/<name>: what the gateway's limits and budgets are keyed on
	UID     string `json:"uid,omitempty"` // the Agent object's Kubernetes UID
	// What the gateway logged on the agent's latest model call in the window.
	GatewayUID string     `json:"gatewayUid,omitempty"` // agent_uid, as kagent resolved it
	Session    string     `json:"session,omitempty"`    // agent_session: the kagent session id
	Actor      string     `json:"actor,omitempty"`      // the token subject: actor/<atespace>/<sandbox>
	Issuer     string     `json:"issuer,omitempty"`
	SpiffeID   string     `json:"spiffeId,omitempty"`   // from k8s-credential-provider, when a record carries it
	SpiffeSeen *time.Time `json:"spiffeSeen,omitempty"` // when that record was written
	// SpiffeDerived is set when no record carries this actor's SPIFFE ID in full: it is then the
	// trust domain k8s-credential-provider logged for another actor, and this actor's token subject.
	SpiffeDerived bool       `json:"spiffeDerived,omitempty"`
	Source        string     `json:"source"` // agentid | apiKey | direct | "" (nothing seen)
	SourceText    string     `json:"sourceText"`
	Key           string     `json:"key,omitempty"` // the API key name, when Source is apiKey
	Resolved      int        `json:"resolved"`      // model calls in the window the gateway resolved to this agent
	Seen          *time.Time `json:"seen,omitempty"`
	// What its spec says.
	ModelConfig string   `json:"modelConfig,omitempty"`
	LLMAuth     string   `json:"llmAuth,omitempty"` // actorJwt | sharedKey | direct
	Audiences   []string `json:"audiences"`
	Gateway     string   `json:"gateway,omitempty"`
	// Admission is the gateway's rule on who may call as this agent, when it has one.
	Admission string    `json:"admission,omitempty"`
	Limits    []V5Limit `json:"limits"`

	mcpAudiences map[string][]string
}

const (
	sourceAgentID = "kagent ResolveAgentIdentity via the agentid gateway plugin"
	admissionRule = "The gateway only admits a call when the namespace kagent resolves for the agent equals the atespace in its token."
)

// agentIdentities builds each agent's identity: its spec, the gateway's limits
// for it, and what the gateway logged on its latest model call in the window.
// Keys are agent names, as the rest of the model uses them.

// inferLocalIssuer returns the actor JWT issuer for the local Kubernetes cluster.
// It checks LOCAL_ISSUER first, then matches an event's agent_uid against local
// Agent metadata.uid values, and finally falls back to a sole workload issuer
// observed for local agents.
func inferLocalIssuer(in v5Input) string {
	if in.clusters.LocalIssuer != "" {
		return in.clusters.LocalIssuer
	}
	if v := strings.TrimRight(os.Getenv("LOCAL_ISSUER"), "/"); v != "" {
		return v
	}
	localUIDs := map[string]bool{}
	for _, o := range in.lister.List("agents") {
		if u := string(o.GetUID()); u != "" {
			localUIDs[u] = true
		}
	}
	var best string
	var bestTs time.Time
	for _, e := range in.events {
		if e.Issuer != "" && e.AgentUID != "" && localUIDs[e.AgentUID] && !e.Ts.Before(bestTs) {
			best, bestTs = e.Issuer, e.Ts
		}
	}
	if best != "" {
		return best
	}
	localNames := map[string]bool{}
	for _, a := range in.agents {
		localNames[a.Name] = true
	}
	seen := map[string]bool{}
	for _, e := range in.events {
		if e.Issuer != "" && e.AgentSource == agentIDPlugin && localNames[e.Actor] {
			seen[e.Issuer] = true
		}
	}
	if len(seen) == 1 {
		for iss := range seen {
			return iss
		}
	}
	return ""
}

// shortInstance returns a concise instance label from an issuer URL or SPIFFE ID,
// matching web/public/v5/model.js shortInst.
func shortInstance(iss string) string {
	if iss == "" {
		return ""
	}
	if u, err := url.Parse(iss); err == nil && u.Hostname() != "" {
		parts := strings.Split(u.Hostname(), ".")
		if parts[0] != "" {
			return parts[0]
		}
		return u.Hostname()
	}
	s := strings.TrimPrefix(iss, "spiffe://")
	if i := strings.IndexByte(s, '/'); i > 0 {
		s = s[:i]
	}
	return s
}

// isRemoteInstanceEvent reports whether an event came from a kagent/Substrate
// instance other than the local cluster.
func isRemoteInstanceEvent(e Event, localIssuer string, localUIDs map[string]bool, localAgent *V5Identity) bool {
	if e.Issuer == "" || (e.AgentSource != agentIDPlugin && e.AgentID == "") {
		return false
	}
	if localIssuer != "" && strings.TrimRight(e.Issuer, "/") != strings.TrimRight(localIssuer, "/") {
		return true
	}
	if localAgent != nil && localAgent.UID != "" && e.AgentUID != "" && e.AgentUID != localAgent.UID && !localUIDs[e.AgentUID] {
		return true
	}
	return false
}

func agentIdentities(in v5Input) map[string]*V5Identity {
	from := in.now.Add(-in.window)
	specs, uids := identities(in.lister), map[string]string{}
	for _, o := range in.lister.List("agents") {
		uids[o.GetNamespace()+"/"+o.GetName()] = string(o.GetUID())
	}
	admits := map[string]bool{}
	for _, g := range in.external {
		admits[g.Name] = g.Summary != nil && g.Summary.LLM != nil && g.Summary.LLM.NamespaceRule
	}
	out := map[string]*V5Identity{}
	for _, a := range in.agents {
		subject := a.Namespace + "/" + a.Name
		spec := specs[subject]
		id := &V5Identity{Subject: subject, UID: uids[subject], ModelConfig: spec.ModelConfig, LLMAuth: spec.LLMAuth, Audiences: orEmpty(spec.Audiences),
			Gateway: spec.Gateway, Limits: limitsFor(spec, subject, a.Namespace, in.external), mcpAudiences: spec.MCPAudiences}
		if spec.LLMAuth == authActorJWT {
			for name, ok := range admits {
				if ok && (spec.Gateway == "" || spec.Gateway == name) {
					id.Admission = admissionRule
				}
			}
		}
		out[a.Name] = id
	}
	latest, spiffe, issAt := map[string]time.Time{}, map[string]time.Time{}, map[string]time.Time{}
	// The actors' trust domain, from the newest credential record of any actor, whatever its age.
	trustDomain, trustSeen := "", time.Time{}
	localIssuer := inferLocalIssuer(in)
	localUIDs := map[string]bool{}
	for _, o := range in.lister.List("agents") {
		if u := string(o.GetUID()); u != "" {
			localUIDs[u] = true
		}
	}
	for _, e := range in.events {
		if td := spiffeTrustDomain(e.SpiffeID); td != "" && !e.Ts.Before(trustSeen) {
			trustDomain, trustSeen = td, e.Ts
		}
		id := out[e.Actor]
		if id == nil || e.Ts.Before(from) || isRemoteInstanceEvent(e, localIssuer, localUIDs, id) {
			continue
		}
		if e.Issuer != "" && !e.Ts.Before(issAt[e.Actor]) {
			issAt[e.Actor], id.Issuer = e.Ts, e.Issuer
		}
		if e.SpiffeID != "" && !e.Ts.Before(spiffe[e.Actor]) {
			at := e.Ts
			spiffe[e.Actor], id.SpiffeID, id.SpiffeSeen = e.Ts, e.SpiffeID, &at
		}
		// An agent whose ModelConfig points past the gateway is identified by nobody,
		// whatever an older call of its that did go through carried.
		if e.FlowType != FlowLLM || !strings.HasPrefix(e.Hop, "agent>gateway") || id.LLMAuth == authDirect {
			continue
		}
		if e.AgentSource == agentIDPlugin {
			id.Resolved++
		}
		if e.Ts.Before(latest[e.Actor]) || (e.AgentSource == "" && e.Key == "") {
			continue
		}
		ts := e.Ts
		latest[e.Actor], id.Seen = ts, &ts
		id.GatewayUID, id.Session, id.Key, id.Actor = e.AgentUID, e.AgentSession, "", ""
		if e.Session != "" && e.Atespace != "" {
			id.Actor = "actor/" + e.Atespace + "/" + e.Session
		}
		if e.AgentSource == agentIDPlugin {
			id.Source, id.SourceText = agentIDPlugin, sourceAgentID
		} else if e.Key != "" {
			id.Source, id.Key, id.SourceText = "apiKey", e.Key, "API key "+e.Key
		} else {
			id.Source, id.SourceText = e.AgentSource, e.AgentSource
		}
	}
	for _, id := range out {
		// An actor's SPIFFE ID is its trust domain and its token subject. k8s-credential-provider only
		// logs it when it resolves a credential, which an agent on an actor token never asks for.
		if id.SpiffeID == "" && id.Actor != "" && trustDomain != "" {
			id.SpiffeID, id.SpiffeDerived = "spiffe://"+trustDomain+"/"+id.Actor, true
		}
		if id.Source != "" {
			continue
		}
		switch id.LLMAuth {
		case authDirect:
			id.Source, id.SourceText = authDirect, "None: its model calls do not go through agentgateway, so no gateway identifies it."
		case authActorJWT:
			id.SourceText = "No model call in this window names how it was identified. Its ModelConfig sends an actor token, which the agentid gateway plugin resolves through kagent."
		case authSharedKey:
			id.SourceText = "No model call in this window names how it was identified. Its ModelConfig holds a gateway API key."
		default:
			id.SourceText = "No model call in this window, and its ModelConfig was not read."
		}
	}
	return out
}

// spiffeTrustDomain is the trust domain of an actor's SPIFFE ID, or "" for anything else.
func spiffeTrustDomain(id string) string {
	rest, ok := strings.CutPrefix(id, "spiffe://")
	if !ok {
		return ""
	}
	td, path, _ := strings.Cut(rest, "/")
	if td == "" || !strings.HasPrefix(path, "actor/") {
		return ""
	}
	return td
}

// V5Check is one identity check and whether it passes, so that a clean result is
// shown and not only a missing advisory. Unknown is set when what the check
// needs could not be read: it then neither passes nor fails.
type V5Check struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	OK      bool   `json:"ok"`
	Unknown bool   `json:"unknown,omitempty"`
	Failing int    `json:"failing"`
	Detail  string `json:"detail"`
}

// sharedKeys lists the key names a gateway still accepts that agents call with:
// a key seen on an agent's model call in the window, or a key the registry lists
// for the cluster while an agent's ModelConfig still holds a gateway key. A named
// key that only a caller that is not an agent uses is neither.
func sharedKeys(v V5, events []Event) (keys []string, callers map[string][]string) {
	callers = map[string][]string{}
	isAgent, holders := map[string]bool{}, map[string]string{} // holder -> its gateway
	for _, a := range v.Agents {
		if a.ID == outsiders || a.Identity == nil {
			continue
		}
		isAgent[a.ID] = true
		if a.Identity.LLMAuth == authSharedKey {
			holders[a.ID] = a.Identity.Gateway
		}
	}
	from := v.GeneratedAt.Add(-v5Ranges[v.Range])
	seen := map[string][]string{}
	for _, e := range events {
		if e.Key != "" && isAgent[e.Actor] && !e.Ts.Before(from) && strings.HasPrefix(e.Hop, "agent>gateway") {
			seen[e.Key] = addUnique(seen[e.Key], e.Actor)
		}
	}
	for _, g := range currentRegistry().list {
		if g.Summary == nil || g.Summary.LLM == nil {
			continue
		}
		for _, k := range g.Summary.LLM.Keys {
			who := slices.Clone(seen[k])
			if slices.Contains(g.Keys, k) {
				for a, gw := range holders {
					if gw == "" || gw == g.Name {
						who = addUnique(who, a)
					}
				}
			}
			if len(who) == 0 || slices.Contains(keys, k) {
				continue
			}
			sort.Strings(who)
			keys, callers[k] = append(keys, k), who
		}
	}
	sort.Strings(keys)
	return keys, callers
}

// identityChecks are the four checks on how agents authenticate to the model
// listener. Each returns its advisories; the check passes when it returns none.
// Several agents sharing one ModelConfig is the design, and is not a finding:
// the token names the actor and kagent says which agent that is.
func identityChecks(v V5, events []Event, rng string) ([]Advisory, []V5Check) {
	rng = orDefault(map[string]string{"1h": "the last hour", "24h": "the last 24 hours", "7d": "the last 7 days"}[rng], rng)
	out, checks := []Advisory{}, []V5Check{}
	done := func(id, title string, found []Advisory, pass, fail string) *V5Check {
		c := V5Check{ID: id, Title: title, OK: len(found) == 0, Failing: len(found), Detail: pass}
		if !c.OK {
			c.Detail = fail
		}
		checks = append(checks, c)
		out = append(out, found...)
		return &checks[len(checks)-1]
	}
	real := []V5Agent{}
	for _, a := range v.Agents {
		if a.ID != outsiders && a.Identity != nil {
			real = append(real, a)
		}
	}
	// What the registered gateways say about their model listener: the ones agents
	// send an actor token to. An agent whose gateway is not known may use any.
	using := map[string]bool{}
	for _, a := range real {
		if a.Identity.LLMAuth == authActorJWT {
			using[a.Identity.Gateway] = true
		}
	}
	read, plugin := 0, 0
	for _, g := range currentRegistry().list {
		if len(using) > 0 && !using[""] && !using[g.Name] {
			continue
		}
		if g.Summary != nil && g.Summary.LLM != nil {
			read++
			if slices.Contains(g.Summary.LLM.Plugins, agentIDPlugin) {
				plugin++
			}
		}
	}

	// 1. A ModelConfig that holds a gateway API key: every agent with it looks the same.
	found := []Advisory{}
	for _, a := range real {
		if len(a.GatewayKey) == 0 && a.Identity.LLMAuth != authSharedKey {
			continue
		}
		before := "Its ModelConfig holds the gateway's own client key in apiKeySecret. It opens agentgateway and no provider."
		if len(a.GatewayKey) > 0 {
			before = "env " + strings.Join(a.GatewayKey, ", ") + " holds the gateway's own client key. It opens agentgateway and no provider."
		}
		found = append(found, Advisory{Who: a.ID, Kind: "Credentials", Sev: 3, Loc: "both",
			Title:    "Shared gateway key",
			Desc:     "Shared gateway key: the gateway can only tell this agent apart by key name; an actor token would remove the key.",
			Before:   before,
			After:    "Its ModelConfig sets actorJwt with the audiences the gateway requires and " + resolveAudience + ", and no apiKeySecret. The gateway verifies the token, asks kagent which agent it belongs to, and the agent holds no key.",
			Evidence: "ModelConfig pointing at agentgateway; no value is read",
			YAML:     actorJwtSnippet(a.Namespace, orDefault(a.Identity.ModelConfig, "<model config>"))})
	}
	done("shared-key", "Shared gateway key", found, "No agent's ModelConfig holds a gateway API key.", plural(len(found), "agent")+" still call the model with a gateway API key.")

	// 2. An actor token the gateway cannot resolve to an agent: the token lacks the
	// audience kagent asks for, or the gateway runs no agentid plugin.
	found = []Advisory{}
	tokens := 0
	for _, a := range real {
		if a.Identity.LLMAuth != authActorJWT {
			continue
		}
		tokens++
		if slices.Contains(a.Identity.Audiences, resolveAudience) {
			continue
		}
		found = append(found, Advisory{Who: a.ID, Kind: "Identity", Sev: 3, Loc: "kagent",
			Title:  "Actor token cannot be resolved to its agent",
			Desc:   "Its token lacks the " + resolveAudience + " audience, so kagent will not say which agent it belongs to and the gateway answers 403.",
			Before: "The actorJwt audiences of ModelConfig " + a.Identity.ModelConfig + " are " + orDefault(strings.Join(a.Identity.Audiences, ", "), "empty") + ".",
			After:  "The audiences include " + resolveAudience + ".", Evidence: "ModelConfig " + a.Identity.ModelConfig + " in " + a.Namespace,
			YAML: actorJwtSnippet(a.Namespace, a.Identity.ModelConfig)})
	}
	unresolved := len(found)
	if tokens > 0 && read > 0 && plugin < read {
		found = append(found, Advisory{Who: "wide", Kind: "Identity", Sev: 3, Loc: "agentgateway",
			Title:    "Gateway has no agentid plugin",
			Desc:     "Agents call with an actor token, and nothing at the gateway resolves it to an agent: its limits, budgets and request log cannot name the agent.",
			Before:   "The model listener's plugins do not include " + agentIDPlugin + ".",
			After:    "llm.policies.plugins lists the " + agentIDPlugin + " plugin, which asks kagent's AgentIdentityService for the agent behind each token.",
			Evidence: "plugin names from the gateway's configuration; " + plural(tokens, "agent") + " with an actorJwt ModelConfig"})
	}
	pass := "Every actorJwt ModelConfig carries the " + resolveAudience + " audience, and the gateway runs the " + agentIDPlugin + " plugin."
	fail := []string{}
	if unresolved > 0 {
		fail = append(fail, plural(unresolved, "agent")+" with an actor token that lacks the "+resolveAudience+" audience")
	}
	if len(found) > unresolved {
		fail = append(fail, "the gateway runs no "+agentIDPlugin+" plugin")
	}
	c := done("agent-resolvable", "Actor token resolves to its agent", found, pass, strings.Join(fail, "; ")+".")
	if c.OK && read == 0 {
		c.Detail = "Every actorJwt ModelConfig carries the " + resolveAudience + " audience. The gateway's plugin list was not read, so the " + agentIDPlugin + " plugin is not confirmed."
		c.Unknown = tokens > 0
	}
	if c.OK && tokens == 0 {
		c.Detail = "No agent's ModelConfig uses an actor token, so there is nothing to resolve."
	}

	// 3. One audience accepted by both the model listener and an MCP server.
	found = []Advisory{}
	for _, a := range real {
		reused := []string{}
		for _, server := range slices.Sorted(maps.Keys(a.Identity.mcpAudiences)) {
			for _, aud := range a.Identity.mcpAudiences[server] {
				if slices.Contains(a.Identity.Audiences, aud) {
					reused = addUnique(reused, aud+" (RemoteMCPServer "+server+")")
				}
			}
		}
		if len(reused) == 0 {
			continue
		}
		found = append(found, Advisory{Who: a.ID, Kind: "Identity", Sev: 2, Loc: "kagent",
			Title:  "Audience reused across LLM and MCP",
			Desc:   "A token minted for the model listener is also accepted by an MCP server, and the other way round.",
			Before: "The same audience is in the ModelConfig's actorJwt and in " + strings.Join(reused, ", ") + ".",
			After:  "The model token and each MCP token carry different audiences.", Evidence: "ModelConfig " + a.Identity.ModelConfig + " and the RemoteMCPServers in the agent's tools"})
	}
	done("audience-reuse", "Audience reused across LLM and MCP", found, "No agent uses one audience for both its model token and an MCP token.", plural(len(found), "agent")+" with one audience on both.")

	// 4. A key the gateway still accepts that agents called with.
	found = []Advisory{}
	if keys, callers := sharedKeys(v, events); len(keys) > 0 {
		who := []string{}
		for _, k := range keys {
			who = append(who, k+" ("+plural(len(callers[k]), "agent")+")")
		}
		found = append(found, Advisory{Who: "wide", Kind: "Credentials", Sev: 3, Loc: "agentgateway",
			Title:    "Gateway still lists " + plural(len(keys), "shared key"),
			Desc:     "A key that agents called with is still accepted, so anything that holds it can call as any of them.",
			Before:   "The model listener's apiKey list still has " + strings.Join(who, ", ") + ".",
			After:    "The key is removed from the gateway and its Secret deleted. Agents call with their actor token.",
			Evidence: "the gateway's apiKey names, and the key name on agents' model calls in " + rng})
	}
	c = done("gateway-shared-key", "Gateway still lists a shared key", found, "No key in the gateway's apiKey list was used by an agent in "+rng+".", "The gateway still accepts a key that agents called with.")
	if c.OK && read == 0 {
		c.Detail, c.Unknown = "Not checked: no registered gateway reports its apiKey names.", true
	}
	return out, checks
}

// actorJwtSnippet is the part of a ModelConfig that makes its agents call the
// model listener with their own actor token. Agents may share the ModelConfig:
// the token names the actor, and kagent tells the gateway which agent that is.
func actorJwtSnippet(ns, name string) string {
	return `apiVersion: api.kagent.dev/v1alpha3
kind: ModelConfig
metadata:
  name: ` + name + `
  namespace: ` + ns + `
spec:
  # keep provider, model and baseUrl as they are; remove apiKeySecret
  actorJwt:
    audiences:
      - <audience from listener configuration>
      - ` + resolveAudience + `
    expirationSeconds: 900
`
}
