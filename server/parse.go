package main

import (
	"encoding/json"
	"net"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// parseFields reads the key=value tail of an agentgateway access line. Values may
// be bare, double quoted, or a bracketed JSON blob containing spaces.
func parseFields(s string) map[string]string {
	out := map[string]string{}
	i := 0
	for i < len(s) {
		for i < len(s) && (s[i] == ' ' || s[i] == '\t') {
			i++
		}
		start := i
		for i < len(s) && s[i] != '=' && s[i] != ' ' && s[i] != '\t' {
			i++
		}
		if i >= len(s) || s[i] != '=' {
			continue
		}
		key := s[start:i]
		i++
		vs := i
		switch {
		case i < len(s) && s[i] == '"':
			i++
			for i < len(s) && s[i] != '"' {
				if s[i] == '\\' {
					i++
				}
				i++
			}
			end := min(i, len(s))
			out[key] = s[vs+1 : end]
			i++
		case i < len(s) && (s[i] == '[' || s[i] == '{'):
			depth := 0
			for ; i < len(s); i++ {
				if s[i] == '[' || s[i] == '{' {
					depth++
				}
				if s[i] == ']' || s[i] == '}' {
					depth--
					if depth == 0 {
						i++
						break
					}
				}
			}
			out[key] = s[vs:min(i, len(s))]
		default:
			for i < len(s) && s[i] != ' ' && s[i] != '\t' {
				i++
			}
			out[key] = s[vs:i]
		}
	}
	return out
}

// parseAccessLine splits "<ts>\t<level>\trequest k=v ...".
func parseAccessLine(line string) (time.Time, map[string]string, bool) {
	parts := strings.SplitN(line, "\t", 3)
	if len(parts) != 3 || !strings.HasPrefix(parts[2], "request ") {
		return time.Time{}, nil, false
	}
	ts, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(parts[0]))
	if err != nil {
		return time.Time{}, nil, false
	}
	return ts, parseFields(parts[2][len("request "):]), true
}

func durationMs(v string) int64 {
	n, err := strconv.ParseInt(strings.TrimSuffix(v, "ms"), 10, 64)
	if err != nil {
		return 0
	}
	return n
}

var blockReasons = map[string]bool{
	"Authorization": true, "JwtAuth": true, "APIKeyAuth": true, "Guardrail": true, "RateLimit": true, "ExtAuth": true, "BasicAuth": true, "CSRF": true, "BudgetExceeded": true, "Budget": true,
}

func verdictFor(f map[string]string) string {
	if blockReasons[f["reason"]] {
		return VerdictBlock
	}
	if st, _ := strconv.Atoi(f["http.status"]); st >= 500 || f["error"] != "" {
		return VerdictError
	}
	return VerdictAllow
}

// claimKeys are the readable claims preferred over a raw subject, best first.
var claimKeys = []string{"jwt.preferred_username", "jwt.email", "jwt.azp", "service.name", "client_id", "jwt.client_id"}

// callerName names a caller who is not a sandbox: a readable claim when the
// record carries one, and otherwise the shortened subject, labelled for what it
// is.
func callerName(f map[string]string, sub string) string {
	for _, k := range claimKeys {
		if v := strings.Trim(f[k], `"`); v != "" {
			return v
		}
	}
	if sub == "" {
		return ""
	}
	return "OIDC client (" + shortID(sub) + ")"
}

// splitSubject turns "actor/<atespace>/<session>" into its parts. People are
// shortened so that no full subject identifier reaches the UI.
func splitSubject(sub string) (atespace, session, identity string) {
	if p := strings.Split(sub, "/"); len(p) == 3 && p[0] == "actor" {
		return p[1], p[2], "sandbox " + shortID(p[2])
	}
	if sub == "" {
		return "", "", ""
	}
	return "", "", callerName(nil, sub)
}

func shortID(s string) string {
	s = strings.TrimPrefix(s, "session-")
	if len(s) > 13 {
		// UUIDv7 prefixes are timestamps; the tail is what tells sessions apart.
		return s[len(s)-8:]
	}
	return s
}

func last(s string) string { return s[strings.LastIndex(s, "/")+1:] }

// proxyEvent maps an agentgateway access record (a ClickHouse or Tempo span, or a
// Loki line): one from a registered gateway or a discovered in-cluster gateway.
func proxyEvent(ts time.Time, f map[string]string, source string) (Event, bool) {
	reg := currentRegistry()
	inCluster := reg.clusterNames[f["gateway"]] || reg.formerClusterName(f["gateway"]) != "" || reg.historicalClusterGateway(f["gateway"])
	if !(inCluster || clusterTraffic(f)) || f["span.id"]+f["http.path"] == "" {
		return Event{}, false
	}
	route := routeID(f["route"])
	e := Event{
		Route: route, ID: "span:" + f["span.id"], Ts: ts, TraceID: f["trace.id"], Source: source,
		LatencyMs: durationMs(f["duration"]), Verdict: verdictFor(f), Stage: "services",
	}
	if f["span.id"] == "" {
		e.ID = "line:" + ts.Format(time.RFC3339Nano) + route
	}
	e.Gateway = gatewayOf(f)
	switch recordFlow(f) {
	case FlowMCP:
		e.FlowType, e.Target = FlowMCP, route
		e.Detail = f["mcp.method.name"]
		e.Tool = f["gen_ai.tool.name"]
		if t := e.Tool; t != "" {
			e.Detail += " " + t
		}
	case FlowLLM:
		e.FlowType, e.Target = FlowLLM, route
		// The name the caller asked for, which may be an alias the gateway resolved.
		e.Detail = orDefault(f["agw.ai.original_model"], f["gen_ai.request.model"])
		e.Model = e.Detail
		if m := f["gen_ai.response.model"]; m != "" && m != e.Detail {
			e.Detail += " → " + m
		}
		in, _ := strconv.ParseInt(f["gen_ai.usage.input_tokens"], 10, 64)
		out, _ := strconv.ParseInt(f["gen_ai.usage.output_tokens"], 10, 64)
		e.Tokens, e.InputTokens, e.OutputTokens = in+out, in, out
	case FlowA2A:
		e.FlowType, e.Target = FlowA2A, last(strings.TrimRight(stripQuery(f["http.path"]), "/"))
		e.Detail = strings.TrimSpace(f["a2a.method"] + " " + strings.TrimPrefix(f["a2a.task.state"], "TASK_STATE_"))
		if c := f["a2a.context.id"]; c != "" {
			e.Session = "session-" + c
		}
	default:
		return Event{}, false
	}
	at, sess, ident := splitSubject(f["jwt.sub"])
	if sess == "" && f["jwt.sub"] != "" {
		ident = callerName(f, f["jwt.sub"])
	}
	e.Identity = ident
	// llm_auth is on the gateway's log line: actorJwt, or apiKey:<name>.
	keyName, viaKey := strings.CutPrefix(f["llm_auth"], "apiKey:")
	if !viaKey {
		keyName = ""
	}
	e.Key = orDefault(f["agentgateway.keyName"], keyName)
	switch {
	case f["reason"] == "APIKeyAuth" || e.Key != "" || viaKey:
		e.Auth = "API key"
	case f["jwt.sub"] != "":
		e.Auth = "JWT"
	}
	if e.Verdict != VerdictBlock {
		e.Issuer = orDefault(f["jwt.iss"], f["issuer"])
		if e.Issuer != "" {
			if sess != "" {
				e.IssuerType = "workload"
			} else if iss := strings.TrimRight(e.Issuer, "/"); iss == strings.TrimRight(os.Getenv("AUTH_ISSUER"), "/") || iss == strings.TrimRight(os.Getenv("AUTH_INTERNAL_ISSUER"), "/") {
				e.IssuerType = "signin"
			}
		}
	}
	switch {
	case sess != "":
		e.Atespace, e.Session, e.Actor = at, sess, sess
	case ident != "":
		e.Actor = ident
	default:
		e.Actor = "API client"
	}
	// A model call made with an actor token names its agent: the gateway's agentid
	// plugin asks kagent whose token it is and logs <namespace>/<name>, so the call
	// is that agent's whether or not the sandbox session has been placed yet.
	if ns, name, ok := strings.Cut(actorAgent(f), "/"); ok && name != "" && sess != "" {
		e.Actor, e.Agent = name, name
		e.AgentID, e.AgentUID, e.AgentSession, e.AgentSource = ns+"/"+name, f["agent_uid"], f["agent_session"], f["agent_source"]
		e.Atespace = orDefault(e.Atespace, orDefault(f["agentgateway.atespace"], orDefault(f["atespace"], ns)))
	}
	kind := "services"
	if e.Verdict == VerdictBlock {
		e.Stage, kind = "gateway", "blocked"
		e.Detail = strings.TrimSpace(e.Detail + " blocked: " + f["reason"])
	}
	e.Hop = "agent>gateway>" + kind
	e.Policy = f["reason"] // replaced by the attached policy name when known
	// A spent budget is refused with the same reason as a rate limit. The budget
	// attributes are what tell them apart.
	if f["reason"] == "RateLimit" && budgetBlocked(f) {
		e.Policy = "Budget"
		e.Detail = strings.Replace(e.Detail, "blocked: RateLimit", "blocked: budget spent", 1)
	}
	e.Guardrail = guardOutcome(f["agw.ai.guardrails"])
	if e.Guardrail == "reject" {
		e.Detail = strings.TrimSpace(e.Detail + " prompt guard: reject")
	}
	e.SrcAddr = srcAddrOf(f)
	return e, true
}

// Never copy guardrail match details into telemetry responses.
func guardOutcome(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "[]", "{}", "null", "false":
		return ""
	case "reject", "block":
		return "reject"
	}
	if strings.Contains(raw, `"reject"`) || strings.Contains(raw, `"block"`) {
		return "reject"
	}
	return "passed"
}

// actorAgent is the agent a gateway record names for an actor token, as
// <namespace>/<name>: the span's attribute, or the log line's. The gateway sets
// both from what its agentid plugin resolved.
func actorAgent(f map[string]string) string {
	return orDefault(f["agentgateway.agent"], f["agent"])
}

// budgetBlocked says whether the record names a budget as what refused the call:
// the span's budget attribute, or the error text of the gateway's log line, which
// carries no budget attribute.
func budgetBlocked(f map[string]string) bool {
	b := strings.Trim(f["agw.ai.budgets.blocked"], `"`)
	return (b != "" && b != "false" && b != "[]" && b != "null") || strings.EqualFold(f["error"], "Budget exceeded")
}

var sharedSpace = net.IPNet{IP: net.IPv4(100, 64, 0, 0).To4(), Mask: net.CIDRMask(10, 32)}

func isExternal(host string) bool {
	h := canonical(bareHost(host))
	if currentRegistry().internal[h] {
		return false
	}
	if ip := net.ParseIP(h); ip != nil {
		// 100.64.0.0/10 is shared address space: some clusters give it to pods.
		return ip.IsGlobalUnicast() && !ip.IsPrivate() && !sharedSpace.Contains(ip)
	}
	return strings.Contains(h, ".") && !strings.Contains(h, ".svc.") && !strings.HasSuffix(h, ".svc") && !strings.HasSuffix(h, ".internal") && !strings.HasSuffix(h, ".local")
}
func (e *Event) classify(known map[string]string) {
	e.Bypass = ""
	_, p, _ := net.SplitHostPort(e.Endpoint)
	host := address(e.Target, p)
	e.External = isExternal(e.Target) && isExternal(e.Endpoint)
	if isGateway(e.Endpoint) || isGateway(host) {
		e.External = false
		return
	}
	if e.Verdict == VerdictBlock {
		return
	}
	e.Bypass = bypassKind(host, e.RequestPath, known)
	if e.Bypass == "" {
		e.Bypass = bypassKind(e.Endpoint, e.RequestPath, known)
	}
	if e.Bypass == "" && e.External && e.Verdict == VerdictAllow {
		e.Bypass = "external"
	}
}

func egressEvent(ts time.Time, f map[string]string) (Event, bool) {
	session := f["ate.actor.name"]
	port := orDefault(f["server.port"], f["network.peer.port"])
	peer := orDefault(f["endpoint"], f["network.peer.address"])
	host := orDefault(f["http.host"], orDefault(f["server.address"], peer))
	if session == "" || host == "" {
		return Event{}, false
	}
	// OTLP export from sandboxes is infrastructure chatter, not agent behaviour.
	if strings.HasPrefix(f["http.path"], "/opentelemetry.proto.") {
		return Event{}, false
	}
	e := Event{
		ID: "span:" + f["span.id"], Ts: ts, Stage: "egress", Session: session, Actor: session,
		Atespace: f["ate.atespace"], Identity: "sandbox " + shortID(session),
		Target: host, External: isExternal(host), TraceID: f["trace.id"], Source: "loki",
		LatencyMs: durationMs(f["duration"]), Verdict: verdictFor(f),
		FlowType: FlowEgressAllow, Policy: "atenet-egress",
		Detail: f["http.method"] + " " + stripQuery(f["http.path"]) + " " + f["http.status"],
	}
	if f["span.id"] == "" {
		e.ID = "egress:" + f["request.id"] + ":" + ts.Format(time.RFC3339Nano)
	} else {
		e.ID = "egress:" + f["span.id"]
	}
	// The endpoint carries the port, which is what tells a gateway listener from
	// anything else on the same host.
	if port == "" {
		_, port, _ = net.SplitHostPort(host)
	}
	e.Endpoint = address(orDefault(peer, host), port)
	e.SrcAddr = srcAddrOf(f)
	e.RequestPath = stripQuery(f["http.path"])
	e.classify(nil)
	kind := "internal"
	if e.External {
		kind = "external"
	}
	if e.Verdict == VerdictBlock {
		e.FlowType = FlowEgressBlock
		e.Detail = f["http.method"] + " " + stripQuery(f["http.path"]) + " blocked: " + f["reason"]
		if strings.Contains(f["error"], "credential provider") {
			e.FlowType, e.Policy = FlowCred, "k8s-credential-provider-namespace-policy"
			e.Detail = "credential injection denied by provider"
		}
		kind = "blocked"
	}
	e.Hop = "sandbox>egress>" + kind
	return e, true
}

func routerEvent(ts time.Time, f map[string]string) (Event, bool) {
	session := f["ate.actor.name"]
	if session == "" {
		return Event{}, false
	}
	e := Event{
		ID: "router:" + f["span.id"], Ts: ts, Stage: "substrate", Session: session,
		Atespace: f["ate.atespace"], Actor: last(f["src.identity"]), Target: session,
		Hop: "controller>sandbox", Policy: "atenet-router mTLS identity", Verdict: verdictFor(f),
		LatencyMs: durationMs(f["duration"]), TraceID: f["trace.id"], FlowType: FlowA2A, Source: "loki",
		Identity: last(f["src.identity"]), Detail: last(stripQuery(f["http.path"])),
	}
	if f["ate.router.resume"] == "triggered" {
		e.Detail += " (resume triggered)"
	}
	return e, true
}

// credentialEvent maps a k8s-credential-provider "resolving credential" record.
// The record also names the Secret, which is deliberately never decoded.
func credentialEvent(line string) (Event, bool) {
	var r struct {
		Time     time.Time `json:"time"`
		Msg      string    `json:"msg"`
		Actor    string    `json:"actor"`
		Provider string    `json:"provider"`
	}
	if json.Unmarshal([]byte(line), &r) != nil || r.Msg != "resolving credential" {
		return Event{}, false
	}
	actor := r.Actor
	spiffe := ""
	if rest, ok := strings.CutPrefix(actor, "spiffe://"); ok {
		_, actor, _ = strings.Cut(rest, "/")
		spiffe = r.Actor
	}
	p := strings.Split(actor, "/")
	if len(p) != 3 || p[0] != "actor" {
		return Event{}, false
	}
	atespace, session := p[1], p[2]

	return Event{
		ID: "cred:" + session + ":" + r.Time.Format(time.RFC3339Nano), Ts: r.Time,
		Stage: "identity", Actor: session, Target: "k8s-credential-provider", Hop: "sandbox>credential",
		Policy: "k8s-credential-provider", Verdict: VerdictInfo, FlowType: FlowCred,
		Session: session, Atespace: atespace, Identity: "sandbox " + shortID(session),
		Detail: "resolving credential (" + r.Provider + ")", Source: "loki", SpiffeID: spiffe,
	}, true
}

var revisionSuffix = regexp.MustCompile(`-[0-9a-f]{12}$`)

func agentFromTemplate(t string) string { return revisionSuffix.ReplaceAllString(t, "") }

// placement is what the atelet tells us about where a sandbox ran.
type placement struct {
	Session, Atespace, Agent, WorkerUID string
	At                                  time.Time
}

// ateletRecord decodes only the named fields: the RPC lines also carry the
// container spec, which must never be retained.
func ateletRecord(line string) (*placement, *Event) {
	var r struct {
		Time    time.Time `json:"time"`
		Msg     string    `json:"msg"`
		Method  string    `json:"method"`
		TraceID string    `json:"trace_id"`
		Space   string    `json:"ate.atespace"`
		Actor   string    `json:"ate.actor.name"`
		Tmpl    string    `json:"ate.template.name"`
		Restore float64   `json:"ate.actor.restore.duration.total"`
		Check   float64   `json:"ate.actor.checkpoint.duration.total"`
		Req     struct {
			WorkerUID string `json:"worker_pod_uid"`
			Space     string `json:"atespace"`
			Actor     string `json:"actor_name"`
			Tmpl      string `json:"actor_template_name"`
		} `json:"req"`
	}
	if json.Unmarshal([]byte(line), &r) != nil {
		return nil, nil
	}
	if r.Msg == "Handle RPC" {
		if r.Method != "/atelet.Atelet/Restore" || r.Req.Actor == "" {
			return nil, nil
		}
		return &placement{r.Req.Actor, r.Req.Space, agentFromTemplate(r.Req.Tmpl), r.Req.WorkerUID, r.Time}, nil
	}
	verb, secs := "", 0.0
	switch r.Msg {
	case "Restore timing breakdown":
		verb, secs = "resumed", r.Restore
	case "Checkpoint timing breakdown":
		verb, secs = "suspended", r.Check
	default:
		return nil, nil
	}
	if r.Actor == "" {
		return nil, nil
	}
	agent := agentFromTemplate(r.Tmpl)
	return &placement{Session: r.Actor, Atespace: r.Space, Agent: agent, At: r.Time}, &Event{
		ID: "atelet:" + verb + ":" + r.Actor + ":" + r.Time.Format(time.RFC3339Nano), Ts: r.Time,
		Stage: "substrate", Actor: agent, Target: r.Actor, Hop: "substrate>sandbox",
		Policy: "gvisor sandbox", Verdict: VerdictInfo, LatencyMs: int64(secs * 1000),
		TraceID: r.TraceID, FlowType: FlowSubstrate, Session: r.Actor, Atespace: r.Space,
		Detail: "sandbox " + verb, Source: "loki",
	}
}

func srcAddrOf(f map[string]string) string {
	s := f["src.addr"]
	if s == "" {
		return ""
	}
	if host, _, err := net.SplitHostPort(s); err == nil {
		return host
	}
	return s
}
