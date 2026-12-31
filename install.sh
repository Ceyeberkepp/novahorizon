#!/bin/sh
# Nova Horizon one-click installer — its own instance, on NovaCloud
# infrastructure, separate from the NovaCloud console.
#
# One paste on a bare container/host (see README) installs everything:
# curl/ca-certificates if missing, the verified prebuilt Nova Horizon
# bundle from GitHub Releases when published (no build on this machine),
# otherwise the version-checked source archive from GitHub carrying the
# committed prebuilt frontend in release-dist/ (still no frontend build
# on this machine; only production dependencies are installed),
# Node.js 22 if missing, PostgreSQL
# if the package manager offers it, a self-signed HTTPS certificate,
# generated secrets, and a service. Then open the printed https:// URL
# and create the first administrator in the web GUI. No install token,
# no seeded-admin prompt, no Docker, no preinstalled Node.js.
# Fits a small container: prebuilt bundle, Node capped at 512 MB heap,
# PostgreSQL tuned small (64 MB shared buffers, 20 connections).
set -eu

VERSION="0.10.0"
REPO="Ceyeberkepp/novahorizon"
APP_DIR="${HORIZON_HOME:-/opt/nova-horizon}"
WANTED_PORT="${PORT:-3000}"
NODE_VERSION="22.14.0"
BUNDLE="nova-horizon-${VERSION}.tar.gz"
BASE_URL="${HORIZON_DOWNLOAD_BASE:-https://github.com/${REPO}/releases/download/v${VERSION}}"

log() { printf '%s\n' "$*"; }
die() { printf 'Nova Horizon install failed: %s\n' "$*" >&2; exit 1; }

if [ "${1:-}" = "--remove" ] || [ "${1:-}" = "--remove-data" ]; then
  if command -v systemctl >/dev/null 2>&1; then
    systemctl disable --now nova-horizon nova-horizon-postgres 2>/dev/null || true
    rm -f /etc/systemd/system/nova-horizon.service /etc/systemd/system/nova-horizon-postgres.service
    systemctl daemon-reload 2>/dev/null || true
  fi
  [ -f "$APP_DIR/horizon.pid" ] && kill "$(cat "$APP_DIR/horizon.pid")" 2>/dev/null || true
  if [ "$1" = "--remove-data" ]; then rm -rf "$APP_DIR"; log "Nova Horizon and its data removed from $APP_DIR.";
  else log "Nova Horizon service removed. Data kept in $APP_DIR (use --remove-data to delete it)."; fi
  exit 0
fi

PM=""
if command -v apt-get >/dev/null 2>&1; then PM=apt
elif command -v dnf >/dev/null 2>&1; then PM=dnf
elif command -v yum >/dev/null 2>&1; then PM=yum
elif command -v apk >/dev/null 2>&1; then PM=apk
fi
pm_install() {
  case "$PM" in
    apt) DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" ;;
    dnf) dnf install -y -q "$@" ;;
    yum) yum install -y -q "$@" ;;
    apk) apk add --no-cache -q "$@" ;;
    *) return 1 ;;
  esac
}
need=""
command -v curl >/dev/null 2>&1 || need="$need curl"
command -v openssl >/dev/null 2>&1 || need="$need openssl"
command -v tar >/dev/null 2>&1 || need="$need tar"
if [ -n "$need" ]; then
  log "Installing basic tools:$need"
  # shellcheck disable=SC2086
  pm_install $need ca-certificates || die "could not install:$need (no supported package manager: apt/dnf/yum/apk)"
fi
command -v curl >/dev/null 2>&1 || die "curl is required"

if [ -r /proc/meminfo ]; then
  MEM_KB=$(awk '/MemTotal/{print $2}' /proc/meminfo)
  [ "${MEM_KB:-0}" -lt 1500000 ] && log "Note: under 1.5 GB RAM detected; Nova Horizon is tuned small and will still install."
fi

mkdir -p "$APP_DIR/data" "$APP_DIR/certs" "$APP_DIR/runtime"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT INT TERM

NODE_BIN=""
if command -v node >/dev/null 2>&1; then
  MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
  [ "$MAJOR" -ge 20 ] 2>/dev/null && NODE_BIN=$(command -v node)
fi
if [ -z "$NODE_BIN" ]; then
  case "$(uname -m)" in
    x86_64|amd64) NARCH=x64 ;;
    aarch64|arm64) NARCH=arm64 ;;
    *) die "unsupported CPU architecture $(uname -m); install Node.js 20+ first" ;;
  esac
  NTAR="node-v${NODE_VERSION}-linux-${NARCH}.tar.gz"
  log "Installing Node.js ${NODE_VERSION} (${NARCH})..."
  curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/${NTAR}" -o "$TMP/$NTAR" || die "Node.js download failed"
  curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt" || die "Node.js checksum download failed"
  EXPECTED=$(awk -v f="$NTAR" '$2==f{print $1}' "$TMP/SHASUMS256.txt")
  ACTUAL=$(openssl dgst -sha256 "$TMP/$NTAR" | awk '{print $NF}')
  [ -n "$EXPECTED" ] && [ "$EXPECTED" = "$ACTUAL" ] || die "Node.js download checksum mismatch; nothing installed"
  mkdir -p "$APP_DIR/runtime/node"
  tar -xzf "$TMP/$NTAR" -C "$APP_DIR/runtime/node" --strip-components=1
  NODE_BIN="$APP_DIR/runtime/node/bin/node"
fi
log "Node: $($NODE_BIN --version)"

SOURCE_MODE=0
if [ -n "${HORIZON_BUNDLE_FILE:-}" ]; then
  cp "$HORIZON_BUNDLE_FILE" "$TMP/$BUNDLE"
  [ -f "${HORIZON_BUNDLE_FILE}.sha256" ] && cp "${HORIZON_BUNDLE_FILE}.sha256" "$TMP/$BUNDLE.sha256" || true
else
  log "Downloading Nova Horizon ${VERSION}..."
  if curl -fsSL "${BASE_URL}/${BUNDLE}" -o "$TMP/$BUNDLE" \
      && curl -fsSL "${BASE_URL}/${BUNDLE}.sha256" -o "$TMP/$BUNDLE.sha256"; then
    log "Release bundle downloaded."
  else
    # No published release bundle for this version yet: fall back to the
    # GitHub source archive, which carries the committed prebuilt
    # frontend (release-dist/). The archive version must match this
    # installer exactly or nothing is installed.
    SOURCE_MODE=1
    SOURCE_REF="${HORIZON_SOURCE_REF:-main}"
    log "No release bundle for ${VERSION}; downloading the version-checked source archive (${SOURCE_REF})..."
    curl -fsSL "${HORIZON_SOURCE_URL:-https://codeload.github.com/${REPO}/tar.gz/${SOURCE_REF}}" -o "$TMP/$BUNDLE" \
      || die "source archive download failed for ${REPO}@${SOURCE_REF}"
    rm -f "$TMP/$BUNDLE.sha256"
  fi
fi
if [ -f "$TMP/$BUNDLE.sha256" ]; then
  EXPECTED=$(awk '{print $1}' "$TMP/$BUNDLE.sha256")
  ACTUAL=$(openssl dgst -sha256 "$TMP/$BUNDLE" | awk '{print $NF}')
  [ "$EXPECTED" = "$ACTUAL" ] || die "bundle checksum mismatch; nothing installed"
  log "Bundle checksum verified."
fi

if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet nova-horizon 2>/dev/null; then
  systemctl stop nova-horizon || true
fi
[ -f "$APP_DIR/horizon.pid" ] && kill "$(cat "$APP_DIR/horizon.pid")" 2>/dev/null || true

mkdir -p "$TMP/extract"
tar -xzf "$TMP/$BUNDLE" -C "$TMP/extract"
SRC="$TMP/extract"
[ -f "$SRC/package.json" ] || SRC=$(find "$TMP/extract" -maxdepth 2 -name package.json -exec dirname {} \; | head -1)
[ -n "$SRC" ] && [ -f "$SRC/server/server.mjs" ] || die "bundle does not contain the Nova Horizon server"
if [ "$SOURCE_MODE" = "1" ]; then
  FOUND_VERSION=$("$NODE_BIN" -p "require(process.argv[1]).version" "$SRC/package.json" 2>/dev/null || echo "")
  [ "$FOUND_VERSION" = "$VERSION" ] \
    || die "source archive is Nova Horizon ${FOUND_VERSION:-unknown}, this installer is ${VERSION}; nothing installed"
  [ -f "$SRC/release-dist/index.html" ] \
    || die "source archive has no committed prebuilt frontend (release-dist/); nothing installed"
  log "Source archive version ${FOUND_VERSION} verified; using its prebuilt frontend."
fi
for d in dist server node_modules public; do
  [ -d "$SRC/$d" ] && { rm -rf "$APP_DIR/$d"; cp -R "$SRC/$d" "$APP_DIR/$d"; }
done
if [ "$SOURCE_MODE" = "1" ]; then
  rm -rf "$APP_DIR/dist"
  cp -R "$SRC/release-dist" "$APP_DIR/dist"
  # Icons/manifest ship in public/ in the source archive; the server
  # serves them from dist/.
  [ -d "$SRC/public" ] && cp -R "$SRC/public/." "$APP_DIR/dist/"
fi
for f in package.json package-lock.json LICENSE README.md install.sh; do
  [ -f "$SRC/$f" ] && cp "$SRC/$f" "$APP_DIR/$f"
done
if [ "$SOURCE_MODE" = "1" ] && [ ! -d "$APP_DIR/node_modules/pg" ]; then
  NPM_CLI="$(dirname "$(dirname "$NODE_BIN")")/lib/node_modules/npm/bin/npm-cli.js"
  [ -f "$NPM_CLI" ] || NPM_CLI="/usr/lib/node_modules/npm/bin/npm-cli.js"
  log "Installing production dependencies (no frontend build on this machine)..."
  if command -v npm >/dev/null 2>&1; then
    (cd "$APP_DIR" && NODE_OPTIONS=--max-old-space-size=512 npm ci --omit=dev --ignore-scripts --no-audit --no-fund) \
      || die "production dependency install failed"
  elif [ -f "$NPM_CLI" ]; then
    (cd "$APP_DIR" && NODE_OPTIONS=--max-old-space-size=512 "$NODE_BIN" "$NPM_CLI" ci --omit=dev --ignore-scripts --no-audit --no-fund) \
      || die "production dependency install failed"
  else
    die "npm was not found; cannot install production dependencies"
  fi
fi
chmod +x "$APP_DIR/install.sh" 2>/dev/null || true

RUN_USER=$(id -un)
if [ "$(id -u)" = "0" ]; then
  if ! id nova-horizon >/dev/null 2>&1; then
    useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin nova-horizon 2>/dev/null \
      || adduser -S -H -h "$APP_DIR" -s /sbin/nologin nova-horizon 2>/dev/null || true
  fi
  id nova-horizon >/dev/null 2>&1 && RUN_USER=nova-horizon
fi
# The service user must own its home before PostgreSQL initdb runs as it.
chown "$RUN_USER" "$APP_DIR" 2>/dev/null || true
as_run_user() {
  if [ "$RUN_USER" != "$(id -un)" ]; then
    if command -v runuser >/dev/null 2>&1; then runuser -u "$RUN_USER" -- "$@";
    else su -s /bin/sh "$RUN_USER" -c '"$@"' sh "$@"; fi
  else "$@"; fi
}

PG_OK=0; DB_URL=""
if [ -f "$APP_DIR/.env" ] && grep -q '^DATABASE_URL=postgres' "$APP_DIR/.env"; then
  DB_URL=$(grep '^DATABASE_URL=' "$APP_DIR/.env" | cut -d= -f2-)
  PG_OK=1; log "Keeping existing PostgreSQL configuration."
elif [ "${HORIZON_PG:-auto}" != "off" ]; then
  if ! command -v initdb >/dev/null 2>&1 && ! ls /usr/lib/postgresql/*/bin/initdb >/dev/null 2>&1; then
    log "Installing PostgreSQL..."
    case "$PM" in
      apt) pm_install postgresql || true ;;
      dnf|yum) pm_install postgresql-server || true ;;
      apk) pm_install postgresql postgresql-contrib || true ;;
    esac
  fi
  PGBIN=$(dirname "$(command -v initdb 2>/dev/null || ls /usr/lib/postgresql/*/bin/initdb 2>/dev/null | sort -V | tail -1)" 2>/dev/null || true)
  if [ -n "$PGBIN" ] && [ -x "$PGBIN/initdb" ]; then
    PGDATA="$APP_DIR/data/pgdata"
    chown -R "$RUN_USER" "$APP_DIR/data" 2>/dev/null || true
    if [ ! -f "$PGDATA/PG_VERSION" ]; then
      mkdir -p "$PGDATA"; chown "$RUN_USER" "$PGDATA" 2>/dev/null || true; chmod 700 "$PGDATA"
      as_run_user "$PGBIN/initdb" -D "$PGDATA" -U horizon --auth=trust >>"$APP_DIR/data/postgres-init.log" 2>&1 || true
    fi
    if [ -f "$PGDATA/PG_VERSION" ] && ! grep -q 'Nova Horizon small-container' "$PGDATA/postgresql.conf"; then
      PG_PORT=$("$NODE_BIN" -e 'const n=require("net");let p=5433;const t=()=>{const s=n.createServer();s.once("error",()=>{p++;t()});s.listen(p,"127.0.0.1",()=>s.close(()=>console.log(p)))};t()')
      cat >> "$PGDATA/postgresql.conf" <<EOF
# Nova Horizon small-container tuning
listen_addresses = '127.0.0.1'
unix_socket_directories = '$PGDATA'
port = $PG_PORT
shared_buffers = 64MB
max_connections = 20
work_mem = 4MB
EOF
      chown "$RUN_USER" "$PGDATA/postgresql.conf" 2>/dev/null || true
      printf '%s\n' "$PG_PORT" > "$APP_DIR/data/pgport"
    fi
    PG_PORT=$(cat "$APP_DIR/data/pgport" 2>/dev/null || echo 5433)
    as_run_user "$PGBIN/pg_ctl" -D "$PGDATA" -l "$APP_DIR/data/postgres.log" -w start >/dev/null 2>&1 || true
    if as_run_user "$PGBIN/pg_isready" -h 127.0.0.1 -p "$PG_PORT" >/dev/null 2>&1; then
      as_run_user "$PGBIN/psql" -h 127.0.0.1 -p "$PG_PORT" -U horizon -d postgres -tc \
        "SELECT 1 FROM pg_database WHERE datname='novahorizon'" | grep -q 1 \
        || as_run_user "$PGBIN/createdb" -h 127.0.0.1 -p "$PG_PORT" -U horizon novahorizon
      DB_URL="postgres://horizon@127.0.0.1:${PG_PORT}/novahorizon"
      PG_OK=1; log "PostgreSQL ready on 127.0.0.1:${PG_PORT} (loopback only)."
      printf '%s\n' "$PGBIN" > "$APP_DIR/data/pgbin"
    fi
  fi
  [ "$PG_OK" = "1" ] || log "PostgreSQL could not be installed/started here; Horizon will use its labeled local JSON storage instead. Set DATABASE_URL later to move to PostgreSQL."
fi

CERT="$APP_DIR/certs/horizon.crt"; KEY="$APP_DIR/certs/horizon.key"
LAN_IP=$(hostname -I 2>/dev/null | awk '{print $1}'); [ -n "$LAN_IP" ] || LAN_IP=127.0.0.1
if [ ! -f "$CERT" ] || [ ! -f "$KEY" ]; then
  HOSTN=$(hostname 2>/dev/null || echo localhost)
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
    -keyout "$KEY" -out "$CERT" -subj "/CN=${HOSTN}" \
    -addext "subjectAltName=DNS:${HOSTN},DNS:localhost,IP:127.0.0.1,IP:${LAN_IP}" >/dev/null 2>&1 \
    || openssl req -x509 -newkey rsa:2048 -nodes -days 825 -keyout "$KEY" -out "$CERT" -subj "/CN=${HOSTN}" >/dev/null 2>&1 \
    || die "could not generate the HTTPS certificate"
  chmod 600 "$KEY"
  log "Generated this instance's self-signed HTTPS certificate (browsers will warn until you install a publicly trusted one)."
fi

if [ -f "$APP_DIR/.env" ] && grep -q '^PORT=' "$APP_DIR/.env"; then
  PORT=$(grep '^PORT=' "$APP_DIR/.env" | cut -d= -f2)
else
  PORT=$("$NODE_BIN" -e 'const n=require("net");let p=Number(process.argv[1]);const t=()=>{const s=n.createServer();s.once("error",()=>{p++;if(p>Number(process.argv[1])+50){console.log(process.argv[1]);return}t()});s.listen(p,"0.0.0.0",()=>s.close(()=>console.log(p)))};t()' "$WANTED_PORT")
  [ "$PORT" != "$WANTED_PORT" ] && log "Port $WANTED_PORT is in use; Nova Horizon will use free port $PORT."
fi
if [ ! -f "$APP_DIR/.env" ]; then
  SECRET=$(openssl rand -hex 32)
  umask 077
  {
    printf 'PORT=%s\n' "$PORT"
    printf 'SESSION_SECRET=%s\n' "$SECRET"
    printf 'HORIZON_TLS_CERT_FILE=%s\n' "$CERT"
    printf 'HORIZON_TLS_KEY_FILE=%s\n' "$KEY"
    printf 'NODE_OPTIONS=--max-old-space-size=512\n'
    [ -n "$DB_URL" ] && printf 'DATABASE_URL=%s\n' "$DB_URL"
  } > "$APP_DIR/.env"
  log "Generated this instance's secrets in $APP_DIR/.env"
else
  grep -q '^HORIZON_TLS_CERT_FILE=' "$APP_DIR/.env" || printf 'HORIZON_TLS_CERT_FILE=%s\nHORIZON_TLS_KEY_FILE=%s\n' "$CERT" "$KEY" >> "$APP_DIR/.env"
  if [ -n "$DB_URL" ] && ! grep -q '^DATABASE_URL=' "$APP_DIR/.env"; then printf 'DATABASE_URL=%s\n' "$DB_URL" >> "$APP_DIR/.env"; fi
  PORT=$(grep '^PORT=' "$APP_DIR/.env" | cut -d= -f2)
fi
chown -R "$RUN_USER" "$APP_DIR" 2>/dev/null || true
chmod 600 "$APP_DIR/.env" "$KEY" 2>/dev/null || true

STARTED=""
if command -v systemctl >/dev/null 2>&1 && [ "$(id -u)" = "0" ] && [ -d /run/systemd/system ]; then
  if [ "$PG_OK" = "1" ] && [ -f "$APP_DIR/data/pgbin" ]; then
    PGBIN=$(cat "$APP_DIR/data/pgbin")
    cat > /etc/systemd/system/nova-horizon-postgres.service <<EOF
[Unit]
Description=Nova Horizon PostgreSQL (loopback only)
After=network.target
[Service]
Type=forking
User=$RUN_USER
ExecStart=$PGBIN/pg_ctl -D $APP_DIR/data/pgdata -l $APP_DIR/data/postgres.log -w start
ExecStop=$PGBIN/pg_ctl -D $APP_DIR/data/pgdata -m fast stop
Restart=on-failure
[Install]
WantedBy=multi-user.target
EOF
  fi
  cat > /etc/systemd/system/nova-horizon.service <<EOF
[Unit]
Description=Nova Horizon (own instance suite entrance)
After=network.target nova-horizon-postgres.service
Wants=nova-horizon-postgres.service
[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$APP_DIR/.env
ExecStart=$NODE_BIN $APP_DIR/server/server.mjs
Restart=on-failure
RestartSec=3
MemoryMax=1G
[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable nova-horizon >/dev/null 2>&1 || true
  [ "$PG_OK" = "1" ] && systemctl enable nova-horizon-postgres >/dev/null 2>&1 || true
  systemctl restart nova-horizon && STARTED=systemd
fi
if [ -z "$STARTED" ]; then
  cd "$APP_DIR"
  if [ "$RUN_USER" != "$(id -un)" ]; then
    as_run_user sh -c "cd '$APP_DIR' && set -a && . ./.env && set +a && nohup '$NODE_BIN' server/server.mjs >> '$APP_DIR/data/horizon.log' 2>&1 & echo \$! > '$APP_DIR/horizon.pid'"
  else
    set -a; . ./.env; set +a
    nohup "$NODE_BIN" server/server.mjs >> "$APP_DIR/data/horizon.log" 2>&1 &
    echo $! > "$APP_DIR/horizon.pid"
  fi
  STARTED=detached
fi

READY=""
i=0
while [ $i -lt 30 ]; do
  if curl -ksf "https://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then READY=1; break; fi
  i=$((i+1)); sleep 1
done
[ -n "$READY" ] || die "installed but did not answer on https://127.0.0.1:${PORT} - check $APP_DIR/data/horizon.log or: journalctl -u nova-horizon"

log ""
if [ "$PG_OK" = "1" ]; then STORAGE=PostgreSQL; else STORAGE="local JSON, labeled in Suite health"; fi
log "Nova Horizon ${VERSION} is running ($STARTED, storage: $STORAGE)."
log "Open:  https://${LAN_IP}:${PORT}"
log "Create the first administrator there in the web GUI - setup closes permanently after that."
log "First-opener warning: whoever opens that page first can claim the first administrator, so open it yourself now on your trusted network."
