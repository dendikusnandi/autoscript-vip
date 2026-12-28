#!/usr/bin/env bash
# Pengaturan Panel Deristaku Manager dari terminal Linux (dipakai menu m-deristaku).
# Fokus: konfigurasi panel (domain/subdomain, token Cloudflare, password, service, cek & log).
# Kelola PM2, mapping port, dan mapping subdomain aplikasi lewat panel web.
#
# Pemakaian (sebagai root):
#   bash deploy/panel-config.sh status
#   bash deploy/panel-config.sh check
#   bash deploy/panel-config.sh logs [jumlah] [errors]
#   bash deploy/panel-config.sh cf-token show|zones|verify|reveal|set|delete
#   bash deploy/panel-config.sh set-domain [--dry-run] [fqdn]
#   bash deploy/panel-config.sh cleanup-domain [--yes] [fqdn]
#   bash deploy/panel-config.sh set-password [password-baru]
#   bash deploy/panel-config.sh restart | render-nginx | sync-dns [fqdn] | install

set -euo pipefail
export LC_ALL=C.UTF-8 2>/dev/null || true

ENV_DIR=/etc/deristaku
ENV_FILE="${DERISTAKU_ENV_FILE:-$ENV_DIR/deristaku.env}"
DATA_DIR_DEFAULT=/var/lib/deristaku
APP_DIR=/opt/deristaku
SERVICE=deristaku
BACKUP_DIR=/root/deristaku-backup
CF_API="https://api.cloudflare.com/client/v4"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

C='\033[0;36m'
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
BOLD='\033[1m'
GRAY='\033[0;90m'
NC='\033[0m'

ok() { echo -e "  ${GREEN}✔${NC} $*"; }
warn() { echo -e "  ${YELLOW}!${NC} $*"; }
fail() { echo -e "  ${RED}✘${NC} $*" >&2; exit 1; }
info() { echo -e "  ${C}•${NC} $*"; }
step() { echo -e "${C}${BOLD}$*${NC}"; }

# ---------- Kotak UI rapi (lebar dalam 60) ----------
UI_W=60
ui_top() { printf "${C}╭%s╮${NC}\n" "$(printf '─%.0s' $(seq 1 "$UI_W"))"; }
ui_mid() { printf "${C}├%s┤${NC}\n" "$(printf '─%.0s' $(seq 1 "$UI_W"))"; }
ui_bot() { printf "${C}╰%s╯${NC}\n" "$(printf '─%.0s' $(seq 1 "$UI_W"))"; }
ui_title() {
  local t="$1" len pad l r
  len="${#t}"
  pad=$((UI_W - len))
  l=$((pad / 2)); r=$((pad - l))
  printf "${C}│${NC}%*s${BOLD}%s${NC}%*s${C}│${NC}\n" "$l" "" "$t" "$r" ""
}
ui_row() {
  local label="$1" value="$2" color="${3:-}"
  local short
  short="$(printf '%.*s' 40 "$value")"
  local padded
  padded="$(printf '%-40s' "$short")"
  if [ -n "$color" ]; then
    printf "${C}│${NC} %-15s : %b%s%b ${C}│${NC}\n" "$label" "$color" "$padded" "$NC"
  else
    printf "${C}│${NC} %-15s : %s ${C}│${NC}\n" "$label" "$padded"
  fi
}
ui_text() {
  local text="$1" color="${2:-}"
  local short
  short="$(printf '%.*s' "$UI_W" "$text")"
  local padded
  padded="$(printf '%-*s' "$UI_W" "$short")"
  if [ -n "$color" ]; then
    printf "${C}│${NC}%b%s%b${C}│${NC}\n" "$color" "$padded" "$NC"
  else
    printf "${C}│${NC}%s${C}│${NC}\n" "$padded"
  fi
}

# ---------- Dasar ----------
require_root() {
  if [ "$(id -u)" -ne 0 ]; then
    fail "Jalankan sebagai root: sudo bash $0 $*"
  fi
}

require_env() {
  if [ ! -f "$ENV_FILE" ]; then
    fail "Panel Deristaku belum terpasang ($ENV_FILE tidak ada). Jalankan install dulu."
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
data_dir() { local d; d="$(env_get DERISTAKU_DATA_DIR)"; echo "${d:-$DATA_DIR_DEFAULT}"; }
db_file() { echo "$(data_dir)/db.json"; }
current_domain() { local d; d="$(env_get DERISTAKU_PANEL_DOMAIN)"; echo "${d:-deristaku.dendikusnandi.my.id}"; }
nginx_dir() { local d; d="$(env_get DERISTAKU_NGINX_DIR)"; echo "${d:-/etc/nginx/sites-available}"; }
nginx_enabled_dir() { local d; d="$(env_get DERISTAKU_NGINX_ENABLED_DIR)"; echo "${d:-/etc/nginx/sites-enabled}"; }
https_port() { local p; p="$(env_get DERISTAKU_NGINX_HTTPS_PORT)"; echo "${p:-443}"; }
http_port() { local p; p="$(env_get DERISTAKU_NGINX_HTTP_PORT)"; echo "${p:-80}"; }
vps_ip_env() { local ip; ip="$(env_get DERISTAKU_VPS_IP)"; [ -n "$ip" ] || ip="$(json_get vpsIp)"; echo "$ip"; }

panel_url() {
  local d hp
  d="$(current_domain)"
  hp="$(https_port)"
  if [ "$hp" = "443" ] || [ "$hp" = "0" ]; then
    echo "https://$d"
  else
    echo "https://$d:$hp"
  fi
}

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

json_set() {
  local key="$1" value="$2" file
  file="$(db_file)"
  DB_FILE="$file" JSON_KEY="$key" JSON_VALUE="$value" node -e '
    const fs = require("node:fs");
    const file = process.env.DB_FILE;
    let db;
    try { db = JSON.parse(fs.readFileSync(file, "utf8")); } catch { db = { entries: [], settings: {} }; }
    if (!db.settings) db.settings = {};
    if (!Array.isArray(db.entries)) db.entries = [];
    db.settings[process.env.JSON_KEY] = process.env.JSON_VALUE;
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  '
}

restart_panel() {
  systemctl restart "$SERVICE"
  local port i code
  port="$(panel_port)"
  for i in $(seq 1 30); do
    code="$(curl -s --noproxy '*' -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:$port/api/auth/me" 2>/dev/null || true)"
    if [ "$code" = "200" ] || [ "$code" = "401" ]; then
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
  curl -s --noproxy '*' -o /dev/null -w '%{http_code}' --max-time 5 -X POST \
    -H 'Content-Type: application/json' \
    --data-binary @<(TEST_PASSWORD="$pass" node -e 'process.stdout.write(JSON.stringify({ password: process.env.TEST_PASSWORD || "" }))') \
    "http://127.0.0.1:$port/api/auth/login" 2>/dev/null || echo 000
}

valid_domain() {
  printf '%s' "$1" | grep -qE '^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$'
}

# ---------- Cloudflare ----------
cf_token() { json_get cfToken; }

cf_mask() {
  local t="$1"
  if [ "${#t}" -le 12 ]; then
    printf '********'
  else
    printf '%s...%s' "${t:0:6}" "${t: -4}"
  fi
}

cf_req() {
  local token="$1" method="$2" path="$3" data="${4:-}"
  if [ -n "$data" ]; then
    curl -sS --max-time 20 -X "$method" \
      -K <(printf 'header = "Authorization: Bearer %s"\nheader = "Content-Type: application/json"\n' "$token") \
      --data-binary "$data" "$CF_API$path" 2>/dev/null || true
  else
    curl -sS --max-time 20 -X "$method" \
      -K <(printf 'header = "Authorization: Bearer %s"\n' "$token") "$CF_API$path" 2>/dev/null || true
  fi
}

cf_call() {
  cf_req "$(cf_token)" "$@"
}

cf_verify_result() {
  local body="$1"
  printf '%s' "$body" | node -e '
    let d = "";
    process.stdin.on("data", (c) => (d += c));
    process.stdin.on("end", () => {
      try {
        const j = JSON.parse(d);
        if (j.success) {
          const st = (j.result && j.result.status) || "active";
          process.stdout.write("ok|" + st);
        } else {
          process.stdout.write("bad|" + ((j.errors && j.errors[0] && j.errors[0].message) || "token ditolak"));
        }
      } catch { process.stdout.write("bad|respon tidak valid"); }
    });
  '
}

cf_verify_token() {
  local token="$1" body
  [ -n "$token" ] || { echo "none|token kosong"; return 0; }
  body="$(cf_req "$token" GET /user/tokens/verify)"
  cf_verify_result "$body"
}

parse_zones() {
  node -e '
    let d = "";
    process.stdin.on("data", (c) => (d += c));
    process.stdin.on("end", () => {
      try {
        const j = JSON.parse(d);
        if (!j.success || !Array.isArray(j.result)) return;
        for (const z of j.result) console.log(z.name + "|" + z.id + "|" + (z.status || "active"));
      } catch {}
    });
  '
}

ZONES_LOADED=0
ZONES_CACHE=""
load_zones() {
  [ "$ZONES_LOADED" = "1" ] && return 0
  local token page body lines n all=""
  token="$(cf_token)"
  ZONES_LOADED=1
  ZONES_CACHE=""
  [ -n "$token" ] || return 0
  page=1
  while [ "$page" -le 5 ]; do
    body="$(cf_req "$token" GET "/zones?per_page=50&page=$page")"
    lines="$(printf '%s' "$body" | parse_zones)"
    [ -n "$lines" ] || break
    all="${all}${lines}"$'\n'
    n="$(printf '%s\n' "$lines" | grep -c . || true)"
    [ "$n" -lt 50 ] && break
    page=$((page + 1))
  done
  ZONES_CACHE="$all"
}

zones_lines() {
  load_zones
  printf '%s' "$ZONES_CACHE"
}

zone_lookup() {
  local fqdn="$1" name id status best_name="" best_id="" out
  while IFS='|' read -r name id status; do
    [ -n "$name" ] || continue
    if [ "$fqdn" = "$name" ] || [[ "$fqdn" == *".$name" ]]; then
      if [ "${#name}" -gt "${#best_name}" ]; then
        best_name="$name"
        best_id="$id"
      fi
    fi
  done < <(zones_lines)
  if [ -n "$best_id" ]; then
    out="${best_name}|${best_id}"
    printf '%s' "$out"
  fi
}

cf_zone_error() {
  local body="$1"
  printf '%s' "$body" | node -e '
    let d = "";
    process.stdin.on("data", (c) => (d += c));
    process.stdin.on("end", () => {
      try {
        const j = JSON.parse(d);
        process.stdout.write(((j.errors && j.errors[0] && j.errors[0].message) || "permintaan gagal"));
      } catch { process.stdout.write("respon tidak valid"); }
    });
  '
}

cf_success() {
  printf '%s' "$1" | grep -q '"success":true'
}

cf_dns_payload() {
  local name="$1" ip="$2" proxied="${3:-true}"
  PAYLOAD_NAME="$name" PAYLOAD_IP="$ip" PAYLOAD_PROXIED="$proxied" node -e '
    process.stdout.write(JSON.stringify({
      type: "A",
      name: process.env.PAYLOAD_NAME,
      content: process.env.PAYLOAD_IP,
      ttl: 1,
      proxied: process.env.PAYLOAD_PROXIED === "true",
    }));
  '
}

cf_dns_ensure() {
  local fqdn="$1" ip="$2" zone zone_id body rec rid content resp payload err
  if [ -z "$ip" ]; then
    warn "IP VPS belum diketahui, DNS dilewati."
    return 1
  fi
  zone="$(zone_lookup "$fqdn")"
  if [ -z "$zone" ]; then
    warn "Zone Cloudflare untuk $fqdn tidak ditemukan di token ini."
    return 1
  fi
  zone_id="${zone#*|}"
  body="$(cf_call GET "/zones/$zone_id/dns_records?type=A&name=$fqdn")"
  rec="$(printf '%s' "$body" | node -e '
    let d = "";
    process.stdin.on("data", (c) => (d += c));
    process.stdin.on("end", () => {
      try {
        const j = JSON.parse(d);
        const r = j.result && j.result[0];
        if (r) process.stdout.write(r.id + "|" + (r.content || ""));
      } catch {}
    });
  ')"
  payload="$(cf_dns_payload "$fqdn" "$ip" true)"
  if [ -z "$rec" ]; then
    resp="$(cf_call POST "/zones/$zone_id/dns_records" "$payload")"
    if cf_success "$resp"; then
      ok "DNS dibuat: A $fqdn → $ip (Proxied)"
    else
      err="$(cf_zone_error "$resp")"
      warn "Gagal membuat record DNS untuk $fqdn: $err"
      return 1
    fi
  else
    rid="${rec%%|*}"
    content="${rec#*|}"
    if [ "$content" = "$ip" ]; then
      ok "DNS sudah benar: A $fqdn → $ip (Proxied)"
    else
      resp="$(cf_call PUT "/zones/$zone_id/dns_records/$rid" "$payload")"
      if cf_success "$resp"; then
        ok "DNS diperbarui: A $fqdn → $ip (sebelumnya $content)"
      else
        err="$(cf_zone_error "$resp")"
        warn "Gagal memperbarui record DNS $fqdn: $err"
        return 1
      fi
    fi
  fi
  return 0
}

cf_dns_records_for() {
  local fqdn="$1" zone zone_id body
  zone="$(zone_lookup "$fqdn")"
  [ -n "$zone" ] || return 0
  zone_id="${zone#*|}"
  body="$(cf_call GET "/zones/$zone_id/dns_records?per_page=100&name=$fqdn")"
  printf '%s' "$body" | node -e '
    let d = "";
    process.stdin.on("data", (c) => (d += c));
    process.stdin.on("end", () => {
      try {
        const j = JSON.parse(d);
        if (!j.success || !Array.isArray(j.result)) return;
        for (const r of j.result) {
          console.log([r.id, r.type, r.name, r.content || "", r.proxied ? "1" : "0"].join("|"));
        }
      } catch {}
    });
  '
}

# Hapus record DNS sebuah fqdn (hanya A, AAAA, CNAME) di Cloudflare.
cf_dns_delete_name() {
  local fqdn="$1" zone zone_id recs line id type name content deleted=0 skipped=0 total=0 resp err
  zone="$(zone_lookup "$fqdn")"
  if [ -z "$zone" ]; then
    warn "Zone Cloudflare untuk $fqdn tidak ditemukan, record DNS dilewati."
    return 1
  fi
  zone_id="${zone#*|}"
  recs="$(cf_dns_records_for "$fqdn")"
  if [ -z "$recs" ]; then
    info "Tidak ada record DNS untuk $fqdn"
    return 0
  fi
  while IFS='|' read -r id type name content _; do
    [ -n "$id" ] || continue
    total=$((total + 1))
    case "$type" in
      A | AAAA | CNAME)
        resp="$(cf_call DELETE "/zones/$zone_id/dns_records/$id")"
        if cf_success "$resp"; then
          deleted=$((deleted + 1))
          ok "DNS dihapus: $type $name → $content"
        else
          err="$(cf_zone_error "$resp")"
          warn "Gagal hapus $type $name: $err"
        fi
        ;;
      *)
        skipped=$((skipped + 1))
        info "Lewati $type $name (tipe tidak dihapus otomatis)"
        ;;
    esac
  done <<< "$recs"
  if [ "$total" -gt 0 ] && [ "$deleted" -eq 0 ] && [ "$skipped" -eq "$total" ]; then
    info "Tidak ada record A/AAAA/CNAME untuk $fqdn yang perlu dihapus"
  fi
  return 0
}

# ---------- Nginx ----------
render_nginx_panel() {
  local domain http_p https_p port nginx_d enabled_d cert key listen ssl tmp backup short
  domain="$1"
  http_p="$(http_port)"
  https_p="$(https_port)"
  port="$(panel_port)"
  nginx_d="$(nginx_dir)"
  enabled_d="$(nginx_enabled_dir)"
  cert="$(env_get DERISTAKU_ORIGIN_CERT)"; cert="${cert:-/etc/ssl/deristaku/origin.crt}"
  key="$(env_get DERISTAKU_ORIGIN_KEY)"; key="${key:-/etc/ssl/deristaku/origin.key}"

  mkdir -p "$nginx_d"
  listen=""
  [ "$http_p" != "0" ] && listen="${listen}    listen $http_p;
    listen [::]:$http_p;
"
  ssl=""
  if [ "$https_p" != "0" ]; then
    if [ ! -f "$cert" ] || [ ! -f "$key" ]; then
      mkdir -p "$(dirname "$cert")" "$(dirname "$key")"
      openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \
        -subj "/CN=deristaku-origin" -keyout "$key" -out "$cert" >/dev/null 2>&1
      chmod 600 "$key"
      chmod 644 "$cert"
    fi
    listen="${listen}    listen $https_p ssl http2;
    listen [::]:$https_p ssl http2;
"
    ssl="    ssl_certificate $cert;
    ssl_certificate_key $key;
"
  fi

  backup=""
  if [ -f "$nginx_d/deristaku-panel.conf" ]; then
    backup="$(mktemp)"
    cp "$nginx_d/deristaku-panel.conf" "$backup"
  fi
  tmp="$(mktemp)"
  cat > "$tmp" <<EOF
# Panel Deristaku Manager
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
  mv "$tmp" "$nginx_d/deristaku-panel.conf"
  chmod 600 "$nginx_d/deristaku-panel.conf"
  if [ "$nginx_d" != "$enabled_d" ]; then
    mkdir -p "$enabled_d"
    ln -sf "$nginx_d/deristaku-panel.conf" "$enabled_d/deristaku-panel.conf"
  fi
  if ! nginx -t >/dev/null 2>&1; then
    if [ -n "$backup" ]; then
      cp "$backup" "$nginx_d/deristaku-panel.conf"
      rm -f "$backup"
      nginx -t >/dev/null 2>&1 || true
    fi
    fail "Konfigurasi nginx tidak valid, perubahan dibatalkan. Cek: nginx -t"
  fi
  [ -n "$backup" ] && rm -f "$backup"
  systemctl enable nginx >/dev/null 2>&1 || true
  systemctl reload nginx 2>/dev/null || systemctl restart nginx
  short="$domain"
  ok "Konfigurasi nginx panel: $short (HTTP:$http_p HTTPS:$https_p → 127.0.0.1:$port)"
}

nginx_files_for_domain() {
  local fqdn="$1" d f base esc
  esc="$(printf '%s' "$fqdn" | sed 's/[][\.^$*+?(){}|\\]/\\&/g')"
  for d in "$(nginx_dir)" "$(nginx_enabled_dir)" /etc/nginx/sites-available /etc/nginx/sites-enabled /etc/nginx/conf.d; do
    [ -d "$d" ] || continue
    for f in "$d"/*; do
      [ -e "$f" ] || [ -L "$f" ] || continue
      base="$(basename "$f")"
      [ "$base" = "deristaku-panel.conf" ] && continue
      [ -f "$f" ] || continue
      if grep -qE "server_name[^;]*[[:space:]]${esc}([[:space:];]|$)" "$f" 2>/dev/null; then
        printf '%s\n' "$f"
      fi
    done
  done
}

cleanup_old_nginx() {
  local fqdn="$1" files f base ts backup found=0 manager
  files="$(nginx_files_for_domain "$fqdn")"
  if [ -z "$files" ]; then
    info "Tidak ada konfigurasi nginx lain untuk $fqdn"
  else
    ts="$(date +%Y%m%d-%H%M%S)"
    while IFS= read -r f; do
      [ -n "$f" ] || continue
      base="$(basename "$f")"
      if [ "$base" = "deristaku-manager.conf" ]; then
        warn "Mapping di $base masih memakai $fqdn — hapus entrinya lewat panel web agar tidak ikut terhapus."
        continue
      fi
      if [ -L "$f" ]; then
        rm -f "$f"
        ok "Symlink nginx lama dihapus: $f"
      else
        mkdir -p "$BACKUP_DIR"
        backup="$BACKUP_DIR/$ts-$base"
        mv "$f" "$backup"
        ok "Nginx lama dihapus: $f (backup: $backup)"
      fi
      found=1
    done <<< "$files"
    [ "$found" = "1" ] || info "Tidak ada file nginx lama yang dihapus"
  fi
  manager="$(nginx_dir)/deristaku-manager.conf"
  if [ -f "$manager" ] && grep -qE "server_name[^;]*[[:space:]]$(printf '%s' "$fqdn" | sed 's/[][\.^$*+?(){}|\\]/\\&/g')([[:space:];]|$)" "$manager" 2>/dev/null; then
    warn "File mapping $manager masih menyebut $fqdn. Hapus mapping itu lewat panel web."
  fi
}

cleanup_old_domain() {
  local fqdn="$1" rc=0
  step "  Membersihkan subdomain lama: $fqdn"
  cleanup_old_nginx "$fqdn"
  cf_dns_delete_name "$fqdn" || rc=1
  return "$rc"
}

# ---------- Pilih zone / subdomain ----------
SELECTED_ZONE_NAME=""
SELECTED_ZONE_ID=""
SELECTED_FQDN=""

select_zone_interactive() {
  local zones=() i choice z name id status
  mapfile -t zones < <(zones_lines | sed '/^$/d')
  if [ "${#zones[@]}" -eq 0 ]; then
    fail "Tidak ada domain di akun Cloudflare token ini. Cek izin token (Zone:Read) atau ganti token lewat menu [7]."
  fi
  echo -e "  ${C}Pilih domain di Cloudflare:${NC}"
  i=1
  for z in "${zones[@]}"; do
    IFS='|' read -r name id status <<< "$z"
    printf "    [%d] %-32s (%s)\n" "$i" "$name" "$status"
    i=$((i + 1))
  done
  while true; do
    read -r -p "  Pilih nomor domain [1-${#zones[@]}] (0 = batal): " choice || exit 1
    if [ "$choice" = "0" ]; then
      echo "  Dibatalkan."
      exit 0
    fi
    if [[ "$choice" =~ ^[0-9]+$ ]] && [ "$choice" -ge 1 ] && [ "$choice" -le "${#zones[@]}" ]; then
      break
    fi
    warn "Pilihan tidak valid."
  done
  IFS='|' read -r name id status <<< "${zones[$((choice - 1))]}"
  SELECTED_ZONE_NAME="$name"
  SELECTED_ZONE_ID="$id"
  ok "Domain dipilih: $name"
}

prompt_subdomain() {
  local zone_name="$1" label
  read -r -p "  Subdomain panel (contoh: deristaku / panel / www; kosongkan = root $zone_name): " label || exit 1
  label="$(printf '%s' "$label" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  if [ -z "$label" ] || [ "$label" = "@" ]; then
    SELECTED_FQDN="$zone_name"
  else
    label="${label%.}"
    SELECTED_FQDN="${label}.${zone_name}"
  fi
  valid_domain "$SELECTED_FQDN" || fail "Nama subdomain tidak valid: $SELECTED_FQDN"
}

# ---------- Perintah: token Cloudflare ----------
cf_token_show() {
  local token verify status msg zones count z name id st
  token="$(cf_token)"
  echo
  ui_top
  ui_title "TOKEN CLOUDFLARE"
  ui_mid
  if [ -z "$token" ]; then
    ui_row "Token" "Belum diatur" "$YELLOW"
    ui_row "Status" "Atur lewat menu [7] -> Ganti / Set token" "$GRAY"
    ui_bot
    return 0
  fi
  ui_row "Token" "$(cf_mask "$token") (${#token} karakter)" "$GREEN"
  verify="$(cf_verify_token "$token")"
  status="${verify%%|*}"
  msg="${verify#*|}"
  if [ "$status" = "ok" ]; then
    ui_row "Verifikasi" "Aktif" "$GREEN"
  else
    ui_row "Verifikasi" "Gagal: $msg" "$RED"
  fi
  if [ "$status" = "ok" ]; then
    load_zones
    zones="$(zones_lines | sed '/^$/d')"
    count=0
    [ -n "$zones" ] && count="$(printf '%s\n' "$zones" | grep -c .)"
    ui_row "Daftar domain" "$count zone terdeteksi"
    ui_mid
    if [ "$count" -eq 0 ]; then
      ui_text "  Belum ada zone yang bisa diakses token ini." "$GRAY"
    else
      while IFS='|' read -r name id st; do
        [ -n "$name" ] || continue
        ui_text "  - $name  ($st)"
      done <<< "$zones"
    fi
  fi
  ui_bot
}

cf_token_zones() {
  local token zones name id st count=0
  token="$(cf_token)"
  [ -n "$token" ] || fail "Token Cloudflare belum diatur. Jalankan: panel-config.sh cf-token set"
  echo
  ui_top
  ui_title "DAFTAR DOMAIN CLOUDFLARE"
  ui_mid
  zones="$(zones_lines | sed '/^$/d')"
  if [ -z "$zones" ]; then
    ui_text "  Tidak ada zone yang bisa diakses token ini." "$YELLOW"
    ui_text "  Pastikan token punya izin Zone:Read." "$GRAY"
  else
    while IFS='|' read -r name id st; do
      [ -n "$name" ] || continue
      count=$((count + 1))
      ui_text "  [$count] $name  ($st)"
    done <<< "$zones"
  fi
  ui_bot
}

cmd_cf_token() {
  local action="${1:-show}"
  [ "$#" -gt 0 ] && shift || true
  require_root "$@"
  require_env
  case "$action" in
    show | info | "") cf_token_show ;;
    zones | list) cf_token_zones ;;
    verify)
      local v
      v="$(cf_verify_token "$(cf_token)")"
      if [ "${v%%|*}" = "ok" ]; then
        ok "Token Cloudflare aktif (${v#*|})"
      else
        fail "Token Cloudflare bermasalah: ${v#*|}"
      fi
      ;;
    reveal)
      local t
      t="$(cf_token)"
      [ -n "$t" ] || fail "Token Cloudflare belum diatur."
      echo "$t"
      ;;
    set)
      local token verify status msg resp err body count
      if [ "$#" -ge 1 ] && [ -n "$1" ]; then
        token="$1"
      else
        read -r -s -p "  API Token Cloudflare baru: " token; echo
      fi
      token="$(printf '%s' "$token" | tr -d '[:space:]')"
      [ -n "$token" ] || fail "Token tidak boleh kosong."
      verify="$(cf_verify_token "$token")"
      status="${verify%%|*}"
      msg="${verify#*|}"
      if [ "$status" != "ok" ]; then
        fail "Token ditolak Cloudflare: $msg"
      fi
      body="$(cf_req "$token" GET "/zones?per_page=50")"
      count="$(printf '%s' "$body" | parse_zones | grep -c . || true)"
      json_set cfToken "$token"
      restart_panel
      ok "Token Cloudflare disimpan (status: $msg, $count domain terdeteksi)."
      if [ "$count" = "0" ]; then
        warn "Token aktif tetapi tidak bisa membaca domain. Beri izin Zone:Read + DNS:Edit di Cloudflare."
      fi
      ;;
    delete | remove)
      local t confirm=0
      t="$(cf_token)"
      [ -n "$t" ] || fail "Token Cloudflare memang belum diatur."
      if [ "${1:-}" = "--yes" ] || [ "${1:-}" = "-y" ]; then
        confirm=1
      else
        read -r -p "  Hapus token Cloudflare dari panel? (y/N): " ans || exit 1
        if [ "$ans" = "y" ] || [ "$ans" = "Y" ]; then confirm=1; fi
      fi
      [ "$confirm" = "1" ] || { echo "  Dibatalkan."; return 0; }
      json_set cfToken ""
      restart_panel
      ok "Token Cloudflare dihapus dari panel."
      ;;
    *)
      fail "Aksi tidak dikenal: $action (pakai: show | zones | verify | reveal | set | delete)"
      ;;
  esac
}

# ---------- Perintah: domain panel ----------
print_domain_plan() {
  local fqdn="$1" old="$2" vps_ip="$3" local_only="$4"
  echo
  ui_top
  ui_title "RENCANA PERUBAHAN SUBDOMAIN"
  ui_mid
  ui_row "Domain baru" "$fqdn"
  ui_row "Domain lama" "${old:--}"
  ui_row "IP VPS" "${vps_ip:-tidak diketahui}"
  ui_row "Nginx" "$(nginx_dir)/deristaku-panel.conf"
  if [ "$local_only" = "0" ]; then
    ui_row "DNS CF" "A $fqdn"
    ui_text "  -> ${vps_ip:-?} (Proxied), otomatis"
    if [ "$old" != "$fqdn" ] && [ -n "$old" ]; then
      ui_row "Bersihkan" "$old"
      ui_text "  -> DNS + nginx lama dihapus"
    fi
  fi
  ui_bot
}

cmd_set_domain() {
  require_root "$@"
  require_env
  local dry=0 local_only=0 yes=0 explicit=0 fqdn="" old zone token vps_ip confirm
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --dry-run | -n) dry=1 ;;
      --local) local_only=1 ;;
      --yes | -y) yes=1 ;;
      -*) fail "Opsi tidak dikenal: $1" ;;
      *) fqdn="$1"; explicit=1 ;;
    esac
    shift
  done

  token="$(cf_token)"
  if [ "$local_only" = "0" ]; then
    if [ -z "$token" ]; then
      fail "Token Cloudflare belum diatur. Atur dulu lewat menu [7] (Kelola Token Cloudflare) atau: bash $0 cf-token set"
    fi
    local v
    v="$(cf_verify_token "$token")"
    if [ "${v%%|*}" != "ok" ]; then
      fail "Token Cloudflare tidak valid (${v#*|}): ${v#*|}. Ganti lewat menu [7]."
    fi
  fi

  if [ -n "$fqdn" ]; then
    fqdn="$(printf '%s' "$fqdn" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
    valid_domain "$fqdn" || fail "Domain tidak valid: $fqdn"
    if [ "$local_only" = "0" ]; then
      zone="$(zone_lookup "$fqdn")"
      if [ -z "$zone" ]; then
        fail "Domain $fqdn tidak ada di akun Cloudflare token ini. Pilih domain yang tersedia lewat menu interaktif."
      fi
    fi
  elif [ "$local_only" = "0" ]; then
    select_zone_interactive
    prompt_subdomain "$SELECTED_ZONE_NAME"
    fqdn="$SELECTED_FQDN"
  else
    read -r -p "  Domain/subdomain panel (contoh: deristaku.domainmu.com): " fqdn || exit 1
    fqdn="$(printf '%s' "$fqdn" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
    valid_domain "$fqdn" || fail "Domain tidak valid: $fqdn"
  fi

  old="$(current_domain)"
  vps_ip="$(vps_ip_env)"

  if [ "$dry" = "1" ]; then
    print_domain_plan "$fqdn" "$old" "$vps_ip" "$local_only"
    echo "  (mode --dry-run: tidak ada yang diubah)"
    return 0
  fi

  if [ "$explicit" = "0" ] && [ "$yes" = "0" ]; then
    print_domain_plan "$fqdn" "$old" "$vps_ip" "$local_only"
    echo
    read -r -p "  Terapkan perubahan subdomain ke $fqdn? (y/N): " confirm || exit 1
    if [ "$confirm" != "y" ] && [ "$confirm" != "Y" ]; then
      echo "  Dibatalkan."
      return 0
    fi
  fi

  echo
  step "  Mengatur subdomain panel → $fqdn"
  env_set DERISTAKU_PANEL_DOMAIN "$fqdn"
  render_nginx_panel "$fqdn"

  if [ "$local_only" = "0" ]; then
    cf_dns_ensure "$fqdn" "$vps_ip" || true
  fi

  if [ -n "$old" ] && [ "$old" != "$fqdn" ]; then
    local old_list rest d rc
    old_list="$old $(env_get DERISTAKU_PANEL_OLD_DOMAINS)"
    rest=""
    for d in $old_list; do
      [ -n "$d" ] || continue
      [ "$d" = "$fqdn" ] && continue
      if [ "$local_only" = "1" ]; then
        cleanup_old_nginx "$d" || true
      else
        rc=0
        cleanup_old_domain "$d" || rc=1
        [ "$rc" = "0" ] || rest="$rest $d"
      fi
    done
    rest="$(printf '%s' "$rest" | sed 's/^ *//')"
    env_set DERISTAKU_PANEL_OLD_DOMAINS "$rest"
  fi

  local hp
  hp="$(https_port)"
  echo
  if [ "$hp" = "443" ] || [ "$hp" = "0" ]; then
    ok "Selesai. Panel bisa dibuka di https://$fqdn"
  else
    ok "Selesai. Panel bisa dibuka di https://$fqdn:$hp"
  fi
}

preview_cleanup() {
  local fqdn="$1" recs files line id type name content proxied count=0
  echo
  ui_top
  ui_title "PEMBERSIHAN SUBDOMAIN LAMA"
  ui_mid
  ui_row "Subdomain" "$fqdn"
  if [ -n "$(cf_token)" ]; then
    recs="$(cf_dns_records_for "$fqdn")"
    if [ -z "$recs" ]; then
      ui_text "  DNS Cloudflare : tidak ada record"
    else
      while IFS='|' read -r id type name content proxied; do
        [ -n "$id" ] || continue
        case "$type" in
          A | AAAA | CNAME)
            count=$((count + 1))
            ui_text "  Hapus DNS  : $type $name"
            ui_text "               -> $content"
            ;;
          *) ui_text "  Lewati DNS : $type $name" "$GRAY" ;;
        esac
      done <<< "$recs"
    fi
  else
    ui_text "  DNS Cloudflare : token belum diatur, dilewati" "$YELLOW"
  fi
  files="$(nginx_files_for_domain "$fqdn")"
  if [ -z "$files" ]; then
    ui_text "  Nginx : tidak ada file khusus subdomain ini"
  else
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      [ "$(basename "$line")" = "deristaku-manager.conf" ] && continue
      ui_text "  Hapus nginx : $line"
    done <<< "$files"
  fi
  ui_bot
}

cmd_cleanup_domain() {
  require_root "$@"
  require_env
  local fqdn="" yes=0 confirm ans cur
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --yes | -y) yes=1 ;;
      -*) fail "Opsi tidak dikenal: $1" ;;
      *) fqdn="$1" ;;
    esac
    shift
  done
  if [ "$yes" = "0" ] && [ -z "$(cf_token)" ]; then
    fail "Token Cloudflare belum diatur. Atur dulu lewat menu [7]."
  fi
  if [ -z "$fqdn" ]; then
    if [ -z "$(cf_token)" ]; then
      read -r -p "  Subdomain yang dibersihkan (contoh: lama.domain.com): " fqdn || exit 1
    else
      select_zone_interactive
      read -r -p "  Subdomain lama yang mau dihapus di $SELECTED_ZONE_NAME (contoh: lama / www; 0 = batal): " ans || exit 1
      [ "$ans" = "0" ] && { echo "  Dibatalkan."; return 0; }
      ans="$(printf '%s' "$ans" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
      [ -n "$ans" ] || fail "Subdomain tidak boleh kosong."
      if [[ "$ans" == *.* ]]; then
        fqdn="$ans"
      else
        fqdn="${ans}.${SELECTED_ZONE_NAME}"
      fi
    fi
  fi
  fqdn="$(printf '%s' "$fqdn" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  valid_domain "$fqdn" || fail "Domain tidak valid: $fqdn"
  cur="$(current_domain)"
  if [ "$fqdn" = "$cur" ]; then
    fail "$fqdn adalah domain panel yang sedang aktif. Ganti dulu ke subdomain baru (menu Atur Subdomain), domain lama otomatis dibersihkan."
  fi
  preview_cleanup "$fqdn"
  if [ "$yes" = "0" ]; then
    echo
    read -r -p "  Lanjut hapus DNS & konfigurasi nginx untuk $fqdn? (y/N): " confirm || exit 1
    [ "$confirm" = "y" ] || [ "$confirm" = "Y" ] || { echo "  Dibatalkan."; return 0; }
  fi
  echo
  cleanup_old_domain "$fqdn" || true
}

# ---------- Perintah: status / check / log ----------
port_owners() {
  local p="$1"
  [ -n "$p" ] && [ "$p" != "0" ] || return 0
  command -v ss >/dev/null 2>&1 || return 0
  ss -ltnpH "sport = :$p" 2>/dev/null | grep -oE '"[^"]+",pid=[0-9]+' | sort -u | while IFS= read -r item; do
    local name pid cwd
    name="${item%%,pid=*}"
    name="${name#\"}"
    name="${name%\"}"
    pid="${item##*pid=}"
    cwd="$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)"
    printf '%s|%s|%s\n' "$name" "$pid" "$cwd"
  done
}

port_owner_text() {
  local p="$1" out="" name pid cwd
  while IFS='|' read -r name pid cwd; do
    [ -n "$name" ] || continue
    [ -n "$out" ] && out="$out, "
    out="${out}${name} PID $pid${cwd:+, $cwd}"
  done < <(port_owners "$p")
  printf '%s' "$out"
}

port_owned_by_panel() {
  local p="$1" name pid cwd
  while IFS='|' read -r name pid cwd; do
    [ -n "$cwd" ] || continue
    case "$cwd" in
      "$APP_DIR" | "$APP_DIR"/*) return 0 ;;
    esac
  done < <(port_owners "$p")
  return 1
}

ui_port_owners_row() {
  local p="$1" name pid cwd first=1
  while IFS='|' read -r name pid cwd; do
    [ -n "$name" ] || continue
    if [ "$first" = 1 ]; then
      ui_row "Pemilik port" "$name PID $pid${cwd:+, $cwd}"
      first=0
    else
      ui_row "" "$name PID $pid${cwd:+, $cwd}"
    fi
  done < <(port_owners "$p")
}

cmd_status() {
  require_env
  local domain port hp state token verify vstatus vmsg zones_count pass code
  domain="$(current_domain)"
  port="$(panel_port)"
  hp="$(https_port)"
  state="$(systemctl is-active "$SERVICE" 2>/dev/null || true)"
  echo
  ui_top
  ui_title "STATUS PANEL DERISTAKU"
  ui_mid
  if [ "$state" = "active" ]; then
    ui_row "Service" "Aktif ($SERVICE)" "$GREEN"
  else
    ui_row "Service" "Tidak aktif ($SERVICE)" "$RED"
  fi
  ui_row "Folder panel" "$APP_DIR"
  ui_row "Folder data" "$(data_dir)"
  ui_row "Domain" "$domain"
  if [ "$hp" = "443" ] || [ "$hp" = "0" ]; then
    ui_row "URL" "https://$domain" "$C"
  else
    ui_row "URL" "https://$domain:$hp" "$C"
  fi
  ui_row "Panel lokal" "http://127.0.0.1:$port"
  if port_listening "$port"; then
    if port_owned_by_panel "$port"; then
      ui_row "Port panel" "$port - panel $SERVICE" "$GREEN"
    else
      ui_row "Port panel" "$port - proses lain" "$YELLOW"
    fi
    ui_port_owners_row "$port"
  else
    ui_row "Port panel" "$port - tertutup" "$RED"
  fi
  ui_row "IP VPS" "$(vps_ip_env)"
  ui_row "Port nginx" "HTTP $(http_port) / HTTPS $(https_port)"
  token="$(cf_token)"
  if [ -z "$token" ]; then
    ui_row "Token CF" "Belum diatur" "$YELLOW"
  else
    verify="$(cf_verify_token "$token")"
    vstatus="${verify%%|*}"
    vmsg="${verify#*|}"
    if [ "$vstatus" = "ok" ]; then
      ui_row "Token CF" "$(cf_mask "$token") - aktif" "$GREEN"
      load_zones
      zones_count="$(zones_lines | sed '/^$/d' | grep -c . || true)"
      ui_row "Domain CF" "$zones_count zone terdeteksi"
    else
      ui_row "Token CF" "$(cf_mask "$token") - gagal ($vmsg)" "$RED"
    fi
  fi
  DB_FILE="$(db_file)" node -e '
    const fs = require("node:fs");
    try {
      const db = JSON.parse(fs.readFileSync(process.env.DB_FILE, "utf8"));
      const entries = Array.isArray(db.entries) ? db.entries : [];
      const active = entries.filter((e) => e.enabled !== false).length;
      console.log("MAPPING|" + active + " aktif / " + entries.length + " total");
    } catch { console.log("MAPPING|-"); }
  ' | while IFS='|' read -r k v; do [ "$k" = "MAPPING" ] && ui_row "Mapping" "$v"; done
  pass="$(env_get DERISTAKU_ADMIN_PASSWORD)"
  if [ -n "$pass" ]; then
    code="$(login_status "$pass")"
    if [ "$code" = "200" ]; then
      ui_row "Password" "$pass" "$GREEN"
    else
      ui_row "Password" "Diganti lewat panel web" "$YELLOW"
    fi
  else
    ui_row "Password" "Tidak tercatat di env" "$YELLOW"
  fi
  ui_bot
  echo "  Kelola PM2, mapping port & subdomain aplikasi lewat panel web."
  echo
}

port_listening() {
  local p="$1"
  [ -n "$p" ] && [ "$p" != "0" ] || return 1
  if command -v ss >/dev/null 2>&1; then
    ss -ltnH "sport = :$p" 2>/dev/null | grep -q . && return 0
  fi
  return 1
}

cmd_check() {
  require_env
  local ip pub port hp http_p sstate nstate ntest ntest_out code
  ip="$(vps_ip_env)"
  pub="$(curl -s --max-time 4 https://ipv4.icanhazip.com 2>/dev/null | tr -d '[:space:]' || true)"
  port="$(panel_port)"
  hp="$(https_port)"
  http_p="$(http_port)"
  sstate="$(systemctl is-active "$SERVICE" 2>/dev/null || true)"
  nstate="$(systemctl is-active nginx 2>/dev/null || true)"
  ntest_out="$(nginx -t 2>&1 || true)"
  case "$ntest_out" in
    *"test is successful"*) ntest="ok" ;;
    *) ntest="fail" ;;
  esac
  code="$(curl -s --noproxy '*' -o /dev/null -w '%{http_code}' --max-time 4 "http://127.0.0.1:$port/api/auth/me" 2>/dev/null || echo 000)"
  echo
  ui_top
  ui_title "CEK IP VPS, PORT & LAYANAN"
  ui_mid
  ui_row "IP publik" "${pub:-tidak terdeteksi}"
  ui_row "IP panel" "${ip:-tidak diketahui}"
  if [ -n "$pub" ] && [ -n "$ip" ] && [ "$pub" != "$ip" ]; then
    ui_row "Catatan" "IP publik != IP panel" "$YELLOW"
  fi
  ui_row "Folder panel" "$APP_DIR"
  ui_row "Folder data" "$(data_dir)"
  ui_row "Domain panel" "$(current_domain)"
  ui_mid
  if [ "$sstate" = "active" ]; then ui_row "Service panel" "Aktif" "$GREEN"; else ui_row "Service panel" "Mati" "$RED"; fi
  if [ "$nstate" = "active" ] && [ "$ntest" = "ok" ]; then ui_row "Nginx" "Aktif - konfigurasi valid" "$GREEN"; else ui_row "Nginx" "$nstate - konfigurasi $ntest" "$YELLOW"; fi
  if [ "$code" = "200" ] || [ "$code" = "401" ]; then ui_row "Panel HTTP" "Merespons ($code)" "$GREEN"; else ui_row "Panel HTTP" "Tidak merespons ($code)" "$RED"; fi
  ui_mid
  if ! port_listening "$port"; then
    ui_row "Port panel" "$port  tertutup" "$RED"
  else
    if port_owned_by_panel "$port"; then
      ui_row "Port panel" "$port - panel $SERVICE" "$GREEN"
    else
      ui_row "Port panel" "$port - proses lain" "$YELLOW"
    fi
    ui_port_owners_row "$port"
  fi
  if [ "$http_p" != "0" ]; then
    if port_listening "$http_p"; then ui_row "Port HTTP" "$http_p - $(port_owner_text "$http_p")" "$GREEN"; else ui_row "Port HTTP" "$http_p - tertutup" "$RED"; fi
  fi
  if [ "$hp" != "0" ]; then
    if port_listening "$hp"; then ui_row "Port HTTPS" "$hp - $(port_owner_text "$hp")" "$GREEN"; else ui_row "Port HTTPS" "$hp - tertutup" "$RED"; fi
  fi
  if [ -z "$(cf_token)" ]; then
    ui_row "Token CF" "Belum diatur" "$YELLOW"
  else
    ui_row "Token CF" "$(cf_mask "$(cf_token)") terisi"
  fi
  ui_mid
  if command -v pm2 >/dev/null 2>&1; then
    pm2 jlist 2>/dev/null | node -e '
      let d = "";
      process.stdin.on("data", (c) => (d += c));
      process.stdin.on("end", () => {
        try {
          const arr = JSON.parse(d || "[]");
          const online = arr.filter((a) => a.pm2_env && a.pm2_env.status === "online").length;
          console.log("PM2SUM|" + online + " online / " + arr.length + " total");
          for (const a of arr) {
            const st = (a.pm2_env && a.pm2_env.status) || "unknown";
            const cwd = (a.pm2_env && a.pm2_env.pm_cwd) || "-";
            console.log("PM2APP|" + a.name + "|" + st + "|" + cwd);
          }
        } catch { console.log("PM2SUM|tidak terbaca"); }
      });
    ' | while IFS='|' read -r k a b c; do
      case "$k" in
        PM2SUM) ui_row "Aplikasi PM2" "$a" ;;
        PM2APP)
          if [ "$b" = "online" ]; then pcol="$GREEN"; else pcol="$YELLOW"; fi
          ui_row "  $a" "$b - $c" "$pcol"
          ;;
      esac
    done
  else
    ui_row "Aplikasi PM2" "PM2 belum terpasang"
  fi
  ui_bot
  echo "  Kelola PM2, mapping port & subdomain aplikasi lewat panel web."
  echo
}

cmd_logs() {
  require_root "$@"
  require_env
  local lines="50" mode="all" output
  while [ "$#" -gt 0 ]; do
    case "$1" in
      errors | error | err) mode="errors" ;;
      *[!0-9]*) fail "Jumlah baris harus angka: $1" ;;
      *) lines="$1" ;;
    esac
    shift
  done
  echo
  ui_top
  if [ "$mode" = "errors" ]; then
    ui_title "LOG PANEL (ERROR / WARNING)"
  else
    ui_title "LOG PANEL ($lines BARIS TERAKHIR)"
  fi
  ui_bot
  echo
  if [ "$mode" = "errors" ]; then
    output="$(journalctl -u "$SERVICE" -n 400 --no-pager 2>/dev/null | grep -iE 'error|warn|fail|fatal|exception|unhandled' | tail -n "$lines" || true)"
  else
    output="$(journalctl -u "$SERVICE" -n "$lines" --no-pager 2>/dev/null || true)"
  fi
  if [ -n "$output" ]; then
    printf '%s\n' "$output" | sed 's/^/  /'
  else
    echo "  (belum ada log yang cocok)"
  fi
  echo
}

# ---------- Perintah: password / service / lain ----------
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
      if (!Array.isArray(db.entries)) db.entries = [];
      const salt = crypto.randomBytes(16).toString("hex");
      const hash = crypto.scryptSync(pass, salt, 64).toString("hex");
      db.settings.passwordHash = "scrypt$" + salt + "$" + hash;
      const tmp = file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, file);
    });
  ' <<< "$pass"

  env_set DERISTAKU_ADMIN_PASSWORD "$pass"
  restart_panel
  if [ "$(login_status "$pass")" = "200" ]; then
    ok "Password admin diubah dan sudah bisa dipakai login."
  else
    warn "Password tersimpan, tetapi login uji gagal. Coba login di panel atau cek log."
  fi
}

cmd_set_cf_token() {
  cmd_cf_token set "$@"
}

cmd_restart() {
  require_root "$@"
  require_env
  restart_panel
}

cmd_render() {
  require_root "$@"
  require_env
  render_nginx_panel "$(current_domain)"
}

cmd_sync_dns() {
  require_root "$@"
  require_env
  [ -n "$(cf_token)" ] || fail "Token Cloudflare belum diatur. Atur lewat menu [7]."
  local domain
  if [ "$#" -ge 1 ] && [ -n "$1" ]; then
    domain="$1"
  else
    domain="$(current_domain)"
  fi
  valid_domain "$domain" || fail "Domain tidak valid: $domain"
  cf_dns_ensure "$domain" "$(vps_ip_env)"
}

cmd_install() {
  require_root "$@"
  if [ -f "$SRC_DIR/deploy/install.sh" ]; then
    exec bash "$SRC_DIR/deploy/install.sh" "$@"
  elif [ -f "$APP_DIR/deploy/install.sh" ]; then
    exec bash "$APP_DIR/deploy/install.sh" "$@"
  fi
  fail "install.sh tidak ditemukan. Jalankan dari folder sumber Deristaku."
}

usage() {
  cat <<EOF
Pemakaian: bash $0 <perintah> [argumen]
  status                       Status panel (service, domain, token CF, password)
  check                        Cek IP VPS, port, nginx, service, dan PM2
  logs [jumlah] [errors]       Tampilkan log panel (atau hanya error/warning)
  cf-token show                Info token Cloudflare + daftar domain
  cf-token zones               Daftar domain (zone) Cloudflare
  cf-token verify              Uji token Cloudflare
  cf-token reveal              Tampilkan token lengkap
  cf-token set [token]         Simpan & uji token Cloudflare baru
  cf-token delete [--yes]      Hapus token Cloudflare dari panel
  set-domain [--dry-run] [fqdn]
                               Atur subdomain panel (pilih domain dari Cloudflare)
  cleanup-domain [--yes] [fqdn]
                               Hapus DNS Cloudflare + nginx subdomain lama
  set-password [pass]          Ganti password admin panel (min 8 karakter)
  restart                      Restart service panel
  render-nginx                 Tulis ulang konfigurasi nginx panel
  sync-dns [fqdn]              Buat/perbarui record DNS A panel di Cloudflare
  install                      Jalankan deploy/install.sh
EOF
}

main() {
  local cmd="${1:-}"
  [ "$#" -gt 0 ] && shift || true
  case "$cmd" in
    status) cmd_status "$@" ;;
    check) cmd_check "$@" ;;
    logs) cmd_logs "$@" ;;
    cf-token | token) cmd_cf_token "$@" ;;
    set-cf-token) cmd_set_cf_token "$@" ;;
    set-domain) cmd_set_domain "$@" ;;
    cleanup-domain | clean-domain) cmd_cleanup_domain "$@" ;;
    set-password) cmd_set_password "$@" ;;
    restart) cmd_restart "$@" ;;
    render-nginx) cmd_render "$@" ;;
    sync-dns) cmd_sync_dns "$@" ;;
    install) cmd_install "$@" ;;
    -h | --help | help | "") usage ;;
    *) usage; exit 1 ;;
  esac
}

main "$@"
