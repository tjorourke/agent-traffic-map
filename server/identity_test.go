package main

import (
	"slices"
	"strings"
	"testing"
	"time"
)

// A gateway registered with one address, whose own summary reports the model
// listener on two ports: plain on 45371 and TLS on 45383.
func twoPortGateway(ports ...string) []GatewayState {
	s := &AGWSummary{}
	for i, p := range ports {
		s.Listeners = append(s.Listeners, AGWListener{Port: p, Name: []string{"cli", "cli-tls", "orchard"}[i%3],
			Routes: []AGWRoute{{Name: "llm:request", Backends: []string{"/llm:router"}}}})
	}
	s.Backends = []AGWBackend{{Name: "llm:router", Kind: "llmRouter"}}
	return []GatewayState{{ExternalGateway: ExternalGateway{Name: "gw", TrafficURL: "http://router.example.internal:45371", Listeners: []string{"cli"}}, Summary: s}}
}

func egressLine(endpoint, path string) map[string]string {
	host := bareHost(endpoint)
	return map[string]string{"ate.actor.name": "session-1", "ate.atespace": "orchard", "http.host": host, "endpoint": endpoint,
		"http.path": path, "http.method": "POST", "http.status": "200", "span.id": endpoint + path}
}

// The gateway's ports come from the gateway. A call to any listener it reports is
// not a bypass, and a call to the model's own address still is.
func TestGatewayPortsComeFromItsSummary(t *testing.T) {
	bypass := func(endpoint, path string) string {
		e, ok := egressEvent(time.Now(), egressLine(endpoint, path))
		if !ok {
			t.Fatalf("%s: no event", endpoint)
		}
		return e.Bypass
	}
	withRegistry(t, twoPortGateway("45371", "45383"))
	for endpoint, want := range map[string]string{
		"router.example.internal:45371":                 "",      // the address the registry lists
		"router.example.internal:45383":                 "",      // a listener only the gateway's summary names
		"mock-llm.example-pairs.svc.cluster.local:8120": FlowLLM, // the mock's own address
		"router.example.internal:11434":                 FlowLLM, // the same host, not a listener
		"models.public.example:443":                     FlowLLM,
	} {
		if got := bypass(endpoint, "/v1/chat/completions"); got != want {
			t.Errorf("%s: bypass %q, want %q", endpoint, got, want)
		}
	}
	if g := currentRegistry().byEndpoint["router.example.internal:45383"]; g != "gw" {
		t.Errorf("the listener's address belongs to %q", g)
	}

	// The port set changes: 45383 goes and nothing in the registry is edited.
	setRegistry(twoPortGateway("45371"))
	if bypass("router.example.internal:45371", "/v1/chat/completions") != "" || bypass("router.example.internal:45383", "/v1/chat/completions") != FlowLLM {
		t.Error("after 45383 was removed, 45371 must be the gateway and 45383 must not")
	}
	// A listener moves to a port the registry never listed.
	setRegistry(twoPortGateway("19000"))
	if bypass("router.example.internal:19000", "/v1/chat/completions") != "" {
		t.Error("a new listener port was not recognised")
	}

	// The summary cannot be read: the addresses listed by hand still count, and so
	// do the ports of the last summary that was read.
	down := twoPortGateway()
	down[0].Summary, down[0].Error = nil, "admin URL not reachable"
	down[0].TrafficURLs = []string{"https://router.example.internal:45381"}
	setRegistry(down)
	if bypass("router.example.internal:45371", "/v1/chat/completions") != "" || bypass("router.example.internal:45381", "/mcp/web/") != "" {
		t.Error("hand-listed addresses must work without a summary")
	}
	if bypass("router.example.internal:45383", "/v1/chat/completions") != FlowLLM {
		t.Error("with no summary and no listed address, 45383 is not known")
	}
	down[0].lastPorts = []string{"45371", "45383"}
	setRegistry(down)
	if bypass("router.example.internal:45383", "/v1/chat/completions") != "" {
		t.Error("the ports of the last good summary were not kept")
	}
}

// A model call with an actor token is the cluster's on whichever listener it
// arrived, and names its agent from what the agentid plugin resolved.
func TestActorTokenCallNamesItsAgent(t *testing.T) {
	withRegistry(t, twoPortGateway("45371", "45383"))
	f := map[string]string{"gateway": "default/default", "listener": "cli-tls", "route": "internal/llm:request", "protocol": "llm",
		"http.path": "/v1/chat/completions", "http.status": "200", "span.id": "s1", "trace.id": "t1",
		"jwt.sub": "actor/example-pairs/session-01a2", "agent": "example-pairs/limit-good", "agent_uid": "uid-1",
		"agent_session": "01a2", "agent_source": "agentid", "atespace": "example-pairs", "llm_auth": "actorJwt", "gen_ai.request.model": "m"}
	e, ok := proxyEvent(time.Now(), f, "clickhouse")
	if !ok {
		t.Fatal("a call on a listener the registry does not name was dropped")
	}
	if e.Actor != "limit-good" || e.AgentID != "example-pairs/limit-good" || e.AgentUID != "uid-1" || e.AgentSession != "01a2" ||
		e.AgentSource != "agentid" || e.Atespace != "example-pairs" || e.Auth != "JWT" || e.Key != "" || e.Gateway != "gw" {
		t.Fatalf("event: %+v", e)
	}
	// The span carries only the agent; the log line fills in the rest.
	span := Event{ID: e.ID, Actor: "limit-good", AgentID: "example-pairs/limit-good"}
	merge(&span, e)
	if span.AgentUID != "uid-1" || span.AgentSource != "agentid" {
		t.Fatalf("merged: %+v", span)
	}
	// An API key caller is left as it was.
	k := map[string]string{"gateway": "default/default", "listener": "cli", "route": "internal/llm:request", "protocol": "llm",
		"http.path": "/v1/chat/completions", "span.id": "s2", "llm_auth": "apiKey:fixture-client"}
	if e, ok := proxyEvent(time.Now(), k, "clickhouse"); !ok || e.Key != "fixture-client" || e.Auth != "API key" || e.AgentID != "" {
		t.Fatalf("key caller: %v %+v", ok, e)
	}
}

func TestRateScope(t *testing.T) {
	for key, want := range map[string][2]string{
		`has(jwt.iss) ? agentid.agent : uuid()`:                                                           {"each-agent", ""},
		`has(jwt.iss) && agentid.agent == "example-pairs/limit-bad" ? "example-pairs/limit-bad" : uuid()`: {"agent", "example-pairs/limit-bad"},
		`has(jwt.iss) ? "substrate" : uuid()`:                                                             {"all-actor-tokens", ""},
		`has(apiKey.name) ? apiKey.name : uuid()`:                                                         {"key", ""},
		`jwt.aud.filter(a, a.startsWith("agent:"))[0]`:                                                    {"all-actor-tokens", ""}, // the abandoned audience form is not per agent
		`source.address`: {"", ""},
		`has(apiKey.name) && apiKey.name == "k" ? "k" : agentid.agent`: {"key", ""},
	} {
		if scope, who := rateScope(key); scope != want[0] || who != want[1] {
			t.Errorf("%s: %q %q, want %v", key, scope, who, want)
		}
	}
}

const llmConfig = `{"config":{"standardAttributes":{"agent":"agentid.agent","atespace":"jwt[\"actor.ate.dev\"].atespace","keyName":"apiKey.name"}},
 "llm":{"budgets":[
   {"name":"per-agent-daily","subject":{"agent":"*"},"limit":{"unit":"Tokens","amount":100000000},"window":{"rolling":"24h"},"onBudgetExceeded":"Block"},
   {"name":"sample-limit-bad","subject":{"agent":"example-pairs/limit-bad"},"limit":{"unit":"Tokens","amount":1500},"window":{"rolling":"2m"}},
   {"name":"per-atespace-daily","subject":{"atespace":"*"},"limit":{"unit":"Tokens","amount":500000000},"window":{"rolling":"24h"}},
   {"name":"per-key-daily","subject":{"keyName":"*"},"limit":{"unit":"Tokens","amount":2000000000},"window":{"rolling":"24h"}}],
  "policies":{
   "plugins":[{"name":"agentid","plugin":"/plugins/agentid/plugin.so","order":"postAuthentication","config":{"lookupUrl":"http://orchard.example:8083","sharedSecret":"PLUGINSECRET"}}],
   "requireAuthentication":["jwtAuth","apiKey"],
   "jwtAuth":{"mode":"permissive","providers":[{"issuer":"https://issuer.example","audiences":["example-audience"]}]},
   "authorization":{"rules":["!has(jwt.iss) || (jwt.iss == \"https://issuer.example\" && agentid.agent.startsWith(jwt[\"actor.ate.dev\"].atespace + \"/\"))"]},
   "apiKey":{"mode":"optional","keys":[{"key":"sha256:KEYHASH","metadata":{"name":"fixture-client"}}]},
   "localRateLimit":[
    {"maxTokens":60,"tokensPerFill":60,"fillInterval":"60s","type":"requests","key":"has(jwt.iss) ? agentid.agent : uuid()"},
    {"maxTokens":2000000,"tokensPerFill":2000000,"fillInterval":"60s","type":"tokens","key":"has(jwt.iss) ? agentid.agent : uuid()"},
    {"maxTokens":120,"tokensPerFill":120,"fillInterval":"60s","type":"requests","key":"has(jwt.iss) ? \"substrate\" : uuid()"},
    {"maxTokens":5,"tokensPerFill":5,"fillInterval":"60s","type":"requests","key":"has(jwt.iss) && agentid.agent == \"example-pairs/limit-bad\" ? \"example-pairs/limit-bad\" : uuid()"},
    {"maxTokens":60,"tokensPerFill":60,"fillInterval":"60s","type":"requests","key":"has(apiKey.name) ? apiKey.name : uuid()"}]}}}`

func llmGateway(t *testing.T) []GatewayState {
	t.Helper()
	s := newSummary()
	if err := parseLLMConfig([]byte(llmConfig), s); err != nil {
		t.Fatal(err)
	}
	s.Listeners = []AGWListener{{Port: "45371", Name: "cli"}, {Port: "45383", Name: "cli-tls"}}
	return []GatewayState{{ExternalGateway: ExternalGateway{Name: "gw", TrafficURL: "https://router.example.internal:45371", Keys: []string{"fixture-client"}}, Summary: s}}
}

// Plugin names, limits and the namespace rule are read; a key hash, a plugin's
// settings and the rule's text are not.
func TestLLMConfigNamesOnly(t *testing.T) {
	g := llmGateway(t)
	l := g[0].Summary.LLM
	if !slices.Equal(l.Plugins, []string{"agentid"}) || !l.NamespaceRule || !slices.Equal(l.Keys, []string{"fixture-client"}) || len(l.RateLimits) != 5 || len(l.Budgets) != 4 {
		t.Fatalf("llm: %+v", l)
	}
	out := mustJSON(t, g[0].Summary)
	for _, secret := range []string{"KEYHASH", "PLUGINSECRET", "plugin.so", "orchard.example", "startsWith"} {
		if strings.Contains(out, secret) {
			t.Errorf("the summary carries %q", secret)
		}
	}
}

func TestLimitsForAnAgent(t *testing.T) {
	g := llmGateway(t)
	id := agentIdentity{LLMAuth: authActorJWT, Audiences: []string{"example-audience", "kagent-agent-info"}}
	show := func(l []V5Limit) []string {
		out := []string{}
		for _, x := range l {
			out = append(out, strings.Join([]string{x.Kind, x.Scope, x.Subject, x.Name, x.Unit, x.Window}, "|"))
		}
		return out
	}
	good := show(limitsFor(id, "example-pairs/limit-good", "example-pairs", g))
	want := []string{
		"rateLimit|each-agent|example-pairs/limit-good||requests|1m", "rateLimit|each-agent|example-pairs/limit-good||tokens|1m",
		"rateLimit|all-actor-tokens|||requests|1m",
		"budget|each-agent|example-pairs/limit-good|per-agent-daily|tokens|24h", "budget|atespace|example-pairs|per-atespace-daily|tokens|24h",
	}
	if !slices.Equal(good, want) {
		t.Fatalf("limit-good:\n got %q\nwant %q", good, want)
	}
	bad := show(limitsFor(id, "example-pairs/limit-bad", "example-pairs", g))
	if len(bad) != 7 || bad[0] != "rateLimit|agent|example-pairs/limit-bad||requests|1m" || !slices.Contains(bad, "budget|agent|example-pairs/limit-bad|sample-limit-bad|tokens|2m") {
		t.Fatalf("limit-bad: %q", bad)
	}
	// A key caller and a direct caller are not counted by any of them.
	for _, auth := range []string{authSharedKey, authDirect, ""} {
		if l := limitsFor(agentIdentity{LLMAuth: auth}, "orchard/x", "orchard", g); len(l) != 0 {
			t.Errorf("%q: %v", auth, show(l))
		}
	}
}

func identityLister() fakeLister {
	mc := func(name, base, extra string) string {
		return `{"metadata":{"namespace":"ns","name":"` + name + `"},"spec":{"openAI":{"baseUrl":"` + base + `"}` + extra + `}}`
	}
	agent := func(name, model, uid string) string {
		return `{"metadata":{"namespace":"ns","name":"` + name + `","uid":"` + uid + `"},"spec":{"template":{"inline":{"modelConfig":{"name":"` + model + `"},
		 "tools":[{"mcp":{"server":{"name":"web"}}}]}}}}`
	}
	return fakeLister{
		"modelconfigs": {
			obj(mc("shared", "https://router.example.internal:45383/v1", `,"actorJwt":{"audiences":["example-audience","kagent-agent-info"],"expirationSeconds":900}`)),
			obj(mc("unresolvable", "https://router.example.internal:45371/v1", `,"actorJwt":{"audiences":["example-audience"]}`)),
			obj(mc("keyed", "http://router.example.internal:45371/v1", `,"apiKeySecret":"gw-key"`)),
			obj(mc("direct", "http://mock-llm.ns.svc.cluster.local:8120/v1", `,"apiKeySecret":"fake"`)),
		},
		"mcpservers": {obj(`{"metadata":{"namespace":"ns","name":"web"},"spec":{"url":"http://router.example.internal:45382/mcp/web/","actorJwt":{"audiences":["example-mcp"]}}}`)},
		"agents": {obj(agent("one", "shared", "uid-one")), obj(agent("two", "shared", "uid-two")), obj(agent("lost", "unresolvable", "uid-lost")),
			obj(agent("old", "keyed", "uid-old")), obj(agent("round", "direct", "uid-round"))},
	}
}

func identityModel(t *testing.T, gw []GatewayState, events []Event) V5 {
	t.Helper()
	withRegistry(t, gw)
	now := time.Date(2026, 12, 30, 22, 0, 0, 0, time.UTC)
	agents := []Agent{}
	for _, n := range []string{"one", "two", "lost", "old", "round"} {
		agents = append(agents, Agent{Name: n, Namespace: "ns"})
	}
	for i := range events {
		events[i].Ts = now.Add(-time.Duration(len(events)-i) * time.Minute)
	}
	v := buildV5(v5Input{now: now, window: time.Hour, lister: identityLister(), agents: agents, external: gw, events: events})
	v.Range = "1h"
	return v
}

// An agent on an actor token never asks k8s-credential-provider for a credential, so no record
// carries its SPIFFE ID: it is the trust domain another actor's record names, and its token subject.
func TestSpiffeIDFromTokenSubject(t *testing.T) {
	call := func(agent string, e Event) Event {
		e.Actor, e.FlowType, e.Hop, e.Target, e.Verdict = agent, FlowLLM, "agent>gateway>services", "llm-request", VerdictAllow
		return e
	}
	ids := func(events []Event) map[string]*V5Identity {
		by := map[string]*V5Identity{}
		for _, a := range identityModel(t, llmGateway(t), events).Agents {
			by[a.ID] = a.Identity
		}
		return by
	}
	by := ids([]Event{
		{Actor: "round", FlowType: FlowCred, SpiffeID: "spiffe://actors.example/actor/ns/session-r1"},
		call("one", Event{AgentID: "ns/one", AgentSource: "agentid", Session: "session-s1", Atespace: "ns"}),
	})
	if one := by["one"]; one.SpiffeID != "spiffe://actors.example/actor/ns/session-s1" || !one.SpiffeDerived || one.SpiffeSeen != nil {
		t.Fatalf("one: %+v", one)
	}
	if r := by["round"]; r.SpiffeID != "spiffe://actors.example/actor/ns/session-r1" || r.SpiffeDerived || r.SpiffeSeen == nil {
		t.Fatalf("round: %+v", r)
	}
	if two := by["two"]; two.SpiffeID != "" || two.SpiffeDerived {
		t.Fatalf("two has no call, so no token subject: %+v", two)
	}
	// No record names a trust domain: nothing is made up.
	if one := ids([]Event{call("one", Event{AgentID: "ns/one", AgentSource: "agentid", Session: "session-s1", Atespace: "ns"})})["one"]; one.SpiffeID != "" || one.SpiffeDerived {
		t.Fatalf("no trust domain seen: %+v", one)
	}
	for id, want := range map[string]string{"spiffe://a.example/actor/ns/s": "a.example", "spiffe://cluster.local/ns/x/sa/y": "", "actor/ns/s": "", "": ""} {
		if got := spiffeTrustDomain(id); got != want {
			t.Errorf("spiffeTrustDomain(%q) = %q, want %q", id, got, want)
		}
	}
}

func TestAgentIdentity(t *testing.T) {
	call := func(agent string, e Event) Event {
		e.Actor, e.FlowType, e.Hop, e.Target, e.Verdict = agent, FlowLLM, "agent>gateway>services", "llm-request", VerdictAllow
		return e
	}
	v := identityModel(t, llmGateway(t), []Event{
		call("one", Event{AgentID: "ns/one", AgentUID: "uid-old-call", AgentSession: "s0", AgentSource: "agentid", Session: "session-s0", Atespace: "ns"}),
		call("one", Event{AgentID: "ns/one", AgentUID: "uid-one", AgentSession: "s1", AgentSource: "agentid", Session: "session-s1", Atespace: "ns"}),
		{Actor: "one", FlowType: FlowCred, SpiffeID: "spiffe://substrate-actor.local/actor/ns/session-s1"},
		call("old", Event{Key: "gw-key", Auth: "API key"}),
	})
	by := map[string]*V5Identity{}
	for _, a := range v.Agents {
		by[a.ID] = a.Identity
	}
	one := by["one"]
	if one.Subject != "ns/one" || one.UID != "uid-one" || one.GatewayUID != "uid-one" || one.Session != "s1" || one.Actor != "actor/ns/session-s1" ||
		one.SpiffeID != "spiffe://substrate-actor.local/actor/ns/session-s1" || one.Source != "agentid" || one.SourceText != sourceAgentID ||
		one.Resolved != 2 || one.Admission == "" || one.Gateway != "gw" || one.LLMAuth != authActorJWT || len(one.Limits) != 5 {
		t.Fatalf("one: %+v", one)
	}
	if two := by["two"]; two.Source != "" || !strings.Contains(two.SourceText, "No model call") || two.UID != "uid-two" || len(two.Limits) != 5 {
		t.Fatalf("two: %+v", two)
	}
	if old := by["old"]; old.Source != "apiKey" || old.SourceText != "API key gw-key" || len(old.Limits) != 0 || old.Admission != "" {
		t.Fatalf("old: %+v", old)
	}
	if round := by["round"]; round.Source != authDirect || len(round.Limits) != 0 || round.Gateway != "" {
		t.Fatalf("round: %+v", round)
	}
	// The model call's own event says who the gateway took it for.
	var ev *V5Event
	for i := range v.Events {
		if v.Events[i].AgentSession == "s1" {
			ev = &v.Events[i]
		}
	}
	if ev == nil || ev.AgentID != "ns/one" || ev.AgentUID != "uid-one" || ev.Source != sourceAgentID {
		t.Fatalf("event: %+v", ev)
	}
}

func TestIdentityChecks(t *testing.T) {
	key := Event{Actor: "old", FlowType: FlowLLM, Hop: "agent>gateway>services", Target: "llm-request", Key: "fixture-client"}
	v := identityModel(t, llmGateway(t), []Event{key})
	found, checks := identityChecks(v, []Event{{Actor: "old", Ts: v.GeneratedAt, Hop: "agent>gateway>services", Key: "fixture-client"}}, "1h")
	state := map[string]V5Check{}
	for _, c := range checks {
		state[c.ID] = c
	}
	titles := map[string][]string{}
	for _, a := range found {
		titles[a.Who] = append(titles[a.Who], a.Title)
		if strings.Contains(a.After+a.Before+a.Desc+a.YAML+a.Title, "agent:") || strings.Contains(a.YAML, "-llm\n  namespace") {
			t.Errorf("the abandoned per-agent audience is still named: %+v", a)
		}
	}
	if len(checks) != 4 || state["shared-key"].Failing != 1 || state["agent-resolvable"].Failing != 1 || !state["audience-reuse"].OK || state["gateway-shared-key"].Failing != 1 {
		t.Fatalf("checks: %+v", checks)
	}
	// Two agents on one ModelConfig is the design: neither is flagged for anything.
	if len(titles["one"]) != 0 || len(titles["two"]) != 0 || len(titles["round"]) != 0 {
		t.Fatalf("agents sharing a ModelConfig were flagged: %v", titles)
	}
	if !slices.Equal(titles["lost"], []string{"Actor token cannot be resolved to its agent"}) || !slices.Equal(titles["old"], []string{"Shared gateway key"}) ||
		!slices.Equal(titles["wide"], []string{"Gateway still lists 1 shared key"}) {
		t.Fatalf("advisories: %v", titles)
	}
	if !strings.Contains(state["agent-resolvable"].Detail, "kagent-agent-info") {
		t.Fatalf("detail: %s", state["agent-resolvable"].Detail)
	}

	// A gateway without the plugin cannot resolve anyone.
	bare := llmGateway(t)
	bare[0].Summary.LLM.Plugins = []string{}
	v = identityModel(t, bare, nil)
	found, checks = identityChecks(v, nil, "1h")
	if !slices.ContainsFunc(found, func(a Advisory) bool { return a.Who == "wide" && a.Title == "Gateway has no agentid plugin" }) || checks[1].OK || checks[1].Failing != 2 {
		t.Fatalf("no plugin: %+v", checks[1])
	}
	// A gateway whose configuration was not read: the plugin is not confirmed, and that is said.
	blind := twoPortGateway("45371", "45383")
	v = identityModel(t, blind, nil)
	_, checks = identityChecks(v, nil, "1h")
	if c := checks[1]; c.OK || c.Failing != 1 {
		t.Fatalf("unread gateway, unresolvable audience: %+v", c)
	}
	if c := checks[3]; !c.Unknown || !strings.HasPrefix(c.Detail, "Not checked") {
		t.Fatalf("unread gateway, keys: %+v", c)
	}
}
