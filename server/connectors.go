package main

// Connector reconnect nudges.
//
// Reads grant expiry metadata from the Enterprise agentgateway identity
// database, read-only, and never selects token ciphertext. A grant needs a
// reconnect when its access has expired, expires within 24 hours, or it has
// no refresh token.

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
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

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'"
}

func readGrantMeta(ctx context.Context) ([]grantMeta, error) {
	kubectl := env("KUBECTL", "kubectl")
	kubeContext := env("KUBE_CONTEXT", "kind-solobot")
	ns := env("IDENTITY_DB_NAMESPACE", "agentgateway-system")
	pod := env("IDENTITY_DB_POD", "")
	if pod == "" {
		found, err := exec.CommandContext(ctx, kubectl, "--context", kubeContext, "-n", ns, "get", "pod", "-l", "app.kubernetes.io/name=identity-postgres", "-o", "jsonpath={.items[0].metadata.name}").Output()
		if err != nil || strings.TrimSpace(string(found)) == "" {
			// Fall back to the known pod name prefix by listing pods.
			listed, lerr := exec.CommandContext(ctx, kubectl, "--context", kubeContext, "-n", ns, "get", "pods", "-o", "jsonpath={range .items[*]}{.metadata.name}{'\n'}{end}").Output()
			if lerr != nil {
				return nil, fmt.Errorf("connector grant metadata unavailable")
			}
			for _, name := range strings.Split(string(listed), "\n") {
				if strings.HasPrefix(name, "identity-postgres-") {
					pod = strings.TrimSpace(name)
					break
				}
			}
		} else {
			pod = strings.TrimSpace(string(found))
		}
	}
	if pod == "" {
		return nil, fmt.Errorf("connector grant metadata unavailable")
	}
	// The database password stays inside the pod. Only expiry metadata is returned.
	script := "psql -U \"$POSTGRES_USER\" -d \"$POSTGRES_DB\" -Atc " + shellQuote(grantMetaSQL)
	out, err := exec.CommandContext(ctx, kubectl, "--context", kubeContext, "-n", ns, "exec", pod, "--", "sh", "-c", script).Output()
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
		n := connectorNudge{
			ID: g.ID, Connector: name, Audience: g.Audience, Title: title, Reason: reason,
			ConsentURL: consentURL(g.Audience), RefreshHeld: g.RefreshPresent,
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
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	rows, err := readGrantMeta(ctx)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"items": []connectorNudge{}, "error": "connector grant metadata unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": nudgesFrom(rows, time.Now(), 24*time.Hour)})
}

func (s *Server) connectorRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/connectors/reconnects", s.listConnectorReconnects)
}
