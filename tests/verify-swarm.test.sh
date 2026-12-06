#!/usr/bin/env bash
set -euo pipefail

# Unit tests for scripts/verify-swarm.sh using fake docker and curl commands.
# Run from anywhere: bash tests/verify-swarm.test.sh

repo_root=$(cd "$(dirname "$0")/.." && pwd)
script="$repo_root/scripts/verify-swarm.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"

cat > "$tmp/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [ "${1:-}" = info ]; then
  case "${3:-}" in
    *LocalNodeState*) echo "${MOCK_SWARM_STATE:-active}" ;;
    *ControlAvailable*) echo "${MOCK_CONTROL:-true}" ;;
    *) echo "unexpected docker info format" >&2; exit 1 ;;
  esac
  exit 0
fi
if [ "${1:-}" = service ] && [ "${2:-}" = ls ]; then
  service=${4:-}
  service=${service#name=test_}
  case "$service" in
    api) echo "${MOCK_REPLICAS_API-2/2}" ;;
    db) echo "${MOCK_REPLICAS_DB-1/1}" ;;
    gateway) echo "${MOCK_REPLICAS_GATEWAY-1/1}" ;;
    *) echo "" ;;
  esac
  exit 0
fi
if [ "${1:-}" = service ] && [ "${2:-}" = ps ]; then
  echo 'test_api.1 Running node-1'
  echo 'test_api.2 Running node-2'
  exit 0
fi
echo "unexpected docker arguments: $*" >&2
exit 1
EOF

cat > "$tmp/bin/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [ "${MOCK_CURL_FAIL:-0}" = 1 ]; then
  exit 7
fi
counter=${MOCK_CURL_COUNTER:?}
n=0
[ ! -f "$counter" ] || n=$(cat "$counter")
n=$((n + 1))
printf '%s' "$n" > "$counter"
if [ $((n % 2)) -eq 0 ]; then
  echo '{"instance":"api-b","ok":true}'
else
  echo '{"instance":"api-a","ok":true}'
fi
EOF

cat > "$tmp/bin/sleep" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF

chmod +x "$tmp/bin/docker" "$tmp/bin/curl" "$tmp/bin/sleep"

pass=0
fail=0

run_case() {
  local name=$1
  local expected=$2
  local pattern=$3
  shift 3

  rm -f "$tmp/curl-count" "$tmp/out"
  set +e
  env PATH="$tmp/bin:$PATH" MOCK_CURL_COUNTER="$tmp/curl-count" STACK_NAME=test "$@" \
    bash "$script" >"$tmp/out" 2>&1
  local code=$?
  set -e

  if [ "$code" -eq "$expected" ] && grep -Eq "$pattern" "$tmp/out"; then
    echo "ok - $name"
    pass=$((pass + 1))
  else
    echo "not ok - $name (exit $code, expected $expected)"
    sed 's/^/  /' "$tmp/out"
    fail=$((fail + 1))
  fi
}

run_case 'healthy stack passes' 0 \
  'RESULT: PASS|distinct API instances observed: 2'
run_case 'wrong API replica count fails' 1 \
  'RESULT: FAIL|expected 2/2' MOCK_REPLICAS_API=1/2
run_case 'readiness failure fails' 1 \
  'RESULT: FAIL|did not return a successful response' MOCK_CURL_FAIL=1
run_case 'non-manager fails' 1 \
  'FAIL: run this script on a Swarm manager' MOCK_CONTROL=false
run_case 'missing service fails' 1 \
  'FAIL: service test_api was not found' MOCK_REPLICAS_API=

if PATH="$tmp/bin:$PATH" bash "$script" --help | grep -q 'Usage:'; then
  echo 'ok - help exits successfully'
  pass=$((pass + 1))
else
  echo 'not ok - help exits successfully'
  fail=$((fail + 1))
fi

echo
echo "passed: $pass, failed: $fail"
[ "$fail" -eq 0 ]
