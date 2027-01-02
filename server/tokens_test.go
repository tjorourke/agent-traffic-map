package main

import (
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func TestTokenReport(t *testing.T) {
	rows := []map[string]string{
		{"Namespace": "orchard", "Agent": "a", "Model": "m1", "calls": "2", "unreported": "0", "input": "100", "output": "10"},
		{"Namespace": "orchard", "Agent": "a", "Model": "m2", "calls": "1", "unreported": "1", "input": "0", "output": "0"},
		{"Namespace": "other", "Agent": "b", "Model": "m1", "calls": "1", "unreported": "0", "input": "5", "output": "5"},
	}
	all := TokenReport{}
	tokenReport(rows, ParseScope(""), &all)
	if all.Total.Total != 120 || all.Total.Calls != 4 || all.Total.Unreported != 1 {
		t.Fatalf("total %+v", all.Total)
	}
	if len(all.Agents) != 2 || all.Agents[0].Agent != "a" || all.Agents[0].Total != 110 {
		t.Fatalf("agents %+v", all.Agents)
	}
	if len(all.Models) != 2 || all.Models[0].Total != 120 || len(all.Namespaces) != 2 || all.Namespaces[0].Total != 110 {
		t.Fatalf("models %+v namespaces %+v", all.Models, all.Namespaces)
	}
	one := TokenReport{}
	tokenReport(rows, ParseScope("other"), &one)
	if one.Total.Total != 10 || len(one.Rows) != 1 {
		t.Fatalf("scoped %+v", one)
	}
}

func TestStaticCacheHeaders(t *testing.T) {
	h := static(fstest.MapFS{
		"index.html":      {Data: []byte("<html></html>")},
		"assets/app-1.js": {Data: []byte("x")},
		"v5/day2.webp":    {Data: []byte("x")},
		"v5/proto.js":     {Data: []byte("x")},
	})
	for path, want := range map[string]string{
		"/":                "no-cache, no-store, must-revalidate",
		"/assets/app-1.js": "public, max-age=31536000, immutable",
		"/assets/gone.js":  "",
		"/v5/day2.webp":    "public, max-age=604800",
		"/v5/gone.webp":    "",
		"/v5/proto.js":     "no-cache",
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if got := w.Header().Get("Cache-Control"); got != want {
			t.Errorf("%s: Cache-Control %q, want %q", path, got, want)
		}
	}
}
