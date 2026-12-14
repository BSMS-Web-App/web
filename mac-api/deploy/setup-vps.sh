#!/usr/bin/env bash
# Put the BSMS Web API and browser proxy on a fresh Ubuntu server.
#
# Run on the server:   sudo bash setup-vps.sh
#   or:                sudo API_KEY=<the same key the Mac uses> bash setup-vps.sh
#
# It installs Node 22, clones the public repo, installs the API packages,
# starts the service, and puts Caddy in front so api.bsms-web.com gets a real
# certificate and WebSockets work. media.bsms-web.com points at the same box.
#
# The API key must match the one in the Vercel settings, or the app gets 401.
# Find the Mac's key with:  grep BSMS_WEB_API_KEY ~/BSMS-Web/mac-api/.env
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/BSMS-Web-App/web.git}"
# dev1 holds the new Browser today. Change to main after the merge.
BRANCH="${BRANCH:-dev1}"
APP_DIR="${APP_DIR:-/opt/bsms-web}"
PORT="${PORT:-4901}"
DOMAIN="${DOMAIN:-api.bsms-web.com}"
MEDIA_DOMAIN="${MEDIA_DOMAIN:-media.bsms-web.com}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this with sudo: sudo bash setup-vps.sh" >&2
  exit 1
fi

echo "== 1/8 Node 22 =="
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  apt-get update -y
  apt-get install -y curl git ca-certificates rsync
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v

echo "== 2/8 Code =="
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch origin "$BRANCH"
  git -C "$APP_DIR" checkout "$BRANCH"
  git -C "$APP_DIR" pull --ff-only
else
  mkdir -p "$(dirname "$APP_DIR")"
  git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
fi

echo "== 3/8 User and folders =="
id -u bsms >/dev/null 2>&1 || useradd --system --user-group --home "$APP_DIR" --shell /usr/sbin/nologin bsms
mkdir -p "$APP_DIR/data" "$APP_DIR/media"

echo "== 4/8 Packages =="
cd "$APP_DIR/mac-api"
if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi

echo "== 5/8 Settings =="
if [ ! -f /etc/bsms-api.env ]; then
  KEY="${API_KEY:-}"
  if [ -z "$KEY" ] && [ -t 0 ]; then
    echo "The API must use the same key as the Mac and the Vercel app."
    echo "On the Mac, run: grep BSMS_WEB_API_KEY ~/BSMS-Web/mac-api/.env"
    printf 'Paste the key here: '
    read -r KEY
  fi
  if [ "${#KEY}" -lt 32 ]; then
    echo "The API key is missing or shorter than 32 characters." >&2
    echo "Run again as: sudo API_KEY=<key> bash setup-vps.sh" >&2
    exit 1
  fi
  cat > /etc/bsms-api.env <<ENV
# The API listens on this machine only. Caddy answers the public address.
BSMS_WEB_API_HOST=127.0.0.1
BSMS_WEB_API_PORT=$PORT
BSMS_WEB_API_KEY=$KEY
BSMS_WEB_DATA_FILE=$APP_DIR/data/db.json
BSMS_WEB_MEDIA_DIR=$APP_DIR/media
BSMS_WEB_PUBLIC_MEDIA_URL=https://$MEDIA_DOMAIN
# Serve the browser engine straight from the repo, so a git pull updates it.
BSMS_BROWSER_SJ_DIR=$APP_DIR/sj
# The Browser opens without a BSMS Web sign-in while it is in testing. Remove
# this line to require an account again.
BSMS_WEB_BROWSER_OPEN=true
# Extra sites allowed to open the Browser, beyond *.bsms-web.com and *.vercel.app.
# BSMS_WEB_BROWSER_ORIGINS=
# Ad and tracker hosts are refused by default. "none" turns that off.
# BSMS_BROWSER_BLOCK=none
ENV
  chmod 600 /etc/bsms-api.env
  chown root:root /etc/bsms-api.env
fi

chown -R bsms:bsms "$APP_DIR"
chmod 755 "$APP_DIR/mac-api/deploy/bsms-api-event.sh" "$APP_DIR/mac-api/deploy/bsms-guard.sh"

echo "== 6/8 Service =="
install -m 644 "$APP_DIR/mac-api/deploy/bsms-api.service" /etc/systemd/system/bsms-api.service
systemctl daemon-reload
systemctl enable bsms-api >/dev/null 2>&1 || true
systemctl restart bsms-api
sleep 2
if ! systemctl is-active --quiet bsms-api; then
  echo "The API did not start. The last lines of its log:" >&2
  journalctl -u bsms-api -n 30 --no-pager || true
  exit 1
fi
echo "API is running on 127.0.0.1:$PORT"

# The guard checks the live addresses every minute and repairs the service by
# itself, so the Browser keeps working when no one is watching the server.
echo "== Service guard =="
DOMAIN="$DOMAIN" WEBSITE="${WEBSITE:-https://dev1.bsms-web.com}" PORT="$PORT" APP_DIR="$APP_DIR" \
  BRANCH="$BRANCH" bash "$APP_DIR/mac-api/deploy/bsms-guard.sh" install || true

echo "== 7/8 Caddy with automatic HTTPS =="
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
$MEDIA_DOMAIN {
	encode zstd gzip
	reverse_proxy 127.0.0.1:$PORT
}
CADDY
systemctl restart caddy

echo "== 8/8 Server firewall =="
# Oracle Cloud images ship with iptables rules that drop 80 and 443, and the
# rules must survive a reboot.
if command -v iptables >/dev/null 2>&1; then
  for p in 80 443; do
    iptables -C INPUT -p tcp --dport "$p" -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport "$p" -j ACCEPT
  done
  if ! command -v netfilter-persistent >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get install -y iptables-persistent >/dev/null 2>&1 || true
  fi
  if command -v netfilter-persistent >/dev/null 2>&1; then netfilter-persistent save >/dev/null 2>&1 || true; fi
fi

echo
echo "Done."
echo "The API runs on 127.0.0.1:$PORT and Caddy answers https://$DOMAIN"
echo "Also open ports 80 and 443 in the cloud firewall (security list), and"
echo "point the DNS records at this server with the proxy switched off."
echo
echo "Checks:"
echo "  curl -I https://$DOMAIN/sj/"
echo "  curl -o /dev/null -w '%{http_code}\\n' -H 'Authorization: Bearer <key>' https://$DOMAIN/health"
