# PLAN — Perbaikan & Peningkatan autoscript-vip

## Goal and users

- **Apa:** Menyederhanakan alur subdomain di `setup.sh` (subdomain sendiri atau kode lisensi), memindahkan SlowDNS ke pola NS `ns-<subdomain>` (contoh `sg.own.web.id` → `ns-sg.own.web.id`), dan menyediakan dua web lisensi: web user (`user.own.web.id`) untuk membuat kode lisensi dan web admin privat (`admins.own.web.id`) untuk mengelola semua data.
- **Untuk siapa:** Pemilik script (admin, satu orang) dan pengguna yang menginstal autoscript-vip di VPS masing-masing.
- **Berhasil bila:** User memasukkan IP VPS + domain + subdomain di web user, mendapat kode lisensi; di `setup.sh` memilih opsi 2 dan menempelkan kode; setup mengambil subdomain + NS dari web lisensi dan Cloudflare otomatis membuat record `A subdomain → IP VPS` serta `NS ns-<subdomain> → subdomain`. Admin bisa login di web admin dan melakukan CRUD lisensi, domain, pengaturan, serta melihat log.

## Scope

**In scope (Phase 1):**

- App lisensi baru di `lisensi/` (TypeScript, React + Vite) dengan database nyata; hosting dipindah ke Cloudflare Workers + D1 di Phase 5.
- Web user: input IP VPS, pilih domain, input subdomain → kode lisensi; satu IP hanya bisa satu lisensi dan sudah tersimpan tidak bisa diubah dari web user.
- Web admin (host `admins.own.web.id`, password dari env `LICENSE_ADMIN_PASSWORD`, tidak ditulis di README): CRUD lisensi, domain, pengaturan, ganti password, log aktivitas.
- API setup `POST /api/setup/activate`: validasi kode + IP, buat record Cloudflare A + NS otomatis (DNS only), idempotent, status lisensi jadi `active`.
- `setup.sh`: hapus generator random subdomain lama (`free-XXXXX`); opsi 1 = masukkan subdomain sendiri, opsi 2 = masukkan kode lisensi; NS SlowDNS selalu `ns-<subdomain>`.
- `slowdns/nameserver`: `NS_DOMAIN` = `ns-<domain>`, `NS_MYID` = `ns-id.dendikusnandi.my.id`.
- `README.md`: alur subdomain baru, contoh Cloudflare A/NS, cara pakai lisensi; tanpa password admin.
- Menu 21 (Deristaku) tidak diubah: tetap terpasang dan aksesnya tetap memakai token Cloudflare API.
- Deploy web lisensi ke VPS `172.235.246.123` (systemd + nginx port 2083 + DNS/Origin Rule Cloudflare) dan verifikasi end-to-end.

**In scope (Phase 2–4):**

- Phase 2: Upgrade SlowDNS menyeluruh (router menjawab semua tipe DNS apex: NS/SOA/A/AAAA/TXT/CAA/ANY, rotasi/ganti key aman, update `menu/m-slowdns`).
- Phase 3: Menu versi Dropbear lengkap (pilih versi selain 2017.75, bersihkan file build lama); setup tetap memasang 2017.75.
- Phase 4: Banner SSH & Dropbear baru, kontak + footer menu lebih rapi, gambar `gambar/menu.jpg` baru.

## Architecture

- **Stack:** TypeScript strict, Cloudflare Worker (`fetch` handler + WebCrypto) + D1 + Assets, React 19 + Vite; `node:sqlite` hanya untuk tes dan dev lokal.
- **Komponen:** `lisensi/src/server` (API + static SPA), `lisensi/web` (SPA user/admin berdasarkan host), `lisensi/src/shared` (tipe + validasi), `lisensi/tests` (`node --test`).
- **Data model (SQLite `license.db`):**
  - `domains` (id, name unique, zone_id, active, sort_order, created_at)
  - `licenses` (id, code unique, ip unique, domain, subdomain, fqdn unique, ns_fqdn unique, status issued|active|revoked, notes, dns_a_id, dns_ns_id, dns_created_at, activated_at, created_at, updated_at)
  - `settings` (key, value) — judul, deskripsi, kontak, `registration_open`, hash password admin
  - `events` (id, license_id, type, message, created_at)
- **API:**
  - Publik (`user` host): `GET /api/meta`, `POST /api/public/licenses`, `GET /api/public/licenses/lookup?ip=`.
  - Setup VPS: `POST /api/setup/activate` `{code, ip}` → `{ok, fqdn, ns, status, dns}`.
  - Admin (hanya host admin, cookie sesi): `/api/admin/login`, `/api/admin/logout`, `/api/admin/licenses` CRUD + `:id/regenerate`, `:id/sync`, `:id/status`, `/api/admin/domains` CRUD, `/api/admin/settings`, `/api/admin/password`, `/api/admin/events`.
- **Auth boundary:** web user publik tanpa login (dibatasi rate limit + satu IP satu lisensi); admin wajib sesi cookie HttpOnly (HMAC) + host admin; token Cloudflare hanya di server (env `LICENSE_CF_API_TOKEN`).
- **Aturan di server (bukan klien):** validasi IP/domain/subdomain, keunikan IP & FQDN, pembuatan kode lisensi, pembuatan DNS Cloudflare, status lisensi, rate limit.
- **Hosting:** Cloudflare Worker `autoscript-license` (custom domain `user.own.web.id` & `admins.own.web.id`, DNS `AAAA 100::` proxied) + D1 `autoscript-license` + Assets `dist/web`; tanpa VPS. Aset SPA dilayani `ASSETS`, `/api/*` lewat Worker (`run_worker_first`).

## Risks and assumptions

- Assumed: parent domain utama `own.web.id`; host web user `user.own.web.id` dan admin `admins.own.web.id`; daftar domain awal `own.web.id`, `dendikusnandi.my.id`, `dendikusnandi.tech`.
- Assumed: record NS SlowDNS = `ns-` + FQDN subdomain (berlaku sama untuk subdomain bertingkat, mis. `a.b.own.web.id` → `ns-a.b.own.web.id`).
- Token Cloudflare di VPS (`/etc/deristaku/cf-token`) dipakai ulang untuk DNS & Origin Rule; bila kurang izin, pakai Vault `$CLOUDFLARE_API_KEY_API_KEY`.
- Password admin awal diberikan lewat env saat deploy dan hanya diubah lewat web admin; tidak ditulis di repo/README.
- Sertifikat origin self-signed (zona `own.web.id` mode SSL `full`), Cloudflare Universal SSL untuk sisi publik.

## Phase 1: Web lisensi + alur subdomain baru

Goal: user bisa membuat kode lisensi di web user, admin mengelola data di web admin, dan `setup.sh` memakai subdomain sendiri atau kode lisensi dengan pola NS `ns-<subdomain>`.

- [x] App `lisensi/` lengkap: SQLite, validasi, API publik/setup/admin, UI user + admin (desain token, mobile-first), tes otomatis
- [x] `setup.sh`: hapus generator random subdomain lama; opsi 1 subdomain sendiri, opsi 2 kode lisensi; NS = `ns-<subdomain>`
- [x] `slowdns/nameserver`: `NS_DOMAIN` = `ns-<domain>`, `NS_MYID` = `ns-id.dendikusnandi.my.id`
- [x] `README.md` diperbarui sesuai alur baru (tanpa password admin)
- [x] Deploy ke VPS: systemd + nginx 2083 + DNS/Origin Rule Cloudflare; verifikasi end-to-end (buat lisensi → activate → record DNS ada di Cloudflare)
- [x] `npm run typecheck`, `npm run build`, `npm test` lulus pada kode final; perubahan di-push ke GitHub

Acceptance: membuka `https://user.own.web.id` menampilkan form lisensi yang berfungsi; `https://admins.own.web.id` hanya bisa diakses dengan password admin dan bisa CRUD; memanggil `POST /api/setup/activate` dengan kode menghasilkan record A+NS di Cloudflare; `setup.sh` menampilkan pilihan [1] subdomain sendiri / [2] kode lisensi dan menulis NS `ns-<subdomain>`.

## Phase 2: Upgrade SlowDNS

Goal: router menjawab semua tipe DNS di apex tunnel dan kunci bisa diganti dengan aman.

- [x] `slowdns/router.py`: jawaban apex NS, SOA, A (IP publik), AAAA, ANY, NODATA+SOA untuk tipe lain, REFUSED untuk AXFR/IXFR; IP publik dari env/file `/etc/slowdns/public-ip` dengan fallback rute lokal
- [x] `slowdns/nameserver`: menulis `/etc/slowdns/public-ip` dan `/etc/slowdns/public-ipv6` saat install
- [x] `menu/m-slowdns`: hapus info NS random, tampilkan pola `ns-<subdomain>`, opsi 5 ganti kunci (atomik + verifikasi layanan), opsi 6 cek semua tipe DNS apex
- [x] `README.md`: dokumentasi SlowDNS, apex semua tipe, cara ganti kunci

Acceptance: query NS/SOA/A/AAAA/TXT/CAA/MX/ANY ke router dijawab otoritatif dengan benar; ganti key membuat kunci baru dan semua layanan aktif.

## Phase 3: Menu versi Dropbear

Goal: pengguna bisa memilih versi Dropbear dan VPS tetap bersih dari sisa build.

- [x] `media/dropbear-install.sh`: installer multi-versi (2017.75 dst), mirror resmi + fallback GitHub, hold paket apt, bersihkan sisa build/arsip/log, pasang banner Dropbear
- [x] `media/dropbear-2017.sh`: tetap kompatibel untuk `setup.sh`, meneruskan ke installer multi-versi
- [x] `menu/m-dropbear`: daftar 8 versi + input versi manual + bersihkan file lama; terdaftar di `menu/update-menu` dan `setup.sh`
- [x] `menu/m-system` opsi 7 diarahkan ke `m-dropbear`; `setup.sh` tetap memasang 2017.75

Acceptance: menu menampilkan versi terpasang, instalasi versi lain berhasil dan `dropbear -V` sesuai, file build lama hilang.

## Phase 4: Banner, kontak, menu, gambar

Goal: banner SSH & Dropbear rapi, kontak dan footer menu konsisten, gambar menu baru.

- [x] `media/issue.net` (SSH) dan `media/issue.net-dropbear` (Dropbear) baru; `media/dropbear.conf` dan `setup.sh` memakai banner Dropbear terpisah
- [x] `menu/m-banner` (edit/preview/pasang ulang/restart) dan menu utama opsi 17 diarahkan ke sana
- [x] Kontak & footer rapi: `UI_BRAND_FOOTER` di `menu/ui` dipakai semua menu; banner setup, file akun, dan menu lama diseragamkan
- [x] `gambar/menu.jpg` diperbarui sesuai tampilan menu terbaru
- [x] Verifikasi sintaks (`py_compile`, `bash -n`), tes lisensi tetap lulus, push ke GitHub

Acceptance: login SSH & Dropbear menampilkan banner baru; footer semua menu seragam; `gambar/menu.jpg` menampilkan menu terbaru.

## Phase 5: Hosting Cloudflare Workers + D1 (tanpa VPS)

Goal: web lisensi user & admin berjalan tanpa server VPS, dengan fitur dan data lama tetap utuh.

- [x] Server dipindah dari Express + `node:sqlite` ke Cloudflare Worker (`fetch` handler, WebCrypto PBKDF2 + HMAC sesi) + D1 (`wrangler.toml`, `migrations/0001_init.sql`, `src/server/worker.ts`)
- [x] Fitur baru: status DNS publik (`GET /api/public/licenses/status`), pengumuman di meta user, ringkasan admin + tes koneksi Cloudflare, filter & export CSV lisensi, sinkron DNS semua lisensi, detail lisensi + riwayat, filter tipe & jumlah log
- [x] UI user & admin diperbarui (mobile-first, hero langkah, FAQ, kartu status DNS, tab Ringkasan, modal detail) dan dicek di browser 390/1280 px
- [x] D1 `autoscript-license` dibuat, skema + data VPS lama (3 domain, 1 lisensi, 7 settings, 17 event) dimigrasikan
- [x] `lisensi/deploy/install.sh` (deploy Worker) dan `lisensi/deploy/migrate-vps-data.sh` (SQLite VPS → D1), `lisensi/README.md`
- [x] Deploy Worker + pindah DNS `user.own.web.id` & `admins.own.web.id` ke Worker custom domain, lalu verifikasi live. Catatan deploy: `routes` di `wrangler.toml` harus di luar `[vars]` (kalau tidak, wrangler membacanya sebagai env var dan custom domain tidak terpasang); `fetch` di `HttpCloudflareClient` dipanggil dengan `this = globalThis` (Workers menolak `Illegal invocation`); hash admin lama `scrypt$...` diganti ke `pbkdf2$...` (otomatis bila secret `ADMIN_PASSWORD` diisi).
- [x] `npm run typecheck`, `npm test` (20 tes), `npm run build` lulus pada kode final

Acceptance: `https://user.own.web.id` dan `https://admins.own.web.id` dilayani Worker (tanpa VPS), data lama tampil di admin, dan pembuatan lisensi tetap membuat record DNS otomatis.

## Phase 6: Lisensi berizin (nama klien, paket gratis/VIP, masa aktif, metode subdomain)

Goal: setiap lisensi membawa izin IP + masa aktif + metode subdomain; `setup.sh` hanya meminta kode lisensi; semua menu memeriksa izin tersebut.

- [x] Data model `licenses` + migrasi `lisensi/migrations/0002_license_permissions.sql`: `client_name`, `plan` (free|vip), `subdomain_mode` (custom|managed), `lifetime`, `expires_at`, `expiry_value`, `expiry_unit`, `paid`, `paid_at`, `paid_amount`
- [x] Validasi bersama `lisensi/src/shared/validation.ts`: `sanitizeClientName` (huruf kecil + angka, tanpa spasi), durasi masa aktif (menit/jam/hari/minggu/bulan/tahun, kalender benar), Lifetime, FQDN & NS SlowDNS
- [x] API: buat lisensi publik (gratis 7 hari wajib subdomain sendiri; VIP custom/Lifetime, belum dibayar sampai diverifikasi admin; metode domain admin khusus VIP), `POST /api/setup/check` (cek IP + masa aktif + bayar + status), `POST /api/setup/activate` memakai cek yang sama, login VIP (`/api/public/vip/*`) untuk lihat status & edit nama klien / subdomain sendiri, admin CRUD + `POST :id/approve` (verifikasi bayar + aktivasi masa aktif) + `POST :id/extend` (perpanjang dari tanggal kedaluwarsa berjalan, atau Lifetime)
- [x] UI user: form nama klien (auto-lowercase tanpa spasi), paket Gratis/VIP, masa aktif custom/Lifetime, metode subdomain sendiri/domain admin, panel login VIP
- [x] UI admin: field baru (klien, paket, masa aktif, metode, pembayaran), verifikasi bayar, perpanjang, filter paket, ringkasan VIP/belum bayar/kedaluwarsa/lifetime
- [x] `setup.sh`: hanya meminta kode lisensi (tidak ada pilihan/masukan subdomain lagi); data izin, subdomain, NS, paket, masa aktif disimpan di `/etc/xray/license.env`
- [x] `menu/license-check` + hook di `menu/ui`: semua menu memeriksa IP VPS + masa aktif (`POST /api/setup/check`, cache 120 detik, lewat untuk cron/non-interaktif); kedaluwarsa / IP beda / dicabut / VIP belum bayar → menu diblokir dengan pesan hubungi admin; `license-check --register` untuk pasang/ganti kode di VPS yang sudah terpasang
- [x] README + PLAN diperbarui (tanpa password admin)
- [ ] Tes + deploy: `npm run typecheck`, `npm test`, `npm run build`, `bash -n`, migrasi D1 0002 + deploy Worker, cek live API, commit/push

Acceptance: `setup.sh` hanya meminta kode lisensi; lisensi gratis berlaku 7 hari dengan subdomain sendiri; lisensi VIP berbayar bisa custom durasi/Lifetime dan domain admin; menu memblokir akses saat masa aktif habis atau IP tidak sesuai dan menampilkan arahan hubungi admin; admin bisa verifikasi pembayaran dan memperpanjang.
