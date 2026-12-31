#!/usr/bin/env bash
# Good and bad sample traffic for the Agent Traffic Map: the agw-antipatterns
# namespace on a kind cluster, plus one marked block in the standalone agentgateway's
# config. Nothing reaches a real model provider and every key in the repo is fake.
# No gateway API key is made or used: the agents call the model with their Agent
# Substrate actor token, and the gateway's agentid plugin (which must already be
# in its config) asks kagent which agent each token belongs to.
#
#   scripts/quick.sh up        create the namespace, the gateway block and the agents
#   scripts/quick.sh test      run the Good vs Bad demo through the app and check the map
#   scripts/quick.sh teardown  remove all of it (namespace, gateway block)
#   scripts/quick.sh harden mcp-antipatterns-open     add tool rules and a rate limit to the open route
#   scripts/quick.sh unharden mcp-antipatterns-open   take them out again
#
# Settings (environment): CTX (kubectl context, default the current one), APP_URL,
# AGW_CONFIG (the standalone gateway's config file), AGW_CONTAINER (its Docker
# container), REGISTRY_ENTRY (its name in the app's registry), GATEWAY_LLM_URL and
# GATEWAY_MCP_URL (the gateway's model and MCP listeners as the cluster reaches
# them), KIND_NODE (the node the gateway reaches the sample's NodePorts on) and
# MCP_AUDIENCE (the audience the gateway's MCP listener accepts). See
# scripts/antipatterns/README.md.
#
# The gateway config is private and is never copied into the repo. Before each
# change it is backed up beside itself, the new file is checked with
# `agentgateway --validate-only`, and only then written in place (it hot reloads).
set -euo pipefail
cd "$(dirname "$0")/antipatterns"

CTX=${CTX:-$(kubectl config current-context)}
NS=agw-antipatterns
APP=${APP_URL:-http://127.0.0.1:8080}
AGW_CONFIG=${AGW_CONFIG:-$HOME/.config/agentgateway/run/container.yaml}
AGW_CONTAINER=${AGW_CONTAINER:?Set AGW_CONTAINER to the standalone agentgateway container}
AGW_DIR=$(dirname "$(dirname "$AGW_CONFIG")")   # mounted in the container as /gateway/.config/agentgateway
REGISTRY_ENTRY=${REGISTRY_ENTRY:?Set REGISTRY_ENTRY to the gateway's name in the app registry}
GATEWAY_LLM_URL=${GATEWAY_LLM_URL:-https://gateway.example.internal:8443/v1}
GATEWAY_MCP_URL=${GATEWAY_MCP_URL:-http://gateway.example.internal:8080}
export KIND_NODE=${KIND_NODE:-${CTX#kind-}-worker}
export MCP_AUDIENCE=${MCP_AUDIENCE:-agw-mcp}
K=(kubectl --context "$CTX")

say() { printf '%s  %s\n' "$(date +%H:%M:%S)" "$*"; }

# wait_for <seconds> <what> <command...>: retries until the command succeeds, printing progress.
wait_for() {
  local limit=$1 what=$2 start=$SECONDS; shift 2
  until "$@" >/dev/null 2>&1; do
    if (( SECONDS - start >= limit )); then say "gave up waiting for $what after ${limit}s"; return 1; fi
    say "waiting for $what ($(( SECONDS - start ))s of ${limit}s)"; sleep 5
  done
  say "$what: ready after $(( SECONDS - start ))s"
}

# write_gateway <candidate>: validate, back up, write in place. Prints the rollback.
write_gateway() {
  local candidate=$1 backup
  if ! docker exec "$AGW_CONTAINER" /app/agentgateway --validate-only -f "/gateway/.config/agentgateway/run/$(basename "$candidate")" >/tmp/agw-antipatterns-validate.log 2>&1; then
    say "the new gateway config did not validate; the live config is unchanged (see /tmp/agw-antipatterns-validate.log)"
    rm -f "$candidate"; return 1
  fi
  backup="$AGW_CONFIG.bak-before-agw-antipatterns-$(date +%Y%m%d-%H%M%S)"
  cp -p "$AGW_CONFIG" "$backup"
  cat "$candidate" > "$AGW_CONFIG"   # in place, so the running gateway sees the change
  rm -f "$candidate"
  say "gateway config written. Roll back with:"
  echo "    cat '$backup' > '$AGW_CONFIG'"
}

# An earlier version of this sample gave the namespace two gateway API keys and
# listed their names in the app's registry. This takes those names and Secrets away
# where they are still found; it adds nothing.
drop_old_keys() {
  local cm new
  "${K[@]}" -n $NS delete secret agw-antipatterns-key agw-antipatterns-limited-key --ignore-not-found >/dev/null 2>&1 || true
  cm=$("${K[@]}" -n agent-flow-ui get configmap external-gateways -o json 2>/dev/null) || return 0
  jq -e --arg n "$REGISTRY_ENTRY" '.data["gateways.json"] | fromjson | any(.[]; .name == $n and ((.keys // []) | any(startswith("agw-antipatterns"))))' <<<"$cm" >/dev/null || return 0
  new=$(jq -r --arg n "$REGISTRY_ENTRY" '
    .data["gateways.json"] | fromjson
    | map(if .name == $n then .keys = ((.keys // []) - ["agw-antipatterns", "agw-antipatterns-limited"]) else . end)
    | tojson' <<<"$cm" | jq --indent 2 .)
  "${K[@]}" -n agent-flow-ui create configmap external-gateways --from-literal=gateways.json="$new" --dry-run=client -o yaml | "${K[@]}" apply -f - >/dev/null
  say "registry: the old key names of the sample namespace removed from $REGISTRY_ENTRY"
}

# Agent Substrate adds a ModelConfig's key at atenet-egress (here only the fake
# provider key of the bypass sample), and its credential provider only resolves
# Secrets for the namespaces listed in one ConfigMap. This
# adds or removes the entry for the sample namespace (its own Secrets only), keeps a
# copy of the ConfigMap as it was, and restarts the provider, which reads the policy
# only when it starts. The ConfigMap belongs to the substrate Helm release, so a
# Helm upgrade of substrate puts it back and `up` has to be run again.
provider_policy() { # add | remove
  local cm=k8s-credential-provider-namespace-policy have want backup
  have=$("${K[@]}" -n ate-system get configmap $cm -o json) || { say "no $cm ConfigMap; skipped"; return 0; }
  want=$(jq -r '.data["namespace-policy.yaml"]' <<<"$have" | python3 -I -c '
import json, sys
mode, ns = sys.argv[1], sys.argv[2]
text = sys.stdin.read().strip()
if not text.startswith("policies:"):
    sys.exit("unexpected namespace-policy.yaml; not changing it")
rows = [r for r in json.loads(text[len("policies:"):]) if r.get("atespace") != ns]
if mode == "add":
    rows.append({"allowedNamespaces": [ns], "atespace": ns})
print("policies: " + json.dumps(rows, separators=(",", ":")))' "$1" $NS)
  if [ "$want" = "$(jq -r '.data["namespace-policy.yaml"]' <<<"$have")" ]; then say "credential provider policy: nothing to change"; return 0; fi
  mkdir -p "$AGW_DIR/backups"; backup="$AGW_DIR/backups/$cm.$(date +%Y%m%d-%H%M%S).json"
  jq '{apiVersion, kind, metadata: {name: .metadata.name, namespace: .metadata.namespace, labels: .metadata.labels, annotations: .metadata.annotations}, data}' <<<"$have" > "$backup"
  "${K[@]}" -n ate-system patch configmap $cm --type merge -p "$(jq -n --arg v "$want" '{data: {"namespace-policy.yaml": $v}}')" >/dev/null
  say "credential provider policy: $NS ${1}ed. The ConfigMap as it was: $backup"
  echo "    roll back with: kubectl --context $CTX apply -f '$backup' && kubectl --context $CTX -n ate-system rollout restart deploy/k8s-credential-provider"
  # The provider reads the policy when it starts (seen on 30 December 2026: twelve
  # minutes after the change it still refused the new namespace).
  "${K[@]}" -n ate-system rollout restart deploy/k8s-credential-provider >/dev/null
  "${K[@]}" -n ate-system rollout status deploy/k8s-credential-provider --timeout=120s | tail -1
}

# The app only runs Good vs Bad for a sample it has been told about: the namespace
# and the steps go into its optional settings ConfigMap, other keys are left alone.
app_settings() { # add | remove
  local patch
  if [ "$1" = add ]; then
    patch=$(jq -n --arg ns "$NS" --arg steps "$(jq -c . steps.json)" '{data: {DEMO_NAMESPACE: $ns, DEMO_STEPS: $steps}}')
    "${K[@]}" -n agent-flow-ui get configmap agent-flow-ui-settings >/dev/null 2>&1 || "${K[@]}" -n agent-flow-ui create configmap agent-flow-ui-settings >/dev/null
  else
    "${K[@]}" -n agent-flow-ui get configmap agent-flow-ui-settings >/dev/null 2>&1 || return 0
    patch='{"data": {"DEMO_NAMESPACE": null, "DEMO_STEPS": null}}'
  fi
  "${K[@]}" -n agent-flow-ui patch configmap agent-flow-ui-settings --type merge -p "$patch" >/dev/null
  "${K[@]}" -n agent-flow-ui rollout restart deployment/agent-flow-ui >/dev/null 2>&1 || true
  say "app settings: Good vs Bad sample ${1}ed (agent-flow-ui-settings)"
}

up() {
  say "namespace and mock upstreams"
  "${K[@]}" apply -f base.yaml >/dev/null
  "${K[@]}" -n $NS create configmap mock-upstreams --from-file=mock.py --dry-run=client -o yaml | "${K[@]}" apply -f - >/dev/null
  docker image inspect python:3.12-slim >/dev/null 2>&1 || docker pull -q python:3.12-slim
  kind load docker-image --name "${CTX#kind-}" python:3.12-slim >/dev/null 2>&1 || say "could not load python:3.12-slim into kind; the nodes will pull it"
  "${K[@]}" -n $NS rollout restart deploy/mock-llm deploy/tools-mcp deploy/open-mcp deploy/leaky-mcp >/dev/null
  for d in mock-llm tools-mcp open-mcp leaky-mcp egress-probe; do "${K[@]}" -n $NS rollout status deploy/$d --timeout=180s | tail -1; done

  # The sample agents authenticate with their actor token, so the gateway has to be
  # able to resolve one to its agent.
  if ! grep -Eq '^[[:space:]]*- name: agentid[[:space:]]*$' "$AGW_CONFIG"; then
    say "the gateway config has no agentid plugin under llm.policies.plugins; add it first (the agents hold no gateway key)"
    return 1
  fi

  mkdir -p "$AGW_DIR/antipatterns" && chmod 700 "$AGW_DIR/antipatterns"
  printf 'FAKE-upstream-token-not-a-real-credential' > "$AGW_DIR/antipatterns/upstream.token"
  # Built from the live file with any earlier block taken out, so a changed block is replaced.
  local candidate="$AGW_CONFIG.candidate-agw-antipatterns" clean="$AGW_CONFIG.clean-agw-antipatterns"
  python3 -I patch-gateway.py remove "$AGW_CONFIG" "$clean"
  python3 -I patch-gateway.py add "$clean" "$candidate"; rm -f "$clean"
  if cmp -s "$candidate" "$AGW_CONFIG"; then
    rm -f "$candidate"; say "gateway config already carries the agw-antipatterns block"
  else
    write_gateway "$candidate"
  fi
  drop_old_keys
  provider_policy add

  say "model configs, MCP servers and agents"
  [[ $GATEWAY_LLM_URL != *example.internal* && $GATEWAY_MCP_URL != *example.internal* ]] || { say "set GATEWAY_LLM_URL and GATEWAY_MCP_URL to the gateway listeners the cluster can reach"; return 1; }
  sed -e "s|GATEWAY_LLM_URL|${GATEWAY_LLM_URL%/}|g" -e "s|GATEWAY_MCP_URL|${GATEWAY_MCP_URL%/}|g" -e "s|MCP_AUDIENCE|$MCP_AUDIENCE|g" agents.yaml | "${K[@]}" apply -f - >/dev/null
  wait_for 300 "worker pool" bash -c "[ \"\$(${K[*]} -n $NS get workerpool kagent-default -o jsonpath='{.status.readyReplicas}')\" = 1 ] || ${K[*]} -n $NS get pods -l ate.dev/worker-pool=kagent-default -o jsonpath='{.items[0].status.containerStatuses[0].ready}' | grep -q true"
  local start=$SECONDS ready total
  while :; do
    total=$("${K[@]}" -n $NS get agents.api.kagent.dev --no-headers 2>/dev/null | wc -l | tr -d ' ')
    ready=$("${K[@]}" -n $NS get agents.api.kagent.dev -o json | jq '[.items[] | select(any(.status.conditions[]?; .type == "Ready" and .status == "True"))] | length')
    say "agents ready: $ready of $total"
    [ "$ready" = "$total" ] && break
    if (( SECONDS - start > 900 )); then say "not every agent became ready in 15 minutes:"; "${K[@]}" -n $NS get agents.api.kagent.dev; return 1; fi
    sleep 15
  done
  app_settings add
  say "up. Generate traffic with: scripts/quick.sh test   (or Run demo, Good vs Bad, in the app)"
}

teardown() {
  if grep -q "BEGIN agw-antipatterns-" "$AGW_CONFIG"; then
    local candidate="$AGW_CONFIG.candidate-agw-antipatterns"
    python3 -I patch-gateway.py remove "$AGW_CONFIG" "$candidate"
    write_gateway "$candidate"
  else
    say "gateway config has no agw-antipatterns block"
  fi
  rm -rf "$AGW_DIR/antipatterns"
  drop_old_keys
  provider_policy remove
  app_settings remove
  if "${K[@]}" get namespace $NS >/dev/null 2>&1; then
    # Agents first, so their sandboxes and snapshots are released before the pool goes.
    "${K[@]}" -n $NS delete agents.api.kagent.dev --all --timeout=120s >/dev/null 2>&1 || true
    "${K[@]}" delete namespace $NS --wait=false >/dev/null
    wait_for 300 "namespace $NS to go" bash -c "! ${K[*]} get namespace $NS"
  else
    say "namespace $NS is already gone"
  fi
  say "teardown done"
}

# test: one Good vs Bad run through the app's own demo endpoint (the server holds the
# sign-in), then the map is read back and every check is looked for.
test_run() {
  local run state
  say "starting a Good vs Bad run at $APP"
  curl -fsS -X POST -H 'Content-Type: application/json' -d '{"mode":"goodbad"}' "$APP/api/factory/demo" >/dev/null || { say "the app refused to start a run (one may be going already)"; }
  local start=$SECONDS
  while :; do
    run=$(curl -fsS "$APP/api/factory/demo")
    state=$(jq -r '[.steps[] | select(.state == "ok" or .state == "failed")] | length' <<<"$run")
    say "steps finished: $state of $(jq '.steps | length' <<<"$run")"
    [ "$(jq -r .running <<<"$run")" = false ] && break
    if (( SECONDS - start > 600 )); then say "the run did not finish in 10 minutes"; break; fi
    sleep 10
  done
  jq -r '.steps[] | "  \(.state | ascii_upcase)\t\(.expect)\tHTTP \(.status // "-")\t\(.name)\(if .note and .note != "" then "  [" + .note + "]" else "" end)"' <<<"$run"
  [ "$(jq -r '.error // ""' <<<"$run")" = "" ] || say "run error: $(jq -r .error <<<"$run")"

  local left
  for left in 45 30 15; do say "waiting for the records to reach the app (${left}s left)"; sleep 15; done
  local v fail=0
  v=$(curl -fsS "$APP/api/v5?range=1h")
  check() { # check <what> <jq filter that must be true>
    if [ "$(jq -r "$2" <<<"$v")" = true ]; then say "PASS  $1"; else say "FAIL  $1"; fail=1; fi
  }
  check "bypass line: bypass-bad reached a model or MCP server directly" '[.routes[] | select(.agent == "bypass-bad" and .bypass)] | length > 0'
  check "bypass: bypass-bad is the only agent drawn round the gateway" '[.routes[] | select(.bypass) | .agent] | unique == ["bypass-bad"]'
  check "identity: the gateway resolved limit-good as agw-antipatterns/limit-good" '[.agents[] | select(.id == "limit-good" and .identity.subject == "agw-antipatterns/limit-good" and .identity.source == "agentid")] | length > 0'
  check "identity: limit-bad has a rate limit and a budget of its own" '[.agents[] | select(.id == "limit-bad") | .identity.limits[] | select(.scope == "agent") | .kind] | unique == ["budget", "rateLimit"]'
  check "identity: no agent of the namespace holds a gateway key" '[.advisories[] | select(.title == "Shared gateway key" and (.who | test("-(good|bad)$")))] | length == 0'
  check "bypass-good went through the gateway" '[.routes[] | select(.agent == "bypass-good" and (.via | length > 0) and (.bypass | not))] | length > 0'
  check "detector: secret-bad holds a provider key in its environment" '[.advisories[] | select(.who == "secret-bad" and .title == "Holds a key in its environment" and (.before | test("UPSTREAM_PROVIDER_API_KEY")))] | length > 0'
  check "detector: upstream secret held by MCP server pods names leaky-mcp" '[.advisories[] | select((.title | test("upstream secrets? held by MCP server pods")) and (.before | test("leaky-mcp")))] | length > 0'
  check "429: limit-bad stopped by localRateLimit" '[.routes[] | select(.agent == "limit-bad" and .denied.policy == "localRateLimit")] | length > 0'
  check "429: limit-bad stopped by enterpriseBudget" '[.routes[] | select(.agent == "limit-bad" and .denied.policy == "enterpriseBudget")] | length > 0'
  check "detector: limit-bad stopped by a limit" '[.advisories[] | select(.who == "limit-bad" and (.title | test("stopped by a limit")))] | length > 0'
  check "detector: an MCP route with no tool rules names antipatterns-open" '[.advisories[] | select((.title | test("with no tool rules")) and (.before | test("antipatterns-open")))] | length > 0'
  check "egress: egress-bad blocked by atenet-egress" '[.routes[] | select(.agent == "egress-bad" and .kind == "egress" and .denied.at == "egress")] | length > 0'
  if curl -fsS "$APP/api/egress?range=1h&namespace=$NS" | jq -e '[.namespaces[].destinations[] | select(.host == "egress-probe.agw-antipatterns.svc.cluster.local" and .allowed > 0 and (.agents | index("egress-good")))] | length > 0' >/dev/null; then
    say "PASS  approved internal egress"
  else
    say "FAIL  approved internal egress"
    fail=1
  fi
  check "guardrail: guard-bad denied by promptGuard" '[.routes[] | select(.agent == "guard-bad" and .denied.policy == "promptGuard")] | length > 0'
  check "guard-good passed" '[.routes[] | select(.agent == "guard-good" and .kind == "llm" and (.denied | not))] | length > 0'
  return $fail
}

# harden / unharden <route>: the fix the app's "Fix it" panel proposes for the open MCP
# route, as one marked block in that route's policies (tool rules and a rate limit).
# unharden takes the block out again, so the sample stays bad. `up` also resets it.
harden() { # harden|unharden <route>
  local mode=$1 route=${2:-mcp-antipatterns-open} candidate="$AGW_CONFIG.candidate-agw-antipatterns"
  [ "$route" = mcp-antipatterns-open ] || { say "only mcp-antipatterns-open can be hardened by this script"; return 2; }
  python3 -I patch-gateway.py "$mode" "$AGW_CONFIG" "$candidate"
  if cmp -s "$candidate" "$AGW_CONFIG"; then rm -f "$candidate"; say "nothing to change: $route is already ${mode}ed"; return 0; fi
  write_gateway "$candidate"
  say "$route ${mode}ed. In the app: Fix it, Check again."
}

case "${1:-}" in
  up) up ;;
  teardown) teardown ;;
  test) test_run ;;
  harden|unharden) harden "$1" "${2:-}" ;;
  *) echo "usage: $0 up|teardown|test|harden <route>|unharden <route>" >&2; exit 2 ;;
esac
