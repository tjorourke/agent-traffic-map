package main

// Additional kagent clusters are read-only. EXTRA_KUBECONFIG names a kubeconfig
// whose contexts are the other clusters; connect-clusters.sh mounts one in the
// pod. Only agent inventory and two named ConfigMaps are read.

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/tools/clientcmd"
	"sigs.k8s.io/yaml"
)

const mountedClusters = "/etc/agent-flow-ui-clusters/config"

type clusterInventory struct {
	Name   string
	Issuer string
	Data   map[string][]*unstructured.Unstructured
}

func (c clusterInventory) List(kind string) []*unstructured.Unstructured { return c.Data[kind] }

type clusterSnapshot struct {
	LocalIssuer string
	Remote      []clusterInventory
	IssuerCalls []Event
}

type clusterCollector struct {
	mu       sync.RWMutex
	local    dynamic.Interface
	path     string
	ch       *ClickHouse
	store    *Store
	scope    Scope
	state    clusterSnapshot
	raw      []byte
	clients  map[string]dynamic.Interface
	lastHist time.Time
}

var configMaps = gvr("", "v1", "configmaps")
var clusterInventoryKinds = []string{"agents", "agenttemplates", "modelconfigs", "mcpservers", "harnesses"}

func normalIssuer(s string) string { return strings.TrimRight(strings.TrimSpace(s), "/") }

func startClusterCollector(ctx context.Context, b *Builder) {
	k, ok := b.Lister.(*kube)
	if !ok {
		return
	}
	path := env("EXTRA_KUBECONFIG", mountedClusters)
	c := &clusterCollector{local: k.client, path: path, ch: b.CH, store: b.Store, scope: b.Scope, clients: map[string]dynamic.Interface{}}
	b.Clusters = c
	go every(ctx, 15*time.Second, func() { c.refresh(ctx) })
}

func readClusterIssuer(ctx context.Context, c dynamic.Interface) (string, error) {
	substrateNS := env("SUBSTRATE_NAMESPACE", "ate-system")
	kagentNS := env("KAGENT_NAMESPACE", "kagent")
	o, err := c.Resource(configMaps).Namespace(substrateNS).Get(ctx, "ate-api-server-envvars", metav1.GetOptions{})
	if err == nil {
		if iss := normalIssuer(str(o.Object, "data", "ATE_API_ACTOR_JWT_ISSUER")); iss != "" {
			return iss, nil
		}
	} else if !apierrors.IsNotFound(err) {
		return "", fmt.Errorf("cannot read Substrate issuer ConfigMap: %s", apiReason(err))
	}
	o, err = c.Resource(configMaps).Namespace(kagentNS).Get(ctx, "kagent-controller", metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return "", errors.New("no actor JWT issuer ConfigMap found")
	}
	if err != nil {
		return "", fmt.Errorf("cannot read kagent issuer ConfigMap: %s", apiReason(err))
	}
	return kagentIssuer(o), nil
}

func apiReason(err error) string {
	var s apierrors.APIStatus
	if errors.As(err, &s) {
		return string(s.Status().Reason)
	}
	return "request failed"
}

func kagentIssuer(o *unstructured.Unstructured) string {
	data, _ := o.Object["data"].(map[string]any)
	for _, v := range data {
		s, _ := v.(string)
		var doc map[string]any
		if yaml.Unmarshal([]byte(s), &doc) == nil {
			if iss := str(doc, "substrate", "actorJwtIssuer"); iss != "" {
				return normalIssuer(iss)
			}
			if iss := str(doc, "config", "substrate", "actorJwtIssuer"); iss != "" {
				return normalIssuer(iss)
			}
		}
	}
	return ""
}

func readInventory(ctx context.Context, c dynamic.Interface, name string) (clusterInventory, error) {
	out := clusterInventory{Name: name, Data: map[string][]*unstructured.Unstructured{}}
	iss, err := readClusterIssuer(ctx, c)
	if err != nil {
		return out, err
	}
	if iss == "" {
		return out, errors.New("actor JWT issuer is not configured")
	}
	out.Issuer = iss
	for _, kind := range clusterInventoryKinds {
		list, err := c.Resource(resources[kind]).Namespace("").List(ctx, metav1.ListOptions{})
		if err != nil {
			if kind != "agents" && apierrors.IsNotFound(err) {
				continue
			}
			return out, fmt.Errorf("cannot list %s: %s", kind, apiReason(err))
		}
		for i := range list.Items {
			out.Data[kind] = append(out.Data[kind], &list.Items[i])
		}
	}
	return out, nil
}

func (c *clusterCollector) snapshot() clusterSnapshot {
	if c == nil {
		return clusterSnapshot{}
	}
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.state
}

// refresh runs in one goroutine; readers only see complete snapshots.
func (c *clusterCollector) refresh(parent context.Context) {
	ctx, cancel := context.WithTimeout(parent, 12*time.Second)
	defer cancel()
	prev := c.snapshot()
	raw, err := os.ReadFile(c.path)
	if errors.Is(err, os.ErrNotExist) && c.path == mountedClusters {
		raw, err = nil, nil
	}
	if err != nil {
		c.store.SetHealth("kubernetes:additional", errors.New("cannot read additional clusters kubeconfig"))
		return
	}
	if len(raw) == 0 && os.Getenv("READ_ISSUER_CONFIG") != "1" {
		if len(prev.Remote) > 0 || prev.LocalIssuer != "" {
			c.mu.Lock()
			c.state = clusterSnapshot{}
			c.mu.Unlock()
		}
		return
	}
	if !bytes.Equal(raw, c.raw) || (len(c.clients) == 0 && len(raw) > 0) {
		clients := map[string]dynamic.Interface{}
		if len(raw) > 0 {
			cfg, e := clientcmd.Load(raw)
			if e != nil {
				c.store.SetHealth("kubernetes:additional", errors.New("invalid additional clusters kubeconfig"))
				return
			}
			for name := range cfg.Contexts {
				r, e := clientcmd.NewNonInteractiveClientConfig(*cfg, name, &clientcmd.ConfigOverrides{}, nil).ClientConfig()
				if e == nil {
					r.Timeout = 5 * time.Second
					clients[name], e = dynamic.NewForConfig(r)
				}
				if e != nil {
					c.store.SetHealth("kubernetes:additional", fmt.Errorf("cannot configure additional cluster %s", name))
					return
				}
			}
		}
		c.clients, c.raw = clients, bytes.Clone(raw)
	}
	next := clusterSnapshot{IssuerCalls: prev.IssuerCalls}
	iss, e := readClusterIssuer(ctx, c.local)
	c.store.SetHealth("kubernetes:issuer", e)
	if e != nil {
		next.LocalIssuer = prev.LocalIssuer
	} else {
		next.LocalIssuer = iss
	}
	names := []string{}
	for name := range c.clients {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		inv, e := readInventory(ctx, c.clients[name], name)
		c.store.SetHealth("kubernetes:"+name, e)
		if e != nil {
			for _, old := range prev.Remote {
				if old.Name == name {
					next.Remote = append(next.Remote, old)
				}
			}
			continue
		}
		if !c.scope.All() {
			for kind, list := range inv.Data {
				kept := []*unstructured.Unstructured{}
				for _, o := range list {
					if c.scope.Has(o.GetNamespace()) {
						kept = append(kept, o)
					}
				}
				inv.Data[kind] = kept
			}
		}
		next.Remote = append(next.Remote, inv)
	}
	if c.ch != nil && c.ch.Configured() && time.Since(c.lastHist) >= 30*time.Second {
		calls, e := c.ch.issuerCalls(ctx)
		c.store.SetHealth("clickhouse:issuers", e)
		if e == nil {
			next.IssuerCalls = calls
			c.lastHist = time.Now()
		} else {
			log.Print("clickhouse issuer history: ", e)
		}
	}
	c.mu.Lock()
	c.state = next
	c.mu.Unlock()
}

// issuerCalls keeps actor identity records independently of the bounded live
// event store, so the seven-day view still draws calls from every cluster.
func (c *ClickHouse) issuerCalls(ctx context.Context) ([]Event, error) {
	now := time.Now()
	sql := "SELECT " + tsColumn + ", TraceId, SpanId, " + jsonColumns("LogAttributes", logAttrs) +
		" FROM otel_logs_json WHERE " + window("Timestamp") +
		" AND notEmpty(toString(LogAttributes.gateway)) AND notEmpty(toString(LogAttributes.agent))" +
		" AND (notEmpty(toString(LogAttributes.issuer)) OR notEmpty(toString(LogAttributes.\x60jwt.iss\x60)))" +
		fmt.Sprintf(" ORDER BY Timestamp DESC LIMIT %d", chRowLimit)
	rows, err := c.query(ctx, sql, map[string]string{
		"from": fmt.Sprint(now.Add(-7 * 24 * time.Hour).UnixNano()),
		"to":   fmt.Sprint(now.Add(time.Minute).UnixNano()),
	})
	if err != nil {
		return nil, err
	}
	out := []Event{}
	seen := map[string]bool{}
	for _, r := range rows {
		f := map[string]string{}
		for k, v := range r {
			f[k] = v
		}
		f["trace.id"], f["span.id"] = r["TraceId"], r["SpanId"]
		f["http.status"], f["http.path"] = r["http.response.status_code"], r["url.path"]
		e, ok := proxyEvent(nanos(r["ts"]), f, "clickhouse")
		if !ok || e.AgentID == "" {
			continue
		}
		// A refused call still names the issuer that signed its verified token.
		if e.Issuer == "" {
			e.Issuer = normalIssuer(orDefault(f["jwt.iss"], f["issuer"]))
		}
		if e.Issuer != "" && !seen[e.ID] {
			seen[e.ID] = true
			out = append(out, e)
		}
	}
	return out, nil
}

func sameInstance(a, b string) bool {
	return a != "" && b != "" && normalIssuer(a) == normalIssuer(b)
}

func remoteAgentID(name, issuer string) string { return name + "@" + shortInstance(issuer) }

// withClusters restores recorded issuers and gives each remote cluster's calls
// and lifecycle records their own agent ID before the model is built.
func withClusters(in v5Input) v5Input {
	s := in.clusters
	if s.LocalIssuer == "" && len(s.Remote) == 0 {
		return in
	}
	local := normalIssuer(orDefault(os.Getenv("LOCAL_ISSUER"), s.LocalIssuer))
	bySpan := map[string]Event{}
	byTrace := map[[2]string]Event{}
	ambiguous := map[[2]string]bool{}
	for _, e := range s.IssuerCalls {
		bySpan[e.ID] = e
		k := [2]string{e.TraceID, e.FlowType}
		if old, ok := byTrace[k]; ok && (old.Issuer != e.Issuer || old.AgentID != e.AgentID) {
			ambiguous[k] = true
		}
		byTrace[k] = e
	}
	events := slices.Clone(in.events)
	found := map[string]bool{}
	for i := range events {
		e := &events[i]
		if !strings.HasPrefix(e.Hop, "agent>gateway") {
			continue
		}
		h, ok := bySpan[e.ID]
		if !ok && e.TraceID != "" {
			k := [2]string{e.TraceID, e.FlowType}
			if !ambiguous[k] {
				var candidate Event
				candidate, ok = byTrace[k]
				if ok && candidate.AgentID == e.AgentID {
					h = candidate
				} else {
					ok = false
				}
			}
		}
		if ok {
			found[h.ID] = true
			if e.Issuer == "" {
				e.Issuer, e.IssuerType = h.Issuer, h.IssuerType
			}
			if e.AgentUID == "" {
				e.AgentUID = h.AgentUID
			}
			if e.AgentSession == "" {
				e.AgentSession = h.AgentSession
			}
		}
	}
	for _, h := range s.IssuerCalls {
		if !found[h.ID] {
			events = append(events, h)
		}
	}
	sort.SliceStable(events, func(i, j int) bool { return events[i].Ts.Before(events[j].Ts) })

	type target struct{ id, agent string }
	traces := map[string]target{}
	sessions := map[string]target{}
	for i := range events {
		e := &events[i]
		if e.AgentID == "" || e.Issuer == "" {
			continue
		}
		for _, c := range s.Remote {
			if sameInstance(c.Issuer, e.Issuer) && !sameInstance(local, e.Issuer) {
				_, name, ok := strings.Cut(e.AgentID, "/")
				if ok && name != "" {
					id := remoteAgentID(name, c.Issuer)
					t := target{id: id, agent: name}
					if e.TraceID != "" {
						traces[e.TraceID] = t
					}
					if e.Session != "" {
						sessions[e.Session] = t
					}
					e.Actor = id
				}
				break
			}
		}
	}
	for i := range events {
		e := &events[i]
		if e.Issuer != "" && e.AgentID != "" {
			continue
		}
		t, ok := traces[e.TraceID]
		if !ok || e.TraceID == "" {
			t, ok = sessions[e.Session]
			ok = ok && e.Session != ""
		}
		if ok && e.Actor == t.agent {
			e.Actor = t.id
		}
	}
	in.events = events
	in.clusters.LocalIssuer = local
	return in
}

func addRemoteInventory(in v5Input, agents map[string]*V5Agent) {
	for _, c := range in.clusters.Remote {
		if sameInstance(c.Issuer, in.clusters.LocalIssuer) {
			continue
		}
		identitySpecs := identities(c)
		offers, reaches, _ := specs(c)
		harnesses := map[string]string{}
		for _, h := range c.List("harnesses") {
			if n := str(h.Object, "spec", "substrate", "workerPoolRef", "name"); n != "" {
				harnesses[h.GetNamespace()+"/"+h.GetName()] = h.GetNamespace() + "/" + n
			}
		}
		for _, o := range c.List("agents") {
			subject := o.GetNamespace() + "/" + o.GetName()
			spec := identitySpecs[subject]
			id := remoteAgentID(o.GetName(), c.Issuer)
			state := "Ready"
			accepted, has := conditionTrue(o.Object, "Accepted")
			ready, hasReady := conditionTrue(o.Object, "Ready")
			if (has && accepted != "True") || !hasReady {
				state = "Pending"
			} else if ready != "True" {
				state = "Initialising"
			}
			x := &V5Agent{ID: id, Name: o.GetName(), Namespace: o.GetNamespace(), Runtime: "kagent on Agent Substrate",
				Issuer: c.Issuer, Instance: shortInstance(c.Issuer), State: state, Since: -1, Series: make([]int, buckets),
				Pool:   harnesses[o.GetNamespace()+"/"+str(o.Object, "spec", "harnessRef", "name")],
				Offers: offers[o.GetName()], Env: []string{}, GatewayKey: []string{}, Gateway: reaches[o.GetName()],
				Identity: &V5Identity{Subject: subject, UID: string(o.GetUID()), Issuer: c.Issuer, ModelConfig: spec.ModelConfig,
					LLMAuth: spec.LLMAuth, Audiences: orEmpty(spec.Audiences), Gateway: spec.Gateway,
					Limits: limitsFor(spec, subject, o.GetNamespace(), in.external), mcpAudiences: spec.MCPAudiences}}
			if x.Offers == nil {
				x.Offers = map[string][]string{}
			}
			if x.Gateway == nil {
				x.Gateway = []string{}
			}
			agents[id] = x
		}
	}
}
