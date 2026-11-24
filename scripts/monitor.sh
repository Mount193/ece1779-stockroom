#!/usr/bin/env bash
set -euo pipefail
# Run on each DigitalOcean Droplet. Uses the provider's official agent installer.
if ! systemctl is-active --quiet do-agent; then
  installer=$(mktemp)
  trap 'rm -f "$installer"' EXIT
  curl -fsSL https://repos.insights.digitalocean.com/install.sh -o "$installer"
  sudo bash "$installer"
fi
systemctl is-active do-agent

