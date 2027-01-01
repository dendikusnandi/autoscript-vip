-- Token dekripsi sekali pakai (30 menit) untuk instalasi/update script terenkripsi.
CREATE TABLE IF NOT EXISTS unlock_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  license_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,   -- SHA-256 hex dari token; token asli tidak pernah disimpan
  ip TEXT NOT NULL,
  created_at INTEGER NOT NULL,       -- epoch ms
  expires_at INTEGER NOT NULL,       -- epoch ms (created_at + 30 menit)
  used_at INTEGER,
  used_ip TEXT
);
CREATE INDEX IF NOT EXISTS idx_unlock_tokens_license ON unlock_tokens(license_id);
CREATE INDEX IF NOT EXISTS idx_unlock_tokens_expires ON unlock_tokens(expires_at);
