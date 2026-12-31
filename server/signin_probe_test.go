package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The page asks the identity provider for an answer before it sends the browser
// there, so the policy must allow that one origin, and only when sign-in is set up.
func TestIssuerOriginAndPolicy(t *testing.T) {
	a := &authState{issuer: "https://idp.example.test:8443/realms/demo", clientID: "app", redirect: "https://app.example.test/auth/callback"}
	if got := a.origin(); got != "https://idp.example.test:8443" {
		t.Fatalf("origin = %q", got)
	}
	for _, bad := range []string{"", "javascript:alert(1)", "https://", "https://a b/realms/x", "https://x';/realms/y"} {
		b := &authState{issuer: bad, clientID: "app", redirect: "https://app.example.test/auth/callback"}
		if got := b.origin(); got != "" {
			t.Errorf("origin(%q) = %q, want none", bad, got)
		}
	}
	if got := (&authState{issuer: "https://idp.example.test"}).origin(); got != "" {
		t.Errorf("an unconfigured sign-in has origin %q", got)
	}
	var nobody *authState
	if nobody.origin() != "" {
		t.Error("no auth state must have no origin")
	}
	policy := func(issuer string) string {
		w := httptest.NewRecorder()
		secure(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}), issuer).ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
		return w.Header().Get("Content-Security-Policy")
	}
	if p := policy(a.origin()); !strings.Contains(p, "connect-src 'self' https://idp.example.test:8443") || !strings.HasPrefix(p, "default-src 'self'") {
		t.Errorf("policy = %q", p)
	}
	if p := policy(""); strings.Contains(p, "connect-src") {
		t.Errorf("without sign-in the policy names no other origin: %q", p)
	}
}
