package main

// The fleet part of GET /api/status (?fleet=1): every agent and the worker
// pools, for the phone app's Agents and Workers tabs. It is a small projection
// of the model the web page draws (buildV5), so the phone and the dashboard
// cannot disagree about an agent's state, its counts or a pool's slots.

import (
	"context"
	"slices"
	"strings"
	"time"
)

const fleetEvents = 8 // newest events kept per agent

type FleetEvent struct {
	At     time.Time `json:"at"`
	Kind   string    `json:"kind"` // allowed | denied | bypass | lifecycle
	Title  string    `json:"title"`
	Detail string    `json:"detail"`
}

type FleetAgent struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	// State is the badge the Agents panel shows: running, suspended, idle,
	// starting, pending or unknown.
	State  string `json:"state"`
	Pool   string `json:"pool,omitempty"`
	Worker string `json:"worker,omitempty"`
	// SinceMinutes is how long ago the last resume or suspend was recorded, -1 when none was.
	SinceMinutes  int          `json:"sinceMinutes"`
	Requests      int          `json:"requests"`
	Denied        int          `json:"denied"`
	Bypass        int          `json:"bypass"`
	Series        []int        `json:"series"` // requests over the window, oldest first
	Events        []FleetEvent `json:"events"` // newest first
	Credential    string       `json:"credential,omitempty"`
	ToolsUsed     *bool        `json:"toolsUsed,omitempty"`
	EgressAllowed bool         `json:"egressAllowed,omitempty"`
	EgressDenied  bool         `json:"egressDenied,omitempty"`
	Link          string       `json:"link"`
}

type FleetWorker struct {
	ID     string   `json:"id"`
	Slots  int64    `json:"slots"`
	Used   int64    `json:"used"`
	Agents []string `json:"agents"`
}

type FleetPool struct {
	ID      string        `json:"id"`
	Runtime string        `json:"runtimeClass"`
	Slots   int64         `json:"slots"`
	Used    int64         `json:"used"`
	Workers []FleetWorker `json:"workers"`
}

type StatusFleet struct {
	Agents []FleetAgent `json:"agents"`
	Pools  []FleetPool  `json:"pools"`
}

// fleetState is agentState in web/public/v5/typeahead.js: an agent with a
// running sandbox is running, one whose sandboxes are all suspended is
// suspended, and one with no sandbox at all is idle.
func fleetState(a V5Agent) string {
	if a.Running {
		return "running"
	}
	switch strings.ToLower(a.State) {
	case "ready":
		return "idle"
	case "", "idle", "suspended", "snapshotting", "suspending":
		return "suspended"
	case "solving":
		return "running"
	case "initialising", "starting", "resuming":
		return "starting"
	case "pending":
		return "pending"
	}
	return "unknown"
}

var fleetKinds = [...]string{"allowed", "denied", "bypass", "lifecycle"}

func fleetCred(a V5Agent) string {
	if a.Creds > 0 {
		return "injected"
	}
	if a.Identity != nil && a.Identity.LLMAuth == authDirect {
		return "not_injected"
	}
	return "unknown"
}

func fleetOf(v V5) StatusFleet {
	out := StatusFleet{Agents: []FleetAgent{}, Pools: []FleetPool{}}
	at := map[string]int{}
	for _, a := range v.Agents {
		if a.ID == outsiders {
			continue
		}
		at[a.ID] = len(out.Agents)
		out.Agents = append(out.Agents, FleetAgent{Name: a.Name, Namespace: a.Namespace, State: fleetState(a), Pool: a.Pool, Worker: a.Worker,
			SinceMinutes: a.Since, Series: slices.Clone(a.Series), Events: []FleetEvent{}, Credential: fleetCred(a), Link: statusLink(a.Name, a.Namespace)})
	}
	for _, r := range v.Routes {
		i, ok := at[r.Agent]
		if !ok {
			continue
		}
		a := &out.Agents[i]
		a.Requests += r.Calls
		if r.Denied != nil {
			a.Denied += r.Calls
		}
		if r.Bypass {
			a.Bypass += r.Calls
		}
		if r.Kind == "mcp" && r.Calls > 0 {
			t := true
			a.ToolsUsed = &t
		}
		if r.Kind == "egress" {
			if r.Denied != nil {
				a.EgressDenied = true
			} else {
				a.EgressAllowed = true
			}
		} else if r.Denied != nil && r.Denied.At == "egress" {
			a.EgressDenied = true
		}
	}
	for i := range out.Agents {
		if out.Agents[i].ToolsUsed == nil && out.Agents[i].Requests > 0 {
			f := false
			out.Agents[i].ToolsUsed = &f
		}
	}
	for _, e := range v.Events { // newest first
		i, ok := at[e.Agent]
		if !ok || len(out.Agents[i].Events) >= fleetEvents || e.Kind < 0 || e.Kind >= len(fleetKinds) {
			continue
		}
		out.Agents[i].Events = append(out.Agents[i].Events, FleetEvent{At: e.Ts.UTC().Truncate(time.Second), Kind: fleetKinds[e.Kind], Title: e.Title, Detail: e.Detail})
	}
	for _, p := range v.Pools {
		pool := FleetPool{ID: p.ID, Runtime: p.Runtime, Workers: []FleetWorker{}}
		for _, w := range p.Workers {
			// A worker that names more agents than its capacity still shows them all, as on the web card.
			wk := FleetWorker{ID: w.ID, Slots: max(w.Capacity, int64(len(w.Agents))), Used: w.Used, Agents: slices.Clone(w.Agents)}
			pool.Slots += wk.Slots
			pool.Used += wk.Used
			pool.Workers = append(pool.Workers, wk)
		}
		out.Pools = append(out.Pools, pool)
	}
	return out
}

// fleet builds the same model GET /api/v5 answers with, over window, and keeps
// what a phone shows. Token totals and traces are left out: nothing here reads
// ClickHouse or Tempo.
func (s *Server) fleet(ctx context.Context, window time.Duration) StatusFleet {
	b := s.Builder
	events := b.visibility().Events(b.Store.Recent(maxEvents))
	agents := b.Agents(events)
	pools, _ := b.Pools(agents)
	external, _ := b.external(ctx)
	idx := buildPolicies(b.Lister)
	events = slices.Clone(events)
	idx.annotate(events)
	workerOf, uid := map[string]string{}, map[string]string{}
	for _, p := range b.Lister.List("pods") {
		uid[string(p.GetUID())] = p.GetName()
	}
	for session, p := range b.Store.Placements() {
		if n := uid[p.WorkerUID]; n != "" {
			workerOf[session] = n
		}
	}
	return fleetOf(buildV5(v5Input{now: time.Now().UTC(), window: window, agents: agents, pools: pools, events: events, policies: idx,
		lister: b.Lister, external: external, workerOf: workerOf, clusters: b.Clusters.snapshot()}))
}
