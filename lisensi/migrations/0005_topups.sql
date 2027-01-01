-- Saldo akun (rupiah) dan permintaan top-up yang dibayar di luar aplikasi
-- (QRIS / e-wallet / bank), diverifikasi admin sebelum saldo masuk.
ALTER TABLE accounts ADD COLUMN balance INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS topups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  amount INTEGER NOT NULL,               -- rupiah, >= 10000
  method_id INTEGER,                     -- payment_methods.id
  status TEXT NOT NULL DEFAULT 'pending',-- pending | approved | rejected
  note TEXT NOT NULL DEFAULT '',         -- catatan user / alasan penolakan
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_topups_account ON topups(account_id);
CREATE INDEX IF NOT EXISTS idx_topups_status ON topups(status);
