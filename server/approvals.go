package main

// kagent HITL (Human-in-the-Loop) tool approval proxy and audit log.
//
// Talks A2A 1.0 JSON-RPC 2.0 to kagent-controller (/agents/{namespace}/{name})
// with header A2A-Version: 1.0 and A2A-Extensions: https://kagent.dev/extensions/hitl/v1,
// always forwarding the signed-in user's own Keycloak Bearer token (never a shared
// service account token) and enforcing membership in AUTH_APPROVER_GROUP
// (default: solo-team-agent-creators).

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	hitlExtensionURI  = "https://kagent.dev/extensions/hitl/v1"
	a2aVersionHeader  = "1.0"
	maxAuditEntries   = 200
	approvalListConc  = 6
	FlowApproval      = "approval"
)

type ApprovalTool struct {
	ID     string         `json:"id"`
	CallID string         `json:"callId,omitempty"`
	Name   string         `json:"name"`
	Args   map[string]any `json:"args,omitempty"`
}

type PendingApproval struct {
	ID        string         `json:"id"`
	Namespace string         `json:"namespace"`
	Agent     string         `json:"agent"`
	AgentRef  string         `json:"agentRef"`
	TaskID    string         `json:"taskId"`
	ContextID string         `json:"contextId"`
	Type      string         `json:"type"`
	Hint      string         `json:"hint,omitempty"`
	Timestamp  string         `json:"timestamp,omitempty"`
	AgeSeconds int64          `json:"ageSeconds,omitempty"`
	Tools      []ApprovalTool `json:"tools,omitempty"`
}

type ApprovalDecisionItem struct {
	ID              string `json:"id"`
	Approved        bool   `json:"approved"`
	RejectionReason string `json:"rejection_reason,omitempty"`
}

type ApprovalDecisionRequest struct {
	Namespace string                 `json:"namespace"`
	Agent     string                 `json:"agent"`
	TaskID    string                 `json:"taskId"`
	ContextID string                 `json:"contextId"`
	Approvals []ApprovalDecisionItem `json:"approvals"`
	Reason    string                 `json:"reason,omitempty"`
	Tools     []string               `json:"tools,omitempty"`
}

type ApprovalAuditEntry struct {
	ID        string   `json:"id"`
	At        string   `json:"at"`
	ActorSub  string   `json:"actorSub"`
	ActorName string   `json:"actorName"`
	Namespace string   `json:"namespace"`
	Agent     string   `json:"agent"`
	AgentRef  string   `json:"agentRef"`
	TaskID    string   `json:"taskId"`
	ContextID string   `json:"contextId,omitempty"`
	Tools     []string `json:"tools,omitempty"`
	Decision  string   `json:"decision"`
	Reason    string   `json:"reason,omitempty"`
	TaskState string   `json:"taskState,omitempty"`
	OK        bool     `json:"ok"`
	Error     string   `json:"error,omitempty"`
}

type approvalState struct {
	kagentURL   string
	tailnetOnly bool
	client      *http.Client
	auditPath   string
	now         func() time.Time

	mu    sync.Mutex
	audit []ApprovalAuditEntry

	// Optional mock pending approvals when MOCK=1 or in tests.
	mockMode    bool
	mockPending []PendingApproval
}

func newApprovalState(dir string) *approvalState {
	ns := env("KAGENT_NAMESPACE", "kagent")
	defaultURL := fmt.Sprintf("http://kagent-controller.%s.svc.cluster.local:8083", ns)
	st := &approvalState{
		kagentURL:   strings.TrimRight(env("KAGENT_CONTROLLER_URL", defaultURL), "/"),
		tailnetOnly: os.Getenv("APPROVALS_TAILNET_ONLY") != "0",
		client:      &http.Client{Timeout: 60 * time.Second},
		auditPath:   filepath.Join(dir, "approvals-audit.jsonl"),
		now:         time.Now,
	}
	st.loadAudit()
	return st
}

func (st *approvalState) loadAudit() {
	if st.auditPath == "" {
		return
	}
	f, err := os.Open(st.auditPath)
	if err != nil {
		return
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	var entries []ApprovalAuditEntry
	for sc.Scan() {
		var e ApprovalAuditEntry
		if json.Unmarshal(sc.Bytes(), &e) == nil && e.ID != "" {
			entries = append(entries, e)
		}
	}
	if len(entries) > maxAuditEntries {
		entries = entries[len(entries)-maxAuditEntries:]
	}
	st.mu.Lock()
	st.audit = entries
	st.mu.Unlock()
}

func (st *approvalState) recordAudit(e ApprovalAuditEntry) {
	st.mu.Lock()
	st.audit = append(st.audit, e)
	if len(st.audit) > maxAuditEntries {
		st.audit = st.audit[len(st.audit)-maxAuditEntries:]
	}
	path := st.auditPath
	st.mu.Unlock()
	if path == "" {
		return
	}
	if b, err := json.Marshal(e); err == nil {
		if f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
			_, _ = f.Write(append(b, '\n'))
			_ = f.Close()
		}
	}
}

func (st *approvalState) recentAudit() []ApprovalAuditEntry {
	st.mu.Lock()
	defer st.mu.Unlock()
	out := make([]ApprovalAuditEntry, len(st.audit))
	for i := range st.audit {
		out[i] = st.audit[len(st.audit)-1-i]
	}
	return out
}

// isTailnetHost checks that the request arrived over the tailnet, localhost, or in-cluster.
func isTailnetHost(hostport string) bool {
	h := hostport
	if host, _, err := net.SplitHostPort(hostport); err == nil {
		h = host
	}
	h = strings.ToLower(strings.Trim(h, "[]"))
	if h == "" || h == "localhost" || h == "127.0.0.1" || h == "::1" {
		return true
	}
	if strings.HasSuffix(h, ".ts.net") || strings.HasSuffix(h, ".svc") || strings.HasSuffix(h, ".svc.cluster.local") || strings.HasSuffix(h, ".local") {
		return true
	}
	if ip := net.ParseIP(h); ip != nil {
		// Allow Tailscale CGNAT (100.64.0.0/10), loopback, and RFC1918 private addresses.
		if ip.IsLoopback() || ip.IsPrivate() {
			return true
		}
		if v4 := ip.To4(); v4 != nil && v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127 {
			return true
		}
	}
	return false
}

func (s *Server) approvalRoutes(mux *http.ServeMux) {
	if s.approvals == nil {
		s.approvals = newApprovalState(env("DATA_DIR", os.TempDir()))
	}
	mux.HandleFunc("GET /api/approvals", s.listApprovals)
	mux.HandleFunc("POST /api/approvals/decision", s.decideApproval)
	mux.HandleFunc("GET /api/approvals/audit", s.listApprovalAudit)
	if s.approvals.mockMode {
		mux.HandleFunc("POST /api/approvals/mock/reset", s.resetMockApprovals)
	}
}

func (st *approvalState) populateAges(items []PendingApproval) {
	now := st.now().UTC()
	for i := range items {
		if items[i].Timestamp == "" {
			continue
		}
		if ts, err := time.Parse(time.RFC3339Nano, items[i].Timestamp); err == nil {
			age := int64(now.Sub(ts).Seconds())
			if age < 0 {
				age = 0
			}
			items[i].AgeSeconds = age
		}
	}
}

func (s *Server) emitApprovalEvent(entry ApprovalAuditEntry, resumedTool string) {
	if s.Builder == nil || s.Builder.Store == nil {
		return
	}
	ts := s.approvals.now().UTC()
	toolName := strings.Join(entry.Tools, ", ")
	if toolName == "" {
		toolName = "tool"
	}
	verdict := VerdictAllow
	verb := "Approved"
	if entry.Decision == "rejected" {
		verdict = VerdictBlock
		verb = "Rejected"
	}
	actor := entry.ActorName
	if actor == "" {
		actor = entry.ActorSub
	}
	detail := fmt.Sprintf("%s by %s", verb, actor)
	if entry.Reason != "" {
		detail += ": " + entry.Reason
	}
	s.Builder.Store.Add(Event{
		ID:       "approval-" + entry.ID,
		Ts:       ts,
		Stage:    "gateway",
		Actor:    entry.Agent,
		Agent:    entry.Agent,
		Atespace: entry.Namespace,
		Target:   toolName,
		Hop:      "agent>approval",
		Policy:   "kagent-hitl",
		Verdict:  verdict,
		FlowType: FlowApproval,
		Tool:     toolName,
		Detail:   detail,
		Source:   "kagent-hitl",
	})
	if resumedTool != "" && entry.Decision == "approved" {
		s.Builder.Store.Add(Event{
			ID:        "approval-resume-" + entry.ID,
			Ts:        ts.Add(250 * time.Millisecond),
			Stage:     "gateway",
			Actor:     entry.Agent,
			Agent:     entry.Agent,
			Atespace:  entry.Namespace,
			Target:    mockApprovalRoute(entry.Namespace),
			Route:     mockApprovalRoute(entry.Namespace),
			Hop:       "agent>gateway",
			Verdict:   VerdictAllow,
			FlowType:  FlowMCP,
			Tool:      resumedTool,
			LatencyMs: 42,
			Detail:    "Resumed after approval by " + actor,
			Source:    "kagent-hitl",
		})
	}
}

func (s *Server) resetMockApprovals(w http.ResponseWriter, r *http.Request) {
	s.approvals.mu.Lock()
	s.approvals.mockPending = defaultMockApprovals(s.approvals.now().UTC())
	s.approvals.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "count": len(s.approvals.mockPending)})
}

func (s *Server) requireApprover(w http.ResponseWriter, r *http.Request, requireCSRF bool) (*authIdentity, bool) {
	if s.approvals != nil && s.approvals.tailnetOnly && !isTailnetHost(r.Host) {
		fail(w, http.StatusForbidden, errors.New("approvals are restricted to the tailnet"))
		return nil, false
	}
	if s.approvals != nil && s.approvals.mockMode && (s.auth == nil || !s.auth.configured()) {
		return &authIdentity{Sub: "mock-approver", Name: "Tom (Mock)", Approver: true, AccessToken: "mock-token"}, true
	}
	id, code, err := s.auth.authenticateApprover(r, requireCSRF)
	if err != nil {
		fail(w, code, err)
		return nil, false
	}
	if !id.Approver {
		group := "solo-team-agent-creators"
		if s.auth != nil && s.auth.approverGroup != "" {
			group = s.auth.approverGroup
		}
		fail(w, http.StatusForbidden, fmt.Errorf("approvals require membership in %s", group))
		return nil, false
	}
	return id, true
}

type agentTarget struct {
	Namespace string
	Name      string
}

func (s *Server) discoveredAgents() []agentTarget {
	if s.Builder == nil || s.Builder.Lister == nil {
		return nil
	}
	var out []agentTarget
	seen := map[string]bool{}
	for _, obj := range s.Builder.Lister.List("agents") {
		ns, name := obj.GetNamespace(), obj.GetName()
		if ns == "" || name == "" {
			continue
		}
		if !s.Builder.Scope.Has(ns) {
			continue
		}
		key := ns + "/" + name
		if !seen[key] {
			seen[key] = true
			out = append(out, agentTarget{Namespace: ns, Name: name})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Namespace != out[j].Namespace {
			return out[i].Namespace < out[j].Namespace
		}
		return out[i].Name < out[j].Name
	})
	return out
}

func (s *Server) listApprovals(w http.ResponseWriter, r *http.Request) {
	id, ok := s.requireApprover(w, r, false)
	if !ok {
		return
	}
	group := "solo-team-agent-creators"
	if s.auth != nil && s.auth.approverGroup != "" {
		group = s.auth.approverGroup
	}
	if s.approvals.mockMode {
		s.approvals.mu.Lock()
		pending := append([]PendingApproval(nil), s.approvals.mockPending...)
		s.approvals.mu.Unlock()
		s.approvals.populateAges(pending)
		writeJSON(w, http.StatusOK, map[string]any{
			"configured":    true,
			"approver":      true,
			"approverGroup": group,
			"pending":       pending,
			"audit":         s.approvals.recentAudit(),
			"checkedAgents": len(pending),
		})
		return
	}

	agents := s.discoveredAgents()
	// Optional single-agent filter (?agent=ns/name)
	if filter := strings.TrimSpace(r.URL.Query().Get("agent")); filter != "" {
		parts := strings.SplitN(filter, "/", 2)
		if len(parts) == 2 && parts[0] != "" && parts[1] != "" {
			agents = []agentTarget{{Namespace: parts[0], Name: parts[1]}}
		}
	}

	var (
		mu      sync.Mutex
		pending = []PendingApproval{}
		errs    []string
		wg      sync.WaitGroup
		sem     = make(chan struct{}, approvalListConc)
	)
	for _, ag := range agents {
		wg.Add(1)
		go func(ag agentTarget) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			items, err := s.approvals.fetchAgentPending(r.Context(), ag.Namespace, ag.Name, id.AccessToken)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				errs = append(errs, fmt.Sprintf("%s/%s: %v", ag.Namespace, ag.Name, err))
				return
			}
			pending = append(pending, items...)
		}(ag)
	}
	wg.Wait()
	sort.Slice(pending, func(i, j int) bool {
		if pending[i].Timestamp != pending[j].Timestamp {
			return pending[i].Timestamp > pending[j].Timestamp
		}
		return pending[i].ID < pending[j].ID
	})
	s.approvals.populateAges(pending)
	resp := map[string]any{
		"configured":    true,
		"approver":      true,
		"approverGroup": group,
		"pending":       pending,
		"audit":         s.approvals.recentAudit(),
		"checkedAgents": len(agents),
	}
	if len(errs) > 0 {
		resp["errors"] = errs
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) listApprovalAudit(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireApprover(w, r, false); !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"audit": s.approvals.recentAudit()})
}

func (s *Server) decideApproval(w http.ResponseWriter, r *http.Request) {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		fail(w, http.StatusUnsupportedMediaType, errors.New("application/json required"))
		return
	}
	id, ok := s.requireApprover(w, r, true)
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, writeBodyMax)
	var req ApprovalDecisionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		fail(w, http.StatusBadRequest, errors.New("invalid JSON body"))
		return
	}
	req.Namespace = strings.TrimSpace(req.Namespace)
	req.Agent = strings.TrimSpace(req.Agent)
	req.TaskID = strings.TrimSpace(req.TaskID)
	req.ContextID = strings.TrimSpace(req.ContextID)
	req.Reason = strings.TrimSpace(req.Reason)
	if req.Namespace == "" || req.Agent == "" || req.TaskID == "" || req.ContextID == "" || len(req.Approvals) == 0 {
		fail(w, http.StatusBadRequest, errors.New("namespace, agent, taskId, contextId and approvals are required"))
		return
	}
	if strings.ContainsAny(req.Namespace, "/?#\\") || strings.ContainsAny(req.Agent, "/?#\\") {
		fail(w, http.StatusBadRequest, errors.New("invalid namespace or agent name"))
		return
	}
	allApproved := true
	allRejected := true
	for i := range req.Approvals {
		req.Approvals[i].ID = strings.TrimSpace(req.Approvals[i].ID)
		if req.Approvals[i].ID == "" {
			fail(w, http.StatusBadRequest, errors.New("each approval item requires an id"))
			return
		}
		if req.Approvals[i].Approved {
			allRejected = false
		} else {
			allApproved = false
			if req.Approvals[i].RejectionReason == "" && req.Reason != "" {
				req.Approvals[i].RejectionReason = req.Reason
			}
		}
	}
	decisionLabel := "mixed"
	if allApproved {
		decisionLabel = "approved"
	} else if allRejected {
		decisionLabel = "rejected"
	}
	reason := req.Reason
	if reason == "" {
		for _, item := range req.Approvals {
			if item.RejectionReason != "" {
				reason = item.RejectionReason
				break
			}
		}
	}

	entry := ApprovalAuditEntry{
		ID:        randomHex(12),
		At:        s.approvals.now().UTC().Format(time.RFC3339),
		ActorSub:  id.Sub,
		ActorName: id.Name,
		Namespace: req.Namespace,
		Agent:     req.Agent,
		AgentRef:  req.Namespace + "/" + req.Agent,
		TaskID:    req.TaskID,
		ContextID: req.ContextID,
		Tools:     req.Tools,
		Decision:  decisionLabel,
		Reason:    reason,
	}

	if s.approvals.mockMode {
		s.approvals.mu.Lock()
		filtered := s.approvals.mockPending[:0]
		for _, p := range s.approvals.mockPending {
			if !(p.TaskID == req.TaskID && p.Agent == req.Agent && p.Namespace == req.Namespace) {
				filtered = append(filtered, p)
			}
		}
		s.approvals.mockPending = filtered
		s.approvals.mu.Unlock()
		entry.OK = true
		entry.TaskState = "TASK_STATE_COMPLETED"
		s.approvals.recordAudit(entry)
		resumed := ""
		if len(entry.Tools) > 0 {
			resumed = entry.Tools[0]
		}
		s.emitApprovalEvent(entry, resumed)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "taskState": entry.TaskState, "audit": entry})
		return
	}

	taskState, err := s.approvals.sendDecision(r.Context(), req, id.AccessToken)
	if err != nil {
		entry.OK = false
		entry.Error = err.Error()
		s.approvals.recordAudit(entry)
		fail(w, http.StatusBadGateway, err)
		return
	}
	entry.OK = true
	entry.TaskState = taskState
	s.approvals.recordAudit(entry)
	s.emitApprovalEvent(entry, "")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "taskState": taskState, "audit": entry})
}

// ---- A2A 1.0 JSON-RPC 2.0 client to kagent-controller ----

type jsonRPCRequest struct {
	JSONRPC string `json:"jsonrpc"`
	ID      string `json:"id"`
	Method  string `json:"method"`
	Params  any    `json:"params"`
}

type jsonRPCResponse struct {
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func (st *approvalState) a2aCall(ctx context.Context, ns, agent, token, method string, params any) (json.RawMessage, error) {
	body, err := json.Marshal(jsonRPCRequest{
		JSONRPC: "2.0",
		ID:      randomHex(12),
		Method:  method,
		Params:  params,
	})
	if err != nil {
		return nil, err
	}
	endpoint := fmt.Sprintf("%s/agents/%s/%s", st.kagentURL, ns, agent)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("A2A-Version", a2aVersionHeader)
	req.Header.Set("A2A-Extensions", hitlExtensionURI)

	res, err := st.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("kagent controller unreachable: %w", err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return nil, fmt.Errorf("kagent rejected token (HTTP %d)", res.StatusCode)
	}
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("kagent returned HTTP %d", res.StatusCode)
	}
	var rpc jsonRPCResponse
	if err := json.Unmarshal(raw, &rpc); err != nil {
		return nil, fmt.Errorf("invalid JSON-RPC response from kagent")
	}
	if rpc.Error != nil {
		return nil, fmt.Errorf("kagent RPC error %d: %s", rpc.Error.Code, rpc.Error.Message)
	}
	return rpc.Result, nil
}

type a2aTask struct {
	ID        string `json:"id"`
	ContextID string `json:"contextId"`
	Status    struct {
		State     string `json:"state"`
		Timestamp string `json:"timestamp"`
		Message   *struct {
			Metadata map[string]any `json:"metadata"`
			Parts    []struct {
				Text string `json:"text"`
			} `json:"parts"`
		} `json:"message"`
	} `json:"status"`
}

func (st *approvalState) fetchAgentPending(ctx context.Context, ns, agent, token string) ([]PendingApproval, error) {
	raw, err := st.a2aCall(ctx, ns, agent, token, "ListTasks", map[string]any{
		"status": "TASK_STATE_INPUT_REQUIRED",
	})
	if err != nil {
		return nil, err
	}
	var list struct {
		Tasks []a2aTask `json:"tasks"`
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, err
	}
	var out []PendingApproval
	for _, t := range list.Tasks {
		if t.Status.State != "TASK_STATE_INPUT_REQUIRED" && t.Status.State != "INPUT_REQUIRED" && t.Status.State != "input-required" {
			continue
		}
		p := PendingApproval{
			ID:        fmt.Sprintf("%s/%s:%s", ns, agent, t.ID),
			Namespace: ns,
			Agent:     agent,
			AgentRef:  ns + "/" + agent,
			TaskID:    t.ID,
			ContextID: t.ContextID,
			Type:      "input_required",
			Timestamp: t.Status.Timestamp,
		}
		if t.Status.Message != nil {
			for _, part := range t.Status.Message.Parts {
				if part.Text != "" {
					p.Hint = part.Text
					break
				}
			}
			if hitl, ok := t.Status.Message.Metadata[hitlExtensionURI].(map[string]any); ok {
				if typ, ok := hitl["type"].(string); ok && typ != "" {
					p.Type = typ
				}
				if h, ok := hitl["hint"].(string); ok && h != "" {
					p.Hint = h
				}
				// Handle both direct tools[] and nested.tools[] (subagent HITL).
				rawTools, _ := hitl["tools"].([]any)
				if len(rawTools) == 0 {
					if nested, ok := hitl["nested"].(map[string]any); ok {
						rawTools, _ = nested["tools"].([]any)
					}
				}
				for _, rt := range rawTools {
					m, ok := rt.(map[string]any)
					if !ok {
						continue
					}
					tool := ApprovalTool{
						ID:     str(m, "id"),
						CallID: str(m, "call_id"),
						Name:   str(m, "name"),
					}
					if args, ok := m["args"].(map[string]any); ok {
						tool.Args = args
					}
					if tool.ID != "" || tool.Name != "" {
						p.Tools = append(p.Tools, tool)
					}
				}
			}
		}
		out = append(out, p)
	}
	return out, nil
}

func (st *approvalState) sendDecision(ctx context.Context, req ApprovalDecisionRequest, token string) (string, error) {
	// Verified on kagent-enterprise 2026.12.2: message.parts must be non-empty
	// (empty parts returns -32602 "message parts is required: invalid params").
	allApproved := true
	reason := req.Reason
	for _, a := range req.Approvals {
		if !a.Approved {
			allApproved = false
			if reason == "" && a.RejectionReason != "" {
				reason = a.RejectionReason
			}
		}
	}
	summary := "Approved"
	if !allApproved {
		if reason != "" {
			summary = "Rejected: " + reason
		} else {
			summary = "Rejected"
		}
	}

	params := map[string]any{
		"message": map[string]any{
			"messageId":  randomHex(16),
			"taskId":     req.TaskID,
			"contextId":  req.ContextID,
			"role":       "ROLE_USER",
			"extensions": []string{hitlExtensionURI},
			"metadata": map[string]any{
				hitlExtensionURI: map[string]any{
					"type":      "tool_approval_response",
					"approvals": req.Approvals,
				},
			},
			"parts": []map[string]string{{"text": summary}},
		},
	}
	raw, err := st.a2aCall(ctx, req.Namespace, req.Agent, token, "SendMessage", params)
	if err != nil {
		return "", err
	}
	var res struct {
		Task *a2aTask `json:"task"`
	}
	if json.Unmarshal(raw, &res) == nil && res.Task != nil {
		return res.Task.Status.State, nil
	}
	return "SUBMITTED", nil
}
func defaultMockApprovals(now time.Time) []PendingApproval {
	return []PendingApproval{
		{
			ID:        "finance/report-writer:mock-task-1",
			Namespace: "finance",
			Agent:     "report-writer",
			AgentRef:  "finance/report-writer",
			TaskID:    "mock-task-1",
			ContextID: "mock-ctx-1",
			Type:      "tool_approval_request",
			Hint:      "Approval required before executing transfer_funds on mcp-ledger.",
			Timestamp: now.Add(-95 * time.Second).Format(time.RFC3339),
			Tools: []ApprovalTool{
				{
					ID:     "adk-mock-1",
					CallID: "toolu_mock_transfer_1",
					Name:   "transfer_funds",
					Args:   map[string]any{"account_from": "ops-treasury", "account_to": "vendor-cloud-eu", "amount_gbp": 14500},
				},
			},
		},
		{
			ID:        "support/ticket-triage:mock-task-2",
			Namespace: "support",
			Agent:     "ticket-triage",
			AgentRef:  "support/ticket-triage",
			TaskID:    "mock-task-2",
			ContextID: "mock-ctx-2",
			Type:      "tool_approval_request",
			Hint:      "Approval required before calling issue_refund on mcp-helpdesk.",
			Timestamp: now.Add(-210 * time.Second).Format(time.RFC3339),
			Tools: []ApprovalTool{
				{
					ID:     "adk-mock-2",
					CallID: "toolu_mock_refund_2",
					Name:   "issue_refund",
					Args:   map[string]any{"ticket_id": "SUP-4821", "amount_gbp": 240, "reason": "Duplicate invoice charge"},
				},
			},
		},
	}
}

func mockApprovalRoute(ns string) string {
	switch ns {
	case "finance":
		return "mcp-ledger"
	case "support":
		return "mcp-helpdesk"
	default:
		return "mcp-approval"
	}
}
