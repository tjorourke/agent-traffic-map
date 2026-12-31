# Runtime data sources

## Kubernetes

The dynamic informer inventory is in `server/k8s.go`. API groups and permissions are in
`k8s/rbac.yaml`. Services, Nodes, EndpointSlices and Namespaces provide network and scope evidence. A Gateway counts as
agentgateway when its GatewayClass names an agentgateway controller, and an HTTPRoute's backends, not its name, say
whether it serves a model, MCP or A2A. An HTTPRoute hostname counts as the gateway only where DNS resolves it there.
Gateway API Gateway and HTTPRoute objects describe listeners and routes. Both agentgateway and
enterprise-agentgateway classes are supported. OSS and enterprise backend and policy resources
provide destination and issuer evidence. The registry retains the last readable website configuration
when a refresh fails. Missing optional telemetry sources leave gaps on screen.

## Standalone gateways

The registry reads the proxy's `/summary` or the admin API's `/config_dump` and optional
`/api/config`. Mounted configuration supports `binds[].port`, `binds[].address`, listener names,
hostnames and ports, and `llm.port`. The app projects selected listener and policy fields.
Wildcard binds supply a port for the configured traffic host. DNS resolution uses a bounded worker
pool with a shared two-second timeout. `/api/v5` exposes the evidence in `discovery`.

## Telemetry

At startup, an explicit URL wins. Otherwise a single HTTP endpoint with label
`app.kubernetes.io/name` or `app` matching `loki`, `tempo`, `prometheus` or
`agent-substrate-dashboard-backend` is selected. Multiple candidates require an explicit URL.
ClickHouse credentials go only to the configured ClickHouse URL.

### Agent to pool binding (CRDs)

`agents.api.kagent.dev` `spec.harnessRef.name`
→ `harnesses.api.kagent.dev` `spec.substrate.workerPoolRef.name` (same namespace)
→ `workerpools.ate.dev`.

### Sandbox to agent binding (Loki, `atelet` JSON logs)

Query `{app="atelet"} |~ "Restore|Checkpoint"`.

| `msg` | Fields read |
|---|---|
| `Restore timing breakdown` | `ate.atespace`, `ate.actor.name`, `ate.template.name`, `ate.actor.restore.duration.total` (seconds), `trace_id` |
| `Checkpoint timing breakdown` | as above, `ate.actor.checkpoint.duration.total` |

## Loki

`GET /loki/api/v1/query_range`. Stream labels: `app`, `namespace`, `pod`, `container`, `job`.

| Selector | Source |
|---|---|
| `{app=~".+"} \|= "request gateway="` | gateway access log |
| `{app="atenet-egress"} \|= "request request.id="` | egress access log |
| `{app="atenet-router"} \|= "ate.actor.name="` | ingress to sandboxes (A2A) |
| `{app="atelet"} \|~ "Restore\|Checkpoint"` | sandbox lifecycle |
| `{app="k8s-credential-provider"} \|= "resolving credential"` | credential resolutions |

Credential records are JSON. Fields read: `time`, `msg`, `actor`
(`spiffe://<trust-domain>/actor/<atespace>/<session>`) and `provider` (`k8s.io`).
The record also has a `secret` field, which is never decoded. It carries no trace ID and no
outcome, so it is shown as a resolution request (`info`). Denials appear on `atenet-egress`.

Access lines are `<ts>\t<level>\trequest k=v ...`. Keys read:
`gateway`, `listener`, `route`, `endpoint`, `http.method`, `http.host`, `http.path`, `http.status`,
`trace.id`, `span.id`, `jwt.sub`, `protocol` (`mcp`, `a2a`, `llm`, `http`), `mcp.method.name`,
`gen_ai.tool.name`, `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.usage.input_tokens`,
`gen_ai.usage.output_tokens`, `agw.ai.guardrails`, `a2a.method`, `a2a.task.state`, `a2a.context.id`,
`reason`, `error`, `duration`, `ate.actor.name`, `ate.atespace`.

`error` is only used to classify (for example `credential provider`); it is never displayed.

## Tempo and Prometheus

Tempo search uses the gateway span attribute. The trace reader maps HTTP status and URL path
into the same event shape as access logs. The app counts requests over five minutes and reads
egress authorisation refusals from agentgateway metrics where available.

## ClickHouse

### Read by the app

| Table | Columns selected |
|---|---|
| `otel_traces_json` | `Timestamp`, `TraceId`, `SpanId`, `ParentSpanId`, `SpanName`, `SpanKind`, `ServiceName`, `StatusCode`, `Duration`, and the `SpanAttributes` keys below |
| `genai_spans` | `Timestamp`, `SpanId`, `Operation`, `AgentName`, `Model`, `ToolName`, `ConversationId`, `TaskId`, `UserId`, `ErrorType`, `TaskState`, `InputTokens`, `OutputTokens` |
| `substrate_actor_lifecycle` | `Timestamp`, `Atespace`, `ActorName`, `TemplateName`, `Operation`, `State`, `TraceId`, `SpanId` |
| `substrate_actor_requests` | `Timestamp`, `Atespace`, `ActorName`, `Resume`, `TotalDuration`, `TraceId`, `SpanId` |
| `otel_logs_json` (`ateworker-gvisor`, `agentgateway`) | `Timestamp`, `TraceId`, `SpanId`, `ServiceName`, `EventName`, and the `LogAttributes` keys below |
| `system.tables`, and `count`/`max(Timestamp)` of the span tables | row counts shown in the UI |

`SpanAttributes` keys: `gateway`, `route`, `protocol`, `reason`, `listener`, `http.method`,
`http.host`, `http.path`, `http.status`, `http.request.method`, `http.response.status_code`,
`url.path`, `jwt.sub`, `mcp.method.name`, `mcp.target`, `mcp.resource.type`,
`gen_ai.operation.name`, `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.response.model`,
`gen_ai.tool.name`, `gen_ai.tool.call.id`, `gen_ai.usage.input_tokens`,
`gen_ai.usage.output_tokens`, `gen_ai.usage.cache_read.input_tokens`, `agw.ai.guardrails` (only
passed or reject is kept), `a2a.method`, `a2a.task.state`, `a2a.context.id`, `a2a.task.id`,
`error.type`, `agentgateway.outbound.kind`, `agentgateway.outbound.subtype`,
`agw.ai.budgets.blocked`, `agw.ai.budgets.action_taken`.

`LogAttributes` keys: `gateway`, `route`, `protocol`, `reason`, `http.request.method`,
`http.response.status_code`, `duration`, `ate.actor.name`, `ate.atespace`, `ate.template.name`,
`ate.stats.cpu.time`, `ate.stats.memory.usage`, `ate.stats.memory.peak`, `ate.workerpool.name`.

**Never selected:** `Input`, `Output`, `gen_ai.*.messages`, descriptions, `Body`, `BodyJson`,
`url.query`, `client.address`, `mcp.session.id`, `mcp.error.message`, `StatusMessage`, events and links.

## ID lookups

A span ID or trace ID is resolved before anything is loaded: `SELECT TraceId ... WHERE SpanId={id}` and
then the minimum and maximum `Timestamp` of that trace, over the last 7 days, in `otel_traces_json`,
`substrate_actor_requests`, `substrate_actor_lifecycle` and `otel_logs_json`. Only that window is then
read. Parameters are typed and validated (16 hex characters for a span, 16 to 32 for a trace). Nothing
outside the watched namespaces is returned, and the resolved trace ID is withheld with it.

## LLM token totals (`/api/tokens`)

`genai_spans`, rows with `Operation = 'generate_content'` in the chosen window, de-duplicated by
`SpanId`, grouped by `ServiceName` (the agent's Kubernetes name), `Namespace` and `Model`. `InputTokens` and
`OutputTokens` are summed only where `UsageReported` is set; other calls are counted as unreported. MCP
spans carry no token counts, so MCP servers and tools are reported as call counts only.
