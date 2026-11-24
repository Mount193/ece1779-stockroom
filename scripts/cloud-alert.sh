#!/usr/bin/env bash
set -euo pipefail
: "${DROPLET_IDS:?Set comma-separated DigitalOcean Droplet IDs}"
: "${ALERT_EMAIL:?Set the destination email}"
# Run once for these resources, or update the existing policy in the control panel.
doctl monitoring alert create \
  --type v1/insights/droplet/memory_utilization_percent \
  --compare GreaterThan --value 80 --window 5m \
  --entities "$DROPLET_IDS" --emails "$ALERT_EMAIL" \
  --description "Stockroom: Droplet memory above 80 percent for 5 minutes"

