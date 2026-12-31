#!/usr/bin/env bash
# Screenshots of the app and both widgets in a running Android emulator.
# Needs the release app installed (android/app/build/outputs/apk/release), which
# carries its own JavaScript, so no Metro. Pins both widgets unless PIN=0.
#   scripts/shots-android.sh <out dir>
set -euo pipefail
out="${1:?usage: shots-android.sh <out dir>}"
ADB="${ANDROID_HOME:?set ANDROID_HOME}/platform-tools/adb"
PKG="${APP_BUNDLE_ID:-app.agenttraffic.mobile}"
mkdir -p "$out"

open() { "$ADB" shell am start -W -a android.intent.action.VIEW -d "'agenttraffic:///$1'" "$PKG" >/dev/null 2>&1; sleep "${2:-2.5}"; }
shot() { "$ADB" exec-out screencap -p > "$out/$1.png"; echo "$1"; }
theme() { "$ADB" shell cmd uimode night "$([ "$1" = dark ] && echo yes || echo no)" >/dev/null; sleep 4; }

tap() { # taps the first on-screen element with this text
  "$ADB" shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
  local b; b=$("$ADB" shell cat /sdcard/ui.xml | tr '>' '>\n' | grep "text=\"$1\"" | head -1 | sed -E 's/.*bounds="\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\]".*/\1 \2 \3 \4/')
  [ -n "$b" ] || return 0
  set -- $b; "$ADB" shell input tap $(( ($1 + $3) / 2 )) $(( ($2 + $4) / 2 ))
}
pin_widgets() {
  for w in TrafficSmall TrafficMedium; do
    open "pin?widget=$w" 6; tap "Add to home screen"; sleep 4
  done
}

"$ADB" shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS
"$ADB" shell settings put global sysui_demo_allowed 1
"$ADB" shell am broadcast -a com.android.systemui.demo -e command enter >/dev/null
"$ADB" shell am broadcast -a com.android.systemui.demo -e command clock -e hhmm 0941 >/dev/null
"$ADB" shell am broadcast -a com.android.systemui.demo -e command notifications -e visible false >/dev/null

app_shots() { # $1 = size tag
  for t in light dark; do
    theme "$t"
    for s in healthy warning incident; do
      open "?state=$s" 3;        shot "app-$1-status-$s-$t"
      open "alerts?state=$s";    shot "app-$1-alerts-$s-$t"
      if [ "$1" = phone ]; then
        id="${s:0:1}1"
        open "alert/$id?state=$s"; shot "app-$1-alert-detail-$s-$t"
      fi
    done
    open "agents?state=incident";  shot "app-$1-agents-$t"
    open "workers?state=incident"; shot "app-$1-workers-$t"
    open "settings?state=warning"; shot "app-$1-settings-$t"
  done
}

# PIN=0 skips pinning when the widgets are already on the Home Screen. ONLY=widgets stops after them.
[ "${PIN:-1}" = 1 ] && pin_widgets
for t in light dark; do
  theme "$t"
  for s in healthy warning incident; do
    open "?state=$s" 4
    "$ADB" shell input keyevent HOME; sleep 3
    shot "widgets-home-$s-$t"
  done
done

[ "${ONLY:-}" = widgets ] && exit 0

app_shots phone

# The example alert, as a heads-up over the Home Screen and in the shade.
theme light
open "notify?state=incident&delay=5" 1
"$ADB" shell input keyevent HOME; sleep 7
shot "notification-headsup-light"
"$ADB" shell cmd statusbar expand-notifications; sleep 2
shot "notification-shade-light"
"$ADB" shell cmd statusbar collapse
"$ADB" shell am force-stop "$PKG"

# About 720dp wide, for an unfolded phone.
"$ADB" shell wm size 1440x1800; "$ADB" shell wm density 320; sleep 6
app_shots wide720
"$ADB" shell wm size reset; "$ADB" shell wm density reset; sleep 6

"$ADB" shell am broadcast -a com.android.systemui.demo -e command exit >/dev/null
