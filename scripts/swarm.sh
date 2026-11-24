#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mode=${1:-local}
case "$mode" in
  local)
    export API_IMAGE=inventory-lab:local SITE_ADDRESS=:80 HTTP_PORT=${SWARM_PORT:-8081} HTTPS_PORT=${SWARM_TLS_PORT:-8444}
    export PUBLIC_ORIGIN="http://localhost:$HTTP_PORT" DB_DATA_PATH=/var/lib/inventory-unused-in-local-override
    docker build -t "$API_IMAGE" .
    ;;
  cloud)
    : "${API_IMAGE:?export the registry image tag}" "${DOMAIN:?export the DNS hostname}" "${VOLUME_MOUNT:?export the cloud volume mount point}"
    mountpoint -q "$VOLUME_MOUNT" || { echo 'Volume is not mounted' >&2; exit 1; }
    export DB_DATA_PATH="$VOLUME_MOUNT/pgdata" SITE_ADDRESS="$DOMAIN" PUBLIC_ORIGIN="https://$DOMAIN" HTTP_PORT=80 HTTPS_PORT=443
    sudo mkdir -p "$DB_DATA_PATH"
    ;;
  *) echo 'Use local or cloud' >&2; exit 2 ;;
esac
[ "$(docker info -f '{{.Swarm.ControlAvailable}}')" = true ] || { echo 'Run on an initialized Swarm manager.' >&2; exit 1; }
test -s .local/accounts.json || { echo 'Run scripts/setup.sh first' >&2; exit 1; }
for pair in db_password:db_password session_secret:session_secret demo_passwords:accounts.json; do
  secret="inventory_${pair%%:*}"
  docker secret inspect "$secret" >/dev/null 2>&1 || docker secret create "$secret" ".local/${pair#*:}" >/dev/null
done
docker node update --label-add inventory_db=true --label-add inventory_zone=manager "$(docker info -f '{{.Swarm.NodeID}}')" >/dev/null
if [ "$mode" = local ]; then
  docker stack deploy --resolve-image never -c stack.yaml -c deploy/stack.local.yaml inventory
else
  docker stack deploy --with-registry-auth -c stack.yaml inventory
fi
docker stack services inventory

