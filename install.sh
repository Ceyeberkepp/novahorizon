#!/bin/sh
# Nova Horizon one-click installer for its own container/host.
# Installs everything it needs, generates its own secrets, and leaves the
# first administrator to be created in the web GUI. No install token, no
# seeded admin prompt, no Docker or preinstalled Node.js required.
set -eu

APP_DIR="${HORIZON_HOME:-/opt/nova-horizon}"
PORT="${PORT:-3000}"

if ! command -v curl >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then apt-get update && apt-get install -y curl ca-certificates
  elif command -v apk >/dev/null 2>&1; then apk add --no-cache curl ca-certificates
  else echo "curl is required and could not be installed automatically." >&2; exit 1; fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Installing Node.js 22..."
  if command -v apt-get >/dev/null 2>&1; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | sh -
    apt-get install -y nodejs
  elif command -v apk >/dev/null 2>&1; then
    apk add --no-cache nodejs npm
  else
    echo "Node.js 20+ is required and could not be installed automatically." >&2; exit 1
  fi
fi

mkdir -p "$APP_DIR/data"
cd "$APP_DIR"
if [ -f package.json ]; then
  npm install --no-audit --no-fund
  npm run build
  npm prune --omit=dev || true
fi

if [ ! -f .env ]; then
  SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
  umask 077
  printf 'PORT=%s\nSESSION_SECRET=%s\n' "$PORT" "$SECRET" > .env
  echo "Generated this instance's session secret in $APP_DIR/.env"
fi

echo "Starting Nova Horizon on port $PORT..."
set -a; . ./.env; set +a
exec node server/server.mjs
