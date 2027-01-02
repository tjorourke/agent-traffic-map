package main

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

var traceIDRe = regexp.MustCompile(`^[0-9a-f]{16,32}$`)

type Server struct {
	Builder  *Builder
	Recorder *Recorder
	TempoURL string
	Static   fs.FS
	History  *History
	// KagentUIURL is the kagent UI's base address with no trailing slash, or empty.
	KagentUIURL string

	timelineCache timelineCache
	tokens        tokenCache
	fx            factory
	auth          *authState
	eg            egressAdmin
	fix           fixAdmin
	status        *statusState
	approvals     *approvalState
	mock          *mockState // set by MOCK=1 only
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]string{"error": err.Error()})
}

// guard rejects cross-site and form-style POSTs.
func guard(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			fail(w, http.StatusUnsupportedMediaType, fmt.Errorf("application/json required"))
			return
		}
		if o := r.Header.Get("Origin"); o != "" {
			if u, err := url.Parse(o); err != nil || u.Host != r.Host {
				fail(w, http.StatusForbidden, fmt.Errorf("cross-origin request refused"))
				return
			}
		}
		r.Body = http.MaxBytesReader(w, r.Body, 4096)
		h(w, r)
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	s.authRoutes(mux)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /api/snapshot", func(w http.ResponseWriter, r *http.Request) {
		limit := 400
		if n, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && n > 0 {
			limit = min(n, maxEvents)
		}
		writeJSON(w, 200, s.Builder.Build(limit))
	})
	mux.HandleFunc("GET /api/events", s.events)
	mux.HandleFunc("GET /api/tokens", s.tokenUsage)
	mux.HandleFunc("GET /api/token-series", s.tokenSeries)
	mux.HandleFunc("GET /api/v5", s.v5)
	mux.HandleFunc("GET /api/activity", s.activity)
	mux.HandleFunc("GET /api/timeline", s.timeline)
	mux.HandleFunc("GET /api/telemetry/sessions", s.listRuns("session"))
	mux.HandleFunc("GET /api/telemetry/traces", s.listRuns("trace"))
	mux.HandleFunc("GET /api/telemetry/replay", s.replayTelemetry)
	mux.HandleFunc("GET /api/telemetry/spans", func(w http.ResponseWriter, r *http.Request) {
		if searching(r) {
			s.searchSpans(w, r)
			return
		}
		v := s.Builder.visibility()
		spans := v.Spans(s.Builder.CH.Recent(500), s.Builder.Store.Recent(maxEvents))
		writeJSON(w, 200, map[string]any{"configured": s.Builder.CH.Configured(), "spans": spans})
	})
	mux.HandleFunc("GET /api/trace/{id}", s.trace)
	mux.HandleFunc("GET /api/wholetrace", s.wholeTrace)

	// Replay is per viewer: start hands the client a recording to scrub through,
	// stop sends it back to live. Neither changes what other viewers see.
	mux.HandleFunc("POST /api/replay/start", guard(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID string `json:"id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			fail(w, 400, fmt.Errorf("invalid JSON"))
			return
		}
		rec, err := s.Recorder.Get(req.ID)
		if err != nil {
			fail(w, 404, err)
			return
		}
		writeJSON(w, 200, s.scoped(rec))
	}))
	mux.HandleFunc("POST /api/replay/stop", guard(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, map[string]string{"mode": "live"})
	}))
	mux.HandleFunc("GET /api/replay/recordings", func(w http.ResponseWriter, _ *http.Request) {
		on, n := s.Recorder.Status()
		writeJSON(w, 200, map[string]any{"recording": on, "captured": n, "recordings": s.Recorder.List()})
	})
	mux.HandleFunc("POST /api/record/start", guard(s.auth.admin(func(w http.ResponseWriter, _ *http.Request) {
		if err := s.Recorder.Start(); err != nil {
			fail(w, 409, err)
			return
		}
		writeJSON(w, 200, map[string]bool{"recording": true})
	})))
	mux.HandleFunc("POST /api/record/stop", guard(s.auth.admin(func(w http.ResponseWriter, _ *http.Request) {
		rec, err := s.Recorder.Stop()
		if err != nil {
			fail(w, 409, err)
			return
		}
		writeJSON(w, 200, map[string]any{"id": rec.ID, "count": rec.Count})
	})))
	s.factoryRoutes(mux)
	s.egressRoutes(mux)
	s.fixRoutes(mux)
	s.statusRoutes(mux)
	s.phoneRoutes(mux)
	s.approvalRoutes(mux)
	s.connectorRoutes(mux)
	mux.Handle("GET /", static(s.Static))
	return secure(mux, s.auth.origin())
}

// secure sets the page's policy. The page may ask the identity provider whether it
// answers before it sends the browser there to sign in, and nothing else off this site.
func secure(h http.Handler, issuer string) http.Handler {
	csp := "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'"
	if issuer != "" {
		csp += "; connect-src 'self' " + issuer
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", csp)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		h.ServeHTTP(w, r)
	})
}

func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", 500)
		return
	}
	ch, cancel := s.Builder.Store.Subscribe()
	defer cancel()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	fmt.Fprint(w, "event: hello\ndata: {\"mode\":\"live\"}\n\n")
	fl.Flush()
	beat := time.NewTicker(10 * time.Second)
	defer beat.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-beat.C:
			fmt.Fprint(w, "event: heartbeat\ndata: {}\n\n")
		case e := <-ch:
			if !s.Builder.visibility().Event(e) {
				continue
			}
			one := []Event{e}
			buildPolicies(s.Builder.Lister).annotate(one)
			b, _ := json.Marshal(one[0])
			fmt.Fprintf(w, "event: flow\ndata: %s\n\n", b)
		}
		fl.Flush()
	}
}

func (s *Server) trace(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !traceIDRe.MatchString(id) {
		fail(w, 400, fmt.Errorf("invalid trace id"))
		return
	}
	v := s.Builder.visibility()
	events, hidden := []Event{}, false
	for _, e := range s.Builder.Store.Recent(maxEvents) {
		if e.TraceID != id {
			continue
		}
		if v.Event(e) {
			events = append(events, e)
		} else {
			hidden = true
		}
	}
	// Spans are not attributed to a namespace, so a trace that reaches outside
	// the scope, or that has no visible event, is not shown at all.
	if !v.scope.All() && (hidden || len(events) == 0) {
		writeJSON(w, 200, map[string]any{"traceId": id, "events": []Event{}, "spans": []TraceSpan{}, "note": "This trace is outside the watched namespaces."})
		return
	}
	buildPolicies(s.Builder.Lister).annotate(events)
	spans, err := fetchSpans(r.Context(), s.TempoURL, id)
	msg := ""
	// ClickHouse keeps traces for 7 days, Tempo for one.
	if held := s.Builder.CH.spansFor(id); len(held) > 0 && len(spans) == 0 {
		spans, err = held, nil
	}
	if err != nil {
		spans, msg = []TraceSpan{}, "no spans in Tempo for this trace ("+err.Error()+")"
	}
	writeJSON(w, 200, map[string]any{"traceId": id, "events": events, "spans": spans, "note": msg})
}

// scoped drops what a recording holds from outside the watched namespaces.
func (s *Server) scoped(rec *Recording) *Recording {
	v := s.Builder.visibility()
	if v.scope.All() {
		return rec
	}
	out := *rec
	out.Events = v.Events(rec.Events)
	out.Count = len(out.Events)
	if rec.Snapshot != nil {
		snap := *rec.Snapshot
		snap.Events = v.Events(snap.Events)
		snap.Agents = slices.DeleteFunc(slices.Clone(snap.Agents), func(a Agent) bool { return !v.scope.Has(a.Namespace) })
		snap.Pools = slices.DeleteFunc(slices.Clone(snap.Pools), func(p Pool) bool { return !v.scope.Has(p.Namespace) })
		for i, p := range snap.Pools {
			outside := func(x Sandbox) bool { return x.Atespace != "" && !v.scope.Has(x.Atespace) }
			snap.Pools[i].Using = slices.DeleteFunc(slices.Clone(p.Using), outside)
			snap.Pools[i].Recent = slices.DeleteFunc(slices.Clone(p.Recent), outside)
			snap.Pools[i].BoundAgents = slices.DeleteFunc(slices.Clone(p.BoundAgents), v.hidden)
		}
		snap.Pods = slices.DeleteFunc(slices.Clone(snap.Pods), func(p PodInfo) bool {
			return (p.Role == "worker" || p.Role == "mcp" || p.Role == "kagent") && !v.scope.Has(p.Namespace)
		})
		snap.Posture.Exposures = slices.DeleteFunc(slices.Clone(snap.Posture.Exposures), func(x Exposure) bool { return !v.scope.Has(x.Namespace) })
		snap.EgressPolicies = slices.DeleteFunc(slices.Clone(snap.EgressPolicies), func(x string) bool { ns, _, _ := strings.Cut(x, "/"); return !v.scope.Has(ns) })
		snap.Scope = v.scope.List()
		out.Snapshot = &snap
	}
	return &out
}
