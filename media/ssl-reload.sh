#!/bin/bash
# Sinkronkan sertifikat Xray ke HAProxy + Nginx, lalu reload service.
# Dipakai saat instalasi dan sebagai --reloadcmd acme.sh (auto renew).
set -uo pipefail

CRT=/etc/xray/xray.crt
KEY=/etc/xray/xray.key
PEM=/etc/haproxy/hap.pem
LOG=/var/log/autoxray-ssl.log

log() { echo "[$(date '+%F %T')] $*" >> "$LOG"; }

fail() {
    echo "[ERROR] $*" >&2
    log "ERROR: $*"
    return 1
}

mkdir -p /var/log /run/haproxy /etc/haproxy

[ -s "$CRT" ] || { fail "Sertifikat $CRT tidak ada"; exit 1; }
[ -s "$KEY" ] || { fail "Private key $KEY tidak ada"; exit 1; }

# Pastikan sertifikat dan key memang pasangan (kalau tidak, semua TLS error).
crt_pub=$(openssl x509 -in "$CRT" -noout -pubkey 2>/dev/null | openssl md5 2>/dev/null)
key_pub=$(openssl pkey -in "$KEY" -pubout 2>/dev/null | openssl md5 2>/dev/null)
if [ -z "$crt_pub" ] || [ -z "$key_pub" ] || [ "$crt_pub" != "$key_pub" ]; then
    fail "Sertifikat dan private key tidak cocok atau rusak"
    exit 1
fi

# Bangun bundle PEM untuk HAProxy (cert + chain + key).
cat "$CRT" "$KEY" > "$PEM.tmp" || { fail "Gagal menulis $PEM"; exit 1; }
chmod 600 "$PEM.tmp"
mv -f "$PEM.tmp" "$PEM"

chmod 644 "$CRT"
chmod 600 "$KEY"

# Validasi konfigurasi sebelum restart, biar service tidak mati.
if command -v haproxy >/dev/null 2>&1 && ! haproxy -c -f /etc/haproxy/haproxy.cfg >/tmp/haproxy-check.log 2>&1; then
    cat /tmp/haproxy-check.log >&2
    fail "Konfigurasi HAProxy tidak valid"
    exit 1
fi

systemctl restart nginx >/dev/null 2>&1 || true
systemctl restart haproxy >/dev/null 2>&1 || true

ok=1
for svc in nginx haproxy; do
    if ! systemctl is-active --quiet "$svc"; then
        fail "Service $svc gagal hidup setelah reload sertifikat"
        journalctl -u "$svc" -n 15 --no-pager >&2 || true
        ok=0
    fi
done

# Info masa berlaku untuk log.
exp=$(openssl x509 -in "$CRT" -noout -enddate 2>/dev/null | cut -d= -f2)
log "Sertifikat disinkronkan. Berlaku sampai: ${exp:-tidak diketahui}"
[ "$ok" -eq 1 ] || exit 1
echo "Sertifikat aktif. Berlaku sampai: ${exp:-tidak diketahui}"
exit 0
