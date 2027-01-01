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
> Ada dua metode subdomain yang dipilih di web lisensi:
>
> - **Subdomain sendiri** — Anda membuat record `A` + `NS` di atas sendiri di Cloudflare (DNS Only). Setup tidak perlu memasukkan subdomain lagi; semuanya dibaca dari kode lisensi.
> - **Domain admin** (khusus paket **VIP**) — pilih domain yang tersedia di web lisensi, isi subdomain, lalu server lisensi otomatis membuat record `A <subdomain>` → IP VPS dan `NS ns-<subdomain>` → `<subdomain>` di Cloudflare cPanel admin saat kode diaktivasi di `setup.sh`.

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

Login ke VPS Anda sebagai **root** (`sudo -i`), lalu salin dan jalankan kode berikut:

```bash
apt update -y && apt install -y wget curl ca-certificates openssl && wget -qO install.sh https://raw.githubusercontent.com/dendikusnandi/autoscript-vip/main/install.sh && chmod +x install.sh && ./install.sh
```

> 🔐 **Script di GitHub terenkripsi (AES-256-CBC)** — file asli `setup.sh` dan seluruh `menu/*` tidak ada lagi di repo; yang tersimpan hanya ciphertext berekstensi `.sh`: `enc/setup.sh` dan `enc/menu/<nama>.sh`, beserta `enc/manifest.tsv` (target, file terenkripsi, SHA-256). Isi file `.sh` di `enc/` tetap terenkripsi penuh — hanya `install.sh`, `README.md`, `media/`, dan `slowdns/` yang bisa dibaca biasa:
>
> 1. Anda cukup paste **satu kode lisensi** (`DRS-XXXX-XXXX-XXXX`) — `install.sh` tidak menanyakan subdomain/NS lagi.
> 2. `install.sh` meminta **token dekripsi sekali pakai** ke [https://user.own.web.id](https://user.own.web.id) (`POST /api/setup/unlock/issue`). Token hanya berlaku **30 menit**, terikat ke **IP VPS** sumber request, dan hanya diberikan bila lisensi valid (IP cocok, belum kedaluwarsa, VIP sudah dibayar, tidak dicabut).
> 3. `install.sh` menukar token itu dengan kunci rilis yang dibungkus token (`POST /api/setup/unlock/key`), lalu langsung memakainya untuk mendekripsi semua script **di RAM** (`/dev/shm`) — kunci tidak pernah ditampilkan, tidak ditulis ke repo, dan tidak disimpan di disk. Folder dekripsi dihapus otomatis saat `install.sh` selesai.
> 4. Script yang diunduh diverifikasi checksum SHA-256 dari manifest; ciphertext yang diubah atau unduhan rusak langsung ditolak.
>
> 🔄 **Update menu di VPS yang sudah terpasang:** lewat menu `[Update Menu]`, atau unduh `install.sh` baru lalu jalankan `./install.sh --update-menu` (kode lisensi diambil otomatis dari `/etc/xray/license.env`; kunci dekripsi tetap sekali pakai 30 menit).
>
> ✅ Di awal, `install.sh` **hanya meminta kode lisensi** (format `DRS-XXXX-XXXX-XXXX`) — kode yang sama diteruskan ke `setup.sh`, jadi tidak perlu mengetik subdomain atau kode dua kali. Subdomain, NS (`ns-<subdomain>`), paket, izin IP, dan masa aktif diambil dari data lisensi:
>
> - **Paket Gratis (tanpa login)** — buka [https://user.own.web.id](https://user.own.web.id), pilih paket **Gratis**, isi **Nama klien** (hanya huruf kecil + angka, tanpa spasi; otomatis dirapikan, contoh `Dendi Kusnandi` → `dendikusnandi`), **IP VPS**, dan **subdomain sendiri** (record `A` + `NS` di Cloudflare dibuat sendiri). Masa aktif default **7 hari** (admin bisa mengubah nilai + satuan, atau menonaktifkan paket gratis). Kode `DRS-XXXX-XXXX-XXXX` langsung bisa dipakai di `setup.sh`; satu IP = satu lisensi.
> - **Paket VIP (wajib daftar/login akun)** — daftar akun di web user (langsung aktif setelah daftar), pilih paket **VIP**, masa aktif **custom** (menit / jam / hari / minggu / bulan / tahun) atau **Lifetime**, lalu pilih metode subdomain: **Subdomain sendiri** (isi subdomain + NS `ns-<subdomain>`) atau **Domain admin** (pilih domain yang disediakan, record DNS dibuat otomatis saat aktivasi). Setelah lisensi dibuat, lakukan **pembayaran** lewat metode yang tersedia (QRIS, e-wallet, atau transfer bank yang diatur admin), unggah bukti/nomor referensi, lalu admin memverifikasi — setelah lunas, lisensi langsung aktif (atau diperpanjang).
> - **Login akun & kelola lisensi** — masuk dengan **nama klien + password** untuk melihat semua lisensi, status paket, sisa masa aktif, mengajukan perpanjangan, mengirim bukti pembayaran, dan mengganti password.
> - **Izin IP + masa aktif di semua menu** — setiap menu (SSH, VMess, VLESS, Trojan, NS tunnel, dll) memeriksa IP VPS dan masa aktif lewat `POST /api/setup/check`. Menu utama menampilkan **Nama klien, Paket, Status Script, dan Masa Aktif**. Bila kedaluwarsa, IP tidak sesuai, lisensi dicabut, atau paket VIP belum dibayar, menu diblokir dan menampilkan pesan untuk menghubungi admin / memperpanjang.
> - **Koneksi diputus saat kedaluwarsa** — begitu lisensi tidak valid, semua akun SSH non-pemilik (`/bin/false`) dibuat kedaluwarsa (`chage -E 0`) dan sesinya diputus, serta layanan `xray`, `ws`, `nginx`, `haproxy`, `dropbear`, `udp-mini-*`, `udp-custom`, `noobzvpns`, dan `openvpn-server@*` dihentikan. Cron `/etc/cron.d/autoscript-license` menjalankan `license-check --enforce` tiap menit; setelah lisensi diperpanjang di web, akun dan layanan dipulihkan otomatis. Status manual: `license-check`; pasang/ganti kode di VPS yang sudah terpasang: `license-check --register`.
> - **Web Lisensi User:** [https://user.own.web.id](https://user.own.web.id) — paket gratis tanpa login, daftar/login akun, buat & kelola lisensi VIP, info metode pembayaran (QRIS / e-wallet / bank), cek status lisensi dengan IP VPS, cek status DNS, dan FAQ. Web admin privat ada di [https://admins.own.web.id](https://admins.own.web.id) — full akses: lisensi (paket, metode subdomain, masa aktif, nominal bayar), verifikasi pembayaran & setujui perpanjangan, **akun user** (buat/edit/suspend/hapus), **metode pembayaran** (QRIS/e-wallet/bank, upload gambar QRIS, aktif/nonaktif), **setelan paket gratis** (masa aktif default, aktif/nonaktif) dan **harga VIP**, domain, pengaturan situs, ganti password, log aktivitas, export CSV. Kedua web berjalan di **Cloudflare Workers + D1** (tanpa server VPS).
>   ✅ Panel **Deristaku** & **Web Deristaku** tidak dipasang otomatis oleh `setup.sh`. Pasang lewat menu **[21] DERISTAKU** → `[1] Install / Update Panel` (panel di port `8090`, nginx `2052/2053`). Menu 21 terkunci sampai API key Cloudflare diisi lewat `[7] Token Cloudflare` — setelah itu semua fitur menu terbuka.
>   ✅ Setelah instalasi selesai, file sisa pemasangan (`setup.sh` di `/root`, source panel/skrip sementara, dan folder dekripsi di `/dev/shm`/`/tmp`) otomatis dihapus supaya VPS tetap bersih. Script yang sudah terpasang di `/usr/local/sbin` dan `/opt/autoxray/menu` tetap ada di VPS (itu yang dijalankan menu) — yang dilindungi enkripsi adalah repo GitHub dan orang yang tidak punya kode lisensi.
>   ✅ Engine **`limit-ip`** (service systemd) otomatis aktif untuk limit IP & kuota Xray dan SSH. Nilai `0` atau tanpa file limit = **unlimited**, pelanggaran dicatat di `/root/log-limit.txt` dan tampil di menu Cek Limit.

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
- 🔐 **Lisensi IP + masa aktif** — `setup.sh` cukup memasukkan kode lisensi; semua menu memeriksa IP VPS dan masa aktif (gratis default 7 hari, custom/Lifetime untuk VIP) lewat `menu/license-check`, memblokir menu dan memutus akun SSH + layanan Xray saat kedaluwarsa, lalu memulihkannya otomatis setelah diperpanjang; menu utama menampilkan nama klien, paket, status, dan masa aktif

---

## 🐢 CATATAN SLOWDNS

- Install/perbaiki: `bash <(curl -fsSL https://raw.githubusercontent.com/dendikusnandi/autoscript-vip/main/slowdns/nameserver)`
- Reinstall mempertahankan `server.key` dan `server.pub`, jadi Public Key klien tidak berubah.
- Pastikan DNS record berikut ada di panel DNS (DNS Only / proxy off):
  - `A` `<domain>` → IP VPS (mis. `sg.own.web.id`)
  - `NS` `ns-<domain>` → `<domain>` (mis. `ns-sg.own.web.id` → `sg.own.web.id`)
- NS SlowDNS dibaca dari `/etc/xray/dns` (ditulis otomatis oleh `setup.sh`). Bila file itu tidak ada, `slowdns/nameserver` memakai default `ns-<domain>`.
- Lisensi dengan metode **Domain admin** (VIP): saat kode diaktivasi di `setup.sh`, record `A <subdomain>` dan `NS ns-<subdomain>` langsung dibuat otomatis di Cloudflare lewat web lisensi [https://user.own.web.id](https://user.own.web.id) (Cloudflare Workers + D1, tanpa VPS). Lisensi dengan metode **Subdomain sendiri**: record `A` + `NS` di atas dibuat manual di Cloudflare (DNS Only).
- Cek log: `journalctl -u slowdns-router -u server -u server-hi -n 50 --no-pager`
- `slowdns/router.py` bind langsung ke UDP 53 (tanpa NAT REDIRECT, hemat conntrack), memisahkan domain tunnel (tech → 5300/5310, my.id → 5301/5311), lalu memilih instance dnstt-server sesuai ukuran EDNS klien:
  - EDNS < 1232 (mis. HTTP Custom di jaringan operator) → instance **MTU 512** agar respons tidak melebihi batas resolver 512 byte.
  - EDNS ≥ 1232 → instance **MTU 1232** agar lebih cepat.
- Query di **apex domain tunnel** dijawab otoritatif (AA=1, NOERROR) untuk **semua tipe**: `NS`, `SOA`, `A` (IP publik VPS dari `/etc/slowdns/public-ip` / env `SLOWDNS_PUBLIC_IP`, fallback rute lokal), `AAAA` (bila ada IPv6 di `/etc/slowdns/public-ipv6`), `ANY` (NS + SOA + A + AAAA). Tipe lain seperti `TXT`, `CAA`, `MX`, `SRV`, `CNAME`, `HTTPS`/`SVCB` dijawab **NODATA + SOA otoritatif**; `AXFR`/`IXFR` dijawab **REFUSED**.
- Menu `[14] SLOWDNS` menampilkan NS utama (`ns-<subdomain>`), domain SlowDNS aktif, status layanan, dan memiliki 6 aksi: restart layanan, tes koneksi tunnel, log, tampilkan kunci publik, **perbarui kunci**, dan **cek jawaban DNS apex (semua tipe)**.
- **Ganti kunci SlowDNS:** menu `[14]` opsi `5` membuat pasangan `server.key`/`server.pub` baru di folder sementara (kunci lama tidak berubah bila gagal), memasangnya ke `/etc/slowdns`, me-restart semua unit (`server`, `server-hi`, `slowdns-myid`, `slowdns-myid-hi`, `slowdns-ssh-demux`, `slowdns-router`), lalu memeriksa status aktif. Semua klien wajib memakai kunci publik baru.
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

## 🔐 CATATAN ENKRIPSI SCRIPT (UNTUK PENGELOLA REPO)

- **Sumber plaintext** ada di folder `plain/` (`plain/setup.sh`, `plain/menu/*`) — folder ini masuk `.gitignore` dan **tidak pernah di-commit**. Edit script di sini.
- **Kunci rilis** `SCRIPT_KEY` (64 karakter hex = 32 byte acak) hanya disimpan sebagai **Cloudflare Worker secret** (`npx wrangler secret put SCRIPT_KEY` di folder `lisensi/`). Salinan lokal untuk enkripsi ulang ada di `plain/.script-key` (mode 600, tidak di-commit; simpan juga di Vault sebagai `SCRIPT_KEY`). Kunci ini tidak diturunkan dari kode lisensi dan tidak pernah dikirim ke klien dalam bentuk terbuka — Worker hanya mengirimnya dalam bentuk terbalut token sekali pakai milik VPS berlisensi.
- **Enkripsi ulang setelah mengubah script:**
  ```bash
  scripts/encrypt-scripts.sh            # baca plain/ dan tulis ulang enc/ + enc/manifest.tsv
  git add enc && git commit -m "release: enkripsi ulang script"
  ```
  Script dienkripsi per file dengan `openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -pass env:SCRIPT_KEY`, IV acak per file. Nama file ciphertext memakai ekstensi `.sh` (`enc/setup.sh`, `enc/menu/<nama>.sh`) supaya seragam dengan script aslinya, tetapi isinya ciphertext biner; setiap baris `enc/manifest.tsv` berisi `target<TAB>file terenkripsi<TAB>sha256`.
- **Rotasi kunci** (bila kunci bocor/hilang): buat kunci baru `openssl rand -hex 32`, simpan ke `plain/.script-key`, jalankan `npx wrangler secret put SCRIPT_KEY` (dari folder `lisensi/`, tempel kunci baru), lalu `scripts/encrypt-scripts.sh` dan push `enc/`. Token lama otomatis tidak bisa membuka file baru.
- **Endpoint Worker** (`lisensi/src/server/app.ts`, tabel D1 `unlock_tokens` di `lisensi/migrations/0004_unlock_tokens.sql`):
  - `POST /api/setup/unlock/issue` `{ code }` → `{ token, expiresAt, ttlSeconds: 1800 }`. Rate limit 10 permintaan / 10 menit / IP. Validasi memakai `checkLicenseUsable()` yang sama dengan aktivasi (IP = `clientIp(request)`, tidak pernah dari body).
  - `POST /api/setup/unlock/key` `{ token }` → `{ wrappedKey }` = base64(IV 16 byte ‖ AES-256-CBC(token, SCRIPT_KEY 32 byte)). Klaim token atomik (`UPDATE ... WHERE used_at IS NULL AND expires_at > ?`), jadi hanya satu pembukaan yang berhasil; token yang sudah dipakai/kedaluwarsa dapat 410.
- **Batas yang disengaja:** pelanggan yang punya root di VPS-nya tetap bisa membaca script yang sudah terpasang (memang harus ada di disk untuk dijalankan). Enkripsi melindungi isi repo GitHub dan mencegah orang tanpa lisensi valid memasang/mengunduh script. Riwayat git sebelum commit enkripsi masih berisi plaintext lama — perlu tulis ulang history + force push bila ingin membersihkannya juga.

---

## 🔑 CATATAN DROPBEAR & BANNER

- `setup.sh` tetap memasang **Dropbear 2017.75** sebagai default (`media/dropbear-2017.sh` → `media/dropbear-install.sh`). Cek versi dengan `dropbear -V`.
- Ganti versi lewat menu utama `[20] EKSTRAK MENU` → `[7] Dropbear (Pilih Versi)` atau ketik `m-dropbear`. Versi tersedia: 2017.75, 2018.76, 2019.78, 2020.81, 2022.83, 2024.86, 2025.89, 2026.95, plus opsi ketik versi lain. Installer build dari source (mirror resmi `matt.ucc.asn.au`, fallback arsip GitHub), menahan paket `dropbear` apt agar tidak tertimpa update, me-restart layanan, lalu menghapus sisa file build/arsip/log lama (`/tmp`, `/var/tmp`, `/root`, `/usr/local/src`, `/opt`). Menu juga punya opsi `c` untuk bersihkan file lama saja.
- Banner login terpisah dan rapi:
  - SSH → `/etc/issue.net` (sumber `media/issue.net`)
  - Dropbear → `/etc/issue.net.dropbear` (sumber `media/issue.net-dropbear`, dipakai lewat `DROPBEAR_BANNER` dan argumen `-b` di `/etc/default/dropbear`)
- Ubah/pasang ulang banner lewat menu utama `[17] CHANGE BANNER` (`m-banner`): edit banner SSH, edit banner Dropbear, preview, pasang ulang banner bawaan, atau restart SSH & Dropbear.
- Semua footer menu memakai kontak brand yang sama dari `menu/ui` (`UI_BRAND_FOOTER`): `AUTOSCRIPT-VIP · Dendi Kusnandi · WA 083193730628`.

---

## 📞 KONTAK & BANTUAN

Jika ada pertanyaan atau butuh bantuan, hubungi saya di:

- 🟢 **WhatsApp:** [083193730628](https://wa.me/6283193730628)
- 🐙 **GitHub:** [dendikusnandi/autoscript-vip](https://github.com/dendikusnandi/autoscript-vip)

---

## 🙏 PENUTUP

Gunakan script ini dengan bijak. Dilarang keras untuk diperjualbelikan karena script ini didapatkan secara gratis.

> © 2026 Dendi Kusnandi - Autoscript VIP
