package main

import (
	"slices"
	"sort"
	"strings"
)

// Scope is the set of namespaces the app shows, from WATCH_NAMESPACES. An empty
// scope means every namespace. Sandbox atespaces share the namespace names.
type Scope map[string]bool

func ParseScope(s string) Scope {
	out := Scope{}
	for _, ns := range strings.Split(s, ",") {
		if ns = strings.TrimSpace(ns); ns != "" {
			out[ns] = true
		}
	}
	return out
}

func (s Scope) All() bool { return len(s) == 0 }

func (s Scope) Has(ns string) bool { return s.All() || s[ns] }

func (s Scope) List() []string {
	out := []string{}
	for ns := range s {
		out = append(out, ns)
	}
	sort.Strings(out)
	return out
}

// visibility decides which records belong to the watched namespaces. Gateway
// records often carry no namespace, so an agent name that exists only outside
// the scope hides them. Records that name no agent at all are shared traffic.
type visibility struct {
	scope   Scope
	inside  map[string]bool
	outside map[string]bool
}

func (b *Builder) visibility() visibility {
	v := visibility{scope: b.Scope, inside: map[string]bool{}, outside: map[string]bool{}}
	if v.scope.All() {
		return v
	}
	note := func(ns, name string) {
		if name == "" {
			return
		}
		if v.scope.Has(ns) {
			v.inside[name] = true
		} else {
			v.outside[name] = true
		}
	}
	for _, o := range b.Lister.List("agents") {
		note(o.GetNamespace(), o.GetName())
	}
	// Agents that have been deleted are still known from where their sandboxes ran.
	for _, p := range b.Store.Placements() {
		if p.Atespace != "" {
			note(p.Atespace, p.Agent)
		}
	}
	return v
}

func (v visibility) hidden(name string) bool { return v.outside[name] && !v.inside[name] }

func (v visibility) Event(e Event) bool {
	if v.scope.All() {
		return true
	}
	if e.Atespace != "" {
		return v.scope.Has(e.Atespace)
	}
	return !slices.ContainsFunc([]string{e.Actor, e.Target, e.Agent}, v.hidden)
}

func (v visibility) Events(in []Event) []Event {
	if v.scope.All() {
		return in
	}
	out := []Event{}
	for _, e := range in {
		if v.Event(e) {
			out = append(out, e)
		}
	}
	return out
}

// Spans keeps spans whose agent is in scope and whose trace holds nothing hidden.
func (v visibility) Spans(spans []Span, events []Event) []Span {
	if v.scope.All() {
		return spans
	}
	hidden := map[string]bool{}
	for _, e := range events {
		if e.TraceID != "" && !v.Event(e) {
			hidden[e.TraceID] = true
		}
	}
	for _, s := range spans {
		if s.TraceID != "" && v.hidden(s.Agent) {
			hidden[s.TraceID] = true
		}
	}
	out := []Span{}
	for _, s := range spans {
		if !v.hidden(s.Agent) && !hidden[s.TraceID] {
			out = append(out, s)
		}
	}
	return out
}
