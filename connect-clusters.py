#!/usr/bin/env python3
# Read kagent agents and actor JWT issuers from additional clusters.
#   KUBE_CONTEXT=first ./connect-clusters.sh second [third=https://api.example:6443 ...]
#   KUBE_CONTEXT=first ./connect-clusters.sh --remove
# The list replaces the previously connected additional clusters.
# Credentials stay on stdin and are never printed.
import base64, json, os, pathlib, subprocess, sys, time

os.chdir(pathlib.Path(__file__).resolve().parent)

def run(args, data=None):
    p = subprocess.run(args, input=None if data is None else json.dumps(data) if not isinstance(data, str) else data,
                       text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if p.returncode:
        # Do not echo stdin or stdout: either may contain credentials.
        sys.exit("Command failed: " + " ".join(args[:6]) + "\n" + p.stderr.strip()[:1000])
    return p.stdout

ctx = os.environ.get("KUBE_CONTEXT") or run(["kubectl", "config", "current-context"]).strip()
substrate_ns = os.environ.get("SUBSTRATE_NAMESPACE", "ate-system")
kagent_ns = os.environ.get("KAGENT_NAMESPACE", "kagent")

def k(context, *args, data=None):
    return run(["kubectl", "--context", context, *args], data)

def apply(context, obj):
    k(context, "apply", "--server-side", "-f", "-", data=obj)

def issuer_roles(context, sa):
    for ns, config in [(substrate_ns, "ate-api-server-envvars"), (kagent_ns, "kagent-controller")]:
        apply(context, {"apiVersion": "rbac.authorization.k8s.io/v1", "kind": "Role",
            "metadata": {"name": "agent-flow-ui-issuer", "namespace": ns},
            "rules": [{"apiGroups": [""], "resources": ["configmaps"], "resourceNames": [config], "verbs": ["get"]}]})
        apply(context, {"apiVersion": "rbac.authorization.k8s.io/v1", "kind": "RoleBinding",
            "metadata": {"name": "agent-flow-ui-issuer", "namespace": ns},
            "roleRef": {"apiGroup": "rbac.authorization.k8s.io", "kind": "Role", "name": "agent-flow-ui-issuer"},
            "subjects": [{"kind": "ServiceAccount", "name": sa, "namespace": "agent-flow-ui"}]})

def restart():
    k(ctx, "-n", "agent-flow-ui", "rollout", "restart", "deployment/agent-flow-ui")
    k(ctx, "-n", "agent-flow-ui", "rollout", "status", "deployment/agent-flow-ui", "--timeout=120s")

if len(sys.argv) < 2:
    sys.exit("Usage: connect-clusters.sh <context>[=<API server>] ... | --remove")
if sys.argv[1:] == ["--remove"]:
    k(ctx, "-n", "agent-flow-ui", "delete", "secret", "agent-flow-ui-clusters", "--ignore-not-found")
    restart()
    print("Disconnected additional clusters. Remote read-only grants remain until removed there.")
    sys.exit(0)

cfg = {"apiVersion": "v1", "kind": "Config", "clusters": [], "contexts": [], "users": []}
for arg in sys.argv[1:]:
    remote, _, server = arg.partition("=")
    if not remote or remote == ctx:
        sys.exit("Supply another cluster's context: " + arg)
    if any(c["name"] == remote for c in cfg["contexts"]):
        sys.exit("Duplicate context: " + remote)
    if not server and remote.startswith("kind-"):
        node = remote[5:] + "-control-plane"
        ip = run(["docker", "inspect", "-f", '{{(index .NetworkSettings.Networks "kind").IPAddress}}', node]).strip()
        if not ip:
            sys.exit("Cannot find the kind control plane; supply " + remote + "=https://<API server>")
        server = "https://" + ip + ":6443"
    if server and not server.startswith("https://"):
        sys.exit("API server must be an HTTPS URL")
    source = json.loads(k(remote, "config", "view", "--minify", "--flatten", "--raw", "-o", "json"))
    c = source["clusters"][0]["cluster"]
    if c.get("insecure-skip-tls-verify"):
        sys.exit("Refusing a cluster connection that skips TLS verification")
    k(remote, "apply", "-f", "k8s/namespace.yaml", "-f", "k8s/remote-clusters.yaml")
    issuer_roles(remote, "agent-flow-ui-reader")
    token_secret = "agent-flow-ui-reader-token"
    apply(remote, {"apiVersion": "v1", "kind": "Secret", "type": "kubernetes.io/service-account-token",
        "metadata": {"name": token_secret, "namespace": "agent-flow-ui",
                     "annotations": {"kubernetes.io/service-account.name": "agent-flow-ui-reader"}}})
    data = {}
    for _ in range(30):
        data = json.loads(k(remote, "-n", "agent-flow-ui", "get", "secret", token_secret, "-o", "json")).get("data", {})
        if data.get("token"):
            break
        time.sleep(1)
    if not data.get("token"):
        sys.exit("Timed out waiting for the read-only token in " + remote)
    ca = data.get("ca.crt") or c.get("certificate-authority-data")
    if not ca:
        sys.exit("No CA certificate for " + remote)
    cluster = {"server": server or c["server"], "certificate-authority-data": ca}
    if c.get("tls-server-name") and not server:
        cluster["tls-server-name"] = c["tls-server-name"]
    cfg["clusters"].append({"name": remote, "cluster": cluster})
    cfg["users"].append({"name": remote, "user": {"token": base64.b64decode(data["token"]).decode()}})
    cfg["contexts"].append({"name": remote, "context": {"cluster": remote, "user": remote}})

cfg["current-context"] = cfg["contexts"][0]["name"]
k(ctx, "apply", "-f", "k8s/namespace.yaml", "-f", "k8s/rbac.yaml")
issuer_roles(ctx, "agent-flow-ui")
apply(ctx, {"apiVersion": "v1", "kind": "Secret", "type": "Opaque",
    "metadata": {"name": "agent-flow-ui-clusters", "namespace": "agent-flow-ui"},
    "stringData": {"config": json.dumps(cfg)}})
patch = {"spec": {"template": {"spec": {
    "volumes": [{"name": "additional-clusters", "secret": {"secretName": "agent-flow-ui-clusters", "optional": True, "defaultMode": 288}}],
    "containers": [{"name": "app",
        "env": [{"name": "SUBSTRATE_NAMESPACE", "value": substrate_ns}, {"name": "KAGENT_NAMESPACE", "value": kagent_ns}],
        "volumeMounts": [{"name": "additional-clusters", "mountPath": "/etc/agent-flow-ui-clusters", "readOnly": True}]}]
}}}}
k(ctx, "-n", "agent-flow-ui", "patch", "deployment", "agent-flow-ui", "--type", "strategic", "--patch-file", "/dev/stdin", data=patch)
restart()
print("Connected " + str(len(cfg["contexts"])) + " additional cluster(s), read-only.")
