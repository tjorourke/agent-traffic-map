#!/usr/bin/env bash
# Forward only to localhost for this session.
set -euo pipefail
exec kubectl --context "${KUBE_CONTEXT:-$(kubectl config current-context)}" -n agent-flow-ui port-forward svc/agent-flow-ui "${PORT:-}:http"
