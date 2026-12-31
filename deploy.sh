#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
ctx=${KUBE_CONTEXT:-$(kubectl config current-context)}
k=(kubectl --context "$ctx")
image=${IMAGE:-agent-flow-ui:local}
if [[ -z ${IMAGE:-} ]]; then
  cluster=${KIND_CLUSTER:-${ctx#kind-}}
  if [[ -z ${KIND_CLUSTER:-} && $ctx != kind-* ]]; then
    echo "Set IMAGE to a published image or KIND_CLUSTER to a local kind cluster." >&2
    exit 1
  fi
  docker build -t "$image" .
  kind load docker-image --name "$cluster" "$image"
fi
"${k[@]}" apply -f k8s/namespace.yaml -f k8s/rbac.yaml
if [[ -z $("${k[@]}" -n agent-flow-ui get configmap external-gateways --ignore-not-found -o name) ]]; then
  "${k[@]}" create -f k8s/external-gateways.yaml
fi
# The bearer token for GET /api/status: made once and kept across deploys. It goes
# to kubectl on stdin, so it is never printed and never in a command line.
if [[ -z $("${k[@]}" -n agent-flow-ui get secret agent-flow-ui-status-token --ignore-not-found -o name) ]]; then
  python3 -c 'import json, secrets
print(json.dumps({"apiVersion": "v1", "kind": "Secret", "type": "Opaque",
                  "metadata": {"name": "agent-flow-ui-status-token", "namespace": "agent-flow-ui"},
                  "stringData": {"token": secrets.token_hex(32)}}))' | "${k[@]}" create -f - >/dev/null
  echo "Created Secret agent-flow-ui/agent-flow-ui-status-token (see README: Status for a phone)."
fi
# Optional write grants are deliberately explicit.
WRITE_NAMESPACES=${WRITE_NAMESPACES:-}
for ns in ${WRITE_NAMESPACES//,/ }; do
  [[ $ns =~ ^[a-z0-9][-a-z0-9]*$ ]] || exit 2
  sed "s/TARGET_NAMESPACE/$ns/g" k8s/agent-writes.yaml | "${k[@]}" apply -f -
done
# Use JSON quoting for context names. Never dump kubeconfig or Secret data.
python3 - "$ctx" "$image" <<'PYTHON' | "${k[@]}" apply -f -
import json, pathlib, sys
ctx, image = sys.argv[1:]
manifest = pathlib.Path("k8s/app.yaml").read_text()
manifest = manifest.replace("image: agent-flow-ui:local", "image: " + json.dumps(image))
if image != "agent-flow-ui:local":
    manifest = manifest.replace("imagePullPolicy: Never", "imagePullPolicy: IfNotPresent")
print(manifest.replace('agent-flow-ui/context: ""', 'agent-flow-ui/context: ' + json.dumps(ctx)))
PYTHON
"${k[@]}" -n agent-flow-ui rollout restart deployment/agent-flow-ui
"${k[@]}" -n agent-flow-ui rollout status deployment/agent-flow-ui --timeout=120s
