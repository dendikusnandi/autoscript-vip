#!/usr/bin/env bash
# Pengatur Panel Derista Manager dari terminal Linux (dipakai menu m-derista).
#
# Pemakaian (sebagai root):
#   bash deploy/panel-config.sh status
#   bash deploy/panel-config.sh set-domain panel.domainkamu.com
#   bash deploy/panel-config.sh set-password [password-baru]
#   bash deploy/panel-config.sh set-cf-token <token>
#   bash deploy/panel-config.sh restart
#   bash deploy/panel-config.sh render-nginx
#   bash deploy/panel-config.sh sync-dns [domain]
#   bash deploy/panel-config.sh install

set -euo pipefail

ENV_DIR=/etc/derista
ENV_FILE="${DERISTA_ENV_FILE:-$ENV_DIR/derista.env}"
DATA_DIR_DEFAULT=/var/lib/derista
APP_DIR=/opt/derista
SERVICE=derista
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m'

ok() { echo -e "${GREEN}[OK]${NC} $*"; }
warn() { echo -e "${YELLOW}[!]${NC} $*"; }
fail() { echo -e "${RED}[X]${NC} $*" >&2; exit 1; }
info() { echo -e "${CYAN}[i]${NC} $*"; }

require_root() {
  if [ "$(id -u)" -ne 0 ]; then
    fail "Jalankan sebagai root: sudo bash $0 $*"
  fi
}

require_env() {
  if [ ! -f "$ENV_FILE" ]; then
    fail "Panel Derista belum terpasang ($ENV_FILE tidak ada). Jalankan opsinya install dulu."
  fi
}

env_get() {
  [ -f "$ENV_FILE" ] || return 0
  grep "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2- || true
}

env_set() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp)"
  chmod 600 "$tmp"
  grep -v "^$key=" "$ENV_FILE" > "$tmp" || true
  printf '%s=%s\n' "$key" "$value" >> "$tmp"
  cat "$tmp" > "$ENV_FILE"
  rm -f "$tmp"
  chmod 600 "$ENV_FILE"
}

panel_port() { local p; p="$(env_get PORT)"; echo "${p:-8080}"; }
data_dir() { local d; d="$(env_get DERISTA_DATA_DIR)"; echo "${d:-$DATA_DIR_DEFAULT}"; }
db_file() { echo "$(data_dir)/db.json"; }

json_get() {
  local key="$1" file
  file="$(db_file)"
  [ -f "$file" ] || return 0
  DB_FILE="$file" KEY="$key" node -e '
    const fs = require("node:fs");
    try {
      const db = JSON.parse(fs.readFileSync(process.env.DB_FILE, "utf8"));
      const v = db && db.settings ? db.settings[process.env.KEY] : "";
      if (typeof v === "string") process.stdout.write(v);
    } catch {}
  '
}

restart_panel() {
  systemctl restart "$SERVICE"
  local port i
  port="$(panel_port)"
  for i in $(seq 1 30); do
    if curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/api/auth/me" 2>/dev/null | grep -qE '^(200|401)$'; then
      ok "Panel aktif di http://127.0.0.1:$port"
      return 0
    fi
    sleep 0.5
  done
  fail "Panel gagal start setelah restart. Cek: journalctl -u $SERVICE -n 50 --no-pager"
}

login_status() {
  local pass="$1" port
  port="$(panel_port)"
  curl -s -o /dev/null -w '%{http_code}' -X POST \
    -H 'Content-Type: application/json' \
    --data-binary @<(TEST_PASSWORD="$pass" node -e 'process.stdout.write(JSON.stringify({ password: process.env.TEST_PASSWORD || "" }))') \
    "http://127.0.0.1:$port/api/auth/login" 2>/dev/null || echo 000
}

valid_domain() {
  printf '%s' "$1" | grep -qE '^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$'
}

render_nginx_panel() {
  local domain http_port https_port port nginx_dir enabled_dir cert key listen ssl tmp backup
  domain="$1"
  http_port="$(env_get DERISTA_NGINX_HTTP_PORT)"; http_port="${http_port:-80}"
  https_port="$(env_get DERISTA_NGINX_HTTPS_PORT)"; https_port="${https_port:-443}"
  port="$(panel_port)"
  nginx_dir="$(env_get DERISTA_NGINX_DIR)"; nginx_dir="${nginx_dir:-/etc/nginx/sites-available}"
  enabled_dir="$(env_get DERISTA_NGINX_ENABLED_DIR)"; enabled_dir="${enabled_dir:-/etc/nginx/sites-enabled}"
  cert="$(env_get DERISTA_ORIGIN_CERT)"; cert="${cert:-/etc/ssl/derista/origin.crt}"
  key="$(env_get DERISTA_ORIGIN_KEY)"; key="${key:-/etc/ssl/derista/origin.key}"

  mkdir -p "$nginx_dir"
  listen=""
  [ "$http_port" != "0" ] && listen="${listen}    listen $http_port;
    listen [::]:$http_port;
"
  ssl=""
  if [ "$https_port" != "0" ]; then
    if [ ! -f "$cert" ] || [ ! -f "$key" ]; then
      mkdir -p "$(dirname "$cert")" "$(dirname "$key")"
      openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \
        -subj "/CN=derista-origin" -keyout "$key" -out "$cert" >/dev/null 2>&1
      chmod 600 "$key"
      chmod 644 "$cert"
    fi
    listen="${listen}    listen $https_port ssl http2;
    listen [::]:$https_port ssl http2;
"
    ssl="    ssl_certificate $cert;
    ssl_certificate_key $key;
"
  fi

  backup=""
  [ -f "$nginx_dir/derista-panel.conf" ] && backup="$(mktemp)" && cp "$nginx_dir/derista-panel.conf" "$backup"
  tmp="$(mktemp)"
  cat > "$tmp" <<EOF
# Panel Derista Manager
server {
$listen    server_name $domain;

$ssl    client_max_body_size 2m;

    location / {
        proxy_pass http://127.0.0.1:$port;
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
  mv "$tmp" "$nginx_dir/derista-panel.conf"
  if [ "$nginx_dir" != "$enabled_dir" ]; then
    mkdir -p "$enabled_dir"
    ln -sf "$nginx_dir/derista-panel.conf" "$enabled_dir/derista-panel.conf"
  fi
  if ! nginx -t >/dev/null 2>&1; then
    if [ -n "$backup" ]; then
      cp "$backup" "$nginx_dir/derista-panel.conf"
      rm -f "$backup"
      nginx -t >/dev/null 2>&1 || true
    fi
    fail "Konfigurasi nginx tidak valid, perubahan dibatalkan. Cek: nginx -t"
  fi
  [ -n "$backup" ] && rm -f "$backup"
  systemctl enable nginx >/dev/null 2>&1 || true
  systemctl reload nginx 2>/dev/null || systemctl restart nginx
  ok "Nginx panel diperbarui untuk $domain (HTTP:$http_port HTTPS:$https_port -> 127.0.0.1:$port)"
}

sync_cf_dns() {
  local fqdn token vps_ip zone zone_id resp cf_port
  fqdn="$1"
  token="$(json_get cfToken)"
  if [ -z "$token" ]; then
    warn "Token Cloudflare belum diatur di panel. Lewati DNS otomatis (buat record A manual: $fqdn -> $(env_get DERISTA_VPS_IP))."
    return 0
  fi
  vps_ip="$(env_get DERISTA_VPS_IP)"; vps_ip="${vps_ip:-$(json_get vpsIp)}"
  if [ -z "$vps_ip" ]; then
    warn "IP VPS belum diketahui, DNS otomatis dilewati."
    return 0
  fi

  resp="$(curl -s -H "Authorization: Bearer $token" "https://api.cloudflare.com/client/v4/zones?per_page=50" 2>/dev/null || true)"
  zone_id="$(RESP="$resp" FQDN="$fqdn" node -e '
    try {
      const j = JSON.parse(process.env.RESP || "{}");
      if (!j.success || !Array.isArray(j.result)) process.exit(0);
      const fqdn = process.env.FQDN;
      let best = null;
      for (const z of j.result) {
        if (fqdn === z.name || fqdn.endsWith("." + z.name)) {
          if (!best || z.name.length > best.name.length) best = z;
        }
      }
      if (best) process.stdout.write(String(best.name) + "|" + String(best.id));
    } catch {}
  ')"
  if [ -z "$zone_id" ]; then
    warn "Zone Cloudflare untuk $fqdn tidak ditemukan di token. Buat record A $fqdn -> $vps_ip manual."
    return 0
  fi
  zone="${zone_id%%|*}"
  zone_id="${zone_id#*|}"

  resp="$(curl -s -H "Authorization: Bearer $token" \
    "https://api.cloudflare.com/client/v4/zones/$zone_id/dns_records?type=A&name=$fqdn" 2>/dev/null || true)"
  local existing
  existing="$(RESP="$resp" node -e '
    try {
      const j = JSON.parse(process.env.RESP || "{}");
      const r = j.result && j.result[0];
      if (r) process.stdout.write("exist|" + String(r.content || "") + "|" + String(r.proxied ? 1 : 0));
      else process.stdout.write("none");
    } catch { process.stdout.write("none"); }
  ')"

  if [ "$existing" = "none" ]; then
    resp="$(curl -s -X POST -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
      -d "{\"type\":\"A\",\"name\":\"$fqdn\",\"content\":\"$vps_ip\",\"ttl\":1,\"proxied\":true}" \
      "https://api.cloudflare.com/client/v4/zones/$zone_id/dns_records" 2>/dev/null || true)"
    if printf '%s' "$resp" | grep -q '"success":true'; then
      ok "Record DNS dibuat: A $fqdn -> $vps_ip (Proxied) di zone $zone"
    else
      warn "Gagal membuat record DNS otomatis. Buat manual A $fqdn -> $vps_ip (Proxied)."
    fi
  else
    local content proxied
    content="$(printf '%s' "$existing" | cut -d'|' -f2)"
    proxied="$(printf '%s' "$existing" | cut -d'|' -f3)"
    if [ "$content" = "$vps_ip" ]; then
      if [ "$proxied" = "1" ]; then
        ok "Record DNS sudah ada: A $fqdn -> $vps_ip (Proxied)"
      else
        warn "Record DNS A $fqdn sudah ada tapi belum Proxied (DNS only). Aktifkan awan oranye di Cloudflare bila ingin HTTPS."
      fi
    else
      warn "Record DNS A $fqdn sudah ada dengan IP lain ($content). Tidak diubah; cek di Cloudflare."
    fi
  fi

  cf_port="$(env_get DERISTA_NGINX_HTTPS_PORT)"; cf_port="${cf_port:-443}"
  if [ "$cf_port" != "443" ] && [ "$cf_port" != "0" ]; then
    info "Origin panel memakai HTTPS port $cf_port. Pastikan Origin Rule / halaman akses khusus Cloudflare mengarah ke port $cf_port."
  fi
}

cmd_status() {
  require_env
  local domain port https_port pass state url
  domain="$(env_get DERISTA_PANEL_DOMAIN)"; domain="${domain:-derista.dendikusnandi.my.id}"
  port="$(panel_port)"
  https_port="$(env_get DERISTA_NGINX_HTTPS_PORT)"; https_port="${https_port:-443}"
  state="$(systemctl is-active "$SERVICE" 2>/dev/null || true)"
  echo "=============================================================="
  echo "  Status Panel Derista Manager"
  echo "--------------------------------------------------------------"
  if [ "$state" = "active" ]; then
    echo -e "  Service      : ${GREEN}AKTIF${NC} ($SERVICE)"
  else
    echo -e "  Service      : ${RED}TIDAK AKTIF${NC} ($SERVICE)"
  fi
  echo "  Domain panel : $domain"
  if [ "$https_port" = "443" ] || [ "$https_port" = "0" ]; then
    url="https://$domain"
  else
    url="https://$domain:$https_port (origin port $https_port)"
  fi
  echo "  URL panel    : $url"
  echo "  Via IP       : http://$(env_get DERISTA_VPS_IP):$port"
  echo "  Nginx        : HTTP $(env_get DERISTA_NGINX_HTTP_PORT) / HTTPS $(env_get DERISTA_NGINX_HTTPS_PORT)"
  DB_FILE="$(db_file)" node -e '
    const fs = require("node:fs");
    try {
      const db = JSON.parse(fs.readFileSync(process.env.DB_FILE, "utf8"));
      const entries = Array.isArray(db.entries) ? db.entries : [];
      const token = db.settings && db.settings.cfToken ? "sudah diatur" : "belum diatur";
      console.log("  Mapping      : " + entries.length + " entri");
      console.log("  Token CF     : " + token);
    } catch {
      console.log("  Mapping      : -");
      console.log("  Token CF     : -");
    }
  '
  pass="$(env_get DERISTA_ADMIN_PASSWORD)"
  if [ -n "$pass" ]; then
    if [ "$(login_status "$pass")" = "200" ]; then
      echo -e "  Password     : ${GREEN}$pass${NC}"
    else
      echo "  Password     : sudah diubah lewat panel web (tidak cocok dengan $ENV_FILE)"
    fi
  else
    echo "  Password     : tidak tercatat di $ENV_FILE"
  fi
  echo "=============================================================="
}

cmd_set_domain() {
  require_root "$@"
  require_env
  local domain
  if [ "$#" -ge 1 ] && [ -n "$1" ]; then
    domain="$1"
  else
    read -r -p "  Domain/subdomain panel (contoh: derista.domainmu.com): " domain
  fi
  domain="$(printf '%s' "$domain" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  valid_domain "$domain" || fail "Domain tidak valid: $domain"
  env_set DERISTA_PANEL_DOMAIN "$domain"
  render_nginx_panel "$domain"
  sync_cf_dns "$domain"
  local https_port
  https_port="$(env_get DERISTA_NGINX_HTTPS_PORT)"; https_port="${https_port:-443}"
  if [ "$https_port" = "443" ] || [ "$https_port" = "0" ]; then
    ok "Panel bisa dibuka di https://$domain"
  else
    ok "Panel bisa dibuka di https://$domain:$https_port"
  fi
}

cmd_set_password() {
  require_root "$@"
  require_env
  local pass pass2 len
  if [ "$#" -ge 1 ] && [ -n "$1" ]; then
    pass="$1"
  else
    read -r -s -p "  Password admin baru (min 8 karakter): " pass; echo
    read -r -s -p "  Ulangi password baru: " pass2; echo
    [ "$pass" = "$pass2" ] || fail "Password tidak sama."
  fi
  len="${#pass}"
  [ "$len" -ge 8 ] || fail "Password minimal 8 karakter."

  DB_FILE="$(db_file)" node -e '
    const fs = require("node:fs");
    const crypto = require("node:crypto");
    const file = process.env.DB_FILE;
    let pass = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (pass += c));
    process.stdin.on("end", () => {
      pass = pass.replace(/\r?\n$/, "");
      let db;
      try { db = JSON.parse(fs.readFileSync(file, "utf8")); } catch { db = { entries: [], settings: {} }; }
      if (!db.settings) db.settings = {};
      if (Array.isArray(db.entries) === false) db.entries = [];
      const salt = crypto.randomBytes(16).toString("hex");
      const hash = crypto.scryptSync(pass, salt, 64).toString("hex");
      db.settings.passwordHash = "scrypt$" + salt + "$" + hash;
      const tmp = file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, file);
    });
  ' <<< "$pass"

  env_set DERISTA_ADMIN_PASSWORD "$pass"
  restart_panel
  if [ "$(login_status "$pass")" = "200" ]; then
    ok "Password admin berhasil diubah dan sudah bisa dipakai login."
  else
    warn "Password tersimpan, tetapi login uji gagal. Coba login di panel atau cek journalctl -u $SERVICE."
  fi
}

cmd_set_cf_token() {
  require_root "$@"
  require_env
  local token
  if [ "$#" -ge 1 ] && [ -n "$1" ]; then
    token="$1"
  else
    read -r -s -p "  API Token Cloudflare: " token; echo
  fi
  [ -n "$token" ] || fail "Token tidak boleh kosong."
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $token" \
    "https://api.cloudflare.com/client/v4/user/tokens/verify" 2>/dev/null || echo 000)"
  if [ "$code" != "200" ]; then
    fail "Token Cloudflare ditolak (HTTP $code). Pastikan token benar dan punya izin Zone DNS Edit."
  fi
  DB_FILE="$(db_file)" CF_TOKEN="$token" node -e '
    const fs = require("node:fs");
    const file = process.env.DB_FILE;
    let db;
    try { db = JSON.parse(fs.readFileSync(file, "utf8")); } catch { db = { entries: [], settings: {} }; }
    if (!db.settings) db.settings = {};
    db.settings.cfToken = process.env.CF_TOKEN;
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  '
  restart_panel
  ok "Token Cloudflare disimpan dan panel di-restart."
}

cmd_restart() {
  require_root "$@"
  require_env
  restart_panel
}

cmd_render() {
  require_root "$@"
  require_env
  local domain
  domain="$(env_get DERISTA_PANEL_DOMAIN)"; domain="${domain:-derista.dendikusnandi.my.id}"
  render_nginx_panel "$domain"
}

cmd_sync_dns() {
  require_root "$@"
  require_env
  local domain
  if [ "$#" -ge 1 ] && [ -n "$1" ]; then
    domain="$1"
  else
    domain="$(env_get DERISTA_PANEL_DOMAIN)"; domain="${domain:-derista.dendikusnandi.my.id}"
  fi
  sync_cf_dns "$domain"
}

cmd_install() {
  require_root "$@"
  if [ -f "$SRC_DIR/deploy/install.sh" ]; then
    exec bash "$SRC_DIR/deploy/install.sh" "$@"
  elif [ -f "$APP_DIR/deploy/install.sh" ]; then
    exec bash "$APP_DIR/deploy/install.sh" "$@"
  fi
  fail "install.sh tidak ditemukan. Jalankan dari folder sumber Derista."
}

usage() {
  cat <<EOF
Pemakaian: bash $0 <perintah> [argumen]
  status                  Tampilkan status panel, domain, URL, mapping, password
  set-domain <domain>     Ubah subdomain/domain panel + nginx + record DNS Cloudflare
  set-password [pass]     Ganti password admin panel (min 8 karakter)
  set-cf-token <token>    Simpan & uji API token Cloudflare
  restart                 Restart service panel
  render-nginx            Tulis ulang konfigurasi nginx panel
  sync-dns [domain]       Buat/periksa record DNS A panel di Cloudflare
  install                 Jalankan deploy/install.sh
EOF
}

main() {
  local cmd="${1:-}"
  [ "$#" -gt 0 ] && shift || true
  case "$cmd" in
    status) cmd_status "$@" ;;
    set-domain) cmd_set_domain "$@" ;;
    set-password) cmd_set_password "$@" ;;
    set-cf-token) cmd_set_cf_token "$@" ;;
    restart) cmd_restart "$@" ;;
    render-nginx) cmd_render "$@" ;;
    sync-dns) cmd_sync_dns "$@" ;;
    install) cmd_install "$@" ;;
    -h|--help|help|"") usage ;;
    *) usage; exit 1 ;;
  esac
}

main "$@"
