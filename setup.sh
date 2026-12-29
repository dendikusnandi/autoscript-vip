#!/bin/bash
Green="\e[92;1m"
RED="\033[31m"
YELLOW="\033[33m"
BLUE="\033[36m"
FONT="\033[0m"
GREENBG="\033[42;37m"
REDBG="\033[41;37m"
OK="${Green}--->${FONT}"
ERROR="${RED}[ERROR]${FONT}"
GRAY="\e[1;30m"
NC='\e[0m'
red='\e[1;31m'
green='\e[0;32m'
# ===================
export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=a
export APT_LISTCHANGES_FRONTEND=none
export UCF_FORCE_CONFFNEW=1
export DEBCONF_NONINTERACTIVE_SEEN=true
APT_ARGS=(-y -o DPkg::Lock::Timeout=300 -o Dpkg::Options::="--force-confdef" -o Dpkg::Options::="--force-confnew")

wait_apt_lock() {
    systemctl stop apt-daily.timer apt-daily-upgrade.timer 2>/dev/null || true
    local i=0
    while ! flock -n /var/lib/dpkg/lock-frontend true 2>/dev/null || ! flock -n /var/lib/dpkg/lock true 2>/dev/null; do
        i=$((i + 1))
        if [ "$i" -eq 1 ]; then
            echo -e "${YELLOW} Menunggu proses apt/unattended-upgrades selesai...${NC}"
        fi
        [ "$i" -ge 60 ] && break
        sleep 5
    done
    dpkg --configure -a >/dev/null 2>&1 || true
}

if ! command -v sudo >/dev/null 2>&1; then
    sudo() { "$@"; }
fi

configure_noninteractive() {
    mkdir -p /etc/apt/apt.conf.d
    cat >/etc/apt/apt.conf.d/99autoscript-vip-noninteractive <<'EOF'
Dpkg::Options {
   "--force-confdef";
   "--force-confnew";
}
APT::Get::Assume-Yes "true";
APT::Get::force-yes "false";
EOF
    echo iptables-persistent iptables-persistent/autosave_v4 boolean true | debconf-set-selections 2>/dev/null || true
    echo iptables-persistent iptables-persistent/autosave_v6 boolean true | debconf-set-selections 2>/dev/null || true
    echo keyboard-configuration keyboard-configuration/model select "Generic 105-key PC" | debconf-set-selections 2>/dev/null || true
    echo keyboard-configuration keyboard-configuration/layout select "English (US)" | debconf-set-selections 2>/dev/null || true
    echo keyboard-configuration keyboard-configuration/variant select "English (US)" | debconf-set-selections 2>/dev/null || true
    echo keyboard-configuration keyboard-configuration/optionscode string "" | debconf-set-selections 2>/dev/null || true
    echo libc6 libraries/restart-without-asking boolean true | debconf-set-selections 2>/dev/null || true
}

if [ "${EUID}" -ne 0 ]; then
    echo -e "${ERROR} Jalankan sebagai root: sudo -i lalu ulangi instalasi."
    exit 1
fi

if [ "$(systemd-detect-virt 2>/dev/null || true)" == "openvz" ]; then
    echo -e "${ERROR} OpenVZ tidak didukung."
    exit 1
fi

if [ -r /etc/os-release ]; then
    . /etc/os-release
else
    echo -e "${ERROR} /etc/os-release tidak ditemukan."
    exit 1
fi

if [[ "${ID}" != "ubuntu" || !( "${VERSION_ID}" == "22.04" || "${VERSION_ID}" == "24.04" ) ]]; then
    echo -e "${ERROR} OS tidak didukung. Script ini disiapkan untuk Ubuntu 22.04 dan Ubuntu 24.04. Terdeteksi: ${PRETTY_NAME:-unknown}"
    exit 1
fi

if [ "$(uname -m)" != "x86_64" ]; then
    echo -e "${ERROR} Arsitektur tidak didukung. Script ini hanya untuk x86_64/amd64."
    exit 1
fi

configure_noninteractive
NET=$(ip -4 route ls | awk '/default/ {print $5; exit}')
export NET
export IP=$(curl -fsS --connect-timeout 8 ipv4.icanhazip.com 2>/dev/null || curl -fsS --connect-timeout 8 ipinfo.io/ip 2>/dev/null || true)
MYIP="${IP}"

clear
# // Banner Author + Cek OS + Input Domain dalam satu tampilan
echo -e "${YELLOW}----------------------------------------------------------${NC}"
echo -e " Autoscript VPN Multiport - Ubuntu 22.04 / 24.04"
echo -e " Dev > Script ${YELLOW}(${NC}${green} Stable Edition ${NC}${YELLOW})${NC}"
echo -e " This Will Quick Setup VPN Server On Your Server"
echo -e " Author     : ${green}Dendi Kusnandi${NC}"
echo -e " Contact    : ${green}083193730628${NC} | WhatsApp: ${BLUE}wa.me/6283193730628${NC}"
echo -e " Repository : https://github.com/dendikusnandi/autoscript-vip"
echo -e " © Dendi Kusnandi 083193730628 ${YELLOW}(${NC} 2026 ${YELLOW})${NC}"
echo -e "${YELLOW}----------------------------------------------------------${NC}"
echo ""

# // Checking OS Architecture
echo -e "${OK} Your Architecture Is Supported ( ${green}$(uname -m)${NC} )"

# // Checking System
echo -e "${OK} Your OS Is Supported ( ${green}${PRETTY_NAME}${NC} )"

# // IP Address Validating
if [[ -z "${IP}" ]]; then
    echo -e "${ERROR} IP Address ( ${YELLOW}Not Detected${NC} )"
else
    echo -e "${OK} IP Address ( ${green}${IP}${NC} )"
fi

RANDOM_SUBDOMAIN_ZONE="dendikusnandi.my.id"
RANDOM_SUBDOMAIN_STATE="/etc/xray/random-subdomain.env"
CF_API_BASE="https://api.cloudflare.com/client/v4"

cf_zone_id() {
    curl -fsS --connect-timeout 10 -H "Authorization: Bearer $1" \
        "${CF_API_BASE}/zones?name=$2" 2>/dev/null \
        | grep -o '"id":"[^"]*"' | head -n1 | cut -d'"' -f4
}

cf_record_exists() {
    curl -fsS --connect-timeout 10 -H "Authorization: Bearer $1" \
        "${CF_API_BASE}/zones/$2/dns_records?name=$3" 2>/dev/null \
        | grep -q '"result":\[{'
}

cf_create_record() {
    curl -fsS --connect-timeout 15 -X POST -H "Authorization: Bearer $1" \
        -H "Content-Type: application/json" -d "$3" \
        "${CF_API_BASE}/zones/$2/dns_records" 2>/dev/null \
        | grep -q '"success":true'
}

cf_token_active() {
    curl -fsS --connect-timeout 10 -H "Authorization: Bearer $1" \
        "${CF_API_BASE}/user/tokens/verify" 2>/dev/null | grep -q '"status":"active"'
}

cf_token_from_vps() {
    local token="${CLOUDFLARE_API_TOKEN:-}"
    if [[ -z "$token" && -f /etc/deristaku/deristaku.env ]]; then
        token=$(grep -E '^CLOUDFLARE_API_TOKEN=' /etc/deristaku/deristaku.env | tail -n1 | cut -d= -f2-)
    fi
    if [[ -z "$token" && -f /var/lib/deristaku/db.json ]]; then
        token=$(grep -o '"cfToken":"[^"]*"' /var/lib/deristaku/db.json | head -n1 | cut -d'"' -f4)
    fi
    printf '%s' "$token"
}

wait_random_dns() {
    local i
    for i in $(seq 1 20); do
        if curl -fsS --connect-timeout 5 -H 'accept: application/dns-json' \
            "https://cloudflare-dns.com/dns-query?name=$1&type=A" 2>/dev/null \
            | grep -q "\"data\":\"$2\""; then
            return 0
        fi
        sleep 6
    done
    return 1
}

generate_random_subdomain() {
    local token zone_id number fqdn ns_fqdn web_fqdn attempt
    token="${CLOUDFLARE_API_TOKEN:-}"
    if [[ -z "$token" ]]; then
        echo -e "${ERROR} Cloudflare API Token tidak tersedia untuk membuat subdomain random."
        exit 1
    fi
    if [[ -z "${IP:-}" ]]; then
        echo -e "${ERROR} IP VPS tidak terdeteksi; tidak bisa membuat record A subdomain random."
        exit 1
    fi
    zone_id=$(cf_zone_id "$token" "$RANDOM_SUBDOMAIN_ZONE")
    if [[ -z "$zone_id" ]]; then
        echo -e "${ERROR} Zona ${RANDOM_SUBDOMAIN_ZONE} tidak ditemukan di Cloudflare atau token tidak punya akses DNS."
        exit 1
    fi

    echo -e "${OK} Mencari angka random 5 digit yang masih kosong di Cloudflare..."
    for attempt in $(seq 1 30); do
        number=$(printf '%05d' $(( (RANDOM * 32768 + RANDOM) % 99999 + 1 )))
        fqdn="free-${number}.${RANDOM_SUBDOMAIN_ZONE}"
        ns_fqdn="dns.free-${number}.${RANDOM_SUBDOMAIN_ZONE}"
        web_fqdn="web${number}.${RANDOM_SUBDOMAIN_ZONE}"
        if cf_record_exists "$token" "$zone_id" "$fqdn" \
            || cf_record_exists "$token" "$zone_id" "$ns_fqdn" \
            || cf_record_exists "$token" "$zone_id" "$web_fqdn"; then
            continue
        fi
        if ! cf_create_record "$token" "$zone_id" \
            "{\"type\":\"A\",\"name\":\"${fqdn}\",\"content\":\"${IP}\",\"proxied\":false,\"ttl\":300}"; then
            echo -e "${ERROR} Gagal membuat record A ${fqdn} di Cloudflare."
            exit 1
        fi
        if ! cf_create_record "$token" "$zone_id" \
            "{\"type\":\"NS\",\"name\":\"${ns_fqdn}\",\"content\":\"${fqdn}\",\"proxied\":false,\"ttl\":300}" \
            && ! cf_create_record "$token" "$zone_id" \
            "{\"type\":\"NS\",\"name\":\"${ns_fqdn}\",\"content\":\"${fqdn}\",\"proxied\":false,\"ttl\":1}"; then
            echo -e "${ERROR} Gagal membuat record NS SlowDNS ${ns_fqdn} di Cloudflare."
            exit 1
        fi

        INSTALL_DOMAIN="$fqdn"
        mkdir -p /etc/xray
        {
            echo "RANDOM_SUBDOMAIN_NUMBER=${number}"
            echo "RANDOM_SUBDOMAIN_ZONE=${RANDOM_SUBDOMAIN_ZONE}"
            echo "RANDOM_SUBDOMAIN_DOMAIN=${fqdn}"
            echo "RANDOM_SUBDOMAIN_WEB=web${number}"
            echo "RANDOM_SUBDOMAIN_SLOWDNS=${ns_fqdn}"
        } > "$RANDOM_SUBDOMAIN_STATE"
        chmod 600 "$RANDOM_SUBDOMAIN_STATE"
        echo -e "${OK} Subdomain random dibuat: ${green}${fqdn}${NC}"
        echo -e "${OK} DNS: ${fqdn} -> ${IP} (abu-abu/DNS only, TTL 300) | NS ${ns_fqdn} -> ${fqdn}"
        echo -e "${OK} SlowDNS: ${ns_fqdn} | Web Deristaku: ${web_fqdn} (mapping dibuat setelah panel terpasang)"
        wait_random_dns "$fqdn" "$IP" || echo -e "${ERROR} Record ${fqdn} belum terlihat di DNS publik; lanjut dan tunggu propagasi TTL 5 menit bila SSL gagal."
        return 0
    done
    echo -e "${ERROR} Tidak menemukan angka 5 digit yang kosong setelah beberapa percobaan."
    exit 1
}

echo ""
echo -e "${YELLOW}----------------------------------------------------------${NC}"
echo -e " Pilih jenis subdomain untuk instalasi:"
echo -e "  ${green}[1]${NC} Masukkan subdomain sendiri (contoh: vpn.domainanda.com)"
echo -e "  ${green}[2]${NC} Subdomain random free-XXXXX.${RANDOM_SUBDOMAIN_ZONE}"
echo -e "      (A abu-abu TTL 5 menit + SlowDNS dns.free-XXXXX + Web Deristaku webXXXXX)"
echo -e "${YELLOW}----------------------------------------------------------${NC}"
DOMAIN_MODE=""
while true; do
    if ! read -rp " Pilih [1/2]: " DOMAIN_CHOICE; then
        echo -e "${ERROR} Pilihan dibatalkan."
        exit 1
    fi
    case "${DOMAIN_CHOICE//[[:space:]]/}" in
        1) DOMAIN_MODE="custom"; break ;;
        2) DOMAIN_MODE="random"; break ;;
        *) echo -e "${ERROR} Pilihan tidak valid. Ketik 1 atau 2." ;;
    esac
done

INSTALL_DOMAIN=""
if [[ "$DOMAIN_MODE" == "random" ]]; then
    CF_TOKEN="$(cf_token_from_vps)"
    if ! cf_token_active "$CF_TOKEN"; then
        echo -e " Subdomain random butuh Cloudflare API Token dengan izin Edit DNS zona ${green}${RANDOM_SUBDOMAIN_ZONE}${NC}."
        echo -e " Buat di https://dash.cloudflare.com/profile/api-tokens (template Edit zone DNS)."
        while true; do
            if ! read -rsp " Masukkan Cloudflare API Token: " CF_TOKEN; then
                echo
                echo -e "${ERROR} Input token dibatalkan."
                exit 1
            fi
            echo
            CF_TOKEN=$(printf '%s' "$CF_TOKEN" | tr -d '[:space:]')
            if [[ -n "$CF_TOKEN" ]] && cf_token_active "$CF_TOKEN"; then
                break
            fi
            echo -e "${ERROR} Token Cloudflare tidak valid atau tidak aktif. Coba lagi."
        done
    fi
    export CLOUDFLARE_API_TOKEN="$CF_TOKEN"
    generate_random_subdomain
else
    echo -e "${YELLOW}----------------------------------------------------------${NC}"
    echo -e " Masukkan domain/subdomain yang sudah mengarah ke IP VPS ini."
    echo -e " Contoh: vpn.domainanda.com"
    echo -e "${YELLOW}----------------------------------------------------------${NC}"
    while true; do
        if ! read -rp " Masukan Domain: " INSTALL_DOMAIN; then
            echo -e "${ERROR} Input domain dibatalkan."
            exit 1
        fi
        INSTALL_DOMAIN=$(echo "$INSTALL_DOMAIN" | tr -d '[:space:]')
        if [[ -n "$INSTALL_DOMAIN" && "$INSTALL_DOMAIN" == *.* ]]; then
            break
        fi
        echo -e "${ERROR} Domain tidak valid. Gunakan format seperti vpn.domain.com"
    done
fi

mkdir -p /var/lib/kyt /etc/xray
echo "IP=${IP}" > /var/lib/kyt/ipvps.conf
echo "$INSTALL_DOMAIN" > /etc/xray/domain
echo "$INSTALL_DOMAIN" > /root/domain
echo -e "${OK} Domain disimpan: ${green}${INSTALL_DOMAIN}${NC}"
echo -e "${OK} Memulai instalasi otomatis tanpa prompt tambahan..."
sleep 2

# Pilihan subdomain (dan token Cloudflare bila random) adalah input interaktif selama instalasi.
# Perintah lanjutan menerima EOF agar proses berjalan non-interaktif.
exec </dev/null
export GIT_TERMINAL_PROMPT=0

# REPO
# Default repository. Boleh dioverride saat install:
# REPO="https://raw.githubusercontent.com/USER/REPO/main/" bash setup.sh
REPO="${REPO:-https://raw.githubusercontent.com/dendikusnandi/autoscript-vip/main/}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

fetch_file() {
    # fetch_file "relative/path" "/target/file"
    local rel="$1"
    local dst="$2"
    mkdir -p "$(dirname "$dst")"
    if [ -f "${SCRIPT_DIR}/${rel}" ]; then
        cp -f -- "${SCRIPT_DIR}/${rel}" "$dst"
    else
        # Jangan biarkan file kosong/parsial menggantikan konfigurasi atau executable.
        local tmp
        tmp=$(mktemp "${dst}.download.XXXXXX") || return 1
        if ! curl --retry 3 --connect-timeout 15 -fsSL "${REPO}${rel}" -o "$tmp" || [ ! -s "$tmp" ]; then
            rm -f -- "$tmp"
            echo "[ERROR] Gagal mengunduh ${REPO}${rel}" >&2
            return 1
        fi
        mv -f -- "$tmp" "$dst"
    fi
}

run_file() {
    # run_file "relative/path"
    local rel="$1"
    if [ -f "${SCRIPT_DIR}/${rel}" ]; then
        bash "${SCRIPT_DIR}/${rel}"
    else
        local tmp
        tmp=$(mktemp "/tmp/autoxray.XXXXXXXX") || return 1
        fetch_file "$rel" "$tmp" || { rm -f "$tmp"; return 1; }
        bash "$tmp"
        local status=$?
        rm -f "$tmp"
        return "$status"
    fi
}

restart_enable() {
    # restart_enable service1 service2 ...
    systemctl daemon-reload >/dev/null 2>&1 || true
    for svc in "$@"; do
        systemctl enable --now "$svc" >/dev/null 2>&1 || systemctl restart "$svc" >/dev/null 2>&1 || true
    done
}

####
start=$(date +%s)
secs_to_human() {
    echo "Installation time : $((${1} / 3600)) hours $(((${1} / 60) % 60)) minute's $((${1} % 60)) seconds"
}
### Status
function print_ok() {
    echo -e "${OK} ${BLUE} $1 ${FONT}"
}
function print_install() {
	echo -e "${green} =============================== ${FONT}"
    echo -e "${YELLOW} # $1 ${FONT}"
	echo -e "${green} =============================== ${FONT}"
    sleep 1
}

function print_error() {
    echo -e "${ERROR} ${REDBG} $1 ${FONT}"
}

function print_success() {
    if [[ 0 -eq $? ]]; then
		echo -e "${green} =============================== ${FONT}"
        echo -e "${Green} # $1 berhasil dipasang"
		echo -e "${green} =============================== ${FONT}"
        sleep 2
    fi
}

### Cek root
function is_root() {
    if [[ 0 == "$UID" ]]; then
        print_ok "Root user Start installation process"
    else
        print_error "The current user is not the root user, please switch to the root user and run the script again"
    fi

}

# Buat direktori xray
print_install "Membuat direktori xray"
    mkdir -p /etc/xray
    curl -s ifconfig.me > /etc/xray/ipvps
    touch /etc/xray/domain
    install -d -m 750 -o www-data -g www-data /var/log/xray
    touch /var/log/xray/access.log /var/log/xray/error.log
    chown www-data:www-data /var/log/xray/access.log /var/log/xray/error.log
    chmod 640 /var/log/xray/access.log /var/log/xray/error.log
    mkdir -p /var/lib/kyt >/dev/null 2>&1
    # // Ram Information
    while IFS=":" read -r a b; do
    case $a in
        "MemTotal") ((mem_used+=${b/kB})); mem_total="${b/kB}" ;;
        "Shmem") ((mem_used+=${b/kB}))  ;;
        "MemFree" | "Buffers" | "Cached" | "SReclaimable")
        mem_used="$((mem_used-=${b/kB}))"
    ;;
    esac
    done < /proc/meminfo
    Ram_Usage="$((mem_used / 1024))"
    Ram_Total="$((mem_total / 1024))"
    export tanggal=`date -d "0 days" +"%d-%m-%Y - %X" `
    export OS_Name=$( cat /etc/os-release | grep -w PRETTY_NAME | head -n1 | sed 's/PRETTY_NAME//g' | sed 's/=//g' | sed 's/"//g' )
    export Kernel=$( uname -r )
    export Arch=$( uname -m )
    export IP=$( curl -s https://ipinfo.io/ip/ )

# Change Environment System
function first_setup(){
    timedatectl set-timezone Asia/Jakarta || true
    configure_noninteractive
    wait_apt_lock
    print_success "Directory Xray"
    echo "Setup Dependencies ${PRETTY_NAME}"
    apt-get update -y || { print_error "APT update gagal. Periksa repository/DNS VPS."; exit 1; }
    apt-get install "${APT_ARGS[@]}" --no-install-recommends software-properties-common ca-certificates curl wget gnupg lsb-release debconf-utils apt-transport-https unzip git || exit 1
    apt-get install "${APT_ARGS[@]}" haproxy
    systemctl enable haproxy >/dev/null 2>&1 || true
}

# GEO PROJECT
clear
function nginx_install() {
    # // Checking System
    if [[ $(cat /etc/os-release | grep -w ID | head -n1 | sed 's/=//g' | sed 's/"//g' | sed 's/ID//g') == "ubuntu" ]]; then
        print_install "Setup nginx For OS Is $(cat /etc/os-release | grep -w PRETTY_NAME | head -n1 | sed 's/=//g' | sed 's/"//g' | sed 's/PRETTY_NAME//g')"
        # // sudo add-apt-repository ppa:nginx/stable -y 
        apt-get install "${APT_ARGS[@]}" nginx 
    elif [[ $(cat /etc/os-release | grep -w ID | head -n1 | sed 's/=//g' | sed 's/"//g' | sed 's/ID//g') == "debian" ]]; then
        print_success "Setup nginx For OS Is $(cat /etc/os-release | grep -w PRETTY_NAME | head -n1 | sed 's/=//g' | sed 's/"//g' | sed 's/PRETTY_NAME//g')"
        apt-get install "${APT_ARGS[@]}" nginx 
    else
        echo -e " Your OS Is Not Supported ( ${YELLOW}$(cat /etc/os-release | grep -w PRETTY_NAME | head -n1 | sed 's/=//g' | sed 's/"//g' | sed 's/PRETTY_NAME//g')${FONT} )"
        # // exit 1
    fi
}

# Update and remove packages
function base_package() {
    clear
    ########
    print_install "Menginstall Packet Yang Dibutuhkan"
    apt-get install "${APT_ARGS[@]}" zip pwgen openssl netcat-openbsd socat cron bash-completion openssh-server
    apt-get install "${APT_ARGS[@]}" figlet
    apt-get update -y
    # Jangan melakukan dist-upgrade otomatis saat memasang layanan jaringan.
    # Paket keamanan/OS dikelola terpisah oleh administrator VPS.
    systemctl enable chronyd >/dev/null 2>&1 || true
    systemctl restart chronyd >/dev/null 2>&1 || true
    systemctl enable chrony >/dev/null 2>&1 || true
    systemctl restart chrony >/dev/null 2>&1 || true
    command -v chronyc >/dev/null 2>&1 && chronyc tracking -v || true
    # Ubuntu 24.04 menggunakan ntpsec; chrony saja cukup untuk sinkronisasi.
    apt-get install "${APT_ARGS[@]}" sudo
    apt-get clean
    apt-get autoremove "${APT_ARGS[@]}"
    apt-get install "${APT_ARGS[@]}" debconf-utils
    apt-get remove --purge "${APT_ARGS[@]}" exim4 || true
    apt-get remove --purge "${APT_ARGS[@]}" ufw firewalld || true
    apt-get install "${APT_ARGS[@]}" --no-install-recommends software-properties-common
    echo iptables-persistent iptables-persistent/autosave_v4 boolean true | debconf-set-selections
    echo iptables-persistent iptables-persistent/autosave_v6 boolean true | debconf-set-selections
    # Pisahkan paket wajib dari paket tambahan; jangan sembunyikan kegagalan paket wajib.
    apt-get install "${APT_ARGS[@]}" --no-install-recommends \
        nginx haproxy openssh-server dropbear vnstat curl wget ca-certificates \
        unzip zip openssl socat jq cron iptables iptables-persistent \
        netfilter-persistent openvpn easy-rsa git lsof chrony python3 \
        rsyslog net-tools libsqlite3-dev || { print_error "Paket inti gagal dipasang"; exit 1; }
    apt-get install "${APT_ARGS[@]}" --no-install-recommends \
        libnss3-dev libnspr4-dev pkg-config libpam0g-dev libcap-ng-dev \
        libcap-ng-utils libselinux1-dev libcurl4-nss-dev flex bison make \
        libnss3-tools libevent-dev bc dos2unix zlib1g-dev libssl-dev sed \
        dirmngr libxml-parser-perl build-essential gcc g++ python3-pip \
        python-is-python3 htop tar ruby p7zip-full util-linux msmtp-mta \
        bsd-mailx gnupg2 lsb-release cmake screen xz-utils dnsutils \
        bash-completion ntpdate pwgen figlet || true
    print_success "Packet Yang Dibutuhkan"
    
}
clear
# Installer resmi Ookla: gunakan repo Jammy karena paket Noble belum tersedia
# secara konsisten di packagecloud. Hanya repo Ookla yang diarahkan ke Jammy.
ookla_binary() {
    local candidate
    for candidate in /usr/bin/speedtest /usr/local/bin/speedtest /bin/speedtest; do
        if [ -x "$candidate" ] && "$candidate" --version 2>&1 | grep -qi 'Ookla'; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done
    return 1
}

function install_speedtest_ookla() {
    clear
    print_install "Menginstall Speedtest by Ookla"
    if ookla_binary >/dev/null; then
        print_success "Speedtest by Ookla"
        return 0
    fi

    local log_file=/var/log/autoscript-speedtest-ookla.log
    local repo_script=/tmp/ookla-speedtest-install.sh
    : > "$log_file"
    export DEBIAN_FRONTEND=noninteractive

    if ! apt-get install "${APT_ARGS[@]}" curl ca-certificates gnupg apt-transport-https >>"$log_file" 2>&1; then
        echo -e "${YELLOW} Dependensi Speedtest gagal dipasang. Lihat $log_file${NC}"
        tail -n 12 "$log_file" >&2
        return 0
    fi
    # Hapus CLI Python yang mungkin memakai nama executable yang sama.
    apt-get remove --purge "${APT_ARGS[@]}" speedtest-cli >>"$log_file" 2>&1 || true

    if ! curl --retry 3 --connect-timeout 15 -fsSL \
        https://packagecloud.io/install/repositories/ookla/speedtest-cli/script.deb.sh \
        -o "$repo_script" >>"$log_file" 2>&1; then
        echo -e "${YELLOW} Repository Ookla gagal diunduh. Lihat $log_file${NC}"
        tail -n 12 "$log_file" >&2
        return 0
    fi

    # Ubuntu 22.04 = Jammy, 24.04 = Noble. Pakai repo Ookla Jammy untuk keduanya;
    # distribusi Ubuntu utama tetap menggunakan rilis VPS masing-masing.
    if ! os=ubuntu dist=jammy bash "$repo_script" >>"$log_file" 2>&1 || \
       ! apt-get update -y >>"$log_file" 2>&1 || \
       ! apt-get install "${APT_ARGS[@]}" speedtest >>"$log_file" 2>&1; then
        echo -e "${YELLOW} Speedtest by Ookla belum terpasang. Detail: $log_file${NC}"
        tail -n 12 "$log_file" >&2
        return 0
    fi

    if ookla_binary >/dev/null; then
        print_success "Speedtest by Ookla"
    else
        echo -e "${YELLOW} Speedtest by Ookla belum terpasang. Detail: $log_file${NC}"
        tail -n 12 "$log_file" >&2
    fi
    return 0
}

clear
# Fungsi simpan domain (sudah diinput di awal bersama banner author & cek OS)
function pasang_domain() {
    local host1="${INSTALL_DOMAIN:-}"
    if [[ -z "$host1" ]]; then
        clear
        echo -e "${YELLOW}----------------------------------------------------------${NC}"
        echo -e " Author : ${green}Dendi Kusnandi${NC} | 083193730628"
        echo -e " Masukkan domain/subdomain yang sudah mengarah ke IP VPS ini."
        echo -e " Contoh: vpn.domainanda.com"
        echo -e "${YELLOW}----------------------------------------------------------${NC}"
        while true; do
            if ! read -rp " Masukan Domain: " host1; then
                echo -e "${ERROR} Input domain dibatalkan."
                exit 1
            fi
            host1=$(echo "$host1" | tr -d '[:space:]')
            if [[ -n "$host1" && "$host1" == *.* ]]; then
                break
            fi
            echo -e "${ERROR} Domain tidak valid. Gunakan format seperti vpn.domain.com"
        done
    fi
    mkdir -p /var/lib/kyt /etc/xray
    echo "IP=${IP}" > /var/lib/kyt/ipvps.conf
    echo "$host1" > /etc/xray/domain
    echo "$host1" > /root/domain
    echo -e "${OK} Domain aktif: ${green}${host1}${NC}"
}

clear
#GANTI PASSWORD DEFAULT
restart_system(){
    clear
    domain=$(cat /etc/xray/domain 2>/dev/null || true)
    echo -e "${OK} Instalasi selesai untuk domain: ${domain}"
}

password_default(){
    # Tidak mengubah password root/user agar instalasi non-interaktif dan aman.
    return 0
}
clear
# Pasang SSL
function pasang_ssl() {
    clear
    print_install "Memasang SSL Pada Domain"
    local domain
    domain=$(cat /etc/xray/domain)
    # Gunakan klien ACME resmi dan jangan hapus akun/sertifikat saat renew.
    fetch_file "media/ssl-manager.sh" "/usr/local/sbin/autoxray-ssl" || exit 1
    chmod 700 /usr/local/sbin/autoxray-ssl
    if ! /usr/local/sbin/autoxray-ssl "$domain"; then
        print_error "SSL tidak berhasil diterbitkan. Cek DNS A/AAAA domain dan port 80 TCP."
        exit 1
    fi
    print_success "SSL Certificate"
}

function make_folder_xray() {
rm -rf /etc/vmess/.vmess.db
    rm -rf /etc/vless/.vless.db
    rm -rf /etc/trojan/.trojan.db
    rm -rf /etc/shadowsocks/.shadowsocks.db
    rm -rf /etc/ssh/.ssh.db
    rm -rf /etc/user-create/user.log
    mkdir -p /etc/xray
    mkdir -p /etc/vmess
    mkdir -p /etc/vless
    mkdir -p /etc/trojan
    mkdir -p /etc/shadowsocks
    mkdir -p /etc/ssh
    mkdir -p /usr/bin/xray/
    mkdir -p /var/log/xray/
    mkdir -p /var/www/html
    mkdir -p /etc/kyt/limit/vmess/ip
    mkdir -p /etc/kyt/limit/vless/ip
    mkdir -p /etc/kyt/limit/trojan/ip
    mkdir -p /etc/kyt/limit/ssh/ip
    mkdir -p /etc/limit/vmess
    mkdir -p /etc/limit/vless
    mkdir -p /etc/limit/trojan
    mkdir -p /etc/limit/ssh
    mkdir -p /etc/user-create
    install -d -m 750 -o www-data -g www-data /var/log/xray
    touch /etc/xray/domain
    touch /var/log/xray/access.log /var/log/xray/error.log
    chown www-data:www-data /var/log/xray/access.log /var/log/xray/error.log
    chmod 640 /var/log/xray/access.log /var/log/xray/error.log
    touch /etc/vmess/.vmess.db
    touch /etc/vless/.vless.db
    touch /etc/trojan/.trojan.db
    touch /etc/shadowsocks/.shadowsocks.db
    touch /etc/ssh/.ssh.db
    echo "& plughin Account" >>/etc/vmess/.vmess.db
    echo "& plughin Account" >>/etc/vless/.vless.db
    echo "& plughin Account" >>/etc/trojan/.trojan.db
    echo "& plughin Account" >>/etc/shadowsocks/.shadowsocks.db
    echo "& plughin Account" >>/etc/ssh/.ssh.db
    echo "echo -e 'Vps Config User Account'" >> /etc/user-create/user.log
    }
#Instal Xray
function install_xray() {
    clear
    print_install "Core Xray Latest Version"
    install -d -m 755 -o www-data -g www-data /run/xray

    # v1.8.23 telah teruji dengan template config.json bawaan.
    # Untuk memilih versi lain: XRAY_VERSION=vX.Y.Z bash setup.sh
    local version="${XRAY_VERSION:-v1.8.23}"
    local installer
    installer=$(mktemp /tmp/xray-installer.XXXXXX) || exit 1
    if ! curl --retry 3 --connect-timeout 15 -fsSL \
         "https://github.com/XTLS/Xray-install/raw/main/install-release.sh" -o "$installer"; then
        rm -f "$installer"
        print_error "Gagal mengunduh installer Xray resmi"
        exit 1
    fi
    if ! bash "$installer" install --version "$version" \
        --no-update-service --without-logfiles --manually-restart-later; then
        rm -f "$installer"
        print_error "Instalasi binary Xray gagal"
        exit 1
    fi
    rm -f "$installer"
    if [ ! -x /usr/local/bin/xray ]; then
        print_error "Binary /usr/local/bin/xray tidak ada"
        exit 1
    fi

    # Ambil konfigurasi yang kompatibel dengan fitur menu lama.
    fetch_file "media/config.json" "/etc/xray/config.json" || exit 1
    fetch_file "media/runn.service" "/etc/systemd/system/runn.service" || exit 1
    chown root:root /etc/xray/config.json
    chmod 644 /etc/xray/config.json
    install -d -m 750 -o www-data -g www-data /var/log/xray
    touch /var/log/xray/access.log /var/log/xray/error.log
    chown www-data:www-data /var/log/xray/access.log /var/log/xray/error.log
    chmod 640 /var/log/xray/access.log /var/log/xray/error.log
    if ! /usr/local/bin/xray run -test -config /etc/xray/config.json; then
        print_error "Template konfigurasi Xray tidak valid"
        exit 1
    fi
    print_success "Core Xray Latest Version"

    clear
    curl -fsSL --connect-timeout 8 https://ipinfo.io/city > /etc/xray/city || true
    curl -fsSL --connect-timeout 8 https://ipinfo.io/org | cut -d " " -f 2-10 > /etc/xray/isp || true
    print_install "Memasang Konfigurasi Packet"
    local domain
    domain=$(cat /etc/xray/domain)
    fetch_file "media/haproxy.cfg" "/etc/haproxy/haproxy.cfg" || exit 1
    fetch_file "media/xray.conf" "/etc/nginx/conf.d/xray.conf" || exit 1
    sed -i "s/xxx/${domain}/g" /etc/haproxy/haproxy.cfg
    sed -i "s/xxx/${domain}/g" /etc/nginx/conf.d/xray.conf
    fetch_file "media/nginx.conf" "/etc/nginx/nginx.conf" || exit 1
    if ! /usr/local/sbin/autoxray-ssl-reload 2>/dev/null; then
        print_error "Gagal membuat PEM untuk HAProxy"
        exit 1
    fi
    chmod 644 /etc/systemd/system/runn.service

    # Pertahankan User=www-data supaya kompatibel dengan skrip akun lama.
    rm -rf /etc/systemd/system/xray.service.d
    cat >/etc/systemd/system/xray.service <<'EOF'
[Unit]
Description=Xray Service
Documentation=https://github.com/XTLS/Xray-core
After=network.target nss-lookup.target

[Service]
User=www-data
CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_BIND_SERVICE
AmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ExecStart=/usr/local/bin/xray run -config /etc/xray/config.json
Restart=on-failure
RestartPreventExitStatus=23
LimitNPROC=10000
LimitNOFILE=1000000

[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload
    if ! nginx -t || ! haproxy -c -f /etc/haproxy/haproxy.cfg; then
        print_error "Konfigurasi Nginx/HAProxy tidak valid"
        exit 1
    fi
    if ! systemctl enable --now xray; then
        journalctl -u xray -n 20 --no-pager >&2 || true
        print_error "Xray gagal dijalankan"
        exit 1
    fi
    print_success "Konfigurasi Packet"
}

function ssh(){
clear
print_install "Memasang Password SSH"
    fetch_file "media/password" "/etc/pam.d/common-password"
chmod +x /etc/pam.d/common-password

    DEBIAN_FRONTEND=noninteractive dpkg-reconfigure keyboard-configuration
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/altgr select The default for the keyboard layout"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/compose select No compose key"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/ctrl_alt_bksp boolean false"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/layoutcode string de"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/layout select English"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/modelcode string pc105"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/model select Generic 105-key (Intl) PC"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/optionscode string "
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/store_defaults_in_debconf_db boolean true"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/switch select No temporary switch"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/toggle select No toggling"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/unsupported_config_layout boolean true"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/unsupported_config_options boolean true"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/unsupported_layout boolean true"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/unsupported_options boolean true"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/variantcode string "
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/variant select English"
    debconf-set-selections <<<"keyboard-configuration keyboard-configuration/xkb-keymap select "

# go to root
cd

# Edit file /etc/systemd/system/rc-local.service
cat > /etc/systemd/system/rc-local.service <<-END
[Unit]
Description=/etc/rc.local
ConditionPathExists=/etc/rc.local
[Service]
Type=forking
ExecStart=/etc/rc.local start
TimeoutSec=0
StandardOutput=tty
RemainAfterExit=yes
SysVStartPriority=99
[Install]
WantedBy=multi-user.target
END

# nano /etc/rc.local
cat > /etc/rc.local <<-END
#!/bin/sh -e
# rc.local
# By default this script does nothing.
exit 0
END

# Ubah izin akses
chmod +x /etc/rc.local

# enable rc local
systemctl enable rc-local
systemctl start rc-local.service

# disable ipv6
echo 1 > /proc/sys/net/ipv6/conf/all/disable_ipv6
sed -i '$ i\echo 1 > /proc/sys/net/ipv6/conf/all/disable_ipv6' /etc/rc.local

#update
# set time GMT +7
ln -fs /usr/share/zoneinfo/Asia/Jakarta /etc/localtime

# set locale
sed -i 's/AcceptEnv/#AcceptEnv/g' /etc/ssh/sshd_config
print_success "Password SSH"
}

function udp_mini(){
clear
print_install "Memasang Service Limit IP & Quota"
# Batasi installer limit ke file lokal yang dibundel agar tidak bergantung GitHub lama.
run_file "media/limmit" || print_error "Service limit IP tidak lengkap"
# media/udp-custom.sh adalah executable ELF, meskipun memakai ekstensi .sh.
# Installer asli menjalankannya langsung. Jangan panggil melalui 'bash'.
if fetch_file "media/udp-custom.sh" "./udp-custom.sh"; then
    chmod 700 "./udp-custom.sh"
    if ! ./udp-custom.sh; then
        print_error "Installer UDP Custom gagal; periksa keluaran installer"
    fi
    rm -f "./udp-custom.sh"
else
    print_error "Gagal mengambil installer UDP Custom"
fi
# Installer di atas seharusnya membuat unit udp-custom.service.
systemctl daemon-reload >/dev/null 2>&1 || true
if systemctl cat udp-custom.service >/dev/null 2>&1; then
    if ! systemctl enable --now udp-custom.service; then
        print_error "udp-custom.service gagal aktif; periksa: journalctl -u udp-custom -n 50"
    fi
else
    print_error "udp-custom.service belum dibuat oleh installer"
fi
fetch_file "slowdns/noobzvpns.zip" "./noobzvpns.zip"
unzip -o noobzvpns.zip >/dev/null 2>&1
if [ -f install.sh ]; then bash install.sh; fi
rm -f noobzvpns.zip install.sh LICENCE.MD README.MD badge.zip cert.pem key.pem config.json noobzvpns.service noobzvpns.x86_64 uninstall.sh
systemctl restart noobzvpns || true

# // Installing UDP Mini
mkdir -p /usr/local/kyt/
fetch_file "media/udp-mini" "/usr/local/kyt/udp-mini"
chmod +x /usr/local/kyt/udp-mini
fetch_file "media/udp-mini-1.service" "/etc/systemd/system/udp-mini-1.service"
fetch_file "media/udp-mini-2.service" "/etc/systemd/system/udp-mini-2.service"
fetch_file "media/udp-mini-3.service" "/etc/systemd/system/udp-mini-3.service"
systemctl disable udp-mini-1
systemctl stop udp-mini-1
systemctl enable udp-mini-1
systemctl start udp-mini-1
systemctl disable udp-mini-2
systemctl stop udp-mini-2
systemctl enable udp-mini-2
systemctl start udp-mini-2
systemctl disable udp-mini-3
systemctl stop udp-mini-3
systemctl enable udp-mini-3
systemctl start udp-mini-3
print_success "Limit IP Service"
}

function ssh_slow(){
clear
print_install "Memasang modul SlowDNS Server"
    run_file "slowdns/nameserver" 2>&1 | tee /root/slowdns-install.log || print_error "SlowDNS gagal dipasang"
 print_success "SlowDNS"
}

clear
function ins_SSHD(){
clear
print_install "Memasang SSHD"
cp -p /etc/ssh/sshd_config /etc/ssh/sshd_config.autoxray.bak 2>/dev/null || true
fetch_file "media/sshd" "/etc/ssh/sshd_config" >/dev/null 2>&1 || exit 1
chmod 600 /etc/ssh/sshd_config
mkdir -p /run/sshd
if ! /usr/sbin/sshd -t; then
    cp -f /etc/ssh/sshd_config.autoxray.bak /etc/ssh/sshd_config
    print_error "SSHD config tidak valid; config awal dipulihkan"
    exit 1
fi
systemctl restart ssh || exit 1
/etc/init.d/ssh status
print_success "SSHD"
}

clear
function ins_dropbear(){
clear
print_install "Menginstall Dropbear 2017"
# // Installing Dropbear 2017.75 (paket apt dipakai untuk unit service)
apt-get install "${APT_ARGS[@]}" dropbear > /dev/null 2>&1
fetch_file "media/issue.net" "/etc/issue.net" || exit 1
fetch_file "media/dropbear.conf" "/etc/default/dropbear"
chmod +x /etc/default/dropbear
run_file "media/dropbear-2017.sh" || { print_error "Dropbear 2017 gagal dipasang"; exit 1; }
print_success "Dropbear 2017"
}

clear
function ins_vnstat(){
clear
print_install "Menginstall Vnstat"
# Versi 2.6 dari source lama tidak kompatibel dengan sebagian paket Ubuntu 24.04.
# Gunakan vnstat bawaan repository Ubuntu 22.04/24.04.
apt-get install "${APT_ARGS[@]}" vnstat >/dev/null 2>&1 || exit 1
systemctl enable --now vnstat || true
if [[ -n "${NET:-}" ]]; then
    vnstat --add -i "$NET" >/dev/null 2>&1 || true
fi
systemctl restart vnstat || true
print_success "Vnstat"
}

function ins_openvpn(){
clear
print_install "Menginstall OpenVPN"
# OpenVPN harus terinstal tanpa prompt. Kegagalan tidak boleh dilewatkan.
if ! run_file "media/openvpn" </dev/null; then
    print_error "Instalasi OpenVPN gagal. Periksa log di atas."
    exit 1
fi
systemctl daemon-reload
for svc in openvpn-server@server-tcp openvpn-server@server-udp; do
    if ! systemctl enable --now "$svc" || ! systemctl is-active --quiet "$svc"; then
        journalctl -u "$svc" -n 30 --no-pager >&2 || true
        print_error "Service OpenVPN $svc tidak aktif"
        exit 1
    fi
done
print_success "OpenVPN"
}

function ins_backup(){
clear
print_install "Memasang Backup Server"
apt-get install "${APT_ARGS[@]}" rclone msmtp-mta ca-certificates bsd-mailx >/dev/null 2>&1 || true
mkdir -p /root/.config/rclone
printf "q
" | rclone config >/dev/null 2>&1 || true
# Konfigurasi token cloud bawaan dihapus.
# Jalankan rclone config manual jika ingin mengaktifkan backup cloud.
cat >/etc/msmtprc <<'EOF'
# Konfigurasi email backup dinonaktifkan secara default.
# Isi SMTP Anda sendiri jika ingin mengaktifkan pengiriman email backup.
# defaults
# tls on
# tls_starttls on
# tls_trust_file /etc/ssl/certs/ca-certificates.crt
# account default
# host smtp.example.com
# port 587
# auth on
# user user@example.com
# from user@example.com
# password GANTI_PASSWORD_ANDA
# logfile ~/.msmtp.log
EOF
chmod 600 /etc/msmtprc
fetch_file "media/ipserver" "/etc/ipserver" && bash /etc/ipserver || true
print_success "Backup Server"
}

clear
function ins_swab(){
clear
print_install "Memasang Swap 1 G"
# Buat hanya jika belum ada; jangan menimpa swapfile aktif.
if [ ! -e /swapfile ]; then
    (fallocate -l 1G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=1024 status=none) || exit 1
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null || exit 1
fi
chmod 600 /swapfile
swapon /swapfile >/dev/null 2>&1 || true
if ! grep -qE '^[[:space:]]*/swapfile[[:space:]]' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
command -v chronyc >/dev/null 2>&1 && chronyc tracking -v || true
run_file "media/bbr.sh" || true
print_success "Swap 1 G"
}

function ins_Fail2ban(){
clear
print_install "Menginstall Fail2ban"
#apt -y install fail2ban > /dev/null 2>&1
#sudo systemctl enable --now fail2ban
#/etc/init.d/fail2ban restart
#/etc/init.d/fail2ban status

# Instal DDOS Flate
if [ -d '/usr/local/ddos' ]; then
	echo; echo; echo "Please un-install the previous version first"
	exit 0
else
	mkdir /usr/local/ddos
fi

clear
# banner
grep -qE '^[[:space:]]*Banner[[:space:]]+/etc/issue\.net' /etc/ssh/sshd_config || echo "Banner /etc/issue.net" >>/etc/ssh/sshd_config
if [ -f /etc/default/dropbear ]; then
    if grep -q '^DROPBEAR_BANNER=' /etc/default/dropbear; then
        sed -i 's@^DROPBEAR_BANNER=.*@DROPBEAR_BANNER="/etc/issue.net"@' /etc/default/dropbear
    else
        echo 'DROPBEAR_BANNER="/etc/issue.net"' >>/etc/default/dropbear
    fi
    if grep -q '^DROPBEAR_EXTRA_ARGS=' /etc/default/dropbear; then
        grep -q '^DROPBEAR_EXTRA_ARGS=.*-b /etc/issue\.net' /etc/default/dropbear || \
            sed -i 's@^\(DROPBEAR_EXTRA_ARGS=.*"\)$@\1 -b /etc/issue.net@' /etc/default/dropbear
    else
        echo 'DROPBEAR_EXTRA_ARGS="-p 109 -b /etc/issue.net"' >>/etc/default/dropbear
    fi
fi
print_success "Fail2ban Installed"
}

function ins_epro(){
clear
print_install "Menginstall ePro WebSocket Proxy"
    fetch_file "media/ws" "/usr/bin/ws" >/dev/null 2>&1
    fetch_file "media/tun.conf" "/usr/bin/tun.conf" >/dev/null 2>&1
    fetch_file "media/ws.service" "/etc/systemd/system/ws.service" >/dev/null 2>&1
    chmod +x /etc/systemd/system/ws.service
    chmod +x /usr/bin/ws
    chmod 644 /usr/bin/tun.conf
systemctl disable ws
systemctl stop ws
systemctl enable ws
systemctl start ws
systemctl restart ws
    # Geodata dari installer Xray sudah ada. Jangan timpa dengan unduhan parsial.
fetch_file "media/ftvpn" "/usr/sbin/ftvpn" >/dev/null 2>&1
chmod +x /usr/sbin/ftvpn
iptables -A FORWARD -m string --string "get_peers" --algo bm -j DROP
iptables -A FORWARD -m string --string "announce_peer" --algo bm -j DROP
iptables -A FORWARD -m string --string "find_node" --algo bm -j DROP
iptables -A FORWARD -m string --algo bm --string "BitTorrent" -j DROP
iptables -A FORWARD -m string --algo bm --string "BitTorrent protocol" -j DROP
iptables -A FORWARD -m string --algo bm --string "peer_id=" -j DROP
iptables -A FORWARD -m string --algo bm --string ".torrent" -j DROP
iptables -A FORWARD -m string --algo bm --string "announce.php?passkey=" -j DROP
iptables -A FORWARD -m string --algo bm --string "torrent" -j DROP
iptables -A FORWARD -m string --algo bm --string "announce" -j DROP
iptables -A FORWARD -m string --algo bm --string "info_hash" -j DROP
iptables-save > /etc/iptables.up.rules
iptables-restore -t < /etc/iptables.up.rules
netfilter-persistent save
netfilter-persistent reload

# remove unnecessary files
cd
apt-get autoclean -y >/dev/null 2>&1
apt-get autoremove "${APT_ARGS[@]}" >/dev/null 2>&1
print_success "ePro WebSocket Proxy"
}

function ins_restart(){
clear
print_install "Restarting  All Packet"
/etc/init.d/nginx restart || true
systemctl restart openvpn-server@server-tcp openvpn-server@server-udp >/dev/null 2>&1 || /etc/init.d/openvpn restart || true
/etc/init.d/ssh restart || systemctl restart ssh || true
/etc/init.d/dropbear restart || systemctl restart dropbear || true
/etc/init.d/vnstat restart || systemctl restart vnstat || true
systemctl restart haproxy || true
/etc/init.d/cron restart || systemctl restart cron || true
    systemctl daemon-reload
    systemctl start netfilter-persistent
    systemctl enable --now nginx
    systemctl enable --now xray
    systemctl enable --now rc-local
    systemctl enable --now dropbear
    systemctl enable --now openvpn-server@server-tcp openvpn-server@server-udp >/dev/null 2>&1 || true
    systemctl enable --now openvpn >/dev/null 2>&1 || true
    systemctl enable --now cron
    systemctl enable --now haproxy
    systemctl enable --now netfilter-persistent
    systemctl enable --now ws
history -c
echo "unset HISTFILE" >> /etc/profile

cd
rm -f /root/openvpn
rm -f /root/key.pem
rm -f /root/cert.pem
print_success "All Packet"
}

# Instal Gotop (dipakai menu 9, sebelumnya tidak pernah terpasang)
function gotop(){
    clear
    print_install "Memasang Gotop"
    if curl -fsSL --retry 3 --connect-timeout 15 "https://github.com/xxxserxxx/gotop/releases/download/v4.2.0/gotop_v4.2.0_linux_amd64.tgz" -o /tmp/gotop.tgz && tar -xzf /tmp/gotop.tgz -C /tmp && [ -x /tmp/gotop ]; then
        install -m 755 /tmp/gotop /usr/local/sbin/gotop
        print_success "Gotop"
    else
        echo "Download gotop gagal, memakai fallback htop/top agar menu 9 tetap berfungsi."
        printf '#!/bin/bash\nif command -v htop >/dev/null 2>&1; then exec htop; else exec top; fi\n' > /usr/local/sbin/gotop
        chmod +x /usr/local/sbin/gotop
        print_success "Gotop (fallback)"
    fi
    rm -f /tmp/gotop.tgz /tmp/gotop
}

#Instal Menu
function menu(){
    clear
    print_install "Memasang Menu Packet"
    mkdir -p /usr/local/sbin /opt/autoxray/menu
    mkdir -p /etc/autoscript-vip
    MENU_FILES="addhost addss addssh addtr addvless addws asu autobackup autokill autoreboot backup bw ceklim cekss cekssh cektr cekvless cekws clearcache clearlog delexp delss delssh deltr delvless delws fixcert kacuk kontol limitspeed lock m-deristaku m-noob m-slowdns m-sshws m-ssws m-system m-trojan m-vless m-vmess member menu menu-backup online-lib prot renewss renewssh renewtr renewvless renewws restart restore run sdo speedtest tendang trial trialss trialtr trialvless trialws udepe ui unlock update-menu xp"
    for file in $MENU_FILES; do
        fetch_file "menu/$file" "/usr/local/sbin/$file" >/dev/null 2>&1 || { print_error "Menu $file tidak ditemukan"; exit 1; }
        chmod +x "/usr/local/sbin/$file"
        cp -f "/usr/local/sbin/$file" "/opt/autoxray/menu/$file"
    done
    rm -f /usr/local/sbin/change-color /opt/autoxray/menu/change-color
    print_success "Menu Packet"
}

# Membaut Default Menu 
function profile(){
clear
    cat >/root/.profile <<'EOF'
# ~/.profile: executed by Bourne-compatible login shells.
if [ -n "$BASH" ]; then
    if [ -f ~/.bashrc ]; then
        . ~/.bashrc
    fi
fi
mesg n || true
[ -t 0 ] && menu
EOF

cat >/etc/cron.d/xp_all <<-END
		SHELL=/bin/sh
		PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
		2 0 * * * root /usr/local/sbin/xp
	END
	cat >/etc/cron.d/logclean <<-END
		SHELL=/bin/sh
		PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
		*/20 * * * * root /usr/local/sbin/clearlog
		END
    chmod 644 /root/.profile
	
    cat >/etc/cron.d/daily_reboot <<-END
		SHELL=/bin/sh
		PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
		0 5 * * * root /sbin/reboot
	END
	cat >/etc/cron.d/backup <<-END
		SHELL=/bin/sh
		PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
		0 1 * * * root /usr/local/sbin/backup
	END
    rm -f /etc/cron.d/limit_ip /etc/cron.d/limit_ip2 /etc/cron.d/log.xray
    echo "*/1 * * * * root echo -n > /var/log/nginx/access.log" >/etc/cron.d/log.nginx
    service cron restart
    cat >/home/daily_reboot <<-END
		5
	END

cat >/etc/systemd/system/rc-local.service <<EOF
[Unit]
Description=/etc/rc.local
ConditionPathExists=/etc/rc.local
[Service]
Type=forking
ExecStart=/etc/rc.local start
TimeoutSec=0
StandardOutput=tty
RemainAfterExit=yes
SysVStartPriority=99
[Install]
WantedBy=multi-user.target
EOF

grep -qxF "/bin/false" /etc/shells || echo "/bin/false" >>/etc/shells
grep -qxF "/usr/sbin/nologin" /etc/shells || echo "/usr/sbin/nologin" >>/etc/shells
cat >/etc/rc.local <<'EOF'
#!/bin/sh -e
# rc.local - firewall helper for SlowDNS & OpenVPN UDP
IFACE=$(ip -4 route ls | awk '/default/ {print $5; exit}')
iptables -C INPUT -p udp --dport 5300 -j ACCEPT 2>/dev/null || iptables -I INPUT -p udp --dport 5300 -j ACCEPT
iptables -C INPUT -p udp --dport 53 -j ACCEPT 2>/dev/null || iptables -I INPUT -p udp --dport 53 -j ACCEPT
if [ -n "$IFACE" ]; then
    iptables -t nat -C PREROUTING -i "$IFACE" -p udp --dport 2200 -j RETURN 2>/dev/null || iptables -t nat -I PREROUTING 1 -i "$IFACE" -p udp --dport 2200 -j RETURN
    iptables -t nat -C PREROUTING -i "$IFACE" -p udp --dport 5300 -j RETURN 2>/dev/null || iptables -t nat -I PREROUTING 1 -i "$IFACE" -p udp --dport 5300 -j RETURN
    iptables -t nat -C PREROUTING -i "$IFACE" -p udp --dport 53 -j REDIRECT --to-ports 5300 2>/dev/null || iptables -t nat -I PREROUTING 1 -i "$IFACE" -p udp --dport 53 -j REDIRECT --to-ports 5300
fi
exit 0
EOF

    chmod +x /etc/rc.local
    systemctl daemon-reload >/dev/null 2>&1 || true
    systemctl enable rc-local >/dev/null 2>&1 || true
    systemctl restart rc-local >/dev/null 2>&1 || /etc/rc.local || true
    netfilter-persistent save >/dev/null 2>&1 || true
    
    AUTOREB=$(cat /home/daily_reboot)
    SETT=11
    if [ $AUTOREB -gt $SETT ]; then
        TIME_DATE="PM"
    else
        TIME_DATE="AM"
    fi
print_success "Menu Packet"
}

# Restart layanan after install
function enable_services(){
clear
print_install "Enable Service"
    systemctl daemon-reload
    systemctl start netfilter-persistent
    systemctl enable --now rc-local
    systemctl enable --now cron
    systemctl enable --now netfilter-persistent
    modprobe tun >/dev/null 2>&1 || true
    systemctl enable --now openvpn-server@server-tcp openvpn-server@server-udp >/dev/null 2>&1 || true
    systemctl restart nginx >/dev/null 2>&1 || true
    systemctl restart xray >/dev/null 2>&1 || { journalctl -u xray -n 25 --no-pager >&2; exit 1; }
    systemctl restart cron >/dev/null 2>&1 || true
    systemctl restart haproxy >/dev/null 2>&1 || true
    netfilter-persistent save >/dev/null 2>&1 || true
    netfilter-persistent reload >/dev/null 2>&1 || true
    print_success "Enable Service"
    clear
}

# Pasang Panel Deristaku otomatis (dilewati bila sudah terpasang).
function ins_deristaku(){
    clear
    print_install "Memasang Panel Deristaku"
    if [ -f /etc/deristaku/deristaku.env ]; then
        print_ok "Panel Deristaku sudah terpasang, pengaturan lama dipertahankan."
        return 0
    fi
    local src_dir=/root/deristaku-src
    local tmpdir archive_name archive_url
    if [ -f "${SCRIPT_DIR}/deristaku/deploy/install.sh" ]; then
        mkdir -p "$src_dir"
        cp -a "${SCRIPT_DIR}/deristaku/." "$src_dir/"
    else
        tmpdir=$(mktemp -d) || { print_error "Gagal membuat folder sementara"; return 0; }
        archive_url="${REPO_ARCHIVE:-https://github.com/dendikusnandi/autoscript-vip/archive/refs/heads/main.tar.gz}"
        if ! curl --retry 3 --connect-timeout 20 -fsSL "$archive_url" -o "$tmpdir/src.tar.gz" || ! tar -xzf "$tmpdir/src.tar.gz" -C "$tmpdir" 2>/dev/null; then
            rm -rf -- "$tmpdir"
            print_error "Gagal mengunduh source Panel Deristaku. Pasang ulang lewat menu [22] Deristaku Panel."
            return 0
        fi
        archive_name=$(find "$tmpdir" -maxdepth 2 -type d -name deristaku | head -n1)
        if [ -z "$archive_name" ] || [ ! -f "$archive_name/deploy/install.sh" ]; then
            rm -rf -- "$tmpdir"
            print_error "Source Panel Deristaku tidak ditemukan di arsip repo."
            return 0
        fi
        rm -rf -- "$src_dir"
        mkdir -p "$src_dir"
        cp -a "$archive_name/." "$src_dir/"
        rm -rf -- "$tmpdir"
    fi

    local domain zone vps_ip
    domain=$(cat /etc/xray/domain 2>/dev/null | tr -d '[:space:]')
    [ -n "$domain" ] || domain=$(cat /root/domain 2>/dev/null | tr -d '[:space:]')
    if [ -n "$domain" ]; then
        local labels
        labels=$(awk -F. '{print NF}' <<< "$domain")
        if [ "$labels" -ge 3 ]; then
            zone=$(awk -F. '{print $(NF-1)"."$NF}' <<< "$domain")
        else
            zone="$domain"
        fi
    else
        zone="dendikusnandi.my.id"
    fi
    vps_ip="${IP:-$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}')}"
    [ -n "$vps_ip" ] || vps_ip="157.15.125.110"

    local panel_domain="deristaku.${zone}"
    print_install "Menyiapkan Panel Deristaku (${panel_domain})"
    if PANEL_PORT=8090 PANEL_NGINX_HTTP_PORT=2052 PANEL_NGINX_HTTPS_PORT=2053 \
        VPS_IP="$vps_ip" DEFAULT_ZONE="$zone" PANEL_DOMAIN="$panel_domain" \
        bash "$src_dir/deploy/install.sh"; then
        print_success "Panel Deristaku terpasang (port 8090, nginx 2052/2053)"
    else
        print_error "Panel Deristaku gagal dipasang. Coba lagi lewat menu [22] Deristaku Panel -> Install/Update."
        return 0
    fi
}

# Buat mapping Web Deristaku (webXXXXX -> panel) untuk subdomain random setelah panel terpasang.
function finalize_random_subdomain(){
    [ -f "$RANDOM_SUBDOMAIN_STATE" ] || return 0
    local num zone web_name env_file cli_key panel_port i code entries resp
    num=$(grep -E '^RANDOM_SUBDOMAIN_NUMBER=' "$RANDOM_SUBDOMAIN_STATE" | tail -n1 | cut -d= -f2-)
    zone=$(grep -E '^RANDOM_SUBDOMAIN_ZONE=' "$RANDOM_SUBDOMAIN_STATE" | tail -n1 | cut -d= -f2-)
    env_file=/etc/deristaku/deristaku.env
    if [ -z "$num" ] || [ -z "$zone" ] || [ ! -f "$env_file" ]; then
        return 0
    fi
    web_name="web${num}"
    cli_key=$(grep -E '^DERISTAKU_CLI_KEY=' "$env_file" | tail -n1 | cut -d= -f2-)
    panel_port=$(grep -E '^PORT=' "$env_file" | tail -n1 | cut -d= -f2-)
    [ -n "$panel_port" ] || panel_port=8090
    if [ -z "$cli_key" ]; then
        print_error "Kunci CLI panel tidak ditemukan; buat mapping ${web_name}.${zone} manual di panel."
        return 0
    fi

    for i in $(seq 1 20); do
        code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${panel_port}/api/auth/me" 2>/dev/null || true)
        [ "$code" = "401" ] && break
        sleep 1
    done

    entries=$(curl -fsS --connect-timeout 10 -H "x-deristaku-cli-key: ${cli_key}" \
        "http://127.0.0.1:${panel_port}/api/entries" 2>/dev/null || true)
    if printf '%s' "$entries" | grep -q "\"${web_name}.${zone}\""; then
        print_ok "Mapping ${web_name}.${zone} sudah ada di panel Deristaku."
        return 0
    fi

    resp=$(curl -fsS --connect-timeout 20 -X POST \
        -H "x-deristaku-cli-key: ${cli_key}" -H "Content-Type: application/json" \
        -d "{\"name\":\"${web_name}.${zone}\",\"zone\":\"${zone}\",\"subdomain\":\"${web_name}\",\"port\":${panel_port},\"proxied\":true,\"ttl\":1,\"enabled\":true,\"notes\":\"Mapping Web Deristaku otomatis dari setup subdomain random\"}" \
        "http://127.0.0.1:${panel_port}/api/entries" 2>/dev/null || true)
    if printf '%s' "$resp" | grep -q '"ok":true'; then
        print_ok "Mapping Web Deristaku dibuat: https://${web_name}.${zone} -> port ${panel_port} (kelola di menu Mapping panel)"
    else
        print_error "Mapping ${web_name}.${zone} gagal dibuat otomatis. Buat manual di menu Mapping panel (port ${panel_port})."
    fi
}

# Pasang engine limit IP & kuota (service limit-ip, tanpa cron lama)
function ins_limit(){
    clear
    print_install "Memasang Limit IP & Kuota"
    fetch_file "media/limit-ip" "/usr/local/sbin/limit-ip" >/dev/null 2>&1 || true
    chmod 755 /usr/local/sbin/limit-ip 2>/dev/null || true
    mkdir -p /etc/kyt/limit/ssh/ip /etc/limit /var/lib/limit-ip
    cat >/etc/systemd/system/limit-ip.service <<'EOF'
[Unit]
Description=Limit IP & Kuota autoscript-vip (Xray + SSH)
After=network-online.target xray.service
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/sbin/limit-ip daemon
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
    for old in vmip vlip trip limitvmess limitvless limittrojan limitshadowsocks; do
        systemctl disable --now "$old" >/dev/null 2>&1 || true
        rm -f "/etc/systemd/system/${old}.service"
    done
    rm -f /usr/bin/limit-ip /etc/xray/limit.vmess /etc/xray/limit.vless /etc/xray/limit.trojan /etc/xray/limit.shadowsocks
    rm -f /etc/cron.d/limit_ip /etc/cron.d/limit_ip2 /etc/cron.d/log.xray
    systemctl daemon-reload >/dev/null 2>&1 || true
    systemctl enable limit-ip >/dev/null 2>&1 || true
    systemctl restart limit-ip >/dev/null 2>&1 || true
    print_success "Limit IP & Kuota"
}

# Hapus file source/sisa instalasi yang tidak dipakai lagi di VPS
function cleanup_install(){
    local src
    rm -rf /root/deristaku-src /root/menu /root/media /root/deristaku /root/slowdns /root/gambar
    rm -f /root/setup.sh /root/README.md /root/menu.zip /root/deristaku.zip /root/update.sh
    src="$(readlink -f "${SCRIPT_DIR:-}" 2>/dev/null || true)"
    case "$src" in
        /root/* | /tmp/*)
            if [ -f "$src/setup.sh" ] && [ -d "$src/menu" ]; then
                [ "$src" != "/root" ] && rm -rf -- "$src"
            fi
            ;;
    esac
    rm -rf /tmp/autoxray.* /tmp/deristaku.* 2>/dev/null || true
    print_success "Bersihkan file instalasi"
}

# Fingsi Install Script
function instal(){
clear
    first_setup
    nginx_install
    base_package
    apt-get install "${APT_ARGS[@]}" ruby wondershaper >/dev/null 2>&1 || true
    command -v gem >/dev/null 2>&1 && gem install --no-document lolcat >/dev/null 2>&1 || true
    install_speedtest_ookla
    make_folder_xray
    pasang_domain
    password_default
    pasang_ssl
    install_xray
    ssh
    udp_mini
    ssh_slow
    ins_SSHD
    ins_dropbear
    ins_vnstat
    ins_openvpn
    ins_backup
    ins_swab
    ins_epro
    ins_restart
    menu
    gotop
    profile
    ins_limit
    enable_services
    ins_deristaku
    finalize_random_subdomain
    cleanup_install
    restart_system
}
instal
# Pemeriksaan final: gagal bila komponen inti tidak hidup.
failed_core=0
for svc in xray nginx haproxy ssh dropbear ws openvpn-server@server-tcp openvpn-server@server-udp; do
    if ! systemctl is-active --quiet "$svc"; then
        echo "[ERROR] Service inti $svc tidak aktif." >&2
        journalctl -u "$svc" -n 15 --no-pager >&2 || true
        failed_core=1
    fi
done
if [ "$failed_core" -ne 0 ]; then
    echo "[ERROR] Instalasi belum lengkap, reboot otomatis dibatalkan." >&2
    exit 1
fi
echo ""
history -c
# Jangan menghapus arsip, README, atau script milik pengguna di /root.
rm -f /root/domain
#sudo hostnamectl set-hostname $user
secs_to_human "$(($(date +%s) - ${start}))"
hostnamectl set-hostname "$(cat /etc/xray/domain 2>/dev/null || echo autoscript-vip)" || true
echo -e "${green} Script Successfully Installed"
echo "Ringkasan service setelah instalasi:"
for svc in ssh dropbear nginx haproxy xray ws server cron netfilter-persistent rc-local udp-mini-1 udp-mini-2 udp-mini-3 udp-custom noobzvpns openvpn-server@server-tcp openvpn-server@server-udp; do
    printf "  %-32s : " "$svc"
    systemctl is-active "$svc" 2>/dev/null || true
done
if [ -s /etc/xray/dns ] && [ -s /etc/slowdns/server.pub ]; then
    echo ""
    echo "Informasi SlowDNS:"
    echo "  Nameserver (NS) : $(cat /etc/xray/dns)"
    echo "  Public Key      : $(cat /etc/slowdns/server.pub)"
    echo "  Catatan         : Pastikan port UDP 53 terbuka di Firewall provider VPS."
fi
echo "Periksa layanan tambahan yang berstatus inactive sebelum dipakai."
echo "VPS akan reboot otomatis untuk menerapkan semua service."
sleep 5
reboot
