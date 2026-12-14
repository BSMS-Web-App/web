#!/usr/bin/env bash
# Watch the BSMS Web API on a server and bring the Browser back when it breaks.
#
# Run this once on the server, after setup-vps.sh:
#     sudo bash /opt/bsms-web/mac-api/deploy/bsms-guard.sh
# Give the environment variables below to use another address, port or API key:
#     sudo DOMAIN=api.bsms-web.com PORT=4901 API_KEY=... bash bsms-guard.sh
#
# A timer runs the same file every minute. Each run asks the live addresses for
# two things the Browser needs:
#   1. a session from POST /v1/browser/session
#   2. a page from GET /v1/browser/page for one small website
# If the service is stopped, it is started. If the service is up but a check
# fails, it is pulled to the latest dev1 code, its packages are installed, and
# it is restarted. A machine with no API key, no website or no network is left
# alone first, so the guard never flips through an outage it cannot fix.
#
# The guards stop after three restarts in ten minutes, so a broken server does
# not restart in a loop. The next API start starts the timer again.
set -u

DOMAIN="${DOMAIN:-api.bsms-web.com}"
WEBSITE="${WEBSITE:-https://dev1.bsms-web.com}"
PORT="${PORT:-4901}"
APP_DIR="${APP_DIR:-/opt/bsms-web}"
BRANCH="${BRANCH:-dev1}"
API_KEY="${API_KEY:-$(sed -n 's/^BSMS_WEB_API_KEY=//p' /etc/bsms-api.env 2>/dev/null)}"
# A page that is small and always answers. The last run keeps its session.
TEST_URL="${TEST_URL:-https://example.com/}"
SESSION_FILE="${SESSION_FILE:-/var/lib/bsms-guard/session}"
GUARD_DIR=/var/lib/bsms-guard
MAX_RESTARTS=3
WINDOW=600
SELF="$(readlink -f "$0")"

say() { echo "[bsms-guard] $*"; }

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this with sudo: sudo bash bsms-guard.sh" >&2
  exit 1
fi

http_code() {
  curl -s -o /dev/null -m 15 -w '%{http_code}' "$@" || echo "000"
}

# Ask the live API for a session, and keep the token for the page check.
session_token() {
  local body
  body=$(curl -s -m 20 -X POST "https://$DOMAIN/v1/browser/session" \
    -H 'Content-Type: text/plain' -H "Origin: $WEBSITE" --data '{}' 2>/dev/null) || return 1
  echo "$body" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p'
}

# GET a page through the proxy with the newest session token.
page_code() {
  local token
  token=$(cat "$SESSION_FILE" 2>/dev/null || true)
  [ -n "$token" ] || return 1
  http_code "https://$DOMAIN/v1/browser/page?url=$(printf %s "$TEST_URL" | sed 's/:/%3A/g; s#/#%2F#g')&token=$token"
}

# The two answers the Browser needs, as one line.
check_browser() {
  local session_code token
  session_code=$(http_code -X POST "https://$DOMAIN/v1/browser/session" \
    -H 'Content-Type: text/plain' -H "Origin: $WEBSITE" --data '{}')
  SESSION_CODE="$session_code"
  if [ "$session_code" != "200" ]; then PAGE_CODE="$session_code"; return; fi
  token=$(session_token || true)
  if [ -n "$token" ]; then echo "$token" > "$SESSION_FILE"; fi
  PAGE_CODE=$(page_code || echo "000")
}

# --- The guards themselves -------------------------------------------------

if [ "${1:-run}" = "install" ]; then
  mkdir -p "$GUARD_DIR"
  if [ -z "$API_KEY" ]; then
    say "No API key in /etc/bsms-api.env. The guard cannot ask the live API for a session."
    exit 1
  fi
  cat > "$GUARD_DIR/env" <<ENV
DOMAIN=$DOMAIN
WEBSITE=$WEBSITE
PORT=$PORT
APP_DIR=$APP_DIR
BRANCH=$BRANCH
API_KEY=$API_KEY
ENV
  chmod 600 "$GUARD_DIR/env"

  cat > /etc/systemd/system/bsms-api-guard.service <<UNIT
[Unit]
Description=BSMS Web API guard
After=network-online.target bsms-api.service
Wants=network-online.target

[Service]
Type=oneshot
EnvironmentFile=$GUARD_DIR/env
ExecStart=/bin/bash $SELF run
UNIT

  cat > /etc/systemd/system/bsms-api-guard.timer <<'UNIT'
[Unit]
Description=Check the BSMS Web API every minute

[Timer]
OnBootSec=2min
OnUnitActiveSec=60s
AccuracySec=10s

[Install]
WantedBy=timers.target
UNIT

  chmod 755 "$APP_DIR/mac-api/deploy/bsms-api-event.sh"

  systemctl daemon-reload
  systemctl enable --now bsms-api-guard.timer >/dev/null 2>&1
  say "Installed. The API is checked every minute; the log is in journalctl -u bsms-api-guard."
  exit 0
fi

if [ -z "$API_KEY" ]; then
  say "No API key. Nothing to check."
  exit 0
fi

mkdir -p "$GUARD_DIR"

# A restart budget that starts again after the window closes.
count_restart() {
  local now last count
  now=$(date +%s)
  last=$(cat "$GUARD_DIR/last" 2>/dev/null || echo 0)
  count=$(cat "$GUARD_DIR/count" 2>/dev/null || echo 0)
  if [ $((now - last)) -gt "$WINDOW" ]; then count=0; fi
  count=$((count + 1))
  echo "$now" > "$GUARD_DIR/last"
  echo "$count" > "$GUARD_DIR/count"
  echo "$count"
}

restarts=$(cat "$GUARD_DIR/count" 2>/dev/null || echo 0)
last=$(cat "$GUARD_DIR/last" 2>/dev/null || echo 0)
if [ $(( $(date +%s) - last )) -gt "$WINDOW" ]; then restarts=0; fi
if [ "$restarts" -ge "$MAX_RESTARTS" ]; then
  say "Stopped after $restarts restarts in $((WINDOW / 60)) minutes. Fix the service by hand."
  exit 0
fi

# The server itself must be healthy before any restart is useful.
if [ "$(http_code "$WEBSITE")" = "000" ]; then
  say "No network to $WEBSITE. Waiting."
  exit 0
fi

service_state=$(systemctl is-active bsms-api 2>/dev/null || true)
if [ "$service_state" != "active" ]; then
  n=$(count_restart)
  say "The API service is not running ($service_state). Start it (try $n)."
  systemctl reset-failed bsms-api >/dev/null 2>&1
  systemctl start bsms-api
  systemctl start bsms-api-guard.timer >/dev/null 2>&1
  exit 0
fi

# The live addresses must answer, not only the port on this machine.
SESSION_CODE=""; PAGE_CODE=""
check_browser
session_code="$SESSION_CODE"; page_code="$PAGE_CODE"
if [ "$session_code" = "200" ] && [ "$page_code" = "200" ]; then
  exit 0
fi

# An address that does not answer at all is a DNS or proxy problem, not code.
if [ "$session_code" = "000" ] && [ "$page_code" = "000" ]; then
  say "https://$DOMAIN does not answer. Check the DNS record and the proxy."
  exit 0
fi

n=$(count_restart)
say "The Browser is broken (session $session_code, page $page_code). Repair it (try $n)."
cd "$APP_DIR" || exit 1
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch origin "$BRANCH" --quiet && git -C "$APP_DIR" checkout "$BRANCH" --quiet \
    && git -C "$APP_DIR" pull --ff-only --quiet
fi
cd "$APP_DIR/mac-api" || exit 1
npm ci --omit=dev --silent >/dev/null 2>&1 || npm install --omit=dev --silent >/dev/null 2>&1
chown -R bsms:bsms "$APP_DIR"
install -m 644 "$APP_DIR/mac-api/deploy/bsms-api.service" /etc/systemd/system/bsms-api.service
systemctl daemon-reload
systemctl reset-failed bsms-api >/dev/null 2>&1
systemctl restart bsms-api
sleep 8
check_browser
say "After the repair: session $SESSION_CODE, page $PAGE_CODE."
systemctl start bsms-api-guard.timer >/dev/null 2>&1
