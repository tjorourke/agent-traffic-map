package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

const (
	wtTrace   = "aaaabbbbccccddddeeeeffff00001111"
	wtPerson  = "203d0a56-d637-4586-a2ca-8a0ec4117ce7"
	wtSession = "session-01a2c7d0-8c04-7b88-8447-9f2b4728ed09"
	wtActor   = "actor/orchard/" + wtSession
	wtConv    = "01a2c7d0-8c04-7b88-8447-9f2b4728ed09"
)

var wtAt = time.Date(2026, 12, 30, 16, 0, 0, 0, time.UTC)

// span builds one otel_traces_json row, start and duration in milliseconds.
func wtRow(id, parent, service, name string, startMs, durMs int, kv ...string) map[string]string {
	r := row(kv...)
	r["ts"], r["Duration"] = stamp(wtAt.Add(time.Duration(startMs)*time.Millisecond)), strconv.Itoa(durMs*1e6)
	r["SpanId"], r["ParentSpanId"], r["ServiceName"], r["SpanName"] = id, parent, service, name
	if r["TraceId"] == "" {
		r["TraceId"] = wtTrace
	}
	return r
}

// gateway and agent rows as the two exporters write them.
func wtGateway(id, parent, name string, startMs, durMs int, kv ...string) map[string]string {
	r := wtRow(id, parent, "edge-service", name, startMs, durMs, kv...)
	r["ScopeName"] = "agentgateway"
	if r["SpanKind"] == "" {
		r["SpanKind"] = "Server"
	}
	return r
}

func wtAgentRow(id, parent, agent, name string, startMs, durMs int, kv ...string) map[string]string {
	r := wtRow(id, parent, agent, name, startMs, durMs, kv...)
	r["ScopeName"], r["SpanKind"], r["user.id"], r["resource.namespace"] = "gcp.vertex.agent", "Internal", wtPerson, "orchard"
	if r["gen_ai.conversation.id"] == "" {
		r["gen_ai.conversation.id"] = wtConv
	}
	return r
}

func wtEgressLine(endMs, durMs int, kv ...string) wtRecord {
	f := row(kv...)
	f["ate.actor.name"], f["ate.atespace"], f["duration"] = wtSession, "orchard", strconv.Itoa(durMs)+"ms"
	if f["http.status"] == "" {
		f["http.status"] = "200"
	}
	return wtRecord{Ts: wtAt.Add(time.Duration(endMs) * time.Millisecond), F: f}
}

// A person's run through the gateway: A2A in, a model call, an MCP tool call
// through egress, and a model call the gateway refused.
func wtUserRun() wtInput {
	return wtInput{
		TraceID: wtTrace,
		Rows: []map[string]string{
			wtGateway("1000000000000001", "ffffffffffffffff", "POST /agents//*", 0, 1000, "protocol", "a2a", "route", "default/tasks-a2a",
				"url.path", "/agents/orchard/bot/?token=hunter2", "jwt.sub", wtPerson, "agentgateway.user", "alex@sample-realm.local",
				"a2a.method", "SendMessage", "a2a.context.id", wtConv, "http.response.status_code", "200"),
			wtGateway("1000000000000002", "1000000000000001", "POST worker:32561", 5, 990, "SpanKind", "Client", "http.host", "worker", "server.port", "32561"),
			wtAgentRow("2000000000000001", "eeeeeeeeeeeeeeee", "bot", "a2a.request", 50, 900, "a2a.method", "SendMessage", "a2a.task.id", "task-1", "a2a.task.state", "TASK_STATE_COMPLETED"),
			wtAgentRow("2000000000000002", "2000000000000001", "bot", "invoke_agent bot", 60, 880, "gen_ai.agent.name", "bot", "gen_ai.agent.id", "orchard/bot"),
			wtAgentRow("2000000000000003", "2000000000000002", "bot", "generate_content gpt", 100, 200, "gen_ai.operation.name", "generate_content",
				"gen_ai.request.model", "alias", "gen_ai.usage.input_tokens", "100", "gen_ai.usage.output_tokens", "20"),
			// The model call at the gateway, with a key and a parent nobody exported.
			wtGateway("1000000000000003", "dddddddddddddddd", "POST /v1/chat/completions", 110, 180, "protocol", "llm", "route", "internal/llm:request",
				"agentgateway.keyName", "fixture-key", "gen_ai.request.model", "alias", "gen_ai.response.model", "example-model",
				"gen_ai.usage.input_tokens", "100", "gen_ai.usage.output_tokens", "20", "http.response.status_code", "200"),
			wtAgentRow("2000000000000004", "2000000000000002", "bot", "execute_tool echo", 400, 100, "gen_ai.operation.name", "execute_tool", "gen_ai.tool.name", "echo"),
			// The tool call at the gateway: its parent is the egress record's span id.
			wtGateway("1000000000000004", "3000000000000001", "tools/call", 420, 60, "protocol", "mcp", "route", "default/mcp-tools", "jwt.sub", wtActor,
				"agentgateway.user", wtActor, "mcp.method.name", "tools/call", "gen_ai.tool.name", "echo", "http.response.status_code", "200"),
			wtGateway("1000000000000005", "1000000000000004", "tools/call tools_echo", 425, 50, "SpanKind", "Client", "mcp.target", "tools"),
			wtAgentRow("2000000000000005", "2000000000000002", "bot", "generate_content gpt", 600, 100, "gen_ai.operation.name", "generate_content", "gen_ai.request.model", "alias"),
			wtGateway("1000000000000006", "cccccccccccccccc", "POST /v1/chat/completions", 610, 2, "protocol", "llm", "route", "internal/llm:request",
				"agentgateway.keyName", "fixture-key", "reason", "RateLimit", "http.response.status_code", "429", "StatusCode", "Error"),
		},
		Lifecycle: []map[string]string{row("ts", stamp(wtAt.Add(20*time.Millisecond)), "ActorName", wtSession, "Atespace", "orchard",
			"TemplateName", "bot-0123456789ab", "Operation", "resume", "State", "running", "SpanId", "4000000000000001")},
		Egress: []wtRecord{
			wtEgressLine(485, 70, "span.id", "3000000000000001", "trace.id", wtTrace, "http.method", "POST", "http.host", "gateway.internal",
				"endpoint", "gateway.internal:45382", "http.path", "/mcp/tools/?session=secret"),
			// No trace context: matched by sandbox and time.
			wtEgressLine(455, 3, "request.id", "77", "http.method", "GET", "http.host", "1.1.1.1", "http.path", "/", "reason", "Authorization", "http.status", "403"),
			// Another run of the same sandbox.
			wtEgressLine(470, 3, "span.id", "3000000000000009", "trace.id", "99990000999900009999000099990000", "http.method", "GET", "http.host", "elsewhere", "http.path", "/"),
		},
	}
}

func wtByID(t *testing.T, w *WholeTrace, id string) WTSpan {
	t.Helper()
	for _, s := range w.Spans {
		if s.ID == id {
			return s
		}
	}
	t.Fatalf("span %s is missing", id)
	return WTSpan{}
}

func TestWholeTraceUserRun(t *testing.T) {
	in := wtUserRun()
	in.Match = "1000000000000004"
	w := assembleWholeTrace(in)

	who := w.Initiator
	if who.Kind != "user" || who.Name != "alex@sample-realm.local" || who.Subject != "c4117ce7" || !strings.HasPrefix(who.Source, "agentgateway.user on the gateway's A2A span") {
		t.Fatalf("initiator %+v", who)
	}
	if w.RootID != "1000000000000001" || w.Spans[0].ID != w.RootID || w.Spans[0].Depth != 0 || !w.Spans[0].Orphan || w.Spans[0].PlacedBy != "" {
		t.Fatalf("root %+v", w.Spans[0])
	}
	if w.Outcome != "denied" || w.DurationMs != 1000 || !w.Start.Equal(wtAt) || w.SpanCount != len(w.Spans) || w.MatchedSpanID != in.Match {
		t.Fatalf("summary %+v", w)
	}
	if len(w.Agents) != 1 || w.Agents[0] != (WTAgent{"bot", "orchard"}) || len(w.Sessions) != 1 || w.Sessions[0] != wtSession {
		t.Fatalf("agents %+v sessions %v", w.Agents, w.Sessions)
	}

	a2a := wtByID(t, w, "1000000000000001")
	if a2a.Kind != "a2a" || a2a.Target != "orchard/bot" || a2a.Agent != nil || a2a.Attrs["identity"] != "alex@sample-realm.local" {
		t.Fatalf("a2a hop %+v", a2a)
	}
	// The agent's first span names a parent nobody exported: it sits under the
	// gateway's upstream call, which encloses it.
	run := wtByID(t, w, "2000000000000001")
	if run.Kind != "a2a" || !run.Orphan || run.PlacedBy != "time" || run.ParentID != "1000000000000002" || run.RecordedParentID != "eeeeeeeeeeeeeeee" || run.Depth != 2 {
		t.Fatalf("agent run %+v", run)
	}
	if inv := wtByID(t, w, "2000000000000002"); inv.Kind != "agent" || inv.Orphan || inv.Agent.Name != "bot" || inv.AgentBy != "own span" {
		t.Fatalf("invocation %+v", inv)
	}

	// Model call: the agent's span, then the gateway's beneath it by time.
	llm, gw := wtByID(t, w, "2000000000000003"), wtByID(t, w, "1000000000000003")
	if llm.Kind != "llm" || llm.Target != "alias" || *llm.InputTokens != 100 || *llm.OutputTokens != 20 {
		t.Fatalf("agent model call %+v", llm)
	}
	if gw.Kind != "llm" || gw.ParentID != llm.ID || gw.PlacedBy != "time" || gw.Target != "alias → example-model" || *gw.InputTokens != 100 ||
		gw.Agent == nil || gw.AgentBy != "shared trace" || gw.Attrs["agentgateway.keyName"] != "fixture-key" || gw.StartMs != 110 || gw.DurationMs != 180 {
		t.Fatalf("gateway model call %+v", gw)
	}

	// MCP tool call: agent tool span > egress record (by time) > gateway span (by id) > upstream.
	tool, eg, mcp, up := wtByID(t, w, "2000000000000004"), wtByID(t, w, "3000000000000001"), wtByID(t, w, "1000000000000004"), wtByID(t, w, "1000000000000005")
	if tool.Kind != "tool" || tool.Target != "echo" {
		t.Fatalf("tool %+v", tool)
	}
	if eg.Kind != "egress" || eg.Source != "loki" || eg.JoinedBy != "trace id" || eg.ParentID != tool.ID || eg.PlacedBy != "time" ||
		eg.Target != "gateway.internal:45382" || eg.StartMs != 415 || eg.DurationMs != 70 || eg.Agent.Name != "bot" || eg.Attrs["http.path"] != "/mcp/tools/" {
		t.Fatalf("egress %+v", eg)
	}
	if mcp.Kind != "mcp" || mcp.Target != "tools / echo" || mcp.ParentID != eg.ID || mcp.Orphan || !mcp.Matched || mcp.Agent.Name != "bot" ||
		mcp.AgentBy != "sandbox identity" || mcp.Depth != eg.Depth+1 || mcp.Attrs["identity"] != "sandbox 4728ed09" {
		t.Fatalf("mcp %+v", mcp)
	}
	if up.Kind != "gateway" || up.ParentID != mcp.ID || up.Target != "tools" {
		t.Fatalf("upstream %+v", up)
	}

	// Denials: the gateway's refusal and the egress one with no trace id.
	no := wtByID(t, w, "1000000000000006")
	if no.Kind != "denial" || no.Of != "llm" || no.Status != "denied" || no.Reason != "RateLimit" || no.Policy == "" || no.HTTPStatus != 429 || no.ParentID != "2000000000000005" {
		t.Fatalf("denial %+v", no)
	}
	var blocked *WTSpan
	for i, s := range w.Spans {
		if s.Kind == "denial" && s.Of == "egress" {
			blocked = &w.Spans[i]
		}
		if s.Target == "elsewhere" {
			t.Fatal("an egress record of another trace was attached")
		}
		if i > 0 && s.Depth > w.Spans[i-1].Depth+1 {
			t.Fatalf("depth jumps at %s", s.ID)
		}
	}
	if blocked == nil || blocked.JoinedBy != "sandbox session and time" || blocked.Target != "1.1.1.1" || blocked.ParentID != "2000000000000004" || blocked.Status != "denied" {
		t.Fatalf("blocked egress %+v", blocked)
	}
	if life := wtByID(t, w, "4000000000000001"); life.Name != "sandbox resumed" || life.Kind != "other" || life.Agent.Name != "bot" {
		t.Fatalf("lifecycle %+v", life)
	}
	if w.Counts["denial"] != 2 || w.Counts["llm"] != 3 || w.Counts["mcp"] != 1 || w.Counts["egress"] != 1 {
		t.Fatalf("counts %v", w.Counts)
	}
	missing := strings.Join(w.Missing, "\n")
	for _, want := range []string{"placed by time", "1 egress record carries no trace id"} {
		if !strings.Contains(missing, want) {
			t.Errorf("missing does not say %q:\n%s", want, missing)
		}
	}
	// Both model calls have a gateway record, the second a refusal.
	if strings.Contains(missing, "model calls") {
		t.Errorf("a model call was reported as unseen:\n%s", missing)
	}
	// Nothing private leaves: the whole subject, query strings, and no dashes in prose.
	b, _ := json.Marshal(w)
	for _, bad := range []string{wtPerson, "hunter2", "session=secret", "—"} {
		if strings.Contains(string(b), bad) {
			t.Errorf("leaked %q", bad)
		}
	}
}

// A run started from kagent's own UI never passes the gateway: the router's
// record is the root and user.id on the agent's span names the caller.
func TestWholeTraceRunWithoutGateway(t *testing.T) {
	in := wtInput{TraceID: wtTrace, Names: map[string]string{wtPerson: "alex"},
		Rows: []map[string]string{
			wtAgentRow("2000000000000001", "eeeeeeeeeeeeeeee", "bot", "a2a.request", 50, 900),
			wtAgentRow("2000000000000002", "2000000000000001", "bot", "invoke_agent bot", 60, 880),
			wtAgentRow("2000000000000003", "2000000000000002", "bot", "generate_content gpt", 70, 100, "gen_ai.operation.name", "generate_content"),
		},
		Requests: []map[string]string{row("ts", stamp(wtAt.Add(time.Second)), "ActorName", wtSession, "Atespace", "orchard", "TotalDuration", "0.99", "SpanId", "5000000000000001")},
	}
	w := assembleWholeTrace(in)
	if w.RootID != "5000000000000001" || w.Spans[1].ID != "2000000000000001" || w.Spans[1].ParentID != w.RootID || w.Spans[1].PlacedBy != "time" {
		t.Fatalf("tree %+v", w.Spans)
	}
	if !strings.Contains(strings.Join(w.Missing, " "), "1 of 1 model calls made by the agent has no gateway record") {
		t.Fatalf("missing %v", w.Missing)
	}
	who := w.Initiator
	if who.Kind != "user" || who.Name != "alex" || who.SpanID != "2000000000000001" || !strings.Contains(who.Source, "user.id on the agent's a2a.request span") ||
		!strings.Contains(who.Source, "another gateway record") || !strings.Contains(who.Detail, "without passing agentgateway") {
		t.Fatalf("initiator %+v", who)
	}
	// With no record of a name, the subject is all there is, and it says so.
	in.Names = nil
	who = assembleWholeTrace(in).Initiator
	if who.Name != "OIDC client (c4117ce7)" || !strings.Contains(strings.Join(who.NotRecorded, " "), "No username or email claim") {
		t.Fatalf("initiator %+v", who)
	}
}

func TestWholeTraceSandboxActor(t *testing.T) {
	in := wtInput{TraceID: wtTrace,
		Rows: []map[string]string{wtGateway("1000000000000001", "", "tools/list", 0, 5, "protocol", "mcp", "route", "default/mcp-tools", "jwt.sub", wtActor, "agentgateway.user", wtActor)},
		Place: func(s string) (string, string) {
			if s == wtSession {
				return "bot", "orchard"
			}
			return "", ""
		}}
	w := assembleWholeTrace(in)
	who := w.Initiator
	if who.Kind != "agent" || who.Name != "bot" || who.Subject != wtActor || who.Source != "jwt.sub on the gateway's MCP span" ||
		!strings.Contains(who.Detail, "not a person") || len(who.NotRecorded) == 0 {
		t.Fatalf("initiator %+v", who)
	}
	if s := w.Spans[0]; s.Agent == nil || *s.Agent != (WTAgent{"bot", "orchard"}) || s.AgentBy != "sandbox identity" || s.Orphan {
		t.Fatalf("span %+v", s)
	}
	// A sandbox no lifecycle record places is named as a sandbox.
	in.Place = nil
	if who := assembleWholeTrace(in).Initiator; who.Kind != "agent" || who.Name != "sandbox 4728ed09" {
		t.Fatalf("initiator %+v", who)
	}
}

func TestWholeTraceAPIKey(t *testing.T) {
	w := assembleWholeTrace(wtInput{TraceID: wtTrace, Rows: []map[string]string{
		wtGateway("1000000000000001", "", "POST /v1/messages", 0, 800, "protocol", "llm", "route", "internal/llm:request", "agentgateway.keyName", "mac-mini",
			"gen_ai.request.model", "claude", "gen_ai.usage.input_tokens", "7", "gen_ai.usage.output_tokens", "9"),
		wtGateway("1000000000000002", "1000000000000001", "POST api.example:443", 2, 790, "SpanKind", "Client", "http.host", "api.example", "server.port", "443"),
	}})
	who := w.Initiator
	if who.Kind != "apiKey" || who.Name != "mac-mini" || who.Subject != "" || who.Source != "agentgateway.keyName on the gateway's LLM span" || len(who.NotRecorded) != 2 {
		t.Fatalf("initiator %+v", who)
	}
	if len(w.Agents) != 0 || w.Spans[0].Agent != nil || w.Spans[1].Target != "api.example:443" || w.Spans[1].Depth != 1 || w.Outcome != "ok" {
		t.Fatalf("spans %+v", w.Spans)
	}
	if !strings.Contains(strings.Join(w.Missing, " "), "No agent span shares this trace id") {
		t.Fatalf("missing %v", w.Missing)
	}
	// A refused key has no name to record.
	w = assembleWholeTrace(wtInput{TraceID: wtTrace, Rows: []map[string]string{
		wtGateway("1000000000000001", "", "POST /v1/messages", 0, 1, "protocol", "http", "route", "internal/llm:request", "reason", "APIKeyAuth", "http.response.status_code", "401")}})
	if who := w.Initiator; who.Kind != "apiKey" || who.Name != "unrecognised key" || w.Spans[0].Kind != "denial" || w.Spans[0].Of != "llm" {
		t.Fatalf("initiator %+v span %+v", who, w.Spans[0])
	}
	// No credential at all.
	w = assembleWholeTrace(wtInput{TraceID: wtTrace, Rows: []map[string]string{wtGateway("1000000000000001", "", "GET /healthz", 0, 1, "protocol", "http")}})
	if who := w.Initiator; who.Kind != "unknown" || len(who.NotRecorded) == 0 {
		t.Fatalf("initiator %+v", who)
	}
}

// One agent calling another through the gateway, all under one trace id.
func TestWholeTraceA2AHop(t *testing.T) {
	other := "0aaaaaaa-0000-7000-8000-00000000000b"
	w := assembleWholeTrace(wtInput{TraceID: wtTrace, Rows: []map[string]string{
		wtAgentRow("2000000000000001", "", "bot", "a2a.request", 0, 1000),
		wtAgentRow("2000000000000002", "2000000000000001", "bot", "execute_tool ask_helper", 100, 500, "gen_ai.operation.name", "execute_tool", "gen_ai.tool.name", "ask_helper"),
		wtGateway("1000000000000001", "dddddddddddddddd", "POST /agents//*", 110, 480, "protocol", "a2a", "route", "default/tasks-a2a", "jwt.sub", wtActor,
			"url.path", "/agents/orchard/helper/", "a2a.context.id", other),
		wtGateway("1000000000000002", "1000000000000001", "POST worker:32561", 112, 476, "SpanKind", "Client", "http.host", "worker"),
		wtAgentRow("2000000000000003", "cccccccccccccccc", "helper", "a2a.request", 150, 400, "gen_ai.conversation.id", other),
		wtAgentRow("2000000000000004", "2000000000000003", "helper", "invoke_agent helper", 160, 380, "gen_ai.conversation.id", other),
	}})
	want := []struct {
		id, parent, kind string
		depth            int
	}{
		{"2000000000000001", "", "a2a", 0}, {"2000000000000002", "2000000000000001", "tool", 1}, {"1000000000000001", "2000000000000002", "a2a", 2},
		{"1000000000000002", "1000000000000001", "gateway", 3}, {"2000000000000003", "1000000000000002", "a2a", 4}, {"2000000000000004", "2000000000000003", "agent", 5},
	}
	for i, x := range want {
		if s := w.Spans[i]; s.ID != x.id || s.ParentID != x.parent || s.Kind != x.kind || s.Depth != x.depth {
			t.Fatalf("span %d: %+v", i, s)
		}
	}
	hop := w.Spans[2]
	if hop.Target != "orchard/helper" || hop.Agent.Name != "bot" || hop.AgentBy != "sandbox identity" || hop.PlacedBy != "time" || w.Spans[4].Agent.Name != "helper" {
		t.Fatalf("hop %+v", hop)
	}
	if len(w.Agents) != 2 || len(w.Sessions) != 2 || w.Initiator.Kind != "user" {
		t.Fatalf("agents %v sessions %v initiator %+v", w.Agents, w.Sessions, w.Initiator)
	}
}

func TestWholeTraceOrphanGoesUnderTheRoot(t *testing.T) {
	w := assembleWholeTrace(wtInput{TraceID: wtTrace, Rows: []map[string]string{
		wtAgentRow("2000000000000001", "", "bot", "a2a.request", 0, 100),
		wtAgentRow("2000000000000002", "2000000000000001", "bot", "invoke_agent bot", 10, 80),
		// Starts after everything else has ended, and names a parent nobody exported.
		wtGateway("1000000000000001", "dddddddddddddddd", "tools/call", 500, 20, "protocol", "mcp", "route", "default/mcp-tools", "gen_ai.tool.name", "late"),
		// A loop in the recorded parents must not lose its spans.
		wtAgentRow("2000000000000008", "2000000000000009", "bot", "execute_tool x", 700, 5),
		wtAgentRow("2000000000000009", "2000000000000008", "bot", "execute_tool y", 701, 2),
	}})
	if len(w.Spans) != 5 || w.Spans[0].Orphan {
		t.Fatalf("spans %+v", w.Spans)
	}
	late := wtByID(t, w, "1000000000000001")
	if !late.Orphan || late.PlacedBy != "root" || late.ParentID != w.RootID || late.RecordedParentID != "dddddddddddddddd" || late.Depth != 1 {
		t.Fatalf("orphan %+v", late)
	}
	if !strings.Contains(strings.Join(w.Missing, " "), "directly under the root") {
		t.Fatalf("missing %v", w.Missing)
	}
}

// The sandbox opens its MCP stream without trace context, so the gateway gives
// that request a trace id of its own.
func TestWholeTraceJoinsABrokenTrace(t *testing.T) {
	in := wtUserRun()
	stray, later := "bbbb0000bbbb0000bbbb0000bbbb0000", "cccc0000cccc0000cccc0000cccc0000"
	in.Related = []map[string]string{
		wtGateway("6000000000000001", "", "GET /mcp/tools/*", 300, 4, "TraceId", stray, "protocol", "mcp", "route", "default/mcp-tools", "jwt.sub", wtActor,
			"reason", "MCP", "http.response.status_code", "405", "StatusCode", "Error"),
		wtGateway("6000000000000002", "6000000000000001", "GET tools", 301, 2, "TraceId", stray, "SpanKind", "Client", "mcp.target", "tools"),
		wtAgentRow("7000000000000001", "", "bot", "a2a.request", 950, 300, "TraceId", later),
		// Nothing ties this one to the trace.
		wtGateway("8000000000000001", "", "POST /v1/messages", 300, 4, "TraceId", "dddd0000dddd0000dddd0000dddd0000", "protocol", "llm", "agentgateway.keyName", "mac-mini"),
	}
	in.Notes = []string{"Egress records could not be read from Loki (unreachable), so the egress hops are missing from this view."}
	w := assembleWholeTrace(in)
	if len(w.Joins) != 2 {
		t.Fatalf("joins %+v", w.Joins)
	}
	j := w.Joins[0]
	if j.TraceID != stray || j.JoinedBy != "sandbox session and time" || j.SpanCount != 2 || j.StartMs != 300 || j.DurationMs != 4 ||
		j.Spans[0].Status != "error" || j.Spans[1].Depth != 1 || j.Spans[0].Agent.Name != "bot" || !strings.Contains(j.Detail, "without trace context") {
		t.Fatalf("join %+v", j)
	}
	if k := w.Joins[1]; k.TraceID != later || k.JoinedBy != "kagent session id and time" || !strings.Contains(k.Detail, "Another agent run") {
		t.Fatalf("join %+v", k)
	}
	for _, s := range w.Spans {
		if s.ID == "6000000000000001" {
			t.Fatal("a span of another trace is in the main tree")
		}
	}
	missing := strings.Join(w.Missing, "\n")
	for _, want := range []string{"could not be read from Loki", "Trace bbbb0000 is part of the same sandbox's work"} {
		if !strings.Contains(missing, want) {
			t.Errorf("missing does not say %q:\n%s", want, missing)
		}
	}
}

// ---- the endpoint ----

func wtClickHouse(t *testing.T, in wtInput, spans map[string]string) *ClickHouse {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		sql, id := q.Get("query"), q.Get("param_id")
		enc := json.NewEncoder(w)
		send := func(rows []map[string]string) {
			for _, x := range rows {
				_ = enc.Encode(x)
			}
		}
		switch {
		case strings.Contains(sql, "SELECT TraceId FROM otel_traces_json WHERE SpanId={id:String}"):
			if tr := spans[id]; tr != "" {
				_ = enc.Encode(row("TraceId", tr))
			}
		case strings.Contains(sql, "min(Timestamp)"):
			if strings.Contains(sql, "FROM otel_traces_json ") && id == in.TraceID {
				_ = enc.Encode(row("lo", stamp(wtAt), "hi", stamp(wtAt.Add(time.Second)), "n", strconv.Itoa(len(in.Rows))))
			}
		case strings.Contains(sql, "SELECT DISTINCT TraceId"):
			seen := map[string]bool{}
			for _, x := range in.Related {
				if !seen[x["TraceId"]] && strings.Contains(q.Get("param_subs"), "'"+wtActor+"'") {
					seen[x["TraceId"]] = true
					_ = enc.Encode(row("TraceId", x["TraceId"]))
				}
			}
		case strings.Contains(sql, "FROM otel_traces_json WHERE TraceId IN {ids:Array(String)}"):
			if strings.Contains(q.Get("param_ids"), "'"+in.TraceID+"'") {
				send(in.Rows)
			} else {
				send(in.Related)
			}
		case strings.Contains(sql, "FROM substrate_actor_lifecycle WHERE TraceId"):
			send(in.Lifecycle)
		case strings.Contains(sql, "agentgateway.user`) AS name"):
			if id == wtPerson {
				_ = enc.Encode(row("name", "alex@sample-realm.local"))
			}
		}
	}))
	t.Cleanup(srv.Close)
	dir := t.TempDir()
	for k, v := range map[string]string{"username": "u", "password": "p"} {
		if err := os.WriteFile(filepath.Join(dir, k), []byte(v), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return &ClickHouse{URL: srv.URL, AuthDir: dir}
}

func wtLoki(t *testing.T, lines ...string) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		values := [][2]string{}
		if strings.Contains(r.URL.Query().Get("query"), "atenet-egress") && strings.Contains(r.URL.Query().Get("query"), wtSession) {
			for _, l := range lines {
				values = append(values, [2]string{"1", l})
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"result": []any{map[string]any{"values": values}}}})
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func TestWholeTraceEndpoint(t *testing.T) {
	in := wtUserRun()
	in.Related = []map[string]string{wtGateway("6000000000000001", "", "GET /mcp/tools/*", 300, 4, "TraceId", "bbbb0000bbbb0000bbbb0000bbbb0000",
		"protocol", "mcp", "route", "default/mcp-tools", "jwt.sub", wtActor)}
	b := testBuilder(t)
	b.CH = wtClickHouse(t, in, map[string]string{"1000000000000004": wtTrace})
	line := wtAt.Add(485*time.Millisecond).Format(time.RFC3339Nano) + "\tinfo\trequest request.id=1 http.method=POST http.host=gateway.internal " +
		"http.path=/mcp/tools/ http.status=200 trace.id=" + wtTrace + " span.id=3000000000000001 ate.actor.name=" + wtSession + " ate.atespace=orchard duration=70ms"
	serve := func(b *Builder) func(string, any) int {
		h := (&Server{Builder: b, Static: fstest.MapFS{}, History: &History{CH: b.CH, LokiURL: wtLoki(t, line)}}).Handler()
		return func(path string, v any) int {
			w := httptest.NewRecorder()
			h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
			if err := json.Unmarshal(w.Body.Bytes(), v); err != nil {
				t.Fatalf("%s: %v %s", path, err, w.Body)
			}
			return w.Code
		}
	}
	get := serve(b)

	// A span id finds its trace and is marked in it.
	var w WholeTrace
	if code := get("/api/wholetrace?span=1000000000000004", &w); code != 200 || w.TraceID != wtTrace || w.MatchedSpanID != "1000000000000004" {
		t.Fatalf("%d %+v", code, w)
	}
	mcp, eg := wtByID(t, &w, "1000000000000004"), wtByID(t, &w, "3000000000000001")
	if !mcp.Matched || mcp.ParentID != eg.ID || eg.Source != "loki" || eg.ParentID != "2000000000000004" || mcp.Agent.Name != "bot" {
		t.Fatalf("mcp %+v egress %+v", mcp, eg)
	}
	if w.Initiator.Name != "alex@sample-realm.local" || len(w.Joins) != 1 || w.Joins[0].JoinedBy != "sandbox session and time" {
		t.Fatalf("initiator %+v joins %+v", w.Initiator, w.Joins)
	}
	var byTrace WholeTrace
	if code := get("/api/wholetrace?trace="+wtTrace, &byTrace); code != 200 || byTrace.SpanCount != w.SpanCount || byTrace.MatchedSpanID != "" {
		t.Fatalf("%d %+v", code, byTrace)
	}

	var e struct{ Error string }
	for path, want := range map[string]int{
		"/api/wholetrace":                                      400,
		"/api/wholetrace?trace=zz":                             400,
		"/api/wholetrace?trace=" + wtTrace + "';DROP":          400,
		"/api/wholetrace?span=123":                             400,
		"/api/wholetrace?session=../x&at=2026-01-01T00:00:00Z": 400,
		"/api/wholetrace?session=" + wtSession:                 400,
		"/api/wholetrace?span=9999999999999999":                404,
		"/api/wholetrace?trace=" + strings.Repeat("9", 32):     404,
		// The span is real but belongs to another trace than the one named.
		"/api/wholetrace?span=1000000000000004&trace=" + strings.Repeat("9", 32): 404,
	} {
		e.Error = ""
		if code := get(path, &e); code != want || e.Error == "" {
			t.Errorf("%s: %d %q", path, code, e.Error)
		}
		if want == 404 && strings.Contains(path, "9999") && !strings.Contains(path, "&trace=") && !strings.Contains(e.Error, "keeps traces for 7 days") {
			t.Errorf("%s: retention is not mentioned: %q", path, e.Error)
		}
	}

	// Outside the watched namespaces the trace is withheld, id and all.
	hidden := scoped(t, "team-b")
	hidden.CH = b.CH
	if code := serve(hidden)("/api/wholetrace?span=1000000000000004", &e); code != 404 || strings.Contains(e.Error, wtTrace) || !strings.Contains(e.Error, "watched namespaces") {
		t.Fatalf("%d %q", code, e.Error)
	}
	inside := scoped(t, "orchard")
	inside.CH = b.CH
	if code := serve(inside)("/api/wholetrace?trace="+wtTrace, &w); code != 200 {
		t.Fatalf("a trace inside the scope was hidden: %d", code)
	}
	// Without ClickHouse there is nothing to read.
	none := testBuilder(t)
	if code := serve(none)("/api/wholetrace?trace="+wtTrace, &e); code != 503 {
		t.Fatalf("%d %q", code, e.Error)
	}
}

func TestEventSpanID(t *testing.T) {
	for id, want := range map[string]string{"span:1000000000000004": "1000000000000004", "router:1000000000000004": "1000000000000004",
		"egress:1000000000000004": "", "atelet:resumed:session-a:2026": "", "span:zz": ""} {
		if got := eventSpanID(id); got != want {
			t.Errorf("%s: %q", id, got)
		}
	}
}
