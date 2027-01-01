# Web Lisensi autoscript-vip

Web lisensi untuk membuat kode `DRS-XXXX-XXXX-XXXX` dan mengelola record DNS Cloudflare (`A` subdomain + `NS ns-<subdomain>`). Berjalan di **Cloudflare Workers + D1** dengan aset SPA di Cloudflare Assets — tanpa server VPS.

- **Web user:** `https://user.own.web.id` — paket gratis tanpa login, daftar/login akun, paket VIP (masa aktif custom / Lifetime), pembayaran QRIS / e-wallet / bank, cek status lisensi, cek status DNS, pengumuman, FAQ.
- **Panel admin:** privat, alamat tidak ditulis di repo (hanya pemilik). Fitur: ringkasan, CRUD lisensi & akun, verifikasi pembayaran & perpanjangan, metode pembayaran, pengaturan gratis & harga VIP, domain, ganti password, log aktivitas, export CSV.

## Struktur

- `src/server/worker.ts` — entry Cloudflare Worker (`/api/*` ke API, sisanya ke aset statis).
- `src/server/app.ts` — handler `fetch` + tabel route (publik, setup VPS, admin).
- `src/server/store.ts`, `src/server/db.ts` — data access di atas D1; `node-db.ts` memakai `node:sqlite` untuk tes & dev lokal.
- `src/server/auth.ts` — sesi admin (cookie `lisensi_session`).
- `src/server/dns.ts`, `src/server/cloudflare.ts` — pembuatan record A/NS dan cek status DNS via Cloudflare API.
- `migrations/` — skema D1 (`0001` sampai `0004`).
- `web/src` — React + Vite: `UserApp.tsx` (web user), `AdminApp.tsx` (panel admin), `styles.css`.
- `src/shared` — tipe dan validasi bersama server/klien.
- `deploy/install.sh` — deploy Worker + D1 + secret. `deploy/deploy-worker.sh` — pilih config privat bila ada. `deploy/migrate-vps-data.sh` — pindah data SQLite VPS lama ke D1.

## Konfigurasi Worker

`wrangler.toml` berisi binding D1 `DB`, aset `ASSETS` (`dist/web`), var `USER_HOST` & `SEED_DOMAINS`, dan route `user.own.web.id`.

Domain panel admin disimpan terpisah di `wrangler.private.toml` (lokal, di-ignore) dan nama host-nya di secret Worker `ADMIN_HOST` — tanpa itu panel admin tidak aktif.

Secret Worker (nilai tidak disimpan di repo):

| Nama                           | Fungsi                                                               |
| ------------------------------ | -------------------------------------------------------------------- |
| `ADMIN_HOST`                   | Domain panel admin (privat)                                          |
| `ADMIN_PASSWORD`               | Password admin awal / pemulihan                                      |
| `SESSION_SECRET`               | Kunci sesi admin                                                     |
| `SCRIPT_KEY`                   | Kunci rilis enkripsi script                                          |
| `CF_API_KEY` + `CF_AUTH_EMAIL` | Kredensial Cloudflare untuk DNS otomatis (alternatif `CF_API_TOKEN`) |

## Pengembangan lokal

```bash
cd lisensi
npm install
npm run dev        # Vite di http://localhost:3000 + API di 127.0.0.1:8797
```

- Mode dev memakai `LICENSE_SIMULATE=1` dan database `data/dev/license.db`; password admin dev `admin`.
- Web user: `http://localhost:3000/` — panel admin: `http://admin.localhost:3000/`.
- Uji Worker lokal (opsional): `npm run db:migrate:local` lalu `npm run cf:dev`.

## Tes & build

```bash
npm run typecheck
npm test
npm run build
```

## Deploy ke Cloudflare

```bash
cd lisensi
export CLOUDFLARE_API_KEY='...' CLOUDFLARE_EMAIL='...'   # atau CLOUDFLARE_API_TOKEN
export CF_API_KEY='...' CF_AUTH_EMAIL='...'              # untuk DNS otomatis
export SESSION_SECRET="$(openssl rand -hex 32)"
export ADMIN_HOST='domain-panel-admin-kamu'
bash deploy/install.sh
```

`wrangler.private.toml` (lokal) berisi route panel admin; `npm run deploy` otomatis memakainya bila ada. Hapus record `A` lama untuk `user.own.web.id` yang menunjuk ke VPS sebelum deploy pertama.

### Pindah data dari VPS lama

```bash
bash deploy/migrate-vps-data.sh /var/lib/autoscript-license/license.db autoscript-license
```

Script menyalin data `domains`, `licenses`, `settings`, dan `events` ke D1. Password admin lama dipulihkan lewat secret `ADMIN_PASSWORD` lalu buka panel admin sekali.
