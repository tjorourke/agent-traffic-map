package main

// Gateways outside the cluster (agentgateway only). They are registered in the
// ConfigMap agent-flow-ui/external-gateways, each with the Secret that holds the
// bearer token for its read-only admin path. The server reads them; the browser
// never sees an admin URL's answer unfiltered, or a token.

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"sigs.k8s.io/yaml"
)

const gatewayConfigMap = "external-gateways"

// gatewayNamespace is the app's own namespace, where the registry and its Secrets are.
var gatewayNamespace = env("POD_NAMESPACE", "agent-flow-ui")

// SecretRef names one key of a Secret in the app's own namespace.
type SecretRef struct {
	Name string `json:"name"`
	Key  string `json:"key"`
}

// ExternalGateway is one entry of the ConfigMap.
type ExternalGateway struct {
	Name       string    `json:"name"`
	TrafficURL string    `json:"trafficUrl"`
	AdminURL   string    `json:"adminUrl"`
	Token      SecretRef `json:"tokenSecret"`
	// TrafficURLs are other addresses the cluster's pods call it on. The gateway's
	// own listener ports are read from its summary, so these only matter while the
	// summary cannot be read, or for a second host name.
	TrafficURLs []string `json:"trafficUrls,omitempty"`
	// Listeners and Keys say which of the gateway's traffic is the cluster's: the
	// listener names, and the API key names its model calls arrive with. Empty
	// means all of it.
	Listeners []string `json:"listeners,omitempty"`
	Keys      []string `json:"keys,omitempty"`
	// ServiceName is the OpenTelemetry service name the gateway's spans carry, when
	// it is not the gateway's name. It tells two gateways' records apart.
	ServiceName string `json:"serviceName,omitempty"`
	// UIURL is where a person opens the gateway's own web UI, when it has one. It
	// is only ever a link in the page: this server never calls it.
	UIURL string `json:"uiUrl,omitempty"`
}

// The summary is names, kinds and counters. No header, key, key hash or URL path
// from the gateway's configuration is carried. The one part that carries values is
// LLM: the numbers of the model listener's rate limits and budgets, and what each
// is keyed on.
type AGWRoute struct {
	Name     string   `json:"name"`
	Backends []string `json:"backends,omitempty"`
	Policies []string `json:"policies,omitempty"`
	// ToolRule is set when the route's MCP backend carries tool rules, and Tools
	// holds the tool names those rules allow by name. Names only.
	ToolRule bool     `json:"toolRule,omitempty"`
	Tools    []string `json:"tools,omitempty"`
}

type AGWListener struct {
	Host   string     `json:"host,omitempty"`
	Port   string     `json:"port"`
	Name   string     `json:"name"`
	Routes []AGWRoute `json:"routes"`
}

type AGWBackend struct {
	Name     string   `json:"name"`
	Kind     string   `json:"kind"`
	Targets  []string `json:"targets,omitempty"`
	Policies []string `json:"policies,omitempty"`
}

type AGWPolicy struct {
	Target string   `json:"target"`
	Kinds  []string `json:"kinds"`
}

type AGWCount struct {
	Listener string  `json:"listener,omitempty"`
	Route    string  `json:"route,omitempty"`
	Status   string  `json:"status,omitempty"`
	Reason   string  `json:"reason,omitempty"`
	Model    string  `json:"model,omitempty"`
	Type     string  `json:"type,omitempty"`
	Method   string  `json:"method,omitempty"`
	Tool     string  `json:"tool,omitempty"`
	Count    float64 `json:"count"`
}

// AGWRateRule is one local rate limit of the model listener: so many requests
// or tokens per interval, counted per value of Key (a CEL expression).
type AGWRateRule struct {
	Type     string `json:"type"` // requests | tokens
	Max      int64  `json:"max"`
	PerFill  int64  `json:"perFill"`
	Interval string `json:"interval"`
	Key      string `json:"key,omitempty"`
}

// AGWBudget is one budget: an amount per rolling window for a subject. The
// subject is one attribute and the value it must have, "*" being every value.
type AGWBudget struct {
	Name    string            `json:"name"`
	Subject map[string]string `json:"subject"`
	Unit    string            `json:"unit"`
	Amount  int64             `json:"amount"`
	Window  string            `json:"window"`
	Action  string            `json:"action,omitempty"`
}

// AGWLLM is how the model listener authenticates and limits callers. Keys holds
// API key names only; a key or its hash is never read into it.
type AGWLLM struct {
	Require    []string `json:"requireAuthentication"`
	JWTMode    string   `json:"jwtMode,omitempty"`
	Issuers    []string `json:"issuers"`
	Audiences  []string `json:"audiences"`
	KeyMode    string   `json:"apiKeyMode,omitempty"`
	Keys       []string `json:"keys"`
	Attributes []string `json:"attributes"` // names of config.standardAttributes
	// Plugins holds the names of the listener's plugins, and nothing of their settings.
	Plugins []string `json:"plugins"`
	// NamespaceRule is set when an authorisation rule only admits an agent whose
	// resolved namespace equals its token's atespace. The rule's text is not kept.
	NamespaceRule bool          `json:"namespaceRule,omitempty"`
	RateLimits    []AGWRateRule `json:"rateLimits"`
	Budgets       []AGWBudget   `json:"budgets"`
}

type AGWSummary struct {
	Version   string        `json:"version,omitempty"`
	LLM       *AGWLLM       `json:"llm,omitempty"`
	Listeners []AGWListener `json:"listeners"`
	Backends  []AGWBackend  `json:"backends"`
	Policies  []AGWPolicy   `json:"policies"`
	Requests  []AGWCount    `json:"requests"`
	Tokens    []AGWCount    `json:"tokens"`
	MCP       []AGWCount    `json:"mcp"`
	StartedAt *time.Time    `json:"startedAt,omitempty"`
}

func asMap(v any) map[string]any { m, _ := v.(map[string]any); return m }

func keysOf(m map[string]any, skip ...string) []string {
	out := []string{}
	for k := range m {
		if !slices.Contains(skip, k) {
			out = append(out, k)
		}
	}
	sort.Strings(out)
	return out
}

// policyKinds reduces a policy object to the names of what it does.
func policyKinds(p map[string]any) []string {
	out := []string{}
	for _, section := range []string{"traffic", "frontend", "backend"} {
		out = append(out, keysOf(asMap(p[section]), "phase")...)
	}
	if len(out) == 0 {
		out = keysOf(p, "phase")
	}
	return out
}

// hostOnly keeps the host and port of a target and nothing else.
func hostOnly(s string) string {
	if u, err := url.Parse(s); err == nil && u.Host != "" {
		return u.Host
	}
	s, _, _ = strings.Cut(s, "/")
	if i := strings.LastIndex(s, "@"); i >= 0 {
		s = s[i+1:]
	}
	return s
}

// parseConfigDump projects agentgateway's /config_dump onto the summary.
func parseConfigDump(raw []byte, s *AGWSummary) error {
	var d struct {
		Binds []struct {
			Address   string `json:"address"`
			Listeners map[string]struct {
				Name   string `json:"listenerName"`
				Routes map[string]struct {
					Name           string           `json:"name"`
					Backends       []map[string]any `json:"backends"`
					InlinePolicies []map[string]any `json:"inlinePolicies"`
				} `json:"routes"`
			} `json:"listeners"`
		} `json:"binds"`
		Backends []map[string]any `json:"backends"`
		Policies []struct {
			Target map[string]any `json:"target"`
			Policy map[string]any `json:"policy"`
		} `json:"policies"`
		Version map[string]any `json:"version"`
	}
	if err := json.Unmarshal(raw, &d); err != nil {
		return fmt.Errorf("config_dump: %w", err)
	}
	s.Version, _ = d.Version["version"].(string)
	for _, b := range d.Binds {
		host, port, _ := net.SplitHostPort(b.Address)
		for _, l := range b.Listeners {
			x := AGWListener{Host: host, Port: port, Name: l.Name, Routes: []AGWRoute{}}
			for _, r := range l.Routes {
				rt := AGWRoute{Name: r.Name}
				for _, p := range r.InlinePolicies {
					rt.Policies = append(rt.Policies, keysOf(p)...)
				}
				for _, be := range r.Backends {
					if n, ok := be["backend"].(string); ok {
						rt.Backends = append(rt.Backends, n)
					}
					list, _ := be["inlinePolicies"].([]any)
					for _, x := range list {
						p := asMap(x)
						for _, k := range keysOf(p) {
							if !slices.Contains(rt.Policies, k) {
								rt.Policies = append(rt.Policies, k)
							}
						}
						if authz := asMap(p["mcpAuthorization"]); authz != nil {
							rt.ToolRule = true
							allow, _ := asMap(authz["rules"])["allow"].([]any)
							for _, e := range allow {
								rule, _ := e.(string)
								rt.Tools = append(rt.Tools, toolNames(rule)...)
							}
						}
					}
				}
				x.Routes = append(x.Routes, rt)
			}
			sort.Slice(x.Routes, func(i, j int) bool { return x.Routes[i].Name < x.Routes[j].Name })
			s.Listeners = append(s.Listeners, x)
		}
	}
	sort.Slice(s.Listeners, func(i, j int) bool { return s.Listeners[i].Port < s.Listeners[j].Port })
	for _, b := range d.Backends {
		var kinds []string
		list, _ := b["inlinePolicies"].([]any)
		for _, x := range list {
			for _, k := range keysOf(asMap(x)) {
				if k == "ai" {
					// Only the names of what the AI policy does, such as promptGuard.
					for _, a := range keysOf(asMap(asMap(x)["ai"])) {
						if !slices.Contains(kinds, a) {
							kinds = append(kinds, a)
						}
					}
				} else if !slices.Contains(kinds, k) {
					kinds = append(kinds, k)
				}
			}
		}
		for kind, v := range asMap(b["backend"]) {
			m := asMap(v)
			name, _ := m["name"].(string)
			x := AGWBackend{Name: name, Kind: kind, Policies: kinds}
			switch t := m["target"].(type) {
			case string:
				x.Targets = []string{hostOnly(t)}
			case map[string]any:
				for _, k := range []string{"targets", "providers"} {
					list, _ := t[k].([]any)
					for _, e := range list {
						em := asMap(e)
						if n, ok := em["name"].(string); ok {
							x.Targets = append(x.Targets, n)
						}
						for n := range asMap(em["active"]) {
							x.Targets = append(x.Targets, n)
						}
					}
				}
			}
			sort.Strings(x.Targets)
			s.Backends = append(s.Backends, x)
		}
	}
	for _, p := range d.Policies {
		target := []string{}
		for kind, v := range p.Target {
			m := asMap(v)
			n := ""
			for _, k := range []string{"listenerName", "routeName", "name", "gatewayName"} {
				if x, ok := m[k].(string); ok && x != "" {
					n = x
					break
				}
			}
			target = append(target, strings.TrimSpace(kind+" "+n))
		}
		sort.Strings(target)
		s.Policies = append(s.Policies, AGWPolicy{Target: strings.Join(target, ", "), Kinds: policyKinds(p.Policy)})
	}
	return nil
}

// parseLLMConfig projects the model listener's part of agentgateway's /api/config
// (the configuration as written) onto the summary. Only the fields named here are
// decoded, so a key hash or a client secret in the file is never held.
func parseLLMConfig(raw []byte, s *AGWSummary) error {
	var d struct {
		Config struct {
			StandardAttributes map[string]any `json:"standardAttributes"`
		} `json:"config"`
		LLM *struct {
			Budgets []struct {
				Name    string            `json:"name"`
				Subject map[string]string `json:"subject"`
				Limit   struct {
					Unit   string  `json:"unit"`
					Amount float64 `json:"amount"`
				} `json:"limit"`
				Window struct {
					Rolling string `json:"rolling"`
				} `json:"window"`
				Action string `json:"onBudgetExceeded"`
			} `json:"budgets"`
			Policies struct {
				Plugins []struct {
					Name string `json:"name"`
				} `json:"plugins"`
				Authorization struct {
					Rules []string `json:"rules"`
				} `json:"authorization"`
				Require []string `json:"requireAuthentication"`
				JWT     *struct {
					Mode      string `json:"mode"`
					Providers []struct {
						Issuer    string   `json:"issuer"`
						Audiences []string `json:"audiences"`
					} `json:"providers"`
				} `json:"jwtAuth"`
				APIKey *struct {
					Mode string `json:"mode"`
					Keys []struct {
						Metadata struct {
							Name string `json:"name"`
						} `json:"metadata"`
					} `json:"keys"`
				} `json:"apiKey"`
				RateLimit []struct {
					Max      float64 `json:"maxTokens"`
					PerFill  float64 `json:"tokensPerFill"`
					Interval string  `json:"fillInterval"`
					Type     string  `json:"type"`
					Key      string  `json:"key"`
				} `json:"localRateLimit"`
			} `json:"policies"`
		} `json:"llm"`
	}
	if err := json.Unmarshal(raw, &d); err != nil {
		return fmt.Errorf("api/config: %w", err)
	}
	readListenerConfig(raw, s)
	if d.LLM == nil {
		return nil
	}
	x := &AGWLLM{Require: orEmpty(d.LLM.Policies.Require), Issuers: []string{}, Audiences: []string{}, Keys: []string{},
		Attributes: keysOf(d.Config.StandardAttributes), Plugins: []string{}, RateLimits: []AGWRateRule{}, Budgets: []AGWBudget{}}
	for _, p := range d.LLM.Policies.Plugins {
		if p.Name != "" {
			x.Plugins = addUnique(x.Plugins, p.Name)
		}
	}
	for _, rule := range d.LLM.Policies.Authorization.Rules {
		x.NamespaceRule = x.NamespaceRule || celNamespace.MatchString(rule)
	}
	if j := d.LLM.Policies.JWT; j != nil {
		x.JWTMode = j.Mode
		for _, p := range j.Providers {
			x.Issuers = addUnique(x.Issuers, p.Issuer)
			for _, a := range p.Audiences {
				x.Audiences = addUnique(x.Audiences, a)
			}
		}
	}
	if k := d.LLM.Policies.APIKey; k != nil {
		x.KeyMode = k.Mode
		for _, e := range k.Keys {
			if e.Metadata.Name != "" {
				x.Keys = addUnique(x.Keys, e.Metadata.Name)
			}
		}
	}
	for _, r := range d.LLM.Policies.RateLimit {
		x.RateLimits = append(x.RateLimits, AGWRateRule{Type: orDefault(r.Type, "requests"), Max: int64(r.Max), PerFill: int64(r.PerFill), Interval: r.Interval, Key: r.Key})
	}
	for _, b := range d.LLM.Budgets {
		x.Budgets = append(x.Budgets, AGWBudget{Name: b.Name, Subject: b.Subject, Unit: strings.ToLower(b.Limit.Unit), Amount: int64(b.Limit.Amount), Window: b.Window.Rolling, Action: b.Action})
	}
	s.LLM = x
	return nil
}

var metricLine = regexp.MustCompile(`^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(.*)\})?\s+([0-9.eE+-]+)`)
var metricLabel = regexp.MustCompile(`([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"`)

// parseMetrics keeps four counters and only the labels shown.
func parseMetrics(raw []byte, s *AGWSummary) {
	sums := map[string]map[AGWCount]float64{"r": {}, "t": {}, "m": {}}
	for _, line := range strings.Split(string(raw), "\n") {
		m := metricLine.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		name := m[1]
		if name != "agentgateway_requests_total" && name != "agentgateway_gen_ai_client_token_usage_sum" && name != "agentgateway_mcp_requests_total" {
			continue
		}
		l := map[string]string{}
		for _, x := range metricLabel.FindAllStringSubmatch(m[3], -1) {
			l[x[1]] = x[2]
		}
		v, err := strconv.ParseFloat(m[4], 64)
		if err != nil {
			continue
		}
		switch name {
		case "agentgateway_requests_total":
			sums["r"][AGWCount{Listener: l["listener"], Route: l["route"], Status: l["status"], Reason: l["reason"]}] += v
		case "agentgateway_gen_ai_client_token_usage_sum":
			sums["t"][AGWCount{Model: orDefault(l["gen_ai_request_model"], l["gen_ai_response_model"]), Type: l["gen_ai_token_type"]}] += v
		default:
			sums["m"][AGWCount{Method: l["method"], Tool: orDefault(l["resource"], l["tool"])}] += v
		}
	}
	flat := func(m map[AGWCount]float64) []AGWCount {
		out := []AGWCount{}
		for k, v := range m {
			k.Count = v
			out = append(out, k)
		}
		sort.Slice(out, func(i, j int) bool {
			if out[i].Count != out[j].Count {
				return out[i].Count > out[j].Count
			}
			a, _ := json.Marshal(out[i])
			b, _ := json.Marshal(out[j])
			return string(a) < string(b)
		})
		return out
	}
	s.Requests, s.Tokens, s.MCP = flat(sums["r"]), flat(sums["t"]), flat(sums["m"])
}

func newSummary() *AGWSummary {
	return &AGWSummary{Listeners: []AGWListener{}, Backends: []AGWBackend{}, Policies: []AGWPolicy{}, Requests: []AGWCount{}, Tokens: []AGWCount{}, MCP: []AGWCount{}}
}

var gatewayHTTP = &http.Client{CheckRedirect: followSameHost, Timeout: 8 * time.Second}

func httpGet(ctx context.Context, u, token string) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return 0, nil, err
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := gatewayHTTP.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 16<<20))
	return res.StatusCode, b, err
}

// readSummary asks a gateway's admin URL: /summary from the read-only proxy, or
// /config_dump from an admin API that is reachable directly.
func readSummary(ctx context.Context, admin, token string) (*AGWSummary, error) {
	base := strings.TrimRight(admin, "/")
	code, body, err := httpGet(ctx, base+"/summary", token)
	if err != nil {
		return nil, fmt.Errorf("admin URL not reachable")
	}
	s := newSummary()
	switch code {
	case 200:
		return s, json.Unmarshal(body, s)
	case 404:
		code, body, err = httpGet(ctx, base+"/config_dump", token)
		if err != nil || code != 200 {
			return nil, fmt.Errorf("config_dump answered %d", code)
		}
		if err := parseConfigDump(body, s); err != nil {
			return nil, err
		}
		// Best effort: a gateway without /api/config still has its routes read.
		if code, body, err := httpGet(ctx, base+"/api/config", token); err == nil && code == 200 {
			_ = parseLLMConfig(body, s)
		}
		return s, nil
	}
	return nil, fmt.Errorf("admin URL answered %d", code)
}

// GatewayState is a registered gateway and what could be read from it.
type GatewayState struct {
	ExternalGateway
	Error   string      `json:"error,omitempty"`
	Summary *AGWSummary `json:"summary,omitempty"`
	// lastPorts are the listener ports of the last summary that was read, kept so
	// that one failed read does not turn the gateway's listeners into strangers.
	lastPorts []string
	local     bool
}

// listenerPorts are the ports the gateway itself reports a listener on: from its
// summary, or from the last one that could be read.
func (g GatewayState) listenerPorts() []string {
	if g.Summary == nil {
		return g.lastPorts
	}
	out := []string{}
	for _, l := range g.Summary.Listeners {
		if l.Port != "" {
			out = addUnique(out, l.Port)
		}
	}
	return out
}

type externalCache struct {
	mu    sync.Mutex
	at    time.Time
	list  []GatewayState
	err   string
	ports map[string][]string // gateway name -> listener ports of its last good summary
}

// Reads the registry and each gateway, reusing an answer a few seconds old.
func (b *Builder) external(ctx context.Context) ([]GatewayState, string) {
	return b.externalWithin(ctx, 15*time.Second)
}

func (b *Builder) externalWithin(ctx context.Context, age time.Duration) ([]GatewayState, string) {
	k, ok := b.Lister.(*kube)
	if !ok {
		return []GatewayState{}, "no cluster client"
	}
	c := &b.ext
	c.mu.Lock()
	defer c.mu.Unlock()
	if time.Since(c.at) < age {
		return c.list, c.err
	}
	c.at, c.err = time.Now(), ""
	// Read the mounted configuration independently of website registry access.
	c.list = slices.DeleteFunc(slices.Clone(c.list), func(g GatewayState) bool { return g.local })
	local := mountedGateway()
	if local != nil {
		c.list = append(c.list, *local)
	}
	defer func() {
		r := buildRegistry(c.list)
		r.cluster(b.Lister, b.Scope)
		r.resolve(ctx, net.DefaultResolver.LookupHost)
		rememberClusterGateways(r.clusterNames)
		registry.Store(r)
	}()
	cm, err := k.client.Resource(schema.GroupVersionResource{Version: "v1", Resource: "configmaps"}).Namespace(gatewayNamespace).Get(ctx, gatewayConfigMap, metav1.GetOptions{})
	if err != nil {
		c.err = "ConfigMap " + gatewayNamespace + "/" + gatewayConfigMap + " not readable"
		return c.list, c.err
	}
	var reg []ExternalGateway
	if err := json.Unmarshal([]byte(str(cm.Object, "data", "gateways.json")), &reg); err != nil {
		c.err = "gateways.json is not a JSON list"
		return c.list, c.err
	}
	c.list = []GatewayState{}
	if local != nil {
		c.list = append(c.list, *local)
	}
	for _, g := range reg {
		st := GatewayState{ExternalGateway: g}
		token := ""
		if g.Token.Name != "" {
			sec, err := k.client.Resource(schema.GroupVersionResource{Version: "v1", Resource: "secrets"}).Namespace(gatewayNamespace).Get(ctx, g.Token.Name, metav1.GetOptions{})
			if err == nil {
				v, derr := base64.StdEncoding.DecodeString(str(sec.Object, "data", g.Token.Key))
				token, err = strings.TrimSpace(string(v)), derr
			}
			if err != nil || token == "" {
				st.Error = "the admin Secret could not be read"
			}
		}
		if st.Error == "" && g.AdminURL != "" {
			if s, err := readSummary(ctx, g.AdminURL, token); err != nil {
				st.Error = err.Error()
			} else {
				st.Summary = s
			}
		}
		if c.ports == nil {
			c.ports = map[string][]string{}
		}
		if st.Summary != nil {
			c.ports[g.Name] = st.listenerPorts()
		} else {
			st.lastPorts = c.ports[g.Name]
		}
		c.list = append(c.list, st)
	}

	return c.list, c.err
}

// adminProxy is the read-only front of an admin API that has no sign-in: GET
// /summary only, with a bearer token checked against its SHA-256. It runs beside
// the gateway, holds no token and returns no configuration value.
func adminProxy() {
	want, err := hex.DecodeString(os.Getenv("TOKEN_SHA256"))
	if err != nil || len(want) != sha256.Size {
		log.Fatal("TOKEN_SHA256 must be the hex SHA-256 of the bearer token")
	}
	admin, stats := os.Getenv("UPSTREAM_ADMIN"), os.Getenv("UPSTREAM_STATS")
	if admin == "" {
		log.Fatal("UPSTREAM_ADMIN is required")
	}
	h := adminProxyHandler(want, admin, stats)
	srv := &http.Server{Addr: env("LISTEN", ":8080"), Handler: h, ReadHeaderTimeout: 5 * time.Second}
	log.Printf("admin-proxy listening on %s", srv.Addr)
	log.Fatal(srv.ListenAndServe())
}

func adminProxyHandler(want []byte, admin, stats string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			writeJSON(w, 200, map[string]string{"status": "ok"})
			return
		}
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		got := sha256.Sum256([]byte(token))
		if !ok || subtle.ConstantTimeCompare(got[:], want) != 1 {
			fail(w, http.StatusUnauthorized, fmt.Errorf("bearer token required"))
			return
		}
		if r.Method != http.MethodGet {
			fail(w, http.StatusMethodNotAllowed, fmt.Errorf("read only"))
			return
		}
		if r.URL.Path != "/summary" {
			// A plain 404 would send the app to /config_dump, which is never served.
			fail(w, http.StatusForbidden, fmt.Errorf("only /summary is served"))
			return
		}
		s := newSummary()
		code, body, err := httpGet(r.Context(), admin+"/config_dump", "")
		if err != nil || code != 200 || parseConfigDump(body, s) != nil {
			fail(w, http.StatusBadGateway, fmt.Errorf("the gateway's admin API did not answer"))
			return
		}
		if code, body, err := httpGet(r.Context(), stats+"/metrics", ""); err == nil && code == 200 {
			parseMetrics(body, s)
		}
		// The model listener's limits, budgets and key names. Left out when the
		// gateway does not serve its configuration.
		if code, body, err := httpGet(r.Context(), admin+"/api/config", ""); err == nil && code == 200 {
			_ = parseLLMConfig(body, s)
		}
		writeJSON(w, 200, s)
	})
}

// Read only listener metadata. The configuration itself must never reach the UI.
func readListenerConfig(raw []byte, s *AGWSummary) {
	type listener struct {
		Name     string      `json:"name"`
		Hostname string      `json:"hostname"`
		Port     json.Number `json:"port"`
	}
	type bind struct {
		Address   string      `json:"address"`
		Port      json.Number `json:"port"`
		Listeners []listener  `json:"listeners"`
	}
	var cfg struct {
		Binds []bind `json:"binds"`
		LLM   *bind  `json:"llm"`
	}
	if json.Unmarshal(raw, &cfg) != nil {
		return
	}
	if cfg.LLM != nil {
		cfg.Binds = append(cfg.Binds, *cfg.LLM)
	}
	for _, b := range cfg.Binds {
		host, port := b.Address, b.Port.String()
		if h, p, err := net.SplitHostPort(host); err == nil {
			host, port = h, p
		}
		if len(b.Listeners) == 0 {
			b.Listeners = []listener{{}}
		}
		for _, l := range b.Listeners {
			p := orDefault(l.Port.String(), port)
			if p == "" {
				continue
			}
			h := orDefault(l.Hostname, host)
			if !slices.ContainsFunc(s.Listeners, func(x AGWListener) bool {
				return x.Port == p && (l.Name == "" || x.Name == l.Name) && (h == "" || h == x.Host)
			}) {
				s.Listeners = append(s.Listeners, AGWListener{Name: l.Name, Port: p, Host: h, Routes: []AGWRoute{}})
			}
		}
	}
}

func mountedGateway() *GatewayState {
	path := os.Getenv("STANDALONE_CONFIG")
	if path == "" {
		return nil
	}
	g := &GatewayState{local: true, ExternalGateway: ExternalGateway{Name: env("STANDALONE_NAME", "standalone"), TrafficURL: os.Getenv("STANDALONE_TRAFFIC_URL")}}
	raw, err := os.ReadFile(path)
	if err == nil {
		var body []byte
		body, err = yaml.YAMLToJSON(raw)
		if err == nil {
			s := newSummary()
			err = parseLLMConfig(body, s)
			if err == nil {
				g.Summary = s
			}
		}
	}
	if err != nil {
		g.Error = "Standalone listener configuration unreadable"
	}
	return g
}
