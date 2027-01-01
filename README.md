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

_(Contoh subdomain: `sg.own.web.id`)_

| Type   | Name    | Target          | Proxy                  |
| ------ | ------- | --------------- | ---------------------- |
| **A**  | `sg`    | `IP_VPS`        | **DNS Only** (Abu-abu) |
| **NS** | `ns-sg` | `sg.own.web.id` | **DNS Only**           |

> Aturan NS selalu: **`ns-<subdomain>` → `<subdomain>`**. Untuk subdomain bertingkat, misalnya `a.b.own.web.id`, NS-nya menjadi `ns-a.b.own.web.id` → `a.b.own.web.id`.

Ada dua metode subdomain di web lisensi:

- **Subdomain sendiri** — buat record `A` + `NS` di atas sendiri di Cloudflare (DNS Only). Saat setup di VPS tidak perlu memasukkan subdomain lagi; semuanya dibaca dari kode lisensi.
- **Domain admin** (khusus paket **VIP**) — pilih domain yang tersedia di web lisensi, isi subdomain, lalu record `A <subdomain>` → IP VPS dan `NS ns-<subdomain>` → `<subdomain>` dibuat otomatis saat lisensi diaktivasi di VPS.

### 2. Pengaturan SSL/TLS & Network Cloudflare

- **SSL/TLS:** `FULL`
- **SSL/TLS Recommender:** `OFF`
- **gRPC:** `ON`
- **WebSockets:** `ON`
- **Always Use HTTPS:** `OFF`
- **Under Attack Mode:** `OFF`

---

## 📊 DAFTAR SERVICE & PORT LENGKAP

| Nama Service                  | Port / Protokol       |
| ----------------------------- | --------------------- |
| 🔑 OpenSSH                    | 22, 2222, 2223        |
| 🛡️ Dropbear                   | 109, 143              |
| 🌐 SSH WS / Xray WS (HTTP)    | 80, 55, 8880, 2082    |
| 🔐 SSH WSS / Xray WSS (HTTPS) | 443, 8443, 2087, 2096 |
| 🚀 Xray Vless WS              | 80 (NTLS) / 443 (TLS) |
| 🚀 Xray Vmess WS              | 80 (NTLS) / 443 (TLS) |
| 🚀 Xray Trojan WS             | 80 (NTLS) / 443 (TLS) |
| 🚀 Xray Shadowsocks WS        | 80 (NTLS) / 443 (TLS) |
| 🧬 Xray Vless gRPC            | 443, 8443, 2087, 2096 |
| 🧬 Xray Vmess gRPC            | 443, 8443, 2087, 2096 |
| 🧬 Xray Trojan gRPC           | 443, 8443, 2087, 2096 |
| 🧬 Xray Shadowsocks gRPC      | 443, 8443, 2087, 2096 |
| 🌍 OpenVPN TCP / UDP          | 1194 / 2200           |
| 🌍 OpenVPN WS / WSS           | 80 / 443 (`/openvpn`) |
| 🟣 NoobzVPNs TCP / SSL        | 8080 / 7443           |
| 📡 UDP Custom                 | 1-65535 (`36712/UDP`) |
| 🎮 BadVPN / UDP Mini          | 7100, 7200, 7300      |
| 🐢 SlowDNS                    | 53 → 5300 (UDP)       |
| ⚙️ Nginx Panel / OVPN         | 81 (HTTPS)            |

---

## 🛠️ CARA INSTALLASI (BASH SCRIPT)

Login ke VPS Anda sebagai **root** (`sudo -i`), lalu salin dan jalankan:

```bash
apt update -y && apt install -y wget curl ca-certificates openssl && wget -qO install.sh https://raw.githubusercontent.com/dendikusnandi/autoscript-vip/main/install.sh && chmod +x install.sh && ./install.sh
```

Saat menjalankan installer, cukup masukkan **satu kode lisensi** (`DRS-XXXX-XXXX-XXXX`). Subdomain, NS SlowDNS (`ns-<subdomain>`), paket, izin IP, dan masa aktif otomatis diambil dari data lisensi.

- **Update menu di VPS yang sudah terpasang:** lewat menu `[11] UPDATE MENU`, atau unduh `install.sh` terbaru lalu jalankan `./install.sh --update-menu` (kode lisensi diambil dari `/etc/xray/license.env`).
- File script di repo tersimpan terenkripsi di folder `autoscript-vip/` (`autoscript-vip/setup.sh` dan `autoscript-vip/menu/<nama>.sh`); installer mendekripsinya saat dipasang.

---

## 🎟️ PAKET LISENSI & WEB LISENSI

Web lisensi user: **https://user.own.web.id**

### Paket Gratis (tanpa login)

Buka web lisensi, pilih paket **Gratis**, lalu isi:

1. **Nama klien** — hanya huruf kecil dan angka tanpa spasi; otomatis dirapikan (contoh `Dendi Kusnandi` → `dendikusnandi`).
2. **IP VPS** — satu IP hanya untuk satu lisensi dan tidak bisa diubah setelah dibuat.
3. **Subdomain sendiri** — isi subdomain + NS SlowDNS (`ns-<subdomain>`), record `A` + `NS` dibuat sendiri di Cloudflare.

Masa aktif default **7 hari** (nilai dan satuan bisa diatur admin). Kode `DRS-XXXX-XXXX-XXXX` langsung muncul dan bisa dipakai di installer.

### Paket VIP (wajib daftar/login akun)

Daftar akun di web user (langsung aktif setelah daftar), lalu:

1. Pilih paket **VIP** dan isi **Nama klien** serta **IP VPS**.
2. Pilih **masa aktif custom** (menit / jam / hari / minggu / bulan / tahun) atau **Lifetime**.
3. Pilih metode subdomain: **Subdomain sendiri** (isi subdomain + NS `ns-<subdomain>`) atau **Domain admin** (pilih domain yang tersedia).
4. Bayar lewat metode yang tersedia di web (**QRIS, e-wallet, atau transfer bank**), lalu unggah bukti / isi nomor referensi.
5. Setelah pembayaran diverifikasi admin, lisensi langsung aktif (atau diperpanjang).

### Login akun & kelola lisensi

Masuk dengan **nama klien + password** untuk melihat semua lisensi, status paket, sisa masa aktif, mengajukan perpanjangan, mengirim bukti pembayaran, dan mengganti password.

### Izin IP & masa aktif di VPS

- Setiap menu (SSH, VMess, VLESS, Trojan, NS tunnel, dll) memeriksa IP VPS dan masa aktif lisensi.
- Menu utama menampilkan **Nama klien, Paket, Status Script, dan Masa Aktif**.
- Bila lisensi kedaluwarsa, IP tidak sesuai, lisensi dicabut, atau paket VIP belum dibayar: menu diblokir dan menampilkan pesan untuk menghubungi admin / memperpanjang.
- Saat lisensi tidak valid, akun SSH non-pemilik dibuat kedaluwarsa, sesinya diputus, dan layanan `xray`, `ws`, `nginx`, `haproxy`, `dropbear`, `udp-mini-*`, `udp-custom`, `noobzvpns`, serta `openvpn-server@*` dihentikan. Setelah lisensi diperpanjang di web, akun dan layanan dipulihkan otomatis.
- Cek status manual di VPS: `license-check`; pasang/ganti kode lisensi: `license-check --register`.
- Engine **`limit-ip`** (service systemd) aktif untuk limit IP & kuota Xray dan SSH. Nilai `0` atau tanpa file limit = **unlimited**; pelanggaran dicatat di `/root/log-limit.txt` dan tampil di menu Cek Limit.

> Catatan: panel admin pengelola web lisensi bersifat privat dan alamatnya tidak dipublikasikan di repo ini.

---

## 📱 TAMPILAN MENU

<p align="center">
  <img src="https://raw.githubusercontent.com/dendikusnandi/autoscript-vip/main/gambar/menu.jpg" alt="Tampilan Menu" width="100%"/>
</p>

---

## ✨ FITUR UTAMA

- 🌐 **Nginx & HAProxy** — Web server & reverse proxy multiport
- ⚡ **Xray Core** — Vless, Vmess, Trojan, Shadowsocks (WS & gRPC)
- 🔒 **SSL Let's Encrypt** — Sertifikat SSL otomatis
- 🔑 **OpenSSH & Dropbear 2017.75** — Multi port (22, 2222, 2223, 109, 143)
- 🌐 **ePro WebSocket Proxy** — SSH & OpenVPN over WebSocket
- 🌍 **OpenVPN** — TCP, UDP, & WebSocket (`.ovpn` siap unduh di port 81)
- 🟣 **NoobzVPNs** — TCP & SSL
- 📡 **UDP Custom & BadVPN** — Support gaming & call
- 🐢 **SlowDNS (dnstt)** — Tunnel via DNS (router UDP 53 langsung, MTU 512/1232 otomatis, dukung HTTP Custom TXT, key tetap saat reinstall)
- 💨 **Speedtest VPS** by Ookla & **Gotop** monitoring resource
- 📊 **Vnstat** — Monitoring bandwidth
- 🚦 **Limit IP, Quota, & Speed** — Kontrol pemakaian user
- 🔄 **Auto Reboot, Auto Delete Expired, & Auto Backup** (Lokal / Google Drive)
- 🧠 **Swap Memory 1GB & BBR** — Optimasi RAM & jaringan
- 🎨 **Menu Warna Cerah** — satu tema rapi dengan badge warna per bagian
- 🧭 **Menu Utama 21 opsi** — info akun, info lisensi, dan user online (OpenSSH, Dropbear, OpenVPN) tampil di menu utama; opsi `[11] UPDATE MENU` mengunduh semua menu langsung dari GitHub
- 🔐 **Lisensi IP + masa aktif** — semua menu memeriksa izin lisensi; menu diblokir dan koneksi dikunci saat kedaluwarsa, pulih otomatis setelah diperpanjang

---

## 🐢 CATATAN SLOWDNS

- Install/perbaiki: `bash <(curl -fsSL https://raw.githubusercontent.com/dendikusnandi/autoscript-vip/main/slowdns/nameserver)`
- Reinstall mempertahankan `server.key` dan `server.pub`, jadi Public Key klien tidak berubah.
- Pastikan DNS record berikut ada di panel DNS (DNS Only / proxy off):
  - `A` `<domain>` → IP VPS (mis. `sg.own.web.id`)
  - `NS` `ns-<domain>` → `<domain>` (mis. `ns-sg.own.web.id` → `sg.own.web.id`)
- NS SlowDNS dibaca dari `/etc/xray/dns` (ditulis otomatis oleh `setup.sh`). Bila file itu tidak ada, `slowdns/nameserver` memakai default `ns-<domain>`.
- Cek log: `journalctl -u slowdns-router -u server -u server-hi -n 50 --no-pager`
- `slowdns/router.py` bind langsung ke UDP 53 dan memisahkan domain tunnel (tech → 5300/5310, my.id → 5301/5311), lalu memilih instance dnstt-server sesuai ukuran EDNS klien:
  - EDNS < 1232 (mis. HTTP Custom di jaringan operator) → instance **MTU 512**.
  - EDNS ≥ 1232 → instance **MTU 1232** agar lebih cepat.
- Query di **apex domain tunnel** dijawab otoritatif untuk semua tipe: `NS`, `SOA`, `A` (IP publik VPS dari `/etc/slowdns/public-ip`), `AAAA` (bila ada IPv6), `ANY`. Tipe lain dijawab NODATA + SOA; `AXFR`/`IXFR` dijawab REFUSED.
- Menu `[14] SLOWDNS` menampilkan NS utama (`ns-<subdomain>`), domain SlowDNS aktif, status layanan, dan 6 aksi: restart layanan, tes koneksi tunnel, log, tampilkan kunci publik, **perbarui kunci**, dan **cek jawaban DNS apex**.
- **Ganti kunci SlowDNS:** menu `[14]` opsi `5` membuat pasangan `server.key`/`server.pub` baru, memasangnya ke `/etc/slowdns`, me-restart semua unit, lalu memeriksa status. Semua klien wajib memakai kunci publik baru.
- Instance: `server` + `server-hi` (domain tech), `slowdns-myid` + `slowdns-myid-hi` (domain my.id).
- `slowdns/ssh-demux.py` (port 2210) memisahkan koneksi tunnel: byte `0x16` (TLS) ke HAProxy 443 (Dropbear 109), lainnya ke OpenSSH 22.
- HTTP Custom (SlowDNS): DNS Type **TXT**, DNS Server `8.8.8.8` / `1.1.1.1` / IP VPS, SSH Host `127.0.0.1`, Port `22` atau `443` dengan SSL/TLS on.

---

## 🧭 PANEL DERISTAKU MANAGER

Panel web untuk mengelola mapping port ke subdomain (Cloudflare + nginx) dan aplikasi PM2 di VPS.

- Buka dari menu utama opsi **[21] DERISTAKU** atau ketik `m-deristaku` di terminal.
- **Wajib API key Cloudflare dulu**: sebelum token diisi, menu 21 terkunci dan hanya menampilkan `[7] Token Cloudflare`. Isi token → fitur lain terbuka dan token dipakai otomatis saat Install Panel.
- Menu ini khusus **pengaturan panel Deristaku**:
  1. Install / Update Panel (instalasi panel + Web Deristaku)
  2. Restart Panel
  3. Start / Stop Panel
  4. Status Panel (service, domain, URL, token, mapping, password)
  5. Subdomain / Domain Panel: atur subdomain dan bersihkan subdomain lama
  6. Password Admin
  7. Token Cloudflare: info token & daftar domain, ganti/set token, uji koneksi, hapus token
  8. Log Panel (50/150 baris atau ikuti langsung)
  9. Cek IP VPS, Port & Layanan
- Kelola PM2, mapping port, dan mapping subdomain aplikasi dilakukan di **panel web** (upload file/folder, buat folder/file, edit, hapus).
- Urutan awal: **[7] set/token Cloudflare**, lalu **[1] Install / Update Panel**, baru **[5] atur subdomain**.
- Perintah Linux langsung (tanpa menu):

```bash
bash /opt/deristaku/deploy/panel-config.sh status
bash /opt/deristaku/deploy/panel-config.sh check
bash /opt/deristaku/deploy/panel-config.sh logs 50 errors
bash /opt/deristaku/deploy/panel-config.sh cf-token show
bash /opt/deristaku/deploy/panel-config.sh cf-token zones
bash /opt/deristaku/deploy/panel-config.sh cf-token set
bash /opt/deristaku/deploy/panel-config.sh cf-token delete
bash /opt/deristaku/deploy/panel-config.sh set-domain
bash /opt/deristaku/deploy/panel-config.sh cleanup-domain lama.domainmu.com
bash /opt/deristaku/deploy/panel-config.sh set-password
bash /opt/deristaku/deploy/panel-config.sh restart
```

- Data panel tersimpan di `/var/lib/deristaku/db.json`, konfigurasi di `/etc/deristaku/deristaku.env`, service systemd `deristaku`.

---

## 🔐 CATATAN ENKRIPSI SCRIPT (UNTUK PENGELOLA REPO)

- **Sumber plaintext** ada di folder `plain/` (`plain/setup.sh`, `plain/menu/*`) — masuk `.gitignore`, tidak pernah di-commit. Edit script di sini.
- **Kunci rilis** `SCRIPT_KEY` disimpan sebagai Cloudflare Worker secret (folder `lisensi/`), salinan lokal di `plain/.script-key` (mode 600, tidak di-commit).
- **Enkripsi ulang setelah mengubah script:**

  ```bash
  scripts/encrypt-scripts.sh   # baca plain/, tulis autoscript-vip/ + autoscript-vip/manifest.tsv
  git add autoscript-vip && git commit -m "release: enkripsi ulang script"
  ```

  File ciphertext memakai ekstensi `.sh` (`autoscript-vip/setup.sh`, `autoscript-vip/menu/<nama>.sh`); setiap baris `autoscript-vip/manifest.tsv` berisi `target<TAB>file terenkripsi<TAB>sha256`.

- **Rotasi kunci:** buat kunci baru `openssl rand -hex 32`, simpan ke `plain/.script-key`, jalankan `npx wrangler secret put SCRIPT_KEY` (folder `lisensi/`), lalu `scripts/encrypt-scripts.sh` dan push `autoscript-vip/`.

---

## 🔑 CATATAN DROPBEAR & BANNER

- `setup.sh` memasang **Dropbear 2017.75** sebagai default (`media/dropbear-2017.sh` → `media/dropbear-install.sh`). Cek versi dengan `dropbear -V`.
- Ganti versi lewat menu utama `[20] EKSTRAK MENU` → `[7] Dropbear (Pilih Versi)` atau ketik `m-dropbear`. Versi tersedia: 2017.75, 2018.76, 2019.78, 2020.81, 2022.83, 2024.86, 2025.89, 2026.95, plus opsi ketik versi lain. Menu juga punya opsi `c` untuk bersihkan file lama.
- Banner login terpisah:
  - SSH → `/etc/issue.net` (sumber `media/issue.net`)
  - Dropbear → `/etc/issue.net.dropbear` (sumber `media/issue.net-dropbear`)
- Ubah/pasang ulang banner lewat menu utama `[17] CHANGE BANNER` (`m-banner`): edit banner SSH, edit banner Dropbear, preview, pasang ulang banner bawaan, atau restart SSH & Dropbear.
- Footer menu memakai kontak brand yang sama dari `menu/ui`: `AUTOSCRIPT-VIP · Dendi Kusnandi · WA 083193730628`.

---

## 📞 KONTAK & BANTUAN

- 🟢 **WhatsApp:** [083193730628](https://wa.me/6283193730628)
- 🐙 **GitHub:** [dendikusnandi/autoscript-vip](https://github.com/dendikusnandi/autoscript-vip)

---

## 🙏 PENUTUP

Gunakan script ini dengan bijak. Dilarang keras untuk diperjualbelikan karena script ini didapatkan secara gratis.

> © 2026 Dendi Kusnandi - Autoscript VIP
