package main

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"
	"time"
)

func TestTimelineReturnsLongHistoryWithoutFeedLimit(t *testing.T) {
	withCluster(t)
	b := testBuilder(t)
	now := time.Now().UTC()
	b.CH = fakeClickHouse(t, now.Add(-20*24*time.Hour))
	// Loki's warning is expected when no Loki is configured, but the answer is still complete enough here.
	s := &Server{Builder: b, History: &History{CH: b.CH}}
	for i := 0; i < 305; i++ {
		b.Store.Add(Event{ID: fmt.Sprintf("test:%d", i), Ts: now.Add(-2*24*time.Hour - time.Duration(i)*time.Minute),
			Stage: "gateway", Actor: "bot", Target: "mcp-kagent-api", Hop: "agent>gateway>services",
			FlowType: FlowMCP, Tool: fmt.Sprintf("tool-%d", i), Verdict: VerdictAllow, Source: "loki"})
	}
	get := func(rangeName string) (int, timelineData) {
		w := httptest.NewRecorder()
		s.timeline(w, httptest.NewRequest("GET", "/api/timeline?range="+rangeName, nil))
		var d timelineData
		if w.Code == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &d); err != nil {
				t.Fatal(err)
			}
		}
		return w.Code, d
	}
	code, month := get("30d")
	if code != 200 {
		t.Fatalf("30d returned %d", code)
	}
	if month.To.Sub(month.From) < 29*24*time.Hour {
		t.Fatalf("window %+v", month)
	}
	if len(month.Events) <= 300 {
		t.Fatalf("timeline should return more than the 300 events of the live feed, got %d", len(month.Events))
	}
	if month.Earliest == nil || month.Earliest.After(now.Add(-19*24*time.Hour)) {
		t.Fatalf("20-day-old ClickHouse event missing: earliest %v", month.Earliest)
	}
	for _, e := range month.Events {
		if e.To != "" && e.Route == nil {
			t.Fatalf("event has no route: %+v", e)
		}
	}
	_, week := get("7d")
	for _, e := range week.Events {
		if e.Ts.Before(week.From) {
			t.Fatalf("7d returned an older event: %+v", e)
		}
	}
	if code, _ := get("1y"); code != 400 {
		t.Fatalf("invalid range returned %d", code)
	}
}

func TestTimelineRetention(t *testing.T) {
	cases := map[string]time.Duration{
		"MergeTree ORDER BY x TTL TimestampTime + toIntervalDay(7) SETTINGS index_granularity = 8192": 7 * 24 * time.Hour,
		"MergeTree ORDER BY x TTL Timestamp + toIntervalHour(30)":                                     30 * time.Hour,
		"MergeTree ORDER BY x TTL Timestamp + INTERVAL 3 DAY":                                         3 * 24 * time.Hour,
	}
	for engine, want := range cases {
		if got, ok := parseTTL(engine); !ok || got != want {
			t.Errorf("%q: got %v, %v", engine, got, ok)
		}
	}
	if _, ok := parseTTL("MergeTree ORDER BY x"); ok {
		t.Error("table without TTL reported retention")
	}
	if d, err := parseLokiDuration("7d"); err != nil || d != 7*24*time.Hour {
		t.Errorf("Loki duration: %v, %v", d, err)
	}
}

func TestTimelineReturnsRequestedPanWindow(t *testing.T) {
	withCluster(t)
	b := testBuilder(t)
	now := time.Now().UTC()
	s := &Server{Builder: b}
	for i := 0; i < 4; i++ {
		b.Store.Add(Event{ID: fmt.Sprintf("pan:%d", i), Ts: now.Add(-time.Duration(i+1) * time.Hour),
			Stage: "gateway", Actor: "bot", Target: "mcp-kagent-api", Hop: "agent>gateway>services",
			FlowType: FlowMCP, Tool: fmt.Sprintf("tool-%d", i), Verdict: VerdictAllow, Source: "loki"})
	}
	from, to := now.Add(-150*time.Minute), now.Add(-90*time.Minute)
	get := func(query string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		s.timeline(w, httptest.NewRequest("GET", "/api/timeline?"+query, nil))
		return w
	}
	w := get("from=" + from.Format(time.RFC3339Nano) + "&to=" + to.Format(time.RFC3339Nano))
	if w.Code != 200 {
		t.Fatalf("window returned %d: %s", w.Code, w.Body.String())
	}
	var d timelineData
	if err := json.Unmarshal(w.Body.Bytes(), &d); err != nil {
		t.Fatal(err)
	}
	if !d.From.Equal(from) || !d.To.Equal(to) {
		t.Fatalf("wrong window: %s to %s", d.From, d.To)
	}
	if len(d.Events) != 1 {
		t.Fatalf("expected one event in the window, got %d", len(d.Events))
	}
	for _, q := range []string{
		"from=" + from.Format(time.RFC3339Nano),
		"from=" + to.Format(time.RFC3339Nano) + "&to=" + from.Format(time.RFC3339Nano),
		"from=bad&to=bad",
	} {
		if w := get(q); w.Code != 400 {
			t.Errorf("%s returned %d, want 400", q, w.Code)
		}
	}
}
