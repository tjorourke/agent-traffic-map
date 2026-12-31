package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// followSameHost follows a redirect on the same host and port, or its upgrade from http
// to https, and nothing else: a request may carry a credential or a sign-in form.
func followSameHost(next *http.Request, via []*http.Request) error {
	from := via[0].URL
	upgrade := from.Scheme == "http" && next.URL.Scheme == "https" && strings.EqualFold(from.Hostname(), next.URL.Hostname())
	if len(via) < 10 && (upgrade || next.URL.Scheme == from.Scheme && urlAddress(from) == urlAddress(next.URL)) {
		return nil
	}
	return http.ErrUseLastResponse
}

var httpClient = &http.Client{CheckRedirect: followSameHost, Timeout: 15 * time.Second}

func getJSON(ctx context.Context, u string, v any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	res, err := httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("unreachable")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d", res.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(res.Body, 32<<20)).Decode(v)
}

func every(ctx context.Context, d time.Duration, fn func()) {
	t := time.NewTicker(d)
	defer t.Stop()
	for {
		fn()
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// ---- Loki ----

type lokiSource struct {
	name, query string
	handle      func(*Store, int64, string)
}

var lokiSources = []lokiSource{
	{"atelet", `{app="atelet"} |~ "Restore|Checkpoint"`, func(s *Store, _ int64, line string) {
		p, e := ateletRecord(line)
		if p != nil {
			s.Place(*p)
		}
		if e != nil {
			s.Add(*e)
		}
	}},
	{"credential", `{app="k8s-credential-provider"} |= "resolving credential"`, func(s *Store, _ int64, line string) {
		if e, ok := credentialEvent(line); ok {
			s.Add(e)
		}
	}},
	{"router", `{app="atenet-router"} |= "ate.actor.name="`, accessHandler(routerEvent)},
	{"proxy", `{app=~".+"} |= "request gateway="`, accessHandler(func(ts time.Time, f map[string]string) (Event, bool) {
		return proxyEvent(ts, f, "loki")
	})},
	{"egress", `{app="atenet-egress"} |= "request request.id=" != "/opentelemetry.proto."`, accessHandler(egressEvent)},
}

func accessHandler(fn func(time.Time, map[string]string) (Event, bool)) func(*Store, int64, string) {
	return func(s *Store, _ int64, line string) {
		if ts, f, ok := parseAccessLine(line); ok {
			if e, ok := fn(ts, f); ok {
				s.Add(e)
			}
		}
	}
}

func lokiQuery(ctx context.Context, base, query string, start, end time.Time, limit int, fn func(int64, string)) error {
	var r struct {
		Data struct {
			Result []struct {
				Values [][2]string `json:"values"`
			} `json:"result"`
		} `json:"data"`
	}
	q := url.Values{
		"query": {query}, "limit": {strconv.Itoa(limit)}, "direction": {"backward"},
		"start": {strconv.FormatInt(start.UnixNano(), 10)}, "end": {strconv.FormatInt(end.UnixNano(), 10)},
	}
	if err := getJSON(ctx, base+"/loki/api/v1/query_range?"+q.Encode(), &r); err != nil {
		return err
	}
	for _, st := range r.Data.Result {
		for _, v := range st.Values {
			ts, _ := strconv.ParseInt(v[0], 10, 64)
			fn(ts, v[1])
		}
	}
	return nil
}

func runLoki(ctx context.Context, base string, store *Store, backfill time.Duration) {
	var wg sync.WaitGroup
	for _, src := range lokiSources {
		wg.Add(1)
		go func() {
			defer wg.Done()
			window := backfill
			limit := 1000
			every(ctx, 2*time.Second, func() {
				now := time.Now()
				err := lokiQuery(ctx, base, src.query, now.Add(-window), now.Add(time.Minute), limit, func(ts int64, l string) {
					src.handle(store, ts, l)
				})
				store.SetHealth("loki:"+src.name, err)
				if err == nil {
					// Overlap generously: log shipping can lag and IDs de-duplicate.
					window, limit = 2*time.Minute, 500
				}
			})
		}()
	}
	wg.Wait()
}

// ---- Tempo ----

type otlpValue struct {
	S *string  `json:"stringValue"`
	I *string  `json:"intValue"`
	D *float64 `json:"doubleValue"`
	B *bool    `json:"boolValue"`
}

func (v otlpValue) String() string {
	switch {
	case v.S != nil:
		return *v.S
	case v.I != nil:
		return *v.I
	case v.D != nil:
		return strconv.FormatFloat(*v.D, 'f', -1, 64)
	case v.B != nil:
		return strconv.FormatBool(*v.B)
	}
	return ""
}

type otlpAttr struct {
	Key   string    `json:"key"`
	Value otlpValue `json:"value"`
}

func attrMap(a []otlpAttr) map[string]string {
	m := map[string]string{}
	for _, x := range a {
		m[x.Key] = x.Value.String()
	}
	return m
}

type tempoTrace struct {
	Batches []struct {
		Resource struct {
			Attributes []otlpAttr `json:"attributes"`
		} `json:"resource"`
		ScopeSpans []struct {
			Spans []struct {
				Name       string     `json:"name"`
				Kind       string     `json:"kind"`
				Start      string     `json:"startTimeUnixNano"`
				End        string     `json:"endTimeUnixNano"`
				Attributes []otlpAttr `json:"attributes"`
			} `json:"spans"`
		} `json:"scopeSpans"`
	} `json:"batches"`
}

// TraceSpan is one span of a trace view.
type TraceSpan struct {
	Service string            `json:"service"`
	Name    string            `json:"name"`
	StartMs float64           `json:"startMs"`
	DurMs   float64           `json:"durMs"`
	Attrs   map[string]string `json:"attrs"`
}

// spanAllow is an allow-list: anything else (headers, queries, keys) is dropped.
var spanAllow = []string{
	"gateway", "listener", "server.address", "server.port", "route", "protocol", "reason", "http.request.method", "http.response.status_code",
	"mcp.method.name", "mcp.target", "gen_ai.tool.name", "gen_ai.request.model", "gen_ai.response.model",
	"gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens", "a2a.method", "a2a.task.state",
}

func fetchSpans(ctx context.Context, base, id string) ([]TraceSpan, error) {
	var t tempoTrace
	if err := getJSON(ctx, base+"/api/traces/"+url.PathEscape(id), &t); err != nil {
		return nil, err
	}
	out := []TraceSpan{}
	for _, b := range t.Batches {
		svc := attrMap(b.Resource.Attributes)["service.name"]
		for _, ss := range b.ScopeSpans {
			for _, s := range ss.Spans {
				start, _ := strconv.ParseInt(s.Start, 10, 64)
				end, _ := strconv.ParseInt(s.End, 10, 64)
				all, keep := attrMap(s.Attributes), map[string]string{}
				for _, k := range spanAllow {
					if v := all[k]; v != "" {
						keep[k] = v
					}
				}
				out = append(out, TraceSpan{svc, s.Name, float64(start) / 1e6, float64(end-start) / 1e6, keep})
			}
		}
	}
	return out, nil
}

func pollTempo(ctx context.Context, base string, store *Store, done map[string]time.Time) error {
	now := time.Now()
	for k, at := range done {
		if now.Sub(at) > 15*time.Minute {
			delete(done, k)
		}
	}
	q := url.Values{
		"q": {`{span.gateway != nil}`}, "limit": {"30"},
		"start": {strconv.FormatInt(now.Add(-5*time.Minute).Unix(), 10)},
		"end":   {strconv.FormatInt(now.Unix(), 10)},
	}
	var r struct {
		Traces []struct {
			TraceID string `json:"traceID"`
		} `json:"traces"`
	}
	if err := getJSON(ctx, base+"/api/search?"+q.Encode(), &r); err != nil {
		return err
	}
	for _, tr := range r.Traces {
		if _, ok := done[tr.TraceID]; ok {
			continue
		}
		var t tempoTrace
		if err := getJSON(ctx, base+"/api/traces/"+url.PathEscape(tr.TraceID), &t); err != nil {
			continue
		}
		done[tr.TraceID] = now
		for _, b := range t.Batches {
			for _, ss := range b.ScopeSpans {
				for _, s := range ss.Spans {
					if s.Kind != "SPAN_KIND_SERVER" {
						continue
					}
					f := attrMap(s.Attributes)
					f["http.status"] = f["http.response.status_code"]
					f["http.path"] = f["url.path"]
					f["trace.id"], f["span.id"] = orDefault(f["trace.id"], tr.TraceID), f["span.id"]
					end, _ := strconv.ParseInt(s.End, 10, 64)
					if e, ok := proxyEvent(time.Unix(0, end).UTC(), f, "tempo"); ok {
						store.Add(e)
					}
				}
			}
		}
	}
	return nil
}

func orDefault(v, d string) string {
	if v == "" {
		return d
	}
	return v
}

func runTempo(ctx context.Context, base string, store *Store) {
	done := map[string]time.Time{}
	every(ctx, 10*time.Second, func() { store.SetHealth("tempo", pollTempo(ctx, base, store, done)) })
}

// ---- Prometheus ----

const (
	promRate    = `sum(rate(agentgateway_requests_total{gateway!=""}[5m]))*60`
	promBlocked = `sum(agentgateway_requests_total{pod=~"atenet-egress.*",reason="Authorization",status="403"})`
)

type Prom struct {
	mu              sync.RWMutex
	perMin, blocked *float64
}

func (p *Prom) Values() (*float64, *float64) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.perMin, p.blocked
}

func promQuery(ctx context.Context, base, q string) (*float64, error) {
	var r struct {
		Data struct {
			Result []struct {
				Value [2]any `json:"value"`
			} `json:"result"`
		} `json:"data"`
	}
	if err := getJSON(ctx, base+"/api/v1/query?query="+url.QueryEscape(q), &r); err != nil {
		return nil, err
	}
	v := 0.0 // no matching series means nothing counted
	if len(r.Data.Result) > 0 {
		s, _ := r.Data.Result[0].Value[1].(string)
		var err error
		if v, err = strconv.ParseFloat(s, 64); err != nil {
			return nil, err
		}
	}
	return &v, nil
}

func runProm(ctx context.Context, base string, store *Store, p *Prom) {
	every(ctx, 5*time.Second, func() {
		a, err1 := promQuery(ctx, base, promRate)
		b, err2 := promQuery(ctx, base, promBlocked)
		p.mu.Lock()
		p.perMin, p.blocked = a, b
		p.mu.Unlock()
		if err1 == nil {
			err1 = err2
		}
		if err1 != nil {
			log.Printf("prometheus: %v", err1)
		}
		store.SetHealth("prometheus", err1)
	})
}

// ---- Substrate dashboard ----

type dashSnapshot struct {
	Actors []struct {
		Atespace string `json:"atespace"`
		Name     string `json:"name"`
		State    string `json:"state"`
	} `json:"actors"`
	Workers []dashWorker `json:"workers"`
}

type dashWorker struct {
	Name       string   `json:"name"`
	Namespace  string   `json:"namespace"`
	Pool       string   `json:"pool"`
	Pod        string   `json:"pod"`
	Node       string   `json:"node"`
	State      string   `json:"state"`
	ActorNames []string `json:"actorNames"`
	Resources  []struct {
		Name      string `json:"name"`
		Capacity  string `json:"capacity"`
		Allocated string `json:"allocated"`
	} `json:"resources"`
}

type Dash struct {
	mu   sync.RWMutex
	snap *dashSnapshot
}

func (d *Dash) Get() *dashSnapshot {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.snap
}

func runDashboard(ctx context.Context, base string, store *Store, d *Dash) {
	every(ctx, 2*time.Second, func() {
		var s dashSnapshot
		err := getJSON(ctx, base+"/api/v1/snapshot", &s)
		d.mu.Lock()
		if err == nil {
			d.snap = &s
		} else {
			d.snap = nil // never present stale capacity as current
		}
		d.mu.Unlock()
		store.SetHealth("substrate", err)
	})
}
