package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// CallerSource is the workload behind a gateway-bypass or non-agent call.
type CallerSource struct {
	Pod            string    `json:"pod,omitempty"`
	Namespace      string    `json:"namespace,omitempty"`
	OwnerKind      string    `json:"ownerKind,omitempty"`
	Owner          string    `json:"owner,omitempty"`
	ServiceAccount string    `json:"serviceAccount,omitempty"`
	PodIP          string    `json:"podIp,omitempty"`
	Node           string    `json:"node,omitempty"`
	FirstSeen      time.Time `json:"firstSeen"`
	LastSeen       time.Time `json:"lastSeen"`
	Count          int       `json:"count"`
	Gone           bool      `json:"gone,omitempty"`
	Why            string    `json:"why,omitempty"`
	Kubectl        string    `json:"kubectl,omitempty"`
}

type podSight struct {
	IP             string    `json:"ip"`
	UID            string    `json:"uid"`
	Pod            string    `json:"pod"`
	Namespace      string    `json:"namespace"`
	OwnerKind      string    `json:"ownerKind,omitempty"`
	Owner          string    `json:"owner,omitempty"`
	ServiceAccount string    `json:"serviceAccount,omitempty"`
	Node           string    `json:"node,omitempty"`
	First          time.Time `json:"first"`
	Last           time.Time `json:"last"`
	Present        bool      `json:"present"`
	HostNetwork    bool      `json:"hostNetwork,omitempty"`
}

var podCache = struct {
	sync.Mutex
	loaded bool
	at     time.Time
	byUID  map[string]*podSight
}{byUID: map[string]*podSight{}}

func podCachePath() string {
	return filepath.Join(env("DATA_DIR", os.TempDir()), "agent-traffic-pod-ips.json")
}

func loadPodCache() {
	if podCache.loaded {
		return
	}
	podCache.loaded = true
	b, err := os.ReadFile(podCachePath())
	if err != nil {
		return
	}
	var rows []*podSight
	if json.Unmarshal(b, &rows) != nil {
		return
	}
	for _, r := range rows {
		if r != nil && r.UID != "" {
			r.Present = false
			podCache.byUID[r.UID] = r
		}
	}
}

func savePodCache() {
	rows := make([]*podSight, 0, len(podCache.byUID))
	for _, r := range podCache.byUID {
		rows = append(rows, r)
	}
	b, err := json.Marshal(rows)
	if err != nil {
		return
	}
	_ = os.WriteFile(podCachePath(), b, 0o600)
}

func ownerOf(l Lister, pod *unstructured.Unstructured) (string, string) {
	refs, _, _ := unstructured.NestedSlice(pod.Object, "metadata", "ownerReferences")
	if len(refs) == 0 {
		return "", ""
	}
	m, _ := refs[0].(map[string]any)
	kind, _ := m["kind"].(string)
	name, _ := m["name"].(string)
	if kind == "ReplicaSet" {
		ns := pod.GetNamespace()
		for _, rs := range l.List("replicasets") {
			if rs.GetName() != name || rs.GetNamespace() != ns {
				continue
			}
			ors, _, _ := unstructured.NestedSlice(rs.Object, "metadata", "ownerReferences")
			if len(ors) == 0 {
				break
			}
			om, _ := ors[0].(map[string]any)
			if k, _ := om["kind"].(string); k != "" {
				kind = k
			}
			if n, _ := om["name"].(string); n != "" {
				name = n
			}
			break
		}
	}
	return kind, name
}

func refreshPods(l Lister, now time.Time) {
	podCache.Lock()
	defer podCache.Unlock()
	loadPodCache()
	if !podCache.at.IsZero() && now.Sub(podCache.at) < 15*time.Second {
		return
	}
	podCache.at = now
	if l == nil {
		return
	}
	seen := map[string]bool{}
	for _, p := range l.List("pods") {
		ip, _, _ := unstructured.NestedString(p.Object, "status", "podIP")
		if ip == "" {
			continue
		}
		uid := string(p.GetUID())
		if uid == "" {
			uid = p.GetNamespace() + "/" + p.GetName()
		}
		seen[uid] = true
		kind, owner := ownerOf(l, p)
		sa, _, _ := unstructured.NestedString(p.Object, "spec", "serviceAccountName")
		node, _, _ := unstructured.NestedString(p.Object, "spec", "nodeName")
		r := podCache.byUID[uid]
		if r == nil {
			r = &podSight{UID: uid, First: now}
			podCache.byUID[uid] = r
		}
		r.IP, r.Pod, r.Namespace = ip, p.GetName(), p.GetNamespace()
		r.OwnerKind, r.Owner, r.ServiceAccount, r.Node = kind, owner, sa, node
		r.Last, r.Present = now, true
		r.HostNetwork, _, _ = unstructured.NestedBool(p.Object, "spec", "hostNetwork")
	}
	for uid, r := range podCache.byUID {
		if !seen[uid] {
			r.Present = false
		}
	}
	savePodCache()
}

func resolveCaller(l Lister, ip string, at time.Time, logKind string) *CallerSource {
	if ip == "" {
		why := "the egress log has no source address"
		if logKind == "gateway" {
			why = "the gateway log has no source address"
		}
		return &CallerSource{Why: why}
	}
	refreshPods(l, time.Now())
	podCache.Lock()
	defer podCache.Unlock()
	var best *podSight
	matches := 0
	host := false
	for _, r := range podCache.byUID {
		if r.IP != ip {
			continue
		}
		if r.Present {
			matches++
			if r.HostNetwork {
				host = true
			}
		}
		// A pod seen while the server was running covers calls from its first sighting
		// until it disappeared. Calls before the first sighting still match a pod that
		// is present now, because the address was already its own.
		if best == nil {
			best = r
			continue
		}
		if r.Present && !best.Present {
			best = r
			continue
		}
		if r.Present == best.Present && r.Last.After(best.Last) {
			best = r
		}
	}
	if best == nil {
		return &CallerSource{PodIP: ip, Why: "source IP " + ip + " is not a pod on this cluster"}
	}
	if host || matches > 1 {
		return &CallerSource{PodIP: ip, Why: "source IP " + ip + " is a node address shared by host-network pods, so it does not name one workload"}
	}
	out := &CallerSource{
		Pod: best.Pod, Namespace: best.Namespace, OwnerKind: best.OwnerKind, Owner: best.Owner,
		ServiceAccount: best.ServiceAccount, PodIP: ip, Node: best.Node, Gone: !best.Present,
	}
	if best.Pod != "" && best.Namespace != "" {
		ctx := clusterName
		if ctx == "" {
			ctx = "kind-solobot"
		}
		out.Kubectl = "kubectl --context " + ctx + " -n " + best.Namespace + " describe pod " + best.Pod
	}
	if !best.Present {
		out.Why = "pod " + best.Namespace + "/" + best.Pod + " has since gone; named from the saved address mapping"
	}
	return out
}

func callerKey(c *CallerSource) string {
	if c == nil {
		return ""
	}
	if c.Pod != "" {
		return c.Namespace + "/" + c.Pod
	}
	if c.PodIP != "" {
		return "ip:" + c.PodIP
	}
	return "why:" + c.Why
}

func addCaller(r *V5Route, c *CallerSource) {
	if r == nil || c == nil {
		return
	}
	k := callerKey(c)
	for i := range r.Sources {
		if callerKey(&r.Sources[i]) != k {
			continue
		}
		r.Sources[i].Count += c.Count
		if c.FirstSeen.Before(r.Sources[i].FirstSeen) || r.Sources[i].FirstSeen.IsZero() {
			r.Sources[i].FirstSeen = c.FirstSeen
		}
		if c.LastSeen.After(r.Sources[i].LastSeen) {
			r.Sources[i].LastSeen = c.LastSeen
		}
		return
	}
	r.Sources = append(r.Sources, *c)
}

const unknownCallerNS = "Not from an agent (source unknown)"

func workloadID(c CallerSource) string {
	return "workload:" + c.Namespace + "/" + c.Pod
}

func resolvedSource(list []CallerSource) *CallerSource {
	var one *CallerSource
	for i := range list {
		c := &list[i]
		if c.Pod == "" {
			return nil
		}
		if one == nil {
			one = c
			continue
		}
		if one.Namespace != c.Namespace || one.Pod != c.Pod {
			return nil
		}
	}
	return one
}

func placeOutsiders(out *V5) {
	routes := make([]V5Route, 0, len(out.Routes))
	for _, r := range out.Routes {
		if r.Agent != outsiders {
			routes = append(routes, r)
			continue
		}
		if c := resolvedSource(r.Sources); c != nil {
			r.Agent = workloadID(*c)
			routes = append(routes, r)
			continue
		}
		if len(r.Sources) > 1 {
			for _, c := range r.Sources {
				cp := r
				cp.Calls = c.Count
				cp.Sources = []CallerSource{c}
				if c.Pod != "" {
					cp.Agent = workloadID(c)
				}
				routes = append(routes, cp)
			}
			continue
		}
		routes = append(routes, r)
	}
	out.Routes = routes
	for i := range out.Events {
		e := &out.Events[i]
		if e.Agent != outsiders || e.Caller == nil || e.Caller.Pod == "" {
			continue
		}
		e.Agent = workloadID(*e.Caller)
	}
}

func workloadAgents(out *V5, buckets int) []V5Agent {
	seen := map[string]bool{}
	var agents []V5Agent
	unknown := false
	add := func(id string) {
		if id == outsiders {
			unknown = true
			return
		}
		if !strings.HasPrefix(id, "workload:") || seen[id] {
			return
		}
		seen[id] = true
		ns, pod, _ := strings.Cut(strings.TrimPrefix(id, "workload:"), "/")
		agents = append(agents, V5Agent{ID: id, Name: pod, Namespace: ns, Runtime: "workload, not an agent", State: "n/a", Since: -1, Series: make([]int, buckets), Offers: map[string][]string{}, Env: []string{}, GatewayKey: []string{}, Gateway: []string{}})
	}
	for _, r := range out.Routes {
		add(r.Agent)
	}
	for _, e := range out.Events {
		add(e.Agent)
	}
	if unknown {
		agents = append(agents, V5Agent{ID: outsiders, Name: "Not from an agent (source unknown)", Namespace: unknownCallerNS, Runtime: "source not resolved", State: "n/a", Since: -1, Series: make([]int, buckets), Offers: map[string][]string{}, Env: []string{}, GatewayKey: []string{}, Gateway: []string{}})
	}
	return agents
}
