-- Akun user, metode pembayaran (e-wallet, bank, QRIS), dan permintaan perpanjangan.
-- Jalankan: npx wrangler d1 execute autoscript-license --remote --file=migrations/0003_accounts_payments.sql
ALTER TABLE licenses ADD COLUMN account_id INTEGER;
ALTER TABLE licenses ADD COLUMN payment_method_id INTEGER;
ALTER TABLE licenses ADD COLUMN payment_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE licenses ADD COLUMN payment_submitted_at TEXT;
ALTER TABLE licenses ADD COLUMN renew_value INTEGER;
ALTER TABLE licenses ADD COLUMN renew_unit TEXT;
ALTER TABLE licenses ADD COLUMN renew_lifetime INTEGER NOT NULL DEFAULT 0;
ALTER TABLE licenses ADD COLUMN renew_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE licenses ADD COLUMN renew_requested_at TEXT;

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_methods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('ewallet', 'bank', 'qris')),
  name TEXT NOT NULL,
  account_number TEXT NOT NULL DEFAULT '',
  account_name TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_licenses_account ON licenses(account_id);
CREATE INDEX IF NOT EXISTS idx_payment_methods_type ON payment_methods(type);
