# Derista — Port & Cloudflare Manager

Panel web untuk VPS: kelola mapping **subdomain → port** (misalnya bot Telegram di port 3000), membuat/menghapus **record DNS A di Cloudflare**, dan mengatur **reverse proxy nginx** secara otomatis.

## Fitur

- Login admin dengan password (sesi cookie HttpOnly, rate-limit percobaan login).
- CRUD mapping: nama, domain (dropdown zona akun Cloudflare), subdomain, port, proxy Cloudflare, aktif/nonaktif, catatan.
- Mode proxy (awan oranye): pointing otomatis penuh, TTL Auto. Mode DNS only (awan abu-abu): TTL manual seperti Cloudflare (Auto atau 60–86400 detik, preset menit/jam/hari + kustom).
- Sinkron DNS otomatis ke Cloudflare (record A ke IP VPS) saat mapping dibuat/diubah/dihapus.
- Generator konfigurasi nginx di `/etc/nginx/sites-available/derista-manager.conf` (atau `/etc/nginx/derista.d/` pada nginx kustom) + `nginx -t` + reload, dengan rollback bila gagal.
- Halaman **PM2 Apps**: CRUD aplikasi (nama, folder, skrip/command, interpreter Node/Python/Bun/tsx/Bash/none, argumen, env, instance, batas memori, cron restart, watch), Start/Stop/Restart, log stdout/stderr (auto-refresh), dan **Auto-Start setelah reboot** (`pm2 startup systemd` + `pm2 save`).
- Pemilih folder server (browse folder + shortcut) dan **pemeriksaan file otomatis** saat folder dipilih:
  - deteksi **port/PORT** dari `.env*`, `package.json` scripts, atau kode (`process.env.PORT || 3000`, `app.listen(3000)`, `os.environ.get("PORT", ...)`) lalu otomatis mengisi `PORT=...` di Environment;
  - cek **paket yang benar-benar belum terpasang** (per dependensi di `node_modules` untuk Node; per requirement di virtualenv `.venv`/`venv` atau pip global untuk Python), plus cek runtime (node, bun, tsx, python3);
  - tombol **Pasang Paket Sekarang** dan opsi **pasang otomatis saat Simpan** (npm/pnpm/yarn/bun install; Python membuat `.venv` lalu `pip install -r requirements.txt`, interpreter otomatis memakai `.venv/bin/python`).
- Halaman **Terminal**: jalankan perintah shell di VPS lewat web (input + riwayat, pilih folder kerja, perintah cepat, output live, tombol hentikan). Perintah berbahaya seperti `rm -rf /`, `mkfs`, `reboot`, dan `shutdown` diblokir.
- Kartu **Paket & Tools Server**: cek otomatis Node.js, npm, PM2, Git, Python 3, pip3, Bun, nginx, curl, apt-get, systemd — tool yang belum ada bisa dipasang sekali klik.
- Halaman **Port & Status**: daftar port yang listen di VPS (`ss -ltn`) dan cek koneksi ke `127.0.0.1:port`.
- Halaman **Pengaturan**: token Cloudflare, IP VPS, domain default, ganti password.
- Mode simulasi otomatis saat tidak berjalan di VPS (nginx tidak ditulis, PM2 memakai simulasi in-memory; terminal dan cek tools tetap nyata).

## Menjalankan lokal

```bash
npm install
npm run dev        # Vite di :3000 + API di :8787 (password dari DERISTA_ADMIN_PASSWORD)
```

Jika `DERISTA_ADMIN_PASSWORD` tidak diisi saat pertama jalan, password admin acak dibuat dan dicetak di log.

```bash
npm run typecheck  # TypeScript strict (server + web)
npm test           # 79 tes: API, auth, CRUD + Cloudflare tiruan, nginx, validasi, PM2, terminal, folder, analisis proyek & pasang paket
npm run build      # dist/server (backend) + dist/web (frontend)
npm start          # server produksi tunggal (PORT, default 8080)
```

## Deploy ke VPS

Salin proyek ke VPS lalu jalankan installer sebagai root:

```bash
scp -r . root@157.15.125.110:/root/derista-src
ssh root@157.15.125.110
cd /root/derista-src && sudo bash deploy/install.sh
```

Installer (`deploy/install.sh`) akan:

1. Memasang nginx, Node.js 22, PM2, Git, Python 3 + pip.
2. Menyalin aplikasi ke `/opt/derista`, build, membuat sertifikat origin self-signed di `/etc/ssl/derista/`.
3. Membuat `/etc/derista/derista.env` (port panel 8080, data di `/var/lib/derista`, password admin acak).
4. Memasang service systemd `derista` (enabled saat boot) dan site nginx `derista-panel.conf` untuk `derista.dendikusnandi.my.id`, lalu mengaktifkan `pm2 startup systemd` + `pm2 save` agar bot PM2 ikut hidup setelah reboot.
5. Opsional: bila `CLOUDFLARE_API_TOKEN` diset saat install, token langsung disimpan ke panel dan record DNS panel dibuat.

Variabel opsional: `PANEL_PORT`, `PANEL_NGINX_HTTP_PORT` (default 80), `PANEL_NGINX_HTTPS_PORT` (default 443, isi 0 untuk menonaktifkan), `PANEL_DOMAIN`, `VPS_IP`, `DEFAULT_ZONE`, `DERISTA_ADMIN_PASSWORD`, `CLOUDFLARE_API_TOKEN`.

Di VPS yang port 80/443 sudah dipakai layanan lain (misalnya haproxy autoscript), pakai port lain yang didukung proxy Cloudflare, contoh: `PANEL_PORT=8090 PANEL_NGINX_HTTP_PORT=2052 PANEL_NGINX_HTTPS_PORT=2053`. Bila port HTTPS bukan 443, panel otomatis membuat Origin Rule per hostname `(http.host eq "<sub.domain>" and ssl)` ke port tersebut dan menaikkan SSL/TLS zona ke Full bila masih Flexible/Off. SSL edge memakai Universal SSL Cloudflare, origin memakai sertifikat self-signed `/etc/ssl/derista/`.

Setelah masuk panel: menu **Pengaturan** → tempel API token Cloudflare (izin `Zone → Zone → Read`, `Zone → DNS → Edit`, `Zone → Origin Rules → Edit`, `Zone → Zone Settings → Edit`) → menu **Mapping** → Tambah Mapping (pilih domain dari daftar zona akun Cloudflare, isi subdomain dan port).

## Struktur

- `src/server/` — backend Express: `app.ts` (rute API), `entries.ts` (sinkron DNS + nginx), `cloudflare.ts`, `nginx.ts`, `store.ts` (db.json), `auth.ts`, `system.ts` (port + cek/instal tools), `pm2.ts` + `pm2-util.ts` (PM2 CRUD, log, startup, simulasi), `fsbrowser.ts` (browse folder + deteksi otomatis), `project-analysis.ts` (deteksi port, cek paket Node/Python, cek runtime), `terminal.ts` (job terminal web).
- `src/shared/types.ts` — tipe bersama server & web.
- `web/src/` — frontend React + Vite (tanpa framework CSS, token di `styles.css`).
- `tests/` — tes `node:test`.
- `deploy/install.sh` — installer VPS.
