package main

// Connector reconnect nudges.
//
// Reads grant expiry metadata from the standalone Enterprise agentgateway
// identity database, read-only, and never selects token ciphertext. A grant needs a
// reconnect when its access has expired, expires within 24 hours, or it has
// no refresh token.

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type connectorNudge struct {
	ID          string `json:"id"`
	Connector   string `json:"connector"`
	Audience    string `json:"audience"`
	Title       string `json:"title"`
	Reason      string `json:"reason"`
	ExpiredAt   string `json:"expiredAt,omitempty"`
	ConsentURL  string `json:"consentUrl"`
	RefreshHeld bool   `json:"refreshTokenPresent"`
}

type grantMeta struct {
	ID              string
	Status          string
	Audience        string
	ReauthorizeBy   *time.Time
	AccessExpiresAt *time.Time
	RefreshPresent  bool
}

const grantMetaSQL = `select g.id, g.status, g.audience, coalesce(to_char(g.reauthorize_by at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''), coalesce(to_char(c.access_token_expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''), coalesce(c.refresh_token_present, false) from connector_grants g left join connector_credentials c on c.grant_id = g.id where g.revoked_at is null`

func connectorUIBase() string {
	return strings.TrimRight(env("CONNECTORS_UI_URL", "https://toms-mac-mini-2.tail6aa58b.ts.net:8459"), "/")
}

func consentURL(audience string) string {
	return connectorUIBase() + "/connectors?audience=" + url.QueryEscape(audience)
}

func connectorName(audience string) string {
	parts := strings.Split(strings.Trim(audience, "/"), "/")
	name := parts[len(parts)-1]
	if name == "" {
		return "connector"
	}
	if strings.EqualFold(name, "youtube") {
		return "YouTube"
	}
	return strings.ToUpper(name[:1]) + name[1:]
}

func parseGrantTime(s string) *time.Time {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return nil
	}
	return &t
}

const defaultYoutubeAudience = "solo-connector://-/Backend/-/youtube-mcp/youtube"

func youtubeAudience() string {
	return env("YOUTUBE_CONNECTOR_AUDIENCE", defaultYoutubeAudience)
}

func connectorDocker() string {
	if d := os.Getenv("DOCKER"); d != "" {
		return d
	}
	if d, err := exec.LookPath("docker"); err == nil {
		return d
	}
	candidates := []string{"/usr/local/bin/docker", "/opt/homebrew/bin/docker"}
	if home, err := os.UserHomeDir(); err == nil {
		candidates = append(candidates, filepath.Join(home, ".orbstack", "bin", "docker"))
	}
	for _, d := range candidates {
		if info, err := os.Stat(d); err == nil && !info.IsDir() {
			return d
		}
	}
	return "docker"
}

func readGrantMeta(ctx context.Context) ([]grantMeta, error) {
	container := env("IDENTITY_DB_CONTAINER", "subscription-model-gateway-identity-postgres-1")
	// The database password stays inside the container. Only expiry metadata is returned.
	// Every transaction in this PostgreSQL session is read-only.
	script := `psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -Atc "$1"`
	out, err := exec.CommandContext(ctx, connectorDocker(), "exec",
		"-e", "PGOPTIONS=-c default_transaction_read_only=on", container,
		"sh", "-c", script, "sh", grantMetaSQL).Output()
	if err != nil {
		return nil, fmt.Errorf("connector grant metadata unavailable")
	}
	var rows []grantMeta
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		f := strings.Split(line, "|")
		if len(f) < 6 {
			continue
		}
		rows = append(rows, grantMeta{
			ID: f[0], Status: f[1], Audience: f[2],
			ReauthorizeBy: parseGrantTime(f[3]), AccessExpiresAt: parseGrantTime(f[4]),
			RefreshPresent: f[5] == "t" || f[5] == "true",
		})
	}
	return rows, nil
}

func nudgesFrom(rows []grantMeta, now time.Time, warn time.Duration) []connectorNudge {
	loc, err := time.LoadLocation("Europe/London")
	if err != nil {
		loc = time.Local
	}
	out := []connectorNudge{}
	for _, g := range rows {
		expiry := g.ReauthorizeBy
		if expiry == nil {
			expiry = g.AccessExpiresAt
		}
		expired := expiry != nil && !expiry.After(now)
		soon := expiry != nil && expiry.After(now) && expiry.Sub(now) <= warn
		noRefresh := !g.RefreshPresent
		if !expired && !soon && !noRefresh {
			continue
		}
		name := connectorName(g.Audience)
		reason := "no refresh token"
		title := "Reconnect " + name + ": no refresh token"
		when := ""
		if expiry != nil {
			when = expiry.In(loc).Format("15:04")
		}
		if expired {
			reason = "expired"
			title = "Reconnect " + name + ": access expired at " + when
		} else if soon {
			reason = "expires soon"
			title = "Reconnect " + name + ": access expires at " + when
		}
		audience := g.Audience
		if name == "YouTube" {
			audience = youtubeAudience()
		}
		n := connectorNudge{
			ID: g.ID, Connector: name, Audience: audience, Title: title, Reason: reason,
			ConsentURL: consentURL(audience), RefreshHeld: g.RefreshPresent,
		}
		if expiry != nil {
			n.ExpiredAt = expiry.UTC().Format(time.RFC3339)
		}
		out = append(out, n)
	}
	return out
}

func (s *Server) listConnectorReconnects(w http.ResponseWriter, r *http.Request) {
	if !isTailnetHost(r.Host) {
		fail(w, http.StatusForbidden, fmt.Errorf("connector reconnects are restricted to the tailnet"))
		return
	}
	if os.Getenv("MOCK") == "1" && os.Getenv("CONNECTOR_CHECK") != "1" {
		writeJSON(w, http.StatusOK, map[string]any{"items": []connectorNudge{}})
		return
	}
	// The cluster image has no Docker CLI. Skip the lookup there and return
	// an empty list; the server running on the host still reads grant metadata.
	if connectorsUnavailableInCluster() {
		writeJSON(w, http.StatusOK, map[string]any{"items": []connectorNudge{}})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	rows, err := readGrantMeta(ctx)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"items": []connectorNudge{}, "error": "connector grant metadata unavailable"})
		return
	}
	items := nudgesFrom(rows, time.Now(), 24*time.Hour)
	items = appendMissingYoutube(items, rows)
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

// The standalone identity database starts without grants. Prompt for consent
// until the configured YouTube connector has an active grant there.
func appendMissingYoutube(items []connectorNudge, rows []grantMeta) []connectorNudge {
	audience := youtubeAudience()
	for _, g := range rows {
		if g.Audience == audience {
			return items
		}
	}
	return append(items, connectorNudge{
		ID: "youtube-not-connected", Connector: "YouTube", Audience: audience,
		Title: "Reconnect YouTube: not connected", Reason: "not connected",
		ConsentURL: consentURL(audience), RefreshHeld: false,
	})
}

func connectorsUnavailableInCluster() bool {
	if os.Getenv("KUBERNETES_SERVICE_HOST") == "" && os.Getenv("POD_NAMESPACE") == "" {
		return false
	}
	_, err := exec.LookPath(connectorDocker())
	return err != nil
}

func (s *Server) connectorRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/connectors/reconnects", s.listConnectorReconnects)
}
