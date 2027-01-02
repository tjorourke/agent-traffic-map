package main

// The Overview timeline and replay read one normalised history, so the timeline,
// the Topology and the Events list show the same events.

import (
	"context"
	"errors"
	"io"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"sigs.k8s.io/yaml"
)

var timelineRanges = map[string]time.Duration{
	"1h": time.Hour, "24h": 24 * time.Hour, "7d": 7 * 24 * time.Hour, "30d": activityWindow,
}

const timelineTTL = time.Minute

type timelineRetention struct {
	Source string  `json:"source"`
	Hours  float64 `json:"hours"`
	Detail string  `json:"detail"`
}

type timelineData struct {
	From      time.Time           `json:"from"`
	To        time.Time           `json:"to"`
	Earliest  *time.Time          `json:"earliest,omitempty"`
	Events    []V5Event           `json:"events"`
	Servers   []V5Server          `json:"servers"`
	Llms      []V5Llm             `json:"llms"`
	Coverage  []Coverage          `json:"coverage"`
	Truncated bool                `json:"truncated"`
	Retention []timelineRetention `json:"retention"`
	Warnings  []string            `json:"warnings"`
	Memory    bool                `json:"memory,omitempty"`
}

type timelineCache struct {
	mu   sync.Mutex
	data map[string]*timelineData
}

func durationText(d time.Duration) string {
	unit := func(n float64, name string) string {
		if n == 1 {
			return "1 " + name
		}
		return strconv.FormatFloat(n, 'f', -1, 64) + " " + name + "s"
	}
	if d%(24*time.Hour) == 0 {
		return unit(d.Hours()/24, "day")
	}
	return unit(d.Hours(), "hour")
}

var ttlPattern = regexp.MustCompile(`(?i)^TTL\s+(?:TimestampTime|Timestamp)\s*\+\s*(?:toInterval(Day|Hour)\((\d+)\)|INTERVAL\s+(\d+)\s+(DAY|HOUR))`)

func parseTTL(engine string) (time.Duration, bool) {
	i := strings.Index(engine, "TTL ")
	if i < 0 {
		return 0, false
	}
	m := ttlPattern.FindStringSubmatch(engine[i:])
	if m == nil {
		return 0, false
	}
	n, err := strconv.Atoi(m[2] + m[3])
	if err != nil {
		return 0, false
	}
	if strings.EqualFold(m[1]+m[4], "day") {
		return time.Duration(n) * 24 * time.Hour, true
	}
	return time.Duration(n) * time.Hour, true
}

func parseLokiDuration(s string) (time.Duration, error) {
	for _, u := range []struct {
		suffix string
		hours  float64
	}{{"d", 24}, {"w", 168}, {"y", 8760}} {
		if strings.HasSuffix(s, u.suffix) {
			n, err := strconv.ParseFloat(strings.TrimSuffix(s, u.suffix), 64)
			if err != nil {
				return 0, err
			}
			return time.Duration(n * u.hours * float64(time.Hour)), nil
		}
	}
	return time.ParseDuration(s)
}

// lokiRetention keeps only the retention settings. The rest of Loki's
// configuration is neither returned nor logged.
func lokiRetention(ctx context.Context, base string) (time.Duration, bool) {
	if base == "" {
		return 0, false
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(base, "/")+"/config", nil)
	if err != nil {
		return 0, false
	}
	res, err := httpClient.Do(req)
	if err != nil {
		return 0, false
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 0, false
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return 0, false
	}
	var cfg struct {
		Compactor struct {
			Enabled bool `json:"retention_enabled"`
		} `json:"compactor"`
		Limits struct {
			Retention string `json:"retention_period"`
		} `json:"limits_config"`
	}
	if yaml.Unmarshal(raw, &cfg) != nil {
		return 0, false
	}
	if !cfg.Compactor.Enabled || cfg.Limits.Retention == "" {
		return 0, true
	}
	d, err := parseLokiDuration(cfg.Limits.Retention)
	return d, err == nil
}

func timelineRetentionOf(ctx context.Context, h *History) []timelineRetention {
	out := []timelineRetention{}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if h.CH.Configured() {
		rows, err := h.CH.query(ctx, "SELECT name, engine_full FROM system.tables WHERE database = currentDatabase() AND name IN ('otel_traces_json','genai_spans','substrate_actor_lifecycle','substrate_actor_requests','otel_logs_json') ORDER BY name", nil)
		names := map[string]string{
			"otel_traces_json":          "ClickHouse traces",
			"genai_spans":               "ClickHouse agent spans",
			"substrate_actor_lifecycle": "ClickHouse agent lifecycle",
			"substrate_actor_requests":  "ClickHouse agent requests",
			"otel_logs_json":            "ClickHouse logs",
		}
		if err == nil {

			for _, r := range rows {
				if d, ok := parseTTL(r["engine_full"]); ok {
					if d < activityWindow {
						name := orDefault(names[r["name"]], "ClickHouse "+r["name"])
						out = append(out, timelineRetention{Source: name, Hours: d.Hours(), Detail: name + " are kept for " + durationText(d)})
					}

				}
			}

		}
	}
	if d, ok := lokiRetention(ctx, h.LokiURL); ok && d > 0 && d < activityWindow {
		out = append(out, timelineRetention{Source: "Loki", Hours: d.Hours(), Detail: "Loki logs are kept for " + durationText(d)})
	}
	return out
}

// timelineWindow loads only the buckets revealed by panning.
func (s *Server) timelineWindow(w http.ResponseWriter, r *http.Request) {
	from, err1 := time.Parse(time.RFC3339Nano, r.URL.Query().Get("from"))
	to, err2 := time.Parse(time.RFC3339Nano, r.URL.Query().Get("to"))
	if err1 != nil || err2 != nil || !from.Before(to) || to.Sub(from) > activityWindow {
		fail(w, http.StatusBadRequest, errors.New("from and to must be RFC 3339 times, with to after from and at most 30 days later"))
		return
	}
	c := &s.timelineCache
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := r.Context().Err(); err != nil {
		fail(w, http.StatusServiceUnavailable, err)
		return
	}
	now := time.Now().UTC()
	from, to = from.UTC(), to.UTC()
	if to.After(now) {
		to = now
	}
	if limit := now.Add(-activityWindow); from.Before(limit) {
		from = limit
	}
	if !from.Before(to) {
		fail(w, http.StatusBadRequest, errors.New("the window must be within the last 30 days"))
		return
	}
	var best *timelineData
	for k, d := range c.data {
		if _, ok := timelineRanges[k]; !ok {
			continue
		}
		if now.Sub(d.To) > timelineTTL || d.Truncated || len(d.Warnings) > 0 || d.Memory {
			continue
		}
		if !d.From.After(from) && !d.To.Before(to) {
			best = d
			break
		}
	}
	if best == nil {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 2*time.Minute)
		defer cancel()
		best = s.buildTimeline(ctx, to, to.Sub(from))
		writeJSON(w, http.StatusOK, best)
		return
	}
	out := *best
	out.From, out.To = from, to
	out.Events = []V5Event{}
	for _, e := range best.Events {
		if !e.Ts.Before(from) && !e.Ts.After(to) {
			out.Events = append(out.Events, e)
		}
	}
	out.Earliest = nil
	if len(out.Events) > 0 {
		t := out.Events[0].Ts
		for _, e := range out.Events {
			if e.Ts.Before(t) {
				t = e.Ts
			}
		}
		out.Earliest = &t
	}
	writeJSON(w, http.StatusOK, &out)
}

func (s *Server) timeline(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Has("from") || r.URL.Query().Has("to") {
		s.timelineWindow(w, r)
		return
	}
	name := orDefault(r.URL.Query().Get("range"), "7d")
	span, ok := timelineRanges[name]
	if !ok {
		fail(w, http.StatusBadRequest, errors.New("range must be 1h, 24h, 7d or 30d"))
		return
	}
	c := &s.timelineCache
	// One load at a time; a waiting request reuses what the first one stored.
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := r.Context().Err(); err != nil {
		fail(w, http.StatusServiceUnavailable, err)
		return
	}
	now := time.Now().UTC()
	if c.data == nil {
		c.data = map[string]*timelineData{}
	}
	var bestKey string
	var best *timelineData
	for k, d := range c.data {
		if now.Sub(d.To) > timelineTTL {
			delete(c.data, k)
			continue
		}
		if timelineRanges[k] >= span && (best == nil || timelineRanges[k] < timelineRanges[bestKey]) {
			best, bestKey = d, k
		}
	}
	if best == nil {
		// A browser leaving the page should not discard a slow history load.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 2*time.Minute)
		defer cancel()
		d := s.buildTimeline(ctx, now, span)
		best = d
		// A completely unavailable history is retried by the next request.
		if !d.Memory {
			c.data[name] = d
		}
	}
	from := best.From
	events := best.Events
	if timelineRanges[bestKey] > span {
		from = best.To.Add(-span)
		events = []V5Event{}
		for _, e := range best.Events {
			if !e.Ts.Before(from) {
				events = append(events, e)
			}
		}
	}
	out := *best
	out.From, out.Events = from, events
	if timelineRanges[bestKey] > span {
		out.Earliest = nil
		if len(events) > 0 {
			t := events[len(events)-1].Ts
			out.Earliest = &t
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) buildTimeline(ctx context.Context, now time.Time, span time.Duration) *timelineData {
	b := s.Builder
	from := now.Add(-span)
	out := &timelineData{From: from, To: now, Events: []V5Event{}, Coverage: []Coverage{}, Retention: []timelineRetention{}, Warnings: []string{}}
	memory := b.Store.Recent(maxEvents)
	var events []Event
	loadedHistory := false
	if s.History != nil {
		data, err := s.History.load(ctx, from, now)
		if err != nil && errors.Is(err, errNotConfigured) {
			out.Warnings = append(out.Warnings, "History storage is not configured; only events in the server's memory are shown.")
		} else if err != nil {
			out.Warnings = append(out.Warnings, "History could not be loaded; only events in the server's memory are shown.")
		} else {
			loadedHistory = true
			events = slices.Clone(data.Events)
			out.Coverage = data.Cover
			rows, err := s.History.CH.query(ctx, olderQuery, map[string]string{"from": strconv.FormatInt(from.UnixNano(), 10), "to": strconv.FormatInt(now.UnixNano(), 10)})
			if err != nil {
				out.Warnings = append(out.Warnings, "Older agent spans could not be loaded.")
			} else {
				// Include older agent spans only where the history did not already
				// produce a normalised record of the same trace.
				events = append(events, timelineOlder(rows, data.Spans, data.Events)...)
				if len(rows) >= 20000 {
					out.Truncated = true
				}
			}
			for _, cv := range data.Cover {
				out.Truncated = out.Truncated || cv.Truncated
				if !cv.OK {
					out.Warnings = append(out.Warnings, cv.Source+" could not be read.")
				}
			}
			if len(data.Events) >= historyStore {
				out.Truncated = true
			}
		}
		out.Retention = timelineRetentionOf(ctx, s.History)
	} else {
		out.Warnings = append(out.Warnings, "History storage is not configured; only events in the server's memory are shown.")
	}
	if !loadedHistory {
		out.Memory = true
		events = slices.Clone(memory)
	} else {
		// Add events still in memory. The store correlates two records of one call.
		merged := NewStore()
		merged.max = historyStore + maxEvents
		for _, e := range events {
			merged.Add(e)
		}
		for _, e := range memory {
			if !e.Ts.Before(from) && !e.Ts.After(now) {
				merged.Add(e)
			}
		}
		events = merged.Recent(merged.max)
	}
	sort.SliceStable(events, func(i, j int) bool { return events[i].Ts.Before(events[j].Ts) })
	events = slices.Clone(b.visibility().Events(events))
	agents := b.Agents(events)
	pools, _ := b.Pools(agents)
	external, _ := b.external(ctx)
	idx := buildPolicies(b.Lister)
	idx.annotate(events)
	v := buildV5(v5Input{now: now, window: span, agents: agents, pools: pools, events: events, policies: idx, lister: b.Lister,
		external: external, posture: b.posture(), workerOf: map[string]string{}, clusters: b.Clusters.snapshot(), timeline: true})
	out.Events, out.Servers, out.Llms = v.Events, v.Servers, v.Llms
	if len(out.Events) > 0 {
		t := out.Events[len(out.Events)-1].Ts
		out.Earliest = &t
	}
	return out
}

func timelineOlder(rows []map[string]string, held []Span, events []Event) []Event {
	seen := map[string]bool{}
	for _, e := range events {
		seen[strings.TrimPrefix(e.ID, "span:")] = true
	}
	out := []Event{}
	for _, r := range rows {
		if seen[r["SpanId"]] {
			continue
		}
		seen[r["SpanId"]] = true
		out = append(out, olderCalls([]map[string]string{r}, held)...)
	}
	return out
}
