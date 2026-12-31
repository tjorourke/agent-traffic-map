package main

// Trace summaries, span views and the lookup that turns a span or trace ID
// into a narrow time window, so that a pasted ID does not read seven days.

import (
	"context"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"
)

const (
	maxSpanViews = 2000
	maxHops      = 6
)

// SpanView is one span in a trace summary or a span search.
type SpanView struct {
	TraceID      string            `json:"traceId"`
	SpanID       string            `json:"spanId"`
	ParentSpanID string            `json:"parentSpanId"`
	Service      string            `json:"service"`
	Name         string            `json:"name"`
	Agent        string            `json:"agent,omitempty"`
	StartTime    time.Time         `json:"startTime"`
	DurationMs   float64           `json:"durationMs"`
	Status       string            `json:"status"`
	Attributes   map[string]string `json:"attributes"`
	Matched      bool              `json:"matched,omitempty"`
}

// TraceSummary describes one trace. Spans are sent when a trace or span was
// asked for by ID, or with include=spans.
type TraceSummary struct {
	TraceID    string     `json:"traceId"`
	RootSpanID string     `json:"rootSpanId"`
	StartTime  time.Time  `json:"startTime"`
	DurationMs int64      `json:"durationMs"`
	Agent      string     `json:"agent"`
	Outcome    string     `json:"outcome"` // ok | blocked | error
	SpanCount  int        `json:"spanCount"`
	HopSummary string     `json:"hopSummary"`
	Spans      []SpanView `json:"spans,omitempty"`
}

func outcomeOf(r Run) string {
	switch {
	case r.Blocked > 0:
		return "blocked"
	case r.Errors > 0:
		return "error"
	}
	return "ok"
}

func startTime(ms float64) time.Time { return time.Unix(0, int64(ms*1e6)).UTC() }

func spanView(s Span, match string) SpanView {
	attrs := s.Attrs
	if attrs == nil {
		attrs = map[string]string{}
	}
	return SpanView{TraceID: s.TraceID, SpanID: s.SpanID, ParentSpanID: s.ParentID, Service: s.Service, Name: s.Name,
		Agent: s.Agent, StartTime: startTime(s.StartMs), DurationMs: s.DurMs, Status: s.Status, Attributes: attrs,
		Matched: match != "" && s.SpanID == match}
}

// summarise turns the runs of one page into trace summaries.
func summarise(w loaded, page []Run, match string, withSpans bool) []TraceSummary {
	spans := map[string][]Span{}
	for _, s := range w.Spans {
		spans[s.TraceID] = append(spans[s.TraceID], s)
	}
	out := []TraceSummary{}
	for _, r := range page {
		list := spans[r.ID]
		sort.SliceStable(list, func(i, j int) bool { return list[i].StartMs < list[j].StartMs })
		t := TraceSummary{TraceID: r.ID, StartTime: r.Start, DurationMs: r.DurationMs, Outcome: outcomeOf(r), SpanCount: len(list)}
		if len(r.Agents) > 0 {
			t.Agent = r.Agents[0]
		}
		ids := map[string]bool{}
		for _, s := range list {
			ids[s.SpanID] = true
		}
		hops := []string{}
		for _, s := range list {
			if t.RootSpanID == "" && (s.ParentID == "" || !ids[s.ParentID]) {
				t.RootSpanID = s.SpanID
			}
			if s.Service != "" && len(hops) < maxHops && !slices.Contains(hops, s.Service) {
				hops = append(hops, s.Service)
			}
			if withSpans && len(t.Spans) < maxSpanViews {
				t.Spans = append(t.Spans, spanView(s, match))
			}
		}
		t.HopSummary = strings.Join(hops, " → ")
		out = append(out, t)
	}
	return out
}

// withOutcome keeps the runs that ended the given way.
func withOutcome(all []Run, outcome string) []Run {
	if outcome == "" {
		return all
	}
	return slices.DeleteFunc(all, func(r Run) bool { return outcomeOf(r) != outcome })
}

// searching reports whether a span request asks about history rather than the
// newest live spans.
func searching(r *http.Request) bool {
	q := r.URL.Query()
	for _, k := range []string{"from", "to", "range", "spanId", "traceId", "trace_id", "agent", "outcome"} {
		if q.Get(k) != "" {
			return true
		}
	}
	return false
}

func (s *Server) searchSpans(w http.ResponseWriter, r *http.Request) {
	f, data, ok := s.window(w, r)
	if !ok {
		return
	}
	all := withOutcome(runs(data, "trace"), f.Outcome)
	keep := map[string]bool{}
	for _, run := range all {
		keep[run.ID] = true
	}
	views := []SpanView{}
	for _, sp := range data.Spans {
		if f.Outcome == "" || keep[sp.TraceID] {
			views = append(views, spanView(sp, f.Span))
		}
	}
	truncated := len(views) > maxSpanViews
	if truncated {
		// Keep the matched span in view when a long window is cut.
		at := slices.IndexFunc(views, func(v SpanView) bool { return v.Matched })
		start := len(views) - maxSpanViews
		if at >= 0 && at < start {
			start = max(0, at-maxSpanViews/2)
		}
		views = views[start : start+maxSpanViews]
	}
	writeJSON(w, 200, map[string]any{
		"configured": s.Builder.CH.Configured(), "from": f.From, "to": f.To, "traceId": f.Trace, "spanId": f.Span,
		"spans": views, "traces": summarise(data, all[:min(len(all), 50)], f.Span, false),
		"truncated": truncated, "coverage": data.Cover,
	})
}

// ---- lookup by ID ----

// Every table that carries both IDs, in the order they are tried.
var idTables = []string{"otel_traces_json", "substrate_actor_requests", "substrate_actor_lifecycle", "otel_logs_json"}

const retained = "Timestamp > now() - INTERVAL 7 DAY"

// locate finds the trace a span belongs to (when spanID is given) and the
// times that trace ran between. ok is false when ClickHouse does not hold it.
func (c *ClickHouse) locate(ctx context.Context, traceID, spanID string) (trace string, lo, hi time.Time, ok bool, err error) {
	if spanID != "" {
		traceID = ""
		for _, t := range idTables {
			rows, err := c.query(ctx, "SELECT TraceId FROM "+t+" WHERE SpanId={id:String} AND TraceId!='' AND "+retained+" LIMIT 1",
				map[string]string{"id": spanID})
			if err != nil {
				return "", lo, hi, false, err
			}
			if len(rows) > 0 {
				traceID = rows[0]["TraceId"]
				break
			}
		}
	}
	if !traceIDRe.MatchString(traceID) {
		return "", lo, hi, false, nil
	}
	for _, t := range idTables {
		rows, err := c.query(ctx, "SELECT toString(toUnixTimestamp64Nano(min(Timestamp))) AS lo, toString(toUnixTimestamp64Nano(max(Timestamp))) AS hi, toString(count()) AS n FROM "+
			t+" WHERE TraceId={id:String} AND "+retained, map[string]string{"id": traceID})
		if err != nil {
			return "", lo, hi, false, err
		}
		if len(rows) == 0 || atoi(rows[0]["n"]) == 0 {
			continue
		}
		a, b := nanos(rows[0]["lo"]), nanos(rows[0]["hi"])
		if !ok || a.Before(lo) {
			lo = a
		}
		if !ok || b.After(hi) {
			hi = b
		}
		ok = true
		if t == "otel_traces_json" {
			break
		}
	}
	return traceID, lo, hi, ok, nil
}

// pad widens a trace's own times to the window that is loaded around it, on
// cache boundaries so that two different windows never share a cache entry.
func pad(lo, hi time.Time) (time.Time, time.Time) {
	from := lo.Add(-30 * time.Second).Truncate(historyTTL)
	to := hi.Add(2 * time.Minute).Truncate(historyTTL).Add(historyTTL)
	if to.Sub(from) > maxHistory {
		to = from.Add(maxHistory)
	}
	return from.UTC(), to.UTC()
}
