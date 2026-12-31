package main

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"sigs.k8s.io/yaml"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

const gwUI = "https://gw.example.test:41637/ui/"

// A gateway's uiUrl is optional, is stored in the registry entry, comes back in
// the list, survives an update that does not mention it and can be cleared.
func TestGwAdminUIURLRoundTrip(t *testing.T) {
	app := newGwApp(t)
	code, out := app.as(app.admin, "POST", "/api/gateways", gwBody("edge", map[string]any{"uiUrl": gwUI}))
	if code != 201 || out["uiUrl"] != gwUI {
		t.Fatalf("create = %d %v", code, out)
	}
	raw, reg, _ := app.configMap()
	if len(reg) != 2 || reg[1].UIURL != gwUI || !strings.Contains(raw, `"uiUrl": "`+gwUI+`"`) {
		t.Errorf("registry = %s", raw)
	}
	// The entry that has none is written without the field.
	if reg[0].UIURL != "" || strings.Count(raw, "uiUrl") != 1 {
		t.Errorf("an entry with no UI got the field:\n%s", raw)
	}
	l := app.list()
	if l["edge"]["uiUrl"] != gwUI {
		t.Errorf("list entry = %v", l["edge"])
	}
	if _, has := l["primary-gateway"]["uiUrl"]; has {
		t.Errorf("list entry = %v", l["primary-gateway"])
	}

	// An update that leaves uiUrl out keeps it.
	if code, out := app.as(app.admin, "PUT", "/api/gateways/edge", gwBody("edge", map[string]any{"adminToken": "", "listeners": []string{"only"}})); code != 200 || out["uiUrl"] != gwUI {
		t.Errorf("update without uiUrl = %d %v", code, out)
	}
	if _, reg, _ := app.configMap(); reg[1].UIURL != gwUI || fmt.Sprint(reg[1].Listeners) != "[only]" {
		t.Errorf("registry = %+v", reg[1])
	}
	// A new one replaces it.
	const moved = "http://gw.example.test:8080/ui/?tab=routes"
	if code, out := app.as(app.admin, "PUT", "/api/gateways/edge", gwBody("edge", map[string]any{"adminToken": "", "uiUrl": moved})); code != 200 || out["uiUrl"] != moved {
		t.Errorf("update with a new uiUrl = %d %v", code, out)
	}
	// An empty one clears it.
	code, out = app.as(app.admin, "PUT", "/api/gateways/edge", gwBody("edge", map[string]any{"adminToken": "", "uiUrl": ""}))
	if _, has := out["uiUrl"]; code != 200 || has {
		t.Errorf("update with an empty uiUrl = %d %v", code, out)
	}
	if raw, reg, _ := app.configMap(); reg[1].UIURL != "" || strings.Contains(raw, "uiUrl") {
		t.Errorf("registry = %s", raw)
	}

	// Created without one: no field.
	code, out = app.as(app.admin, "POST", "/api/gateways", gwBody("plain", nil))
	if _, has := out["uiUrl"]; code != 201 || has {
		t.Errorf("create without uiUrl = %d %v", code, out)
	}
}

func TestGwAdminUIURLValidation(t *testing.T) {
	app := newGwApp(t)
	bad := map[string]string{
		"javascript:alert(1)":                                  "absolute http or https",
		"ftp://gw.example.test/ui/":                            "absolute http or https",
		"gw.example.test:41637/ui/":                            "absolute http or https",
		"/ui/":                                                 "absolute http or https",
		"https:///ui/":                                         "absolute http or https",
		"https://gw.example.test/ui/ x":                        "absolute http or https",
		"https://gw.example.test/ui/\n":                        "absolute http or https",
		"https://user:pass@gw.example.test/ui/":                "user name or password",
		"https://token@gw.example.test/ui/":                    "user name or password",
		"https://gw.example.test/ui/#routes":                   "fragment",
		"https://gw.example.test/" + strings.Repeat("a", 2048): "absolute http or https",
	}
	for u, want := range bad {
		for _, req := range [][2]string{{"POST", "/api/gateways"}, {"PUT", "/api/gateways/primary-gateway"}} {
			name := "edge"
			if req[0] == "PUT" {
				name = "primary-gateway"
			}
			code, out := app.as(app.admin, req[0], req[1], gwBody(name, map[string]any{"uiUrl": u}))
			if code != 400 || !strings.Contains(fmt.Sprint(out["error"]), "uiUrl") || !strings.Contains(fmt.Sprint(out["error"]), want) {
				t.Errorf("%s with uiUrl %.60q = %d %v", req[0], u, code, out)
			}
		}
	}
	if w := app.writes(); len(w) != 0 {
		t.Errorf("a refused uiUrl wrote: %v", w)
	}
	if raw, _, _ := app.configMap(); strings.Contains(raw, "uiUrl") {
		t.Errorf("registry = %s", raw)
	}
	// Not a string at all.
	if code, _ := app.as(app.admin, "POST", "/api/gateways", gwBody("edge", map[string]any{"uiUrl": 7})); code != 400 {
		t.Errorf("a number as uiUrl = %d", code)
	}
}

// The ConfigMap and the environment can be edited by hand, so an address is
// checked again before it is handed to the page as a link.
func TestLinkURL(t *testing.T) {
	for in, want := range map[string]string{
		"":                                       "",
		"https://orchard.example.test:8443":      "https://orchard.example.test:8443",
		" https://orchard.example.test:8443/ \n": "https://orchard.example.test:8443/",
		"http://localhost:8082/ui":               "http://localhost:8082/ui",
		"javascript:alert(1)":                    "",
		"data:text/html,x":                       "",
		"//orchard.example.test":                 "",
		"https://u:p@orchard.example.test":       "",
		"https://orchard.example.test/#x":        "",
		"orchard.example.test":                   "",
	} {
		if got := linkURL(in); got != want {
			t.Errorf("linkURL(%q) = %q, want %q", in, got, want)
		}
	}
	for in, want := range map[string]string{
		"https://orchard.example.test:8443/":     "https://orchard.example.test:8443",
		"https://orchard.example.test/orchard//": "https://orchard.example.test/orchard",
		"https://u:p@orchard.example.test/":      "",
		"not a url":                              "",
		"":                                       "",
	} {
		if got := kagentUIBase(in); got != want {
			t.Errorf("kagentUIBase(%q) = %q, want %q", in, got, want)
		}
	}
}

// /api/v5 is what the page reads at start: it carries the kagent UI address
// when one is configured and leaves the field out when not.
func TestV5CarriesKagentUIURL(t *testing.T) {
	b := testBuilder(t)
	get := func(s *Server, path string) map[string]any {
		t.Helper()
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		out := map[string]any{}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != 200 {
			t.Fatalf("GET %s = %d %.200s", path, w.Code, w.Body)
		}
		return out
	}
	srv := func(ui string) *Server {
		return &Server{Builder: b, Recorder: &Recorder{dir: t.TempDir(), builder: b}, Static: fstest.MapFS{}, KagentUIURL: kagentUIBase(ui)}
	}
	const ui = "https://orchard.example.test:8443"
	for _, path := range []string{"/api/v5", "/api/v5?range=1h&agent=bot"} {
		if got := get(srv(ui+"/"), path)["kagentUiUrl"]; got != ui {
			t.Errorf("%s kagentUiUrl = %v, want %s", path, got, ui)
		}
	}
	for _, unset := range []string{"", "javascript:alert(1)", "https://u:p@orchard.example.test"} {
		if got, has := get(srv(unset), "/api/v5")["kagentUiUrl"]; has {
			t.Errorf("KAGENT_UI_URL=%q: kagentUiUrl = %v, want the field left out", unset, got)
		}
	}
}

// A registered uiUrl reaches the page on its gateway, and one that is not a
// plain link does not.
func TestV5GatewayUIURL(t *testing.T) {
	now := time.Date(2026, 12, 30, 12, 0, 0, 0, time.UTC)
	gw := func(name, ui string) GatewayState {
		return GatewayState{ExternalGateway: ExternalGateway{Name: name, TrafficURL: "http://" + name + ".example.test:45371", UIURL: ui}}
	}
	v := buildV5(v5Input{now: now, window: time.Hour, lister: fakeLister{}, agents: []Agent{{Name: "a1", Namespace: "orchard"}},
		external: []GatewayState{gw("with", gwUI), gw("without", ""), gw("script", "javascript:alert(1)"), gw("creds", "https://u:p@gw.example.test/ui/")}})
	got := map[string]string{}
	for _, g := range v.Gateways {
		got[g.Name] = g.UIURL
	}
	if fmt.Sprint(got) != fmt.Sprint(map[string]string{"with": gwUI, "without": "", "script": "", "creds": ""}) {
		t.Errorf("uiUrl per gateway = %v", got)
	}
	raw, _ := json.Marshal(v)
	if strings.Count(string(raw), `"uiUrl"`) != 1 || strings.Contains(string(raw), "javascript:") || strings.Contains(string(raw), "u:p@") {
		t.Errorf("the answer carries a uiUrl it should not: %.300s", raw)
	}
}

// An entry written by hand reads back with its uiUrl, and the shipped manifest
// starts without an installation-specific entry.
func TestExternalGatewayUIURLJSON(t *testing.T) {
	var reg []ExternalGateway
	if err := json.Unmarshal([]byte(`[{"name":"g","trafficUrl":"http://g:1","adminUrl":"http://g:2","tokenSecret":{"name":"s","key":"token"},"uiUrl":"`+gwUI+`"}]`), &reg); err != nil || reg[0].UIURL != gwUI {
		t.Fatalf("reg = %+v, %v", reg, err)
	}
	var seed []ExternalGateway
	if err := json.Unmarshal([]byte(seedRegistry), &seed); err != nil || seed[0].UIURL != "" {
		t.Fatalf("an entry without the field: %+v, %v", seed, err)
	}
	raw, err := os.ReadFile("../k8s/external-gateways.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var manifest struct{ Data map[string]string }
	if err := yaml.Unmarshal(raw, &manifest); err != nil {
		t.Fatal(err)
	}
	var shipped []ExternalGateway
	if err := json.Unmarshal([]byte(manifest.Data["gateways.json"]), &shipped); err != nil || shipped == nil || len(shipped) != 0 {
		t.Fatal("new installations must start with an empty registry")
	}
}
