#!/usr/bin/env bash
# Supply a protected env file. Values stay out of the command line and output.
set -euo pipefail
ctx=${KUBE_CONTEXT:-$(kubectl config current-context)}
k=(kubectl --context "$ctx" -n agent-flow-ui)
: "${1:?Supply a private env file}"
"${k[@]}" create secret generic agent-flow-ui-clickhouse --from-env-file="$1" --dry-run=client -o yaml |
  "${k[@]}" apply --server-side -f - >/dev/null
"${k[@]}" rollout restart deployment/agent-flow-ui
