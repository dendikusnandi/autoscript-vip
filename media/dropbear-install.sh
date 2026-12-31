#!/bin/bash
# Installer Dropbear multi-versi: bangun dari source, ganti versi, bersihkan sisa build.
# Pemakaian: bash dropbear-install.sh [versi]   (default 2017.75)
set -euo pipefail

DROPBEAR_VER="${1:-${DROPBEAR_VER:-2017.75}}"
RELEASE_URL="https://matt.ucc.asn.au/dropbear/releases/dropbear-${DROPBEAR_VER}.tar.bz2"
GITHUB_URL="https://github.com/mkj/dropbear/archive/refs/tags/DROPBEAR_${DROPBEAR_VER}.tar.gz"
WORKDIR=""

cleanup_leftovers() {
  rm -rf /tmp/dropbear-[0-9]* /var/tmp/dropbear-[0-9]* /root/dropbear-[0-9]* \
    /usr/local/src/dropbear-[0-9]* /opt/dropbear-[0-9]* 2>/dev/null || true
  rm -f /tmp/dropbear-*.log /tmp/dropbear-*.tar.bz2 /tmp/dropbear-*.tar.gz 2>/dev/null || true
}

cleanup_workdir() {
  [ -n "$WORKDIR" ] && rm -rf "$WORKDIR" 2>/dev/null || true
  cleanup_leftovers
}
trap cleanup_workdir EXIT

if [ "$(id -u)" -ne 0 ]; then
  echo "Jalankan sebagai root."
  exit 1
fi

if ! [[ "$DROPBEAR_VER" =~ ^[0-9]{4}\.[0-9]{2}$ ]]; then
  echo "Format versi tidak valid: $DROPBEAR_VER (contoh: 2022.83)."
  exit 1
fi

missing=0
for cmd in gcc make bzip2 gzip curl tar; do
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

cleanup_leftovers

if [ -x /usr/sbin/dropbear ] && /usr/sbin/dropbear -V 2>&1 | grep -q "v${DROPBEAR_VER}"; then
  echo "Dropbear ${DROPBEAR_VER} sudah terpasang."
else
  WORKDIR=$(mktemp -d /tmp/build-dropbear.XXXXXX)
  cd "$WORKDIR"

  echo "Mengunduh Dropbear ${DROPBEAR_VER}..."
  ARCHIVE="dropbear-${DROPBEAR_VER}.tar.bz2"
  if curl -fsSL --retry 2 --connect-timeout 20 -o "$ARCHIVE" "$RELEASE_URL"; then
    tar xjf "$ARCHIVE"
  else
    echo "Mirror resmi gagal, mencoba sumber GitHub..."
    ARCHIVE="dropbear-${DROPBEAR_VER}.tar.gz"
    if ! curl -fsSL --retry 3 --connect-timeout 20 -o "$ARCHIVE" "$GITHUB_URL"; then
      echo "Gagal mengunduh sumber Dropbear ${DROPBEAR_VER}."
      exit 1
    fi
    tar xzf "$ARCHIVE"
  fi
  SRC_DIR=""
  for d in "dropbear-${DROPBEAR_VER}" "dropbear-DROPBEAR_${DROPBEAR_VER}"; do
    if [ -d "$d" ]; then
      SRC_DIR="$d"
      break
    fi
  done
  if [ -z "$SRC_DIR" ]; then
    echo "Folder sumber Dropbear ${DROPBEAR_VER} tidak ditemukan."
    exit 1
  fi
  cd "$SRC_DIR"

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
  cleanup_leftovers
fi

for pkg in dropbear dropbear-bin; do
  if dpkg -s "$pkg" >/dev/null 2>&1; then
    apt-mark hold "$pkg" >/dev/null 2>&1 || true
  fi
done

ensure_dropbear_banner() {
  local conf=/etc/default/dropbear banner args
  banner=/etc/issue.net.dropbear
  [ -f "$banner" ] || banner=/etc/issue.net
  [ -f "$banner" ] || return 0
  [ -f "$conf" ] || return 0
  if grep -q '^DROPBEAR_BANNER=' "$conf"; then
    sed -i "s@^DROPBEAR_BANNER=.*@DROPBEAR_BANNER=\"${banner}\"@" "$conf"
  else
    printf '\nDROPBEAR_BANNER="%s"\n' "$banner" >>"$conf"
  fi
  args="$(sed -n 's/^DROPBEAR_EXTRA_ARGS="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' "$conf" | head -n 1)"
  args="$(printf '%s' "$args" | sed -E 's@(^| )-b [^ ]+@@g; s@  +@ @g; s@^ +@@; s@ +$@@')"
  [ -n "$args" ] || args="-p 109"
  sed -i '/^DROPBEAR_EXTRA_ARGS=/d' "$conf"
  printf 'DROPBEAR_EXTRA_ARGS="%s -b %s"\n' "$args" "$banner" >>"$conf"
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
echo "File build lama sudah dibersihkan."
