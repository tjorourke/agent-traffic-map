package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestAskPlainAnswers(t *testing.T) {
	const statement = "SELECT AgentName AS agent, count() AS calls FROM genai_spans WHERE Timestamp >= today() GROUP BY agent LIMIT 10"
	cases := []struct {
		name        string
		generated   string
		data        string
		summary     string
		chFail      bool
		summaryFail bool
		wantAnswer  string
		wantError   bool
		wantCalls   int
		wantQueries int
	}{
		{name: "plain answer", generated: statement, data: "[\"agent\",\"calls\"]\n[\"support-agent\",42]\n[\"refund-assistant\",18]\n", summary: "support-agent made 42 calls today, followed by refund-assistant with 18.", wantAnswer: "support-agent made 42 calls today, followed by refund-assistant with 18.", wantCalls: 2, wantQueries: 1},
		{name: "empty", generated: statement, data: "[\"agent\",\"calls\"]\n", wantAnswer: "Nothing matched in this time window.", wantCalls: 1, wantQueries: 1},
		{name: "invented figure", generated: statement, data: "[\"agent\",\"calls\"]\n[\"support-agent\",42]\n", summary: "support-agent made 99 calls today.", wantAnswer: "Recorded result. Agent: support-agent; Calls: 42.", wantCalls: 2, wantQueries: 1},
		{name: "model repeats statement", generated: statement, data: "[\"agent\",\"calls\"]\n[\"support-agent\",42]\n", summary: statement, wantAnswer: "Recorded result. Agent: support-agent; Calls: 42.", wantCalls: 2, wantQueries: 1},
		{name: "unsafe query", generated: "DROP TABLE otel_traces_json", wantError: true, wantCalls: 1},
		{name: "database failure", generated: statement, chFail: true, wantError: true, wantCalls: 1, wantQueries: 1},
		{name: "summary failure", generated: statement, data: "[\"agent\",\"calls\"]\n[\"support-agent\",42]\n", summaryFail: true, wantError: true, wantCalls: 2, wantQueries: 1},
		{name: "statement in result", generated: statement, data: "[\"agent\",\"calls\"]\n[\"SELECT count() FROM genai_spans\",42]\n", summary: "There were 42 calls.", wantAnswer: "There were 42 calls.", wantCalls: 2, wantQueries: 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var mu sync.Mutex
			var prompts []string
			var queries []string
			mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				defer mu.Unlock()
				switch {
				case r.URL.Path == "/token":
					fmt.Fprint(w, "{\"access_token\":\"test-token\"}")
				case r.URL.Path == "/agents/kagent/factory-analyst/":
					var body struct {
						Params struct {
							Message struct {
								Parts []struct {
									Text string `json:"text"`
								} `json:"parts"`
							} `json:"message"`
						} `json:"params"`
					}
					_ = json.NewDecoder(r.Body).Decode(&body)
					text := ""
					if len(body.Params.Message.Parts) > 0 {
						text = body.Params.Message.Parts[0].Text
					}
					prompts = append(prompts, text)
					reply := tc.generated
					if len(prompts) == 2 {
						if tc.summaryFail {
							http.Error(w, statement, 500)
							return
						}
						reply = tc.summary
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": "1", "result": map[string]any{
						"task": map[string]any{
							"status":    map[string]any{"state": "TASK_STATE_COMPLETED"},
							"artifacts": []any{map[string]any{"parts": []any{map[string]any{"text": reply}}}},
						},
					}})
				case r.Method == http.MethodGet:
					queries = append(queries, r.URL.Query().Get("query"))
					if tc.chFail {
						http.Error(w, "goroutine stack: "+statement, 500)
						return
					}
					fmt.Fprint(w, tc.data)
				default:
					http.NotFound(w, r)
				}
			}))
			defer mock.Close()
			t.Setenv("DEMO_GATEWAY_URL", mock.URL)
			t.Setenv("DEMO_TOKEN_URL", mock.URL+"/token")
			t.Setenv("DEMO_CLIENT_ID", "test")
			t.Setenv("DEMO_CLIENT_SECRET", "")
			t.Setenv("DEMO_USERNAME", "test")
			t.Setenv("DEMO_PASSWORD", "test")
			t.Setenv("ANALYST_PATH", "/agents/kagent/factory-analyst/")
			t.Setenv("CLICKHOUSE_DATABASE", "default")
			s := &Server{Builder: &Builder{CH: &ClickHouse{URL: mock.URL, Database: "default", User: "test", Password: "test"}}}
			req := httptest.NewRequest(http.MethodPost, "/api/factory/ask", strings.NewReader(`{"question":"Which agent made the most LLM calls today?"}`))
			rec := httptest.NewRecorder()
			s.ask(rec, req)

			var payload map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
				t.Fatalf("response is not JSON: %d %s", rec.Code, rec.Body.String())
			}
			for k := range payload {
				if strings.EqualFold(k, "sql") || strings.EqualFold(k, "query") || strings.EqualFold(k, "statement") {
					t.Errorf("response exposes %q: %s", k, rec.Body.String())
				}
			}
			answer, _ := payload["answer"].(string)
			if strings.Contains(answer, "SELECT") || strings.Contains(answer, "FROM") {
				t.Errorf("answer contains database text: %q", answer)
			}
			if strings.Contains(rec.Body.String(), "SELECT") || strings.Contains(rec.Body.String(), "DROP TABLE") || strings.Contains(rec.Body.String(), "goroutine") {
				t.Errorf("response exposes internal data: %s", rec.Body.String())
			}
			if tc.wantError {
				if payload["error"] != askFailure {
					t.Errorf("error = %v, want %q", payload["error"], askFailure)
				}
			} else {
				if payload["error"] != nil {
					t.Errorf("unexpected error: %v", payload["error"])
				}
				if answer != tc.wantAnswer {
					t.Errorf("answer = %q, want %q", answer, tc.wantAnswer)
				}
			}
			mu.Lock()
			defer mu.Unlock()
			if len(prompts) != tc.wantCalls {
				t.Fatalf("model calls = %d, want %d", len(prompts), tc.wantCalls)
			}
			if len(queries) != tc.wantQueries {
				t.Fatalf("database reads = %d, want %d", len(queries), tc.wantQueries)
			}
			if len(queries) > 0 && queries[0] != "SELECT * FROM ("+statement+") LIMIT 100 FORMAT JSONCompactEachRowWithNames" {
				t.Errorf("unexpected database read: %s", queries[0])
			}
			if len(prompts) == 2 {
				if !strings.Contains(prompts[1], "Which agent made the most LLM calls today?") || !strings.Contains(prompts[1], "Recorded results") {
					t.Errorf("second call lacks the question or results: %s", prompts[1])
				}
				if strings.Contains(prompts[1], statement) {
					t.Errorf("second call contains the statement")
				}
			}
		})
	}
}

func TestAskSummaryTruncatesRows(t *testing.T) {
	out := AskAnswer{Columns: []string{"agent", "calls"}}
	for i := 0; i < 100; i++ {
		out.Rows = append(out.Rows, map[string]any{"agent": strings.Repeat("界", 400), "calls": float64(i)})
	}
	_, included := askSummaryPrompt("Which agents?", out)
	if len(included) == 0 || len(included) > 30 {
		t.Fatalf("included %d rows", len(included))
	}
	for _, r := range included {
		if n := len([]rune(r["agent"].(string))); n > 301 {
			t.Fatalf("cell has %d characters", n)
		}
	}
	b, _ := json.Marshal(included)
	if len(b) > 13000 {
		t.Fatalf("summary input is %d bytes", len(b))
	}
}

func TestAskSummaryKeepsTimeWindow(t *testing.T) {
	rows := []map[string]any{{"tool": "delete_pipeline", "denied": float64(1234)}}
	q := "Were any tool calls denied in the last 24 hours?"
	if _, ok := validAskSummary("Yes, delete_pipeline was denied 1,234 times in the last 24 hours.", q, rows); !ok {
		t.Fatal("rejected a grounded answer")
	}
	if _, ok := validAskSummary("delete_pipeline was denied 24 times.", q, rows); ok {
		t.Fatal("accepted the time window as an activity count")
	}
}
