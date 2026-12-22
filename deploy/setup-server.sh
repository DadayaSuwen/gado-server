#!/usr/bin/env bash
set -euo pipefail

# One-time setup script for a fresh Ubuntu/Debian VPS hosting gado-server.
# Usage: curl -fsSL <raw-url> | sudo bash   OR   sudo bash deploy/setup-server.sh

APP_DIR="/opt/gado-server"

echo "==> Installing Docker Engine & Compose plugin (if missing)..."
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
  systemctl enable --now docker
fi

echo "==> Creating ${APP_DIR}..."
mkdir -p "${APP_DIR}/data"
chmod 755 "${APP_DIR}"
chown -R 1000:1000 "${APP_DIR}/data"

if command -v ufw >/dev/null 2>&1; then
  echo "==> Configuring UFW firewall rules..."
  ufw allow 22/tcp comment 'SSH' || true
  ufw allow 8080/tcp comment 'Gado HTTP Gateway' || true
  ufw allow 3010/tcp comment 'Gado Pomelo TCP Lobby' || true
  ufw allow 3020/udp comment 'Gado KCP Battle UDP' || true
  ufw --force enable || true
fi

echo "==> Setup complete! Next, configure GitHub Secrets and run the Deploy workflow."
echo "    Note: also open 8080/tcp, 3010/tcp, 3020/udp in your cloud provider Security Group."
