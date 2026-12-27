# 🚀 SCRIPT AUTO INSTALL SSH & XRAY MULTIPORT

**Base Script by:** Arya Blitar
**Modified by:** Dendi Kusnandi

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
apt update -y && apt install -y wget curl ca-certificates && wget -q https://raw.githubusercontent.com/dendikusnandi/autoscript-vip/main/setup.sh && chmod +x setup.sh && ./setup.sh
```

> ✅ Saat diminta **`Masukan Domain`**, masukkan subdomain Anda (contoh: `sg1.domain.com`), lalu tunggu proses selesai hingga VPS reboot otomatis.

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
- 🐢 **SlowDNS (dnstt)** — Tunnel via DNS (`MTU 512`, server kompatibel payload klien, key tidak berubah saat reinstall)
- 💨 **Speedtest VPS** by Ookla & **Gotop** monitoring resource
- 📊 **Vnstat** — Monitoring bandwidth
- 🚦 **Limit IP, Quota, & Speed** — Kontrol pemakaian user
- 🔄 **Auto Reboot, Auto Delete Expired, & Auto Backup** (Lokal / Google Drive)
- 🧠 **Swap Memory 1GB & BBR** — Optimasi RAM & jaringan
- 🎨 **Custom Menu Color** — 25 tema warna menu utama

---

## 🐢 CATATAN SLOWDNS

- Install/perbaiki: `bash <(curl -fsSL https://raw.githubusercontent.com/dendikusnandi/autoscript-vip/main/slowdns/nameserver)`
- Reinstall mempertahankan `server.key` dan `server.pub`, jadi Public Key klien tidak berubah.
- Pastikan DNS record berikut ada di panel DNS (DNS Only / proxy off):
  - `A` `<domain>` → IP VPS
  - `NS` `dns.<domain>` → `<domain>`
- Cek log server: `journalctl -u server -n 50 --no-pager`
- Server dnstt sudah dipatch agar menerima payload handshake dari klien SlowDNS (lihat `slowdns/dnstt-allow-client-payload.patch`).

## 🧭 PANEL DERISTA MANAGER

Panel web untuk mengelola mapping port ke subdomain (Cloudflare + nginx) dan aplikasi PM2 di VPS.

- Buka dari menu utama opsi **[22] DERISTA PANEL** atau ketik `m-derista` di terminal.
- Opsi menu:
  1. Install / Update Panel Derista (otomatis unduh source ke `/root/derista-src` lalu jalankan `deploy/install.sh`)
  2. Restart Panel
  3. Stop Panel
  4. Status & Info Panel (domain, URL, jumlah mapping, password)
  5. Atur Subdomain / Domain Panel (update nginx + record DNS Cloudflare)
  6. Atur / Ganti Password Admin
  7. Set Token Cloudflare
  8. Lihat Log Panel
  9. Cek IP VPS, Port & PM2
- Perintah Linux langsung (tanpa menu):

```bash
bash /opt/derista/deploy/panel-config.sh status
bash /opt/derista/deploy/panel-config.sh set-domain panel.domainmu.com
bash /opt/derista/deploy/panel-config.sh set-password
bash /opt/derista/deploy/panel-config.sh set-cf-token
bash /opt/derista/deploy/panel-config.sh restart
```

- Data panel tersimpan di `/var/lib/derista/db.json`, konfigurasi di `/etc/derista/derista.env`, service systemd `derista`.
- Di menu panel, pilih folder aplikasi lalu pilih file skrip yang mau dijalankan (mis. `derista.js` vs `bots.js`), dan detail (argumen, port, dependensi) menyesuaikan file terpilih.

---

## 🔑 CATATAN DROPBEAR

- Dropbear yang terpasang adalah **2017.75** (bukan 2022.83). Cek dengan `dropbear -V`.
- Menu `m-system` opsi `7` (FIX DROPBEAR) atau `setup.sh` akan compile dan install Dropbear 2017.75.

---

## 📞 KONTAK & BANTUAN

Jika ada pertanyaan atau butuh bantuan, hubungi saya di:

- 🟢 **WhatsApp:** [083193730628](https://wa.me/6283193730628)

---

## 🙏 PENUTUP & KREDIT

Terima kasih banyak kepada **ARYA BLITAR** atas script dasarnya yang luar biasa sehingga saya bisa melakukan modifikasi ini.

Gunakan script ini dengan bijak. Dilarang keras untuk diperjualbelikan karena script ini didapatkan secara gratis.

> © 2026 Dendi Kusnandi - Autoscript VIP
