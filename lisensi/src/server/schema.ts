/** Skema SQLite/D1. File migrasi D1 ada di migrations/0001_init.sql s.d. 0005. */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS domains (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  zone_id TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS licenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  ip TEXT NOT NULL UNIQUE,
  domain TEXT NOT NULL,
  subdomain TEXT NOT NULL,
  fqdn TEXT NOT NULL UNIQUE,
  ns_fqdn TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'active', 'revoked')),
  notes TEXT NOT NULL DEFAULT '',
  client_name TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL DEFAULT 'free',
  subdomain_mode TEXT NOT NULL DEFAULT 'managed',
  lifetime INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  expiry_value INTEGER,
  expiry_unit TEXT,
  paid INTEGER NOT NULL DEFAULT 1,
  paid_at TEXT,
  paid_amount INTEGER NOT NULL DEFAULT 0,
  dns_a_id TEXT,
  dns_ns_id TEXT,
  dns_created_at TEXT,
  activated_at TEXT,
  account_id INTEGER,
  payment_method_id INTEGER,
  payment_ref TEXT NOT NULL DEFAULT '',
  payment_submitted_at TEXT,
  renew_value INTEGER,
  renew_unit TEXT,
  renew_lifetime INTEGER NOT NULL DEFAULT 0,
  renew_amount INTEGER NOT NULL DEFAULT 0,
  renew_requested_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  license_id INTEGER,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  notes TEXT NOT NULL DEFAULT '',
  balance INTEGER NOT NULL DEFAULT 0,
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
CREATE INDEX IF NOT EXISTS idx_licenses_domain ON licenses(domain);
CREATE INDEX IF NOT EXISTS idx_licenses_status ON licenses(status);
CREATE INDEX IF NOT EXISTS idx_licenses_account ON licenses(account_id);
CREATE INDEX IF NOT EXISTS idx_payment_methods_type ON payment_methods(type);
CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at);
CREATE INDEX IF NOT EXISTS idx_events_license ON events(license_id);
CREATE TABLE IF NOT EXISTS unlock_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  license_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  ip TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  used_ip TEXT
);
CREATE INDEX IF NOT EXISTS idx_unlock_tokens_license ON unlock_tokens(license_id);
CREATE INDEX IF NOT EXISTS idx_unlock_tokens_expires ON unlock_tokens(expires_at);
CREATE TABLE IF NOT EXISTS topups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  method_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_topups_account ON topups(account_id);
CREATE INDEX IF NOT EXISTS idx_topups_status ON topups(status);
`;
