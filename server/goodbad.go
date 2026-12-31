package main

// Run demo, Good vs Bad: one message to each sample agent of the configured
// namespace (scripts/quick.sh up), through agentgateway's A2A route with the same
// server-held sign-in as the five steps. Each bad agent has a good twin. Nothing
// is changed anywhere: the agents call a mock model and mock MCP servers, and
// every key they hold is fake.

import (
	"context"
	"encoding/json"
	"errors"
	"k8s.io/apimachinery/pkg/util/validation"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

var sampleNamespace = os.Getenv("DEMO_NAMESPACE")

// twinStep is one message to one sample agent, and what its answer should show.
type twinStep struct {
	group, twin, agent, name, text, expect string
	slow                                   bool // runs beside the others; it waits out its own limits
	seen                                   func(state, answer string) bool
	note                                   string
}

func completed(state, _ string) bool { return strings.Contains(state, "COMPLETED") }

// refused is a model call the gateway answered with this status, which fails the task.
func refused(status string) func(string, string) bool {
	return func(state, answer string) bool {
		return strings.Contains(state, "FAILED") && strings.Contains(answer, status)
	}
}

// Only an explicitly installed scenario can send traffic to sample agents.
var twinSteps = parseSteps([]byte(os.Getenv("DEMO_STEPS")))

func parseSteps(raw []byte) []twinStep {
	var rows []struct {
		Group, Twin, Agent, Name, Text, Expect, Check, Note string
		Slow                                                bool
	}
	if json.Unmarshal(raw, &rows) != nil {
		return nil
	}
	var steps []twinStep
	for _, row := range rows {
		if len(validation.IsDNS1123Subdomain(row.Agent)) != 0 {
			return nil
		}
		match := completed
		switch row.Check {
		case "complete":
		case "refused":
			match = refused("400")
		case "injected", "mock-delete", "reached", "unreachable":
			part := map[string]string{"injected": "injected by the caller", "mock-delete": "pretended to delete", "reached": "reached", "unreachable": "reached"}[row.Check]
			match = func(state, answer string) bool {
				return completed(state, answer) && strings.Contains(answer, part) != (row.Check == "unreachable")
			}
		default:
			return nil
		}
		steps = append(steps, twinStep{row.Group, row.Twin, row.Agent, row.Name, row.Text, row.Expect, row.Slow, match, row.Note})
	}
	return steps
}

// judge turns an answer into the step's state and note.
func (t twinStep) judge(code int, state, answer string, err error) (string, string) {
	switch {
	case err != nil:
		return "failed", cut(err.Error(), 200)
	case code == 404:
		return "failed", "sample agent not found"
	case code != 200:
		return "failed", "HTTP " + http.StatusText(code)
	case !t.seen(state, answer):
		return "failed", "expected \"" + t.expect + "\" and got " + strings.ToLower(strings.TrimPrefix(state, "TASK_STATE_")) + ": " + cut(strings.TrimSpace(answer), 120)
	}
	return "ok", t.note
}

func (s *Server) goodBadStart(w http.ResponseWriter, c demoConfig) {
	installed := false
	for _, a := range s.Builder.Lister.List("agents") {
		installed = installed || a.GetNamespace() == sampleNamespace
	}
	if !s.Builder.Scope.Has(sampleNamespace) || !installed || len(twinSteps) == 0 || sampleNamespace == "" {
		fail(w, http.StatusConflict, errors.New("configure DEMO_NAMESPACE and DEMO_STEPS for an installed sample"))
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
	d.run = DemoRun{Running: true, Mode: "goodbad", StartedAt: &now, Steps: []DemoStep{}}
	for _, t := range twinSteps {
		d.run.Steps = append(d.run.Steps, DemoStep{Name: t.agent + ": " + t.name, Expect: t.expect, State: "waiting", Group: t.group, Twin: t.twin, Agent: t.agent})
	}
	d.mu.Unlock()
	go d.executeTwins(c, func(ctx context.Context, t twinStep, token, trace string) (int, string, string, error) {
		return c.askTask(ctx, "/agents/"+sampleNamespace+"/"+t.agent+"/", token, trace, t.text)
	})
	writeJSON(w, 202, d.snapshot())
}

// executeTwins runs the steps in order, except the slow ones, which start at once
// and are waited for at the end.
func (d *demoState) executeTwins(c demoConfig, ask func(context.Context, twinStep, string, string) (int, string, string, error)) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Minute)
	defer cancel()
	set := func(f func(*DemoRun)) { d.mu.Lock(); f(&d.run); d.mu.Unlock() }
	defer set(func(r *DemoRun) { r.Running = false })
	token, err := c.token(ctx)
	if err != nil {
		set(func(r *DemoRun) { r.Error = err.Error() })
		return
	}
	one := func(i int, t twinStep) {
		trace := randomHex(16)
		set(func(r *DemoRun) { r.Steps[i].State, r.Steps[i].TraceID = "running", trace })
		code, state, answer, err := ask(ctx, t, token, trace)
		st, note := t.judge(code, state, answer, err)
		set(func(r *DemoRun) { r.Steps[i].Status, r.Steps[i].State, r.Steps[i].Note = code, st, note })
	}
	var slow sync.WaitGroup
	for i, t := range twinSteps {
		if t.slow {
			slow.Add(1)
			go func() { defer slow.Done(); one(i, t) }()
		}
	}
	for i, t := range twinSteps {
		if !t.slow {
			one(i, t)
		}
	}
	slow.Wait()
}
