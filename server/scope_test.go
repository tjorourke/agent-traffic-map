package main

import (
	"reflect"
	"testing"
	"testing/fstest"
	"time"
)

func scoped(t *testing.T, env string) *Builder {
	t.Helper()
	b := testBuilder(t)
	l := b.Lister.(fakeLister)
	l["agents"] = append(l["agents"], obj(`{"apiVersion":"v","kind":"Agent","metadata":{"name":"other","namespace":"team-b"},"spec":{}}`))
	l["workerpools"] = append(l["workerpools"], obj(`{"apiVersion":"ate.dev/v1","kind":"WorkerPool","metadata":{"name":"q","namespace":"team-b"},"spec":{},"status":{}}`))
	now := time.Now()
	b.Store.Add(Event{ID: "1", Ts: now, Actor: "bot", Target: "mcp-x", Hop: "agent>gateway>services", FlowType: FlowMCP})
	b.Store.Add(Event{ID: "2", Ts: now, Actor: "user abc", Target: "other", Hop: "agent>gateway>services", FlowType: FlowA2A, TraceID: "t2"})
	b.Store.Add(Event{ID: "3", Ts: now, Actor: "API client", Target: "llm-v1", Hop: "agent>gateway>services", FlowType: FlowLLM})
	b.Scope = ParseScope(env)
	return b
}

func TestScope(t *testing.T) {
	cases := []struct {
		env    string
		agents []string
		pools  []string
		events []string
	}{
		{"", []string{"bot", "other"}, []string{"orchard", "team-b"}, []string{"1", "2", "3"}},
		{"orchard", []string{"bot"}, []string{"orchard"}, []string{"1", "3"}},
		{" orchard , team-b ", []string{"bot", "other"}, []string{"orchard", "team-b"}, []string{"1", "2", "3"}},
		{"team-b", []string{"other"}, []string{"team-b"}, []string{"2", "3"}},
	}
	for _, c := range cases {
		b := scoped(t, c.env)
		s := b.Build(10)
		agents, pools, events := []string{}, []string{}, []string{}
		for _, name := range []string{"bot", "other"} {
			for _, a := range s.Agents {
				if a.Name == name {
					agents = append(agents, name)
				}
			}
		}
		for _, p := range s.Pools {
			pools = append(pools, p.Namespace)
		}
		for _, e := range s.Events {
			events = append(events, e.ID)
		}
		if !reflect.DeepEqual(agents, c.agents) || !reflect.DeepEqual(pools, c.pools) || !reflect.DeepEqual(events, c.events) {
			t.Errorf("%q: agents %v pools %v events %v", c.env, agents, pools, events)
		}
	}
}

func TestScopeFiltersSpansAndRecordings(t *testing.T) {
	b := scoped(t, "orchard")
	v := b.visibility()
	spans := v.Spans([]Span{{Agent: "bot", TraceID: "t1"}, {Agent: "other", TraceID: "t3"}, {TraceID: "t2"}}, b.Store.Recent(10))
	if len(spans) != 1 || spans[0].TraceID != "t1" {
		t.Fatalf("unexpected spans %+v", spans)
	}
	snap := b.Build(10)
	snap.Agents = append(snap.Agents, Agent{Namespace: "team-b", Name: "other"})
	s := &Server{Builder: b, Static: fstest.MapFS{}}
	got := s.scoped(&Recording{Snapshot: &snap, Events: []Event{{ID: "a", Atespace: "team-b"}, {ID: "b", Atespace: "orchard"}}})
	if got.Count != 1 || got.Events[0].ID != "b" || len(got.Snapshot.Agents) != 1 {
		t.Fatalf("unexpected recording %+v %+v", got.Events, got.Snapshot.Agents)
	}
}
