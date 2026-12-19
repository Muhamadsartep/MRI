#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 3 ]]; then
  echo "Usage: sudo bash $0 SERVICE_USER [PROJECT_ROOT] [NODE_PATH]" >&2
  exit 2
fi
[[ $EUID -eq 0 ]] || { echo "Run as root to install the systemd unit." >&2; exit 1; }
service_user=$1
[[ $service_user =~ ^[a-z_][a-z0-9_-]*$ ]] && [[ $(id -u "$service_user") -ne 0 ]] ||
  { echo "Specify an existing unprivileged service account." >&2; exit 1; }
root=$(realpath -- "${2:-$(dirname -- "$0")/..}")
node=$(realpath -- "${3:-$(command -v node)}")
backend=$root/backend
unit=/etc/systemd/system/ris-backend.service

# These are literal paths in the systemd unit. Avoid specifiers, expansion and quoting ambiguities.
for value in "$backend" "$node"; do
  [[ $value =~ ^/[a-zA-Z0-9_./+@:-]+$ ]] ||
    { echo "Unsupported character in path: $value" >&2; exit 1; }
done
[[ ! -e $unit && ! -L $unit ]] || { echo "$unit already exists; remove it only when reinstalling." >&2; exit 1; }
runuser -u "$service_user" -- test -x "$node"
for file in "$backend/.env" "$backend/dist/index.js" "$root/frontend/dist/index.html"; do
  runuser -u "$service_user" -- test -r "$file" ||
    { echo "$service_user cannot read required file: $file" >&2; exit 1; }
done

staging=$(mktemp -d)
trap 'rm -f -- "$staging/ris-backend.service"; rmdir -- "$staging"' EXIT
cat > "$staging/ris-backend.service" <<EOF
[Unit]
Description=RIS Backend
Wants=network-online.target
After=network-online.target postgresql.service docker.service

[Service]
Type=simple
User=$service_user
WorkingDirectory=$backend
Environment=NODE_ENV=production
ExecStart=$node dist/index.js
Restart=on-failure
RestartSec=10s
TimeoutStopSec=30s
NoNewPrivileges=true
PrivateTmp=true
UMask=0077

[Install]
WantedBy=multi-user.target
EOF
systemd-analyze verify "$staging/ris-backend.service"
install -m 0644 "$staging/ris-backend.service" "$unit"
systemctl daemon-reload
systemctl enable --now ris-backend.service
echo "Installed ris-backend.service. See: journalctl -u ris-backend.service"
