package main

import "time"

// Flow types shown in the UI.
const (
	FlowSubstrate   = "substrate"
	FlowA2A         = "a2a"
	FlowMCP         = "mcp"
	FlowLLM         = "llm"
	FlowCred        = "cred"
	FlowEgressAllow = "egress_allow"
	FlowEgressBlock = "egress_block"
)

const (
	VerdictAllow = "allow"
	VerdictBlock = "block"
	VerdictError = "error"
	VerdictInfo  = "info"
)

// Event is the single normalised schema for every telemetry source.
type Event struct {
	Route       string    `json:"route,omitempty"`
	Endpoint    string    `json:"-"`
	RequestPath string    `json:"-"`
	ID          string    `json:"id"`
	Ts          time.Time `json:"ts"`
	Stage       string    `json:"stage"` // substrate | gateway | services | egress
	Actor       string    `json:"actor"`
	Target      string    `json:"target"`
	Hop         string    `json:"hop"`
	Policy      string    `json:"policy"`
	Verdict     string    `json:"verdict"`
	LatencyMs   int64     `json:"latencyMs"`
	Tokens      int64     `json:"tokens"`
	TraceID     string    `json:"traceId"`
	FlowType    string    `json:"flowType"`
	Session     string    `json:"session,omitempty"` // sandbox (actor) name
	Atespace    string    `json:"atespace,omitempty"`
	Identity    string    `json:"identity,omitempty"`
	External    bool      `json:"external,omitempty"`
	IssuerType  string    `json:"issuerType,omitempty"`
	Issuer      string    `json:"issuer,omitempty"` // issuer reported by the gateway
	Detail      string    `json:"detail,omitempty"`
	Auth        string    `json:"auth,omitempty"`      // JWT | API key, when the record shows it
	Guardrail   string    `json:"guardrail,omitempty"` // passed | reject, from agw.ai.guardrails
	Bypass      string    `json:"bypass,omitempty"`    // llm | mcp | external, for a call that skipped agentgateway
	Gateway     string    `json:"gateway,omitempty"`   // name of the registered gateway that handled it, when the record says
	Source      string    `json:"source"`              // loki | tempo | clickhouse
	// SrcAddr is the caller address from the access log (src.addr), without the port.
	SrcAddr string `json:"srcAddr,omitempty"`
	// Key is the name of the API key a gateway call arrived with (never the key).
	Key string `json:"key,omitempty"`
	// SpiffeID is the actor's full SPIFFE ID, when the record carries it.
	SpiffeID string `json:"spiffeId,omitempty"`
	// What the gateway's agentid plugin resolved for a model call made with an
	// actor token: the agent as <namespace>/<name>, its Kubernetes UID, its kagent
	// session, and what resolved it ("agentid").
	AgentID      string `json:"agentId,omitempty"`
	AgentUID     string `json:"agentUid,omitempty"`
	AgentSession string `json:"agentSession,omitempty"`
	AgentSource  string `json:"agentSource,omitempty"`

	Agent        string   `json:"agent,omitempty"`
	Model        string   `json:"model,omitempty"`
	Tool         string   `json:"tool,omitempty"`
	InputTokens  int64    `json:"inputTokens,omitempty"`
	OutputTokens int64    `json:"outputTokens,omitempty"`
	Inferred     bool     `json:"inferred,omitempty"` // joined by time, not by ID
	Also         []string `json:"also,omitempty"`     // other sources that reported this call
}

type Slots struct {
	Known    bool  `json:"known"`
	Capacity int64 `json:"capacity"`
	Used     int64 `json:"used"`
	Free     int64 `json:"free"`
}

func (s *Slots) add(capacity, used int64) {
	s.Known = true
	s.Capacity += capacity
	s.Used += used
	s.Free = s.Capacity - s.Used
}

type Worker struct {
	Pod   string `json:"pod"`
	Node  string `json:"node"`
	State string `json:"state"`
	Slots Slots  `json:"slots"`
}

type Sandbox struct {
	Name     string    `json:"name"`
	Atespace string    `json:"atespace"`
	Agent    string    `json:"agent"`
	State    string    `json:"state"` // Substrate actor state, or UNKNOWN
	LastSeen time.Time `json:"lastSeen"`
}

type Pool struct {
	Namespace   string    `json:"namespace"`
	Name        string    `json:"name"`
	Runtime     string    `json:"runtime"`
	Config      string    `json:"config"`
	Image       string    `json:"image"`
	Replicas    int64     `json:"replicas"`
	Ready       int64     `json:"ready"`
	Slots       Slots     `json:"slots"`
	CPU         Slots     `json:"cpuMillicores"`
	Memory      Slots     `json:"memoryBytes"`
	Workers     []Worker  `json:"workers"`
	Using       []Sandbox `json:"using"`  // holding a slot now
	Recent      []Sandbox `json:"recent"` // last placed here, not holding a slot
	RecentTotal int       `json:"recentTotal"`
	BoundAgents []string  `json:"boundAgents"`
	HiddenInUse int64     `json:"hiddenInUse"` // slots used by sandboxes the dashboard does not name
}

type Agent struct {
	Namespace string    `json:"namespace"`
	Name      string    `json:"name"`
	Pool      string    `json:"pool"`
	State     string    `json:"state"` // Pending | Initialising | Ready | Solving | Idle
	Sandboxes int       `json:"sandboxes"`
	Running   int       `json:"running"`
	LastSeen  time.Time `json:"lastSeen"`
}

type PodInfo struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Role      string `json:"role"` // worker | mcp | substrate | kagent | gateway
	State     string `json:"state"`
}

type Target struct {
	Name     string   `json:"name"`
	Policies []string `json:"policies"`
}

type Policy struct {
	Name  string   `json:"name"`
	Kind  string   `json:"category"`
	Scope []string `json:"scope"`
}

type KPIs struct {
	ActiveSandboxes int      `json:"activeSandboxes"`
	TotalSandboxes  int      `json:"totalSandboxes"`
	CapacityLeft    *int64   `json:"capacityLeft"`
	CapacityTotal   *int64   `json:"capacityTotal"`
	RequestsPerMin  *float64 `json:"requestsPerMin"` // cluster-wide, all protocols at agentgateway
	EgressBlocked   *float64 `json:"egressBlocked"`
}

type SourceHealth struct {
	OK    bool      `json:"ok"`
	Error string    `json:"error,omitempty"`
	At    time.Time `json:"at"`
}

type Snapshot struct {
	GeneratedAt    time.Time               `json:"generatedAt"`
	Cluster        string                  `json:"cluster"`
	KPIs           KPIs                    `json:"kpis"`
	Pools          []Pool                  `json:"pools"`
	Agents         []Agent                 `json:"agents"`
	Pods           []PodInfo               `json:"pods"`
	McpServers     []Target                `json:"mcpServers"`
	LlmBackends    []Target                `json:"llmBackends"`
	EgressPolicies []string                `json:"egressPolicies"`
	Policies       []Policy                `json:"policies"`
	Events         []Event                 `json:"events"`
	Sources        map[string]SourceHealth `json:"sources"`
	Telemetry      Telemetry               `json:"telemetry"`
	Scope          []string                `json:"scope"` // watched namespaces; empty means all
	Posture        Posture                 `json:"posture"`
}
