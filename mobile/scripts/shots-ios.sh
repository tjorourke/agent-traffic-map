#!/usr/bin/env bash
# Screenshots of the app in the iOS simulator, running in Expo Go from Metro on
# :8081. Expo Go is used because the widget target needs a full Xcode build;
# the widgets themselves are rendered by scripts/render-ios-widgets.sh.
#   scripts/shots-ios.sh <out dir> <device udid> <size tag>
set -euo pipefail
out="${1:?usage: shots-ios.sh <out dir> <udid> <tag>}"; dev="${2:?udid}"; tag="${3:?tag}"
SIMCTL="${SIMCTL:-xcrun simctl}"
mkdir -p "$out"

open() { $SIMCTL openurl "$dev" "exp://127.0.0.1:8081/--/$1"; sleep "${2:-2.5}"; }
shot() { $SIMCTL io "$dev" screenshot "$out/$1.png" >/dev/null 2>&1; echo "$1"; }

$SIMCTL status_bar "$dev" override --time "9:41" --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3
for t in light dark; do
  $SIMCTL ui "$dev" appearance "$t"; sleep 2
  for s in healthy warning incident; do
    open "?state=$s" 3;       shot "app-$tag-status-$s-$t"
    open "alerts?state=$s";   shot "app-$tag-alerts-$s-$t"
    if [ "$tag" = phone ]; then
      open "alert/${s:0:1}1?state=$s"; shot "app-$tag-alert-detail-$s-$t"
    fi
  done
  open "agents?state=incident";  shot "app-$tag-agents-$t"
  open "workers?state=incident"; shot "app-$tag-workers-$t"
  open "settings?state=warning"; shot "app-$tag-settings-$t"
done
$SIMCTL ui "$dev" appearance light
