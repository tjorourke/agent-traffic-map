package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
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

const egNS = "example-pairs"

func egPolicy(ns, name, rv string, origins ...string) *unstructured.Unstructured {
	dests := []any{}
	for _, o := range origins {
		dests = append(dests, map[string]any{"origin": o})
	}
	return &unstructured.Unstructured{Object: map[string]any{"apiVersion": egressAPIVersion, "kind": egressKind,
		"metadata": map[string]any{"name": name, "namespace": ns, "resourceVersion": rv, "uid": "uid-" + name, "generation": int64(1),
			"annotations":   map[string]any{lastAppliedAnnotation: `{"noise":true}`},
			"managedFields": []any{map[string]any{"manager": "kubectl"}}},
		"spec": map[string]any{"destinations": dests}}}
}

func egAgent(ns, name string, policies ...string) *unstructured.Unstructured {
	refs := []any{}
	for _, p := range policies {
		refs = append(refs, map[string]any{"name": p})
	}
	return &unstructured.Unstructured{Object: map[string]any{"apiVersion": egressAPIVersion, "kind": "Agent",
		"metadata": map[string]any{"name": name, "namespace": ns}, "spec": map[string]any{"egressPolicyRefs": refs}}}
}

// egApp is the egress routes over a fake cluster that behaves like the API
// server where it matters here: a dry run stores nothing, a write moves the
// resourceVersion on, a stale one is a conflict and an empty list is invalid.
type egApp struct {
	t      *testing.T
	s      *Server
	mux    *http.ServeMux
	kube   *dynamicfake.FakeDynamicClient
	lister fakeLister
	clock  time.Time
	logs   *bytes.Buffer
	dir    string
	admin  [2]string
	viewer [2]string
	rv     int
	refuse string // a dry run or write is refused with this
}

func newEgApp(t *testing.T, objs ...kruntime.Object) *egApp {
	app := &egApp{t: t, clock: time.Unix(1_800_000_000, 0), logs: &bytes.Buffer{}, mux: http.NewServeMux(), dir: t.TempDir(), rv: 1000}
	if objs == nil {
		objs = []kruntime.Object{egPolicy(egNS, "allow-example", "41", "https://example.com")}
	}
	app.kube = dynamicfake.NewSimpleDynamicClientWithCustomListKinds(kruntime.NewScheme(),
		map[schema.GroupVersionResource]string{egressGVR: "EgressPolicyList"}, objs...)
	app.kube.PrependReactor("*", "egresspolicies", app.react)
	app.lister = fakeLister{"agents": {egAgent(egNS, "egress-good", "allow-example"), egAgent(egNS, "egress-bad", "allow-example"),
		egAgent(egNS, "limit-good"), egAgent("kube-system", "sneaky"), egAgent("orchard", "bot")}}
	a := testAuthState("https://keycloak.test/realms/test", func() time.Time { return app.clock })
	app.s = &Server{Builder: &Builder{Lister: app.lister, Store: NewStore()}, auth: a}
	app.s.eg.client, app.s.eg.dir = app.kube, app.dir
	app.admin = [2]string{cookieFor(a, session{Sub: "u-1", Name: "Ada Admin", Admin: true, CSRF: "csrf-FAKE-admin"}), "csrf-FAKE-admin"}
	app.viewer = [2]string{cookieFor(a, session{Sub: "u-2", Name: "Vic Viewer", CSRF: "csrf-FAKE-viewer"}), "csrf-FAKE-viewer"}
	app.s.egressRoutes(app.mux)
	log.SetOutput(app.logs)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	return app
}

func (a *egApp) react(action k8stesting.Action) (bool, kruntime.Object, error) {
	var obj *unstructured.Unstructured
	var dry []string
	switch act := action.(type) {
	case k8stesting.CreateActionImpl:
		obj, dry = act.GetObject().(*unstructured.Unstructured), act.CreateOptions.DryRun
	case k8stesting.UpdateActionImpl:
		obj, dry = act.GetObject().(*unstructured.Unstructured), act.UpdateOptions.DryRun
		have, err := a.kube.Tracker().Get(egressGVR, action.GetNamespace(), obj.GetName())
		if err != nil {
			return true, nil, err
		}
		if rv := have.(*unstructured.Unstructured).GetResourceVersion(); rv != obj.GetResourceVersion() {
			return true, nil, apierrors.NewConflict(egressGVR.GroupResource(), obj.GetName(), fmt.Errorf("the object has been modified"))
		}
	default:
		return false, nil, nil
	}
	if a.refuse != "" {
		return true, nil, apierrors.NewForbidden(egressGVR.GroupResource(), obj.GetName(), fmt.Errorf("%s", a.refuse))
	}
	if len(destinationsOf(asMap(obj.Object["spec"]))) == 0 {
		return true, nil, apierrors.NewInvalid(schema.GroupKind{Group: "api.kagent.dev", Kind: egressKind}, obj.GetName(), nil)
	}
	for _, o := range originsOf(asMap(obj.Object["spec"])) {
		if !egressOriginRe.MatchString(o) {
			return true, nil, apierrors.NewBadRequest("spec.destinations[0].origin in body should match the pattern")
		}
	}
	if len(dry) > 0 {
		return true, obj, nil
	}
	a.rv++
	obj.SetResourceVersion(strconv.Itoa(a.rv))
	return false, nil, nil
}

func (a *egApp) as(who [2]string, method, path string, body any) (int, map[string]any) {
	a.t.Helper()
	b, _ := json.Marshal(body)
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
	out := map[string]any{}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		a.t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body)
	}
	return w.Code, out
}

// writes is what changed the cluster: dry runs are left out.
func (a *egApp) writes() []string {
	out := []string{}
	for _, act := range a.kube.Actions() {
		switch x := act.(type) {
		case k8stesting.CreateActionImpl:
			if len(x.CreateOptions.DryRun) == 0 {
				out = append(out, "create")
			}
		case k8stesting.UpdateActionImpl:
			if len(x.UpdateOptions.DryRun) == 0 {
				out = append(out, "update")
			}
		default:
			if v := act.GetVerb(); v != "get" && v != "list" && v != "watch" {
				out = append(out, v)
			}
		}
	}
	return out
}

func (a *egApp) origins(ns, name string) []string {
	a.t.Helper()
	o, err := a.kube.Resource(egressGVR).Namespace(ns).Get(a.t.Context(), name, metav1.GetOptions{})
	if err != nil {
		a.t.Fatal(err)
	}
	return originsOf(asMap(o.Object["spec"]))
}

func (a *egApp) preview(body map[string]any) map[string]any {
	a.t.Helper()
	code, out := a.as([2]string{}, "POST", "/api/egress/preview", body)
	if code != 200 {
		a.t.Fatalf("preview = %d %v", code, out)
	}
	return out
}

func strs(v any) []string {
	out := []string{}
	l, _ := v.([]any)
	for _, x := range l {
		out = append(out, fmt.Sprint(x))
	}
	return out
}

func TestEgressRefusals(t *testing.T) {
	app := newEgApp(t)
	token := app.preview(map[string]any{"namespace": egNS, "deny": []string{"example.com"}})["previewToken"]
	before := len(app.kube.Actions())
	none := [2]string{}
	for _, tc := range []struct {
		name string
		who  [2]string
		code int
		msg  string
	}{
		{"visitor", none, 401, "sign in required"},
		{"CSRF header but no session", [2]string{"", "csrf-FAKE-admin"}, 401, "sign in required"},
		{"not admin", app.viewer, 403, "this action requires an administrator"},
		{"admin without CSRF", [2]string{app.admin[0], ""}, 403, "CSRF token missing or wrong"},
		{"admin with another CSRF", [2]string{app.admin[0], app.viewer[1]}, 403, "CSRF token missing or wrong"},
	} {
		for path, body := range map[string]map[string]any{
			"/api/egress/apply":  {"namespace": egNS, "previewToken": token},
			"/api/egress/revert": {"namespace": egNS, "revision": "rev-x"},
		} {
			if code, out := app.as(tc.who, "POST", path, body); code != tc.code || out["error"] != tc.msg {
				t.Errorf("%s %s: %d %v, want %d %q", tc.name, path, code, out, tc.code, tc.msg)
			}
		}
	}
	if len(app.kube.Actions()) != before {
		t.Errorf("refused requests reached the cluster: %v", app.kube.Actions()[before:])
	}
	if got := app.origins(egNS, "allow-example"); !slices.Equal(got, []string{"https://example.com"}) {
		t.Errorf("the policy changed: %v", got)
	}

	// The same guard as the other POSTs: JSON from this origin.
	r := httptest.NewRequest("POST", "http://"+testHost+"/api/egress/preview", strings.NewReader(`{}`))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Origin", "http://evil.test")
	w := httptest.NewRecorder()
	app.mux.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Errorf("cross-origin preview = %d", w.Code)
	}
	r = httptest.NewRequest("POST", "http://"+testHost+"/api/egress/apply", strings.NewReader(`namespace=x`))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	r.AddCookie(&http.Cookie{Name: sessionCookie, Value: app.admin[0]})
	r.Header.Set("X-CSRF-Token", app.admin[1])
	w = httptest.NewRecorder()
	app.mux.ServeHTTP(w, r)
	if w.Code != 415 {
		t.Errorf("form apply = %d", w.Code)
	}

	// Without sign-in configured every write answers 503.
	app.s.auth.issuer = ""
	if code, _ := app.as(app.admin, "POST", "/api/egress/apply", map[string]any{"namespace": egNS, "previewToken": token}); code != 503 {
		t.Errorf("unconfigured apply = %d", code)
	}
}

func TestEgressPreviewDenyLastHost(t *testing.T) {
	app := newEgApp(t)
	out := app.preview(map[string]any{"namespace": egNS, "deny": []string{"Example.com"}})
	if out["policy"] != "allow-example" || out["action"] != "update" || out["changed"] != true || out["resourceVersion"] != "41" || out["placeholder"] != true {
		t.Errorf("preview = %v", out)
	}
	if got := strs(out["removed"]); !slices.Equal(got, []string{"https://example.com"}) || len(strs(out["added"])) != 0 {
		t.Errorf("removed %v added %v", got, out["added"])
	}
	if out["summary"] != "denied https://example.com" {
		t.Errorf("summary = %v", out["summary"])
	}
	wantYAML := "apiVersion: api.kagent.dev/v1alpha3\nkind: EgressPolicy\nmetadata:\n  name: allow-example\n  namespace: example-pairs\nspec:\n  destinations:\n  - origin: https://no-egress.invalid\n"
	if out["yaml"] != wantYAML {
		t.Errorf("yaml =\n%s", out["yaml"])
	}
	wantDiff := "--- live example-pairs/allow-example (resourceVersion 41)\n+++ proposed example-pairs/allow-example\n@@ -5,4 +5,4 @@\n" +
		"   namespace: example-pairs\n spec:\n   destinations:\n-  - origin: https://example.com\n+  - origin: https://no-egress.invalid\n"
	if out["diff"] != wantDiff {
		t.Errorf("diff =\n%s", out["diff"])
	}
	for _, noise := range []string{"managedFields", "last-applied", "resourceVersion:", "uid", "status"} {
		if strings.Contains(fmt.Sprint(out["yaml"], out["liveYaml"]), noise) {
			t.Errorf("the YAML carries %s", noise)
		}
	}
	if dr := asMap(out["dryRun"]); dr["passed"] != true || out["previewToken"] == nil || out["expiresAt"] == nil {
		t.Errorf("dry run = %v, token %v", dr, out["previewToken"])
	}
	if w := app.writes(); len(w) != 0 {
		t.Errorf("a preview wrote: %v", w)
	}
	if got := app.origins(egNS, "allow-example"); !slices.Equal(got, []string{"https://example.com"}) {
		t.Errorf("a preview changed the policy: %v", got)
	}
}

func TestEgressPreviewAllowAndDeny(t *testing.T) {
	app := newEgApp(t, egPolicy(egNS, "allow-example", "41", "https://example.com", "https://api.example.org", "http://example.com"),
		egPolicy(egNS, "other", "7", "https://*.example.net", "https://example.com"))
	out := app.preview(map[string]any{"namespace": egNS, "policy": "allow-example",
		"allow": []string{"httpbin.org", "http://plain.example.org", "internal.example.org:8443", "api.example.org", "https://*.wild.example.org"},
		"deny":  []string{"example.com"}})
	if got := strs(out["removed"]); !slices.Equal(got, []string{"https://example.com", "http://example.com"}) {
		t.Errorf("removed = %v", got)
	}
	want := []string{"https://httpbin.org", "http://plain.example.org", "https://internal.example.org:8443", "https://*.wild.example.org"}
	if got := strs(out["added"]); !slices.Equal(got, want) {
		t.Errorf("added = %v", got)
	}
	yaml := fmt.Sprint(out["yaml"])
	for _, o := range append(want, "https://api.example.org") {
		if strings.Count(yaml, "origin: "+o+"\n") != 1 && strings.Count(yaml, "origin: '"+o+"'\n") != 1 {
			t.Errorf("%s is not in the YAML once:\n%s", o, yaml)
		}
	}
	if strings.Contains(yaml, "origin: https://example.com\n") || strings.Contains(yaml, egressPlaceholder) {
		t.Errorf("yaml =\n%s", yaml)
	}
	warnings := strings.Join(strs(out["warnings"]), "\n")
	for _, w := range []string{"api.example.org is already granted by https://api.example.org", "EgressPolicy other also grants example.com"} {
		if !strings.Contains(warnings, w) {
			t.Errorf("no warning %q in:\n%s", w, warnings)
		}
	}
	// Denying only one scheme of a host.
	out = app.preview(map[string]any{"namespace": egNS, "policy": "allow-example", "deny": []string{"http://example.com"}})
	if got := strs(out["removed"]); !slices.Equal(got, []string{"http://example.com"}) {
		t.Errorf("removed = %v", got)
	}
	// Allowing something that is already there changes nothing and gives no token.
	out = app.preview(map[string]any{"namespace": egNS, "policy": "allow-example", "allow": []string{"example.com"}})
	if out["changed"] != false || out["action"] != "none" || out["previewToken"] != nil || out["diff"] != "" {
		t.Errorf("no-op preview = %v", out)
	}
}

func TestEgressPreviewRefused(t *testing.T) {
	app := newEgApp(t, egPolicy(egNS, "allow-example", "41", "https://example.com", "https://*.example.net"),
		egPolicy(egNS, "other", "7", "https://other.example.org"), egPolicy("empty-ns", "p", "1", "https://example.com"))
	for _, tc := range []struct {
		name string
		body map[string]any
		code int
		msg  string
	}{
		{"system namespace", map[string]any{"namespace": "kube-system", "deny": []string{"example.com"}}, 400, "system namespace"},
		{"the app's own namespace", map[string]any{"namespace": gatewayNamespace, "deny": []string{"example.com"}}, 400, "system namespace"},
		{"namespace without agents", map[string]any{"namespace": "empty-ns", "deny": []string{"example.com"}}, 400, "no kagent Agent"},
		{"bad namespace", map[string]any{"namespace": "../x", "deny": []string{"example.com"}}, 400, "not a namespace name"},
		{"nothing asked", map[string]any{"namespace": egNS, "policy": "allow-example"}, 400, "nothing to change"},
		{"two policies and none named", map[string]any{"namespace": egNS, "deny": []string{"example.com"}}, 400, "name one of: allow-example, other"},
		{"bad policy name", map[string]any{"namespace": egNS, "policy": "Bad_Name", "allow": []string{"example.org"}}, 400, "not a valid name"},
		{"an address", map[string]any{"namespace": egNS, "policy": "allow-example", "allow": []string{"1.1.1.1"}}, 400, "is an IP address"},
		{"a path", map[string]any{"namespace": egNS, "policy": "allow-example", "allow": []string{"https://example.org/x"}}, 400, "not an origin"},
		{"both ways", map[string]any{"namespace": egNS, "policy": "allow-example", "allow": []string{"example.com"}, "deny": []string{"example.com"}}, 400, "both allow and deny"},
		{"inside a wildcard", map[string]any{"namespace": egNS, "policy": "allow-example", "deny": []string{"api.example.net"}}, 422, "granted by the wildcard https://*.example.net"},
		{"granted elsewhere", map[string]any{"namespace": egNS, "policy": "allow-example", "deny": []string{"other.example.org"}}, 422, "granted by EgressPolicy other"},
		{"not granted at all", map[string]any{"namespace": egNS, "policy": "allow-example", "deny": []string{"router.example.internal"}}, 422, "there is nothing to remove"},
	} {
		code, out := app.as([2]string{}, "POST", "/api/egress/preview", tc.body)
		if code != tc.code || !strings.Contains(fmt.Sprint(out["error"]), tc.msg) {
			t.Errorf("%s: %d %v, want %d with %q", tc.name, code, out, tc.code, tc.msg)
		}
	}
	// The wildcard itself can go.
	out := app.preview(map[string]any{"namespace": egNS, "policy": "allow-example", "deny": []string{"https://*.example.net"}})
	if got := strs(out["removed"]); !slices.Equal(got, []string{"https://*.example.net"}) {
		t.Errorf("removed = %v", got)
	}

	// A dry run the API server refuses: its words, and no token.
	app.refuse = "egresspolicies is forbidden"
	out = app.preview(map[string]any{"namespace": egNS, "policy": "allow-example", "deny": []string{"example.com"}})
	if dr := asMap(out["dryRun"]); dr["passed"] != false || !strings.Contains(fmt.Sprint(dr["error"]), "may not write EgressPolicy") || out["previewToken"] != nil {
		t.Errorf("refused dry run = %v", out)
	}
	if w := app.writes(); len(w) != 0 {
		t.Errorf("previews wrote: %v", w)
	}
}

func TestEgressApply(t *testing.T) {
	app := newEgApp(t)
	body := map[string]any{"namespace": egNS, "deny": []string{"example.com"}, "allow": []string{"httpbin.org"}}
	token := fmt.Sprint(app.preview(body)["previewToken"])

	// Not without a preview that passed, and not with one that was altered.
	payload, sig, _ := strings.Cut(token, ".")
	var claim map[string]any
	raw, _ := b64.DecodeString(payload)
	_ = json.Unmarshal(raw, &claim)
	claim["allow"] = []string{"evil.example.org"}
	forged, _ := json.Marshal(claim)
	for name, tc := range map[string]struct {
		token any
		ns    string
		code  int
		msg   string
	}{
		"no token":          {"", egNS, 400, "previewToken is required"},
		"made up":           {"abc.def", egNS, 403, "not one this server issued"},
		"altered payload":   {b64.EncodeToString(forged) + "." + sig, egNS, 403, "not one this server issued"},
		"a session cookie":  {app.admin[0], egNS, 403, "not one this server issued"},
		"another namespace": {token, "orchard", 400, "another namespace"},
	} {
		code, out := app.as(app.admin, "POST", "/api/egress/apply", map[string]any{"namespace": tc.ns, "previewToken": tc.token})
		if code != tc.code || !strings.Contains(fmt.Sprint(out["error"]), tc.msg) {
			t.Errorf("%s: %d %v", name, code, out)
		}
	}
	if w := app.writes(); len(w) != 0 {
		t.Fatalf("refused applies wrote: %v", w)
	}

	// The live policy moved on since the preview.
	live, _ := app.kube.Tracker().Get(egressGVR, egNS, "allow-example")
	moved := live.(*unstructured.Unstructured).DeepCopy()
	moved.SetResourceVersion("42")
	if err := app.kube.Tracker().Update(egressGVR, moved, egNS); err != nil {
		t.Fatal(err)
	}
	code, out := app.as(app.admin, "POST", "/api/egress/apply", map[string]any{"namespace": egNS, "previewToken": token})
	if code != 409 || !strings.Contains(fmt.Sprint(out["error"]), "changed since the preview (resourceVersion 42, previewed at 41)") {
		t.Errorf("stale apply = %d %v", code, out)
	}
	if w := app.writes(); len(w) != 0 {
		t.Fatalf("a stale apply wrote: %v", w)
	}

	// A preview that has run out.
	token = fmt.Sprint(app.preview(body)["previewToken"])
	app.clock = app.clock.Add(egressPreviewTTL + time.Second)
	if code, out := app.as(app.admin, "POST", "/api/egress/apply", map[string]any{"namespace": egNS, "previewToken": token}); code != 409 || !strings.Contains(fmt.Sprint(out["error"]), "expired") {
		t.Errorf("expired apply = %d %v", code, out)
	}

	// The dry run passed at preview and is refused at apply: nothing is written and no revision is kept.
	token = fmt.Sprint(app.preview(body)["previewToken"])
	app.refuse = "no longer allowed"
	if code, out := app.as(app.admin, "POST", "/api/egress/apply", map[string]any{"namespace": egNS, "previewToken": token}); code != 422 || !strings.Contains(fmt.Sprint(out["error"]), "dry run did not pass") {
		t.Errorf("apply with a failing dry run = %d %v", code, out)
	}
	app.refuse = ""
	if _, h := app.as([2]string{}, "GET", "/api/egress/history?namespace="+egNS, nil); len(h["revisions"].([]any)) != 0 {
		t.Errorf("history after refusals = %v", h)
	}

	code, out = app.as(app.admin, "POST", "/api/egress/apply", map[string]any{"namespace": egNS, "previewToken": token})
	if code != 200 || out["applied"] != true || out["action"] != "update" || out["resourceVersion"] != "1001" ||
		out["summary"] != "denied https://example.com; allowed https://httpbin.org" {
		t.Fatalf("apply = %d %v", code, out)
	}
	if got := app.origins(egNS, "allow-example"); !slices.Equal(got, []string{"https://httpbin.org"}) {
		t.Errorf("policy = %v", got)
	}
	if w := app.writes(); !slices.Equal(w, []string{"update"}) {
		t.Errorf("writes = %v", w)
	}
	if !strings.Contains(app.logs.String(), `"Ada Admin" (u-1) update EgressPolicy example-pairs/allow-example`) {
		t.Errorf("no audit line in:\n%s", app.logs)
	}
	// The same token cannot be used twice: the policy is no longer what was previewed.
	if code, _ := app.as(app.admin, "POST", "/api/egress/apply", map[string]any{"namespace": egNS, "previewToken": token}); code != 409 {
		t.Errorf("second apply = %d", code)
	}
}

func TestEgressHistoryAndRevert(t *testing.T) {
	app := newEgApp(t)
	apply := func(body map[string]any) map[string]any {
		t.Helper()
		token := app.preview(body)["previewToken"]
		code, out := app.as(app.admin, "POST", "/api/egress/apply", map[string]any{"namespace": egNS, "previewToken": token})
		if code != 200 {
			t.Fatalf("apply = %d %v", code, out)
		}
		app.clock = app.clock.Add(time.Minute)
		return out
	}
	first := apply(map[string]any{"namespace": egNS, "deny": []string{"example.com"}})
	if got := app.origins(egNS, "allow-example"); !slices.Equal(got, []string{egressPlaceholder}) {
		t.Fatalf("after deny = %v", got)
	}
	apply(map[string]any{"namespace": egNS, "allow": []string{"httpbin.org"}})
	if got := app.origins(egNS, "allow-example"); !slices.Equal(got, []string{"https://httpbin.org"}) {
		t.Fatalf("the placeholder stayed: %v", got)
	}

	_, h := app.as([2]string{}, "GET", "/api/egress/history?namespace="+egNS, nil)
	revs := h["revisions"].([]any)
	if len(revs) != 2 {
		t.Fatalf("history = %v", h)
	}
	newest, oldest := asMap(revs[0]), asMap(revs[1])
	if oldest["id"] != asMap(first["revision"])["id"] || oldest["user"] != "Ada Admin" || oldest["summary"] != "denied https://example.com" ||
		oldest["namespace"] != egNS || oldest["policy"] != "allow-example" || oldest["existed"] != true || oldest["action"] != "update" ||
		oldest["time"] != "2027-01-15T08:00:00Z" || oldest["resourceVersion"] != "1001" {
		t.Errorf("oldest revision = %v", oldest)
	}
	if got := originsOf(asMap(oldest["previous"])); !slices.Equal(got, []string{"https://example.com"}) {
		t.Errorf("previous = %v", got)
	}
	if newest["summary"] != "allowed https://httpbin.org" {
		t.Errorf("newest revision = %v", newest)
	}
	if _, other := app.as([2]string{}, "GET", "/api/egress/history?namespace=orchard", nil); len(other["revisions"].([]any)) != 0 {
		t.Errorf("another namespace's history = %v", other)
	}

	// Looking at a revert changes nothing.
	req := map[string]any{"namespace": egNS, "revision": oldest["id"], "preview": true}
	code, out := app.as(app.admin, "POST", "/api/egress/revert", req)
	if code != 200 || out["preview"] != true || out["applied"] != false || asMap(out["dryRun"])["passed"] != true ||
		!strings.Contains(fmt.Sprint(out["diff"]), "-  - origin: https://httpbin.org\n+  - origin: https://example.com\n") {
		t.Errorf("revert preview = %d %v", code, out)
	}
	if got := app.origins(egNS, "allow-example"); !slices.Equal(got, []string{"https://httpbin.org"}) {
		t.Fatalf("a revert preview wrote: %v", got)
	}

	// One click puts the first state back, and is itself a revision.
	req["preview"] = false
	code, out = app.as(app.admin, "POST", "/api/egress/revert", req)
	if code != 200 || out["applied"] != true || out["reverted"] != oldest["id"] || out["action"] != "revert" ||
		out["summary"] != fmt.Sprintf("reverted %s: denied https://httpbin.org; allowed https://example.com", oldest["id"]) {
		t.Fatalf("revert = %d %v", code, out)
	}
	if got := app.origins(egNS, "allow-example"); !slices.Equal(got, []string{"https://example.com"}) {
		t.Errorf("after revert = %v", got)
	}
	if code, out := app.as(app.admin, "POST", "/api/egress/revert", req); code != 409 || !strings.Contains(fmt.Sprint(out["error"]), "already as it was") {
		t.Errorf("second revert = %d %v", code, out)
	}
	for name, body := range map[string]map[string]any{
		"unknown revision":  {"namespace": egNS, "revision": "rev-nope"},
		"another namespace": {"namespace": "orchard", "revision": oldest["id"]},
	} {
		if code, _ := app.as(app.admin, "POST", "/api/egress/revert", body); code != 404 {
			t.Errorf("%s = %d", name, code)
		}
	}
	if code, _ := app.as(app.admin, "POST", "/api/egress/revert", map[string]any{"namespace": "kube-system", "revision": oldest["id"]}); code != 400 {
		t.Errorf("revert in a system namespace = %d", code)
	}

	// The history is on disk and a new server reads it.
	if st, err := os.Stat(filepath.Join(app.dir, egressHistoryFile)); err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("history file: %v %v", st, err)
	}
	again := &Server{Builder: app.s.Builder, auth: app.s.auth}
	again.eg.client, again.eg.dir = app.kube, app.dir
	mux := http.NewServeMux()
	again.egressRoutes(mux)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("GET", "http://"+testHost+"/api/egress/history", nil))
	var kept struct{ Revisions []EgressRevision }
	if err := json.Unmarshal(w.Body.Bytes(), &kept); err != nil || len(kept.Revisions) != 3 || kept.Revisions[0].Action != "revert" || kept.Revisions[0].RevertOf != oldest["id"] {
		t.Errorf("after a restart = %s", w.Body)
	}
	if w := app.writes(); slices.Contains(w, "delete") || len(w) != 3 {
		t.Errorf("writes = %v", w)
	}
}

func TestEgressCreateAndRevertWithoutDelete(t *testing.T) {
	app := newEgApp(t, egPolicy("kube-system", "untouched", "1", "https://example.com"))
	app.lister["agents"] = append(app.lister["agents"], egAgent(egNS, "fresh", egressDefaultPolicy))
	out := app.preview(map[string]any{"namespace": egNS, "allow": []string{"example.org"}})
	if out["action"] != "create" || out["policy"] != egressDefaultPolicy || out["resourceVersion"] != "" || out["liveYaml"] != "" ||
		!strings.HasPrefix(fmt.Sprint(out["diff"]), "--- live example-pairs/allowed-egress (does not exist)\n+++ proposed example-pairs/allowed-egress\n@@ -0,0 +1,10 @@\n+apiVersion") {
		t.Fatalf("preview = %v", out)
	}
	code, res := app.as(app.admin, "POST", "/api/egress/apply", map[string]any{"namespace": egNS, "previewToken": out["previewToken"]})
	if code != 200 || res["action"] != "create" || asMap(res["revision"])["existed"] != false {
		t.Fatalf("apply = %d %v", code, res)
	}
	made, err := app.kube.Resource(egressGVR).Namespace(egNS).Get(t.Context(), egressDefaultPolicy, metav1.GetOptions{})
	if err != nil || made.GetLabels()[managedByLabel] != "agent-flow-ui" || !slices.Equal(originsOf(asMap(made.Object["spec"])), []string{"https://example.org"}) {
		t.Fatalf("created = %v %v", made, err)
	}
	// The create cannot be undone by deleting, so the policy is emptied to the placeholder.
	code, res = app.as(app.admin, "POST", "/api/egress/revert", map[string]any{"namespace": egNS, "revision": asMap(res["revision"])["id"]})
	if code != 200 || !strings.Contains(fmt.Sprint(res["note"]), "did not exist before") {
		t.Fatalf("revert = %d %v", code, res)
	}
	if got := app.origins(egNS, egressDefaultPolicy); !slices.Equal(got, []string{egressPlaceholder}) {
		t.Errorf("after revert = %v", got)
	}
	if w := app.writes(); !slices.Equal(w, []string{"create", "update"}) {
		t.Errorf("writes = %v", w)
	}
}

func TestEgressHistoryCap(t *testing.T) {
	e := egressAdmin{dir: t.TempDir()}
	for i := range maxEgressRevisions + 5 {
		if err := e.push(EgressRevision{ID: strconv.Itoa(i)}); err != nil {
			t.Fatal(err)
		}
	}
	if len(e.revs) != maxEgressRevisions || e.revs[0].ID != "5" {
		t.Errorf("held %d, oldest %s", len(e.revs), e.revs[0].ID)
	}
}

func TestEgressReport(t *testing.T) {
	app := newEgApp(t)
	app.lister["egresspolicies"] = []*unstructured.Unstructured{egPolicy(egNS, "allow-example", "41", "https://example.com", "https://*.example.net")}
	now := app.clock
	add := func(id, agent, ns, host, verdict string, ago time.Duration) {
		e := Event{ID: id, Ts: now.Add(-ago), Stage: "egress", Actor: agent, Atespace: ns, Target: host, Verdict: verdict,
			FlowType: FlowEgressAllow, Hop: "sandbox>egress>external", External: isExternal(host)}
		if verdict == VerdictBlock {
			e.FlowType = FlowEgressBlock
		}
		app.s.Builder.Store.Add(e)
	}
	add("1", "egress-good", egNS, "example.com", VerdictAllow, time.Hour)
	add("2", "egress-good", egNS, "example.com", VerdictError, 30*time.Minute)
	add("3", "limit-good", "", "example.com", VerdictBlock, 10*time.Minute) // no policy ref, and no namespace on the record
	add("4", "egress-bad", egNS, "1.1.1.1", VerdictBlock, 20*time.Minute)
	add("5", "egress-bad", egNS, "example.org", VerdictBlock, 25*time.Minute)
	add("6", "egress-good", egNS, "api.example.net", VerdictAllow, 26*time.Minute)
	add("7", "egress-good", egNS, "router.example.internal", VerdictAllow, 27*time.Minute)
	add("8", "egress-good", egNS, "old.example.org", VerdictAllow, 30*time.Hour)
	app.s.Builder.Store.Add(Event{ID: "9", Ts: now, Actor: "egress-good", Atespace: egNS, Target: "example.com", FlowType: FlowCred, Verdict: VerdictBlock})

	code, out := app.as([2]string{}, "GET", "/api/egress", nil)
	if code != 200 || out["range"] != "24h" || out["kind"] != egressKind || out["apiVersion"] != egressAPIVersion {
		t.Fatalf("report = %d %v", code, out)
	}
	var rep EgressReport
	b, _ := json.Marshal(out)
	_ = json.Unmarshal(b, &rep)
	byNS := map[string]EgressNamespace{}
	for _, n := range rep.Namespaces {
		byNS[n.Namespace] = n
	}
	if len(byNS) != 3 || byNS["kube-system"].Editable || !byNS["orchard"].Editable || !byNS[egNS].Editable {
		t.Errorf("namespaces = %+v", rep.Namespaces)
	}
	n := byNS[egNS]
	if len(n.Policies) != 1 || n.Policies[0].ResourceVersion != "41" || !slices.Equal(n.Policies[0].Agents, []string{"egress-bad", "egress-good"}) ||
		!slices.Equal(n.Policies[0].Origins, []string{"https://example.com", "https://*.example.net"}) || !n.Policies[0].Editable ||
		strings.Contains(n.Policies[0].YAML, "managedFields") {
		t.Errorf("policies = %+v", n.Policies)
	}
	d := map[string]EgressDestination{}
	for _, x := range n.Destinations {
		d[x.Host] = x
	}
	if len(d) != 5 {
		t.Fatalf("destinations = %+v", n.Destinations)
	}
	if x := d["example.com"]; x.Allowed != 2 || x.Blocked != 1 || x.Errors != 1 || !x.Granted || !x.CanDeny || x.CanAllow || !x.External ||
		!slices.Equal(x.Agents, []string{"egress-good", "limit-good"}) || !slices.Equal(x.GrantedFor, []string{"egress-good"}) ||
		len(x.GrantedBy) != 1 || x.GrantedBy[0] != (EgressGrant{"allow-example", "https://example.com"}) || !x.LastSeen.Equal(now.Add(-10*time.Minute)) {
		t.Errorf("example.com = %+v", x)
	}
	if x := d["1.1.1.1"]; x.Blocked != 1 || x.Granted || x.CanAllow || x.CanDeny || !strings.Contains(x.Note, "IP address") {
		t.Errorf("1.1.1.1 = %+v", x)
	}
	if x := d["example.org"]; x.Blocked != 1 || x.Granted || !x.CanAllow || x.CanDeny {
		t.Errorf("example.org = %+v", x)
	}
	if x := d["api.example.net"]; !x.Granted || x.CanDeny || !strings.Contains(x.Note, "wildcard") {
		t.Errorf("api.example.net = %+v", x)
	}
	if x := d["router.example.internal"]; x.Granted || x.External || x.CanDeny || !strings.Contains(x.Note, "without an EgressPolicy") {
		t.Errorf("router.example.internal = %+v", x)
	}

	_, out = app.as([2]string{}, "GET", "/api/egress?range=7d&namespace="+egNS, nil)
	if l := out["namespaces"].([]any); len(l) != 1 || len(asMap(l[0])["destinations"].([]any)) != 6 {
		t.Errorf("7d, one namespace = %v", out)
	}
	if code, _ := app.as([2]string{}, "GET", "/api/egress?range=2y", nil); code != 400 {
		t.Errorf("bad range = %d", code)
	}
}

func TestEgressOrigins(t *testing.T) {
	for _, tc := range []struct {
		origin, host, port string
		want               bool
	}{
		{"https://example.com", "example.com", "", true},
		{"https://example.com", "Example.com.", "", true},
		{"https://example.com", "www.example.com", "", false},
		{"https://example.com", "example.com", "443", true},
		{"https://example.com", "example.com", "80", false},
		{"http://example.com", "example.com", "80", true},
		{"https://example.com:8443", "example.com", "8443", true},
		{"https://*.example.com", "api.example.com", "", true},
		{"https://*.example.com", "example.com", "", false},
		{"https://*.example.com", "a.b.example.com", "", false},
		{"https://*.example.com", "evilexample.com", "", false},
	} {
		o, ok := parseEgressOrigin(tc.origin)
		if !ok || o.grants(tc.host, tc.port) != tc.want {
			t.Errorf("%s grants %s:%s = %v, want %v", tc.origin, tc.host, tc.port, !tc.want, tc.want)
		}
	}
	for _, bad := range []string{"https://1.1.1.1", "ftp://example.com", "https://example.com/", "https://Example.com", "https://a.*.example.com", "example.com"} {
		if _, ok := parseEgressOrigin(bad); ok {
			t.Errorf("%q passed as an origin", bad)
		}
	}
}

func TestUnifiedDiff(t *testing.T) {
	if d := unifiedDiff("a\nb\n", "a\nb\n", "x", "y"); d != "" {
		t.Errorf("same text = %q", d)
	}
	a := "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n13\n14\n15\n16\n17\n18\n19\n20\n"
	b := "1\n2\nthree\n4\n5\n6\n7\n8\n9\n10\n11\n12\n13\n14\n15\n16\n17\n18\n19\n20\n21\n"
	want := "--- x\n+++ y\n@@ -1,6 +1,6 @@\n 1\n 2\n-3\n+three\n 4\n 5\n 6\n@@ -18,3 +18,4 @@\n 18\n 19\n 20\n+21\n"
	if d := unifiedDiff(a, b, "x", "y"); d != want {
		t.Errorf("diff =\n%s", d)
	}
	if d := unifiedDiff("", "a\n", "x", "y"); d != "--- x\n+++ y\n@@ -0,0 +1,1 @@\n+a\n" {
		t.Errorf("from nothing =\n%s", d)
	}
}
