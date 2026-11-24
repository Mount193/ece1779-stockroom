#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
testproj="invchecks$$"
compose=(docker compose -p "$testproj" -f compose.test.yaml)
trap '"${compose[@]}" down --remove-orphans' EXIT
"${compose[@]}" up --build --abort-on-container-exit --exit-code-from checks

