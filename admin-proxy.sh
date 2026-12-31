#!/usr/bin/env bash
# Read-only proxy for an explicitly configured standalone gateway.
set -euo pipefail
cd "$(dirname "$0")"
CTX=${KUBE_CONTEXT:-$(kubectl config current-context)} NS=agent-flow-ui SECRET=${ADMIN_SECRET:-gateway-admin}
: "${NET:?Set the Docker network}" "${PORT:?Set the local port}" "${UPSTREAM_ADMIN:?Set the upstream admin URL}"
if ! kubectl --context "$CTX" -n $NS get secret "$SECRET" >/dev/null 2>&1; then
  openssl rand -hex 32 | tr -d '\n' |
    kubectl --context "$CTX" -n $NS create secret generic "$SECRET" --from-file=token=/dev/stdin >/dev/null
fi
sha=$(kubectl --context "$CTX" -n $NS get secret "$SECRET" -o jsonpath='{.data.token}' | base64 -d | shasum -a 256 | cut -d' ' -f1)
docker rm -f agw-admin-readonly >/dev/null 2>&1 || true
docker run -d --name agw-admin-readonly --restart unless-stopped --network "$NET" -e UPSTREAM_ADMIN -e UPSTREAM_STATS \
  -p 127.0.0.1:$PORT:8080 --read-only --cap-drop ALL --security-opt no-new-privileges --memory 64m \
  -e TOKEN_SHA256="$sha" agent-flow-ui:local admin-proxy >/dev/null
