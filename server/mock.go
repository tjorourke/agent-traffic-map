package main

// MOCK=1: the server with no cluster and no model, for building the phone apps
// against. It invents a small fleet and writes the access records its gateways
// and its egress proxy would have logged. Those records go through the same
// parsers into the same store, so /api/status answers from the same roll-up and
// outbox as it does for a real cluster. Nothing here runs unless MOCK is set.

import (
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"path/filepath"
	"sync"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

const (
	mockGatewayNS = "agentgateway-system"
	mockBeat      = 5 * time.Second
)

var mockScenarios = []string{statusHealthy, statusWarning, statusIncident}

var mockAgents = []struct{ ns, name, tool, server string }{
	{"support", "ticket-triage", "search_tickets", "mcp-helpdesk"},
	{"finance", "report-writer", "read_ledger", "mcp-ledger"},
	{"support", "reply-drafter", "search_tickets", "mcp-helpdesk"},
	{"finance", "invoice-matcher", "read_ledger", "mcp-ledger"},
}

var mockNamespaces = []string{"finance", "support"}

// mockSlots is each invented worker's capacity.
const mockSlots = 4

// mockDash is what the Agent Substrate dashboard would report: every agent has a
// sandbox, and the last one listed is suspended. In the incident scenario the
// finance pool is full.
func mockDash(scenario string) *dashSnapshot {
	d := &dashSnapshot{}
	for _, ns := range mockNamespaces {
		w := dashWorker{Name: "mock-worker-" + ns, Namespace: ns, Pool: "general", Pod: "general-" + ns + "-0", State: "READY"}
		used := 0
		for i, a := range mockAgents {
			if a.ns != ns {
				continue
			}
			state := "RUNNING"
			if i == len(mockAgents)-1 && scenario == statusHealthy || a.name == "reply-drafter" {
				state = "SUSPENDED"
			} else {
				w.ActorNames = append(w.ActorNames, "session-"+a.name)
				used++
			}
			d.Actors = append(d.Actors, struct {
				Atespace string `json:"atespace"`
				Name     string `json:"name"`
				State    string `json:"state"`
			}{ns, "session-" + a.name, state})
		}
		if scenario == statusIncident && ns == "finance" {
			used = mockSlots // sandboxes the dashboard does not name hold the rest
		}
		w.Resources = append(w.Resources, struct {
			Name      string `json:"name"`
			Capacity  string `json:"capacity"`
			Allocated string `json:"allocated"`
		}{"actors", fmt.Sprint(mockSlots), fmt.Sprint(used)})
		d.Workers = append(d.Workers, w)
	}
	return d
}

type mockLister struct {
	mu    sync.RWMutex
	kinds map[string][]*unstructured.Unstructured
}

func (l *mockLister) List(kind string) []*unstructured.Unstructured {
	l.mu.RLock()
	defer l.mu.RUnlock()
	return l.kinds[kind]
}

func (l *mockLister) set(kind string, objs ...string) {
	list := []*unstructured.Unstructured{}
	for _, j := range objs {
		u := &unstructured.Unstructured{}
		if err := json.Unmarshal([]byte(j), &u.Object); err != nil {
			panic(err)
		}
		list = append(list, u)
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.kinds[kind] = list
}

type mockState struct {
	mu       sync.Mutex
	scenario string
	n        int
	store    *Store
	lister   *mockLister
	dash     *Dash
}

// reset empties the store, so that a new scenario is not judged on the last one's records.
func (s *Store) reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events, s.seen, s.alias, s.traceActor = nil, map[string]bool{}, map[string]string{}, map[string]string{}
}

func mockGateway(name string, up bool) string {
	programmed := map[bool]string{true: "True", false: "False"}[up]
	return fmt.Sprintf(`{"apiVersion":"gateway.networking.k8s.io/v1","kind":"Gateway","metadata":{"name":%q,"namespace":%q},
		"spec":{"gatewayClassName":"agentgateway","listeners":[{"name":"http","port":8080,"protocol":"HTTP"}]},
		"status":{"conditions":[{"type":"Programmed","status":%q}]}}`, name, mockGatewayNS, programmed)
}

func newMockLister() *mockLister {
	l := &mockLister{kinds: map[string][]*unstructured.Unstructured{}}
	agents, routes := []string{}, []string{}
	for _, a := range mockAgents {
		agents = append(agents, fmt.Sprintf(`{"apiVersion":"api.kagent.dev/v1alpha3","kind":"Agent","metadata":{"name":%q,"namespace":%q},
			"spec":{"harnessRef":{"name":"substrate"}},
			"status":{"conditions":[{"type":"Accepted","status":"True"},{"type":"Ready","status":"True"}]}}`, a.name, a.ns))
	}
	for _, r := range []string{"llm-default", "mcp-helpdesk", "mcp-ledger", "mcp-billing"} {
		routes = append(routes, fmt.Sprintf(`{"apiVersion":"gateway.networking.k8s.io/v1","kind":"HTTPRoute","metadata":{"name":%q,"namespace":%q},
			"spec":{"parentRefs":[{"name":"agentgateway"}]}}`, r, mockGatewayNS))
	}
	policy := func(name, route, spec string) string {
		return fmt.Sprintf(`{"apiVersion":"agentgateway.dev/v1alpha1","kind":"AgentgatewayPolicy","metadata":{"name":%q,"namespace":%q},
			"spec":{"targetRefs":[{"kind":"HTTPRoute","name":%q}],%s}}`, name, mockGatewayNS, route, spec)
	}
	l.set("agents", agents...)
	// One worker pool per namespace, each with one worker, so the phone's Workers tab has something to draw.
	pools, harnesses, pods := []string{}, []string{}, []string{}
	for _, ns := range mockNamespaces {
		pools = append(pools, fmt.Sprintf(`{"apiVersion":"ate.dev/v1","kind":"WorkerPool","metadata":{"name":"general","namespace":%q},
			"spec":{"replicas":1,"sandboxClasses":[{"name":"gvisor"}]},"status":{"readyReplicas":1}}`, ns))
		harnesses = append(harnesses, fmt.Sprintf(`{"apiVersion":"api.kagent.dev/v1alpha3","kind":"Harness","metadata":{"name":"substrate","namespace":%q},
			"spec":{"substrate":{"workerPoolRef":{"name":"general"}}}}`, ns))
		pods = append(pods, fmt.Sprintf(`{"apiVersion":"v1","kind":"Pod","metadata":{"name":%q,"namespace":%q,"uid":%q,"labels":{"ate.dev/worker-pool":"general"}}}`,
			"general-"+ns+"-0", ns, "mock-worker-"+ns))
	}
	l.set("workerpools", pools...)
	l.set("harnesses", harnesses...)
	l.set("pods", pods...)
	l.set("httproutes", routes...)
	l.set("policies",
		policy("billing-tool-allow-list", "mcp-billing", `"backend":{"mcp":{"authorization":{}}}`),
		policy("finance-monthly-budget", "llm-default", `"traffic":{"entBudgetEnforcement":{}}`))
	l.set("gateways", mockGateway("agentgateway", true), mockGateway("agentgateway-edge", true))
	return l
}

// set starts a scenario with ten minutes of records behind it.
func (m *mockState) set(scenario string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.scenario = scenario
	m.lister.set("gateways", mockGateway("agentgateway", true), mockGateway("agentgateway-edge", scenario != statusIncident))
	m.store.reset()
	now := time.Now().UTC()
	for _, a := range mockAgents {
		m.store.Place(placement{Session: "session-" + a.name, Atespace: a.ns, Agent: a.name, WorkerUID: "mock-worker-" + a.ns, At: now})
	}
	m.dash.mu.Lock()
	m.dash.snap = mockDash(scenario)
	m.dash.mu.Unlock()
	for back := 10 * time.Minute; back > 0; back -= mockBeat {
		m.beat(now.Add(-back))
	}
}

func (m *mockState) tick() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.beat(time.Now().UTC())
}

// beat writes what one moment of the scenario would have logged: two calls that
// went through, and now and then one that the scenario is about.
func (m *mockState) beat(ts time.Time) {
	m.n++
	a := mockAgents[m.n%len(mockAgents)]
	sub := func(ns, name string) string { return "actor/" + ns + "/session-" + name }
	gateway := func(at time.Time, f map[string]string) {
		f["gateway"], f["listener"], f["http.method"] = mockGatewayNS+"/agentgateway", "http", "POST"
		f["span.id"], f["trace.id"] = randomHex(8), randomHex(16)
		f["route"] = mockGatewayNS + "/" + f["route"]
		if e, ok := proxyEvent(at, f, "mock"); ok {
			m.store.Add(e)
		}
	}
	gateway(ts, map[string]string{"route": "llm-default", "protocol": FlowLLM, "http.path": "/v1/chat/completions", "http.status": "200", "jwt.sub": sub(a.ns, a.name),
		"gen_ai.request.model": "sample-small", "gen_ai.usage.input_tokens": "420", "gen_ai.usage.output_tokens": "96", "duration": "640ms"})
	gateway(ts.Add(time.Second), map[string]string{"route": a.server, "protocol": FlowMCP, "http.path": "/mcp", "http.status": "200", "jwt.sub": sub(a.ns, a.name),
		"mcp.method.name": "tools/call", "gen_ai.tool.name": a.tool, "duration": "38ms"})
	if m.scenario == statusHealthy {
		return
	}
	if m.n%12 == 0 {
		gateway(ts.Add(2*time.Second), map[string]string{"route": "mcp-billing", "protocol": FlowMCP, "http.path": "/mcp", "http.status": "403", "jwt.sub": sub("support", "ticket-triage"),
			"mcp.method.name": "tools/call", "gen_ai.tool.name": "issue_refund", "reason": "Authorization", "duration": "2ms"})
	}
	if m.n%20 == 0 {
		gateway(ts.Add(2*time.Second), map[string]string{"route": "llm-default", "protocol": FlowLLM, "http.path": "/v1/chat/completions", "http.status": "429", "jwt.sub": sub("finance", "report-writer"),
			"gen_ai.request.model": "sample-large", "reason": "RateLimit", "error": "Budget exceeded", "duration": "1ms"})
	}
	if m.scenario == statusIncident && m.n%15 == 0 {
		// Straight to a model provider through the egress proxy: the bypass rules find it by its path.
		e, ok := egressEvent(ts.Add(3*time.Second), map[string]string{"ate.actor.name": "session-report-writer", "ate.atespace": "finance", "span.id": randomHex(8),
			"http.host": "api.model-provider.example", "server.port": "443", "http.method": "POST", "http.path": "/v1/chat/completions", "http.status": "200", "duration": "910ms"})
		if ok {
			m.store.Add(e)
		}
	}
}

// mockServer is the whole app on invented data.
func mockServer(ctx context.Context, dir string, static fs.FS) *Server {
	m := &mockState{store: NewStore(), lister: newMockLister(), dash: &Dash{}}
	r := buildRegistry(nil)
	r.cluster(m.lister, Scope{})
	registry.Store(r)
	clusterName = "mock"
	ch := &ClickHouse{}
	b := &Builder{CH: ch, Lister: m.lister, Store: m.store, Dash: m.dash, Prom: &Prom{}, Scope: Scope{}}
	app := &Server{Builder: b, Recorder: &Recorder{dir: dir, builder: b}, Static: static, History: &History{CH: ch}, mock: m}
	app.status = newStatusState(dir)
	// Its own outbox: an invented incident must not end up in a real one's history.
	app.status.mode, app.status.outbox = "simulated", newOutbox(filepath.Join(dir, "status-outbox-mock.json"))
	app.approvals = newApprovalState(dir)
	app.approvals.auditPath = filepath.Join(dir, "approvals-audit-mock.jsonl")
	app.approvals.mockMode = true
	app.approvals.mockPending = defaultMockApprovals(time.Now().UTC())
	m.set(statusHealthy)
	go func() {
		t := time.NewTicker(mockBeat)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				m.tick()
			}
		}
	}()
	go app.runStatus(ctx, 0)
	return app
}

// POST /api/status/mock?scenario=healthy|warning|incident. Registered in mock mode only.
func (s *Server) mockScenario(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("scenario")
	ok := false
	for _, x := range mockScenarios {
		ok = ok || x == name
	}
	if !ok {
		fail(w, 400, fmt.Errorf("scenario must be healthy, warning or incident"))
		return
	}
	s.mock.set(name)
	st := s.evaluate(r.Context(), statusWindow)
	writeJSON(w, 200, map[string]string{"scenario": name, "state": st.State})
}
