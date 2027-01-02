package main

// Longer and custom time windows for the MCP, Agents, LLM and Charts views.
// The usual ranges (1h, 24h, 7d) keep reading the server's recent events, as before.
// 30d and a custom from/to read the same history the Overview timeline reads, and
// build the same model, so the lists, counts and charts agree with each other.

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"sync"
	"time"
)

const customRange = "custom"

var windowCache = struct {
	mu   sync.Mutex
	data map[string]*windowEntry
}{data: map[string]*windowEntry{}}

type windowEntry struct {
	truncated bool
	at        time.Time
	events    []Event
	cover     []Coverage
	notes     []string
}

type windowInfo struct {
	From      time.Time  `json:"from"`
	To        time.Time  `json:"to"`
	Earliest  *time.Time `json:"earliest,omitempty"`
	History   bool       `json:"history"`
	Truncated bool       `json:"truncated,omitempty"`
	Notes     []string   `json:"notes,omitempty"`
}

// parseWindow reads range=30d or range=custom&from=&to= (RFC 3339). ok is false
// when the request asks for one of the usual ranges.
func parseWindow(r *http.Request, now time.Time) (name string, from, to time.Time, ok bool, err error) {
	q := r.URL.Query()
	switch q.Get("range") {
	case "30d":
		return "30d", now.Add(-activityWindow), now, true, nil
	case customRange:
		f, errF := time.Parse(time.RFC3339, q.Get("from"))
		t, errT := time.Parse(time.RFC3339, q.Get("to"))
		if errF != nil || errT != nil {
			return "", time.Time{}, time.Time{}, true, errors.New("from and to must be RFC 3339 times")
		}
		f, t = f.UTC(), t.UTC()
		if !f.Before(t) {
			return "", time.Time{}, time.Time{}, true, errors.New("from must be before to")
		}
		if t.After(now.Add(time.Minute)) {
			t = now
		}
		if t.Sub(f) > activityWindow {
			f = t.Add(-activityWindow)
		}
		return customRange, f, t, true, nil
	}
	return "", time.Time{}, time.Time{}, false, nil
}

// historyEvents loads the normalised history between from and to, the same way
// the timeline does: stored history, older agent spans, then events still in memory.
func (s *Server) historyEvents(ctx context.Context, from, to time.Time) ([]Event, []Coverage, []string, bool) {
	b := s.Builder
	key := from.Truncate(time.Minute).String() + to.Truncate(time.Minute).String()
	windowCache.mu.Lock()
	if e, ok := windowCache.data[key]; ok && time.Since(e.at) < timelineTTL {
		windowCache.mu.Unlock()
		return e.events, e.cover, e.notes, e.truncated
	}
	windowCache.mu.Unlock()

	memory := b.Store.Recent(maxEvents)
	var events []Event
	cover := []Coverage{}
	notes := []string{}
	loaded := false
	truncated := false
	if s.History != nil {
		data, err := s.History.load(ctx, from, to)
		if err != nil {
			notes = append(notes, "History could not be loaded; only events in the server's memory are shown.")
		} else {
			loaded = true
			events = slices.Clone(data.Events)
			cover = data.Cover
			rows, err := s.History.CH.query(ctx, olderQuery, map[string]string{"from": strconv.FormatInt(from.UnixNano(), 10), "to": strconv.FormatInt(to.UnixNano(), 10)})
			if err != nil {
				notes = append(notes, "Older agent spans could not be loaded.")
			} else {
				events = append(events, timelineOlder(rows, data.Spans, data.Events)...)
				truncated = truncated || len(rows) >= 20000
			}
			for _, cv := range cover {
				truncated = truncated || cv.Truncated
			}
			truncated = truncated || len(data.Events) >= historyStore
		}
	} else {
		notes = append(notes, "History storage is not configured; only events in the server's memory are shown.")
	}
	if !loaded {
		events = slices.Clone(memory)
	} else {
		merged := NewStore()
		merged.max = historyStore + maxEvents
		for _, e := range events {
			merged.Add(e)
		}
		for _, e := range memory {
			if !e.Ts.Before(from) && !e.Ts.After(to) {
				merged.Add(e)
			}
		}
		events = merged.Recent(merged.max)
	}
	events = slices.DeleteFunc(events, func(e Event) bool { return e.Ts.Before(from) || e.Ts.After(to) })
	sort.SliceStable(events, func(i, j int) bool { return events[i].Ts.Before(events[j].Ts) })
	if loaded {
		windowCache.mu.Lock()
		for k, e := range windowCache.data {
			if time.Since(e.at) > timelineTTL {
				delete(windowCache.data, k)
			}
		}
		windowCache.data[key] = &windowEntry{at: time.Now(), events: events, cover: cover, notes: notes, truncated: truncated}
		windowCache.mu.Unlock()
	}
	return events, cover, notes, truncated
}

// windowTokens reads token totals between from and to.
func (s *Server) windowTokens(ctx context.Context, name string, from, to time.Time) TokenReport {
	report := TokenReport{Range: name, From: from, To: to, Rows: []TokenRow{}}
	report.Configured = s.Builder.CH.Configured()
	rows, err := s.Builder.CH.query(ctx, tokenQuery, map[string]string{
		"from": strconv.FormatInt(from.UnixNano(), 10), "to": strconv.FormatInt(to.Add(time.Minute).UnixNano(), 10),
	})
	if err != nil {
		report.Error = err.Error()
	}
	tokenReport(rows, s.Builder.Scope, &report)
	return report
}

// v5Window answers /api/v5 for 30d and custom windows. It returns false when the
// request is for one of the usual ranges, which the existing handler serves.
func (s *Server) v5Window(w http.ResponseWriter, r *http.Request) bool {
	realNow := time.Now().UTC()
	name, from, to, ok, err := parseWindow(r, realNow)
	if !ok {
		return false
	}
	if err != nil {
		fail(w, http.StatusBadRequest, err)
		return true
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 2*time.Minute)
	defer cancel()
	b := s.Builder
	events, _, notes, truncated := s.historyEvents(ctx, from, to)
	events = slices.Clone(b.visibility().Events(events))
	agents := b.Agents(events)
	pools, _ := b.Pools(agents)
	external, regErr := b.external(ctx)
	idx := buildPolicies(b.Lister)
	idx.annotate(events)
	workerOf := map[string]string{}
	uid := map[string]string{}
	for _, p := range b.Lister.List("pods") {
		uid[string(p.GetUID())] = p.GetName()
	}
	for session, p := range b.Store.Placements() {
		if n := uid[p.WorkerUID]; n != "" {
			workerOf[session] = n
		}
	}
	tokens := s.windowTokens(ctx, name, from, to)
	in := v5Input{now: to, window: to.Sub(from), agents: agents, pools: pools, events: events, policies: idx, lister: b.Lister,
		external: external, tokens: tokens, posture: b.posture(), workerOf: workerOf, clusters: b.Clusters.snapshot()}
	out := buildV5(in)
	full := out
	agent := r.URL.Query().Get("agent")
	if len(agent) > 253 {
		agent = ""
	}
	if agent != "" {
		in.agent = agent
		out = buildV5(in)
		out.AgentFilter, out.Agents = agent, full.Agents
	}
	out.Range, out.GatewayError = name, regErr
	out.Discovery = currentRegistry().evidence
	out.KagentUIURL = s.KagentUIURL
	out.Sources = b.Store.Health()
	for _, n := range notes {
		out.Unavailable = append(out.Unavailable, V5Gap{"History", n})
	}
	if tokens.Error != "" || !tokens.Configured {
		out.Unavailable = append(out.Unavailable, V5Gap{"Token totals", orDefault(tokens.Error, "ClickHouse is not configured")})
	}
	out.Traces, out.TraceNote = b.joinedTraces(ctx, from, to)
	full.Range = name
	out.Advisories = advise(full, b.Lister, events, b.posture().Exposures)
	found, checks := identityChecks(full, events, name)
	out.Checks = checks
	out.Advisories = append(out.Advisories, found...)
	sort.SliceStable(out.Advisories, func(i, j int) bool { return out.Advisories[i].Sev > out.Advisories[j].Sev })
	if agent != "" {
		out.Advisories = slices.DeleteFunc(out.Advisories, func(a Advisory) bool { return a.Who != agent })
	}
	info := windowInfo{From: from, To: to, History: true, Truncated: truncated, Notes: notes}
	if len(events) > 0 {
		t := events[0].Ts
		info.Earliest = &t
	}
	out.Window = &info
	writeJSON(w, 200, out)
	return true
}

// tokenPoint is one model call's usage, for tokens over time.
type tokenPoint struct {
	Ts     time.Time `json:"ts"`
	Agent  string    `json:"agent"`
	Model  string    `json:"model"`
	Input  int64     `json:"input"`
	Output int64     `json:"output"`
}

var tokenPointQuery = "SELECT toString(toUnixTimestamp64Nano(max(Timestamp))) AS ts, any(if(ServiceName != '', toString(ServiceName), toString(AgentName))) AS Agent, " +
	"any(toString(Model)) AS Model, toString(max(InputTokens)) AS input, toString(max(OutputTokens)) AS output " +
	"FROM genai_spans WHERE Operation = 'generate_content' AND " + window("Timestamp") + " GROUP BY SpanId ORDER BY ts"

// tokenSeries answers GET /api/token-series for the same ranges as /api/v5,
// including 30d and custom from/to. Each point is one model call.
func (s *Server) tokenSeries(w http.ResponseWriter, r *http.Request) {
	now := time.Now().UTC()
	name, from, to, ok, err := parseWindow(r, now)
	if err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if !ok {
		name = r.URL.Query().Get("range")
		d, known := v5Ranges[name]
		if !known {
			name, d = "24h", 24*time.Hour
		}
		to, from = now, now.Add(-d)
	}
	points := []tokenPoint{}
	out := map[string]any{"range": name, "from": from, "to": to, "points": points}
	if !s.Builder.CH.Configured() {
		out["error"] = "ClickHouse is not configured"
		writeJSON(w, 200, out)
		return
	}
	rows, err := s.Builder.CH.query(r.Context(), tokenPointQuery, map[string]string{
		"from": strconv.FormatInt(from.UnixNano(), 10), "to": strconv.FormatInt(to.Add(time.Minute).UnixNano(), 10),
	})
	if err != nil {
		out["error"] = err.Error()
		writeJSON(w, 200, out)
		return
	}
	for _, row := range rows {
		ts := nanos(row["ts"])
		if ts.IsZero() || ts.After(to.Add(time.Minute)) {
			continue
		}
		points = append(points, tokenPoint{Ts: ts, Agent: row["Agent"], Model: row["Model"], Input: int64(atoi(row["input"])), Output: int64(atoi(row["output"]))})
	}
	out["points"] = points
	writeJSON(w, 200, out)
}
