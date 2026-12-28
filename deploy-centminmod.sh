#!/usr/bin/env bash
set -euo pipefail

# One-shot idempotent setup & update script for Eureka Search on a Centmin Mod server.
# Prerequisites:
#   1. DNS A record (grey cloud / DNS-only on Cloudflare) pointing to this server.
#   2. Centmin Mod vhost created with Let's Encrypt HTTPS (centmin -> option 2 -> option 4).
#   3. Docker + Docker Compose v2 installed.
#
# Usage:
#   ./deploy-centminmod.sh <domain> [gateway_port]
# Example:
#   ./deploy-centminmod.sh app.eureka-search.top

DOMAIN="${1:-}"
GATEWAY_PORT="${2:-3000}"

if [[ -z "${DOMAIN}" ]]; then
  echo "Usage: $0 <domain> [gateway_port]"
  echo "Example: $0 app.eureka-search.top"
  exit 1
fi

if [[ "${EUID}" -ne 0 ]]; then
  echo "ERROR: Please run as root (needed to configure Centmin Mod Nginx)."
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${SCRIPT_DIR}"

NGINX_CONF_DIR="/usr/local/nginx/conf"
SSL_CONF="${NGINX_CONF_DIR}/conf.d/${DOMAIN}.ssl.conf"
ZONES_CONF="${NGINX_CONF_DIR}/conf.d/eureka-zones.conf"
PROXY_CONF="${NGINX_CONF_DIR}/eureka-proxy.conf"
CACHE_DIR="/var/cache/nginx/eureka"

echo "==> Checking prerequisites..."
command -v docker >/dev/null 2>&1 || { echo "ERROR: docker not found. Install Docker first."; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "ERROR: 'docker compose' v2 plugin not found."; exit 1; }
command -v python3 >/dev/null 2>&1 || { echo "ERROR: python3 not found."; exit 1; }
command -v openssl >/dev/null 2>&1 || { echo "ERROR: openssl not found."; exit 1; }

if [[ ! -f "${SSL_CONF}" ]]; then
  echo "ERROR: Centmin Mod SSL vhost not found at: ${SSL_CONF}"
  echo "Run 'centmin' -> option 2 (Add Nginx vhost) -> enable Let's Encrypt HTTPS for '${DOMAIN}' first."
  exit 1
fi

# 1. Generate or update .env (preserving existing secrets)
echo "==> Ensuring .env..."
if [[ ! -f .env ]]; then
  TS_KEY="$(openssl rand -hex 24)"
  ADM_KEY="adm_$(openssl rand -hex 24)"
  cat > .env <<EOF
COMPOSE_FILE=docker-compose.yml:docker-compose.centminmod.yml
GATEWAY_PORT=${GATEWAY_PORT}
TYPESENSE_API_KEY=${TS_KEY}
ADMIN_API_KEY=${ADM_KEY}
SENSITIVE_QUERY_DENYLIST=
LOG_LEVEL=info
EOF
  chmod 600 .env
  echo "    Created .env with fresh random TYPESENSE_API_KEY and ADMIN_API_KEY."
else
  if grep -q '^COMPOSE_FILE=' .env; then
    sed -i 's|^COMPOSE_FILE=.*|COMPOSE_FILE=docker-compose.yml:docker-compose.centminmod.yml|' .env
  else
    printf '\nCOMPOSE_FILE=docker-compose.yml:docker-compose.centminmod.yml\n' >> .env
  fi
  if grep -q '^GATEWAY_PORT=' .env; then
    sed -i "s|^GATEWAY_PORT=.*|GATEWAY_PORT=${GATEWAY_PORT}|" .env
  else
    printf 'GATEWAY_PORT=%s\n' "${GATEWAY_PORT}" >> .env
  fi
  chmod 600 .env
  echo "    Updated existing .env (kept existing API keys)."
fi

# 2. Generate gateway/tenants.json if missing (preserving existing file)
echo "==> Ensuring gateway/tenants.json..."
if [[ ! -f gateway/tenants.json ]]; then
  PUB_TOK="pub_demo_$(openssl rand -hex 16)"
  ING_KEY="ing_demo_$(openssl rand -hex 24)"
  cp gateway/tenants.example.json gateway/tenants.json
  sed -i "s|pub_change_me|${PUB_TOK}|g; s|ing_change_me_long_random|${ING_KEY}|g" gateway/tenants.json
  chmod 644 gateway/tenants.json
  echo "    Created gateway/tenants.json with randomized demo tokens (edit with your real WooCommerce tenant)."
else
  chmod 644 gateway/tenants.json
  echo "    Keeping existing gateway/tenants.json."
fi

# 3. Ensure writable backup directory for gateway (UID 1000 = node) and start stack
mkdir -p backups/sqlite
chown -R 1000:1000 backups
chmod 775 backups backups/sqlite

echo "==> Starting Eureka Docker stack (typesense + gateway on 127.0.0.1:${GATEWAY_PORT})..."
docker compose up -d --build

echo "==> Waiting for local gateway /healthz..."
HEALTHY=0
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${GATEWAY_PORT}/healthz" 2>/dev/null | grep -q '"ok":true'; then
    HEALTHY=1
    break
  fi
  sleep 1
done

if [[ "${HEALTHY}" -ne 1 ]]; then
  echo "ERROR: Gateway did not become healthy on http://127.0.0.1:${GATEWAY_PORT}/healthz"
  echo "Inspect logs with: docker compose logs --tail=50 gateway typesense"
  exit 1
fi
echo "    Local gateway is healthy!"

# 4. Configure Centmin Mod Nginx (with backup + automatic rollback if nginx -t fails)
echo "==> Configuring Centmin Mod Nginx for ${DOMAIN}..."
mkdir -p "${CACHE_DIR}"
if id nginx >/dev/null 2>&1; then
  chown -R nginx:nginx "${CACHE_DIR}"
fi

BACKUP_FILE="${SSL_CONF}.bak.$(date +%Y%m%d%H%M%S)"
cp -a "${SSL_CONF}" "${BACKUP_FILE}"
HAD_ZONES=0
[[ -f "${ZONES_CONF}" ]] && HAD_ZONES=1

cat > "${ZONES_CONF}" <<EOF
# Managed by eureka/deploy-centminmod.sh
limit_req_zone \$binary_remote_addr zone=eureka_search:10m rate=10r/s;
limit_req_zone \$binary_remote_addr zone=eureka_events:10m rate=5r/s;
limit_req_zone \$binary_remote_addr zone=eureka_admin:10m rate=2r/s;
proxy_cache_path ${CACHE_DIR} levels=1:2 keys_zone=eureka_edge:10m max_size=100m inactive=2m use_temp_path=off;

upstream eureka_gateway {
  server 127.0.0.1:${GATEWAY_PORT} max_fails=3 fail_timeout=10s;
  keepalive 32;
}
EOF

cat > "${PROXY_CONF}" <<'EOF'
# Managed by eureka/deploy-centminmod.sh
# GDPR Art. 9: never write client IPs or search query strings (?q=...) to disk
access_log off;
client_max_body_size 10m;

# Keep Let's Encrypt webroot renewals working
location ^~ /.well-known/acme-challenge/ {
  default_type "text/plain";
  try_files $uri =404;
}

location = /v1/search {
  limit_req zone=eureka_search burst=30 nodelay;
  limit_req_status 429;
  proxy_pass http://eureka_gateway;
  proxy_http_version 1.1;
  proxy_set_header Connection "";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header Origin $http_origin;
  proxy_connect_timeout 5s;
  proxy_read_timeout 15s;

  # Micro-cache identical hot queries for 30s; key includes Origin so CORS stays exact
  proxy_cache eureka_edge;
  proxy_cache_methods GET HEAD;
  proxy_cache_key "$http_origin|$request_uri";
  proxy_cache_valid 200 30s;
  proxy_cache_lock on;
  proxy_cache_use_stale error timeout updating http_500 http_502 http_503 http_504;
}

location = /v1/events {
  limit_req zone=eureka_events burst=15 nodelay;
  limit_req_status 429;
  proxy_pass http://eureka_gateway;
  proxy_http_version 1.1;
  proxy_set_header Connection "";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header Origin $http_origin;
  proxy_connect_timeout 5s;
  proxy_read_timeout 10s;
}

location ^~ /v1/admin/ {
  limit_req zone=eureka_admin burst=10 nodelay;
  limit_req_status 429;
  proxy_pass http://eureka_gateway;
  proxy_http_version 1.1;
  proxy_set_header Connection "";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_connect_timeout 5s;
  proxy_read_timeout 60s;
}

location / {
  proxy_pass http://eureka_gateway;
  proxy_http_version 1.1;
  proxy_set_header Connection "";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_connect_timeout 5s;
  proxy_read_timeout 120s;
}
EOF

# Safely patch SSL_CONF: leave any port-80 redirect server{} untouched, keep all
# listen/SSL/server_name/root directives in the 443 server{} block, disable
# conflicting default location/php/staticfiles/access_log directives, and include eureka-proxy.conf.
python3 - "${SSL_CONF}" "${PROXY_CONF}" <<'PY'
import re
import sys
from pathlib import Path

ssl_conf_path = Path(sys.argv[1])
proxy_conf = sys.argv[2]
lines = ssl_conf_path.read_text(encoding="utf-8").splitlines(keepends=True)

include_line = f"  include {proxy_conf};\n"
existing_eureka_include = re.compile(r"^\s*include\s+.*eureka-proxy\.conf\s*;")
disable_patterns = [
    re.compile(r"^\s*access_log\b"),
    re.compile(r"^\s*include\s+.*staticfiles\.conf\s*;"),
    re.compile(r"^\s*include\s+.*php\.conf\s*;"),
    re.compile(r"^\s*include\s+.*drop\.conf\s*;"),
    re.compile(r"^\s*include\s+.*pre-staticfiles.*\.conf\s*;"),
    re.compile(r"^\s*include\s+.*autoprotect.*\.conf\s*;"),
    re.compile(r"^\s*include\s+.*errorpage\.conf\s*;"),
]

def patch_ssl_server(block_lines: list[str]) -> list[str]:
    res: list[str] = []
    depth = 0
    skip_location_depth = None
    inserted = False
    for line in block_lines:
        is_comment = line.lstrip().startswith("#")
        if skip_location_depth is not None:
            if not is_comment:
                depth += line.count("{") - line.count("}")
                if depth <= skip_location_depth:
                    skip_location_depth = None
            continue

        if not is_comment:
            if depth == 1 and re.match(r"^\s*location\b", line):
                delta = line.count("{") - line.count("}")
                if delta > 0:
                    skip_location_depth = depth
                    depth += delta
                continue
            if depth == 1 and existing_eureka_include.match(line):
                continue
            if depth == 1 and any(p.match(line) for p in disable_patterns):
                res.append(f"  # [eureka-disabled] {line.lstrip()}")
                continue
            next_depth = depth + line.count("{") - line.count("}")
            if depth == 1 and next_depth == 0 and not inserted:
                if res and res[-1].strip() != "":
                    res.append("\n")
                res.append(include_line)
                inserted = True
            depth = next_depth
        res.append(line)
    return res

out: list[str] = []
i = 0
patched_any = False

while i < len(lines):
    line = lines[i]
    if not line.lstrip().startswith("#") and re.match(r"^\s*server\s*\{", line):
        block = [line]
        depth = line.count("{") - line.count("}")
        i += 1
        while i < len(lines) and depth > 0:
            cur = lines[i]
            block.append(cur)
            if not cur.lstrip().startswith("#"):
                depth += cur.count("{") - cur.count("}")
            i += 1
        block_text = "".join(block)
        if re.search(r"^\s*listen\s+[^;]*\b(443|ssl)\b", block_text, re.MULTILINE):
            out.extend(patch_ssl_server(block))
            patched_any = True
        else:
            out.extend(block)
    else:
        out.append(line)
        i += 1

if not patched_any:
    raise SystemExit(f"ERROR: Could not find an SSL (443) server block in {ssl_conf_path}")

ssl_conf_path.write_text("".join(out), encoding="utf-8")
PY

if ! nginx -t; then
  echo "ERROR: nginx -t failed! Restoring backup ${BACKUP_FILE}..."
  mv -f "${BACKUP_FILE}" "${SSL_CONF}"
  [[ "${HAD_ZONES}" -eq 0 ]] && rm -f "${ZONES_CONF}"
  exit 1
fi

echo "==> Reloading Centmin Mod Nginx..."
if command -v ngxreload >/dev/null 2>&1; then
  ngxreload
else
  nginx -s reload
fi

echo "==> Verifying HTTPS endpoint https://${DOMAIN}/healthz ..."
if curl -fsS "https://${DOMAIN}/healthz" | grep -q '"ok":true'; then
  echo ""
  echo "SUCCESS! Eureka Search is live at https://${DOMAIN}"
  echo "  - Health check : https://${DOMAIN}/healthz"
  echo "  - Admin UI     : https://${DOMAIN}/admin"
  echo "  - Nginx backup : ${BACKUP_FILE}"
  echo "  - Admin key    : $(grep '^ADMIN_API_KEY=' .env | cut -d= -f2-)"
  echo ""
  echo "Next steps:"
  echo "  1. Edit gateway/tenants.json with your WooCommerce store's domain, publicToken, and ingestKey."
  echo "  2. Run: docker compose restart gateway"
  echo "  3. Future code updates: git pull && docker compose up -d --build"
else
  echo "WARNING: Local gateway is healthy and Nginx reloaded, but https://${DOMAIN}/healthz did not return ok:true."
  echo "Check DNS propagation (dig +short ${DOMAIN}) and Nginx error log (/home/nginx/domains/${DOMAIN}/log/error.log)."
  exit 1
fi
