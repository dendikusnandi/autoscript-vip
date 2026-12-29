# Deristaku — Port & Cloudflare Manager

Panel web untuk VPS: kelola mapping **subdomain → port** (misalnya bot Telegram di port 3000), membuat/menghapus **record DNS A di Cloudflare**, dan mengatur **reverse proxy nginx** secara otomatis. Semua pengaturan panel (subdomain, token Cloudflare, password, service, log) juga bisa dikelola dari terminal Linux lewat `deploy/panel-config.sh` / menu **Deristaku** di `autoscript-vip`.

## Fitur

- Login admin dengan password (sesi cookie HttpOnly, rate-limit percobaan login).
- CRUD mapping: nama, domain (dropdown zona dari API token Cloudflare), subdomain, port, proxy Cloudflare, aktif/nonaktif, catatan.
- Mode proxy (awan oranye): pointing otomatis penuh, TTL Auto. Mode DNS only (awan abu-abu): TTL manual seperti Cloudflare.
- Sinkron DNS otomatis ke Cloudflare (record A ke IP VPS) saat mapping dibuat/diubah/dihapus.
- Generator konfigurasi nginx di `/etc/nginx/sites-available/deristaku-manager.conf` (atau `/etc/nginx/deristaku.d/` pada nginx kustom) + `nginx -t` + reload, dengan rollback bila gagal.
- Halaman **PM2 Apps**: CRUD aplikasi (nama, folder, skrip/command, interpreter Node/Python/Bun/tsx/Bash/none, argumen, env, instance, batas memori, cron restart, watch), Start/Stop/Restart/Flush, log stdout/stderr (auto-refresh), dan **Auto-Start setelah reboot** (`pm2 startup systemd` + `pm2 save`).
- Pemilih folder server (browse folder + shortcut) dan **pemeriksaan file otomatis** saat folder dipilih:
  - membedakan file yang benar-benar dipakai (skrip utama, `package.json`, `requirements.txt`, `start` script) dan memilih otomatis skrip yang cocok, bukan sembarang file;
  - deteksi **port/PORT** dari `.env*`, `package.json` scripts, atau kode lalu otomatis mengisi `PORT=...` di Environment;
  - cek **paket yang benar-benar belum terpasang** (Node/Python) plus cek runtime;
  - tombol **Pasang Paket Sekarang** dan opsi **pasang otomatis saat Simpan**.
- Halaman **Terminal**: jalankan perintah shell di VPS lewat web (riwayat, folder kerja, perintah cepat, output live, tombol hentikan). Perintah berbahaya diblokir.
- Kartu **Paket & Tools Server**: cek otomatis Node.js, npm, PM2, Git, Python 3, pip3, Bun, nginx, curl, apt-get, systemd — tool yang belum ada bisa dipasang sekali klik.
- Halaman **Port & Status**: daftar port yang listen di VPS (`ss -ltn`) dan cek koneksi ke `127.0.0.1:port`.
- Halaman **Pengaturan**: token Cloudflare, IP VPS, domain default, ganti password.
- Halaman **Subdomain** (dan menu terminal **Subdomain** / `m-subdomain`):
  - **Generate random 5 digit** (domain bawaan `dendikusnandi.my.id`): otomatis membuat `free-XXXXX.dendikusnandi.my.id` (record A abu-abu/DNS only, TTL 5 menit), `dns.free-XXXXX.dendikusnandi.my.id` (record NS + instance SlowDNS dnstt di port 5320+/5420+ dan entri `router-domains.conf`), serta `webXXXXX.dendikusnandi.my.id` (A proxied + origin rule + server nginx statis).
  - **Subdomain sendiri**: cukup input nama, hanya record A abu-abu TTL 5 menit tanpa SlowDNS dan Web Deristaku.
  - Daftar subdomain + hapus (membersihkan record DNS, SlowDNS, folder web, dan nginx).
  - **Web Deristaku**: upload file (atau folder) dari perangkat ke situs `webXXXXX` (maks 5 MB/file, 12 MB sekali upload, 200 file), lihat daftar file, dan hapus file. File `index.html` tampil di alamat utama.
- Mode simulasi otomatis saat tidak berjalan di VPS (nginx tidak ditulis, PM2 memakai simulasi in-memory; terminal dan cek tools tetap nyata).

## Menjalankan lokal

```bash
npm install
npm run dev        # Vite di :3000 + API di :8787 (password dari DERISTAKU_ADMIN_PASSWORD)
```

Jika `DERISTAKU_ADMIN_PASSWORD` tidak diisi saat pertama jalan, password admin acak dibuat dan dicetak di log.

```bash
npm run typecheck  # TypeScript strict (server + web)
npm test           # tes: API, auth, CRUD + Cloudflare tiruan, nginx, validasi, PM2, terminal, folder, analisis proyek & pasang paket
npm run build      # dist/server (backend) + dist/web (frontend)
npm start          # server produksi tunggal (PORT, default 8080)
```

## Deploy ke VPS

Salin proyek ke VPS lalu jalankan installer sebagai root:

```bash
scp -r . root@157.15.125.110:/root/deristaku-src
ssh root@157.15.125.110
cd /root/deristaku-src && sudo bash deploy/install.sh
```

Bila memakai repo `autoscript-vip`, panel sudah otomatis terpasang di akhir `setup.sh` (folder `deristaku/` disalin ke `/root/deristaku-src` lalu `deploy/install.sh` dijalankan). Menu Linux **Deristaku** (`m-deristaku`) juga ikut terpasang.

Installer (`deploy/install.sh`) akan:

1. Memeriksa dan memigrasikan instalasi lama **Derista** bila ada (service `derista` dihentikan & dihapus, data `/var/lib/derista` dipindah ke `/var/lib/deristaku`, env `DERISTA_*` dibaca sebagai fallback lalu ditulis ulang sebagai `DERISTAKU_*`, conf nginx lama dipindah/dirapikan, sertifikat origin disalin).
2. Memasang nginx, Node.js 22, PM2, Git, Python 3 + pip.
3. Menyalin aplikasi ke `/opt/deristaku`, build, membuat sertifikat origin self-signed di `/etc/ssl/deristaku/`.
4. Membuat `/etc/deristaku/deristaku.env` (port panel 8080, data di `/var/lib/deristaku`, password admin acak).
5. Memasang service systemd `deristaku` (enabled saat boot) dan site nginx `deristaku-panel.conf`, lalu mengaktifkan `pm2 startup systemd` + `pm2 save` agar bot PM2 ikut hidup setelah reboot.
6. Opsional: bila `CLOUDFLARE_API_TOKEN` diset saat install, token langsung disimpan ke panel dan record DNS panel dibuat.

Variabel opsional: `PANEL_PORT`, `PANEL_NGINX_HTTP_PORT` (default 80), `PANEL_NGINX_HTTPS_PORT` (default 443, isi 0 untuk menonaktifkan), `PANEL_DOMAIN`, `VPS_IP`, `DEFAULT_ZONE`, `DERISTAKU_ADMIN_PASSWORD`, `CLOUDFLARE_API_TOKEN`.

Di VPS yang port 80/443 sudah dipakai layanan lain (misalnya haproxy autoscript), pakai port lain yang didukung proxy Cloudflare, contoh: `PANEL_PORT=8090 PANEL_NGINX_HTTP_PORT=2052 PANEL_NGINX_HTTPS_PORT=2053`. Bila port HTTPS bukan 443, panel otomatis membuat Origin Rule per hostname ke port tersebut dan menaikkan SSL/TLS zona ke Full bila masih Flexible/Off. SSL edge memakai Universal SSL Cloudflare, origin memakai sertifikat self-signed `/etc/ssl/deristaku/`.

## Pengaturan dari terminal (menu Linux Deristaku)

```bash
bash /opt/deristaku/deploy/panel-config.sh status
bash /opt/deristaku/deploy/panel-config.sh check
bash /opt/deristaku/deploy/panel-config.sh cf-token show|zones|verify|reveal|set|delete
bash /opt/deristaku/deploy/panel-config.sh set-domain [--dry-run] [fqdn]
bash /opt/deristaku/deploy/panel-config.sh cleanup-domain [--yes] [fqdn]
bash /opt/deristaku/deploy/panel-config.sh set-password [password-baru]
bash /opt/deristaku/deploy/panel-config.sh logs [jumlah] [errors]
bash /opt/deristaku/deploy/panel-config.sh restart | render-nginx | sync-dns [fqdn]
```

Lewat menu: `menu m-deristaku`. Kelola PM2, mapping port & subdomain aplikasi lewat panel web.

## Struktur

- `src/server/` — backend Express: `app.ts` (rute API), `entries.ts` (sinkron DNS + nginx), `cloudflare.ts`, `nginx.ts`, `store.ts` (db.json), `auth.ts`, `system.ts` (port + cek/instal tools), `pm2.ts` + `pm2-util.ts`, `fsbrowser.ts`, `project-analysis.ts`, `terminal.ts`, `tools.ts`.
- `src/shared/types.ts` — tipe bersama server & web.
- `web/src/` — frontend React + Vite (tanpa framework CSS, token di `styles.css`).
- `tests/` — tes `node:test`.
- `deploy/install.sh` — installer VPS (dengan migrasi dari Derista).
- `deploy/panel-config.sh` — pengaturan panel dari terminal Linux.
