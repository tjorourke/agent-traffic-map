package main

// The last thirty days per agent and per MCP server: what each agent last did,
// when it ran and was suspended, and which agents called which server. It reads
// the same ClickHouse tables and Loki egress and credential streams as replay.
// The gateway access log is left out: ClickHouse holds the gateway's spans, and
// the log is mostly discovery chatter that would push real calls out.

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	activityTTL     = time.Minute
	activityActions = 40
	// Gateway traces are kept for seven days; agent spans and the actor
	// lifecycle are kept longer.
	activityWindow = 30 * 24 * time.Hour
)

// Model and tool calls whose trace has expired are still in genai_spans.
var olderQuery = "SELECT " + tsColumn + ", TraceId, SpanId, toString(SpanName) AS SpanName, toString(ServiceName) AS ServiceName, " +
	"toString(StatusCode) AS StatusCode, toString(Duration) AS Duration, toString(Operation) AS Operation, toString(AgentName) AS AgentName, " +
	"toString(Model) AS Model, toString(ToolName) AS ToolName, ConversationId, UserId, toString(ErrorType) AS ErrorType, " +
	"toString(InputTokens) AS InputTokens, toString(OutputTokens) AS OutputTokens FROM genai_spans " +
	"WHERE Operation IN ('generate_content','chat','execute_tool') AND " + notExternalGateway + " AND " + window("Timestamp") + " ORDER BY Timestamp DESC LIMIT 20000"

// olderCalls turns the agent spans that no trace holds any more into events.
// Their trace ID is dropped: there is nothing left to replay.
func olderCalls(rows []map[string]string, held []Span) []Event {
	seen := map[string]bool{}
	for _, s := range held {
		if s.Table != "otel_logs_json" {
			seen[s.SpanID] = true
		}
	}
	out := []Event{}
	for _, r := range rows {
		if seen[r["SpanId"]] {
			continue
		}
		seen[r["SpanId"]] = true
		e := runtimeEvent(r, r, nanos(r["ts"]), time.Duration(atoi(r["Duration"])))
		e.TraceID = ""
		out = append(out, e)
	}
	return out
}

// Action is one recorded thing an agent did, or had done to it.
type Action struct {
	Ts      time.Time `json:"ts"`
	Kind    string    `json:"kind"` // llm | mcp | a2a | called | egress | cred
	Target  string    `json:"target"`
	Tool    string    `json:"tool,omitempty"`
	Model   string    `json:"model,omitempty"`
	Tokens  int64     `json:"tokens,omitempty"`
	Verdict string    `json:"verdict"`
	Detail  string    `json:"detail,omitempty"`
	Bypass  string    `json:"bypass,omitempty"`
	TraceID string    `json:"traceId,omitempty"`
}

type AgentActivity struct {
	Namespace     string     `json:"namespace,omitempty"`
	Actions       []Action   `json:"actions"` // newest first
	Total         int        `json:"total"`
	Discovery     int        `json:"discovery"`     // tools/list and keepalives, not listed
	GatewayEgress int        `json:"gatewayEgress"` // sandbox connections to the gateway or kagent
	LastRun       *time.Time `json:"lastRun,omitempty"`
	LastSuspended *time.Time `json:"lastSuspended,omitempty"`
	TraceID       string     `json:"traceId,omitempty"` // the newest trace worth replaying
	TraceAt       *time.Time `json:"traceAt,omitempty"`
}

type ToolCount struct {
	Name string `json:"name"`
	N    int    `json:"n"`
}

// MCPUse is what one agent did with one MCP server.
type MCPUse struct {
	Agent     string      `json:"agent"`
	Namespace string      `json:"namespace,omitempty"`
	Calls     int         `json:"calls"` // tool calls
	Tools     []ToolCount `json:"tools"`
	Allowed   int         `json:"allowed"`
	Denied    int         `json:"denied"`
	Errors    int         `json:"errors"`
	Listed    int         `json:"listed"` // discovery requests, which run no tool
	Last      time.Time   `json:"last"`
}

type ActivityReport struct {
	From     time.Time                 `json:"from"`
	To       time.Time                 `json:"to"`
	Agents   map[string]*AgentActivity `json:"agents"`
	Servers  map[string][]*MCPUse      `json:"servers"`
	Coverage []Coverage                `json:"coverage"`
	Bypass   BypassReport              `json:"bypass"`
}

type cachedActivity struct {
	sync.Mutex
	at         time.Time
	report     *ActivityReport
	refreshing bool
}

var ()

// agentInfo is what Kubernetes says about an agent: where it lives and which
// MCP server each of its tools belongs to.
type agentInfo struct {
	namespace string
	tools     map[string]string // tool name -> route name (mcp-<server>)
}

func (b *Builder) agentInfo() map[string]agentInfo {
	out := map[string]agentInfo{}
	templates := map[string]map[string]any{}
	for _, o := range b.Lister.List("agenttemplates") {
		templates[o.GetNamespace()+"/"+o.GetName()] = o.Object
	}
	routes := map[string]string{} // RemoteMCPServer -> the gateway route it is served by
	for _, o := range b.Lister.List("mcpservers") {
		if id, via := serverID(o.GetName(), str(o.Object, "spec", "url")); via {
			routes[o.GetNamespace()+"/"+o.GetName()] = id
		}
	}
	for _, o := range b.Lister.List("agents") {
		if !b.Scope.Has(o.GetNamespace()) {
			continue
		}
		info := agentInfo{namespace: o.GetNamespace(), tools: map[string]string{}}
		spec, _ := o.Object["spec"].(map[string]any)
		tmpl, _ := spec["template"].(map[string]any)
		inline, _ := tmpl["inline"].(map[string]any)
		if inline == nil {
			if t := templates[o.GetNamespace()+"/"+str(o.Object, "spec", "template", "ref", "name")]; t != nil {
				inline, _ = t["spec"].(map[string]any)
			}
		}
		for _, t := range items(inline, "tools") {
			mcp, _ := t["mcp"].(map[string]any)
			server, _ := mcp["server"].(map[string]any)
			name, _ := server["name"].(string)
			names, _ := mcp["tools"].([]any)
			for _, n := range names {
				if tool, ok := n.(string); ok && name != "" {
					info.tools[tool] = orDefault(routes[o.GetNamespace()+"/"+name], "mcp-"+name)
				}
			}
		}
		out[o.GetName()] = info
	}
	return out
}

// activityFrom folds a window's events. events are oldest first.
func activityFrom(events []Event, info map[string]agentInfo) (map[string]*AgentActivity, map[string][]*MCPUse) {
	agents := map[string]*AgentActivity{}
	// Names that are certainly agents: known to Kubernetes, placed in a sandbox,
	// or named by a runtime span. People and API clients are not.
	isAgent := map[string]bool{}
	for name := range info {
		isAgent[name] = true
	}
	for _, e := range events {
		if e.Agent != "" && (e.FlowType == FlowSubstrate || e.Source == "clickhouse" && strings.HasPrefix(e.Hop, "runtime>")) && e.Agent != "API client" {
			isAgent[e.Agent] = true
		}
	}
	get := func(name string) *AgentActivity {
		a := agents[name]
		if a == nil {
			a = &AgentActivity{Namespace: info[name].namespace, Actions: []Action{}}
			agents[name] = a
		}
		return a
	}
	// Which server a tool was seen on at the gateway, for agents no longer declared.
	seenOn := map[string]string{}
	for _, e := range events {
		if e.FlowType == FlowMCP && e.Tool != "" && strings.HasPrefix(e.Hop, "agent>gateway") {
			seenOn[e.Tool] = e.Target
		}
	}
	uses := map[string]map[string]*MCPUse{}
	tools := map[*MCPUse]map[string]int{}
	worth := map[string]bool{} // agents whose chosen trace holds a model or tool call
	later := func(p **time.Time, t time.Time) {
		if *p == nil || t.After(**p) {
			v := t
			*p = &v
		}
	}
	for _, e := range events {
		egress := strings.HasPrefix(e.Hop, "sandbox>egress")
		// A call to an agent over A2A belongs to the callee too.
		if e.FlowType == FlowA2A && strings.HasPrefix(e.Hop, "agent>gateway") && isAgent[e.Target] && e.Target != e.Actor {
			a := get(e.Target)
			a.Actions = append(a.Actions, Action{Ts: e.Ts, Kind: "called", Target: e.Actor, Verdict: e.Verdict, Detail: e.Detail, TraceID: e.TraceID})
			later(&a.LastRun, e.Ts)
			if e.TraceID != "" && !worth[e.Target] {
				a.TraceID, a.TraceAt = e.TraceID, &e.Ts
			}
		}
		if !isAgent[e.Actor] {
			continue
		}
		a := get(e.Actor)
		if a.Namespace == "" {
			a.Namespace = e.Atespace
		}
		if e.FlowType == FlowSubstrate {
			switch e.Detail {
			case "sandbox resumed":
				later(&a.LastRun, e.Ts)
			case "sandbox suspended":
				later(&a.LastSuspended, e.Ts)
			}
			continue
		}
		if e.Hop == "runtime>run" {
			later(&a.LastRun, e.Ts)
			continue
		}
		later(&a.LastRun, e.Ts)

		server, tool := "", e.Tool
		if e.FlowType == FlowMCP && !egress {
			switch {
			case strings.HasPrefix(e.Hop, "agent>gateway") || strings.HasPrefix(e.Target, "mcp-"):
				server = e.Target
			case e.Hop == "runtime>tool":
				server = orDefault(info[e.Actor].tools[tool], seenOn[tool])
			}
		}
		// Tool lists, session streams and keepalives run no tool.
		discovery := e.FlowType == FlowMCP && e.Verdict == VerdictAllow && tool == "" && !strings.HasPrefix(e.Detail, "tools/call")
		if server != "" {
			if uses[server] == nil {
				uses[server] = map[string]*MCPUse{}
			}
			u := uses[server][e.Actor]
			if u == nil {
				u = &MCPUse{Agent: e.Actor, Namespace: info[e.Actor].namespace, Tools: []ToolCount{}}
				uses[server][e.Actor] = u
				tools[u] = map[string]int{}
			}
			if u.Namespace == "" {
				u.Namespace = a.Namespace
			}
			u.Last = e.Ts
			switch {
			case discovery:
				u.Listed++
			default:
				if tool != "" || strings.HasPrefix(e.Detail, "tools/call") {
					u.Calls++
					if tool != "" {
						tools[u][tool]++
					}
				}
				switch e.Verdict {
				case VerdictBlock:
					u.Denied++
				case VerdictError:
					u.Errors++
				default:
					u.Allowed++
				}
			}
		}

		switch {
		case discovery:
			a.Discovery++
			continue
		case egress && e.Bypass == "" && e.Verdict != VerdictBlock && e.FlowType != FlowCred && (isGateway(e.Target) || isGateway(e.Endpoint) || currentRegistry().internal[bareHost(e.Target)]):
			a.GatewayEgress++
			continue
		}
		kind := e.FlowType
		switch {
		case e.FlowType == FlowCred:
			kind = "cred"
		case egress:
			kind = "egress"
		case e.FlowType == FlowMCP && e.Hop == "runtime>tool" && server == "":
			kind = "tool" // a tool built into the agent, not an MCP server
		}
		if kind == FlowSubstrate || kind == FlowA2A && e.Target == e.Actor {
			continue
		}
		target := e.Target
		if server != "" {
			target = server
		}
		a.Actions = append(a.Actions, Action{Ts: e.Ts, Kind: kind, Target: target, Tool: tool, Model: e.Model, Tokens: e.Tokens,
			Verdict: e.Verdict, Detail: e.Detail, Bypass: e.Bypass, TraceID: e.TraceID})
		if real := kind == FlowLLM || tool != ""; e.TraceID != "" && (real || !worth[e.Actor]) {
			worth[e.Actor] = worth[e.Actor] || real
			t := e.Ts
			a.TraceID, a.TraceAt = e.TraceID, &t
		}
	}
	for _, a := range agents {
		sort.SliceStable(a.Actions, func(i, j int) bool { return a.Actions[i].Ts.After(a.Actions[j].Ts) })
		a.Total = len(a.Actions)
		a.Actions = a.Actions[:min(len(a.Actions), activityActions)]
	}
	servers := map[string][]*MCPUse{}
	for server, by := range uses {
		list := []*MCPUse{}
		for _, u := range by {
			for name, n := range tools[u] {
				u.Tools = append(u.Tools, ToolCount{name, n})
			}
			slices.SortFunc(u.Tools, func(a, b ToolCount) int {
				if a.N != b.N {
					return b.N - a.N
				}
				return strings.Compare(a.Name, b.Name)
			})
			list = append(list, u)
		}
		sort.Slice(list, func(i, j int) bool {
			if list[i].Calls != list[j].Calls {
				return list[i].Calls > list[j].Calls
			}
			return list[i].Agent < list[j].Agent
		})
		servers[server] = list
	}
	return agents, servers
}

// activityReport reuses a report for a minute. After that the old one is still
// answered at once while a new one is built.
func (s *Server) activityReport(ctx context.Context) (*ActivityReport, error) {
	if s.History == nil {
		return nil, errNotConfigured
	}
	c := &s.History.activity
	c.Lock()
	defer c.Unlock()
	if c.report == nil {
		r, err := s.buildActivity(ctx)
		if err != nil {
			return nil, err
		}
		c.report, c.at = r, time.Now()
	} else if time.Since(c.at) >= activityTTL && !c.refreshing {
		c.refreshing = true
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), activityTTL)
			defer cancel()
			r, err := s.buildActivity(ctx)
			c.Lock()
			defer c.Unlock()
			if c.refreshing = false; err == nil {
				c.report, c.at = r, time.Now()
			}
		}()
	}
	return c.report, nil
}

func (s *Server) buildActivity(ctx context.Context) (*ActivityReport, error) {
	to := time.Now().UTC()
	from := to.Add(-activityWindow)
	data, err := s.History.loadWithout(ctx, from, to, "proxy")
	if err != nil {
		return nil, err
	}
	params := map[string]string{"from": strconv.FormatInt(from.UnixNano(), 10), "to": strconv.FormatInt(to.UnixNano(), 10)}
	rows, err := s.History.CH.query(ctx, olderQuery, params)
	if err != nil {
		return nil, err
	}
	v := s.Builder.visibility()
	events := append(data.Events, olderCalls(rows, data.Spans)...)
	sort.SliceStable(events, func(i, j int) bool { return events[i].Ts.Before(events[j].Ts) })
	if !v.scope.All() {
		events = v.Events(events)
	}
	r := &ActivityReport{From: from, To: to, Coverage: data.Cover}
	info := s.Builder.agentInfo()
	buildPolicies(s.Builder.Lister).annotate(events)
	r.Agents, r.Servers = activityFrom(events, info)
	r.Bypass = s.bypassReport(ctx, events, data.Cover, params, info, v)
	return r, nil
}

func (s *Server) activity(w http.ResponseWriter, r *http.Request) {
	report, err := s.activityReport(r.Context())
	if err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, errNotConfigured) {
			status = http.StatusServiceUnavailable
		}
		fail(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, report)
}
