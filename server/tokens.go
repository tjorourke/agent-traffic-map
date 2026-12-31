package main

// Exact LLM token totals from genai_spans for one time window, by agent,
// model and namespace. Only generate_content spans carry model usage. MCP calls
// have no token figure and are never given one.

import (
	"context"
	"net/http"
	"sort"
	"strconv"
	"sync"
	"time"
)

var tokenRanges = map[string]time.Duration{
	"15m": 15 * time.Minute, "1h": time.Hour, "6h": 6 * time.Hour, "24h": 24 * time.Hour, "7d": 7 * 24 * time.Hour,
}

// One row per span ID first, so a span delivered twice is not counted twice.
var tokenQuery = "SELECT Namespace, Agent, Model, toString(count()) AS calls, toString(countIf(reported = 0)) AS unreported, " +
	"toString(sum(input)) AS input, toString(sum(output)) AS output FROM (" +
	"SELECT SpanId, any(toString(Namespace)) AS Namespace, any(if(ServiceName != '', toString(ServiceName), toString(AgentName))) AS Agent, " +
	"any(toString(Model)) AS Model, max(UsageReported) AS reported, max(InputTokens) AS input, max(OutputTokens) AS output " +
	"FROM genai_spans WHERE Operation = 'generate_content' AND " + window("Timestamp") + " GROUP BY SpanId) " +
	"GROUP BY Namespace, Agent, Model"

// TokenCount is what a set of model calls used. Unreported calls ran but the
// runtime recorded no usage for them, so they add nothing to the totals.
type TokenCount struct {
	Input      int64 `json:"input"`
	Output     int64 `json:"output"`
	Total      int64 `json:"total"`
	Calls      int64 `json:"calls"`
	Unreported int64 `json:"unreported"`
}

func (t *TokenCount) add(o TokenCount) {
	t.Input += o.Input
	t.Output += o.Output
	t.Total += o.Total
	t.Calls += o.Calls
	t.Unreported += o.Unreported
}

type TokenRow struct {
	Namespace string `json:"namespace"`
	Agent     string `json:"agent,omitempty"`
	Model     string `json:"model,omitempty"`
	TokenCount
}

type TokenReport struct {
	Configured bool       `json:"configured"`
	Range      string     `json:"range"`
	From       time.Time  `json:"from"`
	To         time.Time  `json:"to"`
	Rows       []TokenRow `json:"rows"`       // namespace, agent and model
	Agents     []TokenRow `json:"agents"`     // per agent
	Models     []TokenRow `json:"models"`     // per model
	Namespaces []TokenRow `json:"namespaces"` // per namespace
	Total      TokenCount `json:"total"`
	Error      string     `json:"error,omitempty"`
}

func rollup(rows []TokenRow, key func(TokenRow) TokenRow) []TokenRow {
	by := map[[3]string]*TokenRow{}
	for _, r := range rows {
		k := key(r)
		id := [3]string{k.Namespace, k.Agent, k.Model}
		if by[id] == nil {
			x := k
			x.TokenCount = TokenCount{}
			by[id] = &x
		}
		by[id].add(r.TokenCount)
	}
	out := []TokenRow{}
	for _, r := range by {
		out = append(out, *r)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Total != b.Total {
			return a.Total > b.Total
		}
		return a.Namespace+"/"+a.Agent+"/"+a.Model < b.Namespace+"/"+b.Agent+"/"+b.Model
	})
	return out
}

// tokenReport turns query rows into the report, leaving out namespaces that are
// not watched.
func tokenReport(rows []map[string]string, scope Scope, report *TokenReport) {
	for _, r := range rows {
		if !scope.All() && !scope.Has(r["Namespace"]) {
			continue
		}
		row := TokenRow{Namespace: r["Namespace"], Agent: r["Agent"], Model: r["Model"], TokenCount: TokenCount{
			Input: atoi(r["input"]), Output: atoi(r["output"]), Calls: atoi(r["calls"]), Unreported: atoi(r["unreported"]),
		}}
		row.Total = row.Input + row.Output
		report.Rows = append(report.Rows, row)
		report.Total.add(row.TokenCount)
	}
	report.Agents = rollup(report.Rows, func(r TokenRow) TokenRow { return TokenRow{Namespace: r.Namespace, Agent: r.Agent} })
	report.Models = rollup(report.Rows, func(r TokenRow) TokenRow { return TokenRow{Model: r.Model} })
	report.Namespaces = rollup(report.Rows, func(r TokenRow) TokenRow { return TokenRow{Namespace: r.Namespace} })
}

type tokenCache struct {
	mu sync.Mutex
	at map[string]TokenReport
}

const tokenTTL = 5 * time.Second

// Tokens reads the totals for one window, reusing an answer a few seconds old.
func (s *Server) tokenTotals(ctx context.Context, name string) TokenReport {
	s.tokens.mu.Lock()
	defer s.tokens.mu.Unlock()
	now := time.Now().UTC()
	if have, ok := s.tokens.at[name]; ok && now.Sub(have.To) < tokenTTL {
		return have
	}
	report := TokenReport{Range: name, From: now.Add(-tokenRanges[name]), To: now, Rows: []TokenRow{}}
	rows, err := s.Builder.CH.query(ctx, tokenQuery, map[string]string{
		"from": strconv.FormatInt(report.From.UnixNano(), 10), "to": strconv.FormatInt(now.Add(time.Minute).UnixNano(), 10),
	})
	report.Configured = s.Builder.CH.Configured()
	if err != nil {
		report.Error = err.Error()
	}
	tokenReport(rows, s.Builder.Scope, &report)
	if s.tokens.at == nil {
		s.tokens.at = map[string]TokenReport{}
	}
	if err == nil {
		s.tokens.at[name] = report
	}
	return report
}

func (s *Server) tokenUsage(w http.ResponseWriter, r *http.Request) {
	name := orDefault(r.URL.Query().Get("range"), "1h")
	if _, ok := tokenRanges[name]; !ok {
		fail(w, http.StatusBadRequest, errBadRange)
		return
	}
	writeJSON(w, http.StatusOK, s.tokenTotals(r.Context(), name))
}
