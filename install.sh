#!/bin/sh
# Nova Horizon one-click installer — its own instance, on NovaCloud
# infrastructure, separate from the NovaCloud console.
#
# One paste on a bare container/host (see README) installs everything:
# curl/ca-certificates if missing, the verified prebuilt Nova Horizon
# bundle from GitHub Releases when published (no build on this machine),
# otherwise the version-checked source archive from GitHub carrying the
# committed prebuilt frontend in release-dist/ (still no frontend build
# on this machine; production dependencies are always installed fresh
# with npm ci in a staging directory, never reused from a previous
# version), Node.js 22 if missing, PostgreSQL
# if the package manager offers it, a self-signed HTTPS certificate,
# generated secrets, and a service. Then open the printed https:// URL
# and create the first administrator in the web GUI. No install token,
# no seeded-admin prompt, no Docker, no preinstalled Node.js.
# Fits a small container: prebuilt bundle, Node capped at 512 MB heap,
# PostgreSQL tuned small (64 MB shared buffers, 20 connections).
#
# Upgrades are staged and verified before the running install is
# touched: dependencies are installed and imported in staging, an
# existing PostgreSQL database must answer a timed SELECT 1, and the
# previous code is snapshotted to .rollback-prev/. Data, certificates
# and secrets are never deleted. If the new version does not answer
# its health check, the previous version is restored and restarted,
# and the tail of the service log is printed.
set -eu

VERSION="0.11.7"
REPO="Ceyeberkepp/novahorizon"
APP_DIR="${HORIZON_HOME:-/opt/nova-horizon}"
WANTED_PORT="${PORT:-3000}"
NODE_VERSION="22.14.0"
BUNDLE="nova-horizon-${VERSION}.tar.gz"
BASE_URL="${HORIZON_DOWNLOAD_BASE:-https://github.com/${REPO}/releases/download/v${VERSION}}"
INSTALL_LOG="$APP_DIR/data/install.log"
SERVICE_LOG="$APP_DIR/data/horizon.log"
BACKUP_DIR="$APP_DIR/.rollback-prev"
HAD_PREVIOUS=0
STARTED=""
PG_OK=0
DB_URL=""
PORT="$WANTED_PORT"
RUN_USER=$(id -un)
NODE_BIN=""

log() {
  printf '%s\n' "$*"
  if [ -d "$APP_DIR/data" ]; then
    printf '%s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z' 2>/dev/null || echo now)" "$*" >> "$INSTALL_LOG" 2>/dev/null || true
  fi
}
print_log_tail() {
  if [ -f "$SERVICE_LOG" ]; then
    printf '%s\n' "--- last lines of $SERVICE_LOG ---" >&2
    tail -n 50 "$SERVICE_LOG" >&2 || true
    printf '%s\n' "--- end of $SERVICE_LOG (full installer log: $INSTALL_LOG) ---" >&2
  fi
  if command -v journalctl >/dev/null 2>&1; then
    printf '%s\n' "systemd log: journalctl -u nova-horizon -n 50" >&2
  fi
}
die() {
  printf 'Nova Horizon install failed: %s\n' "$*" >&2
  if [ -d "$APP_DIR/data" ]; then
    printf '%s FAILED: %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z' 2>/dev/null || echo now)" "$*" >> "$INSTALL_LOG" 2>/dev/null || true
  fi
  print_log_tail
  exit 1
}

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
touch "$INSTALL_LOG" "$SERVICE_LOG" 2>/dev/null || true
log "Nova Horizon ${VERSION} installer starting (app dir: $APP_DIR)."
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT INT TERM

if command -v node >/dev/null 2>&1; then
  MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
  [ "$MAJOR" -ge 20 ] 2>/dev/null && NODE_BIN=$(command -v node)
fi
if [ -z "$NODE_BIN" ] && [ -x "$APP_DIR/runtime/node/bin/node" ]; then
  MAJOR=$("$APP_DIR/runtime/node/bin/node" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
  [ "$MAJOR" -ge 20 ] 2>/dev/null && NODE_BIN="$APP_DIR/runtime/node/bin/node"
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

# --- Download (bundle first, version-checked source archive fallback) ---
SOURCE_MODE=0
if [ -n "${HORIZON_BUNDLE_FILE:-}" ]; then
  cp "$HORIZON_BUNDLE_FILE" "$TMP/$BUNDLE"
  [ -f "${HORIZON_BUNDLE_FILE}.sha256" ] && cp "${HORIZON_BUNDLE_FILE}.sha256" "$TMP/$BUNDLE.sha256" || true
else
  log "Downloading Nova Horizon ${VERSION}..."
  if curl -fsSL --connect-timeout 15 --max-time 300 "${BASE_URL}/${BUNDLE}" -o "$TMP/$BUNDLE" \
      && curl -fsSL --connect-timeout 15 --max-time 60 "${BASE_URL}/${BUNDLE}.sha256" -o "$TMP/$BUNDLE.sha256"; then
    log "Release bundle downloaded."
  else
    # No published release bundle for this version: fall back to the
    # GitHub source archive, which carries the committed prebuilt
    # frontend (release-dist/). The archive version must match this
    # installer exactly or nothing is installed.
    SOURCE_MODE=1
    SOURCE_REF="${HORIZON_SOURCE_REF:-main}"
    log "No release bundle for ${VERSION}; downloading the version-checked source archive (${SOURCE_REF})..."
    curl -fsSL --connect-timeout 15 --max-time 300 "${HORIZON_SOURCE_URL:-https://codeload.github.com/${REPO}/tar.gz/${SOURCE_REF}}" -o "$TMP/$BUNDLE" \
      || die "source archive download failed for ${REPO}@${SOURCE_REF}; existing install untouched"
    rm -f "$TMP/$BUNDLE.sha256"
  fi
fi
if [ -f "$TMP/$BUNDLE.sha256" ]; then
  EXPECTED=$(awk '{print $1}' "$TMP/$BUNDLE.sha256")
  ACTUAL=$(openssl dgst -sha256 "$TMP/$BUNDLE" | awk '{print $NF}')
  [ "$EXPECTED" = "$ACTUAL" ] || die "bundle checksum mismatch; nothing installed, existing install untouched"
  log "Bundle checksum verified."
fi

# --- Stage and verify before touching the running install ---
mkdir -p "$TMP/extract"
tar -xzf "$TMP/$BUNDLE" -C "$TMP/extract" || die "downloaded archive could not be extracted; existing install untouched"
SRC="$TMP/extract"
[ -f "$SRC/package.json" ] || SRC=$(find "$TMP/extract" -maxdepth 2 -name package.json -exec dirname {} \; | head -1)
[ -n "$SRC" ] && [ -f "$SRC/server/server.mjs" ] || die "bundle does not contain the Nova Horizon server; existing install untouched"
FOUND_VERSION=$("$NODE_BIN" -p "require(process.argv[1]).version" "$SRC/package.json" 2>/dev/null || echo "")
[ "$FOUND_VERSION" = "$VERSION" ] \
  || die "downloaded archive is Nova Horizon ${FOUND_VERSION:-unknown}, this installer is ${VERSION}; nothing installed, existing install untouched"
if [ "$SOURCE_MODE" = "1" ]; then
  [ -f "$SRC/release-dist/index.html" ] \
    || die "source archive has no committed prebuilt frontend (release-dist/); nothing installed, existing install untouched"
  log "Source archive version ${FOUND_VERSION} verified; using its prebuilt frontend."
fi

STAGED="$TMP/staged"
mkdir -p "$STAGED"
cp -R "$SRC/server" "$STAGED/server"
[ -d "$SRC/public" ] && cp -R "$SRC/public" "$STAGED/public"
for f in package.json package-lock.json LICENSE README.md install.sh bootstrap.sh; do
  [ -f "$SRC/$f" ] && cp "$SRC/$f" "$STAGED/$f"
done
if [ "$SOURCE_MODE" = "1" ]; then
  cp -R "$SRC/release-dist" "$STAGED/dist"
  # Icons/manifest ship in public/ in the source archive; the server
  # serves them from dist/.
  [ -d "$SRC/public" ] && cp -R "$SRC/public/." "$STAGED/dist/"
elif [ -d "$SRC/dist" ]; then
  cp -R "$SRC/dist" "$STAGED/dist"
  [ -d "$SRC/public" ] && cp -R "$SRC/public/." "$STAGED/dist/" 2>/dev/null || true
else
  die "bundle has no frontend (dist/); nothing installed, existing install untouched"
fi
[ -d "$SRC/node_modules" ] && cp -R "$SRC/node_modules" "$STAGED/node_modules"

npm_ci_in() {
  # $1 = directory. Always a clean production install from the lockfile;
  # never reuse node_modules from a previous version (a new dependency
  # such as uqr would be missing and the server would crash-loop).
  NPM_CLI="$(dirname "$(dirname "$NODE_BIN")")/lib/node_modules/npm/bin/npm-cli.js"
  [ -f "$NPM_CLI" ] || NPM_CLI="/usr/lib/node_modules/npm/bin/npm-cli.js"
  log "Installing production dependencies with npm ci (no frontend build on this machine)..."
  if command -v npm >/dev/null 2>&1; then
    (cd "$1" && NODE_OPTIONS=--max-old-space-size=512 npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
  elif [ -f "$NPM_CLI" ]; then
    (cd "$1" && NODE_OPTIONS=--max-old-space-size=512 "$NODE_BIN" "$NPM_CLI" ci --omit=dev --ignore-scripts --no-audit --no-fund)
  else
    log "npm was not found; cannot install production dependencies"
    return 1
  fi
}
verify_staged() {
  # Syntax-check the server and actually import every runtime dependency
  # the server needs, in staging, before anything live is replaced.
  "$NODE_BIN" --check "$STAGED/server/server.mjs" 2>>"$INSTALL_LOG" || return 1
  (cd "$STAGED" && "$NODE_BIN" --input-type=module -e \
    "await import('uqr'); await import('pg'); console.log('dependencies import OK');" \
    >>"$INSTALL_LOG" 2>&1)
}
if [ "$SOURCE_MODE" = "1" ]; then
  # Source mode: npm ci ALWAYS, even if a previous install already has
  # some node_modules (e.g. pg) — that reuse is what broke upgrades.
  rm -rf "$STAGED/node_modules"
  npm_ci_in "$STAGED" || die "production dependency install (npm ci) failed in staging; existing install untouched"
  verify_staged || die "staged Nova Horizon ${VERSION} failed dependency import verification; existing install untouched"
else
  if ! verify_staged; then
    log "Bundled dependencies incomplete; reinstalling them with npm ci in staging..."
    rm -rf "$STAGED/node_modules"
    npm_ci_in "$STAGED" || die "production dependency install (npm ci) failed in staging; existing install untouched"
    verify_staged || die "staged Nova Horizon ${VERSION} failed dependency import verification; existing install untouched"
  fi
fi
log "Staged Nova Horizon ${VERSION} verified (server syntax + uqr/pg imports)."

# --- Service user (before PostgreSQL or file ownership work) ---
if [ "$(id -u)" = "0" ]; then
  if ! id nova-horizon >/dev/null 2>&1; then
    useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin nova-horizon 2>/dev/null \
      || adduser -S -H -h "$APP_DIR" -s /sbin/nologin nova-horizon 2>/dev/null || true
  fi
  id nova-horizon >/dev/null 2>&1 && RUN_USER=nova-horizon
fi
chown "$RUN_USER" "$APP_DIR" 2>/dev/null || true
as_run_user() {
  if [ "$RUN_USER" != "$(id -un)" ]; then
    if command -v runuser >/dev/null 2>&1; then runuser -u "$RUN_USER" -- "$@";
    else su -s /bin/sh "$RUN_USER" -c '"$@"' sh "$@"; fi
  else "$@"; fi
}

db_verify() {
  # $1 = DATABASE_URL. Timed SELECT 1 using the staged pg driver;
  # never hangs the installer on a dead database.
  (cd "$STAGED" && HORIZON_VERIFY_DB_URL="$1" "$NODE_BIN" --input-type=module -e '
    const { default: pg } = await import("pg");
    const pool = new pg.Pool({
      connectionString: process.env.HORIZON_VERIFY_DB_URL,
      connectionTimeoutMillis: 5000,
      query_timeout: 5000,
      max: 1,
    });
    try {
      await Promise.race([
        pool.query("SELECT 1"),
        new Promise((_, reject) => setTimeout(() => reject(new Error("database verify timed out after 8s")), 8000)),
      ]);
      console.log("database SELECT 1 OK");
    } finally {
      await pool.end().catch(() => {});
    }
  ' >>"$INSTALL_LOG" 2>&1)
}
find_pgbin() {
  if [ -f "$APP_DIR/data/pgbin" ]; then cat "$APP_DIR/data/pgbin"; return 0; fi
  _initdb=$(command -v initdb 2>/dev/null || ls /usr/lib/postgresql/*/bin/initdb 2>/dev/null | sort -V | tail -1)
  [ -n "$_initdb" ] && dirname "$_initdb"
  return 0
}
try_start_local_postgres() {
  _pgbin=$(find_pgbin)
  if [ -n "$_pgbin" ] && [ -x "$_pgbin/pg_ctl" ] && [ -f "$APP_DIR/data/pgdata/PG_VERSION" ]; then
    log "Trying to start the existing local PostgreSQL cluster in $APP_DIR/data/pgdata..."
    chown -R "$RUN_USER" "$APP_DIR/data" 2>/dev/null || true
    as_run_user "$_pgbin/pg_ctl" -D "$APP_DIR/data/pgdata" -l "$APP_DIR/data/postgres.log" -w -t 20 start >>"$INSTALL_LOG" 2>&1 || true
  fi
}

# --- Verify an existing database before replacing anything ---
EXISTING_DB=0
if [ -f "$APP_DIR/.env" ] && grep -q '^DATABASE_URL=postgres' "$APP_DIR/.env"; then
  DB_URL=$(grep '^DATABASE_URL=' "$APP_DIR/.env" | cut -d= -f2-)
  EXISTING_DB=1
  log "Existing PostgreSQL configuration found; verifying it answers (timed SELECT 1)..."
  if ! db_verify "$DB_URL"; then
    try_start_local_postgres
    if ! db_verify "$DB_URL"; then
      die "existing PostgreSQL did not answer a timed SELECT 1; nothing was replaced and data in $APP_DIR/data is untouched. Check $APP_DIR/data/postgres.log, fix PostgreSQL, then re-run the installer."
    fi
  fi
  PG_OK=1
  log "Existing PostgreSQL verified."
fi

# --- Snapshot previous code for rollback (data/certs/.env preserved) ---
if [ -f "$APP_DIR/server/server.mjs" ]; then
  HAD_PREVIOUS=1
  log "Snapshotting previous install to $BACKUP_DIR for rollback (data untouched)..."
  rm -rf "$BACKUP_DIR"
  mkdir -p "$BACKUP_DIR"
  for d in dist server node_modules public; do
    [ -d "$APP_DIR/$d" ] && cp -R "$APP_DIR/$d" "$BACKUP_DIR/$d"
  done
  for f in package.json package-lock.json LICENSE README.md install.sh bootstrap.sh .env; do
    [ -f "$APP_DIR/$f" ] && cp "$APP_DIR/$f" "$BACKUP_DIR/$f"
  done
fi

stop_service() {
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet nova-horizon 2>/dev/null; then
    systemctl stop nova-horizon 2>/dev/null || true
  fi
  if [ -f "$APP_DIR/horizon.pid" ]; then
    _pid=$(cat "$APP_DIR/horizon.pid" 2>/dev/null || echo "")
    if [ -n "$_pid" ] && kill -0 "$_pid" 2>/dev/null; then
      kill "$_pid" 2>/dev/null || true
      _i=0
      while [ $_i -lt 10 ] && kill -0 "$_pid" 2>/dev/null; do _i=$((_i+1)); sleep 1; done
      kill -9 "$_pid" 2>/dev/null || true
    fi
    rm -f "$APP_DIR/horizon.pid"
  fi
}

# --- Swap staged code in (only now is the live install touched) ---
stop_service
for d in dist server node_modules public; do rm -rf "$APP_DIR/$d"; done
cp -R "$STAGED/." "$APP_DIR/"
chmod +x "$APP_DIR/install.sh" 2>/dev/null || true
log "Nova Horizon ${VERSION} code installed in $APP_DIR (data, certs and secrets preserved)."

# --- PostgreSQL for a fresh install (existing verified above) ---
if [ "$EXISTING_DB" = "0" ] && [ "${HORIZON_PG:-auto}" != "off" ]; then
  if ! command -v initdb >/dev/null 2>&1 && ! ls /usr/lib/postgresql/*/bin/initdb >/dev/null 2>&1; then
    log "Installing PostgreSQL..."
    case "$PM" in
      apt) pm_install postgresql || true ;;
      dnf|yum) pm_install postgresql-server || true ;;
      apk) pm_install postgresql postgresql-contrib || true ;;
    esac
  fi
  PGBIN=$(find_pgbin)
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
    as_run_user "$PGBIN/pg_ctl" -D "$PGDATA" -l "$APP_DIR/data/postgres.log" -w -t 20 start >>"$INSTALL_LOG" 2>&1 || true
    if as_run_user "$PGBIN/pg_isready" -h 127.0.0.1 -p "$PG_PORT" -t 5 >/dev/null 2>&1; then
      if ! as_run_user env PGCONNECT_TIMEOUT=5 "$PGBIN/psql" -h 127.0.0.1 -p "$PG_PORT" -U horizon -d postgres -tc \
          "SELECT 1 FROM pg_database WHERE datname='novahorizon'" 2>>"$INSTALL_LOG" | grep -q 1; then
        as_run_user "$PGBIN/createdb" -h 127.0.0.1 -p "$PG_PORT" -U horizon novahorizon >>"$INSTALL_LOG" 2>&1 || true
      fi
      DB_URL="postgres://horizon@127.0.0.1:${PG_PORT}/novahorizon"
      if db_verify "$DB_URL"; then
        PG_OK=1; log "PostgreSQL ready and verified on 127.0.0.1:${PG_PORT} (loopback only)."
        printf '%s\n' "$PGBIN" > "$APP_DIR/data/pgbin"
      else
        DB_URL=""
        log "PostgreSQL started but did not pass a timed SELECT 1; Horizon will use its labeled local JSON storage instead."
      fi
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

# If an unrelated process now owns the recorded port, move to the next
# free port and record it, instead of crash-looping on EADDRINUSE.
FREE_PORT=$("$NODE_BIN" -e 'const n=require("net");let p=Number(process.argv[1]);const t=()=>{const s=n.createServer();s.once("error",()=>{p++;if(p>Number(process.argv[1])+50){console.log(process.argv[1]);return}t()});s.listen(p,"0.0.0.0",()=>s.close(()=>console.log(p)))};t()' "$PORT")
if [ "$FREE_PORT" != "$PORT" ]; then
  log "Port $PORT is in use by another process; Nova Horizon will use free port $FREE_PORT and record it in .env."
  PORT="$FREE_PORT"
  grep -v '^PORT=' "$APP_DIR/.env" > "$TMP/env.new" || true
  printf 'PORT=%s\n' "$PORT" >> "$TMP/env.new"
  cat "$TMP/env.new" > "$APP_DIR/.env"
fi
chown -R "$RUN_USER" "$APP_DIR" 2>/dev/null || true
chmod 600 "$APP_DIR/.env" "$KEY" 2>/dev/null || true
touch "$SERVICE_LOG" "$INSTALL_LOG" 2>/dev/null || true
chown "$RUN_USER" "$SERVICE_LOG" "$INSTALL_LOG" 2>/dev/null || true

start_service() {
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
    systemctl daemon-reload || return 1
    systemctl enable nova-horizon >/dev/null 2>&1 || true
    [ "$PG_OK" = "1" ] && systemctl enable nova-horizon-postgres >/dev/null 2>&1 || true
    if systemctl restart nova-horizon; then STARTED=systemd; return 0; fi
    return 1
  fi
  if [ "$RUN_USER" != "$(id -un)" ]; then
    as_run_user sh -c "cd '$APP_DIR' && set -a && . ./.env && set +a && nohup '$NODE_BIN' server/server.mjs >> '$SERVICE_LOG' 2>&1 & echo \$! > '$APP_DIR/horizon.pid'" || return 1
  else
    (cd "$APP_DIR" && set -a && . ./.env && set +a && nohup "$NODE_BIN" server/server.mjs >> "$SERVICE_LOG" 2>&1 & echo $! > "$APP_DIR/horizon.pid") || return 1
  fi
  STARTED=detached
  return 0
}

health_check() {
  # $1 = seconds to wait. Ready means answering /api/health, not merely
  # a running process.
  _wait="${1:-60}"
  _i=0
  while [ $_i -lt "$_wait" ]; do
    if curl -ksf --connect-timeout 2 --max-time 3 "https://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1 \
        || curl -sf --connect-timeout 2 --max-time 3 "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
      return 0
    fi
    _i=$((_i+1)); sleep 1
  done
  return 1
}

rollback() {
  log "Rolling back to the previous Nova Horizon install in $BACKUP_DIR (data untouched)..."
  stop_service
  for d in dist server node_modules public; do
    rm -rf "$APP_DIR/$d"
    [ -d "$BACKUP_DIR/$d" ] && cp -R "$BACKUP_DIR/$d" "$APP_DIR/$d"
  done
  for f in package.json package-lock.json LICENSE README.md install.sh bootstrap.sh; do
    [ -f "$BACKUP_DIR/$f" ] && cp "$BACKUP_DIR/$f" "$APP_DIR/$f"
  done
  if [ -f "$BACKUP_DIR/.env" ]; then
    cp "$BACKUP_DIR/.env" "$APP_DIR/.env"
    PORT=$(grep '^PORT=' "$APP_DIR/.env" | cut -d= -f2)
    [ -n "$PORT" ] || PORT="$WANTED_PORT"
  fi
  chown -R "$RUN_USER" "$APP_DIR" 2>/dev/null || true
  chmod 600 "$APP_DIR/.env" "$KEY" 2>/dev/null || true
  if start_service && health_check 30; then
    log "Rollback complete: previous version is answering on port $PORT again."
    return 0
  fi
  log "Rollback restored the previous code but it did not answer on port $PORT within 30s."
  return 1
}

log "Starting Nova Horizon ${VERSION} on port $PORT..."
if ! start_service; then
  if [ "$HAD_PREVIOUS" = "1" ]; then
    rollback || true
    die "Nova Horizon ${VERSION} service failed to start; previous version restored from $BACKUP_DIR. Data in $APP_DIR/data was not deleted."
  fi
  die "Nova Horizon ${VERSION} service failed to start. Data in $APP_DIR/data was not deleted."
fi
if ! health_check 60; then
  if [ "$HAD_PREVIOUS" = "1" ]; then
    rollback || true
    die "Nova Horizon ${VERSION} did not answer https://127.0.0.1:${PORT}/api/health within 60s; previous version restored from $BACKUP_DIR. Data in $APP_DIR/data was not deleted."
  fi
  stop_service
  die "Nova Horizon ${VERSION} did not answer https://127.0.0.1:${PORT}/api/health within 60s. Data in $APP_DIR/data was not deleted."
fi

log ""
if [ "$PG_OK" = "1" ]; then STORAGE=PostgreSQL; else STORAGE="local JSON, labeled in Suite health"; fi
log "Nova Horizon ${VERSION} is running and answering its health check ($STARTED, storage: $STORAGE)."
log "Open:  https://${LAN_IP}:${PORT}"
log "Create the first administrator there in the web GUI - setup closes permanently after that."
log "First-opener warning: whoever opens that page first can claim the first administrator, so open it yourself now on your trusted network."
