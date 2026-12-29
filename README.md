# 🚀 SCRIPT AUTO INSTALL SSH & XRAY MULTIPORT

**Author:** Dendi Kusnandi

---

## 📢 PERHATIAN
Mohon baca sampai selesai sebelum melakukan instalasi!

---

## 💻 OS SUPPORT & SPESIFIKASI

<p align="center">
  <img src="https://assets.ubuntu.com/v1/29985a98-ubuntu-logo32.png" alt="Ubuntu Logo" width="180"/>
  <br/>
  <img src="https://img.shields.io/badge/Ubuntu-22.04%20LTS-E95420?style=for-the-badge&logo=ubuntu&logoColor=white"/>
  <img src="https://img.shields.io/badge/Ubuntu-24.04%20LTS-E95420?style=for-the-badge&logo=ubuntu&logoColor=white"/>
</p>

⚡ **CPU:** Minimal 1 Core
🧠 **RAM:** Minimal 1GB
🌐 **Domain:** Wajib Pointing ke IP VPS

---

## 🌐 SETTING DOMAIN & SLOWDNS DI CLOUDFLARE

### 1. Tambahkan DNS Record (Menu DNS → Records)
*(Contoh: `sg1.domain.com`)*

| Type | Name | Target | Proxy |
|------|------|--------|-------|
| **A** | `sg1` | `IP_VPS` | **DNS Only** (Abu-abu) |
| **NS** | `dns.sg1` | `sg1.domain.com` | **DNS Only** (SlowDNS) |

### 2. Pengaturan SSL/TLS & Network Cloudflare
- **SSL/TLS:** `FULL`
- **SSL/TLS Recommender:** `OFF`
- **gRPC:** `ON`
- **WebSockets:** `ON`
- **Always Use HTTPS:** `OFF`
- **Under Attack Mode:** `OFF`

---

## 📊 DAFTAR SERVICE & PORT LENGKAP

| Nama Service                  | Port / Protokol          |
|-------------------------------|--------------------------|
| 🔑 OpenSSH                    | 22, 2222, 2223           |
| 🛡️ Dropbear                  | 109, 143                 |
| 🌐 SSH WS / Xray WS (HTTP)    | 80, 55, 8880, 2082       |
| 🔐 SSH WSS / Xray WSS (HTTPS) | 443, 8443, 2087, 2096    |
| 🚀 Xray Vless WS              | 80 (NTLS) / 443 (TLS)    |
| 🚀 Xray Vmess WS              | 80 (NTLS) / 443 (TLS)    |
| 🚀 Xray Trojan WS             | 80 (NTLS) / 443 (TLS)    |
| 🚀 Xray Shadowsocks WS        | 80 (NTLS) / 443 (TLS)    |
| 🧬 Xray Vless gRPC            | 443, 8443, 2087, 2096    |
| 🧬 Xray Vmess gRPC            | 443, 8443, 2087, 2096    |
| 🧬 Xray Trojan gRPC           | 443, 8443, 2087, 2096    |
| 🧬 Xray Shadowsocks gRPC      | 443, 8443, 2087, 2096    |
| 🌍 OpenVPN TCP / UDP          | 1194 / 2200              |
| 🌍 OpenVPN WS / WSS           | 80 / 443 (`/openvpn`)    |
| 🟣 NoobzVPNs TCP / SSL        | 8080 / 7443              |
| 📡 UDP Custom                 | 1-65535 (`36712/UDP`)    |
| 🎮 BadVPN / UDP Mini          | 7100, 7200, 7300         |
| 🐢 SlowDNS                    | 53 → 5300 (UDP)          |
| ⚙️ Nginx Panel / OVPN         | 81 (HTTPS)               |

---

## 🛠️ CARA INSTALLASI (BASH SCRIPT)

Login ke VPS Anda sebagai **root** (`sudo -i`), lalu salin dan jalankan kode berikut:

```bash
apt update -y && apt install -y wget curl ca-certificates && wget -qO setup.sh https://raw.githubusercontent.com/dendikusnandi/autoscript-vip/main/setup.sh && chmod +x setup.sh && ./setup.sh
```

> ✅ Di awal, pilih jenis subdomain lalu tunggu proses selesai hingga VPS reboot otomatis. Semua proses install berjalan di belakang; tampilan hanya menampilkan nama langkah + timer:
> - **`[1] Masukkan subdomain sendiri`** — ketik domain/subdomain yang sudah mengarah ke VPS (contoh: `sg1.domain.com`), sama seperti sebelumnya (pointing DNS manual).
> - **`[2] Subdomain random`** — tanpa input apa pun (token Cloudflare sudah ditangani server), otomatis membuat `free-XXXXX.dendikusnandi.my.id` (A abu-abu/DNS only, TTL 5 menit) dan `dns.free-XXXXX.dendikusnandi.my.id` (SlowDNS). Tidak membuat Web Deristaku.
> ✅ Panel **Deristaku** & **Web Deristaku** tidak dipasang otomatis oleh `setup.sh`. Pasang lewat menu **[21] DERISTAKU** → `[1] Install / Update Panel` (panel di port `8090`, nginx `2052/2053`). Menu 21 terkunci sampai API key Cloudflare diisi lewat `[7] Token Cloudflare` — setelah itu semua fitur menu terbuka.
> ✅ Setelah instalasi selesai, file sisa pemasangan (`setup.sh`, source panel/skrip sementara) otomatis dihapus dari `/root` supaya VPS tetap bersih.
> ✅ Engine **`limit-ip`** (service systemd) otomatis aktif untuk limit IP & kuota Xray dan SSH. Nilai `0` atau tanpa file limit = **unlimited**, pelanggaran dicatat di `/root/log-limit.txt` dan tampil di menu Cek Limit.

---

## 📱 TAMPILAN MENU

<p align="center">
  <img src="https://raw.githubusercontent.com/dendikusnandi/autoscript-vip/main/gambar/menu.jpg" alt="Tampilan Menu" width="100%"/>
</p>

---

## ✨ FITUR UTAMA

- 🌐 **Nginx & HAProxy** — Web server & reverse proxy multiport
- ⚡ **Xray Core** — Vless, Vmess, Trojan, Shadowsocks (WS & gRPC)
- 🔒 **SSL Let's Encrypt** — Sertifikat SSL otomatis (ECDSA P-384, TLS 1.2–1.3)
- 🔑 **OpenSSH & Dropbear 2017.75** — Multi port (22, 2222, 2223, 109, 143)
- 🌐 **ePro WebSocket Proxy** — SSH & OpenVPN over WebSocket
- 🌍 **OpenVPN** — TCP, UDP, & WebSocket (`.ovpn` siap unduh di port 81)
- 🟣 **NoobzVPNs** — TCP & SSL
- 📡 **UDP Custom & BadVPN** — Support gaming & call
- 🐢 **SlowDNS (dnstt)** — Tunnel via DNS (router UDP 53 langsung, tier MTU 512/1232 otomatis sesuai EDNS klien, dukung HTTP Custom TXT, key tidak berubah saat reinstall)
- 💨 **Speedtest VPS** by Ookla & **Gotop** monitoring resource
- 📊 **Vnstat** — Monitoring bandwidth
- 🚦 **Limit IP, Quota, & Speed** — Kontrol pemakaian user
- 🔄 **Auto Reboot, Auto Delete Expired, & Auto Backup** (Lokal / Google Drive)
- 🧠 **Swap Memory 1GB & BBR** — Optimasi RAM & jaringan
- 🎨 **Menu Warna Cerah** — satu tema tetap yang rapi & berwarna (latar terang, teks jelas, badge warna berganti tiap bagian); menu warna terpisah sudah dihapus karena warna tidak diubah dari menu
- 🧭 **Menu Utama 21 opsi** — info akun & **user online** (OpenSSH, Dropbear, OpenVPN) tampil di menu utama, opsi `[11] UPDATE MENU` mengunduh semua menu langsung dari URL GitHub
- 🛡️ **Limit IP & Kuota aktif** — `limit-ip` (service systemd) menegakkan limit IP/multi-login dan kuota untuk Xray (vmess/vless/trojan/shadowsocks) dan SSH; `0` = unlimited, pelanggaran tampil di `/root/log-limit.txt` dan menu Cek Limit

---

## 🐢 CATATAN SLOWDNS

- Install/perbaiki: `bash <(curl -fsSL https://raw.githubusercontent.com/dendikusnandi/autoscript-vip/main/slowdns/nameserver)`
- Reinstall mempertahankan `server.key` dan `server.pub`, jadi Public Key klien tidak berubah.
- Pastikan DNS record berikut ada di panel DNS (DNS Only / proxy off):
  - `A` `<domain>` → IP VPS
  - `NS` `dns.<domain>` → `<domain>`
- Mode subdomain random `[2]` membuat `A free-XXXXX.dendikusnandi.my.id` (abu-abu, TTL 300) + `NS dns.free-XXXXX.dendikusnandi.my.id` → `free-XXXXX.dendikusnandi.my.id`. Semua NS random itu langsung dilayani router: instance `dnstt-server` khusus domain tersebut dijalankan otomatis saat pertama dipakai (port loopback 5400-5431, idle 10 menit lalu dihentikan). Tidak perlu edit router atau restart service.
- Cek log: `journalctl -u slowdns-router -u server -u server-hi -n 50 --no-pager`
- `slowdns/router.py` bind langsung ke UDP 53 (tanpa NAT REDIRECT, hemat conntrack), memisahkan domain tunnel (tech → 5300/5310, my.id → 5301/5311), menjawab NS/SOA apex (termasuk apex `dns.free-XXXXX`), lalu memilih instance dnstt-server sesuai ukuran EDNS klien:
  - EDNS < 1232 (mis. HTTP Custom di jaringan operator) → instance **MTU 512** agar respons tidak melebihi batas resolver 512 byte.
  - EDNS ≥ 1232 → instance **MTU 1232** agar lebih cepat.
- Menu `[14] SLOWDNS` menampilkan NS utama, NS random (bila ada), jumlah domain random aktif, dan tes koneksi termasuk domain random.
- `slowdns/nameserver` menulis `/etc/sysctl.d/99-slowdns.conf` (conntrack 131072, timeout UDP pendek) dan aturan raw NOTRACK untuk trafik loopback router ↔ dnstt-server (rentang 5300-5599).
- Instance: `server` + `server-hi` (domain tech), `slowdns-myid` + `slowdns-myid-hi` (domain my.id).
- `slowdns/ssh-demux.py` (port 2210) memisahkan koneksi tunnel: byte `0x16` (TLS) ke HAProxy 443 (Dropbear 109), lainnya ke OpenSSH 22.
- HTTP Custom (SlowDNS): DNS Type **TXT**, DNS Server `8.8.8.8` / `1.1.1.1` / IP VPS, SSH Host `127.0.0.1`, Port `22` atau `443` dengan SSL/TLS on.

## 🧭 PANEL DERISTAKU MANAGER

Panel web untuk mengelola mapping port ke subdomain (Cloudflare + nginx) dan aplikasi PM2 di VPS.

- Buka dari menu utama opsi **[21] DERISTAKU** atau ketik `m-deristaku` di terminal.
- **Wajib API key Cloudflare dulu**: sebelum token diisi, menu 21 terkunci dan hanya menampilkan `[7] Token Cloudflare`. Isi token (disimpan di `/etc/deristaku/cf-token`, izin 600) → fitur lain terbuka dan token dipakai otomatis saat Install Panel (DNS panel dibuat otomatis).
- Menu ini khusus **pengaturan panel Deristaku**:
  1. Install / Update Panel (instalasi panel + Web Deristaku; PM2, mapping port, dan subdomain aplikasi dikelola di panel web)
  2. Restart Panel
  3. Start / Stop Panel
  4. Status Panel (service, domain, URL, token, mapping, password)
  5. Subdomain / Domain Panel: atur subdomain (pilih domain dari Cloudflare lalu ketik subdomain) dan bersihkan subdomain lama (hapus DNS Cloudflare + nginx)
  6. Password Admin
  7. Token Cloudflare: info token & daftar domain, tampilkan token lengkap, ganti/set token, uji koneksi, hapus token
  8. Log Panel (50/150 baris, hanya error/warning, atau ikuti langsung)
  9. Cek IP VPS, Port & Layanan
- Kelola PM2, mapping port, dan mapping subdomain aplikasi dilakukan di **panel web**. Di bagian PM2 bisa upload file/folder dari perangkat, membuat folder/file baru, edit, dan hapus langsung dari web.
- Urutan awal: **[7] set/token Cloudflare dulu**, lalu **[1] Install / Update Panel**, baru **[5] atur subdomain**. Saat subdomain diganti, record DNS dan konfigurasi nginx untuk subdomain lama otomatis dihapus (backup nginx lama disimpan di `/root/deristaku-backup`).
- Perintah Linux langsung (tanpa menu):

```bash
bash /opt/deristaku/deploy/panel-config.sh status
bash /opt/deristaku/deploy/panel-config.sh check
bash /opt/deristaku/deploy/panel-config.sh logs 50 errors
bash /opt/deristaku/deploy/panel-config.sh cf-token show
bash /opt/deristaku/deploy/panel-config.sh cf-token zones
bash /opt/deristaku/deploy/panel-config.sh cf-token set
bash /opt/deristaku/deploy/panel-config.sh cf-token reveal
bash /opt/deristaku/deploy/panel-config.sh cf-token delete
bash /opt/deristaku/deploy/panel-config.sh set-domain --dry-run
bash /opt/deristaku/deploy/panel-config.sh set-domain
bash /opt/deristaku/deploy/panel-config.sh cleanup-domain lama.domainmo.com
bash /opt/deristaku/deploy/panel-config.sh set-password
bash /opt/deristaku/deploy/panel-config.sh restart
```

- Data panel tersimpan di `/var/lib/deristaku/db.json`, konfigurasi di `/etc/deristaku/deristaku.env`, service systemd `deristaku`.
- Di menu panel web, pilih folder aplikasi lalu pilih file skrip yang mau dijalankan (mis. `deristaku.js` vs `bots.js`), dan detail (argumen, port, dependensi) menyesuaikan file terpilih.

---

## 🔑 CATATAN DROPBEAR

- Dropbear yang terpasang adalah **2017.75** (bukan 2022.83). Cek dengan `dropbear -V`.
- Menu `m-system` opsi `7` (FIX DROPBEAR) atau `setup.sh` akan compile dan install Dropbear 2017.75.

---

## 📞 KONTAK & BANTUAN

Jika ada pertanyaan atau butuh bantuan, hubungi saya di:

- 🟢 **WhatsApp:** [083193730628](https://wa.me/6283193730628)

---

## 🙏 PENUTUP

Gunakan script ini dengan bijak. Dilarang keras untuk diperjualbelikan karena script ini didapatkan secara gratis.

> © 2026 Dendi Kusnandi - Autoscript VIP
