package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

type staticLister map[string][]*unstructured.Unstructured

func (s staticLister) List(kind string) []*unstructured.Unstructured { return s[kind] }

func makeTestAgent(ns, name string) *unstructured.Unstructured {
	u := &unstructured.Unstructured{}
	u.SetNamespace(ns)
	u.SetName(name)
	return u
}

func TestApprovalsEndToEndAndGroupCheck(t *testing.T) {
	now := time.Unix(1800000000, 0)
	clock := func() time.Time { return now }
	idp := newFakeIdP(t, clock)
	var gotAuth, gotExt, gotVer, gotMethod string
	var gotDecision map[string]any

	kagent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotExt = r.Header.Get("A2A-Extensions")
		gotVer = r.Header.Get("A2A-Version")
		var req struct {
			ID     string         `json:"id"`
			Method string         `json:"method"`
			Params map[string]any `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		gotMethod = req.Method
		w.Header().Set("Content-Type", "application/json")
		switch req.Method {
		case "ListTasks":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0", "id": req.ID,
				"result": map[string]any{
					"tasks": []any{map[string]any{
						"id":        "task-1",
						"contextId": "ctx-1",
						"status": map[string]any{
							"state":     "TASK_STATE_INPUT_REQUIRED",
							"timestamp": "2027-01-02T10:30:00Z",
							"message": map[string]any{
								"metadata": map[string]any{
									hitlExtensionURI: map[string]any{
										"type": "tool_approval_request",
										"hint": "Approve make_transcript",
										"tools": []any{map[string]any{
											"id": "adk-1", "call_id": "call-1", "name": "make_transcript",
											"args": map[string]any{"video_path": "demo.mp4"},
										}},
									},
								},
							},
						},
					}},
				},
			})
		case "SendMessage":
			gotDecision = req.Params
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0", "id": req.ID,
				"result": map[string]any{
					"task": map[string]any{
						"id": "task-1", "contextId": "ctx-1",
						"status": map[string]any{"state": "TASK_STATE_COMPLETED"},
					},
				},
			})
		}
	}))
	defer kagent.Close()

	t.Setenv("AUTH_ISSUER", idp.issuer())
	t.Setenv("AUTH_CLIENT_ID", testClient)
	t.Setenv("AUTH_REDIRECT_URL", "https://agent-flow-ui.tail6aa58b.ts.net/auth/callback")
	t.Setenv("AUTH_APPROVER_GROUP", "solo-team-agent-creators")
	t.Setenv("AUTH_MOBILE_CLIENT_ID", "agent-flow-mobile")
	t.Setenv("KAGENT_CONTROLLER_URL", kagent.URL)

	s := &Server{
		Builder:   &Builder{Lister: staticLister{"agents": {makeTestAgent("mastertheagent", "hitl-verify")}}, Store: NewStore()},
		approvals: newApprovalState(t.TempDir()),
	}
	s.auth = newAuthState()
	s.auth.client = idp.srv.Client()
	mux := http.NewServeMux()
	s.authRoutes(mux)
	s.approvalRoutes(mux)

	// 1. Reject non-tailnet host
	reqPub := httptest.NewRequest("GET", "https://public.example.com/api/approvals", nil)
	reqPub.Host = "public.example.com"
	wPub := httptest.NewRecorder()
	mux.ServeHTTP(wPub, reqPub)
	if wPub.Code != http.StatusForbidden {
		t.Fatalf("non-tailnet host status = %d, want 403", wPub.Code)
	}

	// 2. Reject unauthenticated request on tailnet host
	reqNoAuth := httptest.NewRequest("GET", "https://agent-flow-ui.tail6aa58b.ts.net/api/approvals", nil)
	reqNoAuth.Host = "agent-flow-ui.tail6aa58b.ts.net"
	wNoAuth := httptest.NewRecorder()
	mux.ServeHTTP(wNoAuth, reqNoAuth)
	if wNoAuth.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status = %d, want 401", wNoAuth.Code)
	}

	// 3. Reject user not in solo-team-agent-creators
	nonApproverTok := idp.sign(map[string]any{
		"iss": idp.issuer(), "sub": "u-other", "name": "Other User",
		"azp": "agent-flow-mobile", "groups": []string{"viewers"},
		"exp": now.Unix() + 3600,
	})
	s.auth.now = clock
	reqForb := httptest.NewRequest("GET", "https://agent-flow-ui.tail6aa58b.ts.net/api/approvals", nil)
	reqForb.Host = "agent-flow-ui.tail6aa58b.ts.net"
	reqForb.Header.Set("Authorization", "Bearer "+nonApproverTok)
	wForb := httptest.NewRecorder()
	mux.ServeHTTP(wForb, reqForb)
	if wForb.Code != http.StatusForbidden {
		t.Fatalf("non-approver status = %d, want 403", wForb.Code)
	}

	// 4. List pending approvals as approver via mobile PKCE Bearer token
	approverTok := idp.sign(map[string]any{
		"iss": idp.issuer(), "sub": "u-tom", "name": "Tom O'Rourke",
		"azp": "agent-flow-mobile", "groups": []string{"solo-team-agent-creators"},
		"exp": now.Unix() + 3600,
	})
	reqList := httptest.NewRequest("GET", "https://agent-flow-ui.tail6aa58b.ts.net/api/approvals", nil)
	reqList.Host = "agent-flow-ui.tail6aa58b.ts.net"
	reqList.Header.Set("Authorization", "Bearer "+approverTok)
	wList := httptest.NewRecorder()
	mux.ServeHTTP(wList, reqList)
	if wList.Code != http.StatusOK {
		t.Fatalf("list approvals status = %d body=%s", wList.Code, wList.Body.String())
	}
	if gotAuth != "Bearer "+approverTok || gotExt != hitlExtensionURI || gotVer != "1.0" || gotMethod != "ListTasks" {
		t.Fatalf("kagent headers/method mismatch: ext=%q ver=%q method=%q", gotExt, gotVer, gotMethod)
	}
	var listResp struct {
		Pending []PendingApproval `json:"pending"`
	}
	if err := json.Unmarshal(wList.Body.Bytes(), &listResp); err != nil || len(listResp.Pending) != 1 {
		t.Fatalf("unexpected list response: %s", wList.Body.String())
	}
	if listResp.Pending[0].Tools[0].Name != "make_transcript" {
		t.Fatalf("unexpected tool: %+v", listResp.Pending[0].Tools)
	}

	// 5. Reject with reason and verify non-empty parts + audit log
	body, _ := json.Marshal(ApprovalDecisionRequest{
		Namespace: "mastertheagent", Agent: "hitl-verify",
		TaskID: "task-1", ContextID: "ctx-1",
		Tools: []string{"make_transcript"},
		Reason: "Not authorised for prod",
		Approvals: []ApprovalDecisionItem{{ID: "adk-1", Approved: false}},
	})
	reqDec := httptest.NewRequest("POST", "https://agent-flow-ui.tail6aa58b.ts.net/api/approvals/decision", bytes.NewReader(body))
	reqDec.Host = "agent-flow-ui.tail6aa58b.ts.net"
	reqDec.Header.Set("Content-Type", "application/json")
	reqDec.Header.Set("Authorization", "Bearer "+approverTok)
	wDec := httptest.NewRecorder()
	mux.ServeHTTP(wDec, reqDec)
	if wDec.Code != http.StatusOK {
		t.Fatalf("decision status = %d body=%s", wDec.Code, wDec.Body.String())
	}
	if gotMethod != "SendMessage" || gotAuth != "Bearer "+approverTok {
		t.Fatalf("decision kagent call mismatch: method=%q", gotMethod)
	}
	msg := gotDecision["message"].(map[string]any)
	parts := msg["parts"].([]any)
	if len(parts) == 0 {
		t.Fatal("expected non-empty parts in SendMessage for 2026.12.2")
	}
	audit := s.approvals.recentAudit()
	if len(audit) != 1 || audit[0].Decision != "rejected" || audit[0].Reason != "Not authorised for prod" || audit[0].ActorName != "Tom O'Rourke" {
		t.Fatalf("unexpected audit entry: %+v", audit)
	}
}
func TestApprovalsMockModeAndFlowEvent(t *testing.T) {
	store := NewStore()
	st := newApprovalState(t.TempDir())
	st.mockMode = true
	now := time.Date(2027, 1, 2, 10, 45, 0, 0, time.UTC)
	st.now = func() time.Time { return now }
	st.mockPending = defaultMockApprovals(now)

	s := &Server{
		Builder:   &Builder{Store: store},
		approvals: st,
	}
	mux := http.NewServeMux()
	s.approvalRoutes(mux)

	reqList := httptest.NewRequest("GET", "http://localhost:8080/api/approvals", nil)
	reqList.Host = "localhost:8080"
	wList := httptest.NewRecorder()
	mux.ServeHTTP(wList, reqList)
	if wList.Code != http.StatusOK {
		t.Fatalf("mock list status = %d", wList.Code)
	}
	var lr struct {
		Pending []PendingApproval `json:"pending"`
	}
	if err := json.Unmarshal(wList.Body.Bytes(), &lr); err != nil || len(lr.Pending) != 2 {
		t.Fatalf("expected 2 mock pending approvals, got %s", wList.Body.String())
	}
	if lr.Pending[0].AgeSeconds < 90 {
		t.Fatalf("expected ageSeconds >= 90, got %d", lr.Pending[0].AgeSeconds)
	}

	body, _ := json.Marshal(ApprovalDecisionRequest{
		Namespace: "finance", Agent: "report-writer",
		TaskID: "mock-task-1", ContextID: "mock-ctx-1",
		Tools:     []string{"transfer_funds"},
		Reason:    "Approved for Q1 vendor settlement",
		Approvals: []ApprovalDecisionItem{{ID: "adk-mock-1", Approved: true}},
	})
	reqDec := httptest.NewRequest("POST", "http://localhost:8080/api/approvals/decision", bytes.NewReader(body))
	reqDec.Host = "localhost:8080"
	reqDec.Header.Set("Content-Type", "application/json")
	wDec := httptest.NewRecorder()
	mux.ServeHTTP(wDec, reqDec)
	if wDec.Code != http.StatusOK {
		t.Fatalf("mock decision status = %d body=%s", wDec.Code, wDec.Body.String())
	}
	evs := store.events
	if len(evs) != 2 {
		t.Fatalf("expected 2 store events (approval + resumed call), got %d", len(evs))
	}
	if evs[0].FlowType != FlowApproval || evs[0].Tool != "transfer_funds" || evs[0].Verdict != VerdictAllow {
		t.Fatalf("unexpected approval event: %+v", evs[0])
	}
	if evs[1].FlowType != FlowMCP || evs[1].Tool != "transfer_funds" {
		t.Fatalf("unexpected resumed event: %+v", evs[1])
	}
}
