#!/bin/bash
set -euo pipefail

DROPBEAR_VER="${DROPBEAR_VER:-2017.75}"
DROPBEAR_URL="https://matt.ucc.asn.au/dropbear/releases/dropbear-${DROPBEAR_VER}.tar.bz2"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -f "$HERE/dropbear-install.sh" ]; then
  bash "$HERE/dropbear-install.sh" "$DROPBEAR_VER"
  exit $?
fi
REPO="${REPO:-https://raw.githubusercontent.com/dendikusnandi/autoscript-vip/main/}"
TMP_INST="$(mktemp /tmp/dropbear-install.XXXXXX.sh)"
if curl -fsSL --retry 3 --connect-timeout 20 "$REPO/media/dropbear-install.sh" -o "$TMP_INST"; then
  set +e
  bash "$TMP_INST" "$DROPBEAR_VER"
  status=$?
  set -e
  rm -f "$TMP_INST"
  exit $status
fi
rm -f "$TMP_INST"

if [ "$(id -u)" -ne 0 ]; then
  echo "Jalankan sebagai root."
  exit 1
fi

missing=0
for cmd in gcc make bzip2 curl tar; do
  command -v "$cmd" >/dev/null 2>&1 || missing=1
done

if [ "$missing" -eq 1 ]; then
  echo "Memasang paket build..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq >/dev/null 2>&1 || true
  if ! apt-get install -y -qq --no-install-recommends gcc make libc6-dev bzip2 curl ca-certificates tar >/dev/null 2>&1; then
    echo "Gagal memasang paket build."
    exit 1
  fi
fi

if [ ! -x /etc/init.d/dropbear ] && [ ! -f /usr/lib/systemd/system/dropbear.service ] && [ ! -f /lib/systemd/system/dropbear.service ]; then
  echo "Memasang paket dasar dropbear..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq >/dev/null 2>&1 || true
  if ! apt-get install -y -qq dropbear >/dev/null 2>&1; then
    echo "Gagal memasang paket dasar dropbear."
    exit 1
  fi
fi

if [ -x /usr/sbin/dropbear ] && /usr/sbin/dropbear -V 2>&1 | grep -q "v${DROPBEAR_VER}"; then
  echo "Dropbear ${DROPBEAR_VER} sudah terpasang."
else
  WORKDIR=$(mktemp -d)
  trap 'rm -rf "$WORKDIR"' EXIT
  cd "$WORKDIR"

  echo "Mengunduh Dropbear ${DROPBEAR_VER}..."
  if ! curl -fsSL --retry 3 --connect-timeout 20 -o "dropbear-${DROPBEAR_VER}.tar.bz2" "$DROPBEAR_URL"; then
    echo "Gagal mengunduh sumber Dropbear ${DROPBEAR_VER}."
    exit 1
  fi
  tar xjf "dropbear-${DROPBEAR_VER}.tar.bz2"
  cd "dropbear-${DROPBEAR_VER}"

  echo "Menyiapkan build..."
  if ! ./configure --prefix=/usr --sysconfdir=/etc --localstatedir=/var \
    --disable-zlib --disable-pam --enable-bundled-libtom >/tmp/dropbear-configure.log 2>&1; then
    tail -n 30 /tmp/dropbear-configure.log
    echo "Configure Dropbear gagal."
    exit 1
  fi

  echo "Mengompilasi Dropbear ${DROPBEAR_VER}..."
  if ! make -j"$(nproc 2>/dev/null || echo 1)" PROGRAMS="dropbear dropbearkey dropbearconvert" >/tmp/dropbear-build.log 2>&1; then
    tail -n 30 /tmp/dropbear-build.log
    echo "Build Dropbear gagal."
    exit 1
  fi

  if ! make install PROGRAMS="dropbear dropbearkey dropbearconvert" >/tmp/dropbear-install.log 2>&1; then
    tail -n 30 /tmp/dropbear-install.log
    echo "Install Dropbear gagal."
    exit 1
  fi
fi

for pkg in dropbear dropbear-bin; do
  if dpkg -s "$pkg" >/dev/null 2>&1; then
    apt-mark hold "$pkg" >/dev/null 2>&1 || true
  fi
done

ensure_dropbear_banner() {
  local conf=/etc/default/dropbear
  [ -f /etc/issue.net ] || return 0
  [ -f "$conf" ] || return 0
  if grep -q '^DROPBEAR_BANNER=' "$conf"; then
    sed -i 's@^DROPBEAR_BANNER=.*@DROPBEAR_BANNER="/etc/issue.net"@' "$conf"
  else
    printf '\nDROPBEAR_BANNER="/etc/issue.net"\n' >>"$conf"
  fi
  if grep -q '^DROPBEAR_EXTRA_ARGS=' "$conf"; then
    grep -q '^DROPBEAR_EXTRA_ARGS=.*-b /etc/issue\.net' "$conf" || \
      sed -i 's@^\(DROPBEAR_EXTRA_ARGS=.*"\)$@\1 -b /etc/issue.net@' "$conf"
  else
    printf 'DROPBEAR_EXTRA_ARGS="-p 109 -b /etc/issue.net"\n' >>"$conf"
  fi
}

ensure_dropbear_banner

if systemctl list-unit-files 2>/dev/null | grep -q '^dropbear\.service'; then
  systemctl daemon-reload >/dev/null 2>&1 || true
  systemctl restart dropbear
  if ! systemctl is-active --quiet dropbear; then
    echo "Service Dropbear gagal dijalankan."
    exit 1
  fi
else
  /etc/init.d/dropbear restart
fi

VERSION_OUTPUT=$(/usr/sbin/dropbear -V 2>&1 | head -n 1)
echo "$VERSION_OUTPUT"
if ! printf '%s' "$VERSION_OUTPUT" | grep -q "${DROPBEAR_VER}"; then
  echo "Versi Dropbear tidak sesuai (${DROPBEAR_VER})."
  exit 1
fi
echo "Dropbear ${DROPBEAR_VER} berhasil dipasang dan aktif."
