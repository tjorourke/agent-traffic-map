package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	kruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	k8stesting "k8s.io/client-go/testing"
)

const (
	fakeToken    = "sk-FAKE-not-a-real-key"
	fakeToken2   = "sk-FAKE-second-not-a-real-key"
	legacyToken  = "sk-FAKE-legacy-not-a-real-key"
	legacySecret = "agw-admin-sample"
)

func b64std(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }

func fakeSecret(name string, labelled bool, data map[string]any) *unstructured.Unstructured {
	meta := map[string]any{"name": name, "namespace": gatewayNamespace}
	if labelled {
		meta["labels"] = map[string]any{managedByLabel: "agent-flow-ui", gatewayTokenLabel: "true"}
	}
	return &unstructured.Unstructured{Object: map[string]any{"apiVersion": "v1", "kind": "Secret", "metadata": meta, "type": "Opaque", "data": data}}
}

const seedRegistry = `[
  {
    "name": "primary-gateway",
    "trafficUrl": "http://router.example.internal:45371",
    "trafficUrls": ["http://router.example.internal:45381", "http://router.example.internal:45382"],
    "listeners": ["cli", "orchard", "actor-port"],
    "keys": ["fixture-key"],
    "adminUrl": "http://router.example.internal:45449",
    "tokenSecret": {"name": "agw-admin-sample", "key": "token"}
  }
]
`

// gwApp is the routes over a fake cluster holding the lab's registry: one
// entry, pointing at a Secret this app did not make.
type gwApp struct {
	t      *testing.T
	s      *Server
	mux    *http.ServeMux
	kube   *dynamicfake.FakeDynamicClient
	logs   *bytes.Buffer
	bodies []string
	admin  [2]string // cookie, csrf
	viewer [2]string
}

func newGwApp(t *testing.T) *gwApp {
	cm := &unstructured.Unstructured{Object: map[string]any{"apiVersion": "v1", "kind": "ConfigMap",
		"metadata": map[string]any{"name": gatewayConfigMap, "namespace": gatewayNamespace},
		"data":     map[string]any{"gateways.json": seedRegistry, "notes": "keep me"}}}
	kube := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(kruntime.NewScheme(),
		map[schema.GroupVersionResource]string{configMapGVR: "ConfigMapList", secretGVR: "SecretList"},
		cm, fakeSecret(legacySecret, false, map[string]any{"token": b64std(legacyToken)}))
	now := func() time.Time { return time.Unix(1_800_000_000, 0) }
	a := testAuthState("https://keycloak.test/realms/test", now)
	a.gw = kubeStore{kube}
	app := &gwApp{t: t, kube: kube, logs: &bytes.Buffer{}, mux: http.NewServeMux(),
		s: &Server{Builder: &Builder{}, auth: a}}
	app.admin = [2]string{cookieFor(a, session{Sub: "u-1", Name: "Ada Admin", Admin: true, CSRF: "csrf-FAKE-admin"}), "csrf-FAKE-admin"}
	app.viewer = [2]string{cookieFor(a, session{Sub: "u-2", Name: "Vic Viewer", CSRF: "csrf-FAKE-viewer"}), "csrf-FAKE-viewer"}
	app.s.authRoutes(app.mux)
	app.s.Builder.ext.at = now()
	log.SetOutput(app.logs)
	t.Cleanup(func() {
		log.SetOutput(os.Stderr)
		// The token is write-only: no response and no log line ever carries one.
		for _, out := range append(app.bodies, app.logs.String()) {
			for _, tok := range []string{fakeToken, fakeToken2, legacyToken} {
				if strings.Contains(out, tok) || strings.Contains(out, b64std(tok)) {
					t.Errorf("a token appears in: %s", out)
				}
			}
		}
	})
	return app
}

// as sends a request the way the browser of who would: who is the cookie and
// the CSRF token, either of which may be empty.
func (a *gwApp) as(who [2]string, method, path string, body any) (int, map[string]any) {
	a.t.Helper()
	w := a.raw(who, method, path, body)
	out := map[string]any{}
	if strings.HasPrefix(strings.TrimSpace(w.Body.String()), "{") {
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			a.t.Fatalf("%s %s: %s", method, path, w.Body)
		}
	}
	return w.Code, out
}

func (a *gwApp) raw(who [2]string, method, path string, body any) *httptest.ResponseRecorder {
	a.t.Helper()
	b, _ := json.Marshal(body)
	if s, ok := body.(string); ok {
		b = []byte(s)
	}
	r := httptest.NewRequest(method, "http://"+testHost+path, bytes.NewReader(b))
	if method != "GET" {
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", "http://"+testHost)
	}
	if who[0] != "" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: who[0]})
	}
	if who[1] != "" {
		r.Header.Set("X-CSRF-Token", who[1])
	}
	w := httptest.NewRecorder()
	a.mux.ServeHTTP(w, r)
	a.bodies = append(a.bodies, w.Body.String())
	return w
}

func (a *gwApp) list() map[string]map[string]any {
	a.t.Helper()
	w := a.raw([2]string{}, "GET", "/api/gateways", nil)
	var l []map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &l); err != nil || w.Code != 200 {
		a.t.Fatalf("list = %d %s", w.Code, w.Body)
	}
	out := map[string]map[string]any{}
	for _, g := range l {
		out[g["name"].(string)] = g
	}
	return out
}

func (a *gwApp) secret(name string) *unstructured.Unstructured {
	sec, err := a.kube.Resource(secretGVR).Namespace(gatewayNamespace).Get(a.t.Context(), name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return nil
	}
	if err != nil {
		a.t.Fatal(err)
	}
	return sec
}

func (a *gwApp) tokenIn(name string) string {
	sec := a.secret(name)
	if sec == nil {
		return ""
	}
	v, _ := base64.StdEncoding.DecodeString(str(sec.Object, "data", "token"))
	return string(v)
}

func (a *gwApp) configMap() (raw string, reg []ExternalGateway, other string) {
	a.t.Helper()
	cm, err := a.kube.Resource(configMapGVR).Namespace(gatewayNamespace).Get(a.t.Context(), gatewayConfigMap, metav1.GetOptions{})
	if err != nil {
		a.t.Fatal(err)
	}
	raw = str(cm.Object, "data", "gateways.json")
	if err := json.Unmarshal([]byte(raw), &reg); err != nil {
		a.t.Fatalf("gateways.json: %v\n%s", err, raw)
	}
	return raw, reg, str(cm.Object, "data", "notes")
}

// writes counts what changed the cluster.
func (a *gwApp) writes() []string {
	out := []string{}
	for _, act := range a.kube.Actions() {
		if v := act.GetVerb(); v != "get" && v != "list" && v != "watch" {
			out = append(out, v+" "+act.GetResource().Resource)
		}
	}
	return out
}

func gwBody(name string, more map[string]any) map[string]any {
	b := map[string]any{"name": name, "trafficUrls": []string{"http://gw.example.test:45371", "http://gw.example.test:45381"},
		"listeners": []string{"cli", "orchard", "cli"}, "keys": []string{"fixture-key"},
		"adminUrl": "http://gw.example.test:45449", "adminToken": fakeToken}
	for k, v := range more {
		if v == nil {
			delete(b, k)
		} else {
			b[k] = v
		}
	}
	return b
}

func TestGwAdminRefusals(t *testing.T) {
	app := newGwApp(t)
	body := gwBody("edge", nil)
	none := [2]string{}
	for _, tc := range []struct {
		name string
		who  [2]string
		code int
		msg  string
	}{
		{"unauthenticated", none, 401, "sign in required"},
		{"CSRF header but no session", [2]string{"", "csrf-FAKE-admin"}, 401, "sign in required"},
		{"not admin", app.viewer, 403, "this action requires an administrator"},
		{"admin without CSRF", [2]string{app.admin[0], ""}, 403, "CSRF token missing or wrong"},
		{"admin with another CSRF", [2]string{app.admin[0], app.viewer[1]}, 403, "CSRF token missing or wrong"},
	} {
		for _, req := range [][2]string{{"POST", "/api/gateways"}, {"PUT", "/api/gateways/primary-gateway"},
			{"DELETE", "/api/gateways/primary-gateway"}, {"POST", "/api/gateways/test"}} {
			if code, out := app.as(tc.who, req[0], req[1], body); code != tc.code || out["error"] != tc.msg {
				t.Errorf("%s %s %s: %d %v, want %d %q", tc.name, req[0], req[1], code, out, tc.code, tc.msg)
			}
		}
	}
	if w := app.writes(); len(w) != 0 {
		t.Errorf("refused requests wrote: %v", w)
	}
	if len(app.kube.Actions()) != 0 {
		t.Errorf("refused requests reached the cluster: %v", app.kube.Actions())
	}
	if raw, _, _ := app.configMap(); raw != seedRegistry {
		t.Errorf("the registry changed:\n%s", raw)
	}
	if app.secret(gatewaySecretPrefix+"edge") != nil {
		t.Error("a Secret was written")
	}
	// Reading stays open.
	if l := app.list(); len(l) != 1 {
		t.Errorf("list = %v", l)
	}
}

func TestGwAdminCreate(t *testing.T) {
	app := newGwApp(t)
	code, out := app.as(app.admin, "POST", "/api/gateways", gwBody("edge", nil))
	if code != 201 {
		t.Fatalf("create = %d %v", code, out)
	}
	want := map[string]any{"name": "edge", "trafficUrl": "http://gw.example.test:45371",
		"trafficUrls": []any{"http://gw.example.test:45371", "http://gw.example.test:45381"},
		"listeners":   []any{"cli", "orchard"}, "keys": []any{"fixture-key"}, "adminUrl": "http://gw.example.test:45449",
		"tokenSecret": map[string]any{"name": "agw-gw-edge", "key": "token"}, "hasToken": true, "managed": true}
	if fmt.Sprint(out) != fmt.Sprint(want) {
		t.Errorf("create answered\n %v\nwant\n %v", out, want)
	}
	// The Secret before the ConfigMap.
	if w := app.writes(); fmt.Sprint(w) != "[create secrets update configmaps]" {
		t.Errorf("writes = %v", w)
	}
	sec := app.secret("agw-gw-edge")
	if sec == nil || app.tokenIn("agw-gw-edge") != fakeToken || sec.Object["type"] != "Opaque" ||
		sec.GetLabels()[gatewayTokenLabel] != "true" || sec.GetLabels()[managedByLabel] != "agent-flow-ui" || len(sec.GetLabels()) != 2 {
		t.Errorf("Secret = %v", sec)
	}
	raw, reg, notes := app.configMap()
	if notes != "keep me" {
		t.Errorf("another ConfigMap key changed: %q", notes)
	}
	if len(reg) != 2 || reg[0].Name != "primary-gateway" || reg[0].Token.Name != legacySecret || len(reg[0].TrafficURLs) != 2 || len(reg[0].Listeners) != 3 {
		t.Errorf("the existing entry changed: %+v", reg)
	}
	if g := reg[1]; g.Name != "edge" || g.TrafficURL != "http://gw.example.test:45371" || fmt.Sprint(g.TrafficURLs) != "[http://gw.example.test:45381]" ||
		g.Token != (SecretRef{"agw-gw-edge", "token"}) || g.AdminURL != "http://gw.example.test:45449" {
		t.Errorf("new entry = %+v", g)
	}
	if !strings.HasPrefix(raw, "[\n  {\n    \"name\": \"primary-gateway\",\n") || strings.Contains(raw, "\\u0026") {
		t.Errorf("gateways.json is not an indented list:\n%s", raw)
	}
	if !app.s.Builder.ext.at.IsZero() {
		t.Error("the registry cache was not reset")
	}
	if l := app.logs.String(); !strings.Contains(l, `"Ada Admin"`) || !strings.Contains(l, "created") || !strings.Contains(l, `"edge"`) {
		t.Errorf("log = %q", l)
	}
	l := app.list()
	if fmt.Sprint(l["edge"]) != fmt.Sprint(want) {
		t.Errorf("list entry = %v", l["edge"])
	}
	if g := l["primary-gateway"]; g["managed"] != false || g["hasToken"] != true || len(g["trafficUrls"].([]any)) != 3 {
		t.Errorf("list entry = %v", g)
	}

	// The same name again.
	before := len(app.writes())
	if code, out := app.as(app.admin, "POST", "/api/gateways", gwBody("edge", map[string]any{"adminToken": fakeToken2})); code != 409 {
		t.Errorf("duplicate create = %d %v", code, out)
	}
	if len(app.writes()) != before || app.tokenIn("agw-gw-edge") != fakeToken {
		t.Error("a duplicate create wrote something")
	}

	// An admin API with no token: an entry and no Secret.
	code, out = app.as(app.admin, "POST", "/api/gateways", gwBody("open", map[string]any{"adminToken": nil, "listeners": nil, "keys": nil, "trafficUrls": []string{"https://gw.example.test/a?x=1&y=2"}}))
	if code != 201 || out["hasToken"] != false || out["managed"] != false || fmt.Sprint(out["listeners"]) != "[]" || fmt.Sprint(out["keys"]) != "[]" {
		t.Errorf("create without a token = %d %v", code, out)
	}
	if app.secret("agw-gw-open") != nil {
		t.Error("a Secret was made for no token")
	}
	if raw, reg, _ := app.configMap(); len(reg) != 3 || reg[2].Token.Name != "" || !strings.Contains(raw, "x=1&y=2") {
		t.Errorf("registry = %s", raw)
	}
}

func TestGwAdminCreateFailures(t *testing.T) {
	// The ConfigMap write fails: the Secret just made is taken away again.
	app := newGwApp(t)
	app.kube.PrependReactor("update", "configmaps", func(k8stesting.Action) (bool, kruntime.Object, error) {
		return true, nil, apierrors.NewForbidden(schema.GroupResource{Resource: "configmaps"}, gatewayConfigMap, fmt.Errorf("no"))
	})
	if code, out := app.as(app.admin, "POST", "/api/gateways", gwBody("edge", nil)); code != 503 || !strings.Contains(fmt.Sprint(out["error"]), "rbac.yaml") {
		t.Errorf("create = %d %v", code, out)
	}
	if app.secret("agw-gw-edge") != nil {
		t.Error("the Secret of a failed create was left behind")
	}

	// A Secret of that name exists and is not ours: nothing is written.
	app = newGwApp(t)
	_, err := app.kube.Resource(secretGVR).Namespace(gatewayNamespace).Create(t.Context(), fakeSecret("agw-gw-edge", false, map[string]any{"token": b64std(legacyToken)}), metav1.CreateOptions{})
	if err != nil {
		t.Fatal(err)
	}
	app.kube.ClearActions()
	if code, out := app.as(app.admin, "POST", "/api/gateways", gwBody("edge", nil)); code != 409 {
		t.Errorf("create over a foreign Secret = %d %v", code, out)
	}
	if w := app.writes(); len(w) != 0 || app.tokenIn("agw-gw-edge") != legacyToken {
		t.Errorf("writes = %v", w)
	}
}

func TestGwAdminConflictRetry(t *testing.T) {
	app := newGwApp(t)
	conflicts := 1
	app.kube.PrependReactor("update", "configmaps", func(k8stesting.Action) (bool, kruntime.Object, error) {
		if conflicts > 0 {
			conflicts--
			return true, nil, apierrors.NewConflict(schema.GroupResource{Resource: "configmaps"}, gatewayConfigMap, fmt.Errorf("changed"))
		}
		return false, nil, nil
	})
	if code, out := app.as(app.admin, "POST", "/api/gateways", gwBody("edge", nil)); code != 201 {
		t.Fatalf("create after one conflict = %d %v", code, out)
	}
	if _, reg, _ := app.configMap(); len(reg) != 2 {
		t.Errorf("registry = %+v", reg)
	}
	conflicts = 99
	app.kube.ClearActions()
	if code, out := app.as(app.admin, "DELETE", "/api/gateways/edge", nil); code != 409 {
		t.Errorf("delete under constant conflict = %d %v", code, out)
	}
	if w := app.writes(); fmt.Sprint(w) != "[update configmaps update configmaps update configmaps]" {
		t.Errorf("writes = %v, want three tries and the Secret untouched", w)
	}
	if app.secret("agw-gw-edge") == nil {
		t.Error("the Secret went although the entry stayed")
	}
}

func TestGwAdminUpdate(t *testing.T) {
	app := newGwApp(t)
	if code, out := app.as(app.admin, "POST", "/api/gateways", gwBody("edge", nil)); code != 201 {
		t.Fatalf("create = %d %v", code, out)
	}
	app.kube.ClearActions()

	// An empty token keeps the Secret as it is.
	code, out := app.as(app.admin, "PUT", "/api/gateways/edge", gwBody("edge", map[string]any{"adminToken": "", "listeners": []string{"only"}, "trafficUrls": []string{"http://gw.example.test:1"}, "adminUrl": "http://gw.example.test:45449/admin"}))
	if code != 200 || fmt.Sprint(out["listeners"]) != "[only]" || out["hasToken"] != true || out["managed"] != true || out["trafficUrl"] != "http://gw.example.test:1" {
		t.Errorf("update = %d %v", code, out)
	}
	if w := app.writes(); fmt.Sprint(w) != "[update configmaps]" || app.tokenIn("agw-gw-edge") != fakeToken {
		t.Errorf("writes = %v", w)
	}
	if _, reg, notes := app.configMap(); len(reg) != 2 || reg[1].Token != (SecretRef{"agw-gw-edge", "token"}) || len(reg[1].TrafficURLs) != 0 || reg[0].Name != "primary-gateway" || notes != "keep me" {
		t.Errorf("registry = %+v", reg)
	}

	// A new token on our own Secret: updated in place, before the ConfigMap.
	app.kube.ClearActions()
	if code, out := app.as(app.admin, "PUT", "/api/gateways/edge", gwBody("", map[string]any{"adminToken": fakeToken2})); code != 200 {
		t.Errorf("update with a token = %d %v", code, out)
	}
	if w := app.writes(); fmt.Sprint(w) != "[update secrets update configmaps]" || app.tokenIn("agw-gw-edge") != fakeToken2 {
		t.Errorf("writes = %v", w)
	}
	if sec := app.secret("agw-gw-edge"); sec.GetLabels()[gatewayTokenLabel] != "true" {
		t.Errorf("the label went: %v", sec.GetLabels())
	}

	// The name cannot change, and an unknown name is not created.
	if code, out := app.as(app.admin, "PUT", "/api/gateways/edge", gwBody("other", nil)); code != 400 || out["error"] != "the name cannot change" {
		t.Errorf("rename = %d %v", code, out)
	}
	if code, out := app.as(app.admin, "PUT", "/api/gateways/nowhere", gwBody("nowhere", nil)); code != 404 {
		t.Errorf("update of a missing entry = %d %v", code, out)
	}
	if app.secret("agw-gw-nowhere") != nil {
		t.Error("a Secret was made for a missing entry")
	}

	// The stored token does not follow the entry to another host.
	app.kube.ClearActions()
	if code, out := app.as(app.admin, "PUT", "/api/gateways/edge", gwBody("edge", map[string]any{"adminToken": "", "adminUrl": "http://evil.example.test:45449"})); code != 400 {
		t.Errorf("move to another host with the stored token = %d %v", code, out)
	}
	if w := app.writes(); len(w) != 0 {
		t.Errorf("writes = %v", w)
	}
	if l := app.logs.String(); strings.Count(l, "updated") != 2 || strings.Count(l, "created") != 1 {
		t.Errorf("log = %q", l)
	}
}

func TestGwAdminUpdateUnlabelled(t *testing.T) {
	app := newGwApp(t)
	before := app.secret(legacySecret)
	name := "primary-gateway"
	body := gwBody(name, map[string]any{"adminUrl": "http://router.example.internal:45449"})

	// No token: the entry keeps pointing at the Secret it was given.
	if code, out := app.as(app.admin, "PUT", "/api/gateways/"+name, gwBody(name, map[string]any{"adminUrl": "http://router.example.internal:45449", "adminToken": ""})); code != 200 || out["managed"] != false || out["hasToken"] != true {
		t.Errorf("update = %d %v", code, out)
	}
	if _, reg, _ := app.configMap(); reg[0].Token != (SecretRef{legacySecret, "token"}) {
		t.Errorf("entry = %+v", reg[0])
	}

	// A token: a Secret of our own, the entry repointed, the old one untouched.
	app.kube.ClearActions()
	code, out := app.as(app.admin, "PUT", "/api/gateways/"+name, body)
	if code != 200 || out["managed"] != true || out["hasToken"] != true || fmt.Sprint(out["tokenSecret"]) != fmt.Sprint(map[string]any{"name": "agw-gw-" + name, "key": "token"}) {
		t.Errorf("update with a token = %d %v", code, out)
	}
	if w := app.writes(); fmt.Sprint(w) != "[create secrets update configmaps]" {
		t.Errorf("writes = %v", w)
	}
	if app.tokenIn("agw-gw-"+name) != fakeToken || !managed(app.secret("agw-gw-"+name)) {
		t.Error("the new Secret is not a labelled one holding the token")
	}
	if after := app.secret(legacySecret); after == nil || fmt.Sprint(after.Object) != fmt.Sprint(before.Object) {
		t.Errorf("the unlabelled Secret changed: %v", after)
	}
	if _, reg, _ := app.configMap(); len(reg) != 1 || reg[0].Token != (SecretRef{"agw-gw-" + name, "token"}) {
		t.Errorf("entry = %+v", reg)
	}
}

func TestGwAdminDelete(t *testing.T) {
	app := newGwApp(t)
	if code, out := app.as(app.admin, "POST", "/api/gateways", gwBody("edge", nil)); code != 201 {
		t.Fatalf("create = %d %v", code, out)
	}
	app.kube.ClearActions()
	if code, out := app.as(app.admin, "DELETE", "/api/gateways/nowhere", nil); code != 404 || len(app.writes()) != 0 {
		t.Errorf("delete of a missing entry = %d %v, writes %v", code, out, app.writes())
	}

	// Our own: the entry, then the Secret.
	if code, out := app.as(app.admin, "DELETE", "/api/gateways/edge", nil); code != 200 || out["deleted"] != "edge" || out["warning"] != nil {
		t.Errorf("delete = %d %v", code, out)
	}
	if w := app.writes(); fmt.Sprint(w) != "[update configmaps delete secrets]" {
		t.Errorf("writes = %v", w)
	}
	if app.secret("agw-gw-edge") != nil {
		t.Error("the labelled Secret is still there")
	}
	if _, reg, notes := app.configMap(); len(reg) != 1 || reg[0].Name != "primary-gateway" || notes != "keep me" {
		t.Errorf("registry = %+v", reg)
	}
	if l := app.logs.String(); !strings.Contains(l, "deleted") || !strings.Contains(l, `"Ada Admin"`) {
		t.Errorf("log = %q", l)
	}

	// One pointing at a Secret that is not ours: the entry only.
	app.kube.ClearActions()
	app.s.Builder.ext.at = time.Unix(1, 0)
	if code, out := app.as(app.admin, "DELETE", "/api/gateways/primary-gateway", nil); code != 200 {
		t.Errorf("delete = %d %v", code, out)
	}
	if w := app.writes(); fmt.Sprint(w) != "[update configmaps]" {
		t.Errorf("writes = %v", w)
	}
	if app.tokenIn(legacySecret) != legacyToken {
		t.Error("the unlabelled Secret was touched")
	}
	if raw, reg, _ := app.configMap(); len(reg) != 0 || strings.TrimSpace(raw) != "[]" {
		t.Errorf("registry = %q", raw)
	}
	if !app.s.Builder.ext.at.IsZero() {
		t.Error("the registry cache was not reset")
	}
	if l := app.list(); len(l) != 0 {
		t.Errorf("list = %v", l)
	}
}

func TestGwAdminValidation(t *testing.T) {
	app := newGwApp(t)
	many := func(n int, format string) []string {
		out := []string{}
		for i := range n {
			out = append(out, fmt.Sprintf(format, i))
		}
		return out
	}
	for name, change := range map[string]map[string]any{
		"empty name":             {"name": ""},
		"upper-case name":        {"name": "Edge"},
		"name with a dot":        {"name": "edge.one"},
		"name starting -":        {"name": "-edge"},
		"name ending -":          {"name": "edge-"},
		"name of 51":             {"name": strings.Repeat("a", 51)},
		"name with a slash":      {"name": "a/b"},
		"no traffic URL":         {"trafficUrls": []string{}},
		"traffic URLs missing":   {"trafficUrls": nil},
		"nine traffic URLs":      {"trafficUrls": many(9, "http://gw.example.test:%d")},
		"relative traffic URL":   {"trafficUrls": []string{"/v1"}},
		"traffic URL no scheme":  {"trafficUrls": []string{"gw.example.test:45371"}},
		"traffic URL ftp":        {"trafficUrls": []string{"ftp://gw.example.test"}},
		"traffic URL no host":    {"trafficUrls": []string{"http:///v1"}},
		"traffic URL userinfo":   {"trafficUrls": []string{"http://user:pw-FAKE@gw.example.test"}},
		"traffic URL fragment":   {"trafficUrls": []string{"http://gw.example.test/#x"}},
		"traffic URL with space": {"trafficUrls": []string{"http://gw.example.test/a b"}},
		"second traffic URL bad": {"trafficUrls": []string{"http://gw.example.test", "javascript:alert(1)"}},
		"no admin URL":           {"adminUrl": ""},
		"admin URL missing":      {"adminUrl": nil},
		"admin URL file":         {"adminUrl": "file:///etc/passwd"},
		"admin URL userinfo":     {"adminUrl": "http://user@gw.example.test:45449"},
		"admin URL fragment":     {"adminUrl": "http://gw.example.test:45449/#"},
		"admin URL port only":    {"adminUrl": "http://:45449"},
		"listener with a space":  {"listeners": []string{"cli", "has space"}},
		"empty listener":         {"listeners": []string{""}},
		"listener of 65":         {"listeners": []string{strings.Repeat("a", 65)}},
		"33 listeners":           {"listeners": many(33, "l%d")},
		"key with a colon":       {"keys": []string{"a:b"}},
		"33 keys":                {"keys": many(33, "k%d")},
		"token too long":         {"adminToken": strings.Repeat("a", 4097)},
		"token with a space":     {"adminToken": "sk-FAKE not-real"},
		"token with a newline":   {"adminToken": "sk-FAKE-not-real\n"},
		"token with a control":   {"adminToken": "sk-FAKE\x00not-real"},
	} {
		code, out := app.as(app.admin, "POST", "/api/gateways", gwBody("edge", change))
		if msg, _ := out["error"].(string); code != 400 || msg == "" {
			t.Errorf("%s: create = %d %v", name, code, out)
		}
		if _, changesName := change["name"]; !changesName {
			if code, out := app.as(app.admin, "PUT", "/api/gateways/primary-gateway", gwBody("", change)); code != 400 {
				t.Errorf("%s: update = %d %v", name, code, out)
			}
		}
	}
	for name, body := range map[string]string{"not JSON": "{", "a list": "[]", "wrong type": `{"name": 7}`} {
		if w := app.raw(app.admin, "POST", "/api/gateways", body); w.Code != 400 {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
	}
	if w := app.writes(); len(w) != 0 {
		t.Errorf("invalid requests wrote: %v", w)
	}

	// The edges of what is allowed.
	ok := gwBody(strings.Repeat("a", 50), map[string]any{"trafficUrls": many(8, "https://gw.example.test:%d/v1?a=b"),
		"listeners": append(many(32, "l%d"), many(32, "l%d")...), "keys": []string{"A.b_c/d-e", strings.Repeat("k", 64)},
		"adminToken": strings.Repeat("t", 4096)})
	code, out := app.as(app.admin, "POST", "/api/gateways", ok)
	if code != 201 || len(out["listeners"].([]any)) != 32 || len(out["trafficUrls"].([]any)) != 8 {
		t.Errorf("create at the limits = %d %v", code, out)
	}
	if code, out := app.as(app.admin, "POST", "/api/gateways", gwBody("a", nil)); code != 201 {
		t.Errorf("one-letter name = %d %v", code, out)
	}
}

// fakeAdmin is a gateway's read-only admin front asking for token.
func fakeAdmin(t *testing.T, token string) (*httptest.Server, *[]string) {
	seen := &[]string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*seen = append(*seen, r.Header.Get("Authorization"))
		if r.Header.Get("Authorization") != "Bearer "+token {
			fail(w, 401, fmt.Errorf("bearer token required, not %s", r.Header.Get("Authorization")))
			return
		}
		if r.URL.Path != "/summary" {
			fail(w, 403, fmt.Errorf("only /summary is served"))
			return
		}
		s := newSummary()
		s.Version = "1.2.3-fake"
		s.Listeners = []AGWListener{{Port: "45371", Name: "cli", Routes: []AGWRoute{{Name: "llm:request"}, {Name: "llm:models"}}}, {Port: "45381", Name: "orchard", Routes: []AGWRoute{}}}
		writeJSON(w, 200, s)
	}))
	t.Cleanup(srv.Close)
	return srv, seen
}

func TestGwAdminTestConnection(t *testing.T) {
	app := newGwApp(t)
	admin, seen := fakeAdmin(t, fakeToken)

	code, out := app.as(app.admin, "POST", "/api/gateways/test", map[string]any{"adminUrl": admin.URL + "/", "adminToken": fakeToken})
	want := map[string]any{"ok": true, "version": "1.2.3-fake", "listeners": []any{
		map[string]any{"name": "cli", "port": "45371", "routes": 2}, map[string]any{"name": "orchard", "port": "45381", "routes": 0}}}
	if code != 200 || fmt.Sprint(out) != fmt.Sprint(want) {
		t.Errorf("test = %d %v\nwant %v", code, out, want)
	}

	if len(*seen) != 1 || (*seen)[0] != "Bearer "+fakeToken {
		t.Errorf("the admin API saw %d requests", len(*seen))
	}

	// A wrong token and no token are answers, not HTTP errors.
	for _, tok := range []string{fakeToken2, ""} {
		code, out = app.as(app.admin, "POST", "/api/gateways/test", map[string]any{"adminUrl": admin.URL, "adminToken": tok})
		if code != 200 || out["ok"] != false || out["error"] != "admin URL answered 401" || fmt.Sprint(out["listeners"]) != "[]" {
			t.Errorf("wrong token %q: %d %v", tok, code, out)
		}
	}

	// Nothing listening.
	dead := httptest.NewServer(http.NotFoundHandler())
	deadURL := dead.URL
	dead.Close()
	code, out = app.as(app.admin, "POST", "/api/gateways/test", map[string]any{"adminUrl": deadURL, "adminToken": fakeToken})
	if code != 200 || out["ok"] != false || out["error"] != "admin URL not reachable" {
		t.Errorf("unreachable: %d %v", code, out)
	}

	// Not a URL to call at all.
	for _, u := range []string{"", "file:///etc/passwd", "http://user:pw-FAKE@gw.example.test", "gw.example.test"} {
		if code, out := app.as(app.admin, "POST", "/api/gateways/test", map[string]any{"adminUrl": u}); code != 400 {
			t.Errorf("adminUrl %q: %d %v", u, code, out)
		}
	}
	if code, out := app.as(app.admin, "POST", "/api/gateways/test", map[string]any{"adminUrl": admin.URL, "adminToken": "sk-FAKE with space"}); code != 400 {
		t.Errorf("bad token: %d %v", code, out)
	}
	if w := app.writes(); len(w) != 0 {
		t.Errorf("a test wrote: %v", w)
	}
}

func TestGwAdminTestStoredToken(t *testing.T) {
	app := newGwApp(t)
	admin, seen := fakeAdmin(t, fakeToken)
	if code, out := app.as(app.admin, "POST", "/api/gateways", gwBody("edge", map[string]any{"adminUrl": admin.URL})); code != 201 {
		t.Fatalf("create = %d %v", code, out)
	}
	app.kube.ClearActions()

	// The name and no token: the stored one is sent.
	code, out := app.as(app.admin, "POST", "/api/gateways/test", map[string]any{"name": "edge", "adminUrl": admin.URL + "/"})
	if code != 200 || out["ok"] != true || out["version"] != "1.2.3-fake" {
		t.Errorf("test with the stored token = %d %v", code, out)
	}
	if n := len(*seen); n == 0 || (*seen)[n-1] != "Bearer "+fakeToken {
		t.Errorf("the admin API saw %d requests, the last without the stored token", n)
	}

	// A token given wins over the stored one.
	code, out = app.as(app.admin, "POST", "/api/gateways/test", map[string]any{"name": "edge", "adminUrl": admin.URL, "adminToken": fakeToken2})
	if code != 200 || out["ok"] != false || (*seen)[len(*seen)-1] != "Bearer "+fakeToken2 {
		t.Errorf("test with a given token = %d %v", code, out)
	}

	// The stored token is never sent to a host it was not registered for.
	other, otherSeen := fakeAdmin(t, fakeToken)
	code, out = app.as(app.admin, "POST", "/api/gateways/test", map[string]any{"name": "edge", "adminUrl": other.URL})
	if code != 200 || out["ok"] != false || len(*otherSeen) != 0 {
		t.Errorf("stored token to another host = %d %v, requests %d", code, out, len(*otherSeen))
	}

	// An unknown name has no stored token: the call goes out without one.
	code, out = app.as(app.admin, "POST", "/api/gateways/test", map[string]any{"name": "nowhere", "adminUrl": other.URL})
	if code != 200 || out["ok"] != false || len(*otherSeen) != 1 || (*otherSeen)[0] != "" {
		t.Errorf("unknown name = %d %v, saw %v", code, out, *otherSeen)
	}

	// The entry's Secret is gone.
	if err := app.kube.Resource(secretGVR).Namespace(gatewayNamespace).Delete(t.Context(), "agw-gw-edge", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	app.kube.ClearActions()
	n := len(*seen)
	code, out = app.as(app.admin, "POST", "/api/gateways/test", map[string]any{"name": "edge", "adminUrl": admin.URL})
	if code != 200 || out["ok"] != false || out["error"] != "the admin Secret could not be read" || len(*seen) != n {
		t.Errorf("missing Secret = %d %v", code, out)
	}
	if l := app.list(); l["edge"]["hasToken"] != false || l["edge"]["managed"] != false {
		t.Errorf("list entry without its Secret = %v", l["edge"])
	}
	if w := app.writes(); len(w) != 0 {
		t.Errorf("a test wrote: %v", w)
	}
}

func TestGwAdminNoCluster(t *testing.T) {
	app := newGwApp(t)
	app.s.auth.gw = nil
	if w := app.raw([2]string{}, "GET", "/api/gateways", nil); w.Code != 503 {
		t.Errorf("list without a cluster = %d %s", w.Code, w.Body)
	}
	if code, out := app.as(app.admin, "POST", "/api/gateways", gwBody("edge", nil)); code != 503 || out["error"] != "no cluster client" {
		t.Errorf("create without a cluster = %d %v", code, out)
	}
}
