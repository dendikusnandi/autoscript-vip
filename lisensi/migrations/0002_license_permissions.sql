-- Izin lisensi: nama klien, paket (gratis/VIP), metode subdomain, masa aktif, pembayaran.
-- Jalankan: npx wrangler d1 execute autoscript-license --remote --file=migrations/0002_license_permissions.sql
ALTER TABLE licenses ADD COLUMN client_name TEXT NOT NULL DEFAULT '';
ALTER TABLE licenses ADD COLUMN plan TEXT NOT NULL DEFAULT 'free';
ALTER TABLE licenses ADD COLUMN subdomain_mode TEXT NOT NULL DEFAULT 'managed';
ALTER TABLE licenses ADD COLUMN lifetime INTEGER NOT NULL DEFAULT 0;
ALTER TABLE licenses ADD COLUMN expires_at TEXT;
ALTER TABLE licenses ADD COLUMN expiry_value INTEGER;
ALTER TABLE licenses ADD COLUMN expiry_unit TEXT;
ALTER TABLE licenses ADD COLUMN paid INTEGER NOT NULL DEFAULT 1;
ALTER TABLE licenses ADD COLUMN paid_at TEXT;
ALTER TABLE licenses ADD COLUMN paid_amount INTEGER NOT NULL DEFAULT 0;

-- Lisensi lama tetap aktif: jadikan VIP Lifetime dengan nama klien dari label subdomain.
UPDATE licenses SET client_name = lower(subdomain) WHERE client_name = '';
UPDATE licenses SET plan = 'vip', lifetime = 1, paid = 1 WHERE expires_at IS NULL;
