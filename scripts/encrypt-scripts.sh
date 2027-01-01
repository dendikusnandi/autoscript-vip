#!/bin/bash
# Enkripsi script autoscript-vip untuk dipublikasikan di GitHub.
#
# Sumber plaintext: plain/setup.sh dan plain/menu/* (folder plain/ tidak di-commit).
# Hasil:            autoscript-vip/setup.sh, autoscript-vip/menu/<nama>.sh (ciphertext berekstensi .sh),
#                   dan autoscript-vip/manifest.tsv berisi: target <TAB> file terenkripsi <TAB> sha256.
#
# Cara pakai:
#   SCRIPT_KEY=<64 hex> scripts/encrypt-scripts.sh [folder-sumber] [folder-keluaran]
# atau simpan kunci rilis di plain/.script-key (chmod 600, tidak di-commit), lalu:
#   scripts/encrypt-scripts.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="${1:-$ROOT/plain}"
OUT="${2:-$ROOT/autoscript-vip}"
KEY_FILE="${KEY_FILE:-$ROOT/plain/.script-key}"

if [ -z "${SCRIPT_KEY:-}" ] && [ -f "$KEY_FILE" ]; then
    SCRIPT_KEY="$(tr -d '[:space:]' < "$KEY_FILE")"
fi
if [ -z "${SCRIPT_KEY:-}" ]; then
    echo "SCRIPT_KEY belum diatur. Set lewat environment atau simpan di $KEY_FILE" >&2
    exit 1
fi
if ! [[ "$SCRIPT_KEY" =~ ^[0-9a-f]{64}$ ]]; then
    echo "SCRIPT_KEY harus 64 karakter hex (32 byte acak)." >&2
    exit 1
fi
export SCRIPT_KEY

if [ ! -f "$SRC/setup.sh" ] || [ ! -d "$SRC/menu" ]; then
    echo "Sumber tidak lengkap: $SRC/setup.sh dan $SRC/menu/ harus ada." >&2
    exit 1
fi

TMP_OUT="$(mktemp -d)"
trap 'rm -rf "$TMP_OUT"' EXIT
mkdir -p "$TMP_OUT/menu"

mapfile -t CANDIDATES < <(
    echo "$SRC/setup.sh"
    find "$SRC/menu" -maxdepth 1 -type f | LC_ALL=C sort
)
[ "${#CANDIDATES[@]}" -eq 0 ] && { echo "Tidak ada file untuk dienkripsi." >&2; exit 1; }

files=()
for f in "${CANDIDATES[@]}"; do
    rel="${f#"$SRC"/}"
    target="$rel"
    if [ "$rel" = "setup.sh" ]; then
        enc_rel="$rel"
    else
        enc_rel="$rel.sh"
    fi
    mkdir -p "$TMP_OUT/$(dirname "$enc_rel")"
    openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -md sha256 \
        -pass env:SCRIPT_KEY -in "$f" -out "$TMP_OUT/$enc_rel"
    files+=("$target"$'\t'"$enc_rel")
done

: > "$TMP_OUT/manifest.tsv"
for entry in "${files[@]}"; do
    target="${entry%%$'\t'*}"
    enc_rel="${entry#*$'\t'}"
    hash="$(sha256sum "$TMP_OUT/$enc_rel" | awk '{print $1}')"
    printf '%s\t%s\t%s\n' "$target" "$enc_rel" "$hash" >> "$TMP_OUT/manifest.tsv"
done

rm -rf "$OUT"
mkdir -p "$(dirname "$OUT")"
mv "$TMP_OUT" "$OUT"
trap - EXIT
chmod 755 "$OUT" "$OUT/menu"

echo "OK: ${#files[@]} file dienkripsi ke $OUT (manifest: $OUT/manifest.tsv)"
