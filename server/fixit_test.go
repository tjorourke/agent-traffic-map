package main

import (
	"strings"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	kruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	k8stesting "k8s.io/client-go/testing"
)

const fixBadAgent = `{"apiVersion":"api.kagent.dev/v1alpha3","kind":"Agent","metadata":{"name":"bypass-bad","namespace":"example-pairs","resourceVersion":"7"},
 "spec":{"template":{"inline":{"modelConfig":{"name":"direct"}}}}}`

// newFixApp is the egress test app with an Agent that calls its model directly, and
// a ModelConfig in the same namespace that goes through agentgateway.
func newFixApp(t *testing.T) *egApp {
	app := newEgApp(t)
	bad := obj(fixBadAgent)
	app.kube = dynamicfake.NewSimpleDynamicClientWithCustomListKinds(kruntime.NewScheme(),
		map[schema.GroupVersionResource]string{egressGVR: "EgressPolicyList", agentGVR: "AgentList"}, bad)
	// The fake tracker would write a dry run, so dry runs stop here, as on a real API server.
	app.kube.PrependReactor("update", "agents", func(action k8stesting.Action) (bool, kruntime.Object, error) {
		if u, ok := action.(k8stesting.UpdateActionImpl); ok && len(u.UpdateOptions.DryRun) > 0 {
			return true, u.GetObject(), nil
		}
		return false, nil, nil
	})
	app.lister = fakeLister{
		"agents": {bad, obj(`{"apiVersion":"api.kagent.dev/v1alpha3","kind":"Agent","metadata":{"name":"bypass-good","namespace":"example-pairs"},"spec":{"template":{"inline":{"modelConfig":{"name":"through-gateway"}}}}}`)},
		"modelconfigs": {
			obj(`{"apiVersion":"v","kind":"ModelConfig","metadata":{"name":"direct","namespace":"example-pairs"},"spec":{"openAI":{"baseUrl":"http://mock-provider.example-pairs:8080/v1"}}}`),
			obj(`{"apiVersion":"v","kind":"ModelConfig","metadata":{"name":"through-gateway","namespace":"example-pairs"},"spec":{"openAI":{"baseUrl":"http://relay.example:4000/v1"}}}`),
		},
	}
	app.s.Builder.Lister = app.lister
	app.s.eg.client, app.s.fix.dir = app.kube, app.dir
	app.s.fixRoutes(app.mux)
	return app
}

func (a *egApp) modelOf(name string) string {
	a.t.Helper()
	o, err := a.kube.Resource(agentGVR).Namespace("example-pairs").Get(a.t.Context(), name, metav1.GetOptions{})
	if err != nil {
		a.t.Fatal(err)
	}
	v, _, _ := unstructured.NestedString(o.Object, "spec", "template", "inline", "modelConfig", "name")
	return v
}

func TestFixPlanApplyUndo(t *testing.T) {
	withCluster(t)
	app := newFixApp(t)
	req := map[string]any{"namespace": "example-pairs", "agent": "bypass-bad", "issue": "bypass"}
	code, plan := app.as([2]string{}, "POST", "/api/fixit/plan", req)
	if code != 200 || plan["where"] != "kagent" || plan["changed"] != true || plan["applicable"] != true {
		t.Fatalf("plan = %d %v", code, plan)
	}
	if d, _ := plan["diff"].(string); !strings.Contains(d, "-        name: direct") || !strings.Contains(d, "+        name: through-gateway") || strings.Contains(d, "tools") {
		t.Fatalf("the diff must show the ModelConfig switch:\n%s", plan["diff"])
	}
	token, _ := plan["previewToken"].(string)
	if token == "" || asMap(plan["dryRun"])["passed"] != true {
		t.Fatalf("a passing dry run gives a preview token: %v", plan["dryRun"])
	}
	// Nobody but a signed-in admin with the CSRF token may apply.
	for name, who := range map[string][2]string{"anonymous": {}, "viewer": app.viewer, "admin without CSRF": {app.admin[0], ""}} {
		if code, out := app.as(who, "POST", "/api/fixit/apply", map[string]any{"previewToken": token}); code < 400 {
			t.Fatalf("%s applied: %d %v", name, code, out)
		}
	}
	if app.modelOf("bypass-bad") != "direct" {
		t.Fatal("a refused apply changed the agent")
	}
	code, out := app.as(app.admin, "POST", "/api/fixit/apply", map[string]any{"previewToken": token})
	if code != 200 || out["applied"] != true {
		t.Fatalf("apply = %d %v", code, out)
	}
	if got := app.modelOf("bypass-bad"); got != "through-gateway" {
		t.Fatalf("after apply the agent uses %q", got)
	}
	// The same preview cannot be used twice: the object moved on.
	if code, _ := app.as(app.admin, "POST", "/api/fixit/apply", map[string]any{"previewToken": token}); code != 409 {
		t.Fatalf("a stale preview = %d, want 409", code)
	}
	rev, _ := asMap(out["revision"])["id"].(string)
	_, hist := app.as([2]string{}, "GET", "/api/fixit/history?namespace=example-pairs", nil)
	l, _ := hist["revisions"].([]any)
	if len(l) != 1 || asMap(l[0])["user"] != "Ada Admin" || asMap(l[0])["previous"] != nil {
		t.Fatalf("history = %v", hist)
	}
	if code, _ := app.as(app.viewer, "POST", "/api/fixit/undo", map[string]any{"id": rev}); code < 400 {
		t.Fatal("a viewer could undo")
	}
	if code, out := app.as(app.admin, "POST", "/api/fixit/undo", map[string]any{"id": rev}); code != 200 {
		t.Fatalf("undo = %d %v", code, out)
	}
	if got := app.modelOf("bypass-bad"); got != "direct" {
		t.Fatalf("after undo the agent uses %q", got)
	}
	if code, _ := app.as(app.admin, "POST", "/api/fixit/undo", map[string]any{"id": rev}); code != 409 {
		t.Fatalf("a second undo = %d, want 409", code)
	}
}

func TestFixPlanRefusals(t *testing.T) {
	withCluster(t)
	app := newFixApp(t)
	for name, req := range map[string]map[string]any{
		"system namespace": {"namespace": "kube-system", "agent": "sneaky", "issue": "bypass"},
		"no agents there":  {"namespace": "default", "agent": "x", "issue": "bypass"},
		"unknown agent":    {"namespace": "example-pairs", "agent": "nobody", "issue": "bypass"},
		"unknown issue":    {"namespace": "example-pairs", "agent": "bypass-bad", "issue": "rm-rf"},
	} {
		if code, out := app.as([2]string{}, "POST", "/api/fixit/plan", req); code < 400 {
			t.Fatalf("%s: %d %v", name, code, out)
		}
	}
	// A fix with nowhere to apply in the cluster carries a fragment and never a token.
	code, plan := app.as([2]string{}, "POST", "/api/fixit/plan", map[string]any{"namespace": "example-pairs", "agent": "bypass-bad", "issue": "no-rate-limit", "target": "some-route"})
	if code != 200 || plan["where"] != "cluster-gateway" || plan["previewToken"] != nil || len(plan["variants"].([]any)) != 2 {
		t.Fatalf("policy plan = %d %v", code, plan)
	}
	for _, v := range plan["variants"].([]any) {
		if y, _ := asMap(v)["yaml"].(string); !strings.Contains(y, "kind: HTTPRoute") || !strings.Contains(y, "rateLimit") {
			t.Fatalf("variant: %s", y)
		}
	}
}

// A provider key in the environment is a warning from the advisor; the gateway's
// own client key is left to the identity checks, so it is reported once.
func TestGatewayKeyIsNotAnEnvironmentWarning(t *testing.T) {
	withCluster(t)
	v := V5{Agents: []V5Agent{{ID: "good", GatewayKey: []string{"env OPENAI_API_KEY"}, Identity: &V5Identity{}},
		{ID: "bad", Env: []string{"env UPSTREAM_PROVIDER_API_KEY"}, GatewayKey: []string{"env OPENAI_API_KEY"}, Identity: &V5Identity{}}}}
	warn := map[string]int{}
	for _, a := range advise(v, fakeLister{}, nil, nil) {
		switch a.Title {
		case "Holds a key in its environment":
			warn[a.Who]++
			if a.Sev != 2 || strings.Contains(a.Before, "OPENAI_API_KEY") {
				t.Fatalf("warning: %+v", a)
			}
		case "Shared gateway key":
			t.Fatalf("the advisor still reports the gateway key itself: %+v", a)
		}
	}
	found, _ := identityChecks(v, nil, "1h")
	keyed := map[string]int{}
	for _, a := range found {
		if a.Title == "Shared gateway key" {
			keyed[a.Who]++
		}
	}
	if warn["good"] != 0 || warn["bad"] != 1 || keyed["good"] != 1 || keyed["bad"] != 1 {
		t.Fatalf("warnings %v, shared keys %v", warn, keyed)
	}
}
