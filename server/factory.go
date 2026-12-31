package main

// The Factory tools: one compact record set from both gateways, the config
// inventory (names and specs, never a secret value) and the config snapshots
// that time travel compares. Everything here is read only.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

var factoryRanges = map[string]time.Duration{"1h": time.Hour, "24h": 24 * time.Hour, "7d": 7 * 24 * time.Hour, "30d": 30 * 24 * time.Hour}

const factoryRowLimit = 30000

// Span attributes the records carry. Prompts, completions and bodies are not here.
var factoryAttrs = map[string]string{
	"route": "route", "listener": "listener", "protocol": "protocol", "reason": "reason", "status": "http.status",
	"code": "http.response.status_code", "method": "mcp.method.name", "target": "mcp.target", "tool": "gen_ai.tool.name",
	"model": "gen_ai.request.model", "rmodel": "gen_ai.response.model", "in": "gen_ai.usage.input_tokens",
	"out": "gen_ai.usage.output_tokens", "cost": "agw.ai.usage.cost.total", "key": "agentgateway.keyName",
	"user": "agentgateway.user", "sub": "jwt.sub", "guard": "agw.ai.guardrails", "budget": "agw.ai.budgets.blocked",
	"budgets": "agw.ai.budgets.ids", "op": "gen_ai.operation.name", "conv": "gen_ai.conversation.id", "path": "url.path",
	"endpoint": "endpoint", "err": "error.type", "mcperr": "mcp.error.code",
}

// Discovery and keepalive traffic is most of the volume and none of the story.
const factoryNoise = "('tools/list','prompts/list','resources/list','resources/templates/list','server/discover','subscriptions/listen','initialize','notifications/initialized','ping','logging/setLevel')"

func factoryQuery() string {
	keys := make([]string, 0, len(factoryAttrs))
	for k := range factoryAttrs {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	cols := make([]string, len(keys))
	for i, k := range keys {
		cols[i] = "ifNull(toString(SpanAttributes.`" + factoryAttrs[k] + "`),'') AS `" + k + "`"
	}
	return "SELECT toString(toUnixTimestamp64Nano(Timestamp)) AS ts, TraceId AS trace, SpanId AS span, ParentSpanId AS parent, " +
		"toString(SpanName) AS name, toString(ServiceName) AS svc, toString(ScopeName) AS scope, toString(Duration) AS dur, " +
		"toString(StatusCode) AS st, " + strings.Join(cols, ", ") +
		" FROM otel_traces_json WHERE ifNull(toString(SpanAttributes.`mcp.method.name`),'') NOT IN " + factoryNoise +
		" AND NOT startsWith(toString(SpanName), 'GET ') AND " + window("Timestamp") + " ORDER BY Timestamp DESC LIMIT " + strconv.Itoa(factoryRowLimit)
}

var factorySQL = factoryQuery()

// FactorySpan is one span with empty fields left out.
type FactorySpan map[string]any

func factorySpan(row map[string]string) FactorySpan {
	s := FactorySpan{}
	for k, v := range row {
		if v == "" {
			continue
		}
		switch k {
		case "ts":
			s["t"] = ms(nanos(v))
		case "dur":
			s["ms"] = float64(atoi(v)) / 1e6
		case "in", "out":
			s[k] = atoi(v)
		case "cost":
			if f, err := strconv.ParseFloat(v, 64); err == nil && f > 0 {
				s[k] = f
			}
		case "status", "code":
			s["status"] = atoi(v)
		case "guard":
			if outcome := guardOutcome(v); outcome != "" {
				s[k] = outcome
			}
		case "sub", "user":
			if _, session, id := splitSubject(v); session != "" {
				s[k] = v
			} else {
				s[k] = id
			}
		case "endpoint", "path", "name":
			s[k] = stripQuery(v)
		case "st":
			if v == "Error" {
				s["failed"] = true
			}
		default:
			s[k] = v
		}
	}
	return s
}

type FactoryEvent struct {
	T       float64 `json:"t"`
	Kind    string  `json:"kind"` // egress | cred
	Agent   string  `json:"agent,omitempty"`
	Session string  `json:"session,omitempty"`
	Space   string  `json:"space,omitempty"`
	Host    string  `json:"host,omitempty"`
	Verdict string  `json:"verdict"`
	Policy  string  `json:"policy,omitempty"`
	Detail  string  `json:"detail,omitempty"`
	Trace   string  `json:"trace,omitempty"`
	Ms      int64   `json:"ms,omitempty"`
}

type FactoryRecords struct {
	GeneratedAt time.Time           `json:"generatedAt"`
	Range       string              `json:"range"`
	Spans       []FactorySpan       `json:"spans"`
	Events      []FactoryEvent      `json:"events"`
	Sessions    map[string]string   `json:"sessions"` // sandbox -> agent
	Lifecycle   []map[string]string `json:"lifecycle"`
	Resumes     []map[string]string `json:"resumes"`
	Notes       []string            `json:"notes"`
}

const lifecycleSQL = "SELECT toString(toUnixTimestamp64Nano(Timestamp)) AS ts, toString(Atespace) AS space, ActorName AS actor, toString(TemplateName) AS template, " +
	"toString(Operation) AS op, toString(State) AS state FROM substrate_actor_lifecycle WHERE Timestamp >= fromUnixTimestamp64Nano({from:Int64}) AND " +
	"Timestamp <= fromUnixTimestamp64Nano({to:Int64}) ORDER BY Timestamp DESC LIMIT 5000"

const resumesSQL = "SELECT toString(toUnixTimestamp64Nano(Timestamp)) AS ts, ActorName AS actor, toString(Resume) AS resume, ifNull(toString(TotalDuration),'') AS seconds " +
	"FROM substrate_actor_requests WHERE Timestamp >= fromUnixTimestamp64Nano({from:Int64}) AND Timestamp <= fromUnixTimestamp64Nano({to:Int64}) ORDER BY Timestamp DESC LIMIT 5000"

type factory struct {
	mu    sync.Mutex
	cache map[string]factoryCached

	snapMu sync.Mutex
	snaps  []Snap

	demo demoState
}

type factoryCached struct {
	at  time.Time
	rec FactoryRecords
}

func (s *Server) records(ctx context.Context, name string) FactoryRecords {
	s.fx.mu.Lock()
	defer s.fx.mu.Unlock()
	if c, ok := s.fx.cache[name]; ok && time.Since(c.at) < 8*time.Second {
		return c.rec
	}
	now := time.Now().UTC()
	from := now.Add(-factoryRanges[name])
	out := FactoryRecords{GeneratedAt: now, Range: name, Spans: []FactorySpan{}, Events: []FactoryEvent{}, Sessions: map[string]string{},
		Lifecycle: []map[string]string{}, Resumes: []map[string]string{}, Notes: []string{}}
	b := s.Builder
	v := b.visibility()
	p := map[string]string{"from": strconv.FormatInt(from.UnixNano(), 10), "to": strconv.FormatInt(now.Add(time.Minute).UnixNano(), 10)}
	if !b.CH.Configured() {
		out.Notes = append(out.Notes, "ClickHouse is not configured, so there are no spans.")
	} else if !v.scope.All() {
		// Spans are not attributed to a namespace.
		out.Notes = append(out.Notes, "Spans are hidden because the watched namespaces are limited.")
	} else {
		rows, err := b.CH.query(ctx, factorySQL, p)
		if err != nil {
			out.Notes = append(out.Notes, "ClickHouse did not answer the span query: "+err.Error())
		}
		for _, r := range rows {
			out.Spans = append(out.Spans, factorySpan(r))
		}
		if len(rows) == factoryRowLimit {
			out.Notes = append(out.Notes, "Only the newest "+strconv.Itoa(factoryRowLimit)+" spans are held.")
		}
		if rows, err := b.CH.query(ctx, lifecycleSQL, p); err == nil {
			out.Lifecycle = rows
		}
		if rows, err := b.CH.query(ctx, resumesSQL, p); err == nil {
			out.Resumes = rows
		}
	}
	events := v.Events(b.Store.Recent(maxEvents))
	agents := b.Agents(events)
	pools, _ := b.Pools(agents)
	for _, pool := range pools {
		for _, x := range append(slices.Clone(pool.Using), pool.Recent...) {
			out.Sessions[x.Name] = x.Agent
		}
	}
	for _, l := range out.Lifecycle {
		if a := agentFromTemplate(l["template"]); a != "" {
			out.Sessions[l["actor"]] = a
		}
	}
	for _, e := range events {
		if e.Session != "" && e.Agent != "" {
			out.Sessions[e.Session] = e.Agent
		}
		kind := ""
		switch {
		case e.FlowType == FlowCred:
			kind = "cred"
		case strings.HasPrefix(e.Hop, "sandbox>egress"):
			kind = "egress"
		}
		if kind == "" || e.Ts.Before(from) {
			continue
		}
		host := e.Target
		if kind == "cred" {
			host = ""
		}
		out.Events = append(out.Events, FactoryEvent{T: ms(e.Ts), Kind: kind, Agent: e.Actor, Session: e.Session, Space: e.Atespace, Host: host,
			Verdict: e.Verdict, Policy: e.Policy, Detail: e.Detail, Trace: e.TraceID, Ms: e.LatencyMs})
	}
	if s.fx.cache == nil {
		s.fx.cache = map[string]factoryCached{}
	}
	s.fx.cache[name] = factoryCached{time.Now(), out}
	return out
}

// ---- config inventory ----

type ConfigObject struct {
	Kind      string      `json:"kind"`
	Namespace string      `json:"namespace"`
	Name      string      `json:"name"`
	Created   time.Time   `json:"created"`
	Changed   time.Time   `json:"changed"`
	Hash      string      `json:"hash"`
	YAML      string      `json:"yaml"`
	Spec      any         `json:"spec"`
	Secrets   []SecretUse `json:"secrets,omitempty"`
}

// SecretUse names a Secret an object is given. The value is never read.
type SecretUse struct {
	Secret string `json:"secret"` // namespace/name
	Key    string `json:"key,omitempty"`
	Via    string `json:"via"`
}

var inventoryKinds = map[string]string{
	"agents": "Agent", "modelconfigs": "ModelConfig", "mcpservers": "RemoteMCPServer", "egresspolicies": "EgressPolicy",
	"entegresspolicies": "EnterpriseEgressPolicy", "httproutes": "HTTPRoute", "backends": "AgentgatewayBackend",
	"policies": "AgentgatewayPolicy", "entpolicies": "EnterpriseAgentgatewayPolicy", "gateways": "Gateway", "workerpools": "WorkerPool",
}

var sensitiveKey = regexp.MustCompile(`(?i)^(value|password|(?:access|refresh|id|bearer)?[_-]?token|(?:x[_-]?)?api[_-]?key|(?:client|shared)[_-]?secret|private[_-]?key|authorization|secret|cookie)$`)

// redact blanks any literal that could be a credential.
func redact(v any) any {
	switch x := v.(type) {
	case map[string]any:
		out := map[string]any{}
		for k, y := range x {
			if s, ok := y.(string); ok && sensitiveKey.MatchString(k) && s != "" {
				out[k] = "<redacted>"
				continue
			}
			out[k] = redact(y)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, y := range x {
			out[i] = redact(y)
		}
		return out
	case string:
		if u, err := url.Parse(x); err == nil && u.Host != "" && (u.User != nil || u.RawQuery != "" || u.Fragment != "") {
			u.User = nil
			u.RawQuery = ""
			u.Fragment = ""
			return u.String()
		}
		if strings.HasPrefix(strings.ToLower(strings.TrimSpace(x)), "bearer ") || strings.HasPrefix(x, "sk-") {
			return "<redacted>"
		}
	}
	return v
}

// secretUses finds the Secret references in a spec, by name only.
func secretUses(ns string, v any, path string) []SecretUse {
	out := []SecretUse{}
	switch x := v.(type) {
	case map[string]any:
		if n, ok := x["apiKeySecret"].(string); ok && n != "" {
			k, _ := x["apiKeySecretKey"].(string)
			out = append(out, SecretUse{ns + "/" + n, k, strings.TrimPrefix(path+".apiKeySecret", ".")})
		}
		for _, field := range []string{"secretRef", "secretKeyRef"} {
			if m := asMap(x[field]); m != nil {
				if n, _ := m["name"].(string); n != "" {
					k, _ := m["key"].(string)
					out = append(out, SecretUse{ns + "/" + n, k, strings.TrimPrefix(path+"."+field, ".")})
				}
			}
		}
		for _, k := range sortedKeys(x) {
			if k != "secretRef" && k != "secretKeyRef" {
				out = append(out, secretUses(ns, x[k], path+"."+k)...)
			}
		}
	case []any:
		for _, y := range x {
			out = append(out, secretUses(ns, y, path)...)
		}
	}
	return out
}

func sortedKeys(m map[string]any) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func changedAt(o *unstructured.Unstructured) time.Time {
	t := o.GetCreationTimestamp().Time
	for _, f := range o.GetManagedFields() {
		// Status writes by controllers are not configuration changes.
		if f.Subresource == "" && f.Time != nil && f.Time.After(t) {
			t = f.Time.Time
		}
	}
	return t.UTC()
}

func hashOf(v any) string {
	b, _ := json.Marshal(v)
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:8])
}

type WorkloadSecret struct {
	Workload  string      `json:"workload"` // namespace/app
	Namespace string      `json:"namespace"`
	App       string      `json:"app"`
	Secrets   []SecretUse `json:"secrets"`
}

type Inventory struct {
	At        time.Time        `json:"at"`
	Objects   []ConfigObject   `json:"objects"`
	Workloads []WorkloadSecret `json:"workloads"`
}

func inventory(l Lister, scope Scope) Inventory {
	out := Inventory{At: time.Now().UTC(), Objects: []ConfigObject{}, Workloads: []WorkloadSecret{}}
	kinds := make([]string, 0, len(inventoryKinds))
	for k := range inventoryKinds {
		kinds = append(kinds, k)
	}
	sort.Strings(kinds)
	for _, kind := range kinds {
		for _, o := range l.List(kind) {
			if !scope.All() && !scope.Has(o.GetNamespace()) {
				continue
			}
			spec := redact(o.Object["spec"])
			c := o.DeepCopy()
			c.SetLabels(nil)
			out.Objects = append(out.Objects, ConfigObject{Kind: inventoryKinds[kind], Namespace: o.GetNamespace(), Name: o.GetName(),
				Created: o.GetCreationTimestamp().Time.UTC(), Changed: changedAt(o), Hash: hashOf(spec), Spec: spec, YAML: manifest(c, spec),
				Secrets: secretUses(o.GetNamespace(), o.Object["spec"], "")})
		}
	}
	sort.Slice(out.Objects, func(i, j int) bool {
		a, b := out.Objects[i], out.Objects[j]
		return a.Kind+"/"+a.Namespace+"/"+a.Name < b.Kind+"/"+b.Namespace+"/"+b.Name
	})
	seen := map[string]bool{}
	for _, p := range l.List("pods") {
		ns := p.GetNamespace()
		if !scope.All() && !scope.Has(ns) {
			continue
		}
		app := p.GetLabels()["app.kubernetes.io/name"]
		app = orDefault(p.GetLabels()["app"], orDefault(app, p.GetName()))
		if seen[ns+"/"+app] {
			continue
		}
		uses := []SecretUse{}
		for _, c := range items(p.Object, "spec", "containers") {
			for _, e := range items(c, "env") {
				if n := str(e, "valueFrom", "secretKeyRef", "name"); n != "" {
					uses = append(uses, SecretUse{ns + "/" + n, str(e, "valueFrom", "secretKeyRef", "key"), "env " + str(e, "name")})
				}
			}
			for _, e := range items(c, "envFrom") {
				if n := str(e, "secretRef", "name"); n != "" {
					uses = append(uses, SecretUse{Secret: ns + "/" + n, Via: "envFrom"})
				}
			}
		}
		for _, v := range items(p.Object, "spec", "volumes") {
			if n := str(v, "secret", "secretName"); n != "" {
				uses = append(uses, SecretUse{Secret: ns + "/" + n, Via: "volume " + str(v, "name")})
			}
		}
		if len(uses) > 0 {
			seen[ns+"/"+app] = true
			out.Workloads = append(out.Workloads, WorkloadSecret{ns + "/" + app, ns, app, uses})
		}
	}
	sort.Slice(out.Workloads, func(i, j int) bool { return out.Workloads[i].Workload < out.Workloads[j].Workload })
	return out
}

// ---- snapshots ----

// Snap is the configuration as it was at one moment: a hash per item.
type Snap struct {
	At    time.Time         `json:"at"`
	Items map[string]string `json:"items"` // "Agent/ns/name" or "Credential/ns/name" -> hash
}

func snapOf(inv Inventory) Snap {
	s := Snap{At: inv.At, Items: map[string]string{}}
	holders := map[string][]string{}
	for _, o := range inv.Objects {
		s.Items[o.Kind+"/"+o.Namespace+"/"+o.Name] = o.Hash
		for _, u := range o.Secrets {
			holders[u.Secret] = append(holders[u.Secret], o.Kind+"/"+o.Name+" "+u.Key)
		}
	}
	for _, w := range inv.Workloads {
		for _, u := range w.Secrets {
			holders[u.Secret] = append(holders[u.Secret], w.Workload+" "+u.Key)
		}
	}
	for secret, h := range holders {
		sort.Strings(h)
		s.Items["Credential/"+secret] = hashOf(slices.Compact(h))
	}
	return s
}

const maxSnaps = 400

func (f *factory) record(path string, s Snap) {
	f.snapMu.Lock()
	defer f.snapMu.Unlock()
	if len(s.Items) == 0 {
		return
	}
	if n := len(f.snaps); n > 0 && hashOf(f.snaps[n-1].Items) == hashOf(s.Items) {
		return
	}
	f.snaps = append(f.snaps, s)
	if len(f.snaps) > maxSnaps {
		f.snaps = f.snaps[len(f.snaps)-maxSnaps:]
	}
	if b, err := json.Marshal(f.snaps); err == nil {
		if err := os.WriteFile(path+".tmp", b, 0o600); err == nil {
			_ = os.Rename(path+".tmp", path)
		}
	}
}

func (s *Server) runSnapshots(ctx context.Context, dir string) {
	path := filepath.Join(dir, "config-snapshots.json")
	if b, err := os.ReadFile(path); err == nil {
		s.fx.snapMu.Lock()
		_ = json.Unmarshal(b, &s.fx.snaps)
		s.fx.snapMu.Unlock()
	}
	// The informers need a moment, or the first snapshot reads as mass removal.
	select {
	case <-ctx.Done():
		return
	case <-time.After(20 * time.Second):
	}
	every(ctx, time.Minute, func() {
		if k, ok := s.Builder.Lister.(synced); ok && (!k.Synced("agents") || !k.Synced("policies") || !k.Synced("httproutes") || !k.Synced("pods")) {
			return
		}
		s.fx.record(path, snapOf(inventory(s.Builder.Lister, s.Builder.Scope)))
	})
}

func (s *Server) factoryRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/factory/records", func(w http.ResponseWriter, r *http.Request) {
		name := r.URL.Query().Get("range")
		if _, ok := factoryRanges[name]; !ok {
			name = "24h"
		}
		writeJSON(w, 200, s.records(r.Context(), name))
	})
	mux.HandleFunc("GET /api/factory/config", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, inventory(s.Builder.Lister, s.Builder.Scope))
	})
	mux.HandleFunc("GET /api/factory/snapshots", func(w http.ResponseWriter, _ *http.Request) {
		s.fx.snapMu.Lock()
		defer s.fx.snapMu.Unlock()
		snaps := []Snap{}
		for _, snap := range s.fx.snaps {
			if !s.Builder.Scope.All() {
				items := map[string]string{}
				for key, hash := range snap.Items {
					parts := strings.SplitN(key, "/", 3)
					if len(parts) == 3 && s.Builder.Scope.Has(parts[1]) {
						items[key] = hash
					}
				}
				snap.Items = items
			}
			snaps = append(snaps, snap)
		}
		writeJSON(w, 200, map[string]any{"snapshots": snaps})
	})
	mux.HandleFunc("GET /api/factory/demo", s.demoStatus)
	mux.HandleFunc("POST /api/factory/demo", guard(s.auth.admin(s.demoStart)))
	mux.HandleFunc("POST /api/factory/ask", guard(s.auth.admin(s.ask)))
}
