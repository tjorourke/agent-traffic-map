package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

const (
	lineGuard  = "2026-12-27T23:08:58.627389Z\terror\trequest gateway=orchard/orchard-router listener=http route=orchard/llm-v1 http.method=POST http.path=/v1/chat/completions http.status=400 trace.id=dbe1fa2783f338033ad960499f3800b0 span.id=3dd87e6c13a689f0 protocol=llm gen_ai.request.model=medium agw.ai.guardrails=[{\"phase\": \"request\", \"guard\": \"regex\", \"action\": \"reject\"}] error=\"request rejected by regex guardrail\" reason=Guardrail duration=13ms"
	lineMCP    = "2026-12-28T07:00:02.060821Z\tinfo\trequest gateway=orchard/orchard-router listener=mcp-actor route=orchard/mcp-web http.method=POST http.path=/mcp/web/ http.status=200 trace.id=035bc5941258f5eef74bf986ec328443 span.id=cfb2535c3938cb2b jwt.sub=actor/orchard/session-01a2bb72-ed99-7694-99d1-bc4055db3e1e protocol=mcp mcp.method.name=tools/list mcp.session.id=abc/def= duration=1ms"
	lineCred   = "2026-12-24T16:01:23.764877Z\terror\trequest request.id=12975 gateway=default/default listener=listener1 route=default/route0 http.method=POST http.host=orchard-router.orchard.svc.cluster.local http.path=/v1/chat/completions http.status=403 trace.id=9667685cfa268628e4aacce24177948c span.id=1875c49551759d5a ate.actor.name=session-01a2a8c9-201a-73dc-9268-ad11ab3a82de ate.atespace=sample-blue error=\"credential provider k8s.io denied: message: \\\"not permitted\\\"\" reason=Authorization duration=1ms"
	lineDirect = "2026-12-24T16:02:03.578228Z\tinfo\trequest request.id=13033 http.method=POST http.host=router.example.internal http.path=/v1/chat/completions http.status=200 span.id=a94fb05c539ddea2 ate.actor.name=session-x ate.atespace=sample-blue duration=968ms"
	lineAtel   = `{"time":"2026-12-28T07:00:01.786987808Z","msg":"Restore timing breakdown","ate.atespace":"orchard","ate.actor.name":"session-01a2bb72-ed99-7694-99d1-bc4055db3e1e","ate.template.name":"example-weather-5baafe2281da","ate.actor.restore.duration.total":0.549765773}`
	lineRPC    = `{"time":"2026-12-28T07:00:01.7Z","msg":"Handle RPC","method":"/atelet.Atelet/Restore","req":{"worker_pod_uid":"uid-1","atespace":"orchard","actor_name":"session-01a2bb72-ed99-7694-99d1-bc4055db3e1e","actor_template_name":"example-weather-5baafe2281da","spec":{"containers":[{"env":[{"name":"OPENAI_API_KEY","value":"SENTINEL"}]}]}}}`
)

func access(t *testing.T, line string) (time.Time, map[string]string) {
	t.Helper()
	ts, f, ok := parseAccessLine(line)
	if !ok {
		t.Fatalf("not parsed: %s", line)
	}
	return ts, f
}

func TestProxyGuardrailBlock(t *testing.T) {
	withCluster(t)
	ts, f := access(t, lineGuard)
	if !strings.Contains(f["agw.ai.guardrails"], `"reject"`) || f["duration"] != "13ms" {
		t.Fatalf("bracketed value mis-parsed: %v", f)
	}
	e, ok := proxyEvent(ts, f, "loki")
	if !ok || e.FlowType != FlowLLM || e.Verdict != VerdictBlock || e.Stage != "gateway" || e.LatencyMs != 13 {
		t.Fatalf("unexpected %+v", e)
	}
}

func TestProxyMCPFromSandbox(t *testing.T) {
	withCluster(t)
	ts, f := access(t, lineMCP)
	e, ok := proxyEvent(ts, f, "loki")
	if !ok || e.FlowType != FlowMCP || e.Verdict != VerdictAllow || e.Target != "mcp-web" || e.Atespace != "orchard" {
		t.Fatalf("unexpected %+v", e)
	}
	if b, _ := json.Marshal(e); strings.Contains(string(b), "abc/def") {
		t.Fatal("MCP session id leaked")
	}
}

func TestEgressVerdicts(t *testing.T) {
	ts, f := access(t, lineCred)
	e, ok := egressEvent(ts, f)
	if !ok || e.FlowType != FlowCred || e.Verdict != VerdictBlock || e.External {
		t.Fatalf("unexpected %+v", e)
	}
	if strings.Contains(e.Detail, "not permitted") {
		t.Fatal("raw error text reached the event")
	}
	ts, f = access(t, lineDirect)
	if e, ok = egressEvent(ts, f); !ok || e.FlowType != FlowEgressAllow || e.External || e.Hop != "sandbox>egress>internal" {
		t.Fatalf("unexpected %+v", e)
	}
}

func TestCredentialResolutionDropsSecretName(t *testing.T) {
	e, ok := credentialEvent(`{"time":"2026-12-27T21:34:11.8Z","level":"INFO","msg":"resolving credential","actor":"spiffe://substrate-actor.local/actor/orchard/session-01a2b96c-e63a-7c1e-b984-d9504ebad8ac","namespace":"orchard","provider":"k8s.io","secret":"SENTINEL"}`)
	if !ok || e.FlowType != FlowCred || e.Atespace != "orchard" || e.Session != "session-01a2b96c-e63a-7c1e-b984-d9504ebad8ac" {
		t.Fatalf("unexpected %+v", e)
	}
	if b, _ := json.Marshal(e); strings.Contains(string(b), "SENTINEL") {
		t.Fatal("secret name leaked")
	}
	if _, ok := credentialEvent(`{"msg":"failed to upload metrics"}`); ok {
		t.Fatal("unrelated line accepted")
	}
}

func TestVerifiedIssuer(t *testing.T) {
	withCluster(t)
	ts, f := access(t, lineMCP)
	f["jwt.iss"] = "https://login.example"
	if e, _ := proxyEvent(ts, f, "loki"); e.Issuer != "https://login.example" {
		t.Fatalf("unexpected issuer %q", e.Issuer)
	}
	ts, f = access(t, lineGuard)
	if e, _ := proxyEvent(ts, f, "loki"); e.Issuer != "" {
		t.Fatalf("blocked request must not claim an issuer: %q", e.Issuer)
	}
}

func TestAteletNeverKeepsEnv(t *testing.T) {
	p, e := ateletRecord(lineRPC)
	if p == nil || e != nil || p.Agent != "example-weather" || p.WorkerUID != "uid-1" {
		t.Fatalf("unexpected %+v %+v", p, e)
	}
	if b, _ := json.Marshal(p); strings.Contains(string(b), "SENTINEL") {
		t.Fatal("env value retained")
	}
	p, e = ateletRecord(lineAtel)
	if p == nil || e == nil || e.LatencyMs != 549 || e.Actor != "example-weather" {
		t.Fatalf("unexpected %+v %+v", p, e)
	}
}

func TestStoreDedupesOrdersAndResolvesAgents(t *testing.T) {
	s := NewStore()
	now := time.Now()
	s.Place(placement{Session: "session-a", Agent: "bot", At: now})
	if !s.Add(Event{ID: "2", Ts: now, Session: "session-a", Actor: "session-a"}) || s.Add(Event{ID: "2", Ts: now}) {
		t.Fatal("de-duplication")
	}
	s.Add(Event{ID: "1", Ts: now.Add(-time.Hour), TraceID: "t", Actor: "API client"})
	s.Add(Event{ID: "3", Ts: now, TraceID: "t", Session: "session-a"})
	got := s.Recent(10)
	if got[0].ID != "1" || got[0].Actor != "bot" || got[1].Actor != "bot" {
		t.Fatalf("unexpected %+v", got)
	}
}

func TestExternalDestinations(t *testing.T) {
	for host, want := range map[string]bool{
		"router.example.internal": false, "router.example.internal:8080": false, "a.b.svc.cluster.local": false,
		"10.0.0.1:443": false, "api.github.com": true, "8.8.8.8": true,
	} {
		if isExternal(host) != want {
			t.Errorf("%s: want external=%v", host, want)
		}
	}
}

func TestSandboxCallWithUserTokenBelongsToAgent(t *testing.T) {
	withCluster(t)
	s := NewStore()
	now := time.Now()
	s.Place(placement{Session: "session-a", Agent: "bot", At: now})
	mcp := Event{ID: "m", Ts: now, TraceID: "t", FlowType: FlowMCP, Actor: "user abc", Identity: "user abc"}
	s.Add(mcp)
	captured := []Event{s.Recent(1)[0]} // as sent before the sandbox's side of the trace arrived
	s.Add(Event{ID: "a", Ts: now, TraceID: "t", FlowType: FlowA2A, Session: "session-a", Actor: "user abc", Identity: "user abc"})
	s.Redecorate(captured)
	got := map[string]Event{}
	for _, e := range s.Recent(10) {
		got[e.ID] = e
	}
	if got["m"].Actor != "bot" || got["m"].Identity != "user abc" || captured[0].Actor != "bot" {
		t.Fatalf("MCP call not credited to the agent: %+v %+v", got["m"], captured[0])
	}
	if got["a"].Actor != "user abc" {
		t.Fatalf("a person's A2A request must stay theirs: %+v", got["a"])
	}
}

type fakeLister map[string][]*unstructured.Unstructured

func (f fakeLister) List(k string) []*unstructured.Unstructured { return f[k] }

func obj(j string) *unstructured.Unstructured {
	u := &unstructured.Unstructured{}
	if err := json.Unmarshal([]byte(j), &u.Object); err != nil {
		panic(err)
	}
	return u
}

func testBuilder(t *testing.T) *Builder {
	t.Helper()
	var d dashSnapshot
	err := json.Unmarshal([]byte(`{"actors":[{"atespace":"orchard","name":"session-a","state":"RUNNING"}],
	 "workers":[{"name":"uid-1","namespace":"orchard","pool":"p","pod":"w1","actorNames":["session-a"],
	 "resources":[{"name":"actors","capacity":"1000","allocated":"2"}]}]}`), &d)
	if err != nil {
		t.Fatal(err)
	}
	l := fakeLister{
		"workerpools": {obj(`{"apiVersion":"ate.dev/v1","kind":"WorkerPool","metadata":{"name":"p","namespace":"orchard"},"spec":{"replicas":1},"status":{"readyReplicas":1}}`)},
		"harnesses":   {obj(`{"apiVersion":"v","kind":"Harness","metadata":{"name":"h","namespace":"orchard"},"spec":{"substrate":{"workerPoolRef":{"name":"p"}}}}`)},
		"agents":      {obj(`{"apiVersion":"v","kind":"Agent","metadata":{"name":"bot","namespace":"orchard"},"spec":{"harnessRef":{"name":"h"}},"status":{"conditions":[{"type":"Accepted","status":"True"}]}}`)},
	}
	s := NewStore()
	s.Place(placement{Session: "session-a", Atespace: "orchard", Agent: "bot", At: time.Now()})
	return &Builder{Lister: l, Store: s, Dash: &Dash{snap: &d}, Prom: &Prom{}}
}

func TestSnapshotPoolCapacity(t *testing.T) {
	s := testBuilder(t).Build(10)
	p := s.Pools[0]
	if p.Slots.Capacity != 1000 || p.Slots.Used != 2 || p.Slots.Free != 998 || p.HiddenInUse != 1 {
		t.Fatalf("unexpected slots %+v", p)
	}
	if len(p.Using) != 1 || p.Using[0].Agent != "bot" || p.BoundAgents[0] != "bot" {
		t.Fatalf("unexpected usage %+v", p)
	}
	if *s.KPIs.CapacityLeft != 998 || s.KPIs.ActiveSandboxes != 1 || s.Agents[0].State != "Solving" {
		t.Fatalf("unexpected KPIs %+v %+v", s.KPIs, s.Agents)
	}
}

func TestSnapshotWithoutDashboardReportsUnknown(t *testing.T) {
	b := testBuilder(t)
	b.Dash = &Dash{}
	s := b.Build(10)
	if s.KPIs.CapacityLeft != nil || s.Pools[0].Slots.Known {
		t.Fatal("capacity must be unknown, not zero")
	}
}

func TestHTTP(t *testing.T) {
	b := testBuilder(t)
	h := (&Server{Builder: b, Recorder: &Recorder{dir: t.TempDir(), builder: b}, Static: fstest.MapFS{}}).Handler()
	do := func(method, path, ct, origin, body string) int {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if ct != "" {
			r.Header.Set("Content-Type", ct)
		}
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	cases := []struct {
		method, path, ct, origin, body string
		want                           int
	}{
		{"GET", "/healthz", "", "", "", http.StatusOK},
		{"GET", "/api/snapshot", "", "", "", 200},
		{"GET", "/api/replay/recordings", "", "", "", 200},
		{"POST", "/api/record/start", "text/plain", "", "", 415},
		{"POST", "/api/record/start", "application/json", "https://evil.example", "", 403},
		{"POST", "/api/replay/start", "application/json", "", `{"id":"../../etc/passwd"}`, 404},
		{"GET", "/api/trace/nothex", "", "", "", 400},
	}
	for _, c := range cases {
		if got := do(c.method, c.path, c.ct, c.origin, c.body); got != c.want {
			t.Errorf("%s %s: got %d want %d", c.method, c.path, got, c.want)
		}
	}
}

func TestFixturesLoad(t *testing.T) {
	withCluster(t)
	r := &Recorder{dir: t.TempDir()}
	list := r.List()
	if len(list) == 0 {
		t.Skip("no fixtures captured yet")
	}
	for _, f := range list {
		if f.Kind != "fixture" || f.Count == 0 {
			t.Errorf("bad fixture %+v", f)
		}
	}
}

// The fixture is the synthetic replay, so it must cover every layer.
func TestFixtureCoversEveryFlow(t *testing.T) {
	withCluster(t)
	rec, err := (&Recorder{dir: t.TempDir()}).Get("fixture-agent-run")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, e := range rec.Events {
		got[e.FlowType] = true
		if strings.HasPrefix(e.Hop, "sandbox>egress") && e.Verdict == VerdictBlock {
			got["egress_blocked"] = true
		}
	}
	for _, f := range []string{FlowSubstrate, FlowA2A, FlowMCP, FlowLLM, FlowCred, FlowEgressAllow, "egress_blocked"} {
		if !got[f] {
			t.Errorf("fixture has no %s event", f)
		}
	}
	if b, _ := json.Marshal(rec); strings.Contains(string(b), "eyJ") || strings.Contains(string(b), "Bearer ") {
		t.Error("fixture looks like it holds a token")
	}
}

func TestPolicyWithTwoJobsCountsForBoth(t *testing.T) {
	l := fakeLister{
		"policies":   {obj(`{"apiVersion":"v","kind":"P","metadata":{"name":"a2a","namespace":"orchard"},"spec":{"targetRefs":[{"kind":"HTTPRoute","name":"tasks-a2a"}],"traffic":{"authorization":{},"jwtAuthentication":{}}}}`)},
		"httproutes": {obj(`{"apiVersion":"v","kind":"HTTPRoute","metadata":{"name":"tasks-a2a","namespace":"orchard"},"spec":{}}`)},
	}
	idx := buildPolicies(l)
	ev := []Event{{Hop: "agent>gateway>blocked", FlowType: FlowA2A, Route: "tasks-a2a", Verdict: VerdictBlock, Policy: "Authorization"}}
	idx.annotate(ev)
	if len(idx.list) != 2 || len(idx.routeTarget["tasks-a2a"]) != 1 || ev[0].Policy != "a2a" {
		t.Fatalf("unexpected %+v %+v %+v", idx.list, idx.routeTarget, ev)
	}
}
