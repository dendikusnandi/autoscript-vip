#!/usr/bin/env bash
# Installer Panel Derista Manager untuk VPS Ubuntu (nginx + Node.js + systemd).
# Idempotent: aman dijalankan ulang, database & password lama tidak ditimpa.
#
# Pemakaian (sebagai root, dari folder proyek):
#   sudo bash deploy/install.sh
#
# Variabel opsional:
#   PANEL_PORT=8080 PANEL_DOMAIN=derista.dendikusnandi.my.id \
#   VPS_IP=157.15.125.110 DEFAULT_ZONE=dendikusnandi.my.id \
#   DERISTA_ADMIN_PASSWORD=... CLOUDFLARE_API_TOKEN=... bash deploy/install.sh

set -euo pipefail

APP_DIR=/opt/derista
DATA_DIR=/var/lib/derista
ENV_DIR=/etc/derista
ENV_FILE="$ENV_DIR/derista.env"
env_existing() {
  [ -f "$ENV_FILE" ] || return 0
  grep "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2- || true
}
PANEL_PORT="${PANEL_PORT:-$(env_existing PORT)}"
PANEL_PORT="${PANEL_PORT:-8080}"
PANEL_NGINX_HTTP_PORT="${PANEL_NGINX_HTTP_PORT:-$(env_existing DERISTA_NGINX_HTTP_PORT)}"
PANEL_NGINX_HTTP_PORT="${PANEL_NGINX_HTTP_PORT:-80}"
PANEL_NGINX_HTTPS_PORT="${PANEL_NGINX_HTTPS_PORT:-$(env_existing DERISTA_NGINX_HTTPS_PORT)}"
PANEL_NGINX_HTTPS_PORT="${PANEL_NGINX_HTTPS_PORT:-443}"
VPS_IP="${VPS_IP:-$(env_existing DERISTA_VPS_IP)}"
VPS_IP="${VPS_IP:-157.15.125.110}"
PANEL_DOMAIN="${PANEL_DOMAIN:-$(env_existing DERISTA_PANEL_DOMAIN)}"
PANEL_DOMAIN="${PANEL_DOMAIN:-derista.dendikusnandi.my.id}"
DEFAULT_ZONE="${DEFAULT_ZONE:-$(env_existing DERISTA_DEFAULT_ZONE)}"
DEFAULT_ZONE="${DEFAULT_ZONE:-dendikusnandi.my.id}"
ORIGIN_CERT=/etc/ssl/derista/origin.crt
ORIGIN_KEY=/etc/ssl/derista/origin.key
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NGINX_CONF=/etc/nginx/nginx.conf
NGINX_DIR=/etc/nginx/sites-available
NGINX_ENABLED_DIR=/etc/nginx/sites-enabled

# Sebagian VPS memakai nginx.conf kustom yang tidak meng-include sites-enabled
# (hanya conf.d/* atau file tertentu). Panel memakai folder sendiri + 1 baris include.
NGINX_CUSTOM_INCLUDE=0
if [ -f "$NGINX_CONF" ] && ! grep -qE '^[[:space:]]*include[[:space:]]+/etc/nginx/(sites-enabled|\*\.conf|sites/\*)' "$NGINX_CONF"; then
  NGINX_DIR=/etc/nginx/derista.d
  NGINX_ENABLED_DIR=/etc/nginx/derista.d
  NGINX_CUSTOM_INCLUDE=1
fi

if [ "$(id -u)" -ne 0 ]; then
  echo "Jalankan sebagai root: sudo bash deploy/install.sh" >&2
  exit 1
fi

echo "[1/8] Memasang paket dasar..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates openssl nginx rsync git python3 python3-pip python3-venv >/dev/null

echo "[2/8] Memastikan Node.js >= 22 & PM2..."
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
NODE_BIN="$(command -v node)"
echo "    Node $(node -v) di $NODE_BIN"
if ! command -v pm2 >/dev/null 2>&1; then
  npm install -g pm2 --no-audit --no-fund >/dev/null
fi
echo "    PM2 $(pm2 -v 2>/dev/null | tail -1) di $(command -v pm2)"

echo "[3/8] Menyalin aplikasi ke $APP_DIR..."
mkdir -p "$APP_DIR"
rsync -a --delete \
  --exclude node_modules --exclude dist --exclude .git \
  --exclude .derista-data --exclude '.derista-*' \
  "$SRC_DIR/" "$APP_DIR/"

echo "[4/8] Install dependensi & build..."
cd "$APP_DIR"
if [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund >/dev/null
else
  npm install --no-audit --no-fund >/dev/null
fi
npm run build

echo "[5/8] Sertifikat origin self-signed (untuk Cloudflare SSL mode Full)..."
mkdir -p /etc/ssl/derista
if [ ! -f "$ORIGIN_CERT" ] || [ ! -f "$ORIGIN_KEY" ]; then
  openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \
    -subj "/CN=derista-origin" \
    -keyout "$ORIGIN_KEY" -out "$ORIGIN_CERT" >/dev/null 2>&1
  chmod 600 "$ORIGIN_KEY"
  chmod 644 "$ORIGIN_CERT"
fi

echo "[6/8] Menulis konfigurasi environment..."
mkdir -p "$ENV_DIR" "$DATA_DIR"
chmod 700 "$ENV_DIR" "$DATA_DIR"
if [ ! -f "$ENV_FILE" ]; then
  if [ -n "${DERISTA_ADMIN_PASSWORD:-}" ]; then
    ADMIN_PASSWORD="$DERISTA_ADMIN_PASSWORD"
  else
    ADMIN_PASSWORD="$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | cut -c1-16)"
  fi
  cat > "$ENV_FILE" <<EOF
PORT=$PANEL_PORT
HOST=0.0.0.0
DERISTA_DATA_DIR=$DATA_DIR
DERISTA_ADMIN_PASSWORD=$ADMIN_PASSWORD
DERISTA_VPS_IP=$VPS_IP
DERISTA_DEFAULT_ZONE=$DEFAULT_ZONE
DERISTA_PANEL_DOMAIN=$PANEL_DOMAIN
DERISTA_SIMULATE=0
DERISTA_COOKIE_SECURE=0
DERISTA_NGINX_DIR=$NGINX_DIR
DERISTA_NGINX_ENABLED_DIR=$NGINX_ENABLED_DIR
DERISTA_NGINX_HTTP_PORT=$PANEL_NGINX_HTTP_PORT
DERISTA_NGINX_HTTPS_PORT=$PANEL_NGINX_HTTPS_PORT
DERISTA_ORIGIN_CERT=$ORIGIN_CERT
DERISTA_ORIGIN_KEY=$ORIGIN_KEY
EOF
  chmod 600 "$ENV_FILE"
else
  ADMIN_PASSWORD="$(grep '^DERISTA_ADMIN_PASSWORD=' "$ENV_FILE" | cut -d= -f2- || true)"
  set_env() {
    local key="$1" value="$2" tmp
    tmp="$(mktemp)"
    grep -v "^$key=" "$ENV_FILE" > "$tmp" || true
    printf '%s=%s\n' "$key" "$value" >> "$tmp"
    cat "$tmp" > "$ENV_FILE"
    rm -f "$tmp"
  }
  set_env PORT "$PANEL_PORT"
  set_env DERISTA_NGINX_DIR "$NGINX_DIR"
  set_env DERISTA_NGINX_ENABLED_DIR "$NGINX_ENABLED_DIR"
  set_env DERISTA_NGINX_HTTP_PORT "$PANEL_NGINX_HTTP_PORT"
  set_env DERISTA_NGINX_HTTPS_PORT "$PANEL_NGINX_HTTPS_PORT"
  set_env DERISTA_VPS_IP "$VPS_IP"
  set_env DERISTA_DEFAULT_ZONE "$DEFAULT_ZONE"
  set_env DERISTA_PANEL_DOMAIN "$PANEL_DOMAIN"
  echo "    $ENV_FILE sudah ada, password dipertahankan (nilai lain diperbarui)."
fi

cat > /etc/systemd/system/derista.service <<EOF
[Unit]
Description=Derista Panel - Port & Cloudflare Manager
After=network.target nginx.service

[Service]
Type=simple
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$NODE_BIN $APP_DIR/dist/server/server/index.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

echo "[7/8] Mengatur nginx untuk panel ($PANEL_DOMAIN, HTTP:$PANEL_NGINX_HTTP_PORT HTTPS:$PANEL_NGINX_HTTPS_PORT)..."
mkdir -p "$NGINX_DIR"
if [ "$NGINX_CUSTOM_INCLUDE" = "1" ]; then
  if ! grep -q 'include /etc/nginx/derista.d/\*.conf;' "$NGINX_CONF"; then
    cp "$NGINX_CONF" "$NGINX_CONF.bak.derista"
    awk -v inc="    include /etc/nginx/derista.d/*.conf;" '
      { lines[NR] = $0 }
      END {
        last = 0
        for (i = NR; i >= 1; i--) if (lines[i] ~ /^[[:space:]]*}[[:space:]]*$/) { last = i; break }
        for (i = 1; i <= NR; i++) { if (i == last) print inc; print lines[i] }
      }
    ' "$NGINX_CONF.bak.derista" > "$NGINX_CONF"
  fi
  rm -f /etc/nginx/sites-enabled/derista-panel.conf /etc/nginx/sites-available/derista-panel.conf /etc/nginx/conf.d/derista-panel.conf
fi
PANEL_LISTEN=""
[ "$PANEL_NGINX_HTTP_PORT" != "0" ] && PANEL_LISTEN="${PANEL_LISTEN}    listen $PANEL_NGINX_HTTP_PORT;
    listen [::]:$PANEL_NGINX_HTTP_PORT;
"
PANEL_SSL=""
if [ "$PANEL_NGINX_HTTPS_PORT" != "0" ]; then
  PANEL_LISTEN="${PANEL_LISTEN}    listen $PANEL_NGINX_HTTPS_PORT ssl http2;
    listen [::]:$PANEL_NGINX_HTTPS_PORT ssl http2;
"
  PANEL_SSL="    ssl_certificate $ORIGIN_CERT;
    ssl_certificate_key $ORIGIN_KEY;
"
fi
cat > "$NGINX_DIR/derista-panel.conf" <<EOF
# Panel Derista Manager
server {
$PANEL_LISTEN    server_name $PANEL_DOMAIN;

$PANEL_SSL
    client_max_body_size 2m;

    location / {
        proxy_pass http://127.0.0.1:$PANEL_PORT;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;
    }
}
EOF
if [ "$NGINX_DIR" = "$NGINX_ENABLED_DIR" ]; then
  [ "$NGINX_CUSTOM_INCLUDE" = "0" ] && rm -f /etc/nginx/sites-enabled/derista-panel.conf
else
  ln -sf "$NGINX_DIR/derista-panel.conf" "$NGINX_ENABLED_DIR/derista-panel.conf"
fi
nginx -t
systemctl enable nginx >/dev/null 2>&1 || true
systemctl reload nginx 2>/dev/null || systemctl restart nginx

if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow "$PANEL_PORT"/tcp >/dev/null 2>&1 || true
  [ "$PANEL_NGINX_HTTP_PORT" != "0" ] && ufw allow "$PANEL_NGINX_HTTP_PORT"/tcp >/dev/null 2>&1 || true
  [ "$PANEL_NGINX_HTTPS_PORT" != "0" ] && ufw allow "$PANEL_NGINX_HTTPS_PORT"/tcp >/dev/null 2>&1 || true
fi

echo "[8/8] Menjalankan service derista..."
systemctl daemon-reload
systemctl enable derista >/dev/null 2>&1
systemctl restart derista

for _ in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:$PANEL_PORT/api/auth/me" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done
if ! curl -fsS "http://127.0.0.1:$PANEL_PORT/api/auth/me" >/dev/null 2>&1; then
  echo "Panel gagal start. Cek log: journalctl -u derista -n 50 --no-pager" >&2
  exit 1
fi

echo "    Mengaktifkan PM2 auto-start saat reboot..."
if command -v pm2 >/dev/null 2>&1; then
  pm2 startup systemd -u root --hp /root >/dev/null 2>&1 || true
  systemctl enable pm2-root >/dev/null 2>&1 || true
  pm2 save >/dev/null 2>&1 || true
fi

CF_RESULT=""
if [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
  echo "    Menyimpan token Cloudflare ke panel..."
  JAR="$(mktemp)"
  curl -fsS -c "$JAR" -H 'Content-Type: application/json' \
    -d "{\"password\":\"$ADMIN_PASSWORD\"}" \
    "http://127.0.0.1:$PANEL_PORT/api/auth/login" >/dev/null || true
  curl -fsS -b "$JAR" -X PUT -H 'Content-Type: application/json' \
    -d "{\"cfToken\":\"$CLOUDFLARE_API_TOKEN\"}" \
    "http://127.0.0.1:$PANEL_PORT/api/settings" >/dev/null || true
  rm -f "$JAR"

  echo "    Membuat record DNS panel $PANEL_DOMAIN -> $VPS_IP..."
  ZONE_ID="$(curl -fsS -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    "https://api.cloudflare.com/client/v4/zones?name=$DEFAULT_ZONE" 2>/dev/null \
    | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const j=JSON.parse(d);console.log(j.result&&j.result[0]?j.result[0].id:'')}catch{console.log('')}})")"
  if [ -n "$ZONE_ID" ]; then
    EXISTING="$(curl -fsS -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
      "https://api.cloudflare.com/client/v4/zones/$ZONE_ID/dns_records?type=A&name=$PANEL_DOMAIN" 2>/dev/null \
      | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const j=JSON.parse(d);console.log(j.result&&j.result.length?'ada':'')}catch{console.log('')}})")"
    if [ -z "$EXISTING" ]; then
      RESP="$(curl -fsS -X POST -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H 'Content-Type: application/json' \
        -d "{\"type\":\"A\",\"name\":\"$PANEL_DOMAIN\",\"content\":\"$VPS_IP\",\"ttl\":1,\"proxied\":true}" \
        "https://api.cloudflare.com/client/v4/zones/$ZONE_ID/dns_records" 2>/dev/null || true)"
      if printf '%s' "$RESP" | grep -q '"success":true'; then
        CF_RESULT="Record DNS $PANEL_DOMAIN berhasil dibuat (Proxied)."
      else
        CF_RESULT="Gagal membuat record DNS panel. Buat manual A $PANEL_DOMAIN -> $VPS_IP (Proxied) di Cloudflare."
      fi
    else
      CF_RESULT="Record DNS $PANEL_DOMAIN sudah ada, tidak diubah."
    fi
  else
    CF_RESULT="Zone $DEFAULT_ZONE tidak ditemukan di token. Buat manual record A $PANEL_DOMAIN -> $VPS_IP."
  fi
fi

echo
echo "=============================================================="
echo "  Derista Manager berhasil terpasang"
echo "--------------------------------------------------------------"
echo "  Panel via IP     : http://$VPS_IP:$PANEL_PORT"
echo "  Panel via domain : https://$PANEL_DOMAIN (origin nginx HTTP:$PANEL_NGINX_HTTP_PORT HTTPS:$PANEL_NGINX_HTTPS_PORT)"
echo "  Password admin   : $ADMIN_PASSWORD"
echo "  Data panel       : $DATA_DIR/db.json"
echo "  Konfigurasi nginx: $NGINX_DIR/derista-panel.conf"
echo "  Log service      : journalctl -u derista -f"
echo "  PM2 Apps         : menu PM2 Apps (auto-start reboot: unit pm2-root)"
echo "  Terminal         : menu Terminal (pasang paket & kelola bot)"
echo "--------------------------------------------------------------"
echo "  Buka panel -> menu Pengaturan -> tempel API token Cloudflare"
echo "  (izin Zone > DNS > Edit dan Zone > Zone > Read), lalu tambah"
echo "  mapping di menu Mapping."
[ -n "$CF_RESULT" ] && echo "  Cloudflare: $CF_RESULT"
echo "=============================================================="
