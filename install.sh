#!/bin/bash
# install.sh — pemasang publik AUTOSCRIPT-VIP.
#
# Semua script asli (setup.sh + menu/*) tersimpan di GitHub hanya sebagai ciphertext
# di folder autoscript-vip/. Pelanggan cukup memasukkan satu kode lisensi dari web lisensi;
# install.sh meminta kunci dekripsi sekali pakai (berlaku 30 menit, terikat IP VPS)
# ke server lisensi, mendekripsi script langsung di memori (RAM), lalu menjalankan
# setup.sh. Tidak ada password/kunci yang pernah ditampilkan atau disimpan di disk.
#
# Pemakaian:
#   ./install.sh                 instalasi penuh (minta kode lisensi)
#   ./install.sh --update-menu   perbarui berkas menu saja (kode dari /etc/xray/license.env)
#   LICENSE_CODE=DRS-XXXX-XXXX-XXXX ./install.sh   kode lisensi tanpa prompt
set -uo pipefail

LICENSE_API="${LICENSE_API:-https://user.own.web.id}"
RAW_BASE="${RAW_BASE:-https://raw.githubusercontent.com/dendikusnandi/autoscript-vip/main}"
ENC_BASE="${ENC_BASE:-$RAW_BASE/autoscript-vip}"
STATE_FILE="${STATE_FILE:-/etc/xray/license.env}"
MODE="install"

for arg in "$@"; do
    case "$arg" in
        --update-menu) MODE="update-menu" ;;
        -h|--help)
            echo "Pakai: ./install.sh [--update-menu]"
            echo "  (tanpa argumen)  instalasi penuh"
            echo "  --update-menu    perbarui menu saja memakai kode lisensi di $STATE_FILE"
            exit 0
            ;;
        *) echo "[ERROR] Argumen tidak dikenal: $arg" >&2; exit 2 ;;
    esac
done

info() { echo "[OK] $*"; }
warn() { echo "[!] $*" >&2; }

have() { command -v "$1" >/dev/null 2>&1; }

json_str() {
    printf '%s' "$1" | tr -d '\r\n' | sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" | head -n1
}

normalize_code() {
    local raw body
    raw=$(printf '%s' "$1" | tr 'a-z' 'A-Z' | tr -cd 'A-Z0-9')
    if [[ "$raw" == DRS* ]]; then
        body="${raw#DRS}"
        if [[ ${#body} -eq 12 ]]; then
            printf 'DRS-%s-%s-%s' "${body:0:4}" "${body:4:4}" "${body:8:4}"
            return 0
        fi
    fi
    return 1
}

read_state_code() {
    [ -f "$STATE_FILE" ] || return 1
    sed -n 's/^LICENSE_CODE=\(.*\)$/\1/p' "$STATE_FILE" | head -n1
}

resolve_ip() {
    local ip="${PUBLIC_IP:-${IP:-}}"
    if [ -z "$ip" ] && have curl; then
        ip=$(curl -4 -sS --connect-timeout 10 https://api.ipify.org 2>/dev/null || true)
    fi
    printf '%s' "$ip"
}

download() {
    local url="$1" out="$2"
    if have curl; then
        curl -4 -fsSL --connect-timeout 15 --max-time 120 -o "$out" "$url" && [ -s "$out" ] && return 0
    fi
    if have wget; then
        wget -q -T 15 --tries=1 -O "$out" "$url" && [ -s "$out" ] && return 0
    fi
    rm -f "$out"
    return 1
}

api_post() {
    local url="$1" data="$2" resp=""
    if have curl; then
        resp=$(curl -4 -sS --connect-timeout 10 --max-time 30 -X POST \
            -H "Content-Type: application/json" -d "$data" "$url" 2>/dev/null) || resp=""
    elif have wget; then
        resp=$(wget -q -T 30 -O - --header="Content-Type: application/json" \
            --post-data="$data" "$url" 2>/dev/null) || resp=""
    fi
    printf '%s' "$resp"
}

# base64(iv || AES-256-CBC(token, kunci rilis)) -> kunci rilis 64 hex
unwrap_key() {
    local token="$1" wrapped="$2" blob iv key_hex
    blob=$(mktemp) || return 1
    if ! printf '%s' "$wrapped" | base64 -d > "$blob" 2>/dev/null; then
        rm -f "$blob"
        echo "[ERROR] Balasan kunci dekripsi tidak valid." >&2
        return 1
    fi
    if [ "$(wc -c < "$blob")" -ne 64 ]; then
        rm -f "$blob"
        echo "[ERROR] Balasan kunci dekripsi tidak valid (ukuran)." >&2
        return 1
    fi
    iv=$(head -c 16 "$blob" | od -An -v -tx1 | tr -d ' \n')
    key_hex=$(tail -c +17 "$blob" | openssl enc -d -aes-256-cbc -K "$token" -iv "$iv" 2>/dev/null \
        | od -An -v -tx1 | tr -d ' \n')
    rm -f "$blob"
    if ! [[ "$key_hex" =~ ^[0-9a-f]{64}$ ]]; then
        echo "[ERROR] Gagal membuka kunci dekripsi (token salah)." >&2
        return 1
    fi
    printf '%s' "$key_hex"
}

# Minta token sekali pakai lalu tukar dengan kunci rilis; hasil: kunci 64 hex.
# Tanpa retry otomatis: token hangus saat dipakai, gagal = jalankan ulang install.sh.
request_key() {
    local code="$1" resp token wrapped err
    resp=$(api_post "$LICENSE_API/api/setup/unlock/issue" "{\"code\":\"${code}\"}")
    if [[ "$resp" != *'"ok":true'* ]]; then
        err=$(json_str "$resp" error)
        echo "[ERROR] Permintaan kunci dekripsi ditolak: ${err:-server lisensi tidak bisa dihubungi.}" >&2
        return 1
    fi
    token=$(json_str "$resp" token)
    if ! [[ "$token" =~ ^[0-9a-f]{64}$ ]]; then
        echo "[ERROR] Token dekripsi dari server tidak valid." >&2
        return 1
    fi
    resp=$(api_post "$LICENSE_API/api/setup/unlock/key" "{\"token\":\"${token}\"}")
    if [[ "$resp" != *'"ok":true'* ]]; then
        err=$(json_str "$resp" error)
        echo "[ERROR] Gagal membuka kunci dekripsi: ${err:-server lisensi tidak bisa dihubungi.}" >&2
        return 1
    fi
    wrapped=$(json_str "$resp" wrappedKey)
    if [ -z "$wrapped" ]; then
        echo "[ERROR] Balasan kunci dekripsi kosong." >&2
        return 1
    fi
    unwrap_key "$token" "$wrapped"
}

fetch_manifest() {
    local out="$1" target enc_rel hash have_setup=0
    if ! download "$ENC_BASE/manifest.tsv" "$out"; then
        echo "[ERROR] Gagal mengunduh manifest script dari $ENC_BASE/manifest.tsv" >&2
        return 1
    fi
    while IFS=$'\t' read -r target enc_rel hash; do
        [ -n "$target" ] || continue
        if ! [[ "$hash" =~ ^[0-9a-f]{64}$ ]]; then
            echo "[ERROR] Isi manifest script tidak dikenal." >&2
            return 1
        fi
        if [ "$target" = "setup.sh" ]; then
            if [ "$enc_rel" != "setup.sh" ]; then
                echo "[ERROR] Isi manifest script tidak dikenal." >&2
                return 1
            fi
            have_setup=1
        elif [[ "$target" == menu/* ]] && [ "$enc_rel" = "$target.sh" ]; then
            :
        else
            echo "[ERROR] Isi manifest script tidak dikenal." >&2
            return 1
        fi
    done < "$out"
    if [ "$have_setup" -ne 1 ]; then
        echo "[ERROR] Manifest script tidak valid." >&2
        return 1
    fi
}

decrypt_manifest() {
    local manifest="$1" work="$2" filter="${3:-all}" target enc_rel hash tmp dec count=0
    while IFS=$'\t' read -r target enc_rel hash; do
        [ -n "$target" ] || continue
        if [ "$filter" = "menu" ] && [[ "$target" != menu/* ]]; then
            continue
        fi
        tmp="$work/.download.tmp"
        if ! download "$ENC_BASE/$enc_rel" "$tmp"; then
            echo "[ERROR] Gagal mengunduh $enc_rel" >&2
            return 1
        fi
        if [ "$(sha256sum "$tmp" | awk '{print $1}')" != "$hash" ]; then
            echo "[ERROR] Checksum $enc_rel tidak cocok (unduhan rusak atau repo diubah)." >&2
            rm -f "$tmp"
            return 1
        fi
        mkdir -p "$work/$(dirname "$target")"
        dec="$work/$target"
        if ! openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 \
            -pass env:SCRIPT_KEY -in "$tmp" -out "$dec" 2>/dev/null; then
            echo "[ERROR] Gagal mendekripsi $enc_rel (kunci salah atau file rusak)." >&2
            rm -f "$tmp" "$dec"
            return 1
        fi
        rm -f "$tmp"
        if ! head -c 2 "$dec" | grep -q '^#!'; then
            echo "[ERROR] Hasil dekripsi $enc_rel bukan script." >&2
            return 1
        fi
        chmod 755 "$dec"
        count=$((count + 1))
    done < "$manifest"
    if [ "$count" -eq 0 ]; then
        echo "[ERROR] Tidak ada file yang didekripsi ($filter)." >&2
        return 1
    fi
    DECRYPTED_COUNT="$count"
}

update_menus() {
    local work="$1" src name dir old
    local targets=(/usr/local/sbin /opt/autoxray/menu)
    local ok=0
    for src in "$work"/menu/*; do
        [ -f "$src" ] || continue
        name=$(basename "$src")
        for dir in "${targets[@]}"; do
            mkdir -p "$dir"
            if ! (install -m 755 "$src" "$dir/.$name.tmp" 2>/dev/null && mv -f "$dir/.$name.tmp" "$dir/$name" 2>/dev/null); then
                echo "[ERROR] Gagal memasang menu $name ke $dir" >&2
                return 1
            fi
        done
        ok=$((ok + 1))
    done
    # File lama yang tidak dipakai lagi (satu tema warna tetap + menu subdomain lama)
    for old in change-color m-subdomain; do
        for dir in "${targets[@]}"; do
            rm -f "$dir/$old"
        done
    done
    # media/limit-ip bukan script menu; diunduh terpisah seperti sebelumnya.
    local tmp="$work/limit-ip.tmp"
    if download "$RAW_BASE/media/limit-ip" "$tmp" && head -c 2 "$tmp" | grep -q '^#!'; then
        install -m 755 "$tmp" /usr/local/sbin/limit-ip 2>/dev/null && systemctl restart limit-ip >/dev/null 2>&1
    fi
    rm -f "$tmp"
    # Pemeriksa izin lisensi tiap menit: kunci koneksi saat kedaluwarsa, buka lagi setelah diperpanjang.
    if [ -d /etc/cron.d ]; then
        cat >/etc/cron.d/autoscript-license <<'EOF'
SHELL=/bin/sh
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
* * * * * root /usr/local/sbin/license-check --enforce >/dev/null 2>&1
EOF
        chmod 644 /etc/cron.d/autoscript-license 2>/dev/null || true
    fi
    info "$ok file menu diperbarui di /usr/local/sbin dan /opt/autoxray/menu."
    return 0
}

main() {
    if [ "$(id -u)" -ne 0 ]; then
        echo "[ERROR] Jalankan sebagai root (sudo ./install.sh)." >&2
        exit 1
    fi
    local cmd
    for cmd in openssl sha256sum base64 od mktemp; do
        if ! have "$cmd"; then
            echo "[ERROR] Perintah '$cmd' belum ada. Pasang dulu: apt-get update && apt-get install -y openssl coreutils" >&2
            exit 1
        fi
    done
    if ! have curl && ! have wget; then
        echo "[ERROR] Butuh curl atau wget. Pasang dulu: apt-get update && apt-get install -y curl ca-certificates" >&2
        exit 1
    fi

    local code=""
    if [ -n "${LICENSE_CODE:-}" ]; then
        code="${LICENSE_CODE}"
    elif [ "$MODE" = "update-menu" ]; then
        code=$(read_state_code || true)
        if [ -z "$code" ]; then
            echo "[ERROR] Kode lisensi tidak ditemukan di $STATE_FILE. Jalankan ./install.sh atau isi LICENSE_CODE." >&2
            exit 1
        fi
    else
        if [ ! -t 0 ]; then
            echo "[ERROR] Kode lisensi belum diberikan. Pakai: LICENSE_CODE=DRS-XXXX-XXXX-XXXX ./install.sh" >&2
            exit 1
        fi
        echo "----------------------------------------------------------"
        echo " Masukkan kode lisensi dari web $LICENSE_API"
        echo " Format: DRS-XXXX-XXXX-XXXX (IP VPS: $(resolve_ip))"
        echo " Subdomain, NS SlowDNS, paket, dan masa aktif mengikuti data lisensi."
        echo "----------------------------------------------------------"
        read -rp " Kode Lisensi: " code || { echo "[ERROR] Input dibatalkan." >&2; exit 1; }
    fi
    code=$(normalize_code "$code") || {
        echo "[ERROR] Format kode lisensi tidak valid. Contoh: DRS-ABCD-EFGH-JKLM" >&2
        exit 1
    }

    local work
    if [ -d /dev/shm ] && [ -w /dev/shm ]; then
        work=$(mktemp -d /dev/shm/autoscript-install.XXXXXX)
    else
        work=$(mktemp -d /tmp/autoscript-install.XXXXXX)
    fi
    chmod 700 "$work"
    trap 'rm -rf "$work"; unset SCRIPT_KEY' EXIT

    echo "[OK] Meminta kunci dekripsi sekali pakai (berlaku 30 menit, terikat IP VPS)..."
    local key
    key=$(request_key "$code") || exit 1
    export SCRIPT_KEY="$key"

    fetch_manifest "$work/manifest.tsv" || exit 1
    local filter="all"
    [ "$MODE" = "update-menu" ] && filter="menu"
    decrypt_manifest "$work/manifest.tsv" "$work" "$filter" || exit 1
    echo "[OK] $DECRYPTED_COUNT script didekripsi di RAM."

    if [ "$MODE" = "install" ]; then
        LICENSE_CODE="$code" LICENSE_API_URL="$LICENSE_API" bash "$work/setup.sh"
        exit $?
    fi
    update_menus "$work" || exit 1
}

main "$@"
