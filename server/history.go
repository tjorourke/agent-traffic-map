package main

// Historical telemetry: a time window is loaded from ClickHouse and Loki into a
// scratch store, so that history is correlated exactly as live traffic is.

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	maxHistory     = 7 * 24 * time.Hour
	historyStore   = 40000
	maxReplay      = 25000
	maxReplaySpans = 25000
	lokiHistory    = 5000 // Loki's page size
	lokiPages      = 6
	historyTTL     = 15 * time.Second
	narrowWindow   = 2 * time.Hour // the longest window a lookup loads
	narrowLoads    = 3
)

// Coverage says what each source contributed to a window.
type Coverage struct {
	Source    string     `json:"source"`
	OK        bool       `json:"ok"`
	Error     string     `json:"error,omitempty"`
	Rows      int        `json:"rows"`
	Truncated bool       `json:"truncated,omitempty"`
	Earliest  *time.Time `json:"earliest,omitempty"`
}

var (
	ranges    = map[string]time.Duration{"15m": 15 * time.Minute, "1h": time.Hour, "6h": 6 * time.Hour, "24h": 24 * time.Hour, "7d": maxHistory}
	agentRe   = regexp.MustCompile(`^[a-z0-9_-]{1,64}$`)
	spanIDRe  = regexp.MustCompile(`^[0-9a-f]{16}$`)
	outcomes  = []string{"", "ok", "blocked", "error"}
	sessionRe = regexp.MustCompile(`^[a-z0-9-]{1,72}$`)
)

type filter struct {
	From, To              time.Time
	Agent, Trace, Session string
	Span, Outcome         string
	bounded               bool // the caller gave a window of their own
}

func parseFilter(q url.Values, now time.Time) (filter, error) {
	f := filter{To: now, Agent: q.Get("agent"), Trace: orDefault(q.Get("trace_id"), q.Get("traceId")), Session: q.Get("session_id"),
		Span: q.Get("spanId"), Outcome: q.Get("outcome")}
	f.bounded = q.Get("range") != "" || q.Get("from") != "" || q.Get("to") != ""
	span := time.Hour
	if f.Trace != "" || f.Session != "" || f.Span != "" {
		span = maxHistory
	}
	if r := q.Get("range"); r != "" {
		d, ok := ranges[r]
		if !ok {
			return f, errors.New("range must be 15m, 1h, 6h, 24h or 7d")
		}
		span = d
	}
	var err error
	if v := q.Get("to"); v != "" {
		if f.To, err = time.Parse(time.RFC3339, v); err != nil {
			return f, errors.New("to must be RFC 3339")
		}
	}
	f.From = f.To.Add(-span)
	if v := q.Get("from"); v != "" {
		if f.From, err = time.Parse(time.RFC3339, v); err != nil {
			return f, errors.New("from must be RFC 3339")
		}
	}
	switch {
	case !f.From.Before(f.To):
		return f, errors.New("from must be before to")
	case f.To.Sub(f.From) > maxHistory:
		return f, errors.New("the window is limited to 7 days")
	case f.Agent != "" && !agentRe.MatchString(f.Agent):
		return f, errors.New("invalid agent")
	case f.Trace != "" && !traceIDRe.MatchString(f.Trace):
		return f, errors.New("invalid trace id")
	case f.Span != "" && !spanIDRe.MatchString(f.Span):
		return f, errors.New("invalid span id")
	case !slices.Contains(outcomes, f.Outcome):
		return f, errors.New("outcome must be ok, blocked or error")
	case f.Session != "" && !sessionRe.MatchString(f.Session):
		return f, errors.New("invalid session id")
	}
	return f, nil
}

type loaded struct {
	Events []Event
	Spans  []Span
	Cover  []Coverage
}

type History struct {
	CH      *ClickHouse
	LokiURL string

	mu           sync.Mutex // guards the fields below, never held while loading
	cache        map[string]cached
	wide, narrow chan struct{}
	activity     cachedActivity
}

// slot keeps the sources calm: one wide load at a time, and a few narrow ones,
// so that opening one trace never queues behind a 7-day list.
func (h *History) slot(window time.Duration) chan struct{} {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.wide == nil {
		h.wide, h.narrow = make(chan struct{}, 1), make(chan struct{}, narrowLoads)
	}
	if window > narrowWindow {
		return h.wide
	}
	return h.narrow
}

func (h *History) cachedWindow(key string) (loaded, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	c, ok := h.cache[key]
	return c.w, ok && time.Since(c.at) < historyTTL
}

type cached struct {
	at time.Time
	w  loaded
}

func (h *History) load(ctx context.Context, from, to time.Time) (loaded, error) {
	return h.loadWithout(ctx, from, to, "")
}

// loadWithout is load with one Loki source left out.
func (h *History) loadWithout(ctx context.Context, from, to time.Time, skip string) (loaded, error) {
	// Presets end "now", so they are cached to the nearest few seconds.
	key := from.Truncate(historyTTL).String() + to.Truncate(historyTTL).String() + skip
	if w, ok := h.cachedWindow(key); ok {
		return w, nil
	}
	slot := h.slot(to.Sub(from))
	select {
	case slot <- struct{}{}:
		defer func() { <-slot }()
	case <-ctx.Done():
		return loaded{}, ctx.Err()
	}
	// The load waited for may have been this one.
	if w, ok := h.cachedWindow(key); ok {
		return w, nil
	}
	if !h.CH.Configured() {
		return loaded{}, errNotConfigured
	}
	data, cover, err := h.CH.fetch(ctx, from, to)
	if err != nil {
		return loaded{}, fmt.Errorf("ClickHouse %w", err)
	}
	store := NewStore()
	store.max = historyStore

	loki := func(src lokiSource) {
		n, full := 0, false
		var earliest *time.Time
		err := errors.New("no Loki URL")
		end := to
		// Loki returns the newest page first; walk backwards until a short one.
		for page := 0; h.LokiURL != "" && page < lokiPages; page++ {
			got := 0
			err = lokiQuery(ctx, h.LokiURL, src.query, from, end, lokiHistory, func(ts int64, line string) {
				got++
				if t := time.Unix(0, ts).UTC(); earliest == nil || t.Before(*earliest) {
					earliest = &t
				}
				src.handle(store, ts, line)
			})
			n += got
			full = got >= lokiHistory
			if err != nil || !full {
				break
			}
			end = *earliest // the end is exclusive
		}
		cv := Coverage{Source: "loki:" + src.name, OK: err == nil, Rows: n, Truncated: full, Earliest: earliest}
		if err != nil {
			cv.Error = err.Error()
		}
		cover = append(cover, cv)
	}
	// Placements and sandbox events first, then ClickHouse, then the logs that
	// only Loki holds (egress and credentials).
	for _, src := range lokiSources {
		if src.name == "atelet" {
			loki(src)
		}
	}
	spans := ingest(store, data)
	for _, src := range lokiSources {
		if src.name != "atelet" && src.name != skip {
			loki(src)
		}
	}
	events := store.Recent(historyStore)
	for i := range spans {
		spans[i].EventID = store.resolve(spans[i].EventID)
	}
	sort.SliceStable(spans, func(i, j int) bool { return spans[i].StartMs < spans[j].StartMs })
	w := loaded{Events: events, Spans: spans, Cover: cover}
	// A caller that gave up part way leaves gaps, which must not be cached.
	if err := ctx.Err(); err != nil {
		return loaded{}, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.cache == nil {
		h.cache = map[string]cached{}
	}
	for k, c := range h.cache {
		if time.Since(c.at) >= historyTTL {
			delete(h.cache, k)
		}
	}
	h.cache[key] = cached{time.Now(), w}
	return w, nil
}

// inSession matches the ID exactly as the run list shows it (sandbox names are
// not all prefixed), and also accepts a bare conversation ID.
func (f filter) inSession(session string) bool {
	return session == f.Session || session == convSession(f.Session)
}

// narrow keeps what belongs to the chosen agent, trace or session. Records with
// no trace ID (credentials, some egress) join by sandbox and time.
func (f filter) narrow(w loaded) loaded {
	if f.Agent == "" && f.Trace == "" && f.Session == "" {
		return w
	}
	traces, sessions := map[string]bool{}, map[string]bool{}
	var lo, hi float64
	note := func(at float64) {
		if lo == 0 || at < lo {
			lo = at
		}
		hi = max(hi, at)
	}
	direct := func(trace, session, agent string) bool {
		return (f.Trace == "" || trace == f.Trace) && (f.Session == "" || f.inSession(session)) && (f.Agent == "" || agent == f.Agent)
	}
	for _, s := range w.Spans {
		if direct(s.TraceID, s.Session, s.Agent) && s.TraceID != "" {
			traces[s.TraceID] = true
		}
	}
	for _, e := range w.Events {
		agent := e.Agent
		if f.Agent != "" && (e.Actor == f.Agent || e.Target == f.Agent) {
			agent = f.Agent
		}
		if direct(e.TraceID, e.Session, agent) && e.TraceID != "" {
			traces[e.TraceID] = true
		}
	}
	for _, s := range w.Spans {
		if traces[s.TraceID] {
			note(s.StartMs)
			note(s.StartMs + s.DurMs)
			if s.Session != "" {
				sessions[s.Session] = true
			}
		}
	}
	for _, e := range w.Events {
		if traces[e.TraceID] {
			note(ms(e.Ts))
			if e.Session != "" {
				sessions[e.Session] = true
			}
		}
	}
	const slack = 10000 // ms
	match := func(trace, session string, at float64) bool {
		if traces[trace] {
			return true
		}
		if f.Session != "" && f.inSession(session) {
			return true
		}
		// A different trace in the same sandbox belongs to another run.
		return trace == "" && sessions[session] && at >= lo-slack && at <= hi+slack
	}
	out := loaded{Cover: w.Cover, Events: []Event{}, Spans: []Span{}}
	for _, e := range w.Events {
		if match(e.TraceID, e.Session, ms(e.Ts)) {
			if e.TraceID == "" {
				e.Inferred = true
			}
			out.Events = append(out.Events, e)
		}
	}
	for _, s := range w.Spans {
		if match(s.TraceID, s.Session, s.StartMs) {
			out.Spans = append(out.Spans, s)
		}
	}
	return out
}

type Run struct {
	ID         string    `json:"id"`
	Kind       string    `json:"kind"` // session | trace
	Start      time.Time `json:"start"`
	End        time.Time `json:"end"`
	DurationMs int64     `json:"durationMs"`
	Agents     []string  `json:"agents"`
	Spans      int       `json:"spans"`
	Events     int       `json:"events"`
	Badges     []string  `json:"badges"`
	Tokens     int64     `json:"tokens"`
	Errors     int       `json:"errors"`
	Blocked    int       `json:"blocked"`
}

func addUnique(l []string, v string) []string {
	if v == "" || slices.Contains(l, v) {
		return l
	}
	return append(l, v)
}

// runs groups a window by trace or by session, newest first.
func runs(w loaded, kind string) []Run {
	by := map[string]*Run{}
	get := func(trace, session string, at time.Time) *Run {
		id := trace
		if kind == "session" {
			id = session
		}
		if id == "" {
			return nil
		}
		r := by[id]
		if r == nil {
			r = &Run{ID: id, Kind: kind, Start: at, End: at, Agents: []string{}, Badges: []string{}}
			by[id] = r
		}
		if at.Before(r.Start) {
			r.Start = at
		}
		if at.After(r.End) {
			r.End = at
		}
		return r
	}
	sessionOf := map[string]string{}
	for _, s := range w.Spans {
		if s.TraceID != "" && s.Session != "" {
			sessionOf[s.TraceID] = s.Session
		}
	}
	for _, s := range w.Spans {
		at := time.Unix(0, int64(s.StartMs*1e6)).UTC()
		r := get(s.TraceID, orDefault(s.Session, sessionOf[s.TraceID]), at)
		if r == nil {
			continue
		}
		if end := at.Add(time.Duration(s.DurMs * 1e6)); end.After(r.End) {
			r.End = end
		}
		r.Spans++
		r.Agents = addUnique(r.Agents, s.Agent)
	}
	// Credential records carry no trace ID: give each to the run in the same
	// sandbox that was in progress at the time.
	during := func(e Event) string {
		best := ""
		for trace, session := range sessionOf {
			r := by[trace]
			if session == e.Session && r != nil && !e.Ts.Before(r.Start.Add(-10*time.Second)) && !e.Ts.After(r.End.Add(10*time.Second)) &&
				(best == "" || r.Start.After(by[best].Start)) {
				best = trace
			}
		}
		return best
	}
	for _, e := range w.Events {
		if kind == "trace" && e.TraceID == "" && e.Session != "" {
			e.TraceID = during(e)
		}
		r := get(e.TraceID, orDefault(e.Session, sessionOf[e.TraceID]), e.Ts)
		if r == nil {
			continue
		}
		r.Events++
		r.Agents = addUnique(r.Agents, e.Agent)
		r.Tokens += e.Tokens
		switch e.Verdict {
		case VerdictError:
			r.Errors++
		case VerdictBlock:
			r.Blocked++
		}
		badge := e.FlowType
		if strings.HasPrefix(e.Hop, "sandbox>egress") {
			badge = "egress"
			if e.FlowType == FlowCred {
				r.Badges = addUnique(r.Badges, FlowCred)
			}
		}
		if e.Hop == "runtime>tool" {
			badge = "tool"
		}
		if e.Hop != "runtime>run" {
			r.Badges = addUnique(r.Badges, badge)
		}
	}
	out := []Run{}
	for _, r := range by {
		r.DurationMs = r.End.Sub(r.Start).Milliseconds()
		sort.Strings(r.Badges)
		sort.Strings(r.Agents)
		out = append(out, *r)
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].End.Equal(out[j].End) {
			return out[i].End.After(out[j].End)
		}
		return out[i].ID < out[j].ID
	})
	return out
}

func (s *Server) window(w http.ResponseWriter, r *http.Request) (filter, loaded, bool) {
	f, err := parseFilter(r.URL.Query(), time.Now().UTC())
	if err != nil {
		fail(w, 400, err)
		return f, loaded{}, false
	}
	if s.History == nil {
		fail(w, 503, errNotConfigured)
		return f, loaded{}, false
	}
	// An ID picks its own window. A span ID always does, so that it is found
	// whatever range the screen was showing.
	if f.Span != "" || (f.Trace != "" && !f.bounded) {
		trace, lo, hi, found, err := s.History.CH.locate(r.Context(), f.Trace, f.Span)
		switch {
		case err != nil && !errors.Is(err, errNotConfigured):
			fail(w, 502, fmt.Errorf("ClickHouse %w", err))
			return f, loaded{}, false
		case found && f.Trace != "" && f.Trace != trace:
			return f, empty(), true // the span belongs to another trace
		case found:
			f.Trace = trace
			f.From, f.To = pad(lo, hi)
		case f.Span != "":
			f.Trace = ""
			return f, empty(), true
		}
	}
	data, err := s.History.load(r.Context(), f.From, f.To)
	if err != nil {
		status := 502
		if errors.Is(err, errNotConfigured) {
			status = 503
		}
		fail(w, status, err)
		return f, loaded{}, false
	}
	v := s.Builder.visibility()
	if !v.scope.All() {
		data = loaded{Cover: data.Cover, Events: v.Events(data.Events), Spans: v.Spans(data.Spans, data.Events)}
	}
	out := f.narrow(data)
	// Do not confirm that an ID exists when nothing of it may be shown.
	if f.Span != "" && len(out.Spans) == 0 && len(out.Events) == 0 {
		f.Trace = ""
	}
	return f, out, true
}

func empty() loaded { return loaded{Events: []Event{}, Spans: []Span{}, Cover: []Coverage{}} }

func (s *Server) listRuns(kind string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f, data, ok := s.window(w, r)
		if !ok {
			return
		}
		limit, offset := 50, 0
		if n, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && n > 0 {
			limit = min(n, 200)
		}
		if n, err := strconv.Atoi(r.URL.Query().Get("offset")); err == nil && n > 0 {
			offset = n
		}
		all := withOutcome(runs(data, kind), f.Outcome)
		if r.URL.Query().Get("active") == "1" {
			// Sandbox create, suspend and delete alone are housekeeping, not a run.
			all = slices.DeleteFunc(all, func(x Run) bool {
				return !slices.ContainsFunc(x.Badges, func(b string) bool { return b != FlowSubstrate })
			})
		}
		offset = min(offset, len(all))
		page := all[offset:min(offset+limit, len(all))]
		out := map[string]any{
			"from": f.From, "to": f.To, "total": len(all), "offset": offset,
			"runs": page, "coverage": data.Cover,
		}
		if kind == "trace" {
			byID := f.Span != "" || r.URL.Query().Get("traceId") != "" || r.URL.Query().Get("trace_id") != ""
			out["traces"] = summarise(data, page, f.Span, byID || r.URL.Query().Get("include") == "spans")
			out["traceId"], out["spanId"] = f.Trace, f.Span
		}
		writeJSON(w, 200, out)
	}
}

// Replay is a recording built from telemetry.
type telemetryReplay struct {
	Recording
	Events    []Event    `json:"events"` // always present, unlike a recording's
	Spans     []Span     `json:"spans"`
	Coverage  []Coverage `json:"coverage"`
	Truncated bool       `json:"truncated"`
	TraceID   string     `json:"traceId,omitempty"`
	SpanID    string     `json:"spanId,omitempty"`
}

func (s *Server) replayTelemetry(w http.ResponseWriter, r *http.Request) {
	f, data, ok := s.window(w, r)
	if !ok {
		return
	}
	events, spans := data.Events, data.Spans
	out := telemetryReplay{Coverage: data.Cover, TraceID: f.Trace, SpanID: f.Span}
	if len(events) > maxReplay {
		events, out.Truncated = events[len(events)-maxReplay:], true
	}
	if len(spans) > maxReplaySpans {
		spans, out.Truncated = spans[len(spans)-maxReplaySpans:], true
	}
	for _, c := range data.Cover {
		out.Truncated = out.Truncated || c.Truncated
	}
	events = slices.Clone(events)
	buildPolicies(s.Builder.Lister).annotate(events)
	name := f.From.Format("2 Jan 15:04") + " to " + f.To.Format("2 Jan 15:04 UTC")
	switch {
	case f.Trace != "":
		name = "trace " + f.Trace[:min(16, len(f.Trace))]
	case f.Session != "":
		name = "session " + shortID(f.Session)
	}
	if f.Agent != "" {
		name += ", agent " + f.Agent
	}
	snap := s.Builder.Build(0)
	snap.Events = []Event{}
	out.Recording = Recording{ID: "telemetry", Name: name, Kind: "telemetry", CreatedAt: time.Now().UTC(),
		Count: len(events), Snapshot: &snap, Events: events}
	out.Events = append([]Event{}, events...)
	out.Spans = append([]Span{}, spans...)
	writeJSON(w, 200, out)
}
