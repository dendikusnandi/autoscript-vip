# Web Lisensi autoscript-vip

Web lisensi untuk membuat kode `DRS-XXXX-XXXX-XXXX` dan mengelola record DNS Cloudflare (`A` subdomain + `NS ns-<subdomain>`). Berjalan sepenuhnya di **Cloudflare Workers + D1** (database SQLite Cloudflare) dengan aset SPA di Cloudflare Assets — tidak memerlukan server VPS.

- Web user: `https://user.own.web.id` — buat kode lisensi dari IP VPS + domain + subdomain, cek lisensi, cek status DNS, pengumuman, FAQ.
- Web admin: `https://admins.own.web.id` — login password admin (tidak ditulis di repo), ringkasan, CRUD lisensi/domain, sinkron DNS, export CSV, detail lisensi + riwayat, pengaturan situs, filter log, ganti password.

## Arsitektur

- `src/server/worker.ts` — entry Cloudflare Worker (`fetch`): `/api/*` ke API, sisanya ke aset statis (`ASSETS`).
- `src/server/app.ts` — handler `fetch` murni + tabel route (publik, setup VPS, admin) dengan validasi dan rate limit di server.
- `src/server/store.ts`, `src/server/db.ts` — data access di atas D1 (`D1DatabaseLike`); `node-db.ts` memakai `node:sqlite` untuk tes & dev lokal.
- `src/server/auth.ts` — PBKDF2 + HMAC sesi pakai WebCrypto (cookie `lisensi_session`, HttpOnly, Secure).
- `src/server/dns.ts`, `src/server/cloudflare.ts` — pembuatan record A/NS dan cek status DNS via Cloudflare API.
- `src/server/schema.ts` = `migrations/0001_init.sql` (tabel `domains`, `licenses`, `settings`, `events`, `rate_limits`).
- `web/src` — React + Vite; `UserApp.tsx` untuk host user, `AdminApp.tsx` untuk host admin, `styles.css` token desain.
- `src/shared` — tipe dan validasi bersama server/klien.
- `deploy/install.sh` — deploy Worker + D1 + secret. `deploy/migrate-vps-data.sh` — pindah data SQLite VPS lama ke D1.

## Konfigurasi Worker

`wrangler.toml`: binding D1 `DB`, aset `ASSETS` (`dist/web`), var `USER_HOST`, `ADMIN_HOST`, `SEED_DOMAINS`, route custom domain `user.own.web.id` dan `admins.own.web.id`.

Secret (set lewat `wrangler secret put`, nilai tidak disimpan di repo):

| Nama | Fungsi |
| --- | --- |
| `CF_API_KEY` + `CF_AUTH_EMAIL` | Kredensial global key Cloudflare untuk membuat/cek record DNS (alternatif: `CF_API_TOKEN`) |
| `SESSION_SECRET` | Kunci HMAC cookie sesi admin (acak, minimal 32 byte) |
| `ADMIN_PASSWORD` | Password admin awal: dipakai saat database belum punya hash password, atau untuk mengganti hash lama format VPS (`scrypt$...`) ke format Worker (`pbkdf2$...`) |

## Pengembangan lokal

```bash
cd lisensi
npm install
npm run dev        # Vite di http://localhost:3000 + API di 127.0.0.1:8797
```

- Mode dev memakai `LICENSE_SIMULATE=1` (Cloudflare disimulasikan) dan database `data/dev/license.db`; password admin dev `admin`.
- Web user: `http://localhost:3000/` — web admin: `http://admin.localhost:3000/`.
- Uji Worker dengan runtime Cloudflare (opsional): `npm run db:migrate:local` lalu `npm run cf:dev`.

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
bash deploy/install.sh
```

Sebelum deploy pertama, hapus record `A` lama untuk `user.own.web.id` dan `admins.own.web.id` yang menunjuk ke VPS; `wrangler deploy` membuat custom domain Worker otomatis.

### Pindah data dari VPS lama

```bash
bash deploy/migrate-vps-data.sh /var/lib/autoscript-license/license.db autoscript-license
```

Script menyalin file SQLite (termasuk `-wal`/`-shm`), membuat `INSERT OR REPLACE` untuk `domains`, `licenses`, `settings`, `events`, lalu mengimpornya ke D1 remote. Password admin tidak berubah, tetapi hash dari VPS lama berformat `scrypt$...` yang tidak bisa diverifikasi Worker. Script akan mengingatkan: set secret `ADMIN_PASSWORD` (`printf '%s' 'password-admin' | npx wrangler secret put ADMIN_PASSWORD`) lalu buka situs admin sekali — server otomatis mengganti hash ke format Worker (`pbkdf2$...`) dan mencatat event `admin_password_migrated`.
