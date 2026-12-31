package main

import (
	"strings"
	"testing"
)

func TestSelectOnly(t *testing.T) {
	t.Setenv("CLICKHOUSE_DATABASE", "default")
	ok := []string{
		"SELECT count() FROM otel_traces_json WHERE Timestamp > now() - INTERVAL 1 DAY",
		"select toString(SpanAttributes.`gen_ai.request.model`) m, count() from default.otel_traces_json group by m limit 5;",
		"WITH t AS (SELECT TraceId FROM otel_traces_json) SELECT count() FROM t",
		"SELECT ServiceName, count() FROM otel_traces_json WHERE SpanName = 'drop table x' GROUP BY ServiceName",
	}
	for _, q := range ok {
		if _, err := selectOnly(q); err != nil {
			t.Errorf("refused %q: %v", q, err)
		}
	}
	bad := []string{
		"DROP TABLE otel_traces_json",
		"SELECT 1 FROM otel_traces_json; DROP TABLE x",
		"SELECT * FROM otel_traces_json",
		"SELECT name FROM system.users",
		"SELECT c FROM url('http://x', CSV)",
		"SELECT c FROM otel_traces_json, secrets",
		"SELECT c FROM genai_messages",
		"SELECT SpanAttributes FROM otel_traces_json",
		"SELECT toString(SpanAttributes.`gen_ai.input.messages`) FROM otel_traces_json",
		"SELECT LogAttributes.x FROM otel_logs_json",
		"SELECT 1 FROM otel_traces_json SETTINGS readonly=0",
		"SELECT 1 FROM otel_traces_json INTO OUTFILE '/tmp/x'",
		"SELECT 1 FROM otel_traces_json -- hide",
		`SELECT 1 FROM "system"."users"`,
		"SELECT count() FROM numbers(10)",
		"",
	}
	for _, q := range bad {
		if _, err := selectOnly(q); err == nil {
			t.Errorf("accepted %q", q)
		}
	}
}

func TestRedactAndSecretUses(t *testing.T) {
	spec := map[string]any{
		"apiKeySecret": "gw-key", "apiKeySecretKey": "K",
		"headers": []any{map[string]any{"name": "Authorization", "value": "Bearer abc"}},
		"auth":    map[string]any{"secretRef": map[string]any{"name": "upstream", "key": "k"}},
	}
	red := redact(spec).(map[string]any)
	if got := red["headers"].([]any)[0].(map[string]any)["value"]; got != "<redacted>" {
		t.Fatalf("literal kept: %v", got)
	}
	var names []string
	for _, u := range secretUses("ns", spec, "") {
		names = append(names, u.Secret)
	}
	if strings.Join(names, ",") != "ns/gw-key,ns/upstream" {
		t.Fatalf("secret names: %v", names)
	}
}

func TestSnapshotsKeepOnlyChanges(t *testing.T) {
	f := &factory{}
	path := t.TempDir() + "/s.json"
	a := Snap{Items: map[string]string{"Agent/a/x": "1"}}
	f.record(path, a)
	f.record(path, a)
	f.record(path, Snap{Items: map[string]string{}})
	f.record(path, Snap{Items: map[string]string{"Agent/a/x": "2"}})
	if len(f.snaps) != 2 {
		t.Fatalf("snapshots: %d", len(f.snaps))
	}
}
