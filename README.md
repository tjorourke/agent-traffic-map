# kagent Traffic Map

A web app that draws the traffic of AI agents in a Kubernetes cluster: which agent called which
model, MCP server, other agent or external host, whether the call went through
[agentgateway](https://agentgateway.dev) or round it, and what was allowed or refused.

It reads [kagent](https://kagent.dev) agents, Agent Substrate worker pools, Gateway API objects and
agentgateway policies from the cluster, and request records from Loki, Tempo, Prometheus and
ClickHouse where they are present. Cluster-wide it is read-only. Writes (egress policy changes, agent
fixes, the gateway registry) are optional, need a signed-in admin and are granted per namespace.

This is an independent project. It is not a product of, or endorsed by, the projects it reads from.

| Overview, 720px wide | Overview, phone |
|---|---|
| ![Overview in Simulated mode at 720px](docs/screenshots/overview-simulated-720.png) | ![Overview in Simulated mode at 390px](docs/screenshots/overview-simulated-390.png) |

Both screenshots show Simulated mode, which uses sample data built into the page.

## Modes

* **Live** shows the cluster the server is connected to.
* **Replay** plays back a recorded trace or a saved recording.
* **Simulated** runs in the browser on a built-in sample fleet. It needs no cluster and no server.

## How it discovers the environment

Nothing about a particular cluster is built in. At start-up and every 30 seconds after, the server:

1. Connects with the in-cluster service account, or with the local kubeconfig (`KUBE_CONTEXT`
   picks the context) when run outside a cluster.
2. Lists agents, worker pools, model configs, MCP servers and egress policies through informers.
3. Treats a Gateway as agentgateway when its GatewayClass names an agentgateway controller, and
   reads an HTTPRoute's backends to tell model, MCP and A2A routes apart.
4. Finds Loki, Tempo, Prometheus and the Agent Substrate dashboard by Service label
   (`app.kubernetes.io/name` or `app`). Set `LOKI_URL`, `TEMPO_URL`, `PROM_URL` or `DASHBOARD_URL`
   to override, or to an empty value to turn that source off. Two candidates for one source need
   an explicit URL.
5. Reads gateways outside the cluster from a registry (a ConfigMap, editable under **Settings**),
   or from `STANDALONE_CONFIG`, `STANDALONE_NAME` and `STANDALONE_TRAFFIC_URL`.

A request counts as a bypass when neither the address it asked for nor the peer it reached matches
a known gateway. **Environment** in Live lists every source, gateway, listener and address that was
found, with the evidence. [SOURCES.md](SOURCES.md) lists every table, column and log field read.

## Run locally

Requirements: Go 1.25 or later and Node.js 24.

Without a cluster, Simulated mode only:

```sh
cd web
npm ci
npm run dev        # http://localhost:5173, then choose Simulated
```

Against a cluster in your kubeconfig:

```sh
(cd web && npm ci && npm run build)   # writes server/dist, which the server embeds
KUBE_CONTEXT=my-context go run ./server
# http://localhost:8080
```

With no cluster and no model, on invented data (for building the phone apps against
`/api/status`, see [Status for a phone](#status-for-a-phone)):

```sh
MOCK=1 LISTEN=127.0.0.1:18080 DATA_DIR="$(mktemp -d)" go run ./server
```

The server exits at start-up if it has no Kubernetes configuration, unless `MOCK=1`. Useful settings:

| Variable | Purpose | Default |
|---|---|---|
| `LISTEN` | listen address | `:8080` |
| `KUBE_CONTEXT` | kubeconfig context when run outside a cluster | current context |
| `CLUSTER_NAME` | name shown in the header | the context name |
| `WATCH_NAMESPACES` | comma-separated namespaces to show agents from | all |
| `EXTRA_KUBECONFIG` | kubeconfig whose contexts are additional read-only kagent clusters | mounted Secret, when connected |
| `SUBSTRATE_NAMESPACE`, `KAGENT_NAMESPACE` | namespaces of the issuer ConfigMaps read for multi-cluster inventory | `ate-system`, `kagent` |
| `DATA_DIR` | recordings, snapshots and change history | the system temp directory |
| `LOKI_URL`, `TEMPO_URL`, `PROM_URL`, `DASHBOARD_URL` | override Service discovery | discovered |
| `CLICKHOUSE_URL`, `CLICKHOUSE_DATABASE`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` | trace history; use a read-only login | not configured |
| `STATUS_TOKEN` | bearer token for `GET /api/status` | made once, kept in `DATA_DIR/status-token` |
| `MOCK` | `1` serves invented traffic and reads no cluster | off |
| `AUTH_ISSUER`, `AUTH_CLIENT_ID`, `AUTH_REDIRECT_URL`, `AUTH_CLIENT_SECRET`, `AUTH_SESSION_KEY`, `AUTH_ADMIN_ROLE` | OIDC sign-in (Keycloak conventions) | sign-in hidden, app read-only |

The full list, including the demo settings, is in the [guide](docs/guide.md).

## Deploy to kind or another Kubernetes cluster

```sh
./deploy.sh        # uses the current kubectl context; set KUBE_CONTEXT to choose another
./expose.sh        # port-forward to localhost; set PORT to choose the local port
```

* On a kind context (`kind-<name>`) the script builds the image with Docker and loads it into the
  cluster. Set `KIND_CLUSTER` if the cluster name differs from the context.
* On any other cluster, build and push the image yourself and set `IMAGE`:

  ```sh
  docker build -t registry.example.com/agent-traffic-map:0.1.0 .
  docker push registry.example.com/agent-traffic-map:0.1.0
  IMAGE=registry.example.com/agent-traffic-map:0.1.0 ./deploy.sh
  ```

* The script needs Python 3, and the data volume needs a default StorageClass.
* Everything goes into the namespace `agent-flow-ui` (the app's earlier name, kept in the
  manifests, the Secret names and the default admin role `agent-flow-ui-admin`).
* `WRITE_NAMESPACES=team-a,team-b ./deploy.sh` grants Agent and EgressPolicy writes in those
  namespaces. Leaving a namespace out later does not revoke the grant.

Optional connections each take a private env file that stays outside the repository:

```sh
./connect-clickhouse.sh /path/to/clickhouse.env   # CLICKHOUSE_*
./connect-clusters.sh second-cluster              # read kagent agents from another cluster
./connect-auth.sh /path/to/auth.env               # AUTH_*
./connect-demo.sh /path/to/demo.env               # DEMO_*
```

Read access is open to anyone who can reach the Service. Put it behind your own access control
before sharing it.

## Status for a phone

`GET /api/status` is one small answer for a phone app or a home-screen widget: whether the traffic
is `healthy`, a `warning` or an `incident`, the reason in a sentence and in a line short enough for
a widget, the counts behind it, and the newest alerts.

* A call that went around the gateway, or a gateway that is down, is an **incident**.
* A denied call, or a spent budget or rate limit, is a **warning**.
* Otherwise it is **healthy**: "All traffic is going through the gateway".

It is the one read that asks for a token, sent as `Authorization: Bearer <token>`. `deploy.sh`
creates the Secret `agent-flow-ui-status-token` once and never prints it. Read it with:

```sh
kubectl -n agent-flow-ui get secret agent-flow-ui-status-token -o jsonpath='{.data.token}' | base64 -d
```

Run outside a cluster, the token is `STATUS_TOKEN`, or one the server makes at its first start and
keeps in `DATA_DIR/status-token` (mode 0600). The log names the file and never the token.

```sh
curl -H "Authorization: Bearer $TOKEN" 'http://localhost:8080/api/status'
curl -H "Authorization: Bearer $TOKEN" 'http://localhost:8080/api/status?window=15&alerts=5&since=12'
curl -H "Authorization: Bearer $TOKEN" 'http://localhost:8080/api/status?fleet=1'
```

`window` is in minutes (5 to 1440, default 60). `alerts` is how many of the newest alerts to return
(default 20, at most 100) and `since` returns only those with a higher `seq`; `cursor` is the value
to send as `since` next time. `fleet=1` adds every agent (state, request and denied counts, a series and
its newest events) and the worker pools (slots, slots used, workers), from the model the page itself
draws. An alert is written once, when its condition first appears, and is
marked `resolved` when the condition is gone. The fields are listed in the [guide](docs/guide.md#status).

### Mock mode

`MOCK=1` starts the server with no Kubernetes client and no telemetry source. It invents four agents
in the namespaces `finance` and `support`, a worker pool for each and two gateways, and writes the access records they would
have logged. Those go through the same parsers, roll-up and alert outbox as real ones, and `mode` in
the answer is `simulated`. The scenario is switched while it runs:

```sh
MOCK=1 LISTEN=127.0.0.1:18080 DATA_DIR=/tmp/traffic-map-mock go run ./server
TOKEN=$(cat /tmp/traffic-map-mock/status-token)
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:18080/api/status
curl -X POST -H "Authorization: Bearer $TOKEN" 'http://127.0.0.1:18080/api/status/mock?scenario=incident'
```

`scenario` is `healthy`, `warning` (a denied tool call and a spent budget) or `incident` (those, a
model call that went around the gateway, and a gateway that is down). `POST /api/status/mock` exists
only when `MOCK=1`; the manifests never set it.

### Connect a phone

A signed-in visitor has **Connect a phone** in the account menu. It shows a QR code that holds
`agenttraffic://connect?url=<this server>&token=<the status token>`; the phone app scans it, shows
the host and asks before it connects. The code comes from `GET /api/phone/connect`, which answers
only a signed-in session from this origin that carries its CSRF token (any role: the token is
read-only), is never cached, and never logs the token. The address in the code is the host of
`AUTH_REDIRECT_URL`, so a request cannot choose it. Without sign-in set up there is no code, and the
token is read from the Secret as above.

The phone app (kagent Traffic Flow) and its widgets that read this endpoint are in [`mobile/`](mobile/README.md).

## Tests

```sh
(cd web && npm ci && npm run build)
go vet ./... && go test ./...
cd web
node --test e2e/*.test.mjs
npx playwright install chromium
npm run e2e        # browser suites on the built page in Simulated mode; no cluster
```

CI runs these on every push and pull request, with `MIN_FPS=8` because its runner has no GPU
(the frame-rate check in `e2e/glass.mjs` asks for 30 by default). The other scripts in `web/e2e` take the URL
of a deployment and are run by hand. `scripts/quick.sh` and `scripts/antipatterns/` are an optional
lab that installs sample "good" and "bad" agents; see
[scripts/antipatterns/README.md](scripts/antipatterns/README.md) before using it.

## Layout

| Path | Contents |
|---|---|
| `server/` | the Go server: discovery, adapters, API, embedded web build |
| `web/` | the web app (Vite, React and plain modules under `web/public/v5`) and its tests |
| `k8s/` | namespace, RBAC, Deployment, Service and volume |
| `scripts/` | optional samples and helpers |
| `docs/guide.md` | the full guide: every view, the API and the known limits |
| `SOURCES.md` | the data sources and fields the server reads |

## Licence

Apache-2.0. See [LICENSE](LICENSE).
