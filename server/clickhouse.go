package main

// ClickHouse adapter. Every query is fixed text with typed parameters, sent as
// an HTTP GET (which ClickHouse treats as read-only) and selecting an allow-list
// of columns. Prompts, completions, message bodies, queries and secret names are
// never selected.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	chRowLimit = 20000
	spanRing   = 3000
	// Spans are stamped with their start time and exported when they end, so each
	// poll re-reads a generous window and relies on IDs to drop repeats.
	chOverlap  = 10 * time.Minute
	chBackfill = 24 * time.Hour
)

var errNotConfigured = errors.New("not configured: no ClickHouse credential is mounted (see connect-clickhouse.sh)")

// ClickHouse reads its login from User and Password (the environment) when both
// are set, and otherwise from the username and password files in AuthDir.
type ClickHouse struct {
	URL, Database, User, Password, AuthDir string

	mu     sync.RWMutex
	ring   map[string]Span
	tables []TableStat
}

type TableStat struct {
	Name     string     `json:"name"`
	Rows     int64      `json:"rows"`
	LastHour *int64     `json:"lastHour"` // known for the tables the app reads
	Latest   *time.Time `json:"latest"`
}

type Telemetry struct {
	Configured bool        `json:"configured"`
	Tables     []TableStat `json:"tables"`
}

// Span is one ClickHouse record as the inspector shows it.
type Span struct {
	TraceSpan
	TraceID  string `json:"traceId"`
	SpanID   string `json:"spanId"`
	ParentID string `json:"parentId,omitempty"`
	Kind     string `json:"kind,omitempty"`
	Status   string `json:"status,omitempty"`
	Table    string `json:"table"`
	Agent    string `json:"agent,omitempty"`
	Session  string `json:"session,omitempty"`
	EventID  string `json:"eventId,omitempty"`
}

func (c *ClickHouse) credentials() (user, password string, ok bool) {
	if c == nil || c.URL == "" {
		return "", "", false
	}
	if c.User != "" && c.Password != "" {
		return c.User, c.Password, true
	}
	if c.AuthDir == "" {
		return "", "", false
	}
	u, err1 := os.ReadFile(filepath.Join(c.AuthDir, "username"))
	p, err2 := os.ReadFile(filepath.Join(c.AuthDir, "password"))
	if err1 != nil || err2 != nil {
		return "", "", false
	}
	return strings.TrimSpace(string(u)), strings.TrimRight(string(p), "\r\n"), true
}

func (c *ClickHouse) database() string { return orDefault(c.Database, "default") }

func (c *ClickHouse) Configured() bool {
	_, _, ok := c.credentials()
	return ok
}

// query runs one SELECT. Errors carry only a status: ClickHouse error bodies can
// echo the request.
func (c *ClickHouse) query(ctx context.Context, sql string, params map[string]string) ([]map[string]string, error) {
	user, password, ok := c.credentials()
	if !ok {
		return nil, errNotConfigured
	}
	q := url.Values{"query": {sql + " FORMAT JSONEachRow"}, "database": {c.database()}}
	for k, v := range params {
		q.Set("param_"+k, v)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(c.URL, "/")+"/?"+q.Encode(), nil)
	if err != nil {
		return nil, errors.New("bad request")
	}
	req.Header.Set("X-ClickHouse-User", user)
	req.Header.Set("X-ClickHouse-Key", password)
	res, err := httpClient.Do(req)
	if err != nil {
		return nil, errors.New("unreachable")
	}
	defer res.Body.Close()
	switch {
	case res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden:
		return nil, errors.New("authentication failed")
	case res.StatusCode != http.StatusOK:
		return nil, fmt.Errorf("HTTP %d", res.StatusCode)
	}
	out := []map[string]string{}
	dec := json.NewDecoder(io.LimitReader(res.Body, 64<<20))
	for {
		row := map[string]string{}
		if err := dec.Decode(&row); err == io.EOF {
			return out, nil
		} else if err != nil {
			return nil, errors.New("unreadable response")
		}
		out = append(out, row)
	}
}

// table runs one SELECT and keeps the column order and the value types.
func (c *ClickHouse) table(ctx context.Context, sql string) ([]string, []map[string]any, error) {
	user, password, ok := c.credentials()
	rows := []map[string]any{}
	if !ok {
		return nil, rows, errNotConfigured
	}
	q := url.Values{"query": {sql + " FORMAT JSONCompactEachRowWithNames"}, "database": {c.database()}}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	// A GET is read only to ClickHouse, whatever the login may do.
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(c.URL, "/")+"/?"+q.Encode(), nil)
	if err != nil {
		return nil, rows, errors.New("bad request")
	}
	req.Header.Set("X-ClickHouse-User", user)
	req.Header.Set("X-ClickHouse-Key", password)
	res, err := httpClient.Do(req)
	if err != nil {
		return nil, rows, errors.New("unreachable or too slow")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, rows, fmt.Errorf("HTTP %d (the statement may be invalid)", res.StatusCode)
	}
	dec := json.NewDecoder(io.LimitReader(res.Body, 4<<20))
	var cols []string
	if err := dec.Decode(&cols); err != nil {
		return []string{}, rows, nil
	}
	for len(rows) < 100 {
		var line []any
		if err := dec.Decode(&line); err != nil {
			break
		}
		row := map[string]any{}
		for i, v := range line {
			if i < len(cols) {
				row[cols[i]] = v
			}
		}
		rows = append(rows, row)
	}
	return cols, rows, nil
}

// ---- queries ----

var traceAttrs = []string{
	"gateway", "route", "protocol", "reason", "listener", "http.method", "http.host", "http.path", "http.status",
	"http.request.method", "http.response.status_code", "url.path", "jwt.sub", "jwt.iss", "issuer",
	"jwt.preferred_username", "jwt.email", "jwt.azp", "jwt.client_id", "client_id", "service.name",
	"mcp.method.name", "mcp.target", "mcp.resource.type",
	"gen_ai.operation.name", "gen_ai.provider.name", "gen_ai.request.model", "gen_ai.response.model",
	"gen_ai.tool.name", "gen_ai.tool.call.id", "gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens",
	"gen_ai.usage.cache_read.input_tokens", "agw.ai.guardrails", "a2a.method", "a2a.task.state", "a2a.context.id",
	"a2a.task.id", "error.type", "agentgateway.outbound.kind", "agentgateway.outbound.subtype",
	"agentgateway.keyName", "server.address", "server.port", "agw.ai.original_model",
	"agw.ai.budgets.blocked", "agw.ai.budgets.action_taken",
	// The agent the gateway resolved an actor token to, and the token's atespace.
	"agentgateway.agent", "agentgateway.atespace",
}

var logAttrs = []string{
	"gateway", "route", "protocol", "reason", "http.request.method", "http.response.status_code", "duration",
	"ate.actor.name", "ate.atespace", "ate.template.name", "ate.stats.cpu.time", "ate.stats.memory.usage",
	"ate.stats.memory.peak", "ate.workerpool.name",
	// The gateway's access line for a call: who made it and why it was refused.
	"listener", "jwt.sub", "jwt.iss", "issuer", "agent", "agent_uid", "agent_session", "agent_source", "atespace", "llm_auth", "agentgateway.agent", "agentgateway.atespace",
	"agentgateway.keyName", "error", "url.path", "server.address", "server.port", "agw.ai.guardrails", "agw.ai.original_model",
	"gen_ai.request.model",
}

func jsonColumns(column string, keys []string) string {
	parts := make([]string, len(keys))
	for i, k := range keys {
		parts[i] = fmt.Sprintf("ifNull(toString(%s.`%s`),'') AS `%s`", column, k, k)
	}
	return strings.Join(parts, ", ")
}

func window(column string) string {
	return fmt.Sprintf("%s >= fromUnixTimestamp64Nano({from:Int64}) AND %s <= fromUnixTimestamp64Nano({to:Int64})", column, column)
}

func tail(column string) string {
	return " WHERE " + tailNoWhere(column)
}

func tailNoWhere(column string) string {
	return fmt.Sprintf("%s ORDER BY %s DESC LIMIT %d", window(column), column, chRowLimit)
}

// A gateway outside the cluster sends its spans to the same tables. They are not
// an agent's, so the agent queries leave them out.
const notExternalGateway = "ScopeName != 'agentgateway'"

const tsColumn = "toString(toUnixTimestamp64Nano(Timestamp)) AS ts"

var chQueries = map[string]string{
	"otel_traces_json": "SELECT " + tsColumn + ", TraceId, SpanId, ParentSpanId, toString(SpanName) AS SpanName, toString(SpanKind) AS SpanKind, " +
		"toString(ServiceName) AS ServiceName, toString(ScopeName) AS ScopeName, toString(StatusCode) AS StatusCode, toString(Duration) AS Duration, " +
		jsonColumns("SpanAttributes", traceAttrs) + " FROM otel_traces_json" + tail("Timestamp"),
	"genai_spans": "SELECT " + tsColumn + ", SpanId, toString(Operation) AS Operation, toString(AgentName) AS AgentName, toString(Model) AS Model, " +
		"toString(ToolName) AS ToolName, ConversationId, TaskId, UserId, toString(ErrorType) AS ErrorType, toString(TaskState) AS TaskState, " +
		"toString(InputTokens) AS InputTokens, toString(OutputTokens) AS OutputTokens FROM genai_spans WHERE " + notExternalGateway + " AND " + tailNoWhere("Timestamp"),
	"substrate_actor_lifecycle": "SELECT " + tsColumn + ", toString(Atespace) AS Atespace, ActorName, toString(TemplateName) AS TemplateName, " +
		"toString(Operation) AS Operation, toString(State) AS State, TraceId, SpanId FROM substrate_actor_lifecycle" + tail("Timestamp"),
	"substrate_actor_requests": "SELECT " + tsColumn + ", toString(Atespace) AS Atespace, ActorName, toString(Resume) AS Resume, " +
		"ifNull(toString(TotalDuration),'') AS TotalDuration, TraceId, SpanId FROM substrate_actor_requests" + tail("Timestamp"),
	"otel_logs_json": "SELECT " + tsColumn + ", TraceId, SpanId, toString(ServiceName) AS ServiceName, toString(EventName) AS EventName, " +
		jsonColumns("LogAttributes", logAttrs) + " FROM otel_logs_json WHERE (notEmpty(toString(LogAttributes.gateway)) OR notEmpty(toString(LogAttributes.`ate.actor.name`))) AND " +
		window("Timestamp") + fmt.Sprintf(" ORDER BY Timestamp DESC LIMIT %d", chRowLimit),
}

// Order matters: placements first, then gateway spans before the agent spans
// that describe the same calls.
var chOrder = []string{"substrate_actor_lifecycle", "substrate_actor_requests", "otel_traces_json", "genai_spans", "otel_logs_json"}

type chData map[string][]map[string]string

func (c *ClickHouse) fetch(ctx context.Context, from, to time.Time) (chData, []Coverage, error) {
	params := map[string]string{"from": strconv.FormatInt(from.UnixNano(), 10), "to": strconv.FormatInt(to.UnixNano(), 10)}
	data, cover := chData{}, []Coverage{}
	var first error
	for _, t := range chOrder {
		rows, err := c.query(ctx, chQueries[t], params)
		cv := Coverage{Source: "clickhouse:" + t, OK: err == nil, Rows: len(rows), Truncated: len(rows) >= chRowLimit}
		if err != nil {
			cv.Error = err.Error()
			if first == nil {
				first = fmt.Errorf("%s: %w", t, err)
				if errors.Is(err, errNotConfigured) {
					first = errNotConfigured
				}
			}
		}
		data[t] = rows
		cover = append(cover, cv)
	}
	return data, cover, first
}

// ---- mapping ----

func nanos(s string) time.Time {
	n, _ := strconv.ParseInt(s, 10, 64)
	return time.Unix(0, n).UTC()
}

func atoi(s string) int64 {
	n, _ := strconv.ParseInt(s, 10, 64)
	return n
}

func stripQuery(s string) string {
	s, _, _ = strings.Cut(s, "?")
	return s
}

func convSession(conv string) string {
	if conv == "" {
		return ""
	}
	return "session-" + strings.TrimPrefix(conv, "session-")
}

// attrsFor keeps the non-empty allow-listed values, with identities shortened
// and query strings removed.
func attrsFor(row map[string]string, keys []string) map[string]string {
	out := map[string]string{}
	for _, k := range keys {
		v := row[k]
		if v == "" {
			continue
		}
		switch k {
		case "jwt.sub":
			_, sess, id := splitSubject(v)
			if sess == "" {
				id = callerName(row, v)
			}
			out["identity"], out["auth.mechanism"] = id, "JWT"
			continue
		case "http.path", "url.path":
			v = stripQuery(v)
		case "agw.ai.guardrails":
			// The raw value can describe matched content; only the outcome is kept.
			k, v = "guardrail", guardOutcome(v)
			if v == "" {
				continue
			}
		}
		out[k] = v
	}
	if row["reason"] == "APIKeyAuth" {
		out["auth.mechanism"] = "API key"
	}
	return out
}

// ingest maps fetched rows into events (added to the store) and spans.
func ingest(store *Store, d chData) []Span {
	spans := []Span{}
	for _, r := range d["substrate_actor_lifecycle"] {
		ts, session, agent := nanos(r["ts"]), r["ActorName"], agentFromTemplate(r["TemplateName"])
		store.Place(placement{Session: session, Atespace: r["Atespace"], Agent: agent, At: ts})
		sp := Span{
			TraceSpan: TraceSpan{Service: "substrate", Name: "actor " + r["Operation"] + " " + r["State"], StartMs: ms(ts),
				Attrs: map[string]string{"ate.actor.name": session, "ate.atespace": r["Atespace"], "state": r["State"]}},
			TraceID: r["TraceId"], SpanID: r["SpanId"], Table: "substrate_actor_lifecycle", Agent: agent, Session: session,
		}
		verb := map[string]string{"resume/running": "resumed", "suspend/suspended": "suspended",
			"create/suspended": "created", "delete/deleted": "deleted", "resume/crashed": "crashed"}[r["Operation"]+"/"+r["State"]]
		if verb != "" {
			e := Event{
				ID: "actor:" + verb + ":" + session + ":" + r["ts"], Ts: ts, Stage: "substrate", Actor: orDefault(agent, session),
				Target: session, Hop: "substrate>sandbox", Policy: "gvisor sandbox", Verdict: VerdictInfo, TraceID: r["TraceId"],
				FlowType: FlowSubstrate, Session: session, Atespace: r["Atespace"], Agent: agent, Detail: "sandbox " + verb,
				Source: "clickhouse",
			}
			if verb == "crashed" {
				e.Verdict = VerdictError
			}
			sp.EventID = store.Ingest(e)
		}
		spans = append(spans, sp)
	}

	for _, r := range d["substrate_actor_requests"] {
		ts, session := nanos(r["ts"]), r["ActorName"]
		secs, _ := strconv.ParseFloat(r["TotalDuration"], 64)
		e := Event{
			ID: "router:" + r["SpanId"], Ts: ts, Stage: "substrate", Session: session, Atespace: r["Atespace"],
			Actor: "atenet-router", Target: session, Hop: "controller>sandbox", Policy: "atenet-router",
			Verdict: VerdictInfo, LatencyMs: int64(secs * 1000), TraceID: r["TraceId"], FlowType: FlowA2A,
			Source: "clickhouse", Detail: "sandbox request",
		}
		if r["Resume"] == "triggered" {
			e.Detail += " (resume triggered)"
		}
		spans = append(spans, Span{
			TraceSpan: TraceSpan{Service: "atenet-router", Name: "sandbox request", StartMs: ms(ts), DurMs: secs * 1000,
				Attrs: map[string]string{"ate.actor.name": session, "ate.atespace": r["Atespace"], "resume": r["Resume"]}},
			TraceID: r["TraceId"], SpanID: r["SpanId"], Table: "substrate_actor_requests", Session: session,
			EventID: store.Ingest(e),
		})
	}

	genai := map[string]map[string]string{}
	for _, r := range d["genai_spans"] {
		genai[r["SpanId"]] = r
	}
	traces := append([]map[string]string{}, d["otel_traces_json"]...)
	// Gateway spans first (in-cluster gateways before any others),
	// then oldest first.
	rank := func(r map[string]string) int {
		switch {
		case currentRegistry().clusterNames[r["gateway"]]:
			return 0
		case isGatewaySpan(r):
			return 1
		}
		return 2
	}
	sort.SliceStable(traces, func(i, j int) bool {
		if a, b := rank(traces[i]), rank(traces[j]); a != b {
			return a < b
		}
		return traces[i]["ts"] < traces[j]["ts"]
	})
	// A model call that the in-cluster gateway passed on to the standalone one was
	// recorded at both. It is one call, and the first hop already counts it.
	chained := map[string]bool{}
	// A standalone gateway also carries traffic that is not the cluster's. Only the
	// traces that hold one of the cluster's requests are kept.
	ours := map[string]bool{}
	for _, r := range traces {
		if rank(r) == 1 && clusterTraffic(r) {
			ours[r["TraceId"]] = true
		}
	}
	for _, r := range traces {
		if rank(r) == 1 && !ours[r["TraceId"]] {
			continue
		}
		start, dur := nanos(r["ts"]), time.Duration(atoi(r["Duration"]))
		sp := Span{
			TraceSpan: TraceSpan{Service: r["ServiceName"], Name: stripQuery(r["SpanName"]), StartMs: ms(start),
				DurMs: float64(dur) / 1e6, Attrs: attrsFor(r, traceAttrs)},
			TraceID: r["TraceId"], SpanID: r["SpanId"], ParentID: r["ParentSpanId"], Kind: r["SpanKind"],
			Status: r["StatusCode"], Table: "otel_traces_json",
		}
		if isGatewaySpan(r) {
			// Only server spans carry a gateway; outbound children stay in the inspector.
			f := map[string]string{}
			for k, v := range r {
				f[k] = v
			}
			f["trace.id"], f["span.id"] = r["TraceId"], r["SpanId"]
			f["http.status"] = orDefault(r["http.status"], r["http.response.status_code"])
			f["http.path"] = orDefault(r["http.path"], r["url.path"])
			f["duration"] = strconv.FormatInt(dur.Milliseconds(), 10) + "ms"
			if e, ok := proxyEvent(start.Add(dur), f, "clickhouse"); ok {
				old := currentRegistry().clusterNames[r["gateway"]]
				if old && e.FlowType == FlowLLM {
					chained[e.TraceID] = true
				}
				if old || !(e.FlowType == FlowLLM && chained[e.TraceID]) {
					sp.Session = e.Session
					sp.EventID = store.Ingest(e)
				}
			}
		} else {
			g := genai[r["SpanId"]]
			sp.Table = "genai_spans"
			if g == nil {
				sp.Table, g = "otel_traces_json", map[string]string{}
			}
			e := runtimeEvent(r, g, start, dur)
			sp.Agent, sp.Session = e.Agent, e.Session
			for k, v := range map[string]string{
				"gen_ai.agent.name": e.Agent, "gen_ai.operation.name": g["Operation"], "gen_ai.request.model": e.Model,
				"gen_ai.tool.name": e.Tool, "task.id": g["TaskId"], "task.state": g["TaskState"], "error.type": g["ErrorType"],
				"conversation.id": g["ConversationId"], "identity": e.Identity,
			} {
				if v != "" {
					sp.Attrs[k] = v
				}
			}
			if e.InputTokens+e.OutputTokens > 0 {
				sp.Attrs["gen_ai.usage.input_tokens"] = strconv.FormatInt(e.InputTokens, 10)
				sp.Attrs["gen_ai.usage.output_tokens"] = strconv.FormatInt(e.OutputTokens, 10)
			}
			sp.EventID = store.Ingest(e)
		}
		spans = append(spans, sp)
	}

	for _, r := range d["otel_logs_json"] {
		ts := nanos(r["ts"])
		// The gateway's access line describes the same call as its span, and says
		// things the span does not: how the caller authenticated, and the error text
		// that tells a spent budget from a rate limit. It is merged into the span's
		// event, or stands for the call when no span was exported.
		if r["gateway"] != "" && r["route"] != "" && r["SpanId"] != "" {
			f := map[string]string{}
			for k, v := range r {
				f[k] = v
			}
			f["trace.id"], f["span.id"] = r["TraceId"], r["SpanId"]
			f["http.status"], f["http.path"] = r["http.response.status_code"], r["url.path"]
			if e, ok := proxyEvent(ts, f, "clickhouse"); ok {
				store.Ingest(e)
			}
		}
		spans = append(spans, Span{
			TraceSpan: TraceSpan{Service: r["ServiceName"], Name: orDefault(r["EventName"], "access log"), StartMs: ms(ts),
				DurMs: float64(durationMs(r["duration"])), Attrs: attrsFor(r, logAttrs)},
			TraceID: r["TraceId"], SpanID: r["SpanId"], Kind: "Log", Table: "otel_logs_json", Session: r["ate.actor.name"],
		})
	}
	return spans
}

// isGatewaySpan says whether a span row came from an agentgateway.
func isGatewaySpan(r map[string]string) bool {
	return r["ScopeName"] == "agentgateway" || currentRegistry().clusterNames[r["gateway"]]
}

func ms(t time.Time) float64 { return float64(t.UnixNano()) / 1e6 }

// runtimeEvent maps a span emitted by an agent runtime. These do not pass through
// the in-cluster gateway, so their hops never claim to.
func runtimeEvent(r, g map[string]string, start time.Time, dur time.Duration) Event {
	// The service name is the Kubernetes agent name; AgentName is sometimes the
	// runtime's snake_case form of it.
	agent := orDefault(r["ServiceName"], g["AgentName"])
	e := Event{
		ID: "span:" + r["SpanId"], Ts: start.Add(dur), Stage: "services", Actor: agent, Target: agent, Agent: agent,
		Hop: "runtime>run", Policy: "agent runtime span", Verdict: VerdictInfo, LatencyMs: dur.Milliseconds(),
		TraceID: r["TraceId"], FlowType: FlowA2A, Session: convSession(g["ConversationId"]), Source: "clickhouse",
		Model: g["Model"], Tool: g["ToolName"], InputTokens: atoi(g["InputTokens"]), OutputTokens: atoi(g["OutputTokens"]),
		Detail: stripQuery(r["SpanName"]),
	}
	if u := g["UserId"]; u != "" {
		if strings.Contains(u, "@") {
			e.Identity = u
		} else {
			e.Identity = callerName(nil, u)
		}
	}
	switch {
	case g["Operation"] == "generate_content" || g["Operation"] == "chat":
		e.FlowType, e.Hop, e.Target = FlowLLM, "runtime>llm", orDefault(e.Model, "model")
		e.Tokens, e.Verdict = e.InputTokens+e.OutputTokens, VerdictAllow
	case g["Operation"] == "execute_tool":
		e.FlowType, e.Hop, e.Target = FlowMCP, "runtime>tool", orDefault(e.Tool, "tool")
		e.Verdict = VerdictAllow
	case r["SpanName"] == "a2a.request":
		e.Hop, e.Actor, e.Verdict = "runtime>a2a", "API client", VerdictAllow
		e.Detail = strings.TrimSpace(r["a2a.method"] + " " + strings.TrimPrefix(r["a2a.task.state"], "TASK_STATE_"))
	}
	if r["StatusCode"] == "Error" {
		e.Verdict = VerdictError
		e.Detail += " error " + g["ErrorType"]
	}
	return e
}

// ---- live ----

func (c *ClickHouse) keep(spans []Span) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.ring == nil {
		c.ring = map[string]Span{}
	}
	for _, s := range spans {
		c.ring[fmt.Sprintf("%s|%s|%s|%.3f", s.Table, s.SpanID, s.Name, s.StartMs)] = s
	}
	if len(c.ring) <= spanRing {
		return
	}
	keys := make([]string, 0, len(c.ring))
	for k := range c.ring {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return c.ring[keys[i]].StartMs < c.ring[keys[j]].StartMs })
	for _, k := range keys[:len(keys)-spanRing] {
		delete(c.ring, k)
	}
}

// Recent returns the newest spans, oldest first.
func (c *ClickHouse) Recent(n int) []Span {
	out := []Span{}
	if c != nil {
		c.mu.RLock()
		for _, s := range c.ring {
			out = append(out, s)
		}
		c.mu.RUnlock()
	}
	sort.Slice(out, func(i, j int) bool { return out[i].StartMs < out[j].StartMs })
	return out[max(0, len(out)-n):]
}

var statTables = []string{"otel_traces_json", "genai_spans", "kagent_chat_spans", "otel_logs_json", "substrate_actor_lifecycle", "substrate_actor_requests"}

func (c *ClickHouse) stats(ctx context.Context) error {
	rows, err := c.query(ctx, "SELECT name, toString(ifNull(total_rows,0)) AS rows FROM system.tables WHERE database={db:String} AND engine NOT LIKE '%View' ORDER BY name", map[string]string{"db": c.database()})
	if err != nil {
		return err
	}
	parts := make([]string, len(statTables))
	for i, t := range statTables {
		parts[i] = fmt.Sprintf("SELECT '%s' AS name, toString(countIf(Timestamp > now() - INTERVAL 1 HOUR)) AS hour, toString(toUnixTimestamp64Nano(max(Timestamp))) AS latest FROM %s", t, t)
	}
	recent, err := c.query(ctx, "SELECT * FROM ("+strings.Join(parts, " UNION ALL ")+")", nil)
	if err != nil {
		return err
	}
	by := map[string]map[string]string{}
	for _, r := range recent {
		by[r["name"]] = r
	}
	out := []TableStat{}
	for _, r := range rows {
		t := TableStat{Name: r["name"], Rows: atoi(r["rows"])}
		if x := by[t.Name]; x != nil {
			h := atoi(x["hour"])
			t.LastHour = &h
			if n := atoi(x["latest"]); n > 0 {
				at := time.Unix(0, n).UTC()
				t.Latest = &at
			}
		}
		out = append(out, t)
	}
	c.mu.Lock()
	c.tables = out
	c.mu.Unlock()
	return nil
}

func (c *ClickHouse) Telemetry() Telemetry {
	t := Telemetry{Configured: c.Configured(), Tables: []TableStat{}}
	if c != nil {
		c.mu.RLock()
		t.Tables = append(t.Tables, c.tables...)
		c.mu.RUnlock()
	}
	return t
}

func runClickHouse(ctx context.Context, c *ClickHouse, store *Store) {
	since := chBackfill
	n := 0
	every(ctx, 2*time.Second, func() {
		now := time.Now()
		data, _, err := c.fetch(ctx, now.Add(-since), now.Add(time.Minute))
		c.keep(ingest(store, data))
		if err == nil {
			since = chOverlap
			if n%5 == 0 {
				err = c.stats(ctx)
			}
			n++
		}
		store.SetHealth("clickhouse", err)
	})
}

// spansFor returns the held spans of one trace.
func (c *ClickHouse) spansFor(trace string) []TraceSpan {
	out := []TraceSpan{}
	for _, s := range c.Recent(spanRing) {
		if s.TraceID == trace {
			out = append(out, s.TraceSpan)
		}
	}
	return out
}
