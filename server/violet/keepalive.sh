#!/usr/bin/env bash
# Keep the HAB-1NA status API alive on violet (Debian chroot / Android, no systemd).
# Install: copy server/ to ~/hab1na-status/server/, put status.env next to it, then add
#   * * * * * /home/xkz/hab1na-status/server/violet/keepalive.sh >/dev/null 2>&1
# to ~/.crontab (supercronic reloads on save).

set -euo pipefail
export PATH="/usr/local/bin:/usr/bin:/bin"

SERVER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="$(cd "$SERVER_DIR/.." && pwd)"
ENV_FILE="$APP_DIR/status.env"
PID_FILE="$APP_DIR/status.pid"
LOG_FILE="$APP_DIR/status.log"
ENTRY="$SERVER_DIR/server.mjs"

if [ ! -f "$ENV_FILE" ]; then
  echo "missing $ENV_FILE" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

PORT="${PORT:-8787}"
if curl -sS --max-time 3 "http://127.0.0.1:${PORT}/api/status" >/dev/null 2>&1; then
  exit 0
fi

if pgrep -f "$ENTRY" >/dev/null 2>&1; then
  pkill -9 -f "$ENTRY" || true
  sleep 1
fi

if [ -f "$LOG_FILE" ] && [ "$(stat -c%s "$LOG_FILE")" -gt 5242880 ]; then
  mv "$LOG_FILE" "$LOG_FILE.1"
fi

cd "$APP_DIR"
NODE_BIN="$(command -v node)"
nohup "$NODE_BIN" "$ENTRY" >> "$LOG_FILE" 2>&1 &
echo $! > "$PID_FILE"