package main

// The whole-trace view: one trace as a tree, who started it, and the records
// that belong to the same request without sharing its trace id.
//
// What the records allow:
//   - agent runtime spans and agentgateway spans share a trace id whenever the
//     sandbox sent trace context, but the agent's HTTP client spans are never
//     exported, so a gateway span names a parent that is not in ClickHouse;
//   - that parent is the span id atenet-egress logs for the same connection
//     (Loki), which carries the trace id but not its own parent;
//   - a request the sandbox sends without trace context (the MCP GET stream)
//     gets a trace id of its own at the gateway, and its egress line has none.
//
// So a gateway span hangs under its egress record by id, an egress record hangs
// under the agent span that encloses it in time, and the pieces with another
// trace id are listed under joins with how they were matched.

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	wtMaxSpans   = 5000
	wtMaxJoins   = 20
	wtMaxEgress  = 2000
	wtJoinSlack  = 5 * time.Second
	wtPlaceSlack = 2.0 // ms either side when a record is placed by time
)

// WTAgent names an agent, with its namespace when a record gives it.
type WTAgent struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace,omitempty"`
}

// WTInitiator is who started the trace, and which record says so.
type WTInitiator struct {
	Kind        string   `json:"kind"` // user | apiKey | agent | service | unknown
	Name        string   `json:"name"`
	Subject     string   `json:"subject,omitempty"` // a person's subject is shortened; a sandbox identity is whole
	Source      string   `json:"source"`
	Detail      string   `json:"detail,omitempty"`
	SpanID      string   `json:"spanId,omitempty"`
	NotRecorded []string `json:"notRecorded"`
}

// WTSpan is one record of the tree. Most are spans; egress and sandbox records
// come from Loki and the Substrate tables and say so in Source.
type WTSpan struct {
	ID               string            `json:"id"`
	ParentID         string            `json:"parentId"`
	RecordedParentID string            `json:"recordedParentId,omitempty"` // set when it differs from ParentID
	Depth            int               `json:"depth"`
	Service          string            `json:"service"`
	Name             string            `json:"name"`
	Kind             string            `json:"kind"`         // agent | a2a | llm | mcp | tool | egress | denial | gateway | other
	Of               string            `json:"of,omitempty"` // for a denial: the kind of call that was refused
	Agent            *WTAgent          `json:"agent,omitempty"`
	AgentBy          string            `json:"agentBy,omitempty"` // own span | sandbox identity | sandbox session | shared trace
	Target           string            `json:"target,omitempty"`
	StartMs          float64           `json:"startMs"` // from the start of the trace
	DurationMs       float64           `json:"durationMs"`
	Status           string            `json:"status"` // ok | denied | error
	Reason           string            `json:"reason,omitempty"`
	Policy           string            `json:"policy,omitempty"`
	HTTPStatus       int               `json:"httpStatus,omitempty"`
	InputTokens      *int64            `json:"inputTokens,omitempty"`
	OutputTokens     *int64            `json:"outputTokens,omitempty"`
	Orphan           bool              `json:"orphan,omitempty"`   // its recorded parent is in no record, or it has none
	PlacedBy         string            `json:"placedBy,omitempty"` // time | root, for an orphan
	JoinedBy         string            `json:"joinedBy,omitempty"` // trace id | sandbox session and time
	Source           string            `json:"source"`             // clickhouse | loki
	Matched          bool              `json:"matched,omitempty"`  // the span that was asked for
	Attrs            map[string]string `json:"attrs"`

	abs      float64 // start, ms since the epoch
	session  string
	encloses bool // may hold records placed by time
	raw      map[string]string
}

// WTJoin is a piece of the same request that has another trace id.
type WTJoin struct {
	TraceID    string    `json:"traceId"`
	JoinedBy   string    `json:"joinedBy"`
	Detail     string    `json:"detail"`
	Start      time.Time `json:"start"`
	StartMs    float64   `json:"startMs"` // from the start of the main trace
	DurationMs float64   `json:"durationMs"`
	SpanCount  int       `json:"spanCount"`
	Services   []string  `json:"services"`
	Spans      []WTSpan  `json:"spans"`
}

type WholeTrace struct {
	TraceID       string         `json:"traceId"`
	Start         time.Time      `json:"start"`
	DurationMs    float64        `json:"durationMs"`
	SpanCount     int            `json:"spanCount"`
	Services      []string       `json:"services"`
	Agents        []WTAgent      `json:"agents"`
	Sessions      []string       `json:"sessions"` // sandbox sessions named in the trace
	Outcome       string         `json:"outcome"`  // ok | denied | error
	Counts        map[string]int `json:"counts"`   // records per kind
	RootID        string         `json:"rootId"`
	MatchedSpanID string         `json:"matchedSpanId,omitempty"`
	Initiator     WTInitiator    `json:"initiator"`
	Spans         []WTSpan       `json:"spans"`
	Joins         []WTJoin       `json:"joins"`
	Missing       []string       `json:"missing"`
	Truncated     bool           `json:"truncated,omitempty"`
}

// wtInput is everything the view is built from, already read.
type wtInput struct {
	TraceID   string
	Match     string                        // span id asked for
	Rows      []map[string]string           // otel_traces_json rows of the trace
	Lifecycle []map[string]string           // substrate_actor_lifecycle rows of the trace
	Requests  []map[string]string           // substrate_actor_requests rows of the trace
	Related   []map[string]string           // otel_traces_json rows of other traces in the same sessions and window
	Egress    []wtRecord                    // atenet-egress access records of the sessions in the window
	Creds     []Event                       // credential records of the sessions in the window
	Place     func(string) (string, string) // sandbox session -> agent, atespace
	Names     map[string]string             // token subject -> readable name learnt from another record
	Policy    func(route, reason string, a2a bool) string
	Notes     []string // sources that could not be read
	Truncated bool
}

// wtRecord is one parsed access line.
type wtRecord struct {
	Ts time.Time
	F  map[string]string
}

var (
	wtExtraAttrs = []string{"agentgateway.user", "user.id", "gen_ai.conversation.id", "gen_ai.agent.name", "gen_ai.agent.id",
		"endpoint", "a2a.response.outcome", "agw.ai.usage.cost.total"}
	wtSpanSQL = "SELECT " + tsColumn + ", TraceId, SpanId, ParentSpanId, toString(SpanName) AS SpanName, toString(SpanKind) AS SpanKind, " +
		"toString(ServiceName) AS ServiceName, toString(ScopeName) AS ScopeName, toString(StatusCode) AS StatusCode, toString(Duration) AS Duration, " +
		"ifNull(toString(ResourceAttributes.`service.namespace`),'') AS `resource.namespace`, " +
		jsonColumns("SpanAttributes", append(slices.Clone(traceAttrs), wtExtraAttrs...)) +
		" FROM otel_traces_json WHERE TraceId IN {ids:Array(String)} AND " + window("Timestamp") +
		fmt.Sprintf(" ORDER BY Timestamp LIMIT %d", wtMaxSpans+1)
	// Other traces that name the same sandbox, kagent session or A2A task while this one ran.
	wtRelatedSQL = "SELECT DISTINCT TraceId FROM otel_traces_json WHERE " + window("Timestamp") + " AND TraceId != {id:String} AND (" +
		"toString(SpanAttributes.`jwt.sub`) IN {subs:Array(String)} OR toString(SpanAttributes.`a2a.context.id`) IN {convs:Array(String)} OR " +
		"toString(SpanAttributes.`gen_ai.conversation.id`) IN {convs:Array(String)} OR toString(SpanAttributes.`a2a.task.id`) IN {tasks:Array(String)})" +
		fmt.Sprintf(" LIMIT %d", wtMaxJoins+1)
	wtLifecycleSQL = "SELECT " + tsColumn + ", toString(Atespace) AS Atespace, ActorName, toString(TemplateName) AS TemplateName, " +
		"toString(Operation) AS Operation, toString(State) AS State, TraceId, SpanId FROM substrate_actor_lifecycle WHERE TraceId={id:String} AND " + retained + " ORDER BY Timestamp LIMIT 200"
	wtRequestsSQL = "SELECT " + tsColumn + ", toString(Atespace) AS Atespace, ActorName, toString(Resume) AS Resume, " +
		"ifNull(toString(TotalDuration),'') AS TotalDuration, TraceId, SpanId FROM substrate_actor_requests WHERE TraceId={id:String} AND " + retained + " ORDER BY Timestamp LIMIT 200"
	wtTemplateSQL = "SELECT toString(Atespace) AS Atespace, toString(TemplateName) AS TemplateName FROM substrate_actor_lifecycle WHERE ActorName={id:String} AND " +
		"TemplateName != '' AND " + retained + " ORDER BY Timestamp DESC LIMIT 1"
	// The gateway's JWT policy copies a readable claim into agentgateway.user on some routes.
	wtNameSQL = "SELECT toString(SpanAttributes.`agentgateway.user`) AS name FROM otel_traces_json WHERE ScopeName='agentgateway' AND " +
		"toString(SpanAttributes.`jwt.sub`)={id:String} AND toString(SpanAttributes.`agentgateway.user`) NOT IN ('', {id:String}) AND " + retained + " LIMIT 1"
	// The run a sandbox session was serving at one moment.
	wtAtSQL = "SELECT TraceId FROM otel_traces_json WHERE toString(SpanAttributes.`gen_ai.conversation.id`)={id:String} AND ScopeName != 'agentgateway' AND " +
		"Timestamp <= fromUnixTimestamp64Nano({to:Int64}) AND Timestamp + toIntervalNanosecond(Duration) >= fromUnixTimestamp64Nano({from:Int64}) AND " + retained +
		" ORDER BY Duration DESC LIMIT 1"

	subjectRe = regexp.MustCompile(`^[A-Za-z0-9._:@/+-]{1,160}$`)
	convRe    = regexp.MustCompile(`^[A-Za-z0-9._-]{1,72}$`)
)

func wtQuoted(values []string, ok *regexp.Regexp) string {
	out := []string{}
	for _, v := range values {
		if ok.MatchString(v) {
			out = append(out, "'"+v+"'")
		}
	}
	return "[" + strings.Join(out, ",") + "]"
}

func bounds(lo, hi time.Time) map[string]string {
	return map[string]string{"from": strconv.FormatInt(lo.UnixNano(), 10), "to": strconv.FormatInt(hi.UnixNano(), 10)}
}

// ---- reading ----

func (s *Server) wholeTrace(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	traceID, spanID, session := orDefault(q.Get("trace"), q.Get("traceId")), orDefault(q.Get("span"), q.Get("spanId")), q.Get("session")
	switch {
	case traceID == "" && spanID == "" && session == "":
		fail(w, 400, errors.New("give trace=<trace id>, span=<span id>, or session=<sandbox session> with at=<RFC 3339 time>"))
		return
	case traceID != "" && !traceIDRe.MatchString(traceID):
		fail(w, 400, errors.New("invalid trace id: 16 to 32 lower-case hex characters"))
		return
	case spanID != "" && !spanIDRe.MatchString(spanID):
		fail(w, 400, errors.New("invalid span id: 16 lower-case hex characters"))
		return
	case session != "" && !sessionRe.MatchString(session):
		fail(w, 400, errors.New("invalid session id"))
		return
	}
	if s.History == nil || !s.History.CH.Configured() {
		fail(w, 503, errNotConfigured)
		return
	}
	ch, ctx := s.History.CH, r.Context()
	if traceID == "" && spanID == "" {
		at, err := time.Parse(time.RFC3339, q.Get("at"))
		if err != nil {
			fail(w, 400, errors.New("at must be RFC 3339"))
			return
		}
		p := bounds(at.Add(-wtJoinSlack), at.Add(wtJoinSlack))
		p["id"] = strings.TrimPrefix(session, "session-")
		rows, err := ch.query(ctx, wtAtSQL, p)
		if err != nil {
			fail(w, 502, fmt.Errorf("ClickHouse %w", err))
			return
		}
		if len(rows) == 0 {
			fail(w, 404, errors.New("No agent run is recorded for this sandbox session at that time, so there is no trace to open."))
			return
		}
		traceID = rows[0]["TraceId"]
	}
	id, lo, hi, found, err := ch.locate(ctx, traceID, spanID)
	switch {
	case err != nil:
		fail(w, 502, fmt.Errorf("ClickHouse %w", err))
		return
	case !found && spanID != "":
		fail(w, 404, errors.New("No span with this id in the last 7 days. ClickHouse keeps traces for 7 days, so an older span is gone."))
		return
	case !found:
		fail(w, 404, errors.New("No trace with this id in the last 7 days. ClickHouse keeps traces for 7 days, so an older trace is gone."))
		return
	case traceID != "" && spanID != "" && id != traceID:
		fail(w, 404, errors.New("That span belongs to another trace."))
		return
	}
	in, err := s.readWholeTrace(ctx, id, lo, hi)
	if err != nil {
		fail(w, 502, fmt.Errorf("ClickHouse %w", err))
		return
	}
	in.Match = spanID
	out := assembleWholeTrace(in)
	// A trace that reaches outside the watched namespaces is not shown at all,
	// and the trace id a span resolved to is withheld with it.
	if v := s.Builder.visibility(); !wtVisible(v, out) {
		fail(w, 404, errors.New("This trace is outside the watched namespaces."))
		return
	}
	writeJSON(w, 200, out)
}

func (s *Server) readWholeTrace(ctx context.Context, id string, lo, hi time.Time) (wtInput, error) {
	ch := s.History.CH
	in := wtInput{TraceID: id, Names: map[string]string{}}
	// Spans are stamped with their start, so the last one can end well after hi.
	from, to := lo.Add(-time.Minute), hi.Add(time.Minute)
	p := bounds(from, to)
	p["ids"] = wtQuoted([]string{id}, traceIDRe)
	rows, err := ch.query(ctx, wtSpanSQL, p)
	if err != nil {
		return in, err
	}
	if len(rows) > wtMaxSpans {
		rows, in.Truncated = rows[:wtMaxSpans], true
	}
	in.Rows = rows
	one := map[string]string{"id": id}
	if in.Lifecycle, err = ch.query(ctx, wtLifecycleSQL, one); err != nil {
		in.Notes = append(in.Notes, "The sandbox lifecycle table could not be read ("+err.Error()+").")
	}
	if in.Requests, err = ch.query(ctx, wtRequestsSQL, one); err != nil {
		in.Notes = append(in.Notes, "The sandbox request table could not be read ("+err.Error()+").")
	}

	k := wtKeys(in.Rows, in.Lifecycle, in.Requests)
	placed := s.Builder.Store.Placements()
	asked := map[string][2]string{}
	in.Place = func(session string) (string, string) {
		if p, ok := placed[session]; ok && p.Agent != "" {
			return p.Agent, p.Atespace
		}
		if got, ok := asked[session]; ok {
			return got[0], got[1]
		}
		got := [2]string{}
		if sessionRe.MatchString(session) {
			if rows, err := ch.query(ctx, wtTemplateSQL, map[string]string{"id": session}); err == nil && len(rows) > 0 {
				got = [2]string{agentFromTemplate(rows[0]["TemplateName"]), rows[0]["Atespace"]}
			}
		}
		asked[session] = got
		return got[0], got[1]
	}
	for _, sub := range k.people {
		if !subjectRe.MatchString(sub) {
			continue
		}
		if rows, err := ch.query(ctx, wtNameSQL, map[string]string{"id": sub}); err == nil && len(rows) > 0 {
			in.Names[sub] = rows[0]["name"]
		}
	}

	// The end of the trace, from its spans rather than their start times.
	end := hi
	for _, r := range in.Rows {
		if e := nanos(r["ts"]).Add(time.Duration(atoi(r["Duration"]))); e.After(end) {
			end = e
		}
	}
	jf, jt := lo.Add(-wtJoinSlack), end.Add(wtJoinSlack)
	if len(k.subs)+len(k.convs)+len(k.tasks) > 0 {
		p := bounds(jf, jt)
		p["id"], p["subs"], p["convs"], p["tasks"] = id, wtQuoted(k.subs, subjectRe), wtQuoted(k.convs, convRe), wtQuoted(k.tasks, convRe)
		ids := []string{}
		rows, err := ch.query(ctx, wtRelatedSQL, p)
		if err != nil {
			in.Notes = append(in.Notes, "Other traces of the same session could not be searched ("+err.Error()+").")
		}
		for _, r := range rows {
			ids = append(ids, r["TraceId"])
		}
		if len(ids) > wtMaxJoins {
			ids = ids[:wtMaxJoins]
			in.Notes = append(in.Notes, fmt.Sprintf("More than %d other traces share this session and time; only the first %d are joined.", wtMaxJoins, wtMaxJoins))
		}
		if len(ids) > 0 {
			p := bounds(jf.Add(-time.Minute), jt.Add(time.Minute))
			p["ids"] = wtQuoted(ids, traceIDRe)
			if in.Related, err = ch.query(ctx, wtSpanSQL, p); err != nil {
				in.Notes = append(in.Notes, "Other traces of the same session could not be read ("+err.Error()+").")
			}
		}
	}

	for _, session := range k.sessions {
		if !sessionRe.MatchString(session) {
			continue
		}
		if s.History.LokiURL == "" {
			in.Notes = append(in.Notes, "Egress and credential records are only in Loki, and no Loki address is set.")
			break
		}
		n := 0
		err := lokiQuery(ctx, s.History.LokiURL, `{app="atenet-egress"} |= "request request.id=" != "/opentelemetry.proto." |= "ate.actor.name=`+session+`"`,
			jf, jt, wtMaxEgress, func(_ int64, line string) {
				if ts, f, ok := parseAccessLine(line); ok {
					in.Egress = append(in.Egress, wtRecord{ts, f})
					n++
				}
			})
		if err != nil {
			in.Notes = append(in.Notes, "Egress records could not be read from Loki ("+err.Error()+"), so the egress hops are missing from this view.")
			break
		}
		if n >= wtMaxEgress {
			in.Notes = append(in.Notes, fmt.Sprintf("More than %d egress records fall in this trace's window; the oldest are left out.", wtMaxEgress))
		}
		_ = lokiQuery(ctx, s.History.LokiURL, `{app="k8s-credential-provider"} |= "resolving credential" |= "`+session+`"`, jf, jt, 200, func(_ int64, line string) {
			if e, ok := credentialEvent(line); ok && e.Session == session {
				in.Creds = append(in.Creds, e)
			}
		})
	}
	pol := buildPolicies(s.Builder.Lister)
	in.Policy = func(route, reason string, a2a bool) string {
		e := []Event{{Hop: "agent>gateway>blocked", Target: route, Policy: reason, Verdict: VerdictBlock}}
		if a2a {
			e[0].FlowType = FlowA2A
		}
		pol.annotate(e)
		return e[0].Policy
	}
	return in, nil
}

// wtVisible applies WATCH_NAMESPACES: every agent and sandbox the trace names
// must be inside the scope. A trace that names none is shared traffic.
func wtVisible(v visibility, t *WholeTrace) bool {
	if v.scope.All() {
		return true
	}
	lists := [][]WTSpan{t.Spans}
	for _, j := range t.Joins {
		lists = append(lists, j.Spans)
	}
	for _, list := range lists {
		for _, sp := range list {
			if a := sp.Agent; a != nil && ((a.Namespace != "" && !v.scope.Has(a.Namespace)) || (a.Namespace == "" && v.hidden(a.Name))) {
				return false
			}
			if ns := sp.Attrs["ate.atespace"]; ns != "" && !v.scope.Has(ns) {
				return false
			}
			// An A2A hop names its callee as <namespace>/<agent>.
			if ns, _, ok := strings.Cut(sp.Target, "/"); ok && (sp.Kind == "a2a" || sp.Of == "a2a") && sp.Source == "clickhouse" && sp.AgentBy != "own span" && !v.scope.Has(ns) {
				return false
			}
		}
	}
	return true
}

// ---- ids named by a trace ----

type wtIDs struct {
	sessions []string // sandbox sessions
	subs     []string // sandbox token subjects
	convs    []string // kagent session and A2A context ids
	tasks    []string // A2A task ids
	people   []string // token subjects that are not sandboxes
}

func wtKeys(rows, lifecycle, requests []map[string]string) wtIDs {
	k := wtIDs{}
	for _, r := range rows {
		sub := r["jwt.sub"]
		if space, sess, _ := splitSubject(sub); sess != "" {
			k.subs, k.sessions = addUnique(k.subs, sub), addUnique(k.sessions, sess)
			_ = space
		} else if sub != "" {
			k.people = addUnique(k.people, sub)
		}
		if !isGatewaySpan(r) {
			k.people = addUnique(k.people, r["user.id"])
			k.sessions = addUnique(k.sessions, convSession(r["gen_ai.conversation.id"]))
			k.tasks = addUnique(k.tasks, r["a2a.task.id"])
		}
		k.convs = addUnique(addUnique(k.convs, r["gen_ai.conversation.id"]), r["a2a.context.id"])
	}
	for _, r := range append(slices.Clone(lifecycle), requests...) {
		k.sessions = addUnique(k.sessions, r["ActorName"])
	}
	for _, sess := range k.sessions {
		k.convs = addUnique(k.convs, strings.TrimPrefix(sess, "session-"))
	}
	return k
}

// ---- assembling ----

func assembleWholeTrace(in wtInput) *WholeTrace {
	out := &WholeTrace{TraceID: in.TraceID, Services: []string{}, Agents: []WTAgent{}, Sessions: []string{}, Counts: map[string]int{},
		Spans: []WTSpan{}, Joins: []WTJoin{}, Missing: []string{}, Truncated: in.Truncated, Outcome: "ok"}
	if in.Place == nil {
		in.Place = func(string) (string, string) { return "", "" }
	}
	// The sandboxes this trace's own records place, before any wider lookup.
	local := map[string][2]string{}
	for _, r := range in.Lifecycle {
		if a := agentFromTemplate(r["TemplateName"]); a != "" {
			local[r["ActorName"]] = [2]string{a, r["Atespace"]}
		}
	}
	for _, r := range in.Rows {
		if sess := convSession(r["gen_ai.conversation.id"]); sess != "" && !isGatewaySpan(r) && r["ServiceName"] != "" {
			if _, ok := local[sess]; !ok {
				local[sess] = [2]string{r["ServiceName"], wtNamespace(r)}
			}
		}
	}
	lookup := in.Place
	in.Place = func(session string) (string, string) {
		if got, ok := local[session]; ok {
			return got[0], got[1]
		}
		return lookup(session)
	}

	spans := []*WTSpan{}
	for _, r := range in.Rows {
		spans = append(spans, wtFromRow(r, in))
	}
	// The agents whose own spans are in the trace: a gateway span that names no
	// caller is theirs only when there is exactly one.
	own := []WTAgent{}
	for _, sp := range spans {
		if sp.AgentBy == "own span" && !slices.Contains(own, *sp.Agent) {
			own = append(own, *sp.Agent)
		}
	}
	for _, sp := range spans {
		if sp.Agent == nil && len(own) == 1 && sp.Service != "" && isGatewaySpan(sp.raw) && sp.raw["protocol"] != "a2a" && sp.raw["SpanKind"] == "Server" {
			a := own[0]
			sp.Agent, sp.AgentBy = &a, "shared trace"
		}
	}
	// The gateway's call to the agent holds the agent's run, as its A2A span does.
	a2a := map[string]bool{}
	for _, sp := range spans {
		if sp.encloses && isGatewaySpan(sp.raw) {
			a2a[sp.ID] = true
		}
	}
	for _, sp := range spans {
		if isGatewaySpan(sp.raw) && sp.raw["SpanKind"] == "Client" && a2a[sp.RecordedParentID] {
			sp.encloses = true
		}
	}
	k := wtKeys(in.Rows, in.Lifecycle, in.Requests)
	out.Sessions = append(out.Sessions, k.sessions...)

	for _, r := range in.Lifecycle {
		agent, _ := in.Place(r["ActorName"])
		verb := orDefault(wtLifecycleVerbs[r["Operation"]+"/"+r["State"]], r["Operation"]+" "+r["State"])
		sp := &WTSpan{ID: r["SpanId"], Service: "substrate", Name: "sandbox " + verb, Kind: "other", Status: "ok",
			Source: "clickhouse", abs: ms(nanos(r["ts"])), session: r["ActorName"],
			Attrs: map[string]string{"ate.actor.name": r["ActorName"], "ate.atespace": r["Atespace"], "state": r["State"], "table": "substrate_actor_lifecycle"}}
		if r["State"] == "crashed" {
			sp.Status = "error"
		}
		wtAgent(sp, agent, r["Atespace"], "sandbox session")
		spans = append(spans, sp)
	}
	for _, r := range in.Requests {
		agent, _ := in.Place(r["ActorName"])
		secs, _ := strconv.ParseFloat(r["TotalDuration"], 64)
		// The router stamps the row when the request ends.
		sp := &WTSpan{ID: r["SpanId"], Service: "atenet-router", Name: "sandbox request", Kind: "other", Status: "ok", Source: "clickhouse",
			abs: ms(nanos(r["ts"])) - secs*1000, DurationMs: secs * 1000, session: r["ActorName"], encloses: true,
			Attrs: map[string]string{"ate.actor.name": r["ActorName"], "ate.atespace": r["Atespace"], "resume": r["Resume"], "table": "substrate_actor_requests"}}
		wtAgent(sp, agent, r["Atespace"], "sandbox session")
		spans = append(spans, sp)
	}

	// Egress and credential records of the trace's sandboxes.
	lo, hi := wtExtent(spans)
	inWindow := func(at float64) bool {
		return at >= lo-float64(wtJoinSlack.Milliseconds()) && at <= hi+float64(wtJoinSlack.Milliseconds())
	}
	untraced, egress := 0, 0
	for _, rec := range in.Egress {
		f := rec.F
		e, ok := egressEvent(rec.Ts, f)
		if !ok || !slices.Contains(k.sessions, e.Session) {
			continue
		}
		joined := "trace id"
		switch {
		case f["trace.id"] == "" && len(in.Rows) > 0 && inWindow(ms(rec.Ts)):
			joined = "sandbox session and time"
			untraced++
		case f["trace.id"] != in.TraceID:
			continue // another run of the same sandbox
		}
		egress++
		sp := &WTSpan{ID: f["span.id"], Service: "atenet-egress", Name: strings.TrimSpace(f["http.method"] + " " + stripQuery(f["http.path"])),
			Kind: "egress", Status: "ok", Source: "loki", JoinedBy: joined, session: e.Session, Target: orDefault(f["endpoint"], f["http.host"]),
			DurationMs: float64(e.LatencyMs), abs: ms(rec.Ts) - float64(e.LatencyMs),
			Attrs: map[string]string{"http.host": f["http.host"], "http.method": f["http.method"], "http.path": stripQuery(f["http.path"]),
				"http.status": f["http.status"], "ate.actor.name": e.Session, "ate.atespace": e.Atespace}}
		if sp.ID == "" {
			sp.ID = "egress-" + f["request.id"] + "-" + strconv.FormatInt(rec.Ts.UnixMilli(), 10)
		}
		sp.HTTPStatus, _ = strconv.Atoi(f["http.status"])
		if e.External {
			sp.Attrs["external"] = "true"
		}
		if e.Bypass != "" {
			sp.Attrs["bypass"] = e.Bypass
		}
		switch e.Verdict {
		case VerdictBlock:
			sp.Kind, sp.Of, sp.Status, sp.Reason, sp.Policy = "denial", "egress", "denied", f["reason"], e.Policy
			if e.FlowType == FlowCred {
				sp.Reason = "credential injection refused by the provider"
			} else if f["reason"] == "Authorization" {
				sp.Policy = "EgressPolicy (none grants this destination)"
			}
		case VerdictError:
			sp.Status, sp.Reason = "error", orDefault(f["reason"], f["error"])
		}
		agent, space := in.Place(e.Session)
		wtAgent(sp, agent, orDefault(space, e.Atespace), "sandbox session")
		for k, v := range sp.Attrs {
			if v == "" {
				delete(sp.Attrs, k)
			}
		}
		spans = append(spans, sp)
	}
	for _, e := range in.Creds {
		if !slices.Contains(k.sessions, e.Session) || !inWindow(ms(e.Ts)) {
			continue
		}
		sp := &WTSpan{ID: "cred-" + shortID(e.Session) + "-" + strconv.FormatInt(e.Ts.UnixNano(), 10), Service: "k8s-credential-provider", Name: e.Detail,
			Kind: "other", Status: "ok", Source: "loki", JoinedBy: "sandbox session and time", session: e.Session, abs: ms(e.Ts),
			Attrs: map[string]string{"ate.actor.name": e.Session, "ate.atespace": e.Atespace}}
		agent, space := in.Place(e.Session)
		wtAgent(sp, agent, orDefault(space, e.Atespace), "sandbox session")
		spans = append(spans, sp)
	}

	root, placed := wtTree(spans)
	lo, hi = wtExtent(spans)
	out.Start, out.DurationMs = startTime(lo), wtRound(hi-lo)
	denied, failed := 0, 0
	for _, sp := range spans {
		sp.StartMs, sp.DurationMs = wtRound(sp.abs-lo), wtRound(sp.DurationMs)
		if sp.ID == in.Match && in.Match != "" {
			sp.Matched, out.MatchedSpanID = true, sp.ID
		}
		out.Services = addUnique(out.Services, sp.Service)
		if sp.Agent != nil && !slices.Contains(out.Agents, *sp.Agent) {
			out.Agents = append(out.Agents, *sp.Agent)
		}
		out.Counts[sp.Kind]++
		switch sp.Status {
		case "denied":
			denied++
		case "error":
			failed++
		}
		out.Spans = append(out.Spans, *sp)
	}
	sort.Strings(out.Services)
	switch {
	case denied > 0:
		out.Outcome = "denied"
	case failed > 0:
		out.Outcome = "error"
	}
	out.SpanCount = len(out.Spans)
	if root != nil {
		out.RootID = root.ID
	}
	out.Initiator = wtInitiator(root, spans, in)
	out.Joins = wtJoins(in, k, lo)

	// What does not join, and why.
	miss := func(format string, a ...any) { out.Missing = append(out.Missing, fmt.Sprintf(format, a...)) }
	out.Missing = append(out.Missing, in.Notes...)
	if placed.time > 0 {
		miss("%s placed by time under the span that encloses %s: the agent runtime does not export its HTTP client spans, and atenet-egress logs a span id but not its parent.",
			wtPlural(placed.time, "record is", "records are"), map[bool]string{true: "it", false: "them"}[placed.time == 1])
	}
	if placed.root > 0 {
		miss("%s a parent that is in no record and no span encloses %s in time, so %s directly under the root.",
			wtPlural(placed.root, "record names", "records name"), map[bool]string{true: "it", false: "them"}[placed.root == 1],
			map[bool]string{true: "it hangs", false: "they hang"}[placed.root == 1])
	}
	if untraced > 0 {
		miss("%s no trace id (the sandbox sent no trace context); matched by sandbox session and time, not by trace id.",
			wtPlural(untraced, "egress record carries", "egress records carry"))
	}
	if len(k.sessions) == 0 {
		miss("No sandbox session is named in this trace, so egress and credential records cannot be matched to it.")
	} else if egress == 0 && len(in.Notes) == 0 && out.Counts["agent"] > 0 {
		miss("No egress record of this sandbox falls in the trace's time window.")
	}
	if n, total := wtUnseenModelCalls(spans); n > 0 {
		miss("%d of %d model calls made by the agent "+map[bool]string{true: "has", false: "have"}[n == 1]+" no gateway record in this trace: the call either did not go through agentgateway or was sent without trace context, and a gateway record made with an API key names no caller to match it by.", n, total)
	}
	if len(own) == 0 && root != nil && isGatewaySpan(root.raw) && root.raw["protocol"] != "a2a" {
		miss("No agent span shares this trace id, so the request cannot be tied to an agent run.")
	}
	for _, j := range out.Joins {
		if strings.HasPrefix(j.JoinedBy, "sandbox session") {
			miss("Trace %s is part of the same sandbox's work but has its own trace id: the sandbox sent that request without trace context.", j.TraceID[:min(8, len(j.TraceID))])
		}
	}
	if in.Truncated {
		miss("The trace has more than %d spans; only the first %d are shown.", wtMaxSpans, wtMaxSpans)
	}
	return out
}

var wtLifecycleVerbs = map[string]string{"resume/running": "resumed", "suspend/suspended": "suspended", "create/suspended": "created",
	"delete/deleted": "deleted", "resume/crashed": "crashed"}

func wtPlural(n int, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return strconv.Itoa(n) + " " + many
}

// wtRound keeps microseconds: a float of milliseconds since 1970 has no more to give.
func wtRound(ms float64) float64 { return math.Round(ms*1000) / 1000 }

func wtExtent(spans []*WTSpan) (lo, hi float64) {
	for i, sp := range spans {
		if i == 0 || sp.abs < lo {
			lo = sp.abs
		}
		hi = max(hi, sp.abs+sp.DurationMs)
	}
	return lo, hi
}

func wtNamespace(r map[string]string) string {
	if ns, _, ok := strings.Cut(r["gen_ai.agent.id"], "/"); ok && ns != "" {
		return ns
	}
	return r["resource.namespace"]
}

func wtAgent(sp *WTSpan, name, namespace, by string) {
	if name != "" {
		sp.Agent, sp.AgentBy = &WTAgent{Name: name, Namespace: namespace}, by
	}
}

// wtFromRow maps one otel_traces_json row.
func wtFromRow(r map[string]string, in wtInput) *WTSpan {
	dur := float64(atoi(r["Duration"])) / 1e6
	name := stripQuery(r["SpanName"])
	sp := &WTSpan{ID: r["SpanId"], RecordedParentID: r["ParentSpanId"], Service: r["ServiceName"], Name: name, Kind: "other", Status: "ok",
		Source: "clickhouse", DurationMs: dur, abs: ms(nanos(r["ts"])), Attrs: attrsFor(r, traceAttrs), raw: r}
	if u := strings.Trim(r["agentgateway.user"], `"`); u != "" && u != r["jwt.sub"] && sp.Attrs["identity"] != "" {
		sp.Attrs["identity"] = u
	}
	for from, to := range map[string]string{"gen_ai.agent.name": "gen_ai.agent.name", "gen_ai.conversation.id": "conversation.id",
		"a2a.response.outcome": "a2a.response.outcome", "endpoint": "endpoint", "agw.ai.usage.cost.total": "agw.ai.usage.cost.total"} {
		if v := r[from]; v != "" {
			sp.Attrs[to] = stripQuery(v)
		}
	}
	code, _ := strconv.Atoi(orDefault(r["http.response.status_code"], r["http.status"]))
	sp.HTTPStatus = code
	tokens := func() {
		if r["gen_ai.usage.input_tokens"]+r["gen_ai.usage.output_tokens"] != "" {
			i, o := atoi(r["gen_ai.usage.input_tokens"]), atoi(r["gen_ai.usage.output_tokens"])
			sp.InputTokens, sp.OutputTokens = &i, &o
		}
	}

	if !isGatewaySpan(r) {
		wtAgent(sp, r["ServiceName"], wtNamespace(r), "own span")
		sp.session, sp.encloses = convSession(r["gen_ai.conversation.id"]), true
		_, rest, _ := strings.Cut(name, " ")
		switch op := r["gen_ai.operation.name"]; {
		case name == "a2a.request":
			sp.Kind, sp.Target = "a2a", strings.TrimSpace(r["a2a.method"]+" "+strings.TrimPrefix(r["a2a.task.state"], "TASK_STATE_"))
		case op == "generate_content" || op == "chat" || strings.HasPrefix(name, "generate_content"):
			sp.Kind, sp.Target = "llm", orDefault(r["gen_ai.request.model"], rest)
			tokens()
		case op == "execute_tool" || strings.HasPrefix(name, "execute_tool"):
			sp.Kind, sp.Target = "tool", orDefault(r["gen_ai.tool.name"], rest)
		case strings.HasPrefix(name, "invoke_agent") || strings.HasPrefix(name, "invoke_workflow") || op == "invoke_agent":
			sp.Kind, sp.Target = "agent", orDefault(r["gen_ai.agent.name"], rest)
		}
		if r["StatusCode"] == "Error" || r["error.type"] != "" {
			sp.Status, sp.Reason = "error", r["error.type"]
		}
		return sp
	}

	// agentgateway. Only the server span is the hop; its children are the
	// gateway's own work (the upstream call, the budget debit).
	sp.Kind, sp.Target = "gateway", orDefault(r["mcp.target"], r["http.host"])
	if space, sess, _ := splitSubject(r["jwt.sub"]); sess != "" {
		agent, ns := in.Place(sess)
		sp.session = sess
		sp.Attrs["ate.actor.name"], sp.Attrs["ate.atespace"] = sess, space
		wtAgent(sp, agent, orDefault(ns, space), "sandbox identity")
	}
	if r["SpanKind"] != "Server" {
		if port := r["server.port"]; port != "" && sp.Target != "" && r["mcp.target"] == "" {
			sp.Target += ":" + port
		}
		if r["StatusCode"] == "Error" {
			sp.Status, sp.Reason = "error", r["error.type"]
		}
		return sp
	}
	route := routeID(r["route"])
	switch recordFlow(r) {
	case FlowMCP:
		sp.Kind, sp.Target = "mcp", strings.TrimPrefix(route, "mcp-")
		if t := r["gen_ai.tool.name"]; t != "" {
			sp.Target += " / " + t
		}
	case FlowLLM:
		asked := orDefault(r["agw.ai.original_model"], r["gen_ai.request.model"])
		sp.Kind, sp.Target = "llm", orDefault(asked, route)
		if m := r["gen_ai.response.model"]; m != "" && m != asked && asked != "" {
			sp.Target += " → " + m
		}
		tokens()
	case FlowA2A:
		sp.Kind, sp.encloses = "a2a", true
		// /agents/<namespace>/<agent>/
		if seg := strings.Split(strings.Trim(stripQuery(orDefault(r["url.path"], r["http.path"])), "/"), "/"); len(seg) >= 3 && seg[0] == "agents" {
			sp.Target = seg[1] + "/" + seg[2]
		} else {
			sp.Target = route
		}
	default:
		sp.Target = orDefault(route, stripQuery(orDefault(r["url.path"], r["http.path"])))
	}
	f := map[string]string{"reason": r["reason"], "http.status": strconv.Itoa(code)}
	switch verdictFor(f) {
	case VerdictBlock:
		sp.Of, sp.Kind, sp.Status, sp.Reason, sp.Policy = sp.Kind, "denial", "denied", r["reason"], r["reason"]
		if r["reason"] == "RateLimit" && budgetBlocked(r) {
			sp.Reason, sp.Policy = "Budget", "Budget"
		}
		if in.Policy != nil {
			sp.Policy = in.Policy(route, sp.Policy, sp.Of == "a2a")
		}
	default:
		if r["StatusCode"] == "Error" || code >= 500 {
			sp.Status, sp.Reason = "error", orDefault(r["reason"], r["error.type"])
		}
	}
	return sp
}

// wtTree links the records into one tree and returns it flat, in tree order.
// A record whose parent is in no record is hung under the smallest span that
// encloses it in time, or under the root.
func wtTree(spans []*WTSpan) (*WTSpan, struct{ time, root int }) {
	n := struct{ time, root int }{}
	if len(spans) == 0 {
		return nil, n
	}
	byID := map[string]*WTSpan{}
	for _, sp := range spans {
		if _, dup := byID[sp.ID]; !dup {
			byID[sp.ID] = sp
		}
	}
	parent := map[*WTSpan]*WTSpan{}
	orphans := []*WTSpan{}
	for _, sp := range spans {
		if p := byID[sp.RecordedParentID]; p != nil && p != sp && sp.RecordedParentID != "" && byID[sp.ID] == sp {
			parent[sp] = p
			continue
		}
		orphans = append(orphans, sp)
	}
	// Break a loop in the recorded parents, which would otherwise hide its spans.
	for _, sp := range spans {
		seen := map[*WTSpan]bool{}
		for at := sp; at != nil; at = parent[at] {
			if seen[at] {
				delete(parent, at)
				orphans = append(orphans, at)
				break
			}
			seen[at] = true
		}
	}
	sort.SliceStable(orphans, func(i, j int) bool { return orphans[i].abs < orphans[j].abs })
	// The root is the earliest span with no recorded parent in the trace, or the
	// router's record of the request when that began first (a run that did not
	// come through agentgateway). Other sandbox and egress records only stand in
	// when the trace has no span at all.
	var root *WTSpan
	for _, o := range orphans {
		if (o.raw != nil || o.Service == "atenet-router") && (root == nil || o.abs < root.abs || (o.abs == root.abs && o.DurationMs > root.DurationMs)) {
			root = o
		}
	}
	if root == nil {
		root = orphans[0]
	}
	under := func(sp, top *WTSpan) bool {
		for at := sp; at != nil; at = parent[at] {
			if at == top {
				return true
			}
		}
		return false
	}
	for _, o := range orphans {
		if o == root {
			o.Orphan = o.RecordedParentID != ""
			continue
		}
		o.Orphan = true
		var best *WTSpan
		for _, c := range spans {
			if !c.encloses || c == o || c.DurationMs < o.DurationMs || (c.DurationMs == o.DurationMs && c.abs >= o.abs) {
				continue
			}
			if c.abs-wtPlaceSlack > o.abs || c.abs+c.DurationMs+wtPlaceSlack < o.abs+o.DurationMs {
				continue
			}
			// An egress or sandbox record is only ever put under its own sandbox's spans.
			if o.session != "" && c.session != "" && o.session != c.session {
				continue
			}
			if (best == nil || c.DurationMs < best.DurationMs || (c.DurationMs == best.DurationMs && c.abs > best.abs)) && !under(c, o) {
				best = c
			}
		}
		if best != nil {
			parent[o], o.PlacedBy = best, "time"
			n.time++
		} else {
			parent[o], o.PlacedBy = root, "root"
			n.root++
		}
	}
	kids := map[*WTSpan][]*WTSpan{}
	for _, sp := range spans {
		if p := parent[sp]; p != nil {
			kids[p] = append(kids[p], sp)
		}
	}
	ordered := make([]*WTSpan, 0, len(spans))
	var walk func(*WTSpan, int)
	walk = func(sp *WTSpan, depth int) {
		sp.Depth = depth
		sp.ParentID = ""
		if p := parent[sp]; p != nil {
			sp.ParentID = p.ID
		}
		if sp.RecordedParentID == sp.ParentID {
			sp.RecordedParentID = ""
		}
		ordered = append(ordered, sp)
		list := kids[sp]
		sort.SliceStable(list, func(i, j int) bool { return list[i].abs < list[j].abs })
		for _, c := range list {
			walk(c, depth+1)
		}
	}
	walk(root, 0)
	copy(spans, ordered)
	return root, n
}

// wtUnseenModelCalls counts the agent's model calls with no gateway model
// record beneath them.
func wtUnseenModelCalls(spans []*WTSpan) (unseen, total int) {
	byID := map[string]*WTSpan{}
	for _, sp := range spans {
		byID[sp.ID] = sp
	}
	seen := map[string]bool{}
	for _, sp := range spans {
		if sp.raw == nil || !isGatewaySpan(sp.raw) || sp.raw["SpanKind"] != "Server" || (sp.Kind != "llm" && sp.Of != "llm") {
			continue
		}
		for at, hops := byID[sp.ParentID], 0; at != nil && hops < 64; at, hops = byID[at.ParentID], hops+1 {
			if at.Kind == "llm" && at.AgentBy == "own span" {
				seen[at.ID] = true
				break
			}
		}
	}
	for _, sp := range spans {
		if sp.Kind == "llm" && sp.AgentBy == "own span" {
			total++
			if !seen[sp.ID] {
				unseen++
			}
		}
	}
	return unseen, total
}

// wtInitiator reads who started the trace off its root, falling back to the
// first record that names anyone.
func wtInitiator(root *WTSpan, spans []*WTSpan, in wtInput) WTInitiator {
	who := WTInitiator{Kind: "unknown", Name: "unknown", NotRecorded: []string{}}
	not := func(s string) { who.NotRecorded = append(who.NotRecorded, s) }
	if root == nil {
		who.Source, who.Detail = "none", "The trace has no records."
		return who
	}
	if root.raw == nil {
		// A sandbox record is the root: the caller is named by the first span.
		for _, sp := range spans {
			if sp.raw != nil && sp.Orphan && (root.raw == nil || sp.abs < root.abs) {
				root = sp
			}
		}
	}
	who.SpanID = root.ID
	if root.raw != nil && root.raw["ParentSpanId"] != "" && root.Orphan {
		not("The first span names a parent span that no service exported: the caller sent trace context of its own, and what it did before this is not recorded.")
	}
	person := func(sub, where string, r map[string]string) {
		who.Kind, who.Subject = "user", shortID(sub)
		name, source := "", ""
		for _, k := range claimKeys {
			if v := strings.Trim(r[k], `"`); v != "" {
				name, source = v, k+" on "+where
				break
			}
		}
		if u := strings.Trim(r["agentgateway.user"], `"`); name == "" && u != "" && u != sub {
			name, source = u, "agentgateway.user on "+where+" (the gateway's JWT policy copies a readable claim into it)"
		}
		if n := in.Names[sub]; name == "" && n != "" {
			name, source = n, where+" for the subject; the name is agentgateway.user on another gateway record with the same jwt.sub"
		}
		if name == "" {
			name, source = callerName(nil, sub), where
			not("No username or email claim is on any record for this subject, only the token subject, so it may be a person or a service account.")
		}
		who.Name, who.Source = name, source
		who.Detail = "Signed in through the identity provider; the token subject ends " + shortID(sub) + "."
		not("The client application (the azp or client_id claim) is not recorded, so a run started from this app's demo button and one the same person started elsewhere look the same.")
	}
	r := root.raw
	switch {
	case r == nil:
		// Only sandbox or egress records carry this trace id.
		who.Kind, who.Name, who.Source = "service", "Agent Substrate", "the only records with this trace id are "+root.Service+" records"
		who.Detail = "No agent or gateway span shares this trace id; the platform started it (a sandbox being resumed, suspended or routed to)."
		not("No span names a caller.")
	case isGatewaySpan(r):
		where := "the gateway's " + wtHop(root) + " span"
		_, sess, _ := splitSubject(r["jwt.sub"])
		switch {
		case sess != "":
			who.Kind, who.Subject, who.Source = "agent", r["jwt.sub"], "jwt.sub on "+where
			who.Detail = "jwt.sub has the form actor/<atespace>/<session>: the identity issued to an agent sandbox, not a person."
			if root.Agent != nil {
				who.Name = root.Agent.Name
				who.Detail += " The session is matched to its agent through substrate_actor_lifecycle."
			} else {
				who.Name = "sandbox " + shortID(sess)
				not("No lifecycle record ties this sandbox session to an agent.")
			}
			not("Who asked the agent to do this is not in this trace: the sandbox started a new trace, or the request that woke it carried no trace context.")
		case r["jwt.sub"] != "":
			person(r["jwt.sub"], where, r)
		case r["agentgateway.keyName"] != "" || r["reason"] == "APIKeyAuth":
			who.Kind, who.Name, who.Source = "apiKey", orDefault(r["agentgateway.keyName"], "unrecognised key"), "agentgateway.keyName on "+where
			who.Detail = "The call was authenticated with an API key. The gateway records the key's name."
			if r["agentgateway.keyName"] == "" {
				who.Source, who.Detail = "reason=APIKeyAuth on "+where, "The gateway refused the call's API key, so no key name is recorded."
			}
			not("An API key names the key, not the person or agent holding it; nothing else on the span identifies the caller.")
			if len(wtOwnAgents(spans)) == 0 {
				not("No agent span shares this trace id, so the call cannot be tied to an agent.")
			}
		default:
			who.Source, who.Detail = where, "The gateway span carries no token subject and no API key name."
			not("The call was not authenticated at the gateway (or was refused before it was), so no caller is recorded.")
		}
	default:
		// The trace starts at the agent: the request did not pass agentgateway.
		who.Source = "user.id on the agent's " + root.Name + " span"
		if u := r["user.id"]; u != "" {
			person(u, "user.id on the agent's "+root.Name+" span", r)
			who.Detail += " The request reached the agent without passing agentgateway (kagent's own UI or controller), so no gateway record names the caller."
		} else {
			who.Name, who.Detail = "unknown", "The agent's first span carries no user.id."
			not("No user.id, token subject or API key name is on the first span.")
		}
	}
	if who.Kind == "user" && root.raw != nil && isGatewaySpan(root.raw) {
		for _, sp := range spans {
			if sp.raw != nil && !isGatewaySpan(sp.raw) && sp.raw["user.id"] != "" {
				if sp.raw["user.id"] == root.raw["jwt.sub"] {
					who.Detail += " The agent's own spans carry the same subject as user.id."
				}
				break
			}
		}
	}
	return who
}

func wtHop(sp *WTSpan) string {
	if sp.Kind == "denial" {
		return strings.ToUpper(sp.Of)
	}
	if sp.Kind == "gateway" {
		return "HTTP"
	}
	return strings.ToUpper(sp.Kind)
}

func wtOwnAgents(spans []*WTSpan) []string {
	out := []string{}
	for _, sp := range spans {
		if sp.AgentBy == "own span" {
			out = addUnique(out, sp.Agent.Name)
		}
	}
	return out
}

// wtJoins groups the other traces of the same sessions and says how each was matched.
func wtJoins(in wtInput, k wtIDs, start float64) []WTJoin {
	by, order := map[string][]map[string]string{}, []string{}
	for _, r := range in.Related {
		id := r["TraceId"]
		if id == "" || id == in.TraceID {
			continue
		}
		if _, ok := by[id]; !ok {
			order = append(order, id)
		}
		by[id] = append(by[id], r)
	}
	out := []WTJoin{}
	for _, id := range order {
		rows := by[id]
		how, run := "", false
		for _, r := range rows {
			switch {
			case r["a2a.task.id"] != "" && slices.Contains(k.tasks, r["a2a.task.id"]):
				how = "a2a task id"
			case how == "" && r["jwt.sub"] != "" && slices.Contains(k.subs, r["jwt.sub"]):
				how = "sandbox session and time"
			case how == "" && (slices.Contains(k.convs, r["a2a.context.id"]) || slices.Contains(k.convs, r["gen_ai.conversation.id"])):
				how = "kagent session id and time"
			}
			run = run || r["SpanName"] == "a2a.request"
		}
		if how == "" {
			continue
		}
		spans := []*WTSpan{}
		for _, r := range rows {
			spans = append(spans, wtFromRow(r, in))
		}
		wtTree(spans)
		lo, hi := wtExtent(spans)
		j := WTJoin{TraceID: id, JoinedBy: how, Start: startTime(lo), StartMs: wtRound(lo - start), DurationMs: wtRound(hi - lo), SpanCount: len(spans), Services: []string{}, Spans: []WTSpan{}}
		for _, sp := range spans {
			sp.StartMs, sp.DurationMs = wtRound(sp.abs-lo), wtRound(sp.DurationMs)
			j.Services = addUnique(j.Services, sp.Service)
			j.Spans = append(j.Spans, *sp)
		}
		switch {
		case how == "a2a task id":
			j.Detail = "Carries the same A2A task id as this trace, under a trace id of its own."
		case run && !slices.ContainsFunc(in.Rows, func(r map[string]string) bool { return !isGatewaySpan(r) }):
			j.Detail = "The agent run this sandbox was serving at the time. This trace is a call the sandbox made without trace context, so it is matched by session and time."
		case run:
			j.Detail = "Another agent run in the same kagent session that overlaps this one in time. It may be a separate message rather than part of this request."
		case how == "sandbox session and time":
			j.Detail = "Gateway calls made with the same sandbox identity while this trace ran. The sandbox sent them without trace context, so the gateway gave them a trace id of their own."
		default:
			j.Detail = "Names the same kagent session while this trace ran, under a trace id of its own."
		}
		out = append(out, j)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].StartMs < out[j].StartMs })
	return out
}

// eventSpanID is the span id inside an event id such as "span:<id>", or nothing when the
// event was not made from a span ClickHouse holds (an egress record is only in Loki).
func eventSpanID(id string) string {
	if kind, tail, ok := strings.Cut(id, ":"); ok && (kind == "span" || kind == "router") && spanIDRe.MatchString(tail) {
		return tail
	}
	return ""
}
