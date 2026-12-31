package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

var statusNow = time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)

// Invented records, n of each, one second apart and all inside the last hour.
func statusEvents(kind string, n int) []Event {
	out := []Event{}
	for i := range n {
		e := Event{ID: fmt.Sprint(kind, i), Ts: statusNow.Add(-time.Duration(i+1) * time.Second), Actor: "report-writer", Verdict: VerdictAllow,
			Hop: "agent>gateway>services", FlowType: FlowLLM, Target: "llm-default"}
		switch kind {
		case "denied":
			e.Hop, e.Verdict, e.FlowType, e.Target, e.Tool, e.Policy = "agent>gateway>blocked", VerdictBlock, FlowMCP, "mcp-billing", "issue_refund", "Authorization"
		case "budget":
			e.Hop, e.Verdict, e.Policy, e.Detail = "agent>gateway>blocked", VerdictBlock, "Budget", "sample-large blocked: budget spent"
		case "ratelimit":
			e.Hop, e.Verdict, e.Policy, e.Detail = "agent>gateway>blocked", VerdictBlock, "RateLimit", "sample-large blocked: RateLimit"
		case "bypass":
			e.Hop, e.FlowType, e.Target, e.Bypass, e.Atespace = "sandbox>egress>external", FlowEgressAllow, "api.model-provider.example", FlowLLM, "finance"
		case "error":
			e.Verdict = VerdictError
		}
		out = append(out, e)
	}
	return out
}

func TestStatusRollup(t *testing.T) {
	withCluster(t)
	agents := []Agent{{Namespace: "finance", Name: "report-writer"}, {Namespace: "support", Name: "ticket-triage"}}
	up := []gatewayHealth{{Name: "agentgateway"}, {Name: "agentgateway-edge"}}
	down := []gatewayHealth{{Name: "agentgateway"}, {Name: "agentgateway-edge", Down: true, Why: "not programmed"}}
	join := func(lists ...[]Event) []Event {
		out := []Event{}
		for _, l := range lists {
			out = append(out, l...)
		}
		return out
	}
	old := statusEvents("bypass", 1)
	old[0].Ts = statusNow.Add(-2 * time.Hour)
	for _, c := range []struct {
		name     string
		events   []Event
		gateways []gatewayHealth
		state    string
		kinds    string // the reasons, worst first
		short    string
		counts   StatusCounts
	}{
		{"healthy", statusEvents("ok", 3), up, statusHealthy, "", "All traffic via the gateway", StatusCounts{Calls: 3}},
		{"denied only", join(statusEvents("ok", 2), statusEvents("denied", 2)), up, statusWarning, "denied", "2 calls denied", StatusCounts{Calls: 4, Denied: 2}},
		{"budget only", statusEvents("budget", 1), up, statusWarning, "budget", "1 budget/limit hit", StatusCounts{Calls: 1, BudgetHits: 1}},
		{"rate limit", statusEvents("ratelimit", 2), up, statusWarning, "budget", "2 budget/limit hits", StatusCounts{Calls: 2, BudgetHits: 2}},
		{"bypass", statusEvents("bypass", 1), up, statusIncident, "bypass", "1 call bypassed gateway", StatusCounts{Calls: 1, Bypass: 1}},
		{"gateway down", statusEvents("ok", 1), down, statusIncident, "gateway", "1 gateway down", StatusCounts{Calls: 1, GatewaysDown: 1}},
		{"mixed", join(statusEvents("denied", 1), statusEvents("budget", 1), statusEvents("bypass", 2)), down, statusIncident, "bypass gateway denied budget", "2 calls bypassed gateway",
			StatusCounts{Calls: 4, Denied: 1, BudgetHits: 1, Bypass: 2, GatewaysDown: 1}},
		// A call that failed upstream is counted and changes nothing.
		{"errors only", statusEvents("error", 2), up, statusHealthy, "", "All traffic via the gateway", StatusCounts{Calls: 2, AgentsWithErrors: 1}},
		{"outside the window", old, up, statusHealthy, "", "All traffic via the gateway", StatusCounts{}},
	} {
		st, conds := statusOf(statusInput{now: statusNow, window: time.Hour, events: c.events, agents: agents, gateways: c.gateways})
		kinds := []string{}
		for _, r := range st.Reasons {
			kinds = append(kinds, r.Kind)
		}
		c.counts.Agents, c.counts.GatewaysTotal = 2, 2
		if st.State != c.state || strings.Join(kinds, " ") != c.kinds || st.Short != c.short || st.Counts != c.counts {
			t.Errorf("%s: state %s, reasons %v, short %q, counts %+v", c.name, st.State, kinds, st.Short, st.Counts)
		}
		if (st.State == statusHealthy) != (len(conds) == 0) || (st.State == statusHealthy && st.Reason != "All traffic is going through the gateway") {
			t.Errorf("%s: %d conditions, reason %q", c.name, len(conds), st.Reason)
		}
		if len(st.Reasons) > 0 && (st.Reason != st.Reasons[0].Text || st.Reasons[0].Severity != st.State) {
			t.Errorf("%s: top reason %q is not the first of %+v", c.name, st.Reason, st.Reasons)
		}
	}
}

func TestStatusConditions(t *testing.T) {
	withCluster(t)
	agents := []Agent{{Namespace: "finance", Name: "report-writer"}}
	events := append(statusEvents("denied", 3), statusEvents("bypass", 2)...)
	events[0].Actor = "someone@example.com" // not an agent: named in the reason, no agent to link to
	st, conds := statusOf(statusInput{now: statusNow, window: time.Hour, events: events, agents: agents, gateways: []gatewayHealth{{Name: "edge", Down: true}}})
	if st.Traffic.CallsLastMinute != 5 || st.Traffic.DeniedLastMinute != 3 {
		t.Errorf("traffic = %+v", st.Traffic)
	}
	// One condition per thing that is wrong, however many calls: incidents first.
	got := []string{}
	for _, c := range conds {
		got = append(got, c.Kind+" "+c.Agent+" "+c.Link)
	}
	want := "bypass report-writer /?ctx=report-writer|gateway  /|denied report-writer /?ctx=report-writer|denied  /"
	if strings.Join(got, "|") != want {
		t.Errorf("conditions = %q", got)
	}
	if c := conds[0]; c.Namespace != "finance" || c.Target != "api.model-provider.example" || c.Severity != statusIncident || !strings.Contains(c.Reason, "not through the gateway") {
		t.Errorf("bypass = %+v", c.Alert)
	}
	if statusLink("", "finance") != "/?ags=ns%3Afinance" {
		t.Errorf("namespace link = %s", statusLink("", "finance"))
	}
}

// The line under a small widget's title has room for about 28 characters.
func TestStatusShortFits(t *testing.T) {
	withCluster(t)
	many := []gatewayHealth{}
	for i := range 40 {
		many = append(many, gatewayHealth{Name: fmt.Sprint("gw-", i), Down: true})
	}
	for _, n := range []int{1, 2, 40, maxEvents} {
		for _, kind := range []string{"ok", "denied", "budget", "ratelimit", "bypass", "gateway"} {
			in := statusInput{now: statusNow, window: 24 * time.Hour, events: statusEvents(kind, n)}
			if kind == "gateway" {
				in.events, in.gateways = nil, many[:min(n, len(many))]
			}
			if st, _ := statusOf(in); len(st.Short) > 28 || st.Short == "" {
				t.Errorf("%s x%d: short %q is %d characters", kind, n, st.Short, len(st.Short))
			}
		}
	}
}

func TestGatewaysHealth(t *testing.T) {
	l := fakeLister{"gateways": {
		obj(`{"metadata":{"name":"up","namespace":"g"},"spec":{"gatewayClassName":"agentgateway"},"status":{"conditions":[{"type":"Programmed","status":"True"}]}}`),
		obj(`{"metadata":{"name":"broken","namespace":"g"},"spec":{"gatewayClassName":"agentgateway"},"status":{"conditions":[{"type":"Programmed","status":"False"}]}}`),
		obj(`{"metadata":{"name":"new","namespace":"g"},"spec":{"gatewayClassName":"agentgateway"}}`),
		obj(`{"metadata":{"name":"other","namespace":"g"},"spec":{"gatewayClassName":"something-else"},"status":{"conditions":[{"type":"Programmed","status":"False"}]}}`),
	}}
	ext := []GatewayState{{ExternalGateway: ExternalGateway{Name: "edge"}, Error: "admin URL not reachable"}, {ExternalGateway: ExternalGateway{Name: "relay"}}}
	got := ""
	for _, g := range gatewaysHealth(l, ext) {
		got += fmt.Sprintf("%s=%v ", g.Name, g.Down)
	}
	if got != "broken=true edge=true new=false relay=false up=false " {
		t.Errorf("health = %s", got)
	}
}

// ---- the outbox ----

func cond(kind, name string) condition {
	sev := statusWarning
	if kind == "bypass" || kind == "gateway" {
		sev = statusIncident
	}
	return condition{kind + "|" + name, Alert{Kind: kind, Severity: sev, Title: name}}
}

func look(o *outbox, conds ...condition) {
	st := Status{State: statusHealthy, GeneratedAt: statusNow}
	for _, c := range conds {
		if st.State != statusIncident {
			st.State = c.Severity
		}
	}
	o.observe(st, conds)
}

func seqs(o *outbox, since int64, n int) string {
	list, _ := o.latest(since, n)
	out := []string{}
	for _, a := range list {
		s := fmt.Sprintf("%d:%s", a.Seq, a.Kind)
		if a.Resolved {
			s += ":resolved"
		}
		out = append(out, s)
	}
	return strings.Join(out, " ")
}

func TestOutboxChangeDetection(t *testing.T) {
	o := newOutbox("")
	look(o)
	if got := seqs(o, 0, 100); got != "" || o.Seq != 0 {
		t.Fatalf("a quiet first look wrote %q", got)
	}
	// A new condition is written once, with the change of state after it.
	look(o, cond("denied", "a"))
	look(o, cond("denied", "a"))
	look(o, cond("denied", "a"))
	if got := seqs(o, 0, 100); got != "2:state 1:denied" {
		t.Fatalf("after one condition, three looks: %q", got)
	}
	// Another one of the same severity: one entry, no change of state.
	look(o, cond("denied", "a"), cond("budget", "b"))
	if got := seqs(o, 0, 100); got != "3:budget 2:state 1:denied" {
		t.Fatalf("after a second condition: %q", got)
	}
	// Worse: the condition, then the state, and the last state entry is closed.
	look(o, cond("denied", "a"), cond("budget", "b"), cond("bypass", "c"))
	if got := seqs(o, 3, 100); got != "5:state 4:bypass" {
		t.Fatalf("since 3: %q", got)
	}
	if got := seqs(o, 0, 2); got != "5:state 4:bypass" {
		t.Fatalf("the two latest: %q", got)
	}
	if _, cursor := o.latest(5, 100); cursor != 5 || seqs(o, 5, 100) != "" {
		t.Fatalf("cursor = %d, since 5 = %q", cursor, seqs(o, 5, 100))
	}
	// One clears: marked, not written again. The rest are left alone.
	look(o, cond("budget", "b"), cond("bypass", "c"))
	if got := seqs(o, 0, 100); got != "5:state 4:bypass 3:budget 2:state:resolved 1:denied:resolved" {
		t.Fatalf("after one cleared: %q", got)
	}
	// All clear, then the first one comes back: a new entry with a new seq and id.
	look(o)
	look(o, cond("denied", "a"))
	if got := seqs(o, 5, 100); got != "8:state 7:denied 6:state:resolved" {
		t.Fatalf("after it came back: %q", got)
	}
	list, _ := o.latest(0, 100)
	ids, last := map[string]bool{}, int64(1<<62)
	for _, a := range list {
		if ids[a.ID] || a.ID == "" || a.Seq >= last {
			t.Errorf("entry %d: id %q repeats or seq is out of order", a.Seq, a.ID)
		}
		ids[a.ID], last = true, a.Seq
	}
}

func TestOutboxBoundAndRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "status-outbox.json")
	o := newOutbox(path)
	o.max = 5
	conds := []condition{}
	for i := range 12 {
		conds = append(conds, cond("denied", fmt.Sprint(i)))
		look(o, conds...)
	}
	if list, cursor := o.latest(0, 100); len(list) != 5 || cursor != 13 || list[0].Seq != 13 || list[4].Seq != 9 {
		t.Fatalf("kept %d entries, cursor %d", len(list), cursor)
	}
	// A condition whose entry was dropped is still known: it is not written again.
	look(o, conds...)
	if _, cursor := o.latest(0, 100); cursor != 13 {
		t.Fatalf("a dropped entry was written again: cursor %d", cursor)
	}
	if fi, err := os.Stat(path); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("outbox file: %v %v", fi, err)
	}
	// After a restart the count goes on, and what was known stays known.
	again := newOutbox(path)
	look(again, conds...)
	if _, cursor := again.latest(0, 100); cursor != 13 || again.State != statusWarning {
		t.Fatalf("after a restart: cursor %d, state %q", cursor, again.State)
	}
	look(again, append(conds, cond("gateway", "edge"))...)
	if got := seqs(again, 13, 100); got != "15:state 14:gateway" {
		t.Fatalf("after a restart, a new condition: %q", got)
	}
}

// ---- the token and the routes ----

func TestStatusTokenKept(t *testing.T) {
	t.Setenv("STATUS_TOKEN", "")
	dir := t.TempDir()
	first := statusToken(dir)
	if len(first) != 64 || statusToken(dir) != first {
		t.Fatalf("the token is %d characters, or was not reused", len(first))
	}
	fi, err := os.Stat(filepath.Join(dir, "status-token"))
	if err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("token file: %v %v", fi, err)
	}
	if other := statusToken(t.TempDir()); other == first {
		t.Fatal("two data directories got the same token")
	}
	t.Setenv("STATUS_TOKEN", "from-the-environment")
	if statusToken(dir) != "from-the-environment" {
		t.Fatal("STATUS_TOKEN did not win over the file")
	}
}

func statusApp(t *testing.T) (http.Handler, *Server) {
	t.Helper()
	withCluster(t)
	t.Setenv("STATUS_TOKEN", "")
	b := testBuilder(t)
	s := &Server{Builder: b, Recorder: &Recorder{dir: t.TempDir(), builder: b}, Static: fstest.MapFS{}, status: newStatusState(t.TempDir())}
	s.status.ready.Store(true)
	return s.Handler(), s
}

func ask(h http.Handler, method, path, authorization string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, nil)
	if authorization != "" {
		r.Header.Set("Authorization", authorization)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestStatusBearer(t *testing.T) {
	h, s := statusApp(t)
	token := s.status.token
	for _, bad := range []string{"", "Bearer ", "Bearer wrong", "Bearer " + token + "x", "Basic " + token, token} {
		w := ask(h, "GET", "/api/status", bad)
		if w.Code != 401 || w.Header().Get("WWW-Authenticate") != "Bearer" || strings.Contains(w.Body.String(), "state") {
			t.Errorf("Authorization %q: %d %q %s", bad, w.Code, w.Header().Get("WWW-Authenticate"), w.Body)
		}
	}
	// The token alone is enough: no session cookie.
	w := ask(h, "GET", "/api/status?window=1&alerts=1000", "Bearer "+token)
	var st Status
	if err := json.Unmarshal(w.Body.Bytes(), &st); w.Code != 200 || err != nil {
		t.Fatalf("with the token: %d %v", w.Code, err)
	}
	if st.Mode != "live" || st.State != statusHealthy || st.WindowMinutes != 5 || st.Counts.Agents != 1 || st.Alerts == nil || st.Reasons == nil {
		t.Errorf("status = %+v", st)
	}
	if strings.Contains(w.Body.String(), token) {
		t.Error("the answer carries the token")
	}
}

func TestStatusLeavesOtherRoutesAlone(t *testing.T) {
	h, s := statusApp(t)
	token := "Bearer " + s.status.token
	// Reads are as open as they were, whatever Authorization says.
	for _, auth := range []string{"", "Bearer wrong", token} {
		for _, path := range []string{"/api/snapshot", "/healthz", "/api/auth/me"} {
			if w := ask(h, "GET", path, auth); w.Code != 200 {
				t.Errorf("GET %s with %q = %d", path, auth, w.Code)
			}
		}
	}
	// The token opens nothing that asks for a signed-in admin.
	for _, path := range []string{"/api/record/start", "/api/gateways", "/api/egress/apply"} {
		r := httptest.NewRequest("POST", path, strings.NewReader("{}"))
		r.Header.Set("Authorization", token)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code < 400 {
			t.Errorf("POST %s with the status token = %d", path, w.Code)
		}
	}
	// The scenario switch does not exist outside mock mode.
	if w := ask(h, "POST", "/api/status/mock?scenario=incident", token); w.Code != 404 && w.Code != 405 {
		t.Errorf("POST /api/status/mock outside mock mode = %d", w.Code)
	}
}

// The handler reads the store through the same roll-up, and a request with
// another window does not disturb the outbox.
func TestStatusFromTheStore(t *testing.T) {
	h, s := statusApp(t)
	token := "Bearer " + s.status.token
	now := time.Now()
	s.Builder.Store.Add(Event{ID: "old", Ts: now.Add(-20 * time.Minute), Actor: "bot", Hop: "agent>gateway>blocked", Verdict: VerdictBlock, FlowType: FlowMCP, Target: "mcp-web", Tool: "fetch", Policy: "Authorization"})
	get := func(q string) Status {
		var st Status
		if err := json.Unmarshal(ask(h, "GET", "/api/status"+q, token).Body.Bytes(), &st); err != nil {
			t.Fatal(err)
		}
		return st
	}
	st := get("")
	if st.State != statusWarning || st.Counts.Denied != 1 || st.Cursor != 2 || len(st.Alerts) != 2 || st.Alerts[1].Agent != "bot" || st.Alerts[1].Namespace != "orchard" || st.Alerts[1].Link != "/?ctx=bot" {
		t.Fatalf("status = %+v", st)
	}
	// Five minutes back there is nothing wrong, and the alert is still open.
	st = get("?window=5")
	if st.State != statusHealthy || st.Cursor != 2 || st.Alerts[1].Resolved {
		t.Errorf("window=5: %+v", st)
	}
	if st = get("?since=1"); len(st.Alerts) != 1 || st.Alerts[0].Seq != 2 || st.Cursor != 2 {
		t.Errorf("since=1: %+v", st.Alerts)
	}
	if st = get("?alerts=0&since=2"); len(st.Alerts) != 0 || st.Cursor != 2 {
		t.Errorf("since=2: %+v", st.Alerts)
	}
}

func TestMockScenarios(t *testing.T) {
	old := registry.Load()
	t.Cleanup(func() { registry.Store(old) })
	t.Setenv("STATUS_TOKEN", "sample-token")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s := mockServer(ctx, t.TempDir(), fstest.MapFS{})
	s.status.ready.Store(true)
	h := s.Handler()
	if w := ask(h, "POST", "/api/status/mock?scenario=incident", ""); w.Code != 401 {
		t.Fatalf("scenario switch without the token = %d", w.Code)
	}
	if w := ask(h, "POST", "/api/status/mock?scenario=party", "Bearer sample-token"); w.Code != 400 {
		t.Fatalf("an unknown scenario = %d", w.Code)
	}
	get := func() Status {
		var st Status
		if err := json.Unmarshal(ask(h, "GET", "/api/status", "Bearer sample-token").Body.Bytes(), &st); err != nil {
			t.Fatal(err)
		}
		return st
	}
	for _, c := range []struct{ scenario, kinds string }{
		{statusHealthy, ""}, {statusWarning, "denied budget"}, {statusIncident, "bypass gateway denied budget"}, {statusHealthy, ""},
	} {
		if w := ask(h, "POST", "/api/status/mock?scenario="+c.scenario, "Bearer sample-token"); w.Code != 200 {
			t.Fatalf("%s: %d %s", c.scenario, w.Code, w.Body)
		}
		st := get()
		kinds := []string{}
		for _, r := range st.Reasons {
			kinds = append(kinds, r.Kind)
		}
		if st.Mode != "simulated" || st.State != c.scenario || strings.Join(kinds, " ") != c.kinds || st.Traffic.CallsLastMinute == 0 || st.Counts.Agents != 4 || st.Counts.GatewaysTotal != 2 {
			t.Errorf("%s: %+v", c.scenario, st)
		}
	}
	// healthy, warning (2 + state), incident (2 + state), healthy (state): nothing twice.
	st := get()
	if st.Cursor != 7 || st.Alerts[0].Title != "Back to healthy" {
		t.Errorf("cursor %d, newest %+v", st.Cursor, st.Alerts[0])
	}
	for _, a := range st.Alerts {
		if !a.Resolved {
			t.Errorf("still open after healthy: %+v", a)
		}
	}
}

// ?fleet=1 adds the agents and worker pools, from the model the web page draws.
func TestStatusFleet(t *testing.T) {
	h, s := statusApp(t)
	token := "Bearer " + s.status.token
	if w := ask(h, "GET", "/api/status?fleet=1", ""); w.Code != 401 || strings.Contains(w.Body.String(), "fleet") {
		t.Fatalf("fleet without the token: %d %s", w.Code, w.Body)
	}
	var plain map[string]any
	if err := json.Unmarshal(ask(h, "GET", "/api/status", token).Body.Bytes(), &plain); err != nil || plain["fleet"] != nil {
		t.Fatalf("fleet was sent without being asked for: %v %v", err, plain["fleet"])
	}
	now := time.Now()
	for i, e := range []Event{
		{ID: "ok", Ts: now.Add(-3 * time.Minute), Actor: "bot", Hop: "agent>gateway>mcp", Verdict: VerdictAllow, FlowType: FlowMCP, Target: "mcp-web", Tool: "fetch"},
		{ID: "no", Ts: now.Add(-2 * time.Minute), Actor: "bot", Hop: "agent>gateway>blocked", Verdict: VerdictBlock, FlowType: FlowMCP, Target: "mcp-web", Tool: "fetch", Policy: "Authorization"},
		{ID: "life", Ts: now.Add(-9 * time.Minute), Actor: "bot", Hop: "substrate", FlowType: FlowSubstrate, Detail: "resumed from snapshot", LatencyMs: 80},
	} {
		if !s.Builder.Store.Add(e) {
			t.Fatalf("event %d not stored", i)
		}
	}
	w := ask(h, "GET", "/api/status?fleet=1", token)
	var st Status
	if err := json.Unmarshal(w.Body.Bytes(), &st); err != nil || st.Fleet == nil {
		t.Fatalf("no fleet: %v %s", err, w.Body)
	}
	if strings.Contains(w.Body.String(), s.status.token) {
		t.Error("the answer carries the token")
	}
	f := st.Fleet
	if len(f.Agents) != 1 || len(f.Pools) != 1 {
		t.Fatalf("fleet = %+v", f)
	}
	a := f.Agents[0]
	if a.Name != "bot" || a.Namespace != "orchard" || a.State != "running" || a.Pool != "orchard/p" || a.Requests != 2 || a.Denied != 1 || a.Bypass != 0 ||
		a.SinceMinutes != 9 || len(a.Series) != buckets || a.Link != "/?ctx=bot" {
		t.Errorf("agent = %+v", a)
	}
	kinds := []string{}
	for _, e := range a.Events {
		kinds = append(kinds, e.Kind)
	}
	if strings.Join(kinds, " ") != "denied allowed lifecycle" {
		t.Errorf("events, newest first = %v", kinds)
	}
	if p := f.Pools[0]; p.ID != "orchard/p" || p.Slots != 1000 || p.Used != 2 || len(p.Workers) != 1 || p.Workers[0].ID != "w1" {
		t.Errorf("pool = %+v", p)
	}
}

func TestFleetState(t *testing.T) {
	for state, want := range map[string]string{"Ready": "idle", "Idle": "suspended", "": "suspended", "Solving": "running", "Initialising": "starting", "Pending": "pending", "n/a": "unknown"} {
		if got := fleetState(V5Agent{State: state}); got != want {
			t.Errorf("fleetState(%q) = %q, want %q", state, got, want)
		}
	}
	if got := fleetState(V5Agent{State: "Idle", Running: true}); got != "running" {
		t.Errorf("a running agent reads %q", got)
	}
}

// Mock mode fills the fleet too: four agents, two pools, and a full pool in the incident.
func TestMockFleet(t *testing.T) {
	old := registry.Load()
	t.Cleanup(func() { registry.Store(old) })
	t.Setenv("STATUS_TOKEN", "sample-token")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s := mockServer(ctx, t.TempDir(), fstest.MapFS{})
	s.status.ready.Store(true)
	h := s.Handler()
	get := func() StatusFleet {
		var st Status
		if err := json.Unmarshal(ask(h, "GET", "/api/status?fleet=1", "Bearer sample-token").Body.Bytes(), &st); err != nil || st.Fleet == nil {
			t.Fatalf("no fleet: %v", err)
		}
		return *st.Fleet
	}
	f := get()
	states := map[string]string{}
	for _, a := range f.Agents {
		states[a.Name] = a.State
		if a.Requests == 0 || a.Pool == "" {
			t.Errorf("agent %+v has no requests or pool", a)
		}
	}
	if len(f.Agents) != 4 || states["ticket-triage"] != "running" || states["reply-drafter"] != "suspended" || len(f.Pools) != 2 {
		t.Fatalf("healthy fleet: %v, %d pools", states, len(f.Pools))
	}
	for _, p := range f.Pools {
		if p.Slots != mockSlots || p.Used < 1 || p.Used >= p.Slots || len(p.Workers) != 1 || len(p.Workers[0].Agents) != int(p.Used) {
			t.Errorf("healthy pool %+v", p)
		}
	}
	ask(h, "POST", "/api/status/mock?scenario=incident", "Bearer sample-token")
	f = get()
	full := false
	for _, p := range f.Pools {
		full = full || p.Used == p.Slots
	}
	denied, bypass := 0, 0
	for _, a := range f.Agents {
		denied += a.Denied
		bypass += a.Bypass
	}
	if !full || denied == 0 || bypass == 0 {
		t.Errorf("incident fleet: full %v, denied %d, bypass %d", full, denied, bypass)
	}
}
