#!/usr/bin/env bash
# One-time host setup on Amazon Linux 2023 (run as root from a checkout: bash deploy/setup-host.sh).
# Secrets live only in /etc/upasona/backend.env (root, 600), written by hand on the host.
set -euo pipefail
DIR=$(cd "$(dirname "$0")" && pwd)

if [ ! -f /swapfile ]; then
  dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none && chmod 600 /swapfile
  mkswap /swapfile >/dev/null && swapon /swapfile
  echo '/swapfile swap swap defaults 0 0' >> /etc/fstab
fi
dnf -y -q install git nginx nodejs22 nodejs22-npm valkey
npm i -g pnpm@10.33.2 --silent
id upasona >/dev/null 2>&1 || useradd --system --create-home --home-dir /opt/upasona --shell /bin/bash upasona
install -d -o upasona -g upasona /opt/upasona/releases
install -d -m 700 /etc/upasona
curl -fsS -o /opt/upasona/rds-global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem

# Valkey listens on 127.0.0.1 only (package default); keep it that way.
grep -q '^bind 127.0.0.1' /etc/valkey/valkey.conf
systemctl enable --now valkey

install -m 644 "$DIR/nginx-upasona.conf" /etc/nginx/conf.d/upasona.conf
nginx -t && systemctl enable --now nginx && systemctl reload nginx
install -m 644 "$DIR/upasona-backend.service" /etc/systemd/system/upasona-backend.service
systemctl daemon-reload && systemctl enable upasona-backend
