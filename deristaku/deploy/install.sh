#!/usr/bin/env bash
# Installer Panel Deristaku Manager untuk VPS Ubuntu (nginx + Node.js + systemd).
# Idempotent: aman dijalankan ulang, database & password lama tidak ditimpa.
# Migrasi otomatis dari instalasi lama "Derista" (service, data, env, nginx, sertifikat).
#
# Pemakaian (sebagai root, dari folder proyek):
#   sudo bash deploy/install.sh
#
# Variabel opsional:
#   PANEL_PORT=8080 PANEL_DOMAIN=deristaku.dendikusnandi.my.id \
#   VPS_IP=157.15.125.110 DEFAULT_ZONE=dendikusnandi.my.id \
#   DERISTAKU_ADMIN_PASSWORD=... CLOUDFLARE_API_TOKEN=... bash deploy/install.sh

set -euo pipefail

APP_DIR=/opt/deristaku
DATA_DIR=/var/lib/deristaku
ENV_DIR=/etc/deristaku
ENV_FILE="$ENV_DIR/deristaku.env"
LEGACY_APP_DIR=/opt/derista
LEGACY_DATA_DIR=/var/lib/derista
LEGACY_ENV_FILE=/etc/derista/derista.env
LEGACY_SSL_DIR=/etc/ssl/derista
LEGACY_NGINX_DIR=/etc/nginx/derista.d
LEGACY_CONF_NAME=derista-manager.conf
NGINX_CONF_NAME=deristaku-manager.conf
ORIGIN_CERT=/etc/ssl/deristaku/origin.crt
ORIGIN_KEY=/etc/ssl/deristaku/origin.key
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NGINX_CONF=/etc/nginx/nginx.conf
NGINX_DIR=/etc/nginx/sites-available
NGINX_ENABLED_DIR=/etc/nginx/sites-enabled

env_get() {
  local file="$1" key="$2"
  [ -f "$file" ] || return 0
  grep "^$key=" "$file" | head -1 | cut -d= -f2- || true
}
# Ambil nilai dari env baru; bila kosong coba env lama (kunci baru maupun kunci DERISTA_*).
env_existing() {
  local key="$1" legacy="${2:-$1}" value=""
  value="$(env_get "$ENV_FILE" "$key")"
  if [ -z "$value" ]; then value="$(env_get "$LEGACY_ENV_FILE" "$key")"; fi
  if [ -z "$value" ]; then value="$(env_get "$LEGACY_ENV_FILE" "$legacy")"; fi
  printf '%s' "$value"
}

PANEL_PORT="${PANEL_PORT:-$(env_existing PORT)}"
PANEL_PORT="${PANEL_PORT:-8080}"
EXISTING_HTTP_PORT="$(env_existing DERISTAKU_NGINX_HTTP_PORT DERISTA_NGINX_HTTP_PORT)"
EXISTING_HTTPS_PORT="$(env_existing DERISTAKU_NGINX_HTTPS_PORT DERISTA_NGINX_HTTPS_PORT)"
PANEL_NGINX_HTTP_PORT="${PANEL_NGINX_HTTP_PORT:-$EXISTING_HTTP_PORT}"
PANEL_NGINX_HTTPS_PORT="${PANEL_NGINX_HTTPS_PORT:-$EXISTING_HTTPS_PORT}"
# VPS autoscript memakai haproxy di 80/443: panel default ke 2052/2053.
if [ -z "$EXISTING_HTTP_PORT" ] && [ -z "${PANEL_NGINX_HTTP_PORT:-}" ] && systemctl is-active --quiet haproxy 2>/dev/null; then
  PANEL_NGINX_HTTP_PORT=2052
fi
if [ -z "$EXISTING_HTTPS_PORT" ] && [ -z "${PANEL_NGINX_HTTPS_PORT:-}" ] && systemctl is-active --quiet haproxy 2>/dev/null; then
  PANEL_NGINX_HTTPS_PORT=2053
fi
PANEL_NGINX_HTTP_PORT="${PANEL_NGINX_HTTP_PORT:-80}"
PANEL_NGINX_HTTPS_PORT="${PANEL_NGINX_HTTPS_PORT:-443}"
VPS_IP="${VPS_IP:-$(env_existing DERISTAKU_VPS_IP DERISTA_VPS_IP)}"
VPS_IP="${VPS_IP:-157.15.125.110}"
PANEL_DOMAIN="${PANEL_DOMAIN:-$(env_existing DERISTAKU_PANEL_DOMAIN DERISTA_PANEL_DOMAIN)}"
PANEL_DOMAIN="${PANEL_DOMAIN:-deristaku.dendikusnandi.my.id}"
DEFAULT_ZONE="${DEFAULT_ZONE:-$(env_existing DERISTAKU_DEFAULT_ZONE DERISTA_DEFAULT_ZONE)}"
DEFAULT_ZONE="${DEFAULT_ZONE:-}"
WEB_ROOT="${WEB_ROOT:-$(env_existing DERISTAKU_WEB_ROOT)}"
WEB_ROOT="${WEB_ROOT:-/var/www/deristaku-web}"
SUBDOMAIN_ZONE="${SUBDOMAIN_ZONE:-$(env_existing DERISTAKU_SUBDOMAIN_ZONE)}"
SUBDOMAIN_ZONE="${SUBDOMAIN_ZONE:-dendikusnandi.my.id}"
MAX_RANDOM="${MAX_RANDOM:-$(env_existing DERISTAKU_MAX_RANDOM_SUBDOMAINS)}"
MAX_RANDOM="${MAX_RANDOM:-15}"
CLI_KEY="${CLI_KEY:-$(env_existing DERISTAKU_CLI_KEY)}"
if [ -z "${CLI_KEY:-}" ]; then
  CLI_KEY="$(openssl rand -hex 24)"
fi
OLD_CONF_NAME="$(env_existing DERISTAKU_NGINX_CONF_NAME DERISTA_NGINX_CONF_NAME)"
if [ -n "$OLD_CONF_NAME" ] && [ "$OLD_CONF_NAME" != "$LEGACY_CONF_NAME" ]; then
  NGINX_CONF_NAME="$OLD_CONF_NAME"
fi
OLD_PANEL_OLD_DOMAINS="$(env_existing DERISTAKU_PANEL_OLD_DOMAINS DERISTA_PANEL_OLD_DOMAINS)"

# Sebagian VPS memakai nginx.conf kustom yang tidak meng-include sites-enabled
# (hanya conf.d/* atau file tertentu). Panel memakai folder sendiri + 1 baris include.
NGINX_CUSTOM_INCLUDE=0
if [ -f "$NGINX_CONF" ] && ! grep -qE '^[[:space:]]*include[[:space:]]+/etc/nginx/(sites-enabled|\*\.conf|sites/\*)' "$NGINX_CONF"; then
  NGINX_DIR=/etc/nginx/deristaku.d
  NGINX_ENABLED_DIR=/etc/nginx/deristaku.d
  NGINX_CUSTOM_INCLUDE=1
fi

if [ "$(id -u)" -ne 0 ]; then
  echo "Jalankan sebagai root: sudo bash deploy/install.sh" >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Migrasi dari instalasi lama "Derista" (aman bila tidak ada).
# ---------------------------------------------------------------------------
echo "[0/8] Memeriksa migrasi dari panel lama..."
if [ -f /etc/systemd/system/derista.service ] || systemctl list-unit-files derista.service >/dev/null 2>&1; then
  systemctl stop derista >/dev/null 2>&1 || true
  systemctl disable derista >/dev/null 2>&1 || true
  if [ -f /etc/systemd/system/derista.service ]; then
    rm -f /etc/systemd/system/derista.service
    echo "    Service lama derista dihentikan dan dihapus."
  fi
fi
if [ -d "$LEGACY_DATA_DIR" ] && [ ! -f "$DATA_DIR/db.json" ]; then
  mkdir -p "$DATA_DIR"
  cp -a "$LEGACY_DATA_DIR/." "$DATA_DIR/"
  echo "    Data panel lama dipindahkan ke $DATA_DIR."
fi
if [ -d "$LEGACY_SSL_DIR" ] && [ ! -f "$ORIGIN_CERT" ]; then
  mkdir -p /etc/ssl/deristaku
  cp -a "$LEGACY_SSL_DIR/origin.crt" "$ORIGIN_CERT" 2>/dev/null || true
  cp -a "$LEGACY_SSL_DIR/origin.key" "$ORIGIN_KEY" 2>/dev/null || true
fi
# Rapikan konfigurasi nginx lama: pindahkan conf milik panel (termasuk mapping) ke folder baru.
if [ "$NGINX_CUSTOM_INCLUDE" = "1" ] && [ -d "$LEGACY_NGINX_DIR" ]; then
  mkdir -p "$NGINX_DIR"
  for f in "$LEGACY_NGINX_DIR"/*.conf; do
    [ -e "$f" ] || continue
    base="$(basename "$f")"
    if [ "$base" = "derista-panel.conf" ]; then
      rm -f "$f"
      continue
    fi
    [ "$base" = "$LEGACY_CONF_NAME" ] && base="$NGINX_CONF_NAME"
    if [ ! -e "$NGINX_DIR/$base" ]; then
      cp -a "$f" "$NGINX_DIR/$base"
    fi
    rm -f "$f"
  done
  rmdir "$LEGACY_NGINX_DIR" 2>/dev/null || true
  if [ -f "$NGINX_CONF" ] && grep -q 'derista\.d/\*\.conf' "$NGINX_CONF"; then
    tmp="$(mktemp)"
    grep -v 'derista\.d/\*\.conf' "$NGINX_CONF" > "$tmp" || true
    cat "$tmp" > "$NGINX_CONF"
    rm -f "$tmp"
  fi
fi
# Hapus conf panel lama di lokasi standar agar tidak dobel server_name.
rm -f /etc/nginx/sites-enabled/derista-panel.conf /etc/nginx/sites-available/derista-panel.conf \
  /etc/nginx/conf.d/derista-panel.conf /etc/nginx/sites-enabled/deristaku-panel.conf
if [ "$NGINX_CUSTOM_INCLUDE" = "0" ] && [ -f /etc/nginx/sites-available/derista-manager.conf ]; then
  mv /etc/nginx/sites-available/derista-manager.conf "/etc/nginx/sites-available/$NGINX_CONF_NAME" 2>/dev/null || true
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
mkdir -p "$APP_DIR" "$WEB_ROOT"
chmod 755 "$WEB_ROOT"
rsync -a --delete \
  --exclude node_modules --exclude dist --exclude .git \
  --exclude '.derista-*' --exclude '.deristaku-*' \
  "$SRC_DIR/" "$APP_DIR/"
chmod 755 "$APP_DIR"

echo "[4/8] Install dependensi & build..."
cd "$APP_DIR"
if [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund >/dev/null
else
  npm install --no-audit --no-fund >/dev/null
fi
npm run build

echo "[5/8] Sertifikat origin self-signed (untuk Cloudflare SSL mode Full)..."
mkdir -p /etc/ssl/deristaku
if [ ! -f "$ORIGIN_CERT" ] || [ ! -f "$ORIGIN_KEY" ]; then
  openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \
    -subj "/CN=deristaku-origin" \
    -keyout "$ORIGIN_KEY" -out "$ORIGIN_CERT" >/dev/null 2>&1
  chmod 600 "$ORIGIN_KEY"
  chmod 644 "$ORIGIN_CERT"
fi

echo "[6/8] Menulis konfigurasi environment..."
mkdir -p "$ENV_DIR" "$DATA_DIR"
chmod 700 "$ENV_DIR" "$DATA_DIR"
if [ ! -f "$ENV_FILE" ]; then
  if [ -n "${DERISTAKU_ADMIN_PASSWORD:-}" ]; then
    ADMIN_PASSWORD="$DERISTAKU_ADMIN_PASSWORD"
  elif [ -n "${DERISTA_ADMIN_PASSWORD:-}" ]; then
    ADMIN_PASSWORD="$DERISTA_ADMIN_PASSWORD"
  else
    ADMIN_PASSWORD="$(env_existing DERISTAKU_ADMIN_PASSWORD DERISTA_ADMIN_PASSWORD)"
  fi
  if [ -z "${ADMIN_PASSWORD:-}" ]; then
    ADMIN_PASSWORD="$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | cut -c1-16)"
  fi
  cat > "$ENV_FILE" <<EOF
PORT=$PANEL_PORT
HOST=0.0.0.0
DERISTAKU_DATA_DIR=$DATA_DIR
DERISTAKU_ADMIN_PASSWORD=$ADMIN_PASSWORD
DERISTAKU_VPS_IP=$VPS_IP
DERISTAKU_DEFAULT_ZONE=$DEFAULT_ZONE
DERISTAKU_PANEL_DOMAIN=$PANEL_DOMAIN
DERISTAKU_PANEL_OLD_DOMAINS=$OLD_PANEL_OLD_DOMAINS
DERISTAKU_NGINX_CONF_NAME=$NGINX_CONF_NAME
DERISTAKU_SIMULATE=0
DERISTAKU_COOKIE_SECURE=0
DERISTAKU_NGINX_DIR=$NGINX_DIR
DERISTAKU_NGINX_ENABLED_DIR=$NGINX_ENABLED_DIR
DERISTAKU_NGINX_HTTP_PORT=$PANEL_NGINX_HTTP_PORT
DERISTAKU_NGINX_HTTPS_PORT=$PANEL_NGINX_HTTPS_PORT
DERISTAKU_ORIGIN_CERT=$ORIGIN_CERT
DERISTAKU_ORIGIN_KEY=$ORIGIN_KEY
DERISTAKU_WEB_ROOT=$WEB_ROOT
DERISTAKU_SUBDOMAIN_ZONE=$SUBDOMAIN_ZONE
DERISTAKU_MAX_RANDOM_SUBDOMAINS=$MAX_RANDOM
DERISTAKU_CLI_KEY=$CLI_KEY
EOF
  chmod 600 "$ENV_FILE"
else
  ADMIN_PASSWORD="$(grep '^DERISTAKU_ADMIN_PASSWORD=' "$ENV_FILE" | cut -d= -f2- || true)"
  set_env() {
    local key="$1" value="$2" tmp
    tmp="$(mktemp)"
    grep -v "^$key=" "$ENV_FILE" > "$tmp" || true
    printf '%s=%s\n' "$key" "$value" >> "$tmp"
    cat "$tmp" > "$ENV_FILE"
    rm -f "$tmp"
  }
  set_env PORT "$PANEL_PORT"
  set_env DERISTAKU_NGINX_DIR "$NGINX_DIR"
  set_env DERISTAKU_NGINX_ENABLED_DIR "$NGINX_ENABLED_DIR"
  set_env DERISTAKU_NGINX_HTTP_PORT "$PANEL_NGINX_HTTP_PORT"
  set_env DERISTAKU_NGINX_HTTPS_PORT "$PANEL_NGINX_HTTPS_PORT"
  set_env DERISTAKU_VPS_IP "$VPS_IP"
  set_env DERISTAKU_DEFAULT_ZONE "$DEFAULT_ZONE"
  set_env DERISTAKU_PANEL_DOMAIN "$PANEL_DOMAIN"
  set_env DERISTAKU_NGINX_CONF_NAME "$NGINX_CONF_NAME"
  set_env DERISTAKU_ORIGIN_CERT "$ORIGIN_CERT"
  set_env DERISTAKU_ORIGIN_KEY "$ORIGIN_KEY"
  set_env DERISTAKU_WEB_ROOT "$WEB_ROOT"
  set_env DERISTAKU_SUBDOMAIN_ZONE "$SUBDOMAIN_ZONE"
  set_env DERISTAKU_MAX_RANDOM_SUBDOMAINS "$MAX_RANDOM"
  set_env DERISTAKU_CLI_KEY "$CLI_KEY"
  echo "    $ENV_FILE sudah ada, password dipertahankan (nilai lain diperbarui)."
fi

cat > /etc/systemd/system/deristaku.service <<EOF
[Unit]
Description=Deristaku Panel - Port & Cloudflare Manager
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
  if ! grep -q 'include /etc/nginx/deristaku.d/\*.conf;' "$NGINX_CONF"; then
    cp "$NGINX_CONF" "$NGINX_CONF.bak.deristaku"
    awk -v inc="    include /etc/nginx/deristaku.d/*.conf;" '
      { lines[NR] = $0 }
      END {
        last = 0
        for (i = NR; i >= 1; i--) if (lines[i] ~ /^[[:space:]]*}[[:space:]]*$/) { last = i; break }
        for (i = 1; i <= NR; i++) { if (i == last) print inc; print lines[i] }
      }
    ' "$NGINX_CONF.bak.deristaku" > "$NGINX_CONF"
  fi
  rm -f /etc/nginx/sites-enabled/deristaku-panel.conf /etc/nginx/sites-available/deristaku-panel.conf /etc/nginx/conf.d/deristaku-panel.conf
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
cat > "$NGINX_DIR/deristaku-panel.conf" <<EOF
# Panel Deristaku Manager
server {
$PANEL_LISTEN    server_name $PANEL_DOMAIN;

$PANEL_SSL
    client_max_body_size 20m;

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
  [ "$NGINX_CUSTOM_INCLUDE" = "0" ] && rm -f /etc/nginx/sites-enabled/deristaku-panel.conf
else
  ln -sf "$NGINX_DIR/deristaku-panel.conf" "$NGINX_ENABLED_DIR/deristaku-panel.conf"
fi
nginx -t
systemctl enable nginx >/dev/null 2>&1 || true
systemctl reload nginx 2>/dev/null || systemctl restart nginx

if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow "$PANEL_PORT"/tcp >/dev/null 2>&1 || true
  [ "$PANEL_NGINX_HTTP_PORT" != "0" ] && ufw allow "$PANEL_NGINX_HTTP_PORT"/tcp >/dev/null 2>&1 || true
  [ "$PANEL_NGINX_HTTPS_PORT" != "0" ] && ufw allow "$PANEL_NGINX_HTTPS_PORT"/tcp >/dev/null 2>&1 || true
fi

echo "[8/8] Menjalankan service deristaku..."
systemctl daemon-reload
systemctl enable deristaku >/dev/null 2>&1
systemctl restart deristaku

for _ in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:$PANEL_PORT/api/auth/me" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done
if ! curl -fsS "http://127.0.0.1:$PANEL_PORT/api/auth/me" >/dev/null 2>&1; then
  echo "Panel gagal start. Cek log: journalctl -u deristaku -n 50 --no-pager" >&2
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

  CF_ZONE="$DEFAULT_ZONE"
  if [ -z "$CF_ZONE" ]; then
    CF_ZONE="$(printf '%s' "$PANEL_DOMAIN" | awk -F. '{if (NF>=2) print $(NF-1)"."$NF}')"
  fi
  echo "    Membuat record DNS panel $PANEL_DOMAIN -> $VPS_IP..."
  ZONE_ID="$(curl -fsS -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    "https://api.cloudflare.com/client/v4/zones?name=$CF_ZONE" 2>/dev/null \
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
    CF_RESULT="Zone $CF_ZONE tidak ditemukan di token. Buat manual record A $PANEL_DOMAIN -> $VPS_IP."
  fi
fi

echo
echo "=============================================================="
echo "  Deristaku Manager berhasil terpasang"
echo "--------------------------------------------------------------"
echo "  Panel via IP     : http://$VPS_IP:$PANEL_PORT"
echo "  Panel via domain : https://$PANEL_DOMAIN (origin nginx HTTP:$PANEL_NGINX_HTTP_PORT HTTPS:$PANEL_NGINX_HTTPS_PORT)"
echo "  Password admin   : $ADMIN_PASSWORD"
echo "  Data panel       : $DATA_DIR/db.json"
echo "  Konfigurasi nginx: $NGINX_DIR/deristaku-panel.conf"
echo "  Log service      : journalctl -u deristaku -f"
echo "  PM2 Apps         : menu PM2 Apps (auto-start reboot: unit pm2-root)"
echo "  Terminal         : menu Terminal (pasang paket & kelola bot)"
echo "--------------------------------------------------------------"
echo "  Buka panel -> menu Pengaturan -> tempel API token Cloudflare"
echo "  atau lewat menu Linux: Menu Deristaku -> Token Cloudflare."
echo "  Mengubah subdomain & password juga bisa dari Menu Deristaku."
[ -n "$CF_RESULT" ] && echo "  Cloudflare: $CF_RESULT"
echo "=============================================================="
