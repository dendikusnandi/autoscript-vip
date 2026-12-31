#!/bin/bash
# Deploy web lisensi autoscript-vip ke VPS (nginx 2083 TLS + systemd).
# Jalankan sebagai root dari folder lisensi/ setelah "npm run build":
#   LICENSE_ADMIN_PASSWORD='...' LICENSE_CF_AUTH_EMAIL='...' LICENSE_CF_API_KEY_FILE=/etc/deristaku/cf-global.key bash deploy/install.sh
set -euo pipefail

APP_DIR="${LICENSE_APP_DIR:-/opt/autoscript-license}"
DATA_DIR="${LICENSE_DATA_DIR:-/var/lib/autoscript-license}"
ETC_DIR="${LICENSE_ETC_DIR:-/etc/autoscript-license}"
SSL_DIR="/etc/ssl/autoscript-license"
NGINX_CONF="/etc/nginx/deristaku.d/autoscript-license.conf"
UNIT="/etc/systemd/system/autoscript-license.service"
PORT="${SERVER_PORT:-8090}"
PUBLIC_PORT="${LICENSE_PUBLIC_PORT:-2083}"
USER_HOST="${LICENSE_USER_HOST:-user.own.web.id}"
ADMIN_HOST="${LICENSE_ADMIN_HOST:-admins.own.web.id}"
CF_KEY_FILE="${LICENSE_CF_API_KEY_FILE:-/etc/deristaku/cf-global.key}"

if [[ $EUID -ne 0 ]]; then echo "Jalankan sebagai root." >&2; exit 1; fi
if [[ ! -f dist/server/server/index.js || ! -f dist/web/index.html ]]; then
  echo "dist/ belum ada. Jalankan 'npm run build' dulu." >&2; exit 1
fi
if [[ -z "${LICENSE_ADMIN_PASSWORD:-}" ]]; then
  echo "LICENSE_ADMIN_PASSWORD wajib diisi lewat environment." >&2; exit 1
fi
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)' \
  || { echo "Butuh Node.js >= 22.13 (node:sqlite)." >&2; exit 1; }
if [[ ! -f "$CF_KEY_FILE" && -z "${LICENSE_CF_API_TOKEN:-}" ]]; then
  echo "Butuh $CF_KEY_FILE (global API key) atau LICENSE_CF_API_TOKEN." >&2; exit 1
fi

mkdir -p "$APP_DIR" "$DATA_DIR" "$ETC_DIR" "$SSL_DIR"
chmod 700 "$ETC_DIR"

if [[ "$(pwd -P)" != "$(cd "$APP_DIR" && pwd -P)" ]]; then
  cp -a dist package.json package-lock.json deploy "$APP_DIR/"
fi
(cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund)

if [[ ! -f "$SSL_DIR/origin.crt" ]]; then
  openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \
    -keyout "$SSL_DIR/origin.key" -out "$SSL_DIR/origin.crt" \
    -subj "/CN=$USER_HOST" -addext "subjectAltName=DNS:$USER_HOST,DNS:$ADMIN_HOST"
  chmod 600 "$SSL_DIR/origin.key"
fi

ENV_FILE="$ETC_DIR/license.env"
SECRET="$(openssl rand -hex 32)"
{
  echo "SERVER_PORT=$PORT"
  echo "LICENSE_HOST=127.0.0.1"
  echo "LICENSE_DATA_DIR=$DATA_DIR"
  echo "LICENSE_WEB_DIST=$APP_DIR/dist/web"
  echo "LICENSE_USER_HOST=$USER_HOST"
  echo "LICENSE_ADMIN_HOST=$ADMIN_HOST"
  echo "LICENSE_COOKIE_SECURE=1"
  echo "LICENSE_SESSION_SECRET=$SECRET"
  echo "LICENSE_ADMIN_PASSWORD=$LICENSE_ADMIN_PASSWORD"
  if [[ -n "${LICENSE_CF_API_TOKEN:-}" ]]; then
    echo "LICENSE_CF_API_TOKEN=$LICENSE_CF_API_TOKEN"
  else
    echo "LICENSE_CF_AUTH_EMAIL=${LICENSE_CF_AUTH_EMAIL:-derista.id.official@gmail.com}"
    echo "LICENSE_CF_API_KEY_FILE=$CF_KEY_FILE"
  fi
  echo "LICENSE_SEED_DOMAINS=${LICENSE_SEED_DOMAINS:-own.web.id,dendikusnandi.my.id,dendikusnandi.tech}"
} > "$ENV_FILE"
chmod 600 "$ENV_FILE"

cat > "$NGINX_CONF" <<EOF
# Web lisensi autoscript-vip (user & admin)
server {
    listen $PUBLIC_PORT ssl http2;
    listen [::]:$PUBLIC_PORT ssl http2;
    server_name $USER_HOST $ADMIN_HOST;

    ssl_certificate     $SSL_DIR/origin.crt;
    ssl_certificate_key $SSL_DIR/origin.key;

    client_max_body_size 2m;
    access_log /var/log/nginx/autoscript-license.access.log;
    error_log  /var/log/nginx/autoscript-license.error.log;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header CF-Connecting-IP \$http_cf_connecting_ip;
        proxy_read_timeout 30s;
    }
}
EOF

cat > "$UNIT" <<EOF
[Unit]
Description=Autoscript VIP License Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/node $APP_DIR/dist/server/server/index.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

nginx -t
systemctl daemon-reload
systemctl enable autoscript-license >/dev/null
systemctl restart autoscript-license
systemctl reload nginx
sleep 1
systemctl --no-pager --lines=5 status autoscript-license
curl -fsS "http://127.0.0.1:$PORT/api/meta" >/dev/null && echo "OK: server lisensi aktif di 127.0.0.1:$PORT (publik port $PUBLIC_PORT)"
