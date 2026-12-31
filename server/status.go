package main

// GET /api/status: one roll-up for a phone app and its widgets, and an outbox of
// alerts that only grows when something new goes wrong. It is built from what the
// Live view already reads (the event store, the bypass rules and the gateways),
// and it is the one read that asks for a bearer token, because a phone has no
// browser session.

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	statusHealthy  = "healthy"
	statusWarning  = "warning"
	statusIncident = "incident"

	// The outbox is always judged over this window, whatever a request asks for:
	// two phones with different windows must not open and close each other's alerts.
	statusWindow = time.Hour
	outboxMax    = 500
)

type StatusReason struct {
	Severity string `json:"severity"`
	Kind     string `json:"kind"` // bypass | gateway | denied | budget
	Text     string `json:"text"`
	Count    int    `json:"count"`
	short    string
}

type StatusCounts struct {
	Denied           int `json:"denied"`
	Bypass           int `json:"bypass"`
	BudgetHits       int `json:"budgetHits"`
	GatewaysDown     int `json:"gatewaysDown"`
	GatewaysTotal    int `json:"gatewaysTotal"`
	AgentsWithErrors int `json:"agentsWithErrors"`
	Agents           int `json:"agents"`
	Calls            int `json:"calls"`
}

type StatusTraffic struct {
	CallsLastMinute  int `json:"callsLastMinute"`
	DeniedLastMinute int `json:"deniedLastMinute"`
}

// Alert is one outbox entry. Kind "state" is a change of the overall state; its
// severity is the state it changed to.
type Alert struct {
	Seq       int64     `json:"seq"`
	ID        string    `json:"id"`
	At        time.Time `json:"at"`
	Severity  string    `json:"severity"`
	Kind      string    `json:"kind"`
	Resolved  bool      `json:"resolved"`
	Title     string    `json:"title"`
	Reason    string    `json:"reason"`
	Agent     string    `json:"agent"`
	Namespace string    `json:"namespace"`
	Gateway   string    `json:"gateway"`
	Target    string    `json:"target"`
	Policy    string    `json:"policy"`
	Link      string    `json:"link"`
}

type Status struct {
	Mode          string         `json:"mode"`
	State         string         `json:"state"`
	Reason        string         `json:"reason"`
	Short         string         `json:"short"`
	Reasons       []StatusReason `json:"reasons"`
	WindowMinutes int            `json:"windowMinutes"`
	GeneratedAt   time.Time      `json:"generatedAt"`
	Counts        StatusCounts   `json:"counts"`
	Traffic       StatusTraffic  `json:"traffic"`
	Alerts        []Alert        `json:"alerts"`
	Cursor        int64          `json:"cursor"`
	// Fleet is every agent and the worker pools, sent only when asked for with ?fleet=1.
	Fleet *StatusFleet `json:"fleet,omitempty"`
}

// ---- the roll-up ----

type gatewayHealth struct {
	Name string
	Down bool
	Why  string
}

// statusInput is everything the roll-up is built from. Events are already held to
// the watched namespaces and annotated.
type statusInput struct {
	now      time.Time
	window   time.Duration
	events   []Event
	agents   []Agent
	gateways []gatewayHealth
	known    map[string]string // backend host -> llm or mcp, for the bypass rules
}

// condition is one thing that is wrong now. The key is what makes it the same
// condition on the next look.
type condition struct {
	key string
	Alert
}

func counted(n int, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return strconv.Itoa(n) + " " + many
}

// statusLink is the page of the web app that shows the agent, or its namespace:
// ?ctx= is the agent filter and ?ags=ns: the Agents panel's namespace filter.
func statusLink(agent, namespace string) string {
	switch {
	case agent != "":
		return "/?ctx=" + url.QueryEscape(agent)
	case namespace != "":
		return "/?ags=" + url.QueryEscape("ns:"+namespace)
	}
	return "/"
}

// statusOf applies the roll-up rules: a bypass or a gateway that is down is an
// incident, a refused call or a spent limit is a warning. A call that failed
// upstream is counted and nothing more: no other view treats it as a fault of
// the agent.
func statusOf(in statusInput) (Status, []condition) {
	from := in.now.Add(-in.window)
	st := Status{State: statusHealthy, Reasons: []StatusReason{}, WindowMinutes: int(in.window / time.Minute), GeneratedAt: in.now, Alerts: []Alert{}}
	namespace := map[string]string{}
	info := map[string]agentInfo{}
	for _, a := range in.agents {
		namespace[a.Name] = a.Namespace
		info[a.Name] = agentInfo{namespace: a.Namespace}
	}
	st.Counts.Agents = len(in.agents)
	conds := map[string]*condition{}
	note := func(key string, a Alert) {
		if have := conds[key]; have != nil && !a.At.After(have.At) {
			return
		}
		if _, isAgent := namespace[a.Agent]; !isAgent {
			a.Agent = ""
		}
		// Whole seconds, and the gateway by the name the Live view shows.
		a.At, a.Gateway = a.At.UTC().Truncate(time.Second), last(a.Gateway)
		a.Link = statusLink(a.Agent, a.Namespace)
		conds[key] = &condition{key, a}
	}

	windowed := []Event{}
	failed := map[string]bool{}
	minute := in.now.Add(-time.Minute)
	for _, e := range in.events {
		if !e.Ts.After(from) || e.Ts.After(in.now.Add(time.Minute)) {
			continue
		}
		windowed = append(windowed, e)
		gate := strings.HasPrefix(e.Hop, "agent>gateway")
		if !gate && e.Bypass == "" && e.FlowType != FlowEgressBlock {
			continue
		}
		recent := e.Ts.After(minute)
		if gate || e.Bypass != "" {
			st.Counts.Calls++
			if recent {
				st.Traffic.CallsLastMinute++
			}
		}
		if e.Verdict == VerdictError && namespace[e.Actor] != "" {
			failed[e.Actor] = true
		}
		if e.Verdict != VerdictBlock {
			continue
		}
		if recent {
			st.Traffic.DeniedLastMinute++
		}
		ns := orDefault(e.Atespace, namespace[e.Actor])
		a := Alert{At: e.Ts, Severity: statusWarning, Agent: e.Actor, Namespace: ns, Gateway: e.Gateway, Target: e.Target, Policy: e.Policy}
		what := orDefault(e.Tool, e.Model)
		if what != "" {
			what += " on "
		}
		if gate && limitedBy(e) {
			st.Counts.BudgetHits++
			a.Kind, a.Title = "budget", "Rate limit hit"
			a.Reason = fmt.Sprintf("%s was refused %s%s: the rate limit was reached.", e.Actor, what, e.Target)
			if strings.Contains(e.Detail, "budget") || strings.HasPrefix(e.Policy, "Budget") {
				a.Title = "Budget limit hit"
				a.Reason = fmt.Sprintf("%s was refused %s%s: the budget is spent.", e.Actor, what, e.Target)
			}
			note(strings.Join([]string{"budget", e.Actor, e.Target, e.Policy, a.Title}, "|"), a)
			continue
		}
		st.Counts.Denied++
		a.Kind, a.Title = "denied", "Call denied"
		switch {
		case !gate:
			a.Title = "Egress blocked"
		case e.FlowType == FlowMCP:
			a.Title = "Tool call denied"
		case e.FlowType == FlowLLM:
			a.Title = "Model call denied"
		case e.FlowType == FlowA2A:
			a.Title = "Agent call denied"
		}
		a.Reason = fmt.Sprintf("%s was denied %s%s", e.Actor, what, e.Target)
		if e.Policy != "" {
			a.Reason += " by " + e.Policy
		}
		a.Reason += "."
		note(strings.Join([]string{"denied", e.Actor, e.Target, e.Tool, e.Policy}, "|"), a)
	}
	st.Counts.AgentsWithErrors = len(failed)

	// The same rows the bypass report is made of, from the events alone.
	rows := bypassRows(windowed, nil, info, in.known)
	for _, r := range rows {
		st.Counts.Bypass += r.Count
		kind := map[string]string{FlowLLM: "a model", FlowMCP: "an MCP server"}[r.Kind]
		if kind == "" {
			kind = "an outside server"
		}
		note(strings.Join([]string{"bypass", r.Agent, r.Host, r.Kind}, "|"), Alert{
			At: r.Last, Severity: statusIncident, Kind: "bypass", Title: "Gateway bypassed", Agent: r.Agent, Namespace: r.Namespace, Target: r.Host,
			Reason: fmt.Sprintf("%s called %s at %s directly, not through the gateway.", r.Agent, kind, r.Host),
		})
	}
	down := []string{}
	for _, g := range in.gateways {
		st.Counts.GatewaysTotal++
		if !g.Down {
			continue
		}
		down = append(down, g.Name)
		reason := "Gateway " + g.Name + " is down"
		if g.Why != "" {
			reason += ": " + g.Why
		}
		note("gateway|"+g.Name, Alert{At: in.now, Severity: statusIncident, Kind: "gateway", Title: "Gateway down", Gateway: g.Name, Reason: reason + "."})
	}
	st.Counts.GatewaysDown = len(down)

	// Worst first.
	c := st.Counts
	if c.Bypass > 0 {
		text := counted(c.Bypass, "call", "calls") + " went around the gateway"
		if len(rows) == 1 {
			text += " (" + rows[0].Agent + " to " + rows[0].Host + ")"
		}
		st.Reasons = append(st.Reasons, StatusReason{statusIncident, "bypass", text + ".", c.Bypass, counted(c.Bypass, "call", "calls") + " bypassed gateway"})
	}
	if c.GatewaysDown > 0 {
		text := fmt.Sprintf("%d of %s are down.", c.GatewaysDown, counted(c.GatewaysTotal, "gateway", "gateways"))
		if c.GatewaysDown == 1 {
			text = "Gateway " + down[0] + " is down."
		}
		st.Reasons = append(st.Reasons, StatusReason{statusIncident, "gateway", text, c.GatewaysDown, counted(c.GatewaysDown, "gateway", "gateways") + " down"})
	}
	if c.Denied > 0 {
		text := counted(c.Denied, "call was", "calls were") + " denied by policy."
		st.Reasons = append(st.Reasons, StatusReason{statusWarning, "denied", text, c.Denied, counted(c.Denied, "call", "calls") + " denied"})
	}
	if c.BudgetHits > 0 {
		text := counted(c.BudgetHits, "call", "calls") + " hit a budget or rate limit."
		st.Reasons = append(st.Reasons, StatusReason{statusWarning, "budget", text, c.BudgetHits, counted(c.BudgetHits, "budget/limit hit", "budget/limit hits")})
	}
	st.Reason, st.Short = "All traffic is going through the gateway", "All traffic via the gateway"
	if len(st.Reasons) > 0 {
		st.State, st.Reason, st.Short = st.Reasons[0].Severity, st.Reasons[0].Text, st.Reasons[0].short
	}

	out := make([]condition, 0, len(conds))
	for _, x := range conds {
		out = append(out, *x)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Severity != out[j].Severity {
			return out[i].Severity == statusIncident
		}
		return out[i].key < out[j].key
	})
	return st, out
}

// gatewaysHealth lists every gateway the Live view draws and whether it is up: an
// in-cluster agentgateway by its Programmed condition, a registered one by
// whether it could be read.
func gatewaysHealth(l Lister, external []GatewayState) []gatewayHealth {
	out := []gatewayHealth{}
	mine := agentgatewayClass(l)
	for _, o := range l.List("gateways") {
		if !mine(str(o.Object, "spec", "gatewayClassName")) {
			continue
		}
		g := gatewayHealth{Name: o.GetName()}
		if s, has := conditionTrue(o.Object, "Programmed"); has && s != "True" {
			g.Down, g.Why = true, "the cluster reports it as not programmed"
		}
		out = append(out, g)
	}
	for _, x := range external {
		out = append(out, gatewayHealth{Name: x.Name, Down: x.Error != "", Why: x.Error})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// ---- the outbox ----

// outbox remembers what has been reported. A condition is written once, when it
// first appears, and marked resolved when it is gone; one that comes back later
// is a new entry.
type outbox struct {
	mu     sync.Mutex
	path   string // empty keeps it in memory
	max    int
	Seq    int64            `json:"seq"`
	State  string           `json:"state"`
	Active map[string]int64 `json:"active"` // condition key -> seq of its entry
	Alerts []Alert          `json:"alerts"` // oldest first
}

func newOutbox(path string) *outbox {
	o := &outbox{path: path, max: outboxMax}
	if path != "" {
		if b, err := os.ReadFile(path); err == nil {
			if json.Unmarshal(b, o) != nil {
				log.Printf("status: %s is unreadable, starting a new outbox", path)
				o.Seq, o.State, o.Alerts = 0, "", nil
			}
		}
	}
	if o.Active == nil {
		o.Active = map[string]int64{}
	}
	return o
}

func (o *outbox) add(a Alert, key string) {
	o.Seq++
	a.Seq = o.Seq
	sum := sha256.Sum256([]byte(key))
	a.ID = hex.EncodeToString(sum[:6]) + "-" + strconv.FormatInt(a.Seq, 10)
	o.Alerts = append(o.Alerts, a)
}

func (o *outbox) resolve(seq int64) {
	for i := len(o.Alerts) - 1; i >= 0 && o.Alerts[i].Seq >= seq; i-- {
		if o.Alerts[i].Seq == seq {
			o.Alerts[i].Resolved = true
		}
	}
}

// observe takes the present state and conditions and writes down what changed.
func (o *outbox) observe(st Status, conds []condition) {
	o.mu.Lock()
	defer o.mu.Unlock()
	changed := false
	now := map[string]bool{}
	for _, c := range conds {
		now[c.key] = true
		if _, known := o.Active[c.key]; !known {
			o.add(c.Alert, c.key)
			o.Active[c.key] = o.Seq
			changed = true
		}
	}
	for key, seq := range o.Active {
		if !now[key] {
			o.resolve(seq)
			delete(o.Active, key)
			changed = true
		}
	}
	// A server that has never looked starts from healthy, so a quiet first look
	// writes nothing.
	if prev := orDefault(o.State, statusHealthy); prev != st.State {
		for i := len(o.Alerts) - 1; i >= 0; i-- {
			if o.Alerts[i].Kind == "state" {
				o.Alerts[i].Resolved = true
				break
			}
		}
		title := map[string]string{statusHealthy: "Back to healthy", statusWarning: "Status is now warning", statusIncident: "Status is now incident"}[st.State]
		o.add(Alert{At: st.GeneratedAt, Severity: st.State, Kind: "state", Resolved: st.State == statusHealthy, Title: title, Reason: st.Reason, Link: "/"},
			"state|"+st.State)
		changed = true
	}
	o.State = st.State
	if n := len(o.Alerts) - o.max; n > 0 {
		o.Alerts = slices.Clone(o.Alerts[n:])
	}
	if changed && o.path != "" {
		b, _ := json.Marshal(o)
		tmp := o.path + ".tmp"
		if err := os.WriteFile(tmp, b, 0o600); err == nil {
			err = os.Rename(tmp, o.path)
			if err != nil {
				log.Printf("status: outbox not saved: %v", err)
			}
		} else {
			log.Printf("status: outbox not saved: %v", err)
		}
	}
}

// latest returns up to n entries after since, newest first, and the highest seq
// ever given out.
func (o *outbox) latest(since int64, n int) ([]Alert, int64) {
	o.mu.Lock()
	defer o.mu.Unlock()
	out := []Alert{}
	for i := len(o.Alerts) - 1; i >= 0 && len(out) < n && o.Alerts[i].Seq > since; i-- {
		out = append(out, o.Alerts[i])
	}
	return out, o.Seq
}

// ---- the token ----

// statusToken is STATUS_TOKEN, or a token made once and kept in the data
// directory. Only where it is kept is ever logged.
func statusToken(dir string) string {
	if t := strings.TrimSpace(os.Getenv("STATUS_TOKEN")); t != "" {
		return t
	}
	path := filepath.Join(dir, "status-token")
	if b, err := os.ReadFile(path); err == nil && len(strings.TrimSpace(string(b))) >= 32 {
		log.Printf("status: bearer token read from %s", path)
		return strings.TrimSpace(string(b))
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		log.Fatalf("status: no random token: %v", err)
	}
	t := hex.EncodeToString(raw)
	if err := os.WriteFile(path, []byte(t+"\n"), 0o600); err != nil {
		log.Printf("status: the bearer token could not be kept at %s (%v): set STATUS_TOKEN, or /api/status changes its token at every start", path, err)
		return t
	}
	// WriteFile keeps the mode of a file that was already there.
	_ = os.Chmod(path, 0o600)
	log.Printf("status: bearer token written to %s", path)
	return t
}

type statusState struct {
	token  string
	outbox *outbox
	mode   string
	// ready is set once the sources have had time to load: before that an empty
	// store would read as everything resolved.
	ready atomic.Bool
	mu    sync.Mutex
}

func newStatusState(dir string) *statusState {
	return &statusState{token: statusToken(dir), outbox: newOutbox(filepath.Join(dir, "status-outbox.json")), mode: "live"}
}

// bearer lets a request through on the status token alone. Both sides are hashed
// first, so the comparison takes the same time whatever was sent.
func (st *statusState) bearer(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		got, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		a, b := sha256.Sum256([]byte(strings.TrimSpace(got))), sha256.Sum256([]byte(st.token))
		if !ok || st.token == "" || subtle.ConstantTimeCompare(a[:], b[:]) != 1 {
			w.Header().Set("WWW-Authenticate", "Bearer")
			fail(w, http.StatusUnauthorized, errors.New("bearer token required"))
			return
		}
		h(w, r)
	}
}

// ---- the server's side ----

func (s *Server) statusRoutes(mux *http.ServeMux) {
	if s.status == nil {
		// Not started from main: a token nobody knows and an outbox in memory.
		s.status = &statusState{token: randomHex(32), outbox: newOutbox(""), mode: "live"}
	}
	mux.HandleFunc("GET /api/status", s.status.bearer(s.statusHandler))
	if s.mock != nil {
		mux.HandleFunc("POST /api/status/mock", s.status.bearer(s.mockScenario))
	}
}

// evaluate reads the present state over window and, when the window is the
// outbox's own, writes what changed to the outbox.
func (s *Server) evaluate(ctx context.Context, window time.Duration) Status {
	b := s.Builder
	events := slices.Clone(b.visibility().Events(b.Store.Recent(maxEvents)))
	// The registry first: the policy index is built from what it last read.
	external, _ := b.external(ctx)
	idx := buildPolicies(b.Lister)
	idx.annotate(events)
	in := statusInput{now: time.Now().UTC().Truncate(time.Second), window: window, events: events, agents: b.Agents(events),
		gateways: gatewaysHealth(b.Lister, external), known: idx.hosts}
	s.status.mu.Lock()
	defer s.status.mu.Unlock()
	st, conds := statusOf(in)
	if window != statusWindow {
		in.window = statusWindow
		base, c := statusOf(in)
		base.GeneratedAt, conds = st.GeneratedAt, c
		if s.status.ready.Load() {
			s.status.outbox.observe(base, conds)
		}
	} else if s.status.ready.Load() {
		s.status.outbox.observe(st, conds)
	}
	st.Mode = s.status.mode
	return st
}

// runStatus looks every 20 seconds, so that an alert is written when it happens
// and not when a phone next asks.
func (s *Server) runStatus(ctx context.Context, warmup time.Duration) {
	select {
	case <-ctx.Done():
		return
	case <-time.After(warmup):
	}
	s.status.ready.Store(true)
	every(ctx, 20*time.Second, func() { s.evaluate(ctx, statusWindow) })
}

func (s *Server) statusHandler(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	window := statusWindow
	if n, err := strconv.Atoi(q.Get("window")); err == nil {
		window = time.Duration(min(max(n, 5), 1440)) * time.Minute
	}
	limit := 20
	if n, err := strconv.Atoi(q.Get("alerts")); err == nil && n >= 0 {
		limit = min(n, 100)
	}
	since, _ := strconv.ParseInt(q.Get("since"), 10, 64)
	st := s.evaluate(r.Context(), window)
	st.Alerts, st.Cursor = s.status.outbox.latest(since, limit)
	if q.Get("fleet") == "1" {
		f := s.fleet(r.Context(), window)
		st.Fleet = &f
	}
	writeJSON(w, 200, st)
}
