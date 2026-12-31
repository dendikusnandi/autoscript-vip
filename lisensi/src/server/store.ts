import {
  LICENSE_CODE_ALPHABET,
  isExpiredAt,
  isExpiryUnit,
} from "../shared/validation.js";
import type { ExpiryUnit } from "../shared/validation.js";
import type {
  AdminStats,
  DomainInfo,
  EventInfo,
  LicenseInfo,
  LicensePlan,
  LicenseStatus,
  PublicSettings,
  SubdomainMode,
} from "../shared/types.js";
import type { Db } from "./db.js";

interface DomainRow {
  id: number;
  name: string;
  zone_id: string | null;
  active: number;
  sort_order: number;
  created_at: string;
  license_count?: number;
  active_license_count?: number;
}

interface LicenseRow {
  id: number;
  code: string;
  ip: string;
  domain: string;
  subdomain: string;
  fqdn: string;
  ns_fqdn: string;
  status: string;
  notes: string;
  client_name: string;
  plan: string;
  subdomain_mode: string;
  lifetime: number;
  expires_at: string | null;
  expiry_value: number | null;
  expiry_unit: string | null;
  paid: number;
  paid_at: string | null;
  paid_amount: number;
  dns_a_id: string | null;
  dns_ns_id: string | null;
  dns_created_at: string | null;
  activated_at: string | null;
  created_at: string;
  updated_at: string;
}

interface EventRow {
  id: number;
  license_id: number | null;
  type: string;
  message: string;
  created_at: string;
}

export interface CreateLicenseInput {
  ip: string;
  domain: string;
  subdomain: string;
  fqdn: string;
  nsFqdn: string;
  notes?: string;
  clientName?: string;
  plan?: LicensePlan;
  subdomainMode?: SubdomainMode;
  lifetime?: boolean;
  expiresAt?: string | null;
  expiryValue?: number | null;
  expiryUnit?: ExpiryUnit | null;
  paid?: boolean;
  paidAt?: string | null;
  paidAmount?: number;
}

export interface UpdateLicensePatch {
  ip?: string;
  domain?: string;
  subdomain?: string;
  fqdn?: string;
  nsFqdn?: string;
  status?: LicenseStatus;
  notes?: string;
  clientName?: string;
  plan?: LicensePlan;
  subdomainMode?: SubdomainMode;
  lifetime?: boolean;
  expiresAt?: string | null;
  expiryValue?: number | null;
  expiryUnit?: ExpiryUnit | null;
  paid?: boolean;
  paidAt?: string | null;
  paidAmount?: number;
  dnsAId?: string | null;
  dnsNsId?: string | null;
  dnsCreatedAt?: string | null;
  activatedAt?: string | null;
  code?: string;
}

const SETTING_DEFAULTS: Record<string, string> = {
  site_title: "Derista License",
  site_description:
    "Buat kode lisensi untuk subdomain dan NS SlowDNS. Masukkan kode lisensi di setup autoscript-vip; subdomain, masa aktif, dan izin IP diatur dari lisensi ini.",
  contact_whatsapp: "",
  contact_telegram: "",
  contact_note: "Hubungi admin jika mengalami kendala saat instalasi.",
  announcement: "",
};

const SETTING_FIELDS: [string, keyof PublicSettings][] = [
  ["site_title", "siteTitle"],
  ["site_description", "siteDescription"],
  ["contact_whatsapp", "contactWhatsapp"],
  ["contact_telegram", "contactTelegram"],
  ["contact_note", "contactNote"],
  ["announcement", "announcement"],
];

function nowIso(): string {
  return new Date().toISOString();
}

function mapDomain(row: DomainRow): DomainInfo {
  const domain: DomainInfo = {
    id: Number(row.id),
    name: row.name,
    zoneId: row.zone_id,
    active: Boolean(row.active),
    sortOrder: Number(row.sort_order),
    createdAt: row.created_at,
  };
  if (row.license_count !== undefined)
    domain.licenseCount = Number(row.license_count);
  if (row.active_license_count !== undefined)
    domain.activeLicenseCount = Number(row.active_license_count);
  return domain;
}

function mapLicense(row: LicenseRow): LicenseInfo {
  return {
    id: Number(row.id),
    code: row.code,
    ip: row.ip,
    domain: row.domain,
    subdomain: row.subdomain,
    fqdn: row.fqdn,
    nsFqdn: row.ns_fqdn,
    status: row.status as LicenseStatus,
    notes: row.notes,
    clientName: row.client_name ?? "",
    plan: row.plan === "vip" ? "vip" : "free",
    subdomainMode: row.subdomain_mode === "custom" ? "custom" : "managed",
    lifetime: Boolean(row.lifetime),
    expiresAt: row.expires_at ?? null,
    expiryValue:
      row.expiry_value === null || row.expiry_value === undefined
        ? null
        : Number(row.expiry_value),
    expiryUnit: isExpiryUnit(row.expiry_unit) ? row.expiry_unit : null,
    expired: isExpiredAt(row.expires_at ?? null, Boolean(row.lifetime)),
    paid: Boolean(row.paid),
    paidAt: row.paid_at ?? null,
    paidAmount: Number(row.paid_amount ?? 0),
    dnsAId: row.dns_a_id,
    dnsNsId: row.dns_ns_id,
    dnsCreatedAt: row.dns_created_at,
    activatedAt: row.activated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEvent(row: EventRow): EventInfo {
  return {
    id: Number(row.id),
    licenseId: row.license_id === null ? null : Number(row.license_id),
    type: row.type,
    message: row.message,
    createdAt: row.created_at,
  };
}

function randomCodeChar(): string {
  const max = LICENSE_CODE_ALPHABET.length;
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  const buf = new Uint32Array(1);
  do {
    crypto.getRandomValues(buf);
  } while ((buf[0] ?? 0) >= limit);
  return LICENSE_CODE_ALPHABET[(buf[0] ?? 0) % max]!;
}

const LICENSE_STATUSES: readonly string[] = ["issued", "active", "revoked"];

/** Penyimpanan data di atas D1 (produksi) atau NodeDb (dev/tes). Semua operasi async. */
export class Store {
  constructor(private readonly db: Db) {}

  // ---------- Settings ----------
  async getSetting(key: string): Promise<string | null> {
    const r = await this.db
      .prepare("SELECT value FROM settings WHERE key = ?")
      .bind(key)
      .first<{ value: string }>();
    return r ? r.value : null;
  }

  async setSetting(key: string, value: string): Promise<void> {
    await this.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .bind(key, value)
      .run();
  }

  async getPublicSettings(): Promise<PublicSettings> {
    const row = await this.db
      .prepare("SELECT key, value FROM settings")
      .bind()
      .all<{ key: string; value: string }>();
    const map = new Map(row.map((r) => [r.key, r.value]));
    const result: PublicSettings = {
      siteTitle: "",
      siteDescription: "",
      contactWhatsapp: "",
      contactTelegram: "",
      contactNote: "",
      announcement: "",
      registrationOpen: (map.get("registration_open") ?? "1") === "1",
    };
    for (const [key, field] of SETTING_FIELDS) {
      const value = map.get(key) ?? SETTING_DEFAULTS[key] ?? "";
      if (typeof result[field] === "string") {
        (result as unknown as Record<string, string | boolean>)[field] = value;
      }
    }
    return result;
  }

  async updatePublicSettings(input: Partial<PublicSettings>): Promise<void> {
    for (const [key, field] of SETTING_FIELDS) {
      const val = input[field];
      if (typeof val === "string") await this.setSetting(key, val.trim());
    }
    if (typeof input.registrationOpen === "boolean") {
      await this.setSetting(
        "registration_open",
        input.registrationOpen ? "1" : "0",
      );
    }
  }

  // ---------- Domains ----------
  async listDomains(activeOnly = false): Promise<DomainInfo[]> {
    const sql = activeOnly
      ? "SELECT * FROM domains WHERE active = 1 ORDER BY sort_order ASC, name ASC"
      : "SELECT * FROM domains ORDER BY sort_order ASC, name ASC";
    const rows = await this.db.prepare(sql).bind().all<DomainRow>();
    return rows.map(mapDomain);
  }

  async listDomainsWithCounts(): Promise<DomainInfo[]> {
    const rows = await this.db
      .prepare(
        `SELECT d.*,
          (SELECT COUNT(*) FROM licenses l WHERE l.domain = d.name) AS license_count,
          (SELECT COUNT(*) FROM licenses l WHERE l.domain = d.name AND l.status = 'active') AS active_license_count
         FROM domains d ORDER BY d.sort_order ASC, d.name ASC`,
      )
      .bind()
      .all<DomainRow>();
    return rows.map(mapDomain);
  }

  async getDomainByName(name: string): Promise<DomainInfo | null> {
    const r = await this.db
      .prepare("SELECT * FROM domains WHERE name = ?")
      .bind(name.toLowerCase())
      .first<DomainRow>();
    return r ? mapDomain(r) : null;
  }

  async getDomainById(id: number): Promise<DomainInfo | null> {
    const r = await this.db
      .prepare("SELECT * FROM domains WHERE id = ?")
      .bind(id)
      .first<DomainRow>();
    return r ? mapDomain(r) : null;
  }

  async addDomain(input: {
    name: string;
    zoneId: string | null;
    active?: boolean;
    sortOrder?: number;
  }): Promise<DomainInfo> {
    const res = await this.db
      .prepare(
        "INSERT INTO domains (name, zone_id, active, sort_order, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(
        input.name.toLowerCase(),
        input.zoneId,
        input.active === false ? 0 : 1,
        input.sortOrder ?? 0,
        nowIso(),
      )
      .run();
    const created = await this.getDomainById(res.lastRowId);
    if (!created) throw new Error("Gagal menambahkan domain.");
    return created;
  }

  async updateDomain(
    id: number,
    patch: { active?: boolean; sortOrder?: number; zoneId?: string | null },
  ): Promise<DomainInfo | null> {
    const current = await this.getDomainById(id);
    if (!current) return null;
    await this.db
      .prepare(
        "UPDATE domains SET active = ?, sort_order = ?, zone_id = ? WHERE id = ?",
      )
      .bind(
        (patch.active ?? current.active) ? 1 : 0,
        patch.sortOrder ?? current.sortOrder,
        patch.zoneId !== undefined ? patch.zoneId : current.zoneId,
        id,
      )
      .run();
    return this.getDomainById(id);
  }

  async deleteDomain(id: number): Promise<void> {
    await this.db.prepare("DELETE FROM domains WHERE id = ?").bind(id).run();
  }

  async countLicensesByDomain(domain: string): Promise<number> {
    const r = await this.db
      .prepare("SELECT COUNT(*) AS n FROM licenses WHERE domain = ?")
      .bind(domain)
      .first<{ n: number }>();
    return Number(r?.n ?? 0);
  }

  // ---------- Licenses ----------
  async listLicenses(
    filter: {
      q?: string;
      status?: string;
      domain?: string;
      limit?: number;
    } = {},
  ): Promise<LicenseInfo[]> {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter.status && LICENSE_STATUSES.includes(filter.status)) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter.domain && filter.domain.trim()) {
      clauses.push("domain = ?");
      params.push(filter.domain.trim().toLowerCase());
    }
    if (filter.q && filter.q.trim()) {
      const like = `%${filter.q.trim().toLowerCase()}%`;
      clauses.push(
        "(lower(code) LIKE ? OR lower(ip) LIKE ? OR lower(fqdn) LIKE ? OR lower(ns_fqdn) LIKE ? OR lower(notes) LIKE ? OR lower(client_name) LIKE ?)",
      );
      params.push(like, like, like, like, like, like);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(1, Math.floor(filter.limit ?? 500)), 5000);
    const rows = await this.db
      .prepare(
        `SELECT * FROM licenses ${where} ORDER BY created_at DESC, id DESC LIMIT ${limit}`,
      )
      .bind(...params)
      .all<LicenseRow>();
    return rows.map(mapLicense);
  }

  async getLicenseById(id: number): Promise<LicenseInfo | null> {
    const r = await this.db
      .prepare("SELECT * FROM licenses WHERE id = ?")
      .bind(id)
      .first<LicenseRow>();
    return r ? mapLicense(r) : null;
  }

  async getLicenseByCode(code: string): Promise<LicenseInfo | null> {
    const r = await this.db
      .prepare("SELECT * FROM licenses WHERE code = ?")
      .bind(code)
      .first<LicenseRow>();
    return r ? mapLicense(r) : null;
  }

  async getLicenseByIp(ip: string): Promise<LicenseInfo | null> {
    const r = await this.db
      .prepare("SELECT * FROM licenses WHERE ip = ?")
      .bind(ip)
      .first<LicenseRow>();
    return r ? mapLicense(r) : null;
  }

  async getLicenseByFqdn(fqdn: string): Promise<LicenseInfo | null> {
    const r = await this.db
      .prepare("SELECT * FROM licenses WHERE fqdn = ?")
      .bind(fqdn.toLowerCase())
      .first<LicenseRow>();
    return r ? mapLicense(r) : null;
  }

  async getLicenseByNsFqdn(nsFqdn: string): Promise<LicenseInfo | null> {
    const r = await this.db
      .prepare("SELECT * FROM licenses WHERE ns_fqdn = ?")
      .bind(nsFqdn.toLowerCase())
      .first<LicenseRow>();
    return r ? mapLicense(r) : null;
  }

  async generateUniqueCode(): Promise<string> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const groups: string[] = [];
      for (let g = 0; g < 3; g += 1) {
        let part = "";
        for (let i = 0; i < 4; i += 1) part += randomCodeChar();
        groups.push(part);
      }
      const code = `DRS-${groups.join("-")}`;
      if (!(await this.getLicenseByCode(code))) return code;
    }
    throw new Error("Gagal membuat kode lisensi unik.");
  }

  async createLicense(input: CreateLicenseInput): Promise<LicenseInfo> {
    const ts = nowIso();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = await this.generateUniqueCode();
      try {
        const res = await this.db
          .prepare(
            `INSERT INTO licenses (code, ip, domain, subdomain, fqdn, ns_fqdn, status, notes, client_name, plan,
               subdomain_mode, lifetime, expires_at, expiry_value, expiry_unit, paid, paid_at, paid_amount,
               created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'issued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            code,
            input.ip,
            input.domain.toLowerCase(),
            input.subdomain.toLowerCase(),
            input.fqdn.toLowerCase(),
            input.nsFqdn.toLowerCase(),
            input.notes ?? "",
            input.clientName ?? "",
            input.plan ?? "free",
            input.subdomainMode ?? "managed",
            input.lifetime ? 1 : 0,
            input.expiresAt ?? null,
            input.expiryValue ?? null,
            input.expiryUnit ?? null,
            input.paid ? 1 : 0,
            input.paidAt ?? null,
            input.paidAmount ?? 0,
            ts,
            ts,
          )
          .run();
        const created = await this.getLicenseById(res.lastRowId);
        if (created) return created;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!/UNIQUE constraint/i.test(message) || !/code/i.test(message))
          throw err;
      }
    }
    throw new Error("Gagal membuat lisensi.");
  }

  async updateLicense(
    id: number,
    patch: UpdateLicensePatch,
  ): Promise<LicenseInfo | null> {
    const current = await this.getLicenseById(id);
    if (!current) return null;
    await this.db
      .prepare(
        `UPDATE licenses SET code = ?, ip = ?, domain = ?, subdomain = ?, fqdn = ?, ns_fqdn = ?, status = ?,
         notes = ?, client_name = ?, plan = ?, subdomain_mode = ?, lifetime = ?, expires_at = ?, expiry_value = ?,
         expiry_unit = ?, paid = ?, paid_at = ?, paid_amount = ?, dns_a_id = ?, dns_ns_id = ?, dns_created_at = ?,
         activated_at = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(
        patch.code ?? current.code,
        patch.ip ?? current.ip,
        patch.domain ?? current.domain,
        patch.subdomain ?? current.subdomain,
        patch.fqdn ?? current.fqdn,
        patch.nsFqdn ?? current.nsFqdn,
        patch.status ?? current.status,
        patch.notes ?? current.notes,
        patch.clientName ?? current.clientName,
        patch.plan ?? current.plan,
        patch.subdomainMode ?? current.subdomainMode,
        patch.lifetime !== undefined
          ? patch.lifetime
            ? 1
            : 0
          : current.lifetime
            ? 1
            : 0,
        patch.expiresAt !== undefined ? patch.expiresAt : current.expiresAt,
        patch.expiryValue !== undefined
          ? patch.expiryValue
          : current.expiryValue,
        patch.expiryUnit !== undefined ? patch.expiryUnit : current.expiryUnit,
        patch.paid !== undefined ? (patch.paid ? 1 : 0) : current.paid ? 1 : 0,
        patch.paidAt !== undefined ? patch.paidAt : current.paidAt,
        patch.paidAmount !== undefined ? patch.paidAmount : current.paidAmount,
        patch.dnsAId !== undefined ? patch.dnsAId : current.dnsAId,
        patch.dnsNsId !== undefined ? patch.dnsNsId : current.dnsNsId,
        patch.dnsCreatedAt !== undefined
          ? patch.dnsCreatedAt
          : current.dnsCreatedAt,
        patch.activatedAt !== undefined
          ? patch.activatedAt
          : current.activatedAt,
        nowIso(),
        id,
      )
      .run();
    return this.getLicenseById(id);
  }

  async deleteLicense(id: number): Promise<void> {
    await this.db.prepare("DELETE FROM licenses WHERE id = ?").bind(id).run();
  }

  // ---------- Events ----------
  async logEvent(
    type: string,
    message: string,
    licenseId: number | null = null,
  ): Promise<void> {
    await this.db
      .prepare(
        "INSERT INTO events (license_id, type, message, created_at) VALUES (?, ?, ?, ?)",
      )
      .bind(licenseId, type, message, nowIso())
      .run();
  }

  async listEvents(limit = 100, type?: string): Promise<EventInfo[]> {
    const n = Math.min(Math.max(1, Math.floor(limit)), 500);
    const rows =
      type && type.trim()
        ? await this.db
            .prepare(
              "SELECT * FROM events WHERE type = ? ORDER BY id DESC LIMIT ?",
            )
            .bind(type.trim(), n)
            .all<EventRow>()
        : await this.db
            .prepare("SELECT * FROM events ORDER BY id DESC LIMIT ?")
            .bind(n)
            .all<EventRow>();
    return rows.map(mapEvent);
  }

  async listEventTypes(): Promise<string[]> {
    const rows = await this.db
      .prepare("SELECT DISTINCT type FROM events ORDER BY type ASC")
      .bind()
      .all<{ type: string }>();
    return rows.map((r) => r.type);
  }

  async listEventsForLicense(
    licenseId: number,
    limit = 100,
  ): Promise<EventInfo[]> {
    const n = Math.min(Math.max(1, Math.floor(limit)), 500);
    const rows = await this.db
      .prepare(
        "SELECT * FROM events WHERE license_id = ? ORDER BY id DESC LIMIT ?",
      )
      .bind(licenseId, n)
      .all<EventRow>();
    return rows.map(mapEvent);
  }

  async clearEvents(): Promise<void> {
    await this.db.prepare("DELETE FROM events").bind().run();
  }

  // ---------- Stats ----------
  async getStats(): Promise<AdminStats> {
    const counts = await this.db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN status = 'issued' THEN 1 ELSE 0 END) AS issued,
          SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN status = 'revoked' THEN 1 ELSE 0 END) AS revoked,
          SUM(CASE WHEN plan = 'free' THEN 1 ELSE 0 END) AS free,
          SUM(CASE WHEN plan = 'vip' THEN 1 ELSE 0 END) AS vip,
          SUM(CASE WHEN plan = 'vip' AND paid = 0 THEN 1 ELSE 0 END) AS pending_payment,
          SUM(CASE WHEN lifetime = 0 AND expires_at IS NOT NULL AND expires_at <= ? THEN 1 ELSE 0 END) AS expired,
          SUM(CASE WHEN lifetime = 1 THEN 1 ELSE 0 END) AS lifetime,
          SUM(CASE WHEN dns_a_id IS NOT NULL AND dns_ns_id IS NOT NULL THEN 1 ELSE 0 END) AS dns_complete,
          SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS licenses_7d,
          SUM(CASE WHEN status = 'active' AND COALESCE(activated_at, dns_created_at, updated_at) >= ? THEN 1 ELSE 0 END) AS active_7d
         FROM licenses`,
      )
      .bind(
        new Date().toISOString(),
        new Date(Date.now() - 7 * 86400000).toISOString(),
        new Date(Date.now() - 7 * 86400000).toISOString(),
      )
      .first<{
        total: number;
        issued: number | null;
        active: number | null;
        revoked: number | null;
        free: number | null;
        vip: number | null;
        pending_payment: number | null;
        expired: number | null;
        lifetime: number | null;
        dns_complete: number | null;
        licenses_7d: number | null;
        active_7d: number | null;
      }>();
    const domainRows = await this.db
      .prepare(
        `SELECT d.name, d.active,
          (SELECT COUNT(*) FROM licenses l WHERE l.domain = d.name) AS total,
          (SELECT COUNT(*) FROM licenses l WHERE l.domain = d.name AND l.status = 'active') AS active_total
         FROM domains d ORDER BY d.sort_order ASC, d.name ASC`,
      )
      .bind()
      .all<{
        name: string;
        active: number;
        total: number;
        active_total: number;
      }>();
    const domainCount = await this.db
      .prepare(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END) AS active FROM domains",
      )
      .bind()
      .first<{ total: number; active: number | null }>();
    const events = await this.listEvents(8);
    const total = Number(counts?.total ?? 0);
    const dnsComplete = Number(counts?.dns_complete ?? 0);
    return {
      total,
      issued: Number(counts?.issued ?? 0),
      active: Number(counts?.active ?? 0),
      revoked: Number(counts?.revoked ?? 0),
      free: Number(counts?.free ?? 0),
      vip: Number(counts?.vip ?? 0),
      pendingPayment: Number(counts?.pending_payment ?? 0),
      expired: Number(counts?.expired ?? 0),
      lifetime: Number(counts?.lifetime ?? 0),
      dnsComplete,
      dnsMissing: total - dnsComplete,
      domains: Number(domainCount?.total ?? 0),
      domainsActive: Number(domainCount?.active ?? 0),
      licenses7d: Number(counts?.licenses_7d ?? 0),
      active7d: Number(counts?.active_7d ?? 0),
      byDomain: domainRows.map((r) => ({
        name: r.name,
        active: Boolean(r.active),
        total: Number(r.total),
        activeTotal: Number(r.active_total),
      })),
      recentEvents: events,
    };
  }

  // ---------- Rate limit (D1, lintas isolate) ----------
  async takeRateLimit(
    key: string,
    limit: number,
    windowMs: number,
  ): Promise<boolean> {
    const now = Date.now();
    const current = await this.db
      .prepare("SELECT count, reset_at FROM rate_limits WHERE key = ?")
      .bind(key)
      .first<{ count: number; reset_at: number }>();
    if (!current || Number(current.reset_at) <= now) {
      await this.db
        .prepare(
          "INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, reset_at = excluded.reset_at",
        )
        .bind(key, now + windowMs)
        .run();
      return true;
    }
    if (Number(current.count) >= limit) return false;
    await this.db
      .prepare("UPDATE rate_limits SET count = count + 1 WHERE key = ?")
      .bind(key)
      .run();
    return true;
  }

  async resetRateLimit(key: string): Promise<void> {
    await this.db
      .prepare("DELETE FROM rate_limits WHERE key = ?")
      .bind(key)
      .run();
  }

  async cleanupRateLimits(): Promise<void> {
    await this.db
      .prepare("DELETE FROM rate_limits WHERE reset_at <= ?")
      .bind(Date.now())
      .run();
  }
}
