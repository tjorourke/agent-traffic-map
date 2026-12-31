# Good vs Bad sample lab

An optional lab that installs twelve sample agents in the namespace `agw-antipatterns`. Each "bad"
agent has a "good" twin that does the same job through agentgateway, so the map has both to show.
The model is a mock (`mock.py`) and every key in these files is fake. The app and `deploy.sh` never
run any of this.

It was written for one particular lab layout and makes these assumptions. Check each before use:

* a kind cluster running kagent and Agent Substrate;
* a standalone agentgateway in a Docker container on the same host, whose config file is on the
  host, already runs the `agentid` plugin, has a listener named `kagent-actor` and contains the
  markers `# END kagent-routes` and `# BEGIN showcase-guarded-model` that `patch-gateway.py` anchors
  on. With a different config, adapt `patch-gateway.py`;
* `jq`, `docker`, `kind`, `kubectl` and Python 3 on the host.

`scripts/quick.sh up` edits that gateway config in place (after validating it and keeping a backup)
and edits a ConfigMap of the Agent Substrate credential provider. `teardown` removes both changes.

## Settings

| Variable | Meaning | Default |
|---|---|---|
| `CTX` | kubectl context | the current context |
| `APP_URL` | where the Agent Traffic Map answers | `http://127.0.0.1:8080` |
| `AGW_CONFIG` | the gateway's config file on the host | `$HOME/.config/agentgateway/run/container.yaml` |
| `AGW_CONTAINER` | the gateway's Docker container | required |
| `REGISTRY_ENTRY` | the gateway's name in the app's registry | required |
| `GATEWAY_LLM_URL` | the gateway's model listener as pods reach it, ending in `/v1` | required for `up` |
| `GATEWAY_MCP_URL` | the gateway's MCP listener as pods reach it | required for `up` |
| `KIND_NODE` | the node the gateway reaches the sample NodePorts on | `<cluster>-worker` |
| `MCP_AUDIENCE` | the token audience the gateway's MCP listener accepts | `agw-mcp` |

`agents.yaml` carries `GATEWAY_LLM_URL`, `GATEWAY_MCP_URL` and `MCP_AUDIENCE` as placeholders that
`quick.sh` fills in. Do not apply it directly.
