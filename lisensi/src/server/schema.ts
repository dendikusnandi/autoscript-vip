/** Skema SQLite/D1. File migrasi D1 ada di migrations/0001_init.sql (isi sama). */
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
CREATE INDEX IF NOT EXISTS idx_licenses_domain ON licenses(domain);
CREATE INDEX IF NOT EXISTS idx_licenses_status ON licenses(status);
CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at);
CREATE INDEX IF NOT EXISTS idx_events_license ON events(license_id);
`;
