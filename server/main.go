// Command agent-flow-ui serves a read-only view of agent traffic from Kubernetes and configured telemetry sources.
package main

import (
	"context"
	"embed"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"
)

//go:embed all:dist
var dist embed.FS

func env(k, d string) string { return orDefault(os.Getenv(k), d) }

func main() {
	if len(os.Args) > 1 && os.Args[1] == "admin-proxy" {
		adminProxy()
		return
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	dir := env("DATA_DIR", os.TempDir())
	static, err := fs.Sub(dist, "dist")
	if err != nil {
		log.Fatal(err)
	}
	// No cluster and invented traffic, for building the phone apps (see mock.go).
	if os.Getenv("MOCK") == "1" {
		log.Printf("MOCK=1: serving invented data, no cluster is read")
		serve(ctx, mockServer(ctx, dir, static))
		return
	}

	store, dash, prom := NewStore(), &Dash{}, &Prom{}
	k, err := newKube(ctx, store)
	if err != nil {
		log.Fatalf("kubernetes client: %v", err)
	}
	tempo := telemetryURL(k, "TEMPO_URL", "tempo")
	loki := telemetryURL(k, "LOKI_URL", "loki")
	ch := &ClickHouse{
		URL:      os.Getenv("CLICKHOUSE_URL"),
		Database: os.Getenv("CLICKHOUSE_DATABASE"),
		User:     os.Getenv("CLICKHOUSE_USER"),
		Password: os.Getenv("CLICKHOUSE_PASSWORD"),
		AuthDir:  env("CLICKHOUSE_AUTH_DIR", "/etc/clickhouse-auth"),
	}
	// The gateway registry says which records are the cluster's, so it is read
	// before the first record is.
	builder := &Builder{CH: ch, Lister: k, Store: store, Dash: dash, Prom: prom, Scope: ParseScope(os.Getenv("WATCH_NAMESPACES"))}
	if _, err := builder.external(ctx); err != "" {
		log.Printf("external gateways: %s", err)
	}
	go every(ctx, 30*time.Second, func() { builder.external(ctx) })
	startClusterCollector(ctx, builder)
	go runClickHouse(ctx, ch, store)
	if loki != "" {
		go runLoki(ctx, loki, store, 7*24*time.Hour)
	}
	if tempo != "" {
		go runTempo(ctx, tempo, store)
	}
	if u := telemetryURL(k, "PROM_URL", "prometheus"); u != "" {
		go runProm(ctx, u, store, prom)
	}
	if u := telemetryURL(k, "DASHBOARD_URL", "agent-substrate-dashboard-backend"); u != "" {
		go runDashboard(ctx, u, store, dash)
	}

	kagentUI := kagentUIBase(os.Getenv("KAGENT_UI_URL"))
	if kagentUI == "" && os.Getenv("KAGENT_UI_URL") != "" {
		log.Printf("KAGENT_UI_URL is not an http or https URL without credentials: the kagent links are hidden")
	}
	app := &Server{KagentUIURL: kagentUI, Builder: builder, Recorder: &Recorder{dir: dir, builder: builder}, TempoURL: tempo, Static: static, History: &History{CH: ch, LokiURL: loki}}
	app.status = newStatusState(dir)
	app.approvals = newApprovalState(dir)
	app.auth = newAuthState()
	if app.auth.configured() && os.Getenv("AUTH_SESSION_KEY") != "" {
		app.auth.persistSessions(filepath.Join(dir, "agent-flow-ui-sessions.enc"))
	}
	go app.runSnapshots(ctx, dir)
	// The sources need a moment, or the first look reads as everything resolved.
	go app.runStatus(ctx, 30*time.Second)
	serve(ctx, app)
}

func serve(ctx context.Context, app *Server) {
	srv := &http.Server{
		Addr:              env("LISTEN", ":8080"),
		Handler:           app.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}
	go func() {
		<-ctx.Done()
		c, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(c)
	}()
	log.Printf("agent-flow-ui listening on %s", srv.Addr)
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
