#!/usr/bin/env bash
# Renders the iOS widget views to PNG without a simulator.
#   scripts/render-ios-widgets.sh <out dir>
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:?usage: render-ios-widgets.sh <out dir>}"
mkdir -p "$out" .build
swiftc -O -parse-as-library -o .build/render-widgets \
  targets/widget/TrafficSnapshot.swift targets/widget/TrafficViews.swift scripts/ios-render/main.swift 2>&1 | grep -v warning || true
.build/render-widgets src/shared/samples.json "$out"
