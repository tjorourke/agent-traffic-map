package main

// Real traffic on demand, and questions answered from the traces. Both sign in to
// Keycloak here, on the server, for a short-lived token. The token and the login
// are never logged, returned or sent to the browser. Every demo call reads: MCP
// list and time tools, two calls the gateway is expected to refuse, and one
// question to an agent that has no tools.

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

type demoConfig struct {
	tokenURL, clientID, clientSecret, user, password, gateway, mcp, analyst string
}

func demoSettings() (demoConfig, bool) {
	c := demoConfig{
		tokenURL: os.Getenv("DEMO_TOKEN_URL"), clientID: os.Getenv("DEMO_CLIENT_ID"), clientSecret: os.Getenv("DEMO_CLIENT_SECRET"),
		user: os.Getenv("DEMO_USERNAME"), password: os.Getenv("DEMO_PASSWORD"),
		gateway: strings.TrimRight(os.Getenv("DEMO_GATEWAY_URL"), "/"),
		mcp:     strings.TrimRight(os.Getenv("DEMO_MCP_URL"), "/"),
		analyst: os.Getenv("ANALYST_PATH"),
	}
	return c, c.gateway != "" && c.tokenURL != "" && c.clientID != "" && c.user != "" && c.password != ""
}

// Each caller sets its own deadline; the looping sample agent takes over two minutes.
var demoClient = &http.Client{CheckRedirect: followSameHost, Timeout: 6 * time.Minute}

// token is the password grant for the lab's demo user. The error never carries
// Keycloak's body, which can echo the request.
func (c demoConfig) token(ctx context.Context) (string, error) {
	form := url.Values{"grant_type": {"password"}, "client_id": {c.clientID}, "username": {c.user}, "password": {c.password}}
	if c.clientSecret != "" {
		form.Set("client_secret", c.clientSecret)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.tokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", errors.New("bad token URL")
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := demoClient.Do(req)
	if err != nil {
		return "", errors.New("Keycloak unreachable")
	}
	defer res.Body.Close()
	var t struct {
		AccessToken string `json:"access_token"`
	}
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&t) != nil || t.AccessToken == "" {
		return "", fmt.Errorf("Keycloak refused the sign-in (HTTP %d)", res.StatusCode)
	}
	return t.AccessToken, nil
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// call posts JSON with a trace context of our own, so the step can be opened as
// a waterfall afterwards.
func call(ctx context.Context, u, token, trace string, headers map[string]string, body any) (int, http.Header, []byte, error) {
	b, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(b))
	if err != nil {
		return 0, nil, nil, errors.New("bad URL")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Traceparent", "00-"+trace+"-"+randomHex(8)+"-01")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := demoClient.Do(req)
	if err != nil {
		return 0, nil, nil, errors.New("unreachable")
	}
	defer res.Body.Close()
	out, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	return res.StatusCode, res.Header, out, err
}

// rpcResult unwraps a JSON-RPC answer, sent plainly or as one SSE event.
func rpcResult(body []byte) (map[string]any, error) {
	s := strings.TrimSpace(string(body))
	if !strings.HasPrefix(s, "{") {
		for _, line := range strings.Split(s, "\n") {
			if d, ok := strings.CutPrefix(line, "data:"); ok {
				s = strings.TrimSpace(d)
				break
			}
		}
	}
	var r struct {
		Result map[string]any `json:"result"`
		Error  *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal([]byte(s), &r); err != nil {
		return nil, errors.New("unreadable answer")
	}
	if r.Error != nil {
		return nil, errors.New(r.Error.Message)
	}
	return r.Result, nil
}

func (c demoConfig) mcpCall(ctx context.Context, server, token, trace, tool string) (int, error) {
	u := c.mcp + "/mcp/" + server
	code, h, body, err := call(ctx, u, token, trace, nil, map[string]any{"jsonrpc": "2.0", "id": 1, "method": "initialize",
		"params": map[string]any{"protocolVersion": "2025-06-18", "capabilities": map[string]any{}, "clientInfo": map[string]any{"name": "agent-flow-ui-demo", "version": "1"}}})
	if err != nil || code != 200 {
		return code, err
	}
	head := map[string]string{"Mcp-Session-Id": h.Get("Mcp-Session-Id"), "Mcp-Protocol-Version": "2025-06-18"}
	if _, _, _, err = call(ctx, u, token, trace, head, map[string]any{"jsonrpc": "2.0", "method": "notifications/initialized"}); err != nil {
		return 0, err
	}
	code, _, body, err = call(ctx, u, token, trace, head, map[string]any{"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": map[string]any{"name": tool, "arguments": map[string]any{}}})
	if err != nil || code != 200 {
		return code, err
	}
	_, err = rpcResult(body)
	return code, err
}

// a2aText collects the text parts of an agent's answer.
func a2aText(task map[string]any) (text, state string) {
	t := asMap(task["task"])
	if t == nil {
		t = task
	}
	state = str(t, "status", "state")
	var parts []string
	add := func(m map[string]any) {
		list, _ := m["parts"].([]any)
		for _, p := range list {
			if s, _ := asMap(p)["text"].(string); s != "" {
				parts = append(parts, s)
			}
		}
	}
	arts, _ := t["artifacts"].([]any)
	for _, a := range arts {
		add(asMap(a))
	}
	if len(parts) == 0 {
		add(asMap(asMap(t["status"])["message"]))
	}
	if len(parts) == 0 {
		hist, _ := t["history"].([]any)
		for _, m := range hist {
			if str(asMap(m), "role") == "ROLE_AGENT" {
				add(asMap(m))
			}
		}
	}
	return strings.Join(parts, ""), state
}

// askTask sends one A2A message and returns the task's final state and text.
func (c demoConfig) askTask(ctx context.Context, path, token, trace, text string) (code int, state, answer string, err error) {
	code, _, body, err := call(ctx, c.gateway+path, token, trace, map[string]string{"A2A-Version": "1.0"}, map[string]any{"jsonrpc": "2.0", "id": "1", "method": "SendMessage",
		"params": map[string]any{"message": map[string]any{"messageId": "factory-" + randomHex(8), "role": "ROLE_USER", "parts": []any{map[string]any{"text": text}}}}})
	if err != nil || code != 200 {
		return code, "", "", err
	}
	res, err := rpcResult(body)
	if err != nil {
		return code, "", "", err
	}
	answer, state = a2aText(res)
	return code, state, answer, nil
}

func (c demoConfig) askAgent(ctx context.Context, path, token, trace, text string) (int, string, error) {
	code, state, answer, err := c.askTask(ctx, path, token, trace, text)
	if err != nil || code != 200 {
		return code, "", err
	}
	if strings.Contains(state, "FAILED") || strings.Contains(state, "REJECTED") {
		return code, "", errors.New("the agent's task failed: " + cut(answer, 200))
	}
	return code, answer, nil
}

func cut(s string, n int) string {
	if len(s) > n {
		return s[:n] + "…"
	}
	return s
}

type DemoStep struct {
	Name    string `json:"name"`
	Expect  string `json:"expect"` // allowed | denied; in a Good vs Bad run, what should be seen
	State   string `json:"state"`  // waiting | running | ok | failed
	Status  int    `json:"status,omitempty"`
	Note    string `json:"note,omitempty"`
	TraceID string `json:"traceId,omitempty"`
	// Good vs Bad only: the pair the step belongs to, which twin it is and the agent asked.
	Group string `json:"group,omitempty"`
	Twin  string `json:"twin,omitempty"` // good | bad
	Agent string `json:"agent,omitempty"`
}

type DemoRun struct {
	Configured bool       `json:"configured"`
	Running    bool       `json:"running"`
	Mode       string     `json:"mode,omitempty"` // "" for the five steps, goodbad for the sample twins
	StartedAt  *time.Time `json:"startedAt,omitempty"`
	Error      string     `json:"error,omitempty"`
	Steps      []DemoStep `json:"steps"`
	// Analyst is the agent Run demo and Ask call, with the model its ModelConfig names, so a
	// caller (a test, say) can tell what a run would spend before it starts one.
	Analyst      string `json:"analyst,omitempty"`
	AnalystModel string `json:"analystModel,omitempty"`
}

type demoState struct {
	mu   sync.Mutex
	run  DemoRun
	asks time.Time
}

func (d *demoState) snapshot() DemoRun {
	d.mu.Lock()
	defer d.mu.Unlock()
	out := d.run
	out.Steps = append([]DemoStep{}, d.run.Steps...)
	_, out.Configured = demoSettings()
	return out
}

func (s *Server) demoStatus(w http.ResponseWriter, _ *http.Request) {
	out := s.fx.demo.snapshot()
	if s.Builder != nil && s.Builder.Lister != nil {
		out.Analyst, out.AnalystModel = analystModel(s.Builder.Lister, os.Getenv("ANALYST_PATH"))
	}
	writeJSON(w, 200, out)
}

var analystPath = regexp.MustCompile(`/agents/([^/]+)/([^/]+)/?$`)

// analystModel names the agent behind an A2A path (.../agents/<namespace>/<name>/) and the
// model its ModelConfig asks for. Empty when the path or the objects are not there.
func analystModel(l Lister, path string) (agent, model string) {
	m := analystPath.FindStringSubmatch(path)
	if m == nil {
		return "", ""
	}
	agent = m[1] + "/" + m[2]
	templates, models := map[string]map[string]any{}, map[string]string{}
	for _, o := range l.List("agenttemplates") {
		templates[o.GetNamespace()+"/"+o.GetName()] = o.Object
	}
	for _, o := range l.List("modelconfigs") {
		models[o.GetNamespace()+"/"+o.GetName()] = str(o.Object, "spec", "model")
	}
	for _, o := range l.List("agents") {
		if o.GetNamespace() == m[1] && o.GetName() == m[2] {
			return agent, models[m[1]+"/"+modelConfigName(o.Object, templates[m[1]+"/"+str(o.Object, "spec", "template", "ref", "name")])]
		}
	}
	return agent, ""
}

type demoAction struct {
	name, expect string
	do           func(ctx context.Context, c demoConfig, token, trace string) (int, string, error)
}

var demoActions = []demoAction{
	{"MCP tool restricted by policy", "denied", func(ctx context.Context, c demoConfig, token, trace string) (int, string, error) {
		code, err := c.mcpCall(ctx, os.Getenv("DEMO_DENIED_SERVER"), token, trace, os.Getenv("DEMO_DENIED_TOOL"))
		return code, "refused by the tool rule (mcpAuthorization)", err
	}},
	{"Allowed MCP tool", "allowed", func(ctx context.Context, c demoConfig, token, trace string) (int, string, error) {
		code, err := c.mcpCall(ctx, os.Getenv("DEMO_ALLOWED_SERVER"), token, trace, os.Getenv("DEMO_ALLOWED_TOOL"))
		return code, "", err
	}},
	{"MCP call with no token", "denied", func(ctx context.Context, c demoConfig, _, trace string) (int, string, error) {
		code, err := c.mcpCall(ctx, os.Getenv("DEMO_DENIED_SERVER"), "", trace, os.Getenv("DEMO_DENIED_TOOL"))
		return code, "refused by the JWT policy (jwtAuth)", err
	}},
	{"A2A call to another user's bot", "denied", func(ctx context.Context, c demoConfig, token, trace string) (int, string, error) {
		code, _, err := c.askAgent(ctx, os.Getenv("DEMO_DENIED_PATH"), token, trace, "hello")
		return code, "refused by the authorisation rule on the A2A route", err
	}},
	{"Configured analyst (A2A in and its model call out, both through agentgateway)", "allowed", func(ctx context.Context, c demoConfig, token, trace string) (int, string, error) {
		code, answer, err := c.askAgent(ctx, c.analyst, token, trace, "Reply in one short sentence: what is a request waterfall?")
		return code, cut(answer, 160), err
	}},
}

func (s *Server) demoStart(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Mode string `json:"mode"`
	}
	// An empty body is the five steps, as before.
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
		fail(w, 400, errors.New("invalid JSON"))
		return
	}
	if req.Mode != "" && req.Mode != "goodbad" {
		fail(w, 400, errors.New("mode is goodbad, or left out"))
		return
	}
	c, ok := demoSettings()
	if !ok {
		fail(w, 503, errors.New("the demo login is not mounted (see connect-demo.sh)"))
		return
	}
	if req.Mode == "goodbad" {
		s.goodBadStart(w, c)
		return
	}
	if c.analyst == "" || c.mcp == "" || os.Getenv("DEMO_DENIED_PATH") == "" || os.Getenv("DEMO_DENIED_TOOL") == "" || os.Getenv("DEMO_ALLOWED_TOOL") == "" || os.Getenv("DEMO_DENIED_SERVER") == "" || os.Getenv("DEMO_ALLOWED_SERVER") == "" {
		fail(w, 503, errors.New("configure the demo agent paths and MCP targets first"))
		return
	}
	d := &s.fx.demo
	d.mu.Lock()
	if d.run.Running || (d.run.StartedAt != nil && time.Since(*d.run.StartedAt) < 15*time.Second) {
		d.mu.Unlock()
		fail(w, 429, errors.New("a demo run has just started; try again shortly"))
		return
	}
	now := time.Now().UTC()
	d.run = DemoRun{Running: true, StartedAt: &now, Steps: []DemoStep{}}
	for _, a := range demoActions {
		d.run.Steps = append(d.run.Steps, DemoStep{Name: a.name, Expect: a.expect, State: "waiting"})
	}
	d.mu.Unlock()
	go d.execute(c)
	writeJSON(w, 202, d.snapshot())
}

func (d *demoState) execute(c demoConfig) {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	set := func(f func(*DemoRun)) { d.mu.Lock(); f(&d.run); d.mu.Unlock() }
	defer set(func(r *DemoRun) { r.Running = false })
	token, err := c.token(ctx)
	if err != nil {
		set(func(r *DemoRun) { r.Error = err.Error() })
		return
	}
	for i, a := range demoActions {
		trace := randomHex(16)
		set(func(r *DemoRun) { r.Steps[i].State, r.Steps[i].TraceID = "running", trace })
		code, note, err := a.do(ctx, c, token, trace)
		set(func(r *DemoRun) {
			st := &r.Steps[i]
			st.Status, st.Note = code, note
			refused := code == 401 || code == 403 || (code == 400 && i == 0)
			switch {
			case a.expect == "denied" && refused:
				st.State = "ok"
			case a.expect == "denied":
				st.State, st.Note = "failed", "expected a refusal and got none"
			case err != nil:
				st.State, st.Note = "failed", cut(err.Error(), 200)
			case code != 200:
				st.State, st.Note = "failed", fmt.Sprintf("HTTP %d", code)
			default:
				st.State = "ok"
			}
		})
	}
}

// ---- ask the factory ----

const askSchema = `You write ClickHouse SQL. Answer with exactly one SELECT statement in a sql code block and nothing else.
Table otel_traces_json, one row per span. Columns: Timestamp DateTime64(9), TraceId String, SpanId String, ParentSpanId String,
SpanName String, ServiceName String, ScopeName String ('agentgateway' for gateway spans), Duration UInt64 (nanoseconds).
SpanAttributes is a JSON column; read a field as toString(SpanAttributes.` + "`gen_ai.request.model`" + `). Fields: route, reason (why a request was refused),
http.status, http.response.status_code, mcp.method.name, mcp.target, gen_ai.tool.name, gen_ai.request.model, gen_ai.usage.input_tokens,
gen_ai.usage.output_tokens, agw.ai.usage.cost.total (US dollars), agentgateway.keyName, jwt.sub. Numbers come back as text, so use toFloat64OrZero.
Missing fields are empty strings or NULL. Always filter Timestamp (default: now() - INTERVAL 24 HOUR) and LIMIT 50 or fewer. Never use SELECT *.
Further otel_traces_json fields, read the same way: agentgateway.agent (the agent), protocol, http.path.
Table genai_spans, one row per agent activity: Timestamp DateTime64(9), ScopeName, ServiceName, Operation, AgentName, MainAgentName, Model, ToolName, InputTokens, OutputTokens, Duration, StatusCode.
For LLM calls per agent use genai_spans WHERE ScopeName != 'agentgateway' AND Operation IN ('generate_content', 'chat') and group by AgentName; the gateway records the same calls again.
For tool calls, otel_traces_json has mcp.method.name = 'tools/call'. The gateway denies a request when reason is Authorization, JwtAuth, APIKeyAuth, Guardrail, RateLimit, ExtAuth, BasicAuth, CSRF, BudgetExceeded or Budget.
A denied tool request may be refused before the tool name is read: recognise it by position(toString(SpanName), '/mcp') > 0 or by a non-empty mcp.method.name, mcp.target or gen_ai.tool.name.
'Today' starts at midnight in Europe/London: Timestamp >= toStartOfDay(now(), 'Europe/London').
Give result columns short, readable aliases. For questions about whether something happened, return the matching records grouped meaningfully rather than an aggregate count of everything, so that no matches returns no rows.`

var (
	sqlBlock    = regexp.MustCompile("(?s)```(?:sql)?\\s*(.*?)```")
	sqlString   = regexp.MustCompile(`'(?:[^'\\]|\\.|'')*'`)
	sqlBanned   = regexp.MustCompile(`(?i)\b(insert|alter|drop|delete|update|create|truncate|rename|attach|detach|optimize|grant|revoke|kill|system|settings|outfile|infile|format|information_schema|url|file|remote|remoteSecure|cluster|clusterAllReplicas|s3|s3Cluster|hdfs|mysql|postgresql|jdbc|odbc|mongodb|redis|sqlite|input|executable|dictionary|dictGet\w*|merge|deltaLake|iceberg|hudi|azureBlobStorage|gcs|view|generateRandom|numbers\w*|zeros\w*|getSetting|currentUser|hostName)\b`)
	sqlFrom     = regexp.MustCompile("(?i)\\b(?:from|join)\\s+([A-Za-z0-9_.`\"]+|\\()")
	sqlCTE      = regexp.MustCompile(`(?i)(?:\bwith\b|,)\s*([A-Za-z_]\w*)\s+as\s*\(`)
	sqlSecrets  = regexp.MustCompile(`(?i)(gen_ai\.(input|output|system|prompt|completion|agent\.description)|LogAttributes|\bEvents\b|\bLinks\b|ResourceAttributes)`)
	sqlBareJSON = regexp.MustCompile("(?i)\\bSpanAttributes\\b([^.]|$)")
	sqlStar     = regexp.MustCompile(`(?i)(\bselect\s+(distinct\s+)?\*|,\s*\*|\.\s*\*|\bcolumns\s*\()`)
)

var askTables = map[string]bool{"otel_traces_json": true, "genai_spans": true, "substrate_actor_lifecycle": true, "substrate_actor_requests": true}

// selectOnly accepts one read of the trace tables and nothing else. The login is
// also readonly=1, so this is the second lock, not the only one.
func selectOnly(q string) (string, error) {
	q = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(q), ";"))
	if len(q) == 0 || len(q) > 4000 {
		return "", errors.New("the statement is empty or too long")
	}
	bare := sqlString.ReplaceAllString(q, "''")
	// Backticks quote attribute names; a quoted table name is checked below.
	if strings.ContainsAny(bare, ";\"") || strings.Contains(bare, "--") || strings.Contains(bare, "/*") || strings.Contains(bare, "#") {
		return "", errors.New("one plain statement only, with no comments")
	}
	first := strings.ToLower(strings.Fields(bare)[0])
	if first != "select" && first != "with" {
		return "", errors.New("only SELECT is allowed")
	}
	unquoted := regexp.MustCompile("`[^`]*`").ReplaceAllString(bare, "`x`")
	if m := sqlBanned.FindString(unquoted); m != "" {
		return "", errors.New("not allowed: " + m)
	}
	if sqlSecrets.MatchString(q) {
		return "", errors.New("message content is not readable here")
	}
	if sqlBareJSON.MatchString(bare) || sqlStar.MatchString(unquoted) {
		return "", errors.New("name the columns and fields you need")
	}
	cte := map[string]bool{}
	for _, m := range sqlCTE.FindAllStringSubmatch(bare, -1) {
		cte[strings.ToLower(m[1])] = true
	}
	for _, m := range sqlFrom.FindAllStringSubmatch(bare, -1) {
		t := strings.ToLower(strings.ReplaceAll(m[1], "`", ""))
		if t == "(" || cte[t] || askTables[strings.TrimPrefix(t, strings.ToLower(env("CLICKHOUSE_DATABASE", "default"))+".")] {
			continue
		}
		return "", errors.New("table not allowed: " + t)
	}
	// A comma join would hide a table from the check above.
	if regexp.MustCompile(`(?i)\b(from|join)\s+[\w.]+(\s+(as\s+)?\w+)?\s*,`).MatchString(unquoted) {
		return "", errors.New("use JOIN rather than a comma")
	}
	return q, nil
}

func extractSQL(answer string) string {
	if m := sqlBlock.FindStringSubmatch(answer); m != nil {
		return strings.TrimSpace(m[1])
	}
	return strings.TrimSpace(answer)
}

type AskAnswer struct {
	Question string           `json:"question"`
	Answer   string           `json:"answer,omitempty"`
	Columns  []string         `json:"columns,omitempty"`
	Rows     []map[string]any `json:"rows"`
	Error    string           `json:"error,omitempty"`
	TraceID  string           `json:"traceId,omitempty"`
	Ms       int64            `json:"ms,omitempty"`
}

func (s *Server) ask(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Question string `json:"question"`
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil || strings.TrimSpace(req.Question) == "" || len(req.Question) > 500 {
		fail(w, 400, errors.New("Please ask a question of up to 500 characters."))
		return
	}
	c, ok := demoSettings()
	if !ok || c.analyst == "" {
		fail(w, 503, errors.New(askFailure))
		return
	}
	if !s.Builder.visibility().scope.All() {
		fail(w, 403, errors.New("Questions are not available while the watched namespaces are limited."))
		return
	}
	d := &s.fx.demo
	d.mu.Lock()
	if time.Since(d.asks) < 3*time.Second {
		d.mu.Unlock()
		fail(w, 429, errors.New("Please wait a moment before asking another question."))
		return
	}
	d.asks = time.Now()
	d.mu.Unlock()
	// Two model calls: one to look up the data, one to explain it.
	ctx, cancel := context.WithTimeout(r.Context(), 150*time.Second)
	defer cancel()
	started := time.Now()
	out := AskAnswer{Question: req.Question, Rows: []map[string]any{}, TraceID: randomHex(16)}
	done := func() {
		hideAskSQL(&out)
		out.Ms = time.Since(started).Milliseconds()
		writeJSON(w, 200, out)
	}
	failed := func(stage string, err error) {
		out.Columns, out.Rows, out.Answer = nil, []map[string]any{}, ""
		out.Error = askFailed(stage, err)
		done()
	}
	token, err := c.token(ctx)
	if err != nil {
		failed("sign-in", err)
		return
	}
	code, answer, err := c.askAgent(ctx, c.analyst, token, out.TraceID, askSchema+"\nCurrent time: "+askNow()+"\n\nQuestion: "+req.Question)
	if err != nil || code != 200 {
		if err == nil {
			err = fmt.Errorf("HTTP %d", code)
		}
		failed("lookup", err)
		return
	}
	generated := extractSQL(answer)
	askDebug("ask statement", "trace", out.TraceID, "statement", generated)
	q, err := selectOnly(generated)
	if err != nil {
		failed("validation", err)
		return
	}
	out.Columns, out.Rows, err = s.Builder.CH.table(ctx, "SELECT * FROM ("+q+") LIMIT 100")
	if err != nil {
		failed("read", err)
		return
	}
	hideAskSQL(&out)
	if len(out.Rows) == 0 {
		out.Answer = askEmpty
		done()
		return
	}
	prompt, included := askSummaryPrompt(req.Question, out)
	code, summary, err := c.askAgent(ctx, c.analyst, token, out.TraceID, prompt)
	if err != nil || code != 200 {
		if err == nil {
			err = fmt.Errorf("HTTP %d", code)
		}
		failed("summary", err)
		return
	}
	if clean, ok := validAskSummary(summary, req.Question, included); ok {
		out.Answer = clean
	} else {
		askDebug("ask summary replaced", "trace", out.TraceID)
		out.Answer = fallbackAskSummary(out)
	}
	done()
}
