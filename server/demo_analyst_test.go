package main

import "testing"

func TestAnalystModelNamesTheAgentAndItsModel(t *testing.T) {
	l := fakeLister{
		"modelconfigs": {postureObj("a", "m", map[string]any{"spec": map[string]any{"model": "sample-mock"}})},
		"agents":       {postureObj("a", "analyst", map[string]any{"spec": map[string]any{"template": map[string]any{"inline": map[string]any{"modelConfig": map[string]any{"name": "m"}}}}})},
	}
	if agent, model := analystModel(l, "/agents/a/analyst/"); agent != "a/analyst" || model != "sample-mock" {
		t.Fatalf("got %q %q", agent, model)
	}
	if agent, model := analystModel(l, "/agents/a/missing"); agent != "a/missing" || model != "" {
		t.Fatalf("missing agent: got %q %q", agent, model)
	}
	if agent, model := analystModel(l, ""); agent != "" || model != "" {
		t.Fatalf("no path: got %q %q", agent, model)
	}
}
