#!/usr/bin/env bash
set -euo pipefail

# Read-only checks for an already deployed Stockroom Swarm stack.
# Run this on a Swarm manager. It does not deploy, restart or modify anything.

stack=${STACK_NAME:-inventory}
base_url=${BASE_URL:-http://localhost:${SWARM_PORT:-8081}}
expect_api=${EXPECT_API_REPLICAS:-2}
expect_db=${EXPECT_DB_REPLICAS:-1}
expect_gateway=${EXPECT_GATEWAY_REPLICAS:-1}

usage() {
  cat <<'EOF'
Usage: bash scripts/verify-swarm.sh

Environment overrides:
  STACK_NAME            Swarm stack name (default: inventory)
  BASE_URL              Gateway base URL (default: http://localhost:8081)
  SWARM_PORT            Used to build BASE_URL when BASE_URL is unset
  EXPECT_API_REPLICAS   Expected API replicas (default: 2)
  EXPECT_DB_REPLICAS    Expected database replicas (default: 1)
  EXPECT_GATEWAY_REPLICAS  Expected gateway replicas (default: 1)

The script checks the manager state, service replica counts and readiness
endpoint, then prints the current API tasks. It exits non-zero on failure.
EOF
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  "") ;;
  *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
esac

command -v docker >/dev/null 2>&1 || { echo 'docker was not found' >&2; exit 1; }
command -v curl >/dev/null 2>&1 || { echo 'curl was not found' >&2; exit 1; }

state=$(docker info --format '{{.Swarm.LocalNodeState}}')
control=$(docker info --format '{{.Swarm.ControlAvailable}}')
[ "$state" = active ] || { echo "FAIL: Swarm state is '$state', expected 'active'" >&2; exit 1; }
[ "$control" = true ] || { echo 'FAIL: run this script on a Swarm manager' >&2; exit 1; }

fail=0

check_service() {
  local service=$1
  local expected=$2
  local replicas
  replicas=$(docker service ls --filter "name=${stack}_${service}" --format '{{.Replicas}}')
  if [ -z "$replicas" ]; then
    echo "FAIL: service ${stack}_${service} was not found"
    fail=1
  elif [ "$replicas" != "${expected}/${expected}" ]; then
    echo "FAIL: ${stack}_${service} is ${replicas}, expected ${expected}/${expected}"
    fail=1
  else
    echo "OK:   ${stack}_${service} is ${replicas}"
  fi
}

echo "Swarm manager: active"
echo "Stack:         ${stack}"
echo "Gateway:       ${base_url}"
echo
check_service api "$expect_api"
check_service db "$expect_db"
check_service gateway "$expect_gateway"

echo
body=""
for attempt in 1 2 3 4 5; do
  if body=$(curl -fsS --max-time 5 "${base_url}/health/ready" 2>/dev/null); then
    break
  fi
  body=""
  [ "$attempt" -eq 5 ] || sleep 2
done

if [ -z "$body" ]; then
  echo "FAIL: ${base_url}/health/ready did not return a successful response"
  fail=1
else
  echo "OK:   readiness ${body}"
fi

# Sample the gateway several times. A multi-replica deployment should normally
# expose more than one instance ID; this is reported but does not fail the check
# because a proxy may reuse an upstream connection.
instances=""
for _ in 1 2 3 4 5 6; do
  sample=$(curl -fsS --max-time 5 "${base_url}/health/ready" 2>/dev/null || true)
  instance=$(printf '%s' "$sample" | sed -n 's/.*"instance":"\([^"]*\)".*/\1/p')
  [ -z "$instance" ] || instances="${instances}${instance}"$'\n'
done
if [ -n "$instances" ]; then
  unique=$(printf '%s' "$instances" | sed '/^$/d' | sort -u | wc -l | tr -d ' ')
  echo "INFO: distinct API instances observed: ${unique}"
  if [ "$unique" -lt 2 ] && [ "$expect_api" -gt 1 ]; then
    echo 'WARN: only one API instance answered; verify gateway routing if this persists.'
  fi
fi

echo
echo 'Current API tasks:'
docker service ps "${stack}_api" --filter desired-state=running \
  --no-trunc --format '{{.Name}} {{.CurrentState}} {{.Node}}' | sed -n '1,10p'

echo
if [ "$fail" -ne 0 ]; then
  echo 'RESULT: FAIL'
  exit 1
fi
echo 'RESULT: PASS'
