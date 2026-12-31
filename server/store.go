package main

import (
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	maxEvents = 4000
	liveAge   = 5 * time.Minute
)

// Store keeps the recent events in time order, de-duplicated, and fans out new
// ones to subscribers.
type Store struct {
	mu         sync.RWMutex
	max        int
	alias      map[string]string // merged event id -> the id that absorbed it
	events     []Event
	seen       map[string]bool
	placements map[string]placement // sandbox -> latest placement
	traceActor map[string]string    // trace id -> sandbox
	subs       map[chan Event]bool
	health     map[string]SourceHealth
}

func NewStore() *Store {
	return &Store{
		max: maxEvents, alias: map[string]string{}, seen: map[string]bool{}, placements: map[string]placement{},
		traceActor: map[string]string{}, subs: map[chan Event]bool{}, health: map[string]SourceHealth{},
	}
}

func (s *Store) Place(p placement) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur := s.placements[p.Session]
	if p.Agent == "" {
		p.Agent = cur.Agent
	}
	if p.WorkerUID == "" {
		p.WorkerUID = cur.WorkerUID
	}
	if p.Atespace == "" {
		p.Atespace = cur.Atespace
	}
	if cur.At.After(p.At) {
		if cur.Agent == "" {
			cur.Agent = p.Agent
		}
		if cur.WorkerUID == "" {
			cur.WorkerUID = p.WorkerUID
		}
		p = cur
	}
	s.placements[p.Session] = p
}

// Add inserts an event once. Recent ones are pushed to live subscribers.
func (s *Store) Add(e Event) bool {
	_, added := s.add(e)
	return added
}

// Ingest adds or merges an event and returns the id it is held under.
func (s *Store) Ingest(e Event) string {
	id, _ := s.add(e)
	return id
}

func (s *Store) add(e Event) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if id, ok := s.alias[e.ID]; ok {
		return id, false
	}
	if s.seen[e.ID] {
		if i := s.indexOf(e.ID); i >= 0 {
			merge(&s.events[i], e)
		}
		return e.ID, false
	}
	if e.TraceID != "" && e.Session != "" {
		s.traceActor[e.TraceID] = e.Session
	}
	if i := s.twin(e); i >= 0 {
		have := s.events[i]
		// The gateway's record of a call wins over the agent's own span for it.
		if runtime(have) && !runtime(e) {
			s.events = append(s.events[:i], s.events[i+1:]...)
			delete(s.seen, have.ID)
			s.alias[have.ID] = e.ID
			e.Inferred = true
			merge(&e, have)
		} else {
			s.alias[e.ID] = have.ID
			s.events[i].Inferred = s.events[i].Inferred || runtime(e)
			merge(&s.events[i], e)
			return have.ID, false
		}
	}
	s.seen[e.ID] = true
	i := sort.Search(len(s.events), func(i int) bool { return s.events[i].Ts.After(e.Ts) })
	s.events = append(s.events, Event{})
	copy(s.events[i+1:], s.events[i:])
	s.events[i] = e
	if len(s.events) > s.max {
		old := s.events[0]
		delete(s.seen, old.ID)
		delete(s.traceActor, old.TraceID)
		for k, v := range s.alias {
			if v == old.ID {
				delete(s.alias, k)
			}
		}
		s.events = s.events[1:]
		// Older than everything held: remember it so that polling does not re-add it.
		if old.ID == e.ID {
			s.seen[e.ID] = true
		}
	}
	if time.Since(e.Ts) < liveAge {
		out := s.decorate(e)
		for ch := range s.subs {
			select {
			case ch <- out:
			default: // a slow client misses events rather than blocking ingest
			}
		}
	}
	return e.ID, true
}

func (s *Store) resolve(id string) string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for range 4 {
		next, ok := s.alias[id]
		if !ok {
			break
		}
		id = next
	}
	return id
}

func (s *Store) indexOf(id string) int {
	for i := len(s.events) - 1; i >= 0; i-- {
		if s.events[i].ID == id {
			return i
		}
	}
	return -1
}

func runtime(e Event) bool { return strings.HasPrefix(e.Hop, "runtime>") }

func sameTool(a, b string) bool {
	return a != "" && b != "" && (a == b || strings.HasSuffix(a, "_"+b) || strings.HasSuffix(b, "_"+a))
}

// twin finds another source's record of the same thing. Span IDs differ between
// them, so calls match on trace, kind and time, and sandbox events on sandbox,
// verb and time.
func (s *Store) twin(e Event) int {
	const reach = 2 * time.Minute
	from := sort.Search(len(s.events), func(i int) bool { return !s.events[i].Ts.Before(e.Ts.Add(-reach)) })
	best, bestGap := -1, reach
	for i := from; i < len(s.events) && !s.events[i].Ts.After(e.Ts.Add(reach)); i++ {
		o := s.events[i]
		gap := o.Ts.Sub(e.Ts).Abs()
		ok := false
		switch {
		case e.FlowType == FlowSubstrate && o.FlowType == FlowSubstrate:
			ok = o.Session == e.Session && o.Detail == e.Detail && o.Source != e.Source && gap <= 5*time.Second
		case runtime(e) != runtime(o) && e.TraceID != "" && e.TraceID == o.TraceID && e.FlowType == o.FlowType:
			agent, gate := e, o
			if !runtime(e) {
				agent, gate = o, e
			}
			if !strings.HasPrefix(gate.Hop, "agent>gateway") {
				continue
			}
			// The agent's span wraps the gateway's, so it cannot end much earlier.
			within := !gate.Ts.After(agent.Ts.Add(2*time.Second)) &&
				!gate.Ts.Before(agent.Ts.Add(-time.Duration(agent.LatencyMs)*time.Millisecond-2*time.Second))
			switch {
			case agent.Hop == "runtime>tool":
				ok = within && sameTool(agent.Tool, gate.Tool)
			case agent.Hop == "runtime>llm", agent.Hop == "runtime>a2a":
				ok = within
			}
			// One agent span describes one gateway call.
			ok = ok && !slices.Contains(o.Also, e.Source+":agent")
		}
		if ok && gap <= bestGap {
			best, bestGap = i, gap
		}
	}
	return best
}

// merge fills gaps in a with what b knows about the same call.
func merge(a *Event, b Event) {
	fill := func(x *string, y string) {
		if *x == "" {
			*x = y
		}
	}
	fill(&a.Agent, b.Agent)
	fill(&a.Model, b.Model)
	fill(&a.Tool, b.Tool)
	fill(&a.Session, b.Session)
	fill(&a.Atespace, b.Atespace)
	fill(&a.Identity, b.Identity)
	fill(&a.TraceID, b.TraceID)
	fill(&a.Detail, b.Detail)
	fill(&a.Auth, b.Auth)
	fill(&a.Guardrail, b.Guardrail)
	fill(&a.Key, b.Key)
	fill(&a.SpiffeID, b.SpiffeID)
	fill(&a.AgentID, b.AgentID)
	fill(&a.AgentUID, b.AgentUID)
	fill(&a.AgentSession, b.AgentSession)
	fill(&a.AgentSource, b.AgentSource)
	fill(&a.Issuer, b.Issuer)
	fill(&a.IssuerType, b.IssuerType)
	// The gateway's log line says a budget refused the call when its span only says
	// RateLimit.
	if b.Policy == "Budget" && a.Policy == "RateLimit" {
		a.Policy = "Budget"
		a.Detail = strings.Replace(a.Detail, "blocked: RateLimit", "blocked: budget spent", 1)
	}
	if a.InputTokens+a.OutputTokens == 0 {
		a.InputTokens, a.OutputTokens = b.InputTokens, b.OutputTokens
	}
	if a.Tokens == 0 {
		a.Tokens = b.Tokens
	}
	if a.LatencyMs == 0 {
		a.LatencyMs = b.LatencyMs
	}
	if runtime(b) && !runtime(*a) {
		// A sandbox may call with a person's token: the agent's span says who
		// called, and the person stays as the identity.
		onBehalf := a.Actor == a.Identity && b.Session != "" && (a.FlowType == FlowMCP || a.FlowType == FlowLLM)
		if (a.Actor == "API client" || onBehalf) && b.Agent != "" && a.FlowType != FlowA2A {
			a.Actor = b.Agent
		}
		a.Also = addUnique(a.Also, b.Source+":agent")
	}
	if a.Source != b.Source {
		a.Also = addUnique(a.Also, b.Source)
	}
}

// decorate resolves sandbox names to agent names. Caller holds the lock.
func (s *Store) decorate(e Event) Event {
	if e.Session == "" && e.TraceID != "" {
		if sess := s.traceActor[e.TraceID]; sess != "" {
			e.Session = sess
			// An MCP or LLM call in a sandbox's trace was made by the sandbox, even
			// with a person's token. The person stays as the identity.
			onBehalf := (e.FlowType == FlowMCP || e.FlowType == FlowLLM) && e.Identity != "" && e.Actor == e.Identity
			if e.Actor == "API client" || onBehalf {
				e.Actor = sess
			}
		}
	}
	p, ok := s.placements[e.Session]
	name := ""
	if ok && p.Agent != "" {
		name = p.Agent
	}
	if e.Session != "" {
		if e.Actor == e.Session {
			if name != "" {
				e.Actor = name
			} else {
				e.Actor = "sandbox " + shortID(e.Session)
			}
		}
		if e.Target == e.Session {
			if name != "" {
				e.Target = name
			} else {
				e.Target = "sandbox " + shortID(e.Session)
			}
		}
	}
	return e
}

// Redecorate resolves names again, for events captured before their trace was known.
func (s *Store) Redecorate(events []Event) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for i := range events {
		events[i] = s.decorate(events[i])
	}
}

// Recent returns up to n events, oldest first.
func (s *Store) Recent(n int) []Event {
	s.mu.RLock()
	defer s.mu.RUnlock()
	from := max(0, len(s.events)-n)
	out := make([]Event, 0, len(s.events)-from)
	for _, e := range s.events[from:] {
		out = append(out, s.decorate(e))
	}
	return out
}

func (s *Store) Placements() map[string]placement {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make(map[string]placement, len(s.placements))
	for k, v := range s.placements {
		out[k] = v
	}
	return out
}

func (s *Store) Subscribe() (chan Event, func()) {
	ch := make(chan Event, 256)
	s.mu.Lock()
	s.subs[ch] = true
	s.mu.Unlock()
	return ch, func() {
		s.mu.Lock()
		delete(s.subs, ch)
		s.mu.Unlock()
	}
}

func (s *Store) SetHealth(name string, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	h := SourceHealth{OK: err == nil, At: time.Now().UTC()}
	if err != nil {
		h.Error = err.Error()
	}
	s.health[name] = h
}

func (s *Store) Health() map[string]SourceHealth {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := map[string]SourceHealth{}
	for k, v := range s.health {
		out[k] = v
	}
	return out
}
