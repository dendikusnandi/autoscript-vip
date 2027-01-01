#!/bin/bash
# Deploy web lisensi autoscript-vip ke Cloudflare Workers + D1 (tanpa VPS).
#
# Pemakaian (dari folder lisensi/):
#   export CLOUDFLARE_API_KEY='...' CLOUDFLARE_EMAIL='...'   # atau CLOUDFLARE_API_TOKEN
#   export CF_API_KEY='...' CF_AUTH_EMAIL='...'              # kredensial DNS Cloudflare untuk Worker
#   export SESSION_SECRET="$(openssl rand -hex 32)"          # hanya saat pertama / rotasi sesi
#   export SCRIPT_KEY="$(openssl rand -hex 32)"              # kunci rilis enkripsi script (rotasi = enkripsi ulang autoscript-vip/)
#   export ADMIN_HOST='...'                                  # domain panel admin (privat, tidak ditulis di repo)
#   bash deploy/install.sh
#
# Atau pakai Vault: CLOUDFLARE_API_KEY="$CLOUDFLARE_API_KEY_API_KEY" CLOUDFLARE_EMAIL='...'
set -euo pipefail
cd "$(dirname "$0")/.."

DB_NAME="autoscript-license"
USER_HOST="${USER_HOST:-user.own.web.id}"
ADMIN_HOST="${ADMIN_HOST:-}"
WRANGLER_CFG="wrangler.toml"
if [[ -f wrangler.private.toml ]]; then
  WRANGLER_CFG="wrangler.private.toml"
fi

command -v node >/dev/null || { echo "Butuh Node.js." >&2; exit 1; }
command -v npx >/dev/null || { echo "Butuh npx." >&2; exit 1; }

if [[ -z "${CLOUDFLARE_API_TOKEN:-}" && ( -z "${CLOUDFLARE_API_KEY:-}" || -z "${CLOUDFLARE_EMAIL:-}" ) ]]; then
  echo "Set CLOUDFLARE_API_TOKEN, atau CLOUDFLARE_API_KEY + CLOUDFLARE_EMAIL." >&2
  exit 1
fi

echo "[1/6] Install dependensi & build"
npm ci --no-audit --no-fund
npm run build

echo "[2/6] Pastikan database D1 '$DB_NAME' ada"
if grep -q 'REPLACE_WITH_D1_ID' wrangler.toml; then
  create_out="$(npx wrangler d1 create "$DB_NAME" 2>&1 || true)"
  db_id="$(printf '%s\n' "$create_out" | sed -n 's/.*database_id = "\([^"]*\)".*/\1/p' | head -1)"
  if [[ -z "$db_id" ]]; then
    echo "$create_out" >&2
    echo "Gagal membuat D1. Isi database_id di wrangler.toml secara manual." >&2
    exit 1
  fi
  DB_ID="$db_id" node -e '
    const fs = require("node:fs");
    const p = "wrangler.toml";
    fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace("REPLACE_WITH_D1_ID", process.env.DB_ID));
  '
  echo "database_id ditulis ke wrangler.toml: $db_id"
else
  echo "database_id sudah terisi di wrangler.toml."
fi

echo "[3/6] Migrasi skema ke D1 remote"
npx wrangler d1 execute "$DB_NAME" --remote --file=migrations/0001_init.sql
npx wrangler d1 execute "$DB_NAME" --remote --file=migrations/0004_unlock_tokens.sql

echo "[4/6] Secret Worker"
if [[ -n "${CF_API_KEY:-}" && -n "${CF_AUTH_EMAIL:-}" ]]; then
  printf '%s' "$CF_API_KEY" | npx wrangler secret put CF_API_KEY
  printf '%s' "$CF_AUTH_EMAIL" | npx wrangler secret put CF_AUTH_EMAIL
elif [[ -n "${CF_API_TOKEN:-}" ]]; then
  printf '%s' "$CF_API_TOKEN" | npx wrangler secret put CF_API_TOKEN
else
  echo "Lewati CF_API_KEY/CF_AUTH_EMAIL (set CF_API_KEY + CF_AUTH_EMAIL atau CF_API_TOKEN bila perlu DNS otomatis)."
fi
if [[ -n "${SESSION_SECRET:-}" ]]; then
  printf '%s' "$SESSION_SECRET" | npx wrangler secret put SESSION_SECRET
else
  echo "Lewati SESSION_SECRET (set SESSION_SECRET untuk memasang/mengganti; sesi admin lama akan logout)."
fi
if [[ -n "${ADMIN_PASSWORD:-}" ]]; then
  printf '%s' "$ADMIN_PASSWORD" | npx wrangler secret put ADMIN_PASSWORD
fi
if [[ -n "${SCRIPT_KEY:-}" ]]; then
  printf '%s' "$SCRIPT_KEY" | npx wrangler secret put SCRIPT_KEY -c "$WRANGLER_CFG"
else
  echo "Lewati SCRIPT_KEY (set SCRIPT_KEY 64 hex untuk memasang/mengganti kunci rilis script)."
fi
if [[ -n "$ADMIN_HOST" ]]; then
  printf '%s' "$ADMIN_HOST" | npx wrangler secret put ADMIN_HOST -c "$WRANGLER_CFG"
else
  echo "Lewati ADMIN_HOST (set ADMIN_HOST untuk domain panel admin; tanpa ini panel admin tidak aktif)."
fi

echo "[5/6] Cek DNS kustom ($USER_HOST)"
echo "Catatan: record A lama yang menunjuk ke VPS untuk $USER_HOST harus dihapus dulu;"
echo "         wrangler deploy akan membuat record Worker custom domain secara otomatis."
if [[ "$WRANGLER_CFG" == "wrangler.toml" ]]; then
  echo "         Route panel admin tidak ikut ter-deploy (buat wrangler.private.toml lokal bila perlu)."
fi

echo "[6/6] Deploy Worker"
bash deploy/deploy-worker.sh

echo "Selesai. Cek: https://$USER_HOST"
