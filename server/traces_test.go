package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

const (
	agentSpan   = "aaaaaaaaaaaaaaaa"
	gatewaySpan = "bbbbbbbbbbbbbbbb"
)

// lookupClickHouse answers the ID lookups as well as the window queries.
func lookupClickHouse(t *testing.T, at time.Time) *ClickHouse {
	t.Helper()
	d := sample(at)
	d["otel_traces_json"][0]["SpanId"] = agentSpan
	d["otel_traces_json"][1]["SpanId"] = gatewaySpan
	d["otel_traces_json"][1]["ParentSpanId"] = agentSpan
	d["genai_spans"][0]["SpanId"] = agentSpan
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		sql, id := q.Get("query"), q.Get("param_id")
		enc := json.NewEncoder(w)
		switch {
		case strings.Contains(sql, "SpanId={id:String}"):
			if strings.Contains(sql, "FROM otel_traces_json ") && (id == agentSpan || id == gatewaySpan) {
				_ = enc.Encode(row("TraceId", trace))
			}
		case strings.Contains(sql, "min(Timestamp)"):
			if strings.Contains(sql, "FROM otel_traces_json ") && id == trace {
				_ = enc.Encode(row("lo", stamp(at), "hi", stamp(at.Add(time.Second)), "n", "2"))
			}
		default:
			for table, rows := range d {
				if strings.Contains(sql, "FROM "+table+" ") {
					for _, x := range rows {
						_ = enc.Encode(x)
					}
				}
			}
		}
	}))
	t.Cleanup(srv.Close)
	dir := t.TempDir()
	for k, v := range map[string]string{"username": "u", "password": "p"} {
		if err := os.WriteFile(filepath.Join(dir, k), []byte(v), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return &ClickHouse{URL: srv.URL, AuthDir: dir}
}

type searchReply struct {
	TraceID string         `json:"traceId"`
	Total   int            `json:"total"`
	Spans   []SpanView     `json:"spans"`
	Traces  []TraceSummary `json:"traces"`
}

func searcher(t *testing.T, b *Builder) func(string, any) int {
	h := (&Server{Builder: b, Static: fstest.MapFS{}, History: &History{CH: b.CH}}).Handler()
	return func(path string, v any) int {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if v != nil {
			if err := json.Unmarshal(w.Body.Bytes(), v); err != nil {
				t.Fatalf("%s: %v %s", path, err, w.Body)
			}
		}
		return w.Code
	}
}

func TestSpanIDFindsItsTrace(t *testing.T) {
	withCluster(t)
	b := testBuilder(t)
	// Older than the default hour: the lookup picks the window.
	b.CH = lookupClickHouse(t, time.Now().Add(-48*time.Hour))
	get := searcher(t, b)

	var list searchReply
	if code := get("/api/telemetry/traces?range=15m&spanId="+gatewaySpan, &list); code != 200 || list.TraceID != trace || len(list.Traces) != 1 {
		t.Fatalf("%d %+v", code, list)
	}
	got := list.Traces[0]
	if got.TraceID != trace || got.RootSpanID != agentSpan || got.SpanCount < 2 || got.Agent != "bot" || got.Outcome != "ok" || got.HopSummary == "" {
		t.Fatalf("summary %+v", got)
	}
	matched := 0
	for i, s := range got.Spans {
		if s.Matched {
			matched++
			if s.SpanID != gatewaySpan || s.ParentSpanID != agentSpan {
				t.Fatalf("wrong span flagged %+v", s)
			}
		}
		if i > 0 && s.StartTime.Before(got.Spans[i-1].StartTime) {
			t.Fatal("spans are out of order")
		}
	}
	if matched != 1 {
		t.Fatalf("matched %d", matched)
	}

	var spans searchReply
	if get("/api/telemetry/spans?spanId="+gatewaySpan, &spans) != 200 || spans.TraceID != trace || len(spans.Spans) < 2 {
		t.Fatalf("%+v", spans)
	}
	var rep telemetryReplay
	if get("/api/telemetry/replay?spanId="+gatewaySpan, &rep) != 200 || rep.TraceID != trace || rep.Count != 1 {
		t.Fatalf("%+v", rep)
	}
	var none searchReply
	if get("/api/telemetry/spans?spanId=cccccccccccccccc", &none) != 200 || len(none.Spans) != 0 || none.TraceID != "" {
		t.Fatalf("unknown span returned %+v", none)
	}
	if get("/api/telemetry/traces?traceId="+trace+"&spanId=cccccccccccccccc", &none) != 200 || len(none.Traces) != 0 {
		t.Fatalf("unknown span with a trace returned %+v", none)
	}
}

func TestSearchFilters(t *testing.T) {
	withCluster(t)
	b := testBuilder(t)
	at := time.Now().Add(-time.Minute)
	b.CH = lookupClickHouse(t, at)
	get := searcher(t, b)
	from, to := at.Add(-time.Minute).UTC().Format(time.RFC3339), at.Add(time.Minute).UTC().Format(time.RFC3339)
	for query, want := range map[string]int{
		"from=" + from + "&to=" + to: 1,
		"range=1h&outcome=ok":        1,
		"range=1h&outcome=blocked":   0,
		"range=1h&agent=bot":         1,
		"range=1h&agent=nobody":      0,
	} {
		var list searchReply
		if code := get("/api/telemetry/traces?"+query, &list); code != 200 || len(list.Traces) != want {
			t.Errorf("%s: %d, %d traces", query, code, len(list.Traces))
		}
		if want == 1 && list.Traces[0].Spans != nil {
			t.Errorf("%s: a listing must not carry spans", query)
		}
	}
	for _, bad := range []string{"spanId=xyz", "spanId=" + trace, "outcome=fine", "traceId=zz"} {
		if code := get("/api/telemetry/spans?"+bad, nil); code != 400 {
			t.Errorf("%s: %d", bad, code)
		}
	}
	var live struct {
		Configured bool
		Spans      []Span
	}
	if get("/api/telemetry/spans", &live) != 200 || !live.Configured {
		t.Fatal("the live span feed changed")
	}
}

func TestSpanIDOutsideScopeIsNotConfirmed(t *testing.T) {
	withCluster(t)
	b := scoped(t, "team-b")
	b.CH = lookupClickHouse(t, time.Now().Add(-time.Minute))
	get := searcher(t, b)
	for _, path := range []string{"/api/telemetry/spans?spanId=" + gatewaySpan, "/api/telemetry/traces?spanId=" + gatewaySpan} {
		var got searchReply
		if code := get(path, &got); code != 200 || got.TraceID != "" || len(got.Spans) != 0 || len(got.Traces) != 0 {
			t.Errorf("%s: %d %+v", path, code, got)
		}
	}
}
