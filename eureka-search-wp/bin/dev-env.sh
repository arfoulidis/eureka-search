#!/usr/bin/env bash
# Local dev stack without Docker/MySQL: Typesense binary + gateway (tsx) + WordPress/WooCommerce on SQLite.
# Everything lands in ./.dev (gitignored). Usage:
#   eureka-search-wp/bin/dev-env.sh setup     # download + install once
#   eureka-search-wp/bin/dev-env.sh start     # typesense :8108, gateway :3000
#   eureka-search-wp/bin/dev-env.sh stop
#   eureka-search-wp/bin/dev-env.sh wp <args> # wp-cli against the dev site
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DEV="$ROOT/.dev"
TS_VERSION=29.0
TS_KEY=dev-typesense-key
WP_DIR="$DEV/wp"
WP="php -d memory_limit=1024M $DEV/wp-cli.phar --path=$WP_DIR"

os_arch() {
  local os arch
  os=$(uname -s | tr '[:upper:]' '[:lower:]')
  arch=$(uname -m); [ "$arch" = "x86_64" ] && arch=amd64; [ "$arch" = "aarch64" ] && arch=arm64
  echo "$os-$arch"
}

setup() {
  mkdir -p "$DEV/typesense-data" "$DEV/logs"
  if [ ! -x "$DEV/typesense-server" ]; then
    curl -fsSL "https://dl.typesense.org/releases/$TS_VERSION/typesense-server-$TS_VERSION-$(os_arch).tar.gz" | tar -xz -C "$DEV"
  fi
  [ -f "$DEV/wp-cli.phar" ] || curl -fsSL -o "$DEV/wp-cli.phar" https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar

  cat > "$DEV/tenants.json" <<'JSON'
[{ "id": "dev", "publicToken": "pub_dev", "ingestKey": "ing_dev", "origins": ["http://localhost:8888"], "active": true }]
JSON

  if [ ! -f "$WP_DIR/wp-config.php" ]; then
    mkdir -p "$WP_DIR"
    $WP core download --skip-content --quiet
    mkdir -p "$WP_DIR/wp-content/plugins" "$WP_DIR/wp-content/themes"
    # SQLite drop-in
    curl -fsSL -o "$DEV/sqlite.zip" https://downloads.wordpress.org/plugin/sqlite-database-integration.latest-stable.zip
    unzip -qo "$DEV/sqlite.zip" -d "$WP_DIR/wp-content/plugins"
    sed "s#{SQLITE_IMPLEMENTATION_FOLDER_PATH}#$WP_DIR/wp-content/plugins/sqlite-database-integration#; s#{SQLITE_PLUGIN}#sqlite-database-integration/load.php#" \
      "$WP_DIR/wp-content/plugins/sqlite-database-integration/db.copy" > "$WP_DIR/wp-content/db.php"
    $WP config create --dbname=wp --dbuser=x --dbpass=x --dbhost=localhost --skip-check --quiet
    $WP config set EUREKA_SEARCH_URL http://127.0.0.1:3000
    $WP config set EUREKA_SEARCH_INGEST_KEY ing_dev
    $WP config set EUREKA_SEARCH_PUBLIC_KEY pub_dev
    $WP config set DISABLE_WP_CRON true --raw
    $WP core install --url=http://localhost:8888 --title="Eureka Dev" --admin_user=admin --admin_password=admin --admin_email=dev@example.com --skip-email --quiet
    $WP theme install storefront --activate --quiet
    $WP plugin install woocommerce --activate --quiet
    ln -sfn "$ROOT/eureka-search-wp" "$WP_DIR/wp-content/plugins/eureka-search"
    $WP plugin activate eureka-search
  fi
  (cd "$ROOT/gateway" && [ -d node_modules ] || npm ci)
  echo "setup ok"
}

start() {
  mkdir -p "$DEV/logs"
  if ! curl -fs localhost:8108/health >/dev/null 2>&1; then
    nohup "$DEV/typesense-server" --data-dir "$DEV/typesense-data" --api-key "$TS_KEY" --listen-port 8108 --enable-cors >"$DEV/logs/typesense.log" 2>&1 &
    echo $! > "$DEV/typesense.pid"
    for _ in $(seq 1 30); do curl -fs localhost:8108/health >/dev/null 2>&1 && break; sleep 0.5; done
  fi
  if ! curl -fs localhost:3000/healthz >/dev/null 2>&1; then
    (cd "$ROOT/gateway" && TYPESENSE_API_KEY=$TS_KEY TENANTS_FILE="$DEV/tenants.json" LOG_LEVEL=warn nohup npx tsx src/server.ts >"$DEV/logs/gateway.log" 2>&1 & echo $! > "$DEV/gateway.pid")
    for _ in $(seq 1 30); do curl -fs localhost:3000/healthz >/dev/null 2>&1 && break; sleep 0.5; done
  fi
  curl -fs localhost:3000/healthz && echo " gateway up"
}

stop() {
  for p in gateway typesense; do
    [ -f "$DEV/$p.pid" ] && kill "$(cat "$DEV/$p.pid")" 2>/dev/null || true
    rm -f "$DEV/$p.pid"
  done
  pkill -f "tsx src/server.ts" 2>/dev/null || true
}

cmd=${1:-}; shift || true
case "$cmd" in
  setup) setup ;;
  start) start ;;
  stop) stop ;;
  wp) $WP "$@" ;;
  *) echo "usage: $0 setup|start|stop|wp <args>"; exit 1 ;;
esac
