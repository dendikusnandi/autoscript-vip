# PLAN — Perbaikan & Peningkatan autoscript-vip

## Ringkasan

- **Tujuan:** autoscript-vip punya sistem lisensi lengkap (izin IP + masa aktif) yang dikelola lewat web lisensi, dan script di repo tersimpan terenkripsi di folder `autoscript-vip/`.
- **Pengguna:** pemilik script dan pelanggan yang memasang autoscript-vip di VPS.
- **Hasil akhir:**
  - Pelanggan cukup memasukkan satu kode lisensi (`DRS-XXXX-XXXX-XXXX`) saat install/update.
  - Web user [https://user.own.web.id](https://user.own.web.id): paket **Gratis** tanpa login, paket **VIP** dengan akun (masa aktif custom / Lifetime, pembayaran QRIS / e-wallet / bank).
  - Panel admin privat (alamat tidak dipublikasikan) untuk mengelola lisensi, akun, domain, pembayaran, pengaturan gratis/VIP, dan log.
  - Semua menu memeriksa izin IP + masa aktif; koneksi dikunci saat kedaluwarsa dan pulih otomatis setelah diperpanjang.
  - SlowDNS memakai pola NS `ns-<subdomain>`; menu utama menampilkan nama klien, paket, status script, dan masa aktif.

## Status

- [x] Web lisensi di Cloudflare Workers + D1 (tanpa VPS): data lisensi, akun user, pembayaran, dan pengaturan.
- [x] `setup.sh` hanya meminta kode lisensi; subdomain, NS, paket, izin IP, dan masa aktif dibaca dari data lisensi.
- [x] Semua menu memeriksa izin IP + masa aktif (`license-check`, cron tiap menit) dan memblokir menu saat tidak valid.
- [x] SlowDNS upgrade (router menjawab semua tipe DNS apex, ganti kunci aman) dan pola NS `ns-<subdomain>`.
- [x] Menu versi Dropbear, banner SSH & Dropbear baru, kontak + footer menu rapi.
- [x] Script di repo tersimpan terenkripsi di `autoscript-vip/` (`.sh`), installer `install.sh` publik.
- [x] UI user: form gratis dan form login/akun dipisah, ringkasan lisensi, dashboard akun.
- [x] UI admin: ringkasan statistik, aksi cepat, login lebih jelas, muat ulang data.
- [x] `npm run typecheck`, `npm test`, `npm run build` lulus.
