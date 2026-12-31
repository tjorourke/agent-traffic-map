package main

// Calls to a model or an MCP server that went out through atenet-egress without
// passing agentgateway. Two sources can show one: atenet-egress, which logs the
// host and path of every sandbox connection, and an agent span that names the
// server it called. Nothing is inferred from a span that names no server.

import (
	"context"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

var (
	// The request paths of the common model APIs, whatever host serves them.
	modelPath = regexp.MustCompile(`(^|/)(chat/completions|v\d+/(completions|messages|responses|embeddings))/?$|` +
		`:(generateContent|streamGenerateContent|rawPredict|streamRawPredict)$|^/model/[^/]+/(invoke|converse)|^/api/(chat|generate)$`)
	mcpPath = regexp.MustCompile(`(^|/)mcp(/|$)`)
)

func bareHost(host string) string {
	if h, _, err := net.SplitHostPort(host); err == nil {
		return h
	}
	return host
}

// bypassKind says whether a sandbox connection to host and path is a model call
// ("llm") or an MCP call ("mcp") that did not go to agentgateway. host carries
// the port when the record has one: a registered gateway is known by the
// listeners the cluster calls, so another port on its host is not the gateway.
// known names the hosts agentgateway's own backends use for one kind only.
func bypassKind(host, path string, known map[string]string) string {
	h := canonical(bareHost(host))
	switch {
	case h == "" || isGateway(host):
		return ""
	case mcpPath.MatchString(path):
		return FlowMCP
	case modelPath.MatchString(path):
		return FlowLLM
	}
	return known[h]
}

// backendHosts maps the host behind each agentgateway backend to what it serves.
// A host that serves both kinds is left out: only the path can tell them apart.
func backendHosts(l Lister) map[string]string {
	out := map[string]string{}
	note := func(host, kind string) {
		host = canonical(bareHost(host))
		if host == "" {
			return
		}
		if had, ok := out[host]; ok && had != kind {
			kind = ""
		}
		out[host] = kind
	}
	for _, o := range l.List("backends") {
		note(str(o.Object, "spec", "ai", "provider", "host"), FlowLLM)
		for _, g := range items(o.Object, "spec", "ai", "groups") {
			for _, p := range items(g, "providers") {
				note(str(p, "host"), FlowLLM)
			}
		}
		for _, t := range items(o.Object, "spec", "mcp", "targets") {
			note(str(t, "static", "host"), FlowMCP)
		}
	}
	return out
}

// spanSide is which end of a call a span records: CLIENT, SERVER and so on. The
// exporter writes either Client or SPAN_KIND_CLIENT, depending on its version.
func spanSide(kind string) string {
	return strings.TrimPrefix(strings.ToUpper(kind), "SPAN_KIND_")
}

// BypassRow is one agent, one destination and one result.
type BypassRow struct {
	Agent     string    `json:"agent"`
	Namespace string    `json:"namespace,omitempty"`
	Host      string    `json:"host"`
	Kind      string    `json:"kind"`   // llm | mcp
	Egress    string    `json:"egress"` // allowed | blocked | unseen
	Count     int       `json:"count"`
	Errors    int       `json:"errors"` // let through, then failed upstream
	First     time.Time `json:"first"`
	Last      time.Time `json:"last"`
	Detail    string    `json:"detail,omitempty"`
	TraceID   string    `json:"traceId,omitempty"`
	Source    string    `json:"source"`
}

// BypassSource says what one source could and could not show.
type BypassSource struct {
	Source  string `json:"source"`
	State   string `json:"state"` // ok | unverified
	Checked int    `json:"checked"`
	Note    string `json:"note"`
}

type BypassReport struct {
	Rows    []BypassRow    `json:"rows"`
	Sources []BypassSource `json:"sources"`
}

// Agent spans that name the server they called.
var addressedQuery = "SELECT " + tsColumn + ", TraceId, toString(ServiceName) AS ServiceName, " +
	jsonColumns("SpanAttributes", []string{"server.address", "server.port", "network.peer.address", "network.peer.port", "net.peer.port", "net.peer.name", "http.host", "url.full", "url.path", "http.path"}) +
	", toString(SpanKind) AS SpanKind, toString(StatusCode) AS StatusCode FROM otel_traces_json WHERE ScopeName != 'agentgateway' AND " + window("Timestamp") +
	" AND coalesce(nullIf(toString(SpanAttributes.`server.address`),''), nullIf(toString(SpanAttributes.`net.peer.name`),''), " +
	"nullIf(toString(SpanAttributes.`network.peer.address`),''), nullIf(toString(SpanAttributes.`http.host`),''), nullIf(toString(SpanAttributes.`url.full`),'')) IS NOT NULL ORDER BY Timestamp DESC LIMIT 5000"

const agentSpanCount = "SELECT toString(count()) AS n FROM otel_traces_json WHERE ScopeName != 'agentgateway' AND "

func bypassRows(events []Event, addressed []map[string]string, info map[string]agentInfo, known map[string]string) []BypassRow {
	by := map[string]*BypassRow{}
	// A blocked or gateway-bound connection must not reappear as a direct
	// call just because the client span did not include its resolved peer.
	seen := map[string]bool{}
	seenHost := map[string]bool{}
	add := func(r BypassRow, failed bool) {
		k := strings.Join([]string{r.Agent, r.Host, r.Kind, r.Egress}, "|")
		have := by[k]
		if have == nil {
			r.First = r.Last
			have = &r
			by[k] = have
		}
		have.Count++
		if failed {
			have.Errors++
		}
		if r.Last.Before(have.First) {
			have.First = r.Last
		}
		if !r.Last.Before(have.Last) {
			have.Last, have.Detail, have.TraceID = r.Last, r.Detail, r.TraceID
		}
	}
	for _, e := range events {
		if e.Endpoint != "" {
			e.classify(known)
		}
		if e.TraceID != "" && (e.Stage == "egress" || e.Bypass != "") {
			_, port, _ := net.SplitHostPort(e.Endpoint)
			for _, dst := range []string{address(e.Target, port), e.Endpoint} {
				if dst != "" {
					seen[e.TraceID+"|"+dst] = true
					seenHost[e.TraceID+"|"+canonical(bareHost(dst))] = true
				}
			}
		}
		if e.Verdict == VerdictBlock || e.Bypass == "" || (e.Endpoint == "" && isGateway(e.Target)) {
			continue
		}
		r := BypassRow{Agent: e.Actor, Namespace: orDefault(e.Atespace, info[e.Actor].namespace), Host: e.Target, Kind: e.Bypass,
			Egress: "allowed", Last: e.Ts, Detail: e.Detail, TraceID: e.TraceID, Source: "atenet-egress"}
		add(r, e.Verdict == VerdictError)
	}
	for _, s := range addressed {
		side := spanSide(s["SpanKind"])
		// The receiving end names its own address: that is not a call it made.
		if side == "SERVER" || side == "CONSUMER" {
			continue
		}
		host, path := orDefault(s["server.address"], orDefault(s["net.peer.name"], s["http.host"])), orDefault(s["url.path"], s["http.path"])
		port := orDefault(s["server.port"], s["net.peer.port"])
		if u, err := url.Parse(s["url.full"]); err == nil && u.Host != "" {
			_, urlPort, _ := net.SplitHostPort(urlAddress(u))
			port = orDefault(port, urlPort)
			if isGateway(urlAddress(u)) {
				continue
			}
			host, path = orDefault(host, u.Hostname()), orDefault(path, u.Path)
		}
		peer := address(s["network.peer.address"], orDefault(s["network.peer.port"], port))
		if isGateway(peer) {
			continue
		}
		host = address(orDefault(host, peer), port)
		kind := bypassKind(host, stripQuery(path), known)
		if kind == "" && side == "CLIENT" && s["StatusCode"] != "Error" && info[s["ServiceName"]].namespace != "" && !isGateway(host) && isExternal(host) && (peer == "" || isExternal(peer)) {
			kind = "external"
		}
		trace := s["TraceId"] + "|"
		h := canonical(bareHost(host))
		if kind == "" || seen[trace+host] || seen[trace+h] || (h == host && seenHost[trace+h]) {
			continue
		}
		add(BypassRow{Agent: s["ServiceName"], Namespace: info[s["ServiceName"]].namespace, Host: host, Kind: kind, Egress: "unseen",
			Last: nanos(s["ts"]), TraceID: s["TraceId"], Source: "clickhouse"}, s["StatusCode"] == "Error")
	}
	out := []BypassRow{}
	for _, r := range by {
		out = append(out, *r)
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].Last.Equal(out[j].Last) {
			return out[i].Last.After(out[j].Last)
		}
		return out[i].Agent+out[i].Host < out[j].Agent+out[j].Host
	})
	return out
}

func (s *Server) bypassReport(ctx context.Context, events []Event, cover []Coverage, params map[string]string, info map[string]agentInfo, v visibility) BypassReport {
	r := BypassReport{Sources: []BypassSource{}}
	egress := BypassSource{Source: "atenet-egress", State: "unverified", Note: "The egress log was not read, so no direct call can be ruled out."}
	for _, c := range cover {
		if c.Source != "loki:egress" {
			continue
		}
		egress.Checked = c.Rows
		switch {
		case !c.OK:
			egress.Note = "The egress log could not be read (" + c.Error + "), so no direct call can be ruled out."
		case c.Rows == 0:
			egress.Note = "The egress log holds no sandbox connection for this window."
		default:
			egress.State, egress.Note = "ok", "Host and path of every sandbox connection"
			if c.Earliest != nil {
				egress.Note += ", kept since " + c.Earliest.Format("2 January")
			}
			if c.Truncated {
				egress.Note += ". Older records were cut off"
			}
			egress.Note += "."
		}
	}
	r.Sources = append(r.Sources, egress)

	spans := BypassSource{Source: "ClickHouse agent spans", State: "unverified"}
	rows, err := s.History.CH.query(ctx, addressedQuery, params)
	total, err2 := s.History.CH.query(ctx, agentSpanCount+window("Timestamp"), params)
	switch {
	case err != nil || err2 != nil:
		rows = nil
		spans.Note = "The spans could not be read."
	default:
		if len(total) > 0 {
			spans.Checked = int(atoi(total[0]["n"]))
		}
		if len(rows) == 0 {
			spans.Note = "No agent span names the server it called, so the traces can neither confirm nor add to these calls."
		} else {
			spans.State, spans.Note = "ok", fmt.Sprintf("%s of these spans name the server they called.", strconv.Itoa(len(rows)))
		}
	}
	r.Sources = append(r.Sources, spans)
	kept := rows[:0:0]
	for _, x := range rows {
		if !v.hidden(x["ServiceName"]) {
			kept = append(kept, x)
		}
	}
	r.Rows = bypassRows(events, kept, info, backendHosts(s.Builder.Lister))
	return r
}
