import {
  DEFAULT_FREE_EXPIRY_UNIT,
  DEFAULT_FREE_EXPIRY_VALUE,
  DEFAULT_VIP_LIFETIME_PRICE,
  DEFAULT_VIP_PRICES,
  LICENSE_CODE_ALPHABET,
  isExpiredAt,
  isExpiryUnit,
  isPaymentMethodType,
} from "../shared/validation.js";
import type { ExpiryUnit, PaymentMethodType } from "../shared/validation.js";
import type {
  AccountInfo,
  AccountStatus,
  AdminStats,
  DomainInfo,
  EventInfo,
  LicenseInfo,
  LicensePlan,
  LicenseStatus,
  PaymentMethodInfo,
  PublicSettings,
  SubdomainMode,
  TopupInfo,
  VipPricing,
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
  account_id: number | null;
  account_username?: string | null;
  payment_method_id: number | null;
  payment_ref: string | null;
  payment_submitted_at: string | null;
  renew_value: number | null;
  renew_unit: string | null;
  renew_lifetime: number | null;
  renew_amount: number | null;
  renew_requested_at: string | null;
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

interface AccountRow {
  id: number;
  username: string;
  password_hash: string;
  status: string;
  notes: string;
  balance: number;
  created_at: string;
  updated_at: string;
  license_count?: number;
  active_license_count?: number;
}

interface TopupRow {
  id: number;
  account_id: number;
  amount: number;
  method_id: number | null;
  status: string;
  note: string;
  created_at: string;
  decided_at: string | null;
  account_username?: string;
  method_name?: string | null;
}

interface PaymentMethodRow {
  id: number;
  type: string;
  name: string;
  account_number: string;
  account_name: string;
  instructions: string;
  image_url: string;
  active: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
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
  accountId?: number | null;
  paymentMethodId?: number | null;
  paymentRef?: string;
  paymentSubmittedAt?: string | null;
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
  accountId?: number | null;
  paymentMethodId?: number | null;
  paymentRef?: string;
  paymentSubmittedAt?: string | null;
  renewValue?: number | null;
  renewUnit?: ExpiryUnit | null;
  renewLifetime?: boolean;
  renewAmount?: number;
  renewRequestedAt?: string | null;
  clearRenewal?: boolean;
}

export interface CreatePaymentMethodInput {
  type: PaymentMethodType;
  name: string;
  accountNumber?: string;
  accountName?: string;
  instructions?: string;
  imageUrl?: string;
  active?: boolean;
  sortOrder?: number;
}

export interface UpdatePaymentMethodPatch {
  type?: PaymentMethodType;
  name?: string;
  accountNumber?: string;
  accountName?: string;
  instructions?: string;
  imageUrl?: string;
  active?: boolean;
  sortOrder?: number;
}

const SETTING_DEFAULTS: Record<string, string> = {
  site_title: "Derista License",
  site_description:
    "Buat kode lisensi untuk autoscript-vip. Masukkan kode lisensi di setup autoscript-vip; subdomain, masa aktif, dan izin IP diatur dari lisensi ini.",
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

const EXPIRY_UNITS: readonly ExpiryUnit[] = [
  "minutes",
  "hours",
  "days",
  "weeks",
  "months",
  "years",
];

export const DEFAULT_QRIS_PAYMENT_METHOD: CreatePaymentMethodInput = {
  type: "qris",
  name: "QRIS",
  accountNumber: "ID1022209759946",
  accountName: "DENDI ID CELL, KASOKANDEL",
  instructions:
    "Scan QRIS dengan aplikasi e-wallet atau mobile banking apa pun (GoPay, OVO, DANA, ShopeePay, BCA, Mandiri, BNI, BRI, dll), lalu kirim bukti pembayaran.",
  imageUrl: "/payment/qris.png",
  active: true,
  sortOrder: 1,
};

function nowIso(): string {
  return new Date().toISOString();
}

function parseNonNegativeInt(
  value: string | undefined,
  fallback: number,
): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.trunc(n);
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
  const renewal =
    row.renew_requested_at && (row.renew_lifetime || row.renew_value)
      ? {
          value:
            row.renew_value === null || row.renew_value === undefined
              ? null
              : Number(row.renew_value),
          unit: isExpiryUnit(row.renew_unit) ? row.renew_unit : null,
          lifetime: Boolean(row.renew_lifetime),
          amount: Number(row.renew_amount ?? 0),
          requestedAt: row.renew_requested_at,
        }
      : null;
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
    accountId:
      row.account_id === null || row.account_id === undefined
        ? null
        : Number(row.account_id),
    accountUsername: row.account_username ?? null,
    paymentMethodId:
      row.payment_method_id === null || row.payment_method_id === undefined
        ? null
        : Number(row.payment_method_id),
    paymentRef: row.payment_ref ?? "",
    paymentSubmittedAt: row.payment_submitted_at ?? null,
    renewal,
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

function mapAccount(row: AccountRow): AccountInfo {
  const account: AccountInfo = {
    id: Number(row.id),
    username: row.username,
    status: row.status === "suspended" ? "suspended" : "active",
    notes: row.notes ?? "",
    balance: Number(row.balance ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (row.license_count !== undefined)
    account.licenseCount = Number(row.license_count);
  if (row.active_license_count !== undefined)
    account.activeLicenseCount = Number(row.active_license_count);
  return account;
}

function mapTopup(row: TopupRow): TopupInfo {
  const status =
    row.status === "approved" || row.status === "rejected"
      ? row.status
      : "pending";
  const topup: TopupInfo = {
    id: Number(row.id),
    accountId: Number(row.account_id),
    amount: Number(row.amount),
    methodId:
      row.method_id === null || row.method_id === undefined
        ? null
        : Number(row.method_id),
    status,
    note: row.note ?? "",
    createdAt: row.created_at,
    decidedAt: row.decided_at ?? null,
  };
  if (row.account_username) topup.accountUsername = row.account_username;
  if (row.method_name) topup.methodName = row.method_name;
  return topup;
}

function mapPaymentMethod(row: PaymentMethodRow): PaymentMethodInfo {
  return {
    id: Number(row.id),
    type: isPaymentMethodType(row.type) ? row.type : "bank",
    name: row.name,
    accountNumber: row.account_number ?? "",
    accountName: row.account_name ?? "",
    instructions: row.instructions ?? "",
    imageUrl: row.image_url ?? "",
    active: Boolean(row.active),
    sortOrder: Number(row.sort_order ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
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

interface UnlockTokenRow {
  id: number;
  license_id: number;
  token_hash: string;
  ip: string;
  created_at: number;
  expires_at: number;
  used_at: number | null;
  used_ip: string | null;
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
    const freeUnitRaw = map.get("free_expiry_unit");
    const prices = { ...DEFAULT_VIP_PRICES };
    for (const unit of EXPIRY_UNITS) {
      prices[unit] = parseNonNegativeInt(
        map.get(`vip_price_${unit}`),
        DEFAULT_VIP_PRICES[unit],
      );
    }
    const vipPrices: VipPricing = {
      currency: map.get("currency") ?? "IDR",
      prices,
      lifetime: parseNonNegativeInt(
        map.get("vip_lifetime_price"),
        DEFAULT_VIP_LIFETIME_PRICE,
      ),
    };
    const result: PublicSettings = {
      siteTitle: "",
      siteDescription: "",
      contactWhatsapp: "",
      contactTelegram: "",
      contactNote: "",
      announcement: "",
      registrationOpen: (map.get("registration_open") ?? "1") === "1",
      freeEnabled: (map.get("free_enabled") ?? "1") === "1",
      freeExpiryValue: Math.max(
        1,
        parseNonNegativeInt(
          map.get("free_expiry_value"),
          DEFAULT_FREE_EXPIRY_VALUE,
        ),
      ),
      freeExpiryUnit: isExpiryUnit(freeUnitRaw)
        ? freeUnitRaw
        : DEFAULT_FREE_EXPIRY_UNIT,
      vipPrices,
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
    if (typeof input.freeEnabled === "boolean") {
      await this.setSetting("free_enabled", input.freeEnabled ? "1" : "0");
    }
    if (typeof input.freeExpiryValue === "number") {
      await this.setSetting(
        "free_expiry_value",
        String(Math.max(1, Math.trunc(input.freeExpiryValue))),
      );
    }
    if (input.freeExpiryUnit && isExpiryUnit(input.freeExpiryUnit)) {
      await this.setSetting("free_expiry_unit", input.freeExpiryUnit);
    }
    if (input.vipPrices) {
      await this.setSetting(
        "currency",
        (input.vipPrices.currency ?? "IDR").trim() || "IDR",
      );
      for (const unit of EXPIRY_UNITS) {
        const price = input.vipPrices.prices?.[unit];
        if (typeof price === "number" && Number.isFinite(price)) {
          await this.setSetting(
            `vip_price_${unit}`,
            String(Math.max(0, Math.trunc(price))),
          );
        }
      }
      if (
        typeof input.vipPrices.lifetime === "number" &&
        Number.isFinite(input.vipPrices.lifetime)
      ) {
        await this.setSetting(
          "vip_lifetime_price",
          String(Math.max(0, Math.trunc(input.vipPrices.lifetime))),
        );
      }
    }
  }

  // ---------- Accounts ----------
  async listAccounts(q?: string): Promise<AccountInfo[]> {
    const params: string[] = [];
    let where = "";
    if (q && q.trim()) {
      where = "WHERE lower(a.username) LIKE ? OR lower(a.notes) LIKE ?";
      const like = `%${q.trim().toLowerCase()}%`;
      params.push(like, like);
    }
    const rows = await this.db
      .prepare(
        `SELECT a.*,
          (SELECT COUNT(*) FROM licenses l WHERE l.account_id = a.id) AS license_count,
          (SELECT COUNT(*) FROM licenses l WHERE l.account_id = a.id AND l.status = 'active') AS active_license_count
         FROM accounts a ${where} ORDER BY a.created_at DESC, a.id DESC`,
      )
      .bind(...params)
      .all<AccountRow>();
    return rows.map(mapAccount);
  }

  async getAccountById(id: number): Promise<AccountInfo | null> {
    const r = await this.db
      .prepare("SELECT * FROM accounts WHERE id = ?")
      .bind(id)
      .first<AccountRow>();
    return r ? mapAccount(r) : null;
  }

  async getAccountByUsername(username: string): Promise<AccountInfo | null> {
    const r = await this.db
      .prepare("SELECT * FROM accounts WHERE username = ?")
      .bind(username.toLowerCase())
      .first<AccountRow>();
    return r ? mapAccount(r) : null;
  }

  async getAccountPasswordHash(id: number): Promise<string | null> {
    const r = await this.db
      .prepare("SELECT password_hash FROM accounts WHERE id = ?")
      .bind(id)
      .first<{ password_hash: string }>();
    return r ? r.password_hash : null;
  }

  async getAccountPasswordHashByUsername(username: string): Promise<{
    id: number;
    passwordHash: string;
    status: AccountStatus;
  } | null> {
    const r = await this.db
      .prepare(
        "SELECT id, password_hash, status FROM accounts WHERE username = ?",
      )
      .bind(username.toLowerCase())
      .first<{ id: number; password_hash: string; status: string }>();
    if (!r) return null;
    return {
      id: Number(r.id),
      passwordHash: r.password_hash,
      status: r.status === "suspended" ? "suspended" : "active",
    };
  }

  async createAccount(input: {
    username: string;
    passwordHash: string;
    notes?: string;
  }): Promise<AccountInfo | null> {
    const ts = nowIso();
    try {
      const res = await this.db
        .prepare(
          "INSERT INTO accounts (username, password_hash, status, notes, created_at, updated_at) VALUES (?, ?, 'active', ?, ?, ?)",
        )
        .bind(
          input.username.toLowerCase(),
          input.passwordHash,
          input.notes ?? "",
          ts,
          ts,
        )
        .run();
      return this.getAccountById(res.lastRowId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/UNIQUE constraint/i.test(message)) return null;
      throw err;
    }
  }

  async updateAccount(
    id: number,
    patch: {
      status?: AccountStatus;
      notes?: string;
      passwordHash?: string;
    },
  ): Promise<AccountInfo | null> {
    const current = await this.getAccountById(id);
    if (!current) return null;
    const passwordHash =
      patch.passwordHash ?? (await this.getAccountPasswordHash(id)) ?? "";
    await this.db
      .prepare(
        "UPDATE accounts SET status = ?, notes = ?, password_hash = ?, updated_at = ? WHERE id = ?",
      )
      .bind(
        patch.status ?? current.status,
        patch.notes ?? current.notes,
        passwordHash,
        nowIso(),
        id,
      )
      .run();
    return this.getAccountById(id);
  }

  async deleteAccount(id: number): Promise<void> {
    await this.db
      .prepare("UPDATE licenses SET account_id = NULL WHERE account_id = ?")
      .bind(id)
      .run();
    await this.db
      .prepare("DELETE FROM topups WHERE account_id = ?")
      .bind(id)
      .run();
    await this.db.prepare("DELETE FROM accounts WHERE id = ?").bind(id).run();
  }

  async getAccountBalance(accountId: number): Promise<number> {
    const r = await this.db
      .prepare("SELECT balance FROM accounts WHERE id = ?")
      .bind(accountId)
      .first<{ balance: number }>();
    return Number(r?.balance ?? 0);
  }

  async adjustAccountBalance(
    accountId: number,
    delta: number,
  ): Promise<AccountInfo | null> {
    await this.db
      .prepare(
        "UPDATE accounts SET balance = MAX(0, balance + ?), updated_at = ? WHERE id = ?",
      )
      .bind(Math.trunc(delta), nowIso(), accountId)
      .run();
    return this.getAccountById(accountId);
  }

  async createTopup(input: {
    accountId: number;
    amount: number;
    methodId: number | null;
    note?: string;
  }): Promise<TopupInfo | null> {
    const ts = nowIso();
    const res = await this.db
      .prepare(
        "INSERT INTO topups (account_id, amount, method_id, status, note, created_at) VALUES (?, ?, ?, 'pending', ?, ?)",
      )
      .bind(input.accountId, input.amount, input.methodId, input.note ?? "", ts)
      .run();
    return this.getTopupById(Number(res.lastRowId));
  }

  async getTopupById(id: number): Promise<TopupInfo | null> {
    const r = await this.db
      .prepare(
        `SELECT t.*, a.username AS account_username, pm.name AS method_name
         FROM topups t LEFT JOIN accounts a ON a.id = t.account_id
         LEFT JOIN payment_methods pm ON pm.id = t.method_id WHERE t.id = ?`,
      )
      .bind(id)
      .first<TopupRow>();
    return r ? mapTopup(r) : null;
  }

  async listTopups(
    opts?: { accountId?: number; status?: "pending" | "approved" | "rejected" },
    limit = 100,
  ): Promise<TopupInfo[]> {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (opts?.accountId) {
      where.push("t.account_id = ?");
      params.push(opts.accountId);
    }
    if (opts?.status) {
      where.push("t.status = ?");
      params.push(opts.status);
    }
    const rows = await this.db
      .prepare(
        `SELECT t.*, a.username AS account_username, pm.name AS method_name
         FROM topups t LEFT JOIN accounts a ON a.id = t.account_id
         LEFT JOIN payment_methods pm ON pm.id = t.method_id
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY t.created_at DESC, t.id DESC LIMIT ?`,
      )
      .bind(...params, limit)
      .all<TopupRow>();
    return rows.map(mapTopup);
  }

  async decideTopup(
    id: number,
    status: "approved" | "rejected",
  ): Promise<TopupInfo | null> {
    const current = await this.getTopupById(id);
    if (!current || current.status !== "pending") return null;
    await this.db
      .prepare("UPDATE topups SET status = ?, decided_at = ? WHERE id = ?")
      .bind(status, nowIso(), id)
      .run();
    if (status === "approved") {
      await this.adjustAccountBalance(current.accountId, current.amount);
    }
    return this.getTopupById(id);
  }

  async payWithBalance(
    licenseId: number,
    price: number,
  ): Promise<
    | { ok: true; license: LicenseInfo; balance: number }
    | { ok: false; error: string }
  > {
    const lic = await this.getLicenseById(licenseId);
    if (!lic || !lic.accountId)
      return { ok: false, error: "Lisensi tidak terhubung ke akun." };
    if (lic.status === "revoked")
      return { ok: false, error: "Lisensi dicabut admin." };
    const bal = await this.getAccountBalance(lic.accountId);
    if (bal < price)
      return {
        ok: false,
        error: `Saldo tidak cukup. Saldo Rp${bal.toLocaleString("id-ID")}, perlu Rp${price.toLocaleString("id-ID")}. Isi saldo dulu di menu Top up.`,
      };
    await this.adjustAccountBalance(lic.accountId, -price);
    return {
      ok: true,
      balance: await this.getAccountBalance(lic.accountId),
      license: (await this.getLicenseById(licenseId)) as LicenseInfo,
    };
  }

  async listLicensesByAccount(accountId: number): Promise<LicenseInfo[]> {
    const rows = await this.db
      .prepare(
        `SELECT l.*, a.username AS account_username FROM licenses l
         LEFT JOIN accounts a ON a.id = l.account_id
         WHERE l.account_id = ? ORDER BY l.created_at DESC, l.id DESC`,
      )
      .bind(accountId)
      .all<LicenseRow>();
    return rows.map(mapLicense);
  }

  // ---------- Payment methods ----------
  async listPaymentMethods(activeOnly = false): Promise<PaymentMethodInfo[]> {
    const sql = activeOnly
      ? "SELECT * FROM payment_methods WHERE active = 1 ORDER BY sort_order ASC, id ASC"
      : "SELECT * FROM payment_methods ORDER BY sort_order ASC, id ASC";
    const rows = await this.db.prepare(sql).bind().all<PaymentMethodRow>();
    return rows.map(mapPaymentMethod);
  }

  async getPaymentMethodById(id: number): Promise<PaymentMethodInfo | null> {
    const r = await this.db
      .prepare("SELECT * FROM payment_methods WHERE id = ?")
      .bind(id)
      .first<PaymentMethodRow>();
    return r ? mapPaymentMethod(r) : null;
  }

  async addPaymentMethod(
    input: CreatePaymentMethodInput,
  ): Promise<PaymentMethodInfo> {
    const ts = nowIso();
    const res = await this.db
      .prepare(
        `INSERT INTO payment_methods (type, name, account_number, account_name, instructions, image_url, active, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.type,
        input.name,
        input.accountNumber ?? "",
        input.accountName ?? "",
        input.instructions ?? "",
        input.imageUrl ?? "",
        input.active === false ? 0 : 1,
        input.sortOrder ?? 0,
        ts,
        ts,
      )
      .run();
    const created = await this.getPaymentMethodById(res.lastRowId);
    if (!created) throw new Error("Gagal menambahkan metode pembayaran.");
    return created;
  }

  async updatePaymentMethod(
    id: number,
    patch: UpdatePaymentMethodPatch,
  ): Promise<PaymentMethodInfo | null> {
    const current = await this.getPaymentMethodById(id);
    if (!current) return null;
    await this.db
      .prepare(
        `UPDATE payment_methods SET type = ?, name = ?, account_number = ?, account_name = ?, instructions = ?,
         image_url = ?, active = ?, sort_order = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(
        patch.type ?? current.type,
        patch.name ?? current.name,
        patch.accountNumber ?? current.accountNumber,
        patch.accountName ?? current.accountName,
        patch.instructions ?? current.instructions,
        patch.imageUrl ?? current.imageUrl,
        (patch.active ?? current.active) ? 1 : 0,
        patch.sortOrder ?? current.sortOrder,
        nowIso(),
        id,
      )
      .run();
    return this.getPaymentMethodById(id);
  }

  async deletePaymentMethod(id: number): Promise<void> {
    await this.db
      .prepare(
        "UPDATE licenses SET payment_method_id = NULL WHERE payment_method_id = ?",
      )
      .bind(id)
      .run();
    await this.db
      .prepare("DELETE FROM payment_methods WHERE id = ?")
      .bind(id)
      .run();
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
      clauses.push("l.status = ?");
      params.push(filter.status);
    }
    if (filter.domain && filter.domain.trim()) {
      clauses.push("l.domain = ?");
      params.push(filter.domain.trim().toLowerCase());
    }
    if (filter.q && filter.q.trim()) {
      const like = `%${filter.q.trim().toLowerCase()}%`;
      clauses.push(
        "(lower(l.code) LIKE ? OR lower(l.ip) LIKE ? OR lower(l.fqdn) LIKE ? OR lower(l.ns_fqdn) LIKE ? OR lower(l.notes) LIKE ? OR lower(l.client_name) LIKE ? OR lower(a.username) LIKE ?)",
      );
      params.push(like, like, like, like, like, like, like);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(1, Math.floor(filter.limit ?? 500)), 5000);
    const rows = await this.db
      .prepare(
        `SELECT l.*, a.username AS account_username FROM licenses l
         LEFT JOIN accounts a ON a.id = l.account_id
         ${where} ORDER BY l.created_at DESC, l.id DESC LIMIT ${limit}`,
      )
      .bind(...params)
      .all<LicenseRow>();
    return rows.map(mapLicense);
  }

  async getLicenseById(id: number): Promise<LicenseInfo | null> {
    const r = await this.db
      .prepare(
        `SELECT l.*, a.username AS account_username FROM licenses l
         LEFT JOIN accounts a ON a.id = l.account_id WHERE l.id = ?`,
      )
      .bind(id)
      .first<LicenseRow>();
    return r ? mapLicense(r) : null;
  }

  async getLicenseByCode(code: string): Promise<LicenseInfo | null> {
    const r = await this.db
      .prepare(
        `SELECT l.*, a.username AS account_username FROM licenses l
         LEFT JOIN accounts a ON a.id = l.account_id WHERE l.code = ?`,
      )
      .bind(code)
      .first<LicenseRow>();
    return r ? mapLicense(r) : null;
  }

  async getLicenseByIp(ip: string): Promise<LicenseInfo | null> {
    const r = await this.db
      .prepare(
        `SELECT l.*, a.username AS account_username FROM licenses l
         LEFT JOIN accounts a ON a.id = l.account_id WHERE l.ip = ?`,
      )
      .bind(ip)
      .first<LicenseRow>();
    return r ? mapLicense(r) : null;
  }

  async getLicenseByFqdn(fqdn: string): Promise<LicenseInfo | null> {
    const r = await this.db
      .prepare(
        `SELECT l.*, a.username AS account_username FROM licenses l
         LEFT JOIN accounts a ON a.id = l.account_id WHERE l.fqdn = ?`,
      )
      .bind(fqdn.toLowerCase())
      .first<LicenseRow>();
    return r ? mapLicense(r) : null;
  }

  async getLicenseByNsFqdn(nsFqdn: string): Promise<LicenseInfo | null> {
    const r = await this.db
      .prepare(
        `SELECT l.*, a.username AS account_username FROM licenses l
         LEFT JOIN accounts a ON a.id = l.account_id WHERE l.ns_fqdn = ?`,
      )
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
               account_id, payment_method_id, payment_ref, payment_submitted_at,
               created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'issued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
            input.accountId ?? null,
            input.paymentMethodId ?? null,
            input.paymentRef ?? "",
            input.paymentSubmittedAt ?? null,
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
    const clearRenewal = patch.clearRenewal === true;
    await this.db
      .prepare(
        `UPDATE licenses SET code = ?, ip = ?, domain = ?, subdomain = ?, fqdn = ?, ns_fqdn = ?, status = ?,
         notes = ?, client_name = ?, plan = ?, subdomain_mode = ?, lifetime = ?, expires_at = ?, expiry_value = ?,
         expiry_unit = ?, paid = ?, paid_at = ?, paid_amount = ?, dns_a_id = ?, dns_ns_id = ?, dns_created_at = ?,
         activated_at = ?, account_id = ?, payment_method_id = ?, payment_ref = ?, payment_submitted_at = ?,
         renew_value = ?, renew_unit = ?, renew_lifetime = ?, renew_amount = ?, renew_requested_at = ?,
         updated_at = ? WHERE id = ?`,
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
        patch.accountId !== undefined ? patch.accountId : current.accountId,
        patch.paymentMethodId !== undefined
          ? patch.paymentMethodId
          : current.paymentMethodId,
        patch.paymentRef !== undefined ? patch.paymentRef : current.paymentRef,
        patch.paymentSubmittedAt !== undefined
          ? patch.paymentSubmittedAt
          : current.paymentSubmittedAt,
        clearRenewal
          ? null
          : patch.renewValue !== undefined
            ? patch.renewValue
            : (current.renewal?.value ?? null),
        clearRenewal
          ? null
          : patch.renewUnit !== undefined
            ? patch.renewUnit
            : (current.renewal?.unit ?? null),
        clearRenewal
          ? 0
          : patch.renewLifetime !== undefined
            ? patch.renewLifetime
              ? 1
              : 0
            : current.renewal?.lifetime
              ? 1
              : 0,
        clearRenewal
          ? 0
          : patch.renewAmount !== undefined
            ? patch.renewAmount
            : (current.renewal?.amount ?? 0),
        clearRenewal
          ? null
          : patch.renewRequestedAt !== undefined
            ? patch.renewRequestedAt
            : (current.renewal?.requestedAt ?? null),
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
    const accountCount = await this.db
      .prepare("SELECT COUNT(*) AS total FROM accounts")
      .bind()
      .first<{ total: number }>();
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
      accounts: Number(accountCount?.total ?? 0),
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

  // ---------- Token dekripsi sekali pakai ----------
  async createUnlockToken(input: {
    licenseId: number;
    tokenHash: string;
    ip: string;
    nowMs: number;
    expiresAtMs: number;
  }): Promise<void> {
    await this.db
      .prepare(
        "INSERT INTO unlock_tokens (license_id, token_hash, ip, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(
        input.licenseId,
        input.tokenHash,
        input.ip,
        input.nowMs,
        input.expiresAtMs,
      )
      .run();
  }

  async getUnlockTokenByHash(
    tokenHash: string,
  ): Promise<UnlockTokenRow | null> {
    return await this.db
      .prepare(
        "SELECT id, license_id, token_hash, ip, created_at, expires_at, used_at, used_ip FROM unlock_tokens WHERE token_hash = ?",
      )
      .bind(tokenHash)
      .first<UnlockTokenRow>();
  }

  /** Klaim atomik: hanya pemanggil pertama yang berhasil. */
  async consumeUnlockToken(
    tokenHash: string,
    ip: string,
    nowMs: number,
  ): Promise<boolean> {
    const res = await this.db
      .prepare(
        "UPDATE unlock_tokens SET used_at = ?, used_ip = ? WHERE token_hash = ? AND ip = ? AND used_at IS NULL AND expires_at > ?",
      )
      .bind(nowMs, ip, tokenHash, ip, nowMs)
      .run();
    return res.changes === 1;
  }

  async deleteExpiredUnlockTokens(nowMs: number): Promise<void> {
    await this.db
      .prepare(
        "DELETE FROM unlock_tokens WHERE expires_at <= ? OR (used_at IS NOT NULL AND used_at < ?)",
      )
      .bind(nowMs, nowMs - 24 * 3600_000)
      .run();
  }
}
