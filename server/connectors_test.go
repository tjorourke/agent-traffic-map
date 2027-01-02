package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestConnectorConsentUsesStandaloneAudience(t *testing.T) {
	t.Setenv("YOUTUBE_CONNECTOR_AUDIENCE", "")
	t.Setenv("CONNECTORS_UI_URL", "https://connectors.example.test")
	want := "https://connectors.example.test/connectors?audience=solo-connector%3A%2F%2F-%2FBackend%2F-%2Fyoutube-mcp%2Fyoutube"
	empty := appendMissingYoutube([]connectorNudge{}, nil)
	if len(empty) != 1 || empty[0].ConsentURL != want || empty[0].RefreshHeld {
		t.Fatalf("missing grant: %+v", empty)
	}
	now := time.Now()
	expired := now.Add(-time.Minute)
	rows := []grantMeta{
		{ID: "expired", Audience: defaultYoutubeAudience, ReauthorizeBy: &expired, RefreshPresent: true},
		{ID: "no-refresh", Audience: defaultYoutubeAudience},
	}
	items := appendMissingYoutube(nudgesFrom(rows, now, 24*time.Hour), rows)
	if len(items) != 2 {
		t.Fatalf("got %d items: %+v", len(items), items)
	}
	for _, item := range items {
		if item.ConsentURL != want {
			t.Errorf("consent URL = %s", item.ConsentURL)
		}
	}
	future := now.Add(72 * time.Hour)
	valid := []grantMeta{{ID: "valid", Audience: defaultYoutubeAudience, ReauthorizeBy: &future, RefreshPresent: true}}
	if got := appendMissingYoutube(nudgesFrom(valid, now, 24*time.Hour), valid); len(got) != 0 {
		t.Fatalf("valid grant produced %+v", got)
	}
	lower := strings.ToLower(grantMetaSQL)
	if strings.Contains(lower, "ciphertext") || strings.Contains(lower, "*") {
		t.Fatalf("grant query selects unexpected data: %s", grantMetaSQL)
	}
}

// CONNECTOR_LIVE_TEST=1 reads the running standalone identity database.
func TestConnectorReconnectsLive(t *testing.T) {
	if os.Getenv("CONNECTOR_LIVE_TEST") != "1" {
		t.Skip("set CONNECTOR_LIVE_TEST=1 to read the standalone identity database")
	}
	t.Setenv("MOCK", "0")
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	rows, err := readGrantMeta(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("active grant rows: %d", len(rows))
	for _, g := range rows {
		t.Logf("status=%s audience=%s reauthorize_by=%v access_expires_at=%v refresh_token_present=%v", g.Status, g.Audience, g.ReauthorizeBy, g.AccessExpiresAt, g.RefreshPresent)
	}
	mux := http.NewServeMux()
	(&Server{}).connectorRoutes(mux)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://127.0.0.1/api/connectors/reconnects", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("HTTP %d: %s", rec.Code, rec.Body.String())
	}
	t.Logf("GET /api/connectors/reconnects: %s", strings.TrimSpace(rec.Body.String()))
	var parsed map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &parsed); err != nil {
		t.Fatal(err)
	}
	if _, bad := parsed["error"]; bad {
		t.Fatal(string(parsed["error"]))
	}
	out, err := exec.CommandContext(ctx, connectorDocker(), "exec",
		"-e", "PGOPTIONS=-c default_transaction_read_only=on",
		env("IDENTITY_DB_CONTAINER", "subscription-model-gateway-identity-postgres-1"),
		"sh", "-c", "psql -X -U \"$POSTGRES_USER\" -d \"$POSTGRES_DB\" -Atc \"$1\"", "sh",
		"select current_setting('transaction_read_only')").Output()
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(out)) != "on" {
		t.Fatalf("transaction_read_only = %q", out)
	}
}

func TestConnectorReconnectsClusterFallback(t *testing.T) {
	t.Setenv("MOCK", "0")
	t.Setenv("KUBERNETES_SERVICE_HOST", "192.0.2.1")
	t.Setenv("DOCKER", filepath.Join(t.TempDir(), "missing-docker"))
	mux := http.NewServeMux()
	(&Server{}).connectorRoutes(mux)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://127.0.0.1/api/connectors/reconnects", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("HTTP %d: %s", rec.Code, rec.Body.String())
	}
	if got := strings.TrimSpace(rec.Body.String()); got != `{"items":[]}` {
		t.Fatalf("cluster fallback: %s", got)
	}
	t.Setenv("KUBERNETES_SERVICE_HOST", "")
	t.Setenv("POD_NAMESPACE", "")
	if connectorsUnavailableInCluster() {
		t.Fatal("host fallback should keep the existing behaviour")
	}
}
