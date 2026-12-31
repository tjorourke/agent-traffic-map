#!/usr/bin/env bash
# Point the app's Run demo (five steps) and Ask a question at a mock analyst for a test
# run, then put the app's own analyst back. Nothing here reaches a real model.
#   mock-analyst.sh on    install mock-analyst, remember ANALYST_PATH, point the app at the mock
#   mock-analyst.sh off   restore ANALYST_PATH and remove mock-analyst
set -euo pipefail
cd "$(dirname "$0")"
CTX=${KUBE_CONTEXT:-$(kubectl config current-context)}
K=(kubectl --context "$CTX")
NS=agw-antipatterns APP=agent-flow-ui CM=agent-flow-ui-settings NOTE=agent-flow-ui/analyst-path-before
say() { echo "== $*"; }
restart() {
  "${K[@]}" -n $APP rollout restart deployment/agent-flow-ui >/dev/null
  "${K[@]}" -n $APP rollout status deployment/agent-flow-ui --timeout=180s | tail -1
}
case ${1:-} in
on)
  # The mock has to know the reply directive before the agent is asked anything.
  if ! "${K[@]}" -n $NS get configmap mock-upstreams -o jsonpath='{.data.mock\.py}' | grep -q 'mock:reply'; then
    "${K[@]}" -n $NS create configmap mock-upstreams --from-file=mock.py --dry-run=client -o yaml | "${K[@]}" apply -f - >/dev/null
    "${K[@]}" -n $NS rollout restart deploy/mock-llm >/dev/null
    "${K[@]}" -n $NS rollout status deploy/mock-llm --timeout=180s | tail -1
  fi
  "${K[@]}" apply -f mock-analyst.yaml >/dev/null
  "${K[@]}" -n $NS wait agents.api.kagent.dev/mock-analyst --for=condition=Ready --timeout=600s
  if [ -z "$("${K[@]}" -n $APP get configmap $CM -o jsonpath="{.metadata.annotations.agent-flow-ui/analyst-path-before}")" ]; then
    before=$("${K[@]}" -n $APP get configmap $CM -o jsonpath='{.data.ANALYST_PATH}')
    "${K[@]}" -n $APP annotate configmap $CM "$NOTE=${before:-none}" >/dev/null
  fi
  "${K[@]}" -n $APP patch configmap $CM --type merge -p "{\"data\": {\"ANALYST_PATH\": \"/agents/$NS/mock-analyst/\"}}" >/dev/null
  restart
  say "the app's analyst is $NS/mock-analyst (mock model). Run 'mock-analyst.sh off' when the tests are done."
  ;;
off)
  before=$("${K[@]}" -n $APP get configmap $CM -o jsonpath="{.metadata.annotations.agent-flow-ui/analyst-path-before}")
  if [ -n "$before" ]; then
    if [ "$before" = none ]; then patch='{"data": {"ANALYST_PATH": null}}'; else patch="{\"data\": {\"ANALYST_PATH\": \"$before\"}}"; fi
    "${K[@]}" -n $APP patch configmap $CM --type merge -p "$patch" >/dev/null
    "${K[@]}" -n $APP annotate configmap $CM "$NOTE-" >/dev/null
    restart
    say "the app's analyst is back to ${before}"
  else
    say "no remembered analyst: ANALYST_PATH left as it is"
  fi
  "${K[@]}" delete -f mock-analyst.yaml --ignore-not-found >/dev/null
  ;;
*) echo "usage: $0 on|off" >&2; exit 2 ;;
esac
