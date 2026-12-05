#!/usr/bin/env bash
set -euo pipefail

# Run on each DigitalOcean Droplet. Installs the official monitoring agent when
# needed, or checks the existing installation with --check.

usage() {
  cat <<'EOF'
Usage: sudo bash scripts/monitor.sh [--check]

  --check   Only verify that do-agent is active. Do not install anything.
  --help    Show this message.

Without --check, the script installs the official DigitalOcean agent if it is
not already running, then prints the next steps for the Droplet Insights page
and the memory alert policy.
EOF
}

check_only=false
case "${1:-}" in
  "") ;;
  --check) check_only=true ;;
  -h|--help) usage; exit 0 ;;
  *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
esac

if ! command -v systemctl >/dev/null 2>&1; then
  echo 'systemctl was not found; run this on a systemd-based DigitalOcean Droplet.' >&2
  exit 1
fi

if [ "$check_only" = false ] && ! systemctl is-active --quiet do-agent; then
  command -v curl >/dev/null 2>&1 || { echo 'curl was not found' >&2; exit 1; }
  installer=$(mktemp)
  trap 'rm -f "$installer"' EXIT
  curl -fsSL https://repos.insights.digitalocean.com/install.sh -o "$installer"
  if [ "$(id -u)" -eq 0 ]; then
    bash "$installer"
  else
    sudo bash "$installer"
  fi
fi

if ! systemctl is-active --quiet do-agent; then
  echo 'do-agent is not active. Run this script without --check to install it.' >&2
  exit 1
fi

echo 'do-agent is active.'
echo 'Metrics: DigitalOcean -> Droplets -> <your Droplet> -> Insights.'
if [ "$check_only" = false ]; then
  echo 'Alert: set DROPLET_IDS and ALERT_EMAIL, then run bash scripts/cloud-alert.sh.'
  echo 'Verify the policy in DigitalOcean -> Monitoring -> Resource Alerts.'
fi
