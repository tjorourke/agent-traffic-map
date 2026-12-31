#!/usr/bin/env bash
# Runs a Playwright script in the Playwright Linux image, for WebKit where the host cannot run it.
#   e2e/wk.sh e2e/signin.mjs [args]     (from web/). Environment E2E_* and BASE are passed through.
set -euo pipefail
cd "$(dirname "$0")/.."
v=$(node -p "require('playwright/package.json').version")
envs=(); for n in $(env | grep -Eo '^(E2E_[A-Z_]*|BASE|SHOTS|ENGINE|RENDER_MS|WIDTH|HEIGHT|DPR|ADMIN|MOCK_MODEL_PATTERN)=' | tr -d '='); do envs+=(-e "$n"); done
mkdir -p "${SHOTS:-/tmp/afui-shots}"
exec docker run --rm --ipc=host ${envs[@]+"${envs[@]}"} -v "$PWD":/work -v /tmp:/tmp -v "${SHOTS:-/tmp/afui-shots}:${SHOTS:-/tmp/afui-shots}" -w /work "mcr.microsoft.com/playwright:v$v-noble" node "$@"
