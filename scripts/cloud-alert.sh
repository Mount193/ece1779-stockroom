#!/usr/bin/env bash
set -euo pipefail

# Create the Stockroom host-memory alert in DigitalOcean. Run once after
# authenticating doctl, or update the existing policy in the control panel.

usage() {
  cat <<'EOF'
Usage: bash scripts/cloud-alert.sh

Required environment:
  DROPLET_IDS   Comma-separated DigitalOcean Droplet IDs, e.g. 123456789,987654321
  ALERT_EMAIL   Destination email address

Optional environment:
  ALERT_VALUE   Memory percentage threshold (default: 80)
  ALERT_WINDOW  Evaluation window (default: 5m)

The script validates its inputs before creating the policy. It prints the
result and reminds you to verify the policy under Monitoring -> Resource Alerts.
EOF
}

case "${1:-}" in
  "") ;;
  -h|--help) usage; exit 0 ;;
  *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
esac

: "${DROPLET_IDS:?Set comma-separated DigitalOcean Droplet IDs}"
: "${ALERT_EMAIL:?Set the destination email}"

alert_value=${ALERT_VALUE:-80}
alert_window=${ALERT_WINDOW:-5m}

if ! [[ "$DROPLET_IDS" =~ ^[0-9]+(,[0-9]+)*$ ]]; then
  echo "DROPLET_IDS must be one or more numeric IDs separated by commas: $DROPLET_IDS" >&2
  exit 2
fi

if ! [[ "$ALERT_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]]; then
  echo "ALERT_EMAIL does not look like an email address: $ALERT_EMAIL" >&2
  exit 2
fi

if ! [[ "$alert_value" =~ ^[0-9]+$ ]] || [ "$alert_value" -lt 1 ] || [ "$alert_value" -gt 100 ]; then
  echo "ALERT_VALUE must be an integer between 1 and 100: $alert_value" >&2
  exit 2
fi

command -v doctl >/dev/null 2>&1 || {
  echo 'doctl was not found. Install and authenticate it first.' >&2
  exit 1
}

echo "Creating memory alert for Droplet(s) $DROPLET_IDS at >${alert_value}% over $alert_window..."
doctl monitoring alert create \
  --type v1/insights/droplet/memory_utilization_percent \
  --compare GreaterThan --value "$alert_value" --window "$alert_window" \
  --entities "$DROPLET_IDS" --emails "$ALERT_EMAIL" \
  --description "Stockroom: Droplet memory above ${alert_value} percent for ${alert_window}"

echo 'Alert created. Verify the threshold, window and destination under Monitoring -> Resource Alerts.'
