#!/usr/bin/env bash
set -euo pipefail

# Unit tests for scripts/cloud-alert.sh using a fake doctl command.
# Run from anywhere: bash tests/cloud-alert.test.sh

repo_root=$(cd "$(dirname "$0")/.." && pwd)
script="$repo_root/scripts/cloud-alert.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"

cat > "$tmp/bin/doctl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" > "${MOCK_DOCTL_LOG:?}"
exit 0
EOF
chmod +x "$tmp/bin/doctl"

pass=0
fail=0

run_case() {
  local name=$1
  local expected=$2
  local pattern=$3
  shift 3

  rm -f "$tmp/doctl.log" "$tmp/out"
  set +e
  env -u DROPLET_IDS -u ALERT_EMAIL -u ALERT_VALUE -u ALERT_WINDOW \
    PATH="$tmp/bin:$PATH" MOCK_DOCTL_LOG="$tmp/doctl.log" "$@" \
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

run_case 'valid default alert' 0 'Alert created' \
  DROPLET_IDS=123456789 ALERT_EMAIL=test@example.com

if grep -q -- '--value 80' "$tmp/doctl.log" &&
  grep -q -- '--window 5m' "$tmp/doctl.log" &&
  grep -q -- '--entities 123456789' "$tmp/doctl.log" &&
  grep -q -- '--emails test@example.com' "$tmp/doctl.log"; then
  echo 'ok - default alert arguments are correct'
  pass=$((pass + 1))
else
  echo 'not ok - default alert arguments are correct'
  sed 's/^/  /' "$tmp/doctl.log"
  fail=$((fail + 1))
fi

run_case 'custom threshold and window' 0 'Alert created' \
  DROPLET_IDS=1,2 ALERT_EMAIL=ops@example.com ALERT_VALUE=90 ALERT_WINDOW=10m

if grep -q -- '--value 90' "$tmp/doctl.log" &&
  grep -q -- '--window 10m' "$tmp/doctl.log" &&
  grep -q -- '--entities 1,2' "$tmp/doctl.log"; then
  echo 'ok - custom alert arguments are correct'
  pass=$((pass + 1))
else
  echo 'not ok - custom alert arguments are correct'
  sed 's/^/  /' "$tmp/doctl.log"
  fail=$((fail + 1))
fi

run_case 'invalid Droplet IDs fail before doctl' 2 \
  'DROPLET_IDS must be one or more numeric IDs' \
  DROPLET_IDS=abc ALERT_EMAIL=test@example.com

run_case 'invalid email fails before doctl' 2 \
  'ALERT_EMAIL does not look like an email address' \
  DROPLET_IDS=123 ALERT_EMAIL=not-an-email

run_case 'out-of-range threshold fails' 2 \
  'ALERT_VALUE must be an integer between 1 and 100' \
  DROPLET_IDS=123 ALERT_EMAIL=test@example.com ALERT_VALUE=101

run_case 'missing Droplet IDs fails' 1 \
  'Set comma-separated DigitalOcean Droplet IDs' \
  ALERT_EMAIL=test@example.com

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
