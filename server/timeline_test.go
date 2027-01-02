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
