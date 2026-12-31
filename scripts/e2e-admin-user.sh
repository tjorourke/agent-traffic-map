#!/usr/bin/env bash
# A temporary Keycloak user with the app's admin role, for web/e2e/signin.mjs.
#   scripts/e2e-admin-user.sh create <env-file>   writes E2E_ADMIN_USER and E2E_ADMIN_PASSWORD (mode 600)
#   scripts/e2e-admin-user.sh delete <env-file>   removes the user and the file
# Nothing secret is printed. Keycloak is reached with kcadm inside its own pod.
# Settings (all optional): KUBE_CONTEXT, KC_NAMESPACE, KC_POD, KC_REALM, KC_CLIENT, KC_ROLE.
set -euo pipefail
cmd=${1:?create or delete}
file=${2:?env file}
ctx=${KUBE_CONTEXT:-$(kubectl config current-context)}
ns=${KC_NAMESPACE:-keycloak}
pod=${KC_POD:-keycloak-0}
app=(kubectl --context "$ctx" -n agent-flow-ui)
val() { "${app[@]}" get secret agent-flow-ui-auth -o "jsonpath={.data.$1}" | base64 -d; }
issuer=$(val AUTH_ISSUER)
realm=${KC_REALM:-${issuer##*/realms/}}
client=${KC_CLIENT:-$(val AUTH_CLIENT_ID)}
role=${KC_ROLE:-$(val AUTH_ADMIN_ROLE)}
role=${role:-agent-flow-ui-admin}
kc() { kubectl --context "$ctx" -n "$ns" exec -i "$pod" -- sh -c "$1"; }
login='K=/opt/keycloak/bin/kcadm.sh; C=/tmp/e2e-kc.cfg; $K config credentials --server "http://localhost:8080${KC_HTTP_RELATIVE_PATH%/}" --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" --config $C >/dev/null 2>&1'
case $cmd in
create)
  user="e2e-admin-$(openssl rand -hex 4)"
  pass=$(openssl rand -base64 24 | tr -d '/+=')
  umask 077
  printf 'E2E_ADMIN_USER=%s\nE2E_ADMIN_PASSWORD=%s\n' "$user" "$pass" >"$file"
  # The password goes in on stdin, so it is in no command line.
  printf '%s' "$pass" | kc "$login"'; read -r P; $K create users -r '"$realm"' -s username='"$user"' -s enabled=true -s emailVerified=true -s email='"$user"'@example.invalid -s firstName=E2E -s lastName=Admin --config $C >/dev/null 2>&1 && $K set-password -r '"$realm"' --username '"$user"' --new-password "$P" --config $C >/dev/null 2>&1 && $K add-roles -r '"$realm"' --uusername '"$user"' --cclientid '"$client"' --rolename '"$role"' --config $C >/dev/null 2>&1; rc=$?; rm -f $C; exit $rc'
  echo "created $user in realm $realm with $client/$role"
  ;;
delete)
  user=$(sed -n 's/^E2E_ADMIN_USER=//p' "$file")
  [[ $user == e2e-admin-* ]] || { echo "refusing: $file does not name an e2e-admin user" >&2; exit 2; }
  kc "$login"'; id=$($K get users -r '"$realm"' -q username='"$user"' -q exact=true --fields id --format csv --noquotes --config $C); [ -n "$id" ] && $K delete users/$id -r '"$realm"' --config $C; rc=$?; rm -f $C; exit $rc'
  rm -f "$file"
  echo "deleted $user"
  ;;
*) echo "create or delete" >&2; exit 2 ;;
esac
