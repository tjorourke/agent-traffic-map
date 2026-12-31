# Agent Traffic Map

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

The server exits at start-up if it has no Kubernetes configuration. Useful settings:

| Variable | Purpose | Default |
|---|---|---|
| `LISTEN` | listen address | `:8080` |
| `KUBE_CONTEXT` | kubeconfig context when run outside a cluster | current context |
| `CLUSTER_NAME` | name shown in the header | the context name |
| `WATCH_NAMESPACES` | comma-separated namespaces to show agents from | all |
| `DATA_DIR` | recordings, snapshots and change history | the system temp directory |
| `LOKI_URL`, `TEMPO_URL`, `PROM_URL`, `DASHBOARD_URL` | override Service discovery | discovered |
| `CLICKHOUSE_URL`, `CLICKHOUSE_DATABASE`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` | trace history; use a read-only login | not configured |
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
./connect-auth.sh /path/to/auth.env               # AUTH_*
./connect-demo.sh /path/to/demo.env               # DEMO_*
```

Read access is open to anyone who can reach the Service. Put it behind your own access control
before sharing it.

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
