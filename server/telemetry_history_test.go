package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

const trace = "0123456789abcdef0123456789abcdef"

func row(kv ...string) map[string]string {
	m := map[string]string{}
	for i := 0; i < len(kv); i += 2 {
		m[kv[i]] = kv[i+1]
	}
	return m
}

func stamp(t time.Time) string { return strconv.FormatInt(t.UnixNano(), 10) }

// A tool call seen twice: the agent's span wraps the gateway's.
func sample(at time.Time) chData {
	return chData{
		"otel_traces_json": {
			row("ts", stamp(at), "TraceId", trace, "SpanId", "agent1", "SpanName", "execute_tool list", "ServiceName", "bot", "Duration", "50000000", "a2a.method", ""),
			row("ts", stamp(at.Add(10*time.Millisecond)), "TraceId", trace, "SpanId", "gw1", "SpanName", "tools/call", "ServiceName", "orchard-router",
				"Duration", "20000000", "gateway", proxyGateway, "route", "orchard/mcp-ci", "protocol", "mcp",
				"mcp.method.name", "tools/call", "gen_ai.tool.name", "list", "http.status", "200", "http.path", "/mcp/ci?key=hunter2",
				"jwt.sub", "203d0a56-d637-4586-a2ca-8a0ec4117ce7", "url.query", "key=hunter2"),
		},
		"genai_spans": {row("SpanId", "agent1", "Operation", "execute_tool", "AgentName", "bot_x", "ToolName", "list",
			"ConversationId", "c1", "UserId", "203d0a56-d637-4586-a2ca-8a0ec4117ce7")},
	}
}

func TestOneCallFlowsOnce(t *testing.T) {
	withCluster(t)
	at := time.Now().Add(-time.Hour)
	s := NewStore()
	spans := ingest(s, sample(at))
	// A second poll, and Loki's line for the same gateway span, add nothing.
	ingest(s, sample(at))
	s.Add(Event{ID: "span:gw1", Ts: at, Source: "loki", Hop: "agent>gateway>services", FlowType: FlowMCP, TraceID: trace})
	events := s.Recent(10)
	if len(events) != 1 {
		t.Fatalf("want one event, got %+v", events)
	}
	e := events[0]
	if e.ID != "span:gw1" || e.Actor != "bot" || e.Agent != "bot" || e.Session != "session-c1" || !e.Inferred || e.Identity != "OIDC client (c4117ce7)" {
		t.Fatalf("not enriched: %+v", e)
	}
	for _, sp := range spans {
		if s.resolve(sp.EventID) != "span:gw1" {
			t.Fatalf("span %s not linked: %q", sp.SpanID, sp.EventID)
		}
	}
	b, _ := json.Marshal([]any{events, spans})
	for _, bad := range []string{"hunter2", "203d0a56", "url.query"} {
		if strings.Contains(string(b), bad) {
			t.Errorf("leaked %q", bad)
		}
	}
}

// A span exported late, after the agent's own record, still merges into one.
func TestLateGatewaySpanReplacesTheAgentEvent(t *testing.T) {
	withCluster(t)
	d := sample(time.Now().Add(-time.Minute))
	gateway := d["otel_traces_json"][1]
	s := NewStore()
	ingest(s, chData{"otel_traces_json": d["otel_traces_json"][:1], "genai_spans": d["genai_spans"]})
	ingest(s, chData{"otel_traces_json": {gateway}})
	events := s.Recent(10)
	if len(events) != 1 || events[0].ID != "span:gw1" || events[0].Actor != "bot" {
		t.Fatalf("unexpected %+v", events)
	}
	ingest(s, chData{"otel_traces_json": d["otel_traces_json"][:1], "genai_spans": d["genai_spans"]})
	if len(s.Recent(10)) != 1 {
		t.Fatal("the next poll must not bring the agent event back")
	}
}

func TestSandboxEventsFromTwoSourcesMerge(t *testing.T) {
	at := time.Now().Add(-time.Hour)
	s := NewStore()
	s.Add(Event{ID: "atelet:x", Ts: at, FlowType: FlowSubstrate, Session: "session-a", Detail: "sandbox resumed", Source: "loki"})
	ingest(s, chData{"substrate_actor_lifecycle": {row("ts", stamp(at.Add(time.Second)), "ActorName", "session-a",
		"TemplateName", "bot-0123456789ab", "Operation", "resume", "State", "running")}})
	if got := s.Recent(10); len(got) != 1 || got[0].Actor != "bot" && got[0].Agent != "bot" {
		t.Fatalf("unexpected %+v", got)
	}
}

func TestParseFilterRejectsBadInput(t *testing.T) {
	now := time.Now()
	for _, q := range []string{"range=1y", "from=yesterday", "agent=a'%20OR%201", "trace_id=zz", "session_id=../x",
		"from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z", "from=2026-03-01T00:00:00Z&to=2026-01-01T00:00:00Z"} {
		v, _ := url.ParseQuery(q)
		if _, err := parseFilter(v, now); err == nil {
			t.Errorf("%s was accepted", q)
		}
	}
	v, _ := url.ParseQuery("session_id=c1")
	if f, err := parseFilter(v, now); err != nil || !f.inSession("session-c1") || now.Sub(f.From) != maxHistory {
		t.Fatalf("unexpected %+v %v", f, err)
	}
}

func fakeClickHouse(t *testing.T, at time.Time) *ClickHouse {
	t.Helper()
	return fakeClickHouseWith(t, sample(at))
}

func fakeClickHouseWith(t *testing.T, d chData) *ClickHouse {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get("X-ClickHouse-Key") != "pw" || r.URL.Query().Has("password") {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		sql := r.URL.Query().Get("query")
		for table, rows := range d {
			if strings.Contains(sql, "FROM "+table+" ") {
				for _, x := range rows {
					_ = json.NewEncoder(w).Encode(x)
				}
			}
		}
	}))
	t.Cleanup(srv.Close)
	dir := t.TempDir()
	for k, v := range map[string]string{"username": "u", "password": "pw\n"} {
		if err := os.WriteFile(filepath.Join(dir, k), []byte(v), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return &ClickHouse{URL: srv.URL, AuthDir: dir}
}

func TestHistoryEndpoints(t *testing.T) {
	withCluster(t)
	b := testBuilder(t)
	b.CH = fakeClickHouse(t, time.Now().Add(-time.Minute))
	h := (&Server{Builder: b, Static: fstest.MapFS{}, History: &History{CH: b.CH}}).Handler()
	get := func(path string, v any) int {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if v != nil {
			if err := json.Unmarshal(w.Body.Bytes(), v); err != nil {
				t.Fatal(err)
			}
		}
		return w.Code
	}
	var list struct{ Runs []Run }
	if get("/api/telemetry/sessions?range=1h&active=1", &list) != 200 || len(list.Runs) != 1 || list.Runs[0].ID != "session-c1" || list.Runs[0].Spans != 2 {
		t.Fatalf("unexpected %+v", list)
	}
	var rep telemetryReplay
	if get("/api/telemetry/replay?trace_id="+trace, &rep) != 200 || rep.Count != 1 || len(rep.Spans) != 2 {
		t.Fatalf("unexpected %+v", rep)
	}
	// Empty lists must be present: the UI reads their length.
	raw := httptest.NewRecorder()
	h.ServeHTTP(raw, httptest.NewRequest("GET", "/api/telemetry/replay?agent=nobody", nil))
	if body := raw.Body.String(); !strings.Contains(body, `"events":[]`) || !strings.Contains(body, `"spans":[]`) {
		t.Fatalf("missing empty lists: %s", body)
	}
	if get("/api/telemetry/replay?agent=nobody", &rep) != 200 || rep.Count != 0 {
		t.Fatalf("agent filter let through %+v", rep.Events)
	}
	if get("/api/telemetry/replay?range=2w", nil) != 400 {
		t.Fatal("bad range accepted")
	}
}

func TestClickHouseCredentialSources(t *testing.T) {
	files := fakeClickHouse(t, time.Now()).AuthDir
	for _, c := range []struct {
		name, user, password, dir, want string
	}{
		{"environment wins over files", "env", "secret", files, "env"},
		{"files when the environment is unset", "", "", files, "u"},
		{"half an environment login falls back to files", "env", "", files, "u"},
		{"nothing at all", "", "", t.TempDir(), ""},
		{"no directory and no environment", "", "", "", ""},
	} {
		ch := &ClickHouse{URL: "http://x", User: c.user, Password: c.password, AuthDir: c.dir}
		user, _, ok := ch.credentials()
		if user != c.want || ok != (c.want != "") {
			t.Errorf("%s: got %q %v", c.name, user, ok)
		}
	}
}

func TestClickHouseDatabaseAndURL(t *testing.T) {
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		got = append(got, r.URL.Path+" "+r.URL.Query().Get("database"))
	}))
	defer srv.Close()
	for _, db := range []string{"", "other"} {
		ch := &ClickHouse{URL: srv.URL + "/", Database: db, User: "u", Password: "p"}
		if _, err := ch.query(context.Background(), "SELECT 1", nil); err != nil {
			t.Fatal(err)
		}
	}
	if strings.Join(got, ",") != "/ default,/ other" {
		t.Fatalf("got %q", got)
	}
}

func TestClickHouseUnavailableIsReported(t *testing.T) {
	missing := &ClickHouse{URL: "http://127.0.0.1:1", AuthDir: t.TempDir()}
	if _, err := missing.query(context.Background(), "SELECT 1", nil); err != errNotConfigured {
		t.Fatalf("got %v", err)
	}
	b := testBuilder(t)
	b.CH = missing
	if b.Build(0).Telemetry.Configured {
		t.Fatal("must not claim to be configured")
	}
	h := (&Server{Builder: b, Static: fstest.MapFS{}, History: &History{CH: missing}}).Handler()
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/api/telemetry/sessions", nil))
	if w.Code != 503 {
		t.Fatalf("got %d", w.Code)
	}
	down := fakeClickHouse(t, time.Now())
	down.URL = "http://127.0.0.1:1"
	if _, _, err := down.fetch(context.Background(), time.Now(), time.Now()); err == nil || strings.Contains(err.Error(), "127.0.0.1") {
		t.Fatalf("unexpected %v", err)
	}
}

func TestEgressQueryStringsAreStripped(t *testing.T) {
	e, ok := egressEvent(time.Now(), map[string]string{"ate.actor.name": "session-a", "http.host": "example.com",
		"http.method": "GET", "http.path": "/x?token=hunter2", "http.status": "200", "span.id": "1"})
	if !ok || strings.Contains(e.Detail, "hunter2") {
		t.Fatalf("unexpected %+v", e)
	}
}

// Sandbox names are not all "session-<id>": some are a plain UUID. Whatever the
// list shows must replay.
func TestEveryListedSessionReplays(t *testing.T) {
	withCluster(t)
	const plain = "5ee2676f-c8c9-42a9-b3b3-5ee27f7d8e15"
	at := time.Now().Add(-time.Minute)
	d := sample(at)
	d["substrate_actor_lifecycle"] = []map[string]string{row("ts", stamp(at), "ActorName", plain, "Atespace", "orchard",
		"TemplateName", "bot-0123456789ab", "Operation", "resume", "State", "running", "TraceId", "fedcba9876543210fedcba9876543210")}
	ch := fakeClickHouseWith(t, d)
	b := testBuilder(t)
	b.CH = ch
	h := (&Server{Builder: b, Static: fstest.MapFS{}, History: &History{CH: ch}}).Handler()
	get := func(path string, v any) {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 200 {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
		if err := json.Unmarshal(w.Body.Bytes(), v); err != nil {
			t.Fatal(err)
		}
	}
	var list struct{ Runs []Run }
	get("/api/telemetry/sessions?range=1h", &list)
	listed := map[string]bool{}
	for _, r := range list.Runs {
		listed[r.ID] = true
		var rep telemetryReplay
		get("/api/telemetry/replay?range=1h&session_id="+r.ID, &rep)
		if len(rep.Spans) < r.Spans || rep.Count < r.Events {
			t.Errorf("%s: listed %d spans and %d events, replayed %d and %d", r.ID, r.Spans, r.Events, len(rep.Spans), rep.Count)
		}
	}
	if !listed[plain] || !listed["session-c1"] {
		t.Fatalf("expected both sessions, got %v", listed)
	}
	// A bare conversation ID still finds its sandbox.
	var rep telemetryReplay
	get("/api/telemetry/replay?range=1h&session_id=c1", &rep)
	if rep.Count == 0 {
		t.Error("bare conversation ID replayed nothing")
	}
}

func TestWideLoadDoesNotBlockNarrow(t *testing.T) {
	h := &History{CH: fakeClickHouse(t, time.Now().Add(-time.Minute))}
	h.slot(maxHistory) <- struct{}{} // a 7-day load in progress
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	now := time.Now()
	if _, err := h.load(ctx, now.Add(-5*time.Minute), now); err != nil {
		t.Fatalf("narrow load waited behind the wide one: %v", err)
	}
	gone, stop := context.WithCancel(context.Background())
	stop()
	if _, err := h.load(gone, now.Add(-24*time.Hour), now); !errors.Is(err, context.Canceled) {
		t.Fatalf("an abandoned wide load should give up its place, got %v", err)
	}
}
