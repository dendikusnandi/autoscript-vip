#!/bin/bash
# Pindahkan data web lisensi dari database SQLite VPS lama ke D1 Cloudflare.
#
# Pemakaian (dari folder lisensi/):
#   bash deploy/migrate-vps-data.sh /path/ke/license.db [nama-db]
#
# Di VPS lama file default ada di /var/lib/autoscript-license/license.db.
# Script ini hanya membaca file SQLite (boleh salinan + file -wal/-shm),
# lalu menjalankan INSERT OR REPLACE ke D1 remote. Jalankan setelah migrasi skema.
set -euo pipefail
cd "$(dirname "$0")/.."

SRC="${1:-/var/lib/autoscript-license/license.db}"
DB_NAME="${2:-autoscript-license}"
TMP_SQL="$(mktemp /tmp/lisensi-dump-XXXXXX.sql)"
trap 'rm -f "$TMP_SQL"' EXIT

if [[ ! -f "$SRC" ]]; then
  echo "File SQLite tidak ditemukan: $SRC" >&2
  exit 1
fi

python3 - "$SRC" > "$TMP_SQL" <<'PY'
import os, shutil, sqlite3, sys, tempfile

src = sys.argv[1]
work = tempfile.mkdtemp()
for suffix in ("", "-wal", "-shm"):
    p = src + suffix
    if os.path.exists(p):
        shutil.copy2(p, os.path.join(work, "license.db" + suffix))

con = sqlite3.connect(os.path.join(work, "license.db"))
tables = {
    "domains": ["id", "name", "zone_id", "active", "sort_order", "created_at"],
    "licenses": [
        "id", "code", "ip", "domain", "subdomain", "fqdn", "ns_fqdn", "status", "notes",
        "dns_a_id", "dns_ns_id", "dns_created_at", "activated_at", "created_at", "updated_at",
    ],
    "settings": ["key", "value"],
    "events": ["id", "license_id", "type", "message", "created_at"],
}
for table, cols in tables.items():
    q = ", ".join("CAST(quote(" + c + ") AS TEXT)" for c in cols)
    for row in con.execute("select " + q + " from " + table + " order by rowid"):
        vals = ", ".join(str(v) for v in row)
        print("INSERT OR REPLACE INTO " + table + " (" + ", ".join(cols) + ") VALUES (" + vals + ");")
PY

rows="$(wc -l < "$TMP_SQL")"
echo "Dump $rows baris dari $SRC. Mengimpor ke D1 '$DB_NAME'..."
npx wrangler d1 execute "$DB_NAME" --remote --file="$TMP_SQL"
echo "Selesai. Verifikasi: npx wrangler d1 execute $DB_NAME --remote --command 'select count(*) from licenses'"
if grep -q 'admin_password_hash.*scrypt\$' "$TMP_SQL"; then
  cat <<'NOTE'

PERHATIAN: hash password admin dari VPS berformat scrypt (tidak bisa diverifikasi Worker).
Set secret ADMIN_PASSWORD dengan password admin, lalu buka situs admin sekali agar hash
otomatis diganti ke format Worker (pbkdf2):
  printf '%s' 'password-admin' | npx wrangler secret put ADMIN_PASSWORD
NOTE
fi
