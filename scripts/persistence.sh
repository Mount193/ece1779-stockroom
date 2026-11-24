#!/usr/bin/env bash
# Recreate only the demo PostgreSQL container. The named volume is preserved.
set -euo pipefail
cd "$(dirname "$0")/.."
sql() { docker compose exec -T db psql -v ON_ERROR_STOP=1 -U inventory -d inventory -Atc "$1"; }
id=$(sql "SELECT max(id) FROM stock_transactions WHERE payload->>'reason' IS DISTINCT FROM 'Opening balance'")
[[ "$id" =~ ^[0-9]+$ ]] || { echo 'Record a manual movement in the demo first.' >&2; exit 1; }
query="SELECT t.id,m.product_id,m.location_id,m.delta,m.qty_before,m.qty_after,i.quantity FROM stock_transactions t JOIN stock_movements m ON m.transaction_id=t.id JOIN inventory i ON i.product_id=m.product_id AND i.location_id=m.location_id WHERE t.id=$id ORDER BY m.location_id"
before=$(sql "$query")
old=$(docker compose ps -q db)
docker compose up -d --no-deps --force-recreate db
for attempt in $(seq 1 60); do
  if docker compose exec -T db pg_isready -q -U inventory -d inventory; then break; fi
  sleep 1
done
after=$(sql "$query")
new=$(docker compose ps -q db)
[[ -n "$old" && -n "$new" && "$old" != "$new" && -n "$before" && "$before" = "$after" ]] || { echo 'Persistence check failed.' >&2; exit 1; }
echo "PASS: new DB container; transaction $id and stock match. Rows: $after"

