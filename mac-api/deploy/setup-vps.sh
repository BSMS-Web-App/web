#!/usr/bin/env bash
# Put the BSMS Web API and browser proxy on a fresh Ubuntu server.
#
# Run on the server:   sudo bash setup-vps.sh
#
# It installs Node 22, clones the public repo, installs the API packages,
# creates the bsms user, starts the service, and puts Caddy in front so
# https://api.bsms-web.com gets a real certificate and WebSockets work.
#
# Change the domain with:   sudo DOMAIN=proxy.example.com bash setup-vps.sh
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/BSMS-Web-App/web.git}"
# dev1 holds the new Browser today. Change to main after the merge.
BRANCH="${BRANCH:-dev1}"
APP_DIR="${APP_DIR:-/opt/bsms-web}"
PORT="${PORT:-4901}"
DOMAIN="${DOMAIN:-api.bsms-web.com}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this with sudo: sudo bash setup-vps.sh" >&2
  exit 1
fi

echo "== 1/7 Node 22 =="
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  apt-get update -y
  apt-get install -y curl git ca-certificates rsync
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v

echo "== 2/7 Code =="
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch origin "$BRANCH"
  git -C "$APP_DIR" checkout "$BRANCH"
  git -C "$APP_DIR" pull --ff-only
else
  mkdir -p "$(dirname "$APP_DIR")"
  git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
fi

echo "== 3/7 User and folders =="
id -u bsms >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin bsms
mkdir -p "$APP_DIR/data" "$APP_DIR/media"
chown -R bsms:bsms "$APP_DIR/data" "$APP_DIR/media"

echo "== 4/7 Packages =="
cd "$APP_DIR/mac-api"
if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi

echo "== 5/7 Settings =="
if [ ! -f /etc/bsms-api.env ]; then
  cat > /etc/bsms-api.env <<ENV
# The API listens on this machine only. Caddy answers the public address.
BSMS_WEB_API_HOST=127.0.0.1
BSMS_WEB_API_PORT=$PORT
BSMS_WEB_DATA_FILE=$APP_DIR/data/db.json
BSMS_WEB_MEDIA_DIR=$APP_DIR/media
# Serve the browser engine straight from the repo, so a git pull updates it.
BSMS_BROWSER_SJ_DIR=$APP_DIR/sj
# Set this if your app calls the API with the shared key.
# BSMS_WEB_API_KEY=
ENV
  chmod 600 /etc/bsms-api.env
  chown root:root /etc/bsms-api.env
fi

echo "== 6/7 Service =="
install -m 644 "$APP_DIR/mac-api/deploy/bsms-api.service" /etc/systemd/system/bsms-api.service
systemctl daemon-reload
systemctl enable bsms-api >/dev/null 2>&1 || true
systemctl restart bsms-api

echo "== 7/7 Caddy with automatic HTTPS =="
if ! command -v caddy >/dev/null 2>&1; then
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
fi
cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
	encode zstd gzip
	reverse_proxy 127.0.0.1:$PORT
}
CADDY
systemctl restart caddy

# Oracle Cloud images ship with iptables rules that drop 80 and 443.
if command -v iptables >/dev/null 2>&1; then
  for p in 80 443; do
    iptables -C INPUT -p tcp --dport "$p" -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport "$p" -j ACCEPT
  done
  if command -v netfilter-persistent >/dev/null 2>&1; then netfilter-persistent save >/dev/null 2>&1 || true; fi
fi

echo
echo "Done."
echo "The API runs on 127.0.0.1:$PORT and Caddy answers https://$DOMAIN"
echo "Check it with:  curl -I https://$DOMAIN/sj/  and  curl -o /dev/null -w '%{http_code}\\n' https://$DOMAIN/v1/browser/session -X POST -H 'Content-Type: text/plain' -d '{\"sessionId\":\"\"}'"
