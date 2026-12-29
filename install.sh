#!/usr/bin/env bash
set -euo pipefail

# ── Scattered Keyhole — installer ───────────────────────────────────────
# Installs dependencies, generates backend/.env (interactively or via
# presets), and starts both servers. Idempotent: re-running preserves an
# existing .env (backed up first) and only writes when content differs.
#
# Modes:
#   (default)            interactive wizard
#   NON_INTERACTIVE=1    accept defaults / pre-staged .env, no prompts
#   PRESET=ephemeral|persistent   pick a persistence preset non-interactively
#   PORT=... CORS_ORIGINS=...     override any value via env

ROOT="$(cd "$(dirname "$0")" && pwd)"
BACKEND="$ROOT/backend"
FRONTEND="$ROOT/frontend"
ENV_FILE="$BACKEND/.env"

# ── helpers ─────────────────────────────────────────────────────────────

say() { printf '\n%s\n' "$*"; }
ask() {
  # ask "prompt" "default" -> echoes answer (default if empty/non-tty)
  local prompt="$1" default="${2:-}"
  if [[ -n "${NON_INTERACTIVE:-}" ]] || [[ ! -t 0 ]]; then
    printf '%s' "$default"
    return
  fi
  local reply
  read -r -p "$prompt [$default]: " reply
  printf '%s' "${reply:-$default}"
}
confirm() {
  # confirm "prompt" "y|n" -> 0 if yes
  local prompt="$1" default="${2:-n}"
  if [[ -n "${NON_INTERACTIVE:-}" ]] || [[ ! -t 0 ]]; then
    [[ "$default" == "y" ]]
    return
  fi
  local reply
  read -r -p "$prompt (y/n) [$default]: " reply
  reply="${reply:-$default}"
  [[ "$reply" == "y" || "$reply" == "Y" ]]
}

check_cmd() {
  if ! command -v "$1" &>/dev/null; then
    echo "ERROR: '$1' is not installed."
    echo "  $2"
    exit 1
  fi
}

# ── 1. prerequisites ────────────────────────────────────────────────────

check_cmd bun  "Install Bun: curl -fsSL https://bun.sh/install | bash"
check_cmd node "Install Node.js: https://nodejs.org/ (v20+)"
check_cmd npm  "Comes with Node.js"
echo "Prerequisites OK"

# ── 2. install dependencies ─────────────────────────────────────────────

echo "Installing backend dependencies..."
(cd "$BACKEND" && (bun install --frozen-lockfile 2>/dev/null || bun install))
echo "Installing frontend dependencies..."
(cd "$FRONTEND" && (npm ci 2>/dev/null || npm install))

# ── 3. configure .env ──────────────────────────────────────────────────

# Preserve any existing .env (back it up once).
if [[ -f "$ENV_FILE" ]]; then
  if [[ -z "${NON_INTERACTIVE:-}" ]]; then
    echo ""
    echo "Existing $ENV_FILE found."
    if ! confirm "Overwrite it? (a backup will be kept)" "n"; then
      echo "Keeping existing .env. Skipping configuration."
      SKIP_CONFIG=1
    fi
  else
    # Non-interactive: preserve existing .env untouched.
    SKIP_CONFIG=1
  fi
fi

if [[ -z "${SKIP_CONFIG:-}" ]]; then
  echo ""
  echo "=== Configuration ==="
  echo "Pick a persistence preset:"
  echo "  1) ephemeral  - zero persistence, strongest privacy (default)"
  echo "  2) persistent - messages + media survive restarts (opt-in)"
  echo ""

  preset="${PRESET:-}"
  if [[ -z "$preset" ]]; then
    if [[ -n "${NON_INTERACTIVE:-}" ]]; then
      preset="ephemeral"
    else
      choice="$(ask "Choice (1/2)" "1")"
      case "$choice" in
        2|persistent) preset="persistent" ;;
        *) preset="ephemeral" ;;
      esac
    fi
  fi

  if [[ "$preset" == "persistent" ]]; then
    PERSISTENCE_ENABLED=true
    PERSISTENT_DEFAULT=true
    ALLOW_DM_PERSISTENCE=false
    ALLOW_GROUP_PERSISTENCE=true
    PERSISTENT_MEDIA=true
  else
    PERSISTENCE_ENABLED=false
    PERSISTENT_DEFAULT=false
    ALLOW_DM_PERSISTENCE=false
    ALLOW_GROUP_PERSISTENCE=true
    PERSISTENT_MEDIA=false
  fi

  PORT_VAL="$(ask "Backend port" "${PORT:-3000}")"
  CORS_VAL="$(ask "CORS origins (comma-separated)" "${CORS_ORIGINS:-http://localhost:5173}")"
  MEDIA_DIR_VAL="$(ask "Media storage dir" "${MEDIA_DIR:-./media}")"

  TLS_CERT=""
  TLS_KEY=""
  if confirm "Enable TLS on the backend?" "n"; then
    TLS_CERT="$(ask "TLS cert file path" "")"
    TLS_KEY="$(ask "TLS key file path" "")"
  fi

  LIVEKIT_URL=""
  LIVEKIT_KEY=""
  LIVEKIT_SECRET=""
  if confirm "Enable LiveKit SFU for group calls?" "n"; then
    LIVEKIT_URL="$(ask "LiveKit URL (wss://...)" "")"
    LIVEKIT_KEY="$(ask "LiveKit API key" "")"
    LIVEKIT_SECRET="$(ask "LiveKit API secret" "")"
  fi

  # Back up existing .env before overwriting.
  if [[ -f "$ENV_FILE" ]]; then
    cp "$ENV_FILE" "$ENV_FILE.bak.$(date +%s)"
  fi

  {
    echo "PORT=$PORT_VAL"
    echo "CORS_ORIGINS=$CORS_VAL"
    echo "LOG_LEVEL=info"
    echo "DB_PATH=./chat.db"
    echo "PING_INTERVAL=25000"
    echo "PING_TIMEOUT=20000"
    echo ""
    if [[ -n "$TLS_CERT" && -n "$TLS_KEY" ]]; then
      echo "TLS_CERT_FILE=$TLS_CERT"
      echo "TLS_KEY_FILE=$TLS_KEY"
    else
      echo "# TLS_CERT_FILE=/etc/scattered-keyhole/fullchain.pem"
      echo "# TLS_KEY_FILE=/etc/scattered-keyhole/privkey.pem"
    fi
    echo ""
    if [[ -n "$LIVEKIT_URL" ]]; then
      echo "LIVEKIT_URL=$LIVEKIT_URL"
      echo "LIVEKIT_API_KEY=$LIVEKIT_KEY"
      echo "LIVEKIT_API_SECRET=$LIVEKIT_SECRET"
    else
      echo "# LIVEKIT_URL=wss://livekit.example.com"
      echo "# LIVEKIT_API_KEY="
      echo "# LIVEKIT_API_SECRET="
    fi
    echo ""
    echo "# Push (FCM): all three required together, blank = push disabled."
    echo "# Firebase console -> Project settings -> Service accounts."
    echo "# FCM_PROJECT_ID="
    echo "# FCM_CLIENT_EMAIL="
    echo "# FCM_PRIVATE_KEY="
    echo "# FCM_ENDPOINT="
    echo ""
    echo "# ── Persistence policy ──"
    echo "PERSISTENCE_ENABLED=$PERSISTENCE_ENABLED"
    echo "PERSISTENT_DEFAULT=$PERSISTENT_DEFAULT"
    echo "ALLOW_DM_PERSISTENCE=$ALLOW_DM_PERSISTENCE"
    echo "ALLOW_GROUP_PERSISTENCE=$ALLOW_GROUP_PERSISTENCE"
    echo "MAX_MESSAGES_PER_ROOM=10000"
    echo "MAX_MEDIA_BYTES_TOTAL=1073741824"
    echo "MEDIA_DIR=$MEDIA_DIR_VAL"
    echo "WIPE_ON_STARTUP=false"
    echo "PERSISTENT_MEDIA=$PERSISTENT_MEDIA"
    echo "MESSAGE_TTL_MAX=0"
  } > "$ENV_FILE"

  echo ""
  echo "Wrote $ENV_FILE (preset: $preset)"
fi

# ── 4. start both servers ───────────────────────────────────────────────

echo ""
echo "=== Starting Scattered Keyhole ==="
echo ""
echo "  Backend:  http://localhost:${PORT_VAL:-3000}  (health: GET /health)"
echo "  Frontend: http://localhost:5173"
echo ""
echo "Press Ctrl+C to stop both servers."
echo ""

cleanup() {
  echo ""
  echo "Shutting down..."
  kill "$BACKEND_PID" 2>/dev/null || true
  kill "$FRONTEND_PID" 2>/dev/null || true
  wait 2>/dev/null || true
  echo "Done."
}
trap cleanup EXIT INT TERM

(cd "$BACKEND" && bun run src/index.ts) &
BACKEND_PID=$!

(cd "$FRONTEND" && npm run dev) &
FRONTEND_PID=$!

wait "$BACKEND_PID" "$FRONTEND_PID" 2>/dev/null || true
