import http from "node:http";
import type { Config, HostMode } from "./config.js";
import type { CfClient } from "./cloudflare.js";
import { CloudflareError } from "./cloudflare.js";
import {
  DnsConflictError,
  assertDnsAvailable,
  checkLicenseDns,
  ensureLicenseDns,
  removeLicenseDns,
} from "./dns.js";
import {
  clearSessionCookie,
  clearVipSessionCookie,
  createSessionToken,
  createVipToken,
  hashPassword,
  isAuthenticated,
  isSupportedPasswordHash,
  sessionCookie,
  verifyPassword,
  vipLicenseId,
  vipSessionCookie,
  type AuthDeps,
} from "./auth.js";
import type { Store, UpdateLicensePatch } from "./store.js";
import {
  FREE_EXPIRY_DAYS,
  addDuration,
  fqdnFor,
  hostWithoutPort,
  isExpiredAt,
  isValidDomainName,
  isValidLicenseCode,
  isValidPublicIpv4,
  normalizeLicenseCode,
  normalizeSubdomain,
  nsFqdnFor,
  sanitizeClientName,
  validateClientName,
  validateCustomFqdn,
  validateCustomNs,
  validateExpiryDuration,
  validateSubdomainLabel,
} from "../shared/validation.js";
import type { ExpiryUnit } from "../shared/validation.js";
import type {
  ActivateResult,
  AdminSettings,
  ApiError,
  LicenseDetail,
  LicenseInfo,
  LicensePlan,
  LicenseStatus,
  MetaResponse,
  PublicLicenseResult,
  PublicLicenseStatus,
  SetupCheckReason,
  SetupCheckResult,
  SubdomainMode,
} from "../shared/types.js";

export interface AppDeps {
  config: Config;
  store: Store;
  cf: CfClient;
}

const SESSION_DAYS = 5;
const VIP_SESSION_DAYS = 30;
const RATE = {
  public: { limit: 10, windowMs: 10 * 60_000 },
  status: { limit: 30, windowMs: 60_000 },
  setup: { limit: 30, windowMs: 60_000 },
  login: { limit: 10, windowMs: 10 * 60_000 },
  vip: { limit: 10, windowMs: 10 * 60_000 },
};

const LICENSE_STATUSES: readonly string[] = ["issued", "active", "revoked"];

const API_HEADERS: Record<string, string> = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function hasCfAuth(config: Config): boolean {
  return Boolean(config.cfApiToken || (config.cfAuthEmail && config.cfApiKey));
}

function nowIso(): string {
  return new Date().toISOString();
}

function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...API_HEADERS, ...headers },
  });
}

function fail(status: number, error: string, field?: string): Response {
  const body: ApiError = field
    ? { ok: false, error, field }
    : { ok: false, error };
  return json(status, body);
}

function clientIp(request: Request): string {
  const cf = request.headers.get("cf-connecting-ip");
  if (cf && cf.trim()) return cf.trim();
  const xff = request.headers.get("x-forwarded-for");
  if (xff && xff.trim()) return xff.split(",")[0]!.trim();
  return "127.0.0.1";
}

async function readBody(
  request: Request,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false }> {
  const text = await request.text();
  if (!text.trim()) return { ok: true, value: {} };
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { ok: true, value: parsed as Record<string, unknown> };
    }
    return { ok: true, value: {} };
  } catch {
    return { ok: false };
  }
}

export function publicLicenseView(lic: LicenseInfo): PublicLicenseResult {
  return {
    code: lic.code,
    ip: lic.ip,
    domain: lic.domain,
    subdomain: lic.subdomain,
    fqdn: lic.fqdn,
    nsFqdn: lic.nsFqdn,
    status: lic.status,
    createdAt: lic.createdAt,
    clientName: lic.clientName,
    plan: lic.plan,
    subdomainMode: lic.subdomainMode,
    lifetime: lic.lifetime,
    expiresAt: lic.expiresAt,
    expired: lic.expired,
    paid: lic.paid,
  };
}

type ParsedExpiry =
  { kind: "lifetime" } | { kind: "duration"; value: number; unit: ExpiryUnit };

interface ExpiryFields {
  lifetime: boolean;
  expiresAt: string | null;
  expiryValue: number | null;
  expiryUnit: ExpiryUnit | null;
}

interface ParsedLicenseInput {
  ip: string;
  domain: string;
  subdomain: string;
  fqdn: string;
  nsFqdn: string;
  notes: string;
  clientName: string;
  plan: LicensePlan;
  subdomainMode: SubdomainMode;
  paid: boolean;
  paidAmount: number | null;
  expiry: ParsedExpiry | null;
}

function parseExpiryInput(
  raw: unknown,
): { ok: true; value: ParsedExpiry | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Format masa aktif tidak valid." };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.kind === "lifetime" || obj.lifetime === true)
    return { ok: true, value: { kind: "lifetime" } };
  if (
    obj.kind === "duration" ||
    obj.value !== undefined ||
    obj.unit !== undefined
  ) {
    const err = validateExpiryDuration(obj.value, obj.unit);
    if (err) return { ok: false, error: err };
    return {
      ok: true,
      value: {
        kind: "duration",
        value: obj.value as number,
        unit: obj.unit as ExpiryUnit,
      },
    };
  }
  return { ok: false, error: "Format masa aktif tidak valid." };
}

function expiryToFields(expiry: ParsedExpiry | null, now: Date): ExpiryFields {
  if (expiry?.kind === "duration") {
    return {
      lifetime: false,
      expiresAt: addDuration(now, expiry.value, expiry.unit).toISOString(),
      expiryValue: expiry.value,
      expiryUnit: expiry.unit,
    };
  }
  if (expiry?.kind === "lifetime") {
    return {
      lifetime: true,
      expiresAt: null,
      expiryValue: null,
      expiryUnit: null,
    };
  }
  return {
    lifetime: false,
    expiresAt: null,
    expiryValue: null,
    expiryUnit: null,
  };
}

interface ParseLicenseOptions {
  admin: boolean;
  requireActiveDomain: boolean;
  fallback?: {
    plan: LicensePlan;
    subdomainMode: SubdomainMode;
    paid: boolean;
    clientName: string;
  };
}

async function parseLicenseInput(
  body: unknown,
  store: Store,
  opts: ParseLicenseOptions,
): Promise<
  | { ok: true; value: ParsedLicenseInput }
  | { ok: false; error: string; field?: string }
> {
  const input = (body ?? {}) as Record<string, unknown>;
  const fallback = opts.admin ? opts.fallback : undefined;
  const ip = typeof input.ip === "string" ? input.ip.trim() : "";
  if (!ip) return { ok: false, error: "IP VPS wajib diisi.", field: "ip" };
  if (!isValidPublicIpv4(ip)) {
    return {
      ok: false,
      error: "Format IP VPS tidak valid (contoh: 203.0.113.10).",
      field: "ip",
    };
  }

  const plan: LicensePlan =
    input.plan === "free" || input.plan === "vip"
      ? input.plan
      : (fallback?.plan ?? (opts.admin ? "vip" : "free"));

  const rawMethod =
    typeof input.method === "string"
      ? input.method
      : typeof input.subdomainMode === "string"
        ? input.subdomainMode
        : "";
  let subdomainMode: SubdomainMode;
  if (rawMethod === "custom" || rawMethod === "managed") {
    subdomainMode = rawMethod;
  } else if (typeof input.fqdn === "string" && input.fqdn.trim()) {
    subdomainMode = "custom";
  } else if (
    typeof input.domain === "string" &&
    input.domain.trim() &&
    typeof input.subdomain === "string" &&
    input.subdomain.trim()
  ) {
    subdomainMode = "managed";
  } else if (fallback) {
    subdomainMode = fallback.subdomainMode;
  } else {
    subdomainMode = opts.admin ? "managed" : "custom";
  }

  if (!opts.admin && plan === "free" && subdomainMode === "managed") {
    return {
      ok: false,
      error:
        "Metode domain admin hanya untuk paket VIP (berbayar). Pilih subdomain sendiri untuk paket gratis.",
      field: "method",
    };
  }

  let domain: string;
  let subdomain: string;
  let fqdn: string;
  let nsFqdn: string;

  if (subdomainMode === "custom") {
    const rawFqdn =
      typeof input.fqdn === "string"
        ? input.fqdn
        : typeof input.subdomain === "string"
          ? input.subdomain
          : "";
    const fqdnError = validateCustomFqdn(rawFqdn);
    if (fqdnError) return { ok: false, error: fqdnError, field: "fqdn" };
    fqdn = normalizeSubdomain(rawFqdn);
    const firstDot = fqdn.indexOf(".");
    subdomain = fqdn.slice(0, firstDot);
    domain = fqdn.slice(firstDot + 1);
    const rawNs =
      typeof input.nsFqdn === "string" && input.nsFqdn.trim()
        ? input.nsFqdn
        : `ns-${fqdn}`;
    const nsError = validateCustomNs(rawNs, fqdn);
    if (nsError) return { ok: false, error: nsError, field: "nsFqdn" };
    nsFqdn = normalizeSubdomain(rawNs);
  } else {
    domain =
      typeof input.domain === "string" ? input.domain.trim().toLowerCase() : "";
    if (!domain)
      return { ok: false, error: "Domain wajib dipilih.", field: "domain" };
    const domainRow = await store.getDomainByName(domain);
    if (!domainRow || !isValidDomainName(domain)) {
      return { ok: false, error: "Domain tidak tersedia.", field: "domain" };
    }
    if (opts.requireActiveDomain && !domainRow.active) {
      return {
        ok: false,
        error: "Domain sedang tidak aktif.",
        field: "domain",
      };
    }
    const rawSub = typeof input.subdomain === "string" ? input.subdomain : "";
    const subError = validateSubdomainLabel(rawSub);
    if (subError) return { ok: false, error: subError, field: "subdomain" };
    subdomain = normalizeSubdomain(rawSub);
    fqdn = fqdnFor(subdomain, domain);
    nsFqdn = nsFqdnFor(fqdn);
  }

  let clientName: string;
  if (opts.admin) {
    const provided =
      typeof input.clientName === "string" ? input.clientName.trim() : "";
    clientName = provided
      ? sanitizeClientName(input.clientName as string)
      : fallback?.clientName || sanitizeClientName(subdomain);
    const nameError = validateClientName(clientName);
    if (nameError) return { ok: false, error: nameError, field: "clientName" };
  } else {
    const rawName =
      typeof input.clientName === "string" ? input.clientName : "";
    const nameError = validateClientName(rawName);
    if (nameError) return { ok: false, error: nameError, field: "clientName" };
    clientName = sanitizeClientName(rawName);
  }

  const expiryParsed = parseExpiryInput(input.expiry);
  if (!expiryParsed.ok)
    return { ok: false, error: expiryParsed.error, field: "expiry" };
  if (!opts.admin && plan === "vip" && !expiryParsed.value) {
    return {
      ok: false,
      error: "Masa aktif VIP wajib dipilih (durasi atau Lifetime).",
      field: "expiry",
    };
  }

  const notes =
    typeof input.notes === "string" ? input.notes.trim().slice(0, 500) : "";
  const paid = opts.admin
    ? typeof input.paid === "boolean"
      ? input.paid
      : (fallback?.paid ?? true)
    : plan === "free";
  const paidAmount =
    typeof input.paidAmount === "number" && Number.isFinite(input.paidAmount)
      ? Math.max(0, Math.trunc(input.paidAmount))
      : null;

  return {
    ok: true,
    value: {
      ip,
      domain,
      subdomain,
      fqdn,
      nsFqdn,
      notes,
      clientName,
      plan,
      subdomainMode,
      paid,
      paidAmount,
      expiry: expiryParsed.value,
    },
  };
}

type LicenseUsable =
  | { ok: true }
  | {
      ok: false;
      reason: Exclude<SetupCheckReason, "ok" | "not_found">;
      message: string;
    };

function formatExpiryDate(iso: string): string {
  return `${iso.replace("T", " ").slice(0, 16)} UTC`;
}

function checkLicenseUsable(
  lic: LicenseInfo,
  ip: string,
  now = new Date(),
): LicenseUsable {
  if (lic.ip !== ip) {
    return {
      ok: false,
      reason: "ip",
      message: "Lisensi ini terdaftar untuk IP VPS lain.",
    };
  }
  if (lic.status === "revoked") {
    return {
      ok: false,
      reason: "revoked",
      message: "Lisensi ini sudah dicabut oleh admin.",
    };
  }
  if (lic.plan === "vip" && !lic.paid) {
    return {
      ok: false,
      reason: "unpaid",
      message:
        "Pembayaran lisensi VIP belum diverifikasi admin. Hubungi admin untuk verifikasi, lalu coba lagi.",
    };
  }
  if (isExpiredAt(lic.expiresAt, lic.lifetime, now.getTime())) {
    return {
      ok: false,
      reason: "expired",
      message: `Lisensi sudah expired pada ${formatExpiryDate(lic.expiresAt ?? "")}. Hubungi admin untuk perpanjang.`,
    };
  }
  return { ok: true };
}

async function buildPublicStatus(
  deps: AppDeps,
  lic: LicenseInfo,
): Promise<PublicLicenseStatus> {
  const { store, cf, config } = deps;
  const result: PublicLicenseStatus = {
    ...publicLicenseView(lic),
    activatedAt: lic.activatedAt,
    dnsCreatedAt: lic.dnsCreatedAt,
    dns: null,
  };
  if (lic.subdomainMode === "managed") {
    try {
      const zoneId = await resolveZoneId(store, cf, config, lic.domain);
      result.dns = await checkLicenseDns(cf, zoneId, {
        fqdn: lic.fqdn,
        nsFqdn: lic.nsFqdn,
        ip: lic.ip,
      });
    } catch (err) {
      result.dnsCheckError =
        err instanceof Error ? err.message : "Gagal memeriksa DNS.";
    }
  }
  return result;
}

async function resolveZoneId(
  store: Store,
  cf: CfClient,
  config: Config,
  name: string,
): Promise<string> {
  const row = await store.getDomainByName(name);
  if (row?.zoneId) return row.zoneId;
  if (!config.simulate && !hasCfAuth(config)) {
    throw new CloudflareError("Token Cloudflare belum diatur di server.");
  }
  const zoneId = await cf.findZoneId(name);
  if (row) await store.updateDomain(row.id, { zoneId });
  return zoneId;
}

async function buildAuthDeps(config: Config, store: Store): Promise<AuthDeps> {
  const secret =
    config.sessionSecret || (await store.getSetting("session_secret")) || "";
  return { sessionSecret: secret, cookieSecure: config.cookieSecure };
}

async function adminSettings(deps: AppDeps): Promise<AdminSettings> {
  const pub = await deps.store.getPublicSettings();
  const hash = await deps.store.getSetting("admin_password_hash");
  return {
    ...pub,
    adminPasswordSet: Boolean(hash),
    cloudflareConfigured: hasCfAuth(deps.config),
    simulate: deps.config.simulate,
  };
}

function csvCell(value: string | null | undefined): string {
  let text = value ?? "";
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

interface RouteCtx {
  request: Request;
  url: URL;
  deps: AppDeps;
  mode: HostMode;
  ip: string;
  params: string[];
  body: Record<string, unknown>;
  auth: AuthDeps;
}

type RouteHandler = (ctx: RouteCtx) => Promise<Response> | Response;

interface Route {
  method: string;
  pattern: RegExp;
  access: "user" | "any" | "admin-open" | "admin-auth";
  handler: RouteHandler;
}

const routes: Route[] = [];
function route(
  method: string,
  pattern: RegExp,
  access: Route["access"],
  handler: RouteHandler,
): void {
  routes.push({ method, pattern, access, handler });
}

// ---------- Meta ----------
route("GET", /^\/api\/meta$/, "any", async ({ deps, mode }) => {
  const settings = await deps.store.getPublicSettings();
  const domains = await deps.store.listDomains(true);
  const body: MetaResponse = {
    mode,
    settings,
    domains: domains
      .filter((d) => (mode === "admin" ? true : d.active))
      .map((d) => ({ name: d.name })),
  };
  return json(200, { ok: true, ...body });
});

// ---------- Public (user web) ----------
route(
  "POST",
  /^\/api\/public\/licenses$/,
  "user",
  async ({ deps, ip, body }) => {
    const { store } = deps;
    if (
      !(await store.takeRateLimit(
        `public:${ip}`,
        RATE.public.limit,
        RATE.public.windowMs,
      ))
    ) {
      return fail(
        429,
        "Terlalu banyak percobaan. Coba lagi beberapa menit lagi.",
      );
    }
    const settings = await store.getPublicSettings();
    if (!settings.registrationOpen) {
      return fail(403, "Pendaftaran lisensi sedang ditutup. Hubungi admin.");
    }
    const parsed = await parseLicenseInput(body, store, {
      admin: false,
      requireActiveDomain: true,
    });
    if (!parsed.ok) return fail(400, parsed.error, parsed.field);
    const input = parsed.value;

    if (await store.getLicenseByIp(input.ip)) {
      return fail(
        409,
        "IP VPS ini sudah memiliki lisensi dan tidak bisa diubah lagi. Gunakan kode lisensi yang sudah dibuat.",
        "ip",
      );
    }
    if (await store.getLicenseByFqdn(input.fqdn)) {
      return fail(
        409,
        `Subdomain ${input.fqdn} sudah dipakai lisensi lain.`,
        input.subdomainMode === "custom" ? "fqdn" : "subdomain",
      );
    }
    if (await store.getLicenseByNsFqdn(input.nsFqdn)) {
      return fail(
        409,
        `NS SlowDNS ${input.nsFqdn} sudah dipakai lisensi lain.`,
        input.subdomainMode === "custom" ? "nsFqdn" : "subdomain",
      );
    }

    const now = new Date();
    let expiryFields: ExpiryFields;
    if (input.plan === "free") {
      expiryFields = {
        lifetime: false,
        expiresAt: addDuration(now, FREE_EXPIRY_DAYS, "days").toISOString(),
        expiryValue: FREE_EXPIRY_DAYS,
        expiryUnit: "days",
      };
    } else if (input.expiry?.kind === "lifetime") {
      expiryFields = {
        lifetime: true,
        expiresAt: null,
        expiryValue: null,
        expiryUnit: null,
      };
    } else if (input.expiry?.kind === "duration") {
      expiryFields = {
        lifetime: false,
        expiresAt: null,
        expiryValue: input.expiry.value,
        expiryUnit: input.expiry.unit,
      };
    } else {
      expiryFields = {
        lifetime: false,
        expiresAt: null,
        expiryValue: null,
        expiryUnit: null,
      };
    }

    const lic = await store.createLicense({
      ip: input.ip,
      domain: input.domain,
      subdomain: input.subdomain,
      fqdn: input.fqdn,
      nsFqdn: input.nsFqdn,
      notes: input.notes,
      clientName: input.clientName,
      plan: input.plan,
      subdomainMode: input.subdomainMode,
      lifetime: expiryFields.lifetime,
      expiresAt: expiryFields.expiresAt,
      expiryValue: expiryFields.expiryValue,
      expiryUnit: expiryFields.expiryUnit,
      paid: input.plan === "free",
      paidAt: null,
      paidAmount: 0,
    });
    const planLabel =
      input.plan === "free"
        ? `gratis ${FREE_EXPIRY_DAYS} hari`
        : input.expiry?.kind === "lifetime"
          ? "VIP Lifetime (menunggu verifikasi pembayaran)"
          : `VIP ${input.expiry?.value ?? 0} ${input.expiry?.unit ?? ""} (menunggu verifikasi pembayaran)`;
    await store.logEvent(
      "license_created",
      `Lisensi ${lic.code} dibuat untuk ${lic.fqdn} (IP ${lic.ip}, klien ${lic.clientName}, ${planLabel})`,
      lic.id,
    );
    return json(201, { ok: true, license: publicLicenseView(lic) });
  },
);

route(
  "GET",
  /^\/api\/public\/licenses\/lookup$/,
  "user",
  async ({ deps, url }) => {
    const ip = (url.searchParams.get("ip") ?? "").trim();
    if (!isValidPublicIpv4(ip))
      return fail(400, "Format IP VPS tidak valid.", "ip");
    const lic = await deps.store.getLicenseByIp(ip);
    if (!lic) return fail(404, "Belum ada lisensi untuk IP tersebut.");
    return json(200, { ok: true, license: publicLicenseView(lic) });
  },
);

route(
  "GET",
  /^\/api\/public\/licenses\/status$/,
  "user",
  async ({ deps, url, ip }) => {
    const { store } = deps;
    if (
      !(await store.takeRateLimit(
        `status:${ip}`,
        RATE.status.limit,
        RATE.status.windowMs,
      ))
    ) {
      return fail(429, "Terlalu banyak pengecekan. Coba lagi sebentar.");
    }
    const targetIp = (url.searchParams.get("ip") ?? "").trim();
    if (!isValidPublicIpv4(targetIp))
      return fail(400, "Format IP VPS tidak valid.", "ip");
    const lic = await store.getLicenseByIp(targetIp);
    if (!lic) return fail(404, "Belum ada lisensi untuk IP tersebut.");
    return json(200, { ok: true, license: await buildPublicStatus(deps, lic) });
  },
);

// ---------- VIP login (user web) ----------
route(
  "POST",
  /^\/api\/public\/vip\/login$/,
  "user",
  async ({ deps, ip, body, auth }) => {
    const { store } = deps;
    if (
      !(await store.takeRateLimit(
        `vip:${ip}`,
        RATE.vip.limit,
        RATE.vip.windowMs,
      ))
    ) {
      return fail(
        429,
        "Terlalu banyak percobaan. Coba lagi beberapa menit lagi.",
      );
    }
    const code = normalizeLicenseCode(
      typeof body.code === "string" ? body.code : "",
    );
    if (!isValidLicenseCode(code)) {
      return fail(
        400,
        "Format kode lisensi tidak valid (contoh: DRS-ABCD-EFGH-JKLM).",
        "code",
      );
    }
    const lic = await store.getLicenseByCode(code);
    if (!lic) return fail(404, "Kode lisensi tidak ditemukan.", "code");
    if (lic.plan !== "vip") {
      return fail(
        403,
        "Login VIP hanya untuk lisensi paket VIP. Hubungi admin untuk upgrade.",
        "code",
      );
    }
    if (lic.status === "revoked") {
      return fail(403, "Lisensi ini sudah dicabut oleh admin.", "code");
    }
    const token = await createVipToken(
      auth.sessionSecret,
      lic.id,
      VIP_SESSION_DAYS,
    );
    await store.logEvent(
      "vip_login",
      `Pemilik lisensi VIP ${lic.code} masuk dari ${ip}`,
      lic.id,
    );
    return json(
      200,
      { ok: true, license: await buildPublicStatus(deps, lic) },
      { "Set-Cookie": vipSessionCookie(token, auth) },
    );
  },
);

route("POST", /^\/api\/public\/vip\/logout$/, "user", async ({ auth }) => {
  return json(200, { ok: true }, { "Set-Cookie": clearVipSessionCookie(auth) });
});

route(
  "GET",
  /^\/api\/public\/vip\/me$/,
  "user",
  async ({ deps, request, auth }) => {
    const id = await vipLicenseId(
      request.headers.get("cookie") ?? undefined,
      auth,
    );
    if (!id) {
      return fail(401, "Sesi VIP berakhir. Masuk lagi dengan kode lisensi.");
    }
    const lic = await deps.store.getLicenseById(id);
    if (!lic || lic.plan !== "vip" || lic.status === "revoked") {
      return fail(401, "Sesi VIP tidak valid. Masuk lagi dengan kode lisensi.");
    }
    return json(200, {
      ok: true,
      license: await buildPublicStatus(deps, lic),
    });
  },
);

route(
  "PUT",
  /^\/api\/public\/vip\/license$/,
  "user",
  async ({ deps, request, body, auth }) => {
    const { store } = deps;
    const id = await vipLicenseId(
      request.headers.get("cookie") ?? undefined,
      auth,
    );
    if (!id) {
      return fail(401, "Sesi VIP berakhir. Masuk lagi dengan kode lisensi.");
    }
    const lic = await store.getLicenseById(id);
    if (!lic || lic.plan !== "vip" || lic.status === "revoked") {
      return fail(401, "Sesi VIP tidak valid. Masuk lagi dengan kode lisensi.");
    }
    const patch: UpdateLicensePatch = {};
    if (body.clientName !== undefined) {
      const raw = typeof body.clientName === "string" ? body.clientName : "";
      const err = validateClientName(raw);
      if (err) return fail(400, err, "clientName");
      patch.clientName = sanitizeClientName(raw);
    }
    if (body.fqdn !== undefined || body.nsFqdn !== undefined) {
      if (lic.subdomainMode !== "custom") {
        return fail(
          400,
          "Subdomain lisensi domain admin hanya bisa diubah oleh admin.",
          "fqdn",
        );
      }
      const rawFqdn = typeof body.fqdn === "string" ? body.fqdn : lic.fqdn;
      const fqdnError = validateCustomFqdn(rawFqdn);
      if (fqdnError) return fail(400, fqdnError, "fqdn");
      const fqdn = normalizeSubdomain(rawFqdn);
      const rawNs =
        typeof body.nsFqdn === "string" && body.nsFqdn.trim()
          ? body.nsFqdn
          : `ns-${fqdn}`;
      const nsError = validateCustomNs(rawNs, fqdn);
      if (nsError) return fail(400, nsError, "nsFqdn");
      const nsFqdn = normalizeSubdomain(rawNs);
      const otherFqdn = await store.getLicenseByFqdn(fqdn);
      if (otherFqdn && otherFqdn.id !== lic.id) {
        return fail(
          409,
          `Subdomain ${fqdn} sudah dipakai lisensi lain.`,
          "fqdn",
        );
      }
      const otherNs = await store.getLicenseByNsFqdn(nsFqdn);
      if (otherNs && otherNs.id !== lic.id) {
        return fail(
          409,
          `NS SlowDNS ${nsFqdn} sudah dipakai lisensi lain.`,
          "nsFqdn",
        );
      }
      const firstDot = fqdn.indexOf(".");
      patch.fqdn = fqdn;
      patch.nsFqdn = nsFqdn;
      patch.subdomain = fqdn.slice(0, firstDot);
      patch.domain = fqdn.slice(firstDot + 1);
    }
    if (Object.keys(patch).length === 0)
      return fail(400, "Tidak ada perubahan.");
    const updated = await store.updateLicense(lic.id, patch);
    await store.logEvent(
      "vip_license_updated",
      `Pemilik VIP ${lic.code} memperbarui data lisensi`,
      lic.id,
    );
    return json(200, {
      ok: true,
      license: await buildPublicStatus(deps, updated ?? lic),
    });
  },
);

// ---------- Setup VPS ----------
route("POST", /^\/api\/setup\/activate$/, "any", async ({ deps, ip, body }) => {
  const { store, cf, config } = deps;
  if (
    !(await store.takeRateLimit(
      `setup:${ip}`,
      RATE.setup.limit,
      RATE.setup.windowMs,
    ))
  ) {
    return fail(429, "Terlalu banyak percobaan aktivasi. Coba lagi sebentar.");
  }
  const rawCode = typeof body.code === "string" ? body.code : "";
  const code = normalizeLicenseCode(rawCode);
  if (!isValidLicenseCode(code)) {
    return fail(
      400,
      "Format kode lisensi tidak valid (contoh: DRS-ABCD-EFGH-JKLM).",
      "code",
    );
  }
  const targetIp = typeof body.ip === "string" ? body.ip.trim() : "";
  if (!isValidPublicIpv4(targetIp)) {
    return fail(400, "IP VPS tidak valid.", "ip");
  }
  const lic = await store.getLicenseByCode(code);
  if (!lic) return fail(404, "Kode lisensi tidak ditemukan.");
  const usable = checkLicenseUsable(lic, targetIp);
  if (!usable.ok) {
    await store.logEvent(
      "activation_rejected",
      `Aktivasi ${lic.code} ditolak: ${usable.message}`,
      lic.id,
    );
    return fail(403, usable.message);
  }

  try {
    const ts = nowIso();
    let dns: ActivateResult["dns"] = { managed: false, created: false };
    let updated: LicenseInfo | null;
    if (lic.subdomainMode === "managed") {
      const zoneId = await resolveZoneId(store, cf, config, lic.domain);
      const ensured = await ensureLicenseDns(cf, zoneId, {
        fqdn: lic.fqdn,
        nsFqdn: lic.nsFqdn,
        ip: lic.ip,
      });
      updated = await store.updateLicense(lic.id, {
        dnsAId: ensured.aId,
        dnsNsId: ensured.nsId,
        dnsCreatedAt: lic.dnsCreatedAt ?? ts,
        status: "active",
        activatedAt: lic.activatedAt ?? ts,
      });
      dns = {
        managed: true,
        created: ensured.created,
        aRecord: { name: lic.fqdn, type: "A", content: lic.ip },
        nsRecord: { name: lic.nsFqdn, type: "NS", content: lic.fqdn },
      };
    } else {
      updated = await store.updateLicense(lic.id, {
        status: "active",
        activatedAt: lic.activatedAt ?? ts,
      });
    }
    await store.logEvent(
      dns.created ? "dns_created" : "activate",
      dns.created
        ? `Aktivasi ${lic.code}: record A ${lic.fqdn} → ${lic.ip} dan NS ${lic.nsFqdn} → ${lic.fqdn} dibuat`
        : lic.subdomainMode === "custom"
          ? `Aktivasi ${lic.code}: subdomain sendiri ${lic.fqdn} (NS ${lic.nsFqdn}, DNS dikelola user)`
          : `Aktivasi ulang ${lic.code}: record DNS sudah lengkap`,
      lic.id,
    );
    const current = updated ?? lic;
    const result: ActivateResult = {
      ok: true,
      fqdn: lic.fqdn,
      ns: lic.nsFqdn,
      domain: lic.domain,
      subdomain: lic.subdomain,
      status: current.status,
      clientName: current.clientName,
      plan: current.plan,
      subdomainMode: current.subdomainMode,
      lifetime: current.lifetime,
      expiresAt: current.expiresAt,
      dns,
    };
    return json(200, result);
  } catch (err) {
    if (err instanceof DnsConflictError) {
      await store.logEvent(
        "dns_conflict",
        `Aktivasi ${lic.code} gagal: ${err.message}`,
        lic.id,
      );
      return fail(409, err.message);
    }
    if (err instanceof CloudflareError) {
      await store.logEvent(
        "dns_error",
        `Aktivasi ${lic.code} gagal: ${err.message}`,
        lic.id,
      );
      return fail(502, err.message);
    }
    throw err;
  }
});

route("POST", /^\/api\/setup\/check$/, "any", async ({ deps, ip, body }) => {
  const { store } = deps;
  if (
    !(await store.takeRateLimit(
      `setup:${ip}`,
      RATE.setup.limit,
      RATE.setup.windowMs,
    ))
  ) {
    return fail(429, "Terlalu banyak percobaan. Coba lagi sebentar.");
  }
  const rawCode = typeof body.code === "string" ? body.code : "";
  const code = normalizeLicenseCode(rawCode);
  if (!isValidLicenseCode(code)) {
    return fail(400, "Format kode lisensi tidak valid.", "code");
  }
  const targetIp = typeof body.ip === "string" ? body.ip.trim() : "";
  if (!isValidPublicIpv4(targetIp)) {
    return fail(400, "IP VPS tidak valid.", "ip");
  }
  const lic = await store.getLicenseByCode(code);
  if (!lic) {
    const res: SetupCheckResult = {
      ok: true,
      valid: false,
      reason: "not_found",
      message: "Kode lisensi tidak ditemukan.",
      status: null,
      clientName: null,
      plan: null,
      subdomainMode: null,
      fqdn: null,
      ns: null,
      lifetime: false,
      expiresAt: null,
      expired: false,
    };
    return json(200, res);
  }
  const usable = checkLicenseUsable(lic, targetIp);
  const res: SetupCheckResult = {
    ok: true,
    valid: usable.ok,
    reason: usable.ok ? "ok" : usable.reason,
    message: usable.ok ? "Lisensi aktif." : usable.message,
    status: lic.status,
    clientName: lic.clientName,
    plan: lic.plan,
    subdomainMode: lic.subdomainMode,
    fqdn: lic.fqdn,
    ns: lic.nsFqdn,
    lifetime: lic.lifetime,
    expiresAt: lic.expiresAt,
    expired: isExpiredAt(lic.expiresAt, lic.lifetime),
  };
  return json(200, res);
});

// ---------- Admin auth ----------
route(
  "POST",
  /^\/api\/admin\/login$/,
  "admin-open",
  async ({ deps, ip, body, auth }) => {
    const { store } = deps;
    if (
      !(await store.takeRateLimit(
        `login:${ip}`,
        RATE.login.limit,
        RATE.login.windowMs,
      ))
    ) {
      return fail(
        429,
        "Terlalu banyak percobaan masuk. Coba lagi beberapa menit lagi.",
      );
    }
    const password = typeof body.password === "string" ? body.password : "";
    const stored = await store.getSetting("admin_password_hash");
    if (!stored || !password || !(await verifyPassword(password, stored))) {
      return fail(401, "Password salah.");
    }
    await store.resetRateLimit(`login:${ip}`);
    const token = await createSessionToken(auth.sessionSecret, SESSION_DAYS);
    await store.logEvent("admin_login", `Admin masuk dari ${ip}`);
    return json(
      200,
      { ok: true, settings: await adminSettings(deps) },
      { "Set-Cookie": sessionCookie(token, auth) },
    );
  },
);

route("POST", /^\/api\/admin\/logout$/, "admin-open", async ({ auth }) => {
  return json(200, { ok: true }, { "Set-Cookie": clearSessionCookie(auth) });
});

route(
  "GET",
  /^\/api\/admin\/session$/,
  "admin-open",
  async ({ request, auth }) => {
    return json(200, {
      ok: true,
      authenticated: await isAuthenticated(
        request.headers.get("cookie") ?? undefined,
        auth,
      ),
    });
  },
);

// ---------- Admin: stats & cloudflare ----------
route("GET", /^\/api\/admin\/stats$/, "admin-auth", async ({ deps }) => {
  return json(200, { ok: true, stats: await deps.store.getStats() });
});

route(
  "POST",
  /^\/api\/admin\/cloudflare\/test$/,
  "admin-auth",
  async ({ deps }) => {
    const { store, cf, config } = deps;
    if (config.simulate) {
      return json(200, {
        ok: true,
        simulate: true,
        message: "Mode simulasi aktif; Cloudflare tidak dihubungi.",
      });
    }
    if (!hasCfAuth(config)) {
      return fail(502, "Token Cloudflare belum diatur di server.");
    }
    try {
      const domains = await store.listDomains();
      const checked: { name: string; zoneId: string }[] = [];
      for (const d of domains) {
        const zoneId = await cf.findZoneId(d.name);
        checked.push({ name: d.name, zoneId });
      }
      await store.logEvent(
        "admin_cloudflare_test",
        `Tes koneksi Cloudflare berhasil (${checked.length} zona)`,
      );
      return json(200, {
        ok: true,
        simulate: false,
        zones: checked,
        testedAt: nowIso(),
      });
    } catch (err) {
      if (err instanceof CloudflareError) return fail(502, err.message);
      throw err;
    }
  },
);

// ---------- Admin: licenses ----------
route(
  "GET",
  /^\/api\/admin\/licenses$/,
  "admin-auth",
  async ({ deps, url }) => {
    const licenses = await deps.store.listLicenses({
      q: url.searchParams.get("q") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      domain: url.searchParams.get("domain") ?? undefined,
    });
    return json(200, { ok: true, licenses });
  },
);

route(
  "GET",
  /^\/api\/admin\/licenses\/export$/,
  "admin-auth",
  async ({ deps, url }) => {
    const licenses = await deps.store.listLicenses({
      q: url.searchParams.get("q") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      domain: url.searchParams.get("domain") ?? undefined,
      limit: 5000,
    });
    const header = [
      "code",
      "ip",
      "client_name",
      "plan",
      "subdomain_mode",
      "lifetime",
      "expires_at",
      "paid",
      "paid_at",
      "paid_amount",
      "domain",
      "subdomain",
      "fqdn",
      "ns_fqdn",
      "status",
      "notes",
      "dns_a_id",
      "dns_ns_id",
      "dns_created_at",
      "activated_at",
      "created_at",
      "updated_at",
    ];
    const lines = [header.join(",")];
    for (const l of licenses) {
      lines.push(
        [
          l.code,
          l.ip,
          l.clientName,
          l.plan,
          l.subdomainMode,
          l.lifetime ? "1" : "0",
          l.expiresAt ?? "",
          l.paid ? "1" : "0",
          l.paidAt ?? "",
          String(l.paidAmount),
          l.domain,
          l.subdomain,
          l.fqdn,
          l.nsFqdn,
          l.status,
          l.notes,
          l.dnsAId,
          l.dnsNsId,
          l.dnsCreatedAt,
          l.activatedAt,
          l.createdAt,
          l.updatedAt,
        ]
          .map(csvCell)
          .join(","),
      );
    }
    const stamp = nowIso().replace(/[-:]/g, "").slice(0, 13).replace("T", "-");
    return new Response(`${lines.join("\r\n")}\r\n`, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="lisensi-${stamp}.csv"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  },
);

route(
  "POST",
  /^\/api\/admin\/licenses\/sync-all$/,
  "admin-auth",
  async ({ deps }) => {
    const { store, cf, config } = deps;
    const all = await store.listLicenses({ limit: 5000 });
    const targets = all.filter(
      (l) =>
        l.status !== "revoked" &&
        l.subdomainMode === "managed" &&
        (l.plan !== "vip" || l.paid),
    );
    const results: { id: number; code: string; ok: boolean; error?: string }[] =
      [];
    for (const lic of targets) {
      try {
        const zoneId = await resolveZoneId(store, cf, config, lic.domain);
        const dns = await ensureLicenseDns(cf, zoneId, {
          fqdn: lic.fqdn,
          nsFqdn: lic.nsFqdn,
          ip: lic.ip,
        });
        const ts = nowIso();
        await store.updateLicense(lic.id, {
          dnsAId: dns.aId,
          dnsNsId: dns.nsId,
          dnsCreatedAt: lic.dnsCreatedAt ?? ts,
          status: "active",
          activatedAt: lic.activatedAt ?? ts,
        });
        results.push({ id: lic.id, code: lic.code, ok: true });
      } catch (err) {
        if (
          !(err instanceof CloudflareError) &&
          !(err instanceof DnsConflictError)
        )
          throw err;
        results.push({
          id: lic.id,
          code: lic.code,
          ok: false,
          error: err.message,
        });
      }
    }
    const synced = results.filter((r) => r.ok).length;
    const failed = results.length - synced;
    await store.logEvent(
      "admin_dns_sync_all",
      `Sinkron DNS semua lisensi: ${synced} berhasil, ${failed} gagal`,
    );
    return json(200, {
      ok: true,
      synced,
      failed,
      total: targets.length,
      results,
    });
  },
);

route(
  "POST",
  /^\/api\/admin\/licenses$/,
  "admin-auth",
  async ({ deps, body }) => {
    const { store, cf, config } = deps;
    const parsed = await parseLicenseInput(body, store, {
      admin: true,
      requireActiveDomain: false,
    });
    if (!parsed.ok) return fail(400, parsed.error, parsed.field);
    const input = parsed.value;
    if (await store.getLicenseByIp(input.ip)) {
      return fail(409, "IP VPS ini sudah terdaftar di lisensi lain.", "ip");
    }
    if (await store.getLicenseByFqdn(input.fqdn)) {
      return fail(
        409,
        `Subdomain ${input.fqdn} sudah dipakai lisensi lain.`,
        input.subdomainMode === "custom" ? "fqdn" : "subdomain",
      );
    }
    if (await store.getLicenseByNsFqdn(input.nsFqdn)) {
      return fail(
        409,
        `NS SlowDNS ${input.nsFqdn} sudah dipakai lisensi lain.`,
        input.subdomainMode === "custom" ? "nsFqdn" : "subdomain",
      );
    }
    const skipDnsCheck = body.skipDnsCheck === true;
    const now = new Date();
    let expiryFields: ExpiryFields;
    if (input.expiry) {
      expiryFields = expiryToFields(input.expiry, now);
    } else if (input.plan === "free") {
      expiryFields = {
        lifetime: false,
        expiresAt: addDuration(now, FREE_EXPIRY_DAYS, "days").toISOString(),
        expiryValue: FREE_EXPIRY_DAYS,
        expiryUnit: "days",
      };
    } else {
      expiryFields = {
        lifetime: true,
        expiresAt: null,
        expiryValue: null,
        expiryUnit: null,
      };
    }
    try {
      if (!skipDnsCheck && input.subdomainMode === "managed") {
        const zoneId = await resolveZoneId(store, cf, config, input.domain);
        await assertDnsAvailable(cf, zoneId, {
          fqdn: input.fqdn,
          nsFqdn: input.nsFqdn,
          ip: input.ip,
        });
      }
      const lic = await store.createLicense({
        ip: input.ip,
        domain: input.domain,
        subdomain: input.subdomain,
        fqdn: input.fqdn,
        nsFqdn: input.nsFqdn,
        notes: input.notes,
        clientName: input.clientName,
        plan: input.plan,
        subdomainMode: input.subdomainMode,
        lifetime: expiryFields.lifetime,
        expiresAt: expiryFields.expiresAt,
        expiryValue: expiryFields.expiryValue,
        expiryUnit: expiryFields.expiryUnit,
        paid: input.paid,
        paidAt: input.paid ? now.toISOString() : null,
        paidAmount: input.paidAmount ?? 0,
      });
      await store.logEvent(
        "admin_license_created",
        `Admin membuat lisensi ${lic.code} untuk ${lic.fqdn} (klien ${lic.clientName}, ${lic.plan}${lic.lifetime ? " Lifetime" : lic.expiresAt ? ` s/d ${formatExpiryDate(lic.expiresAt)}` : ""})`,
        lic.id,
      );
      return json(201, { ok: true, license: lic });
    } catch (err) {
      if (err instanceof DnsConflictError)
        return fail(409, err.message, "subdomain");
      if (err instanceof CloudflareError) return fail(502, err.message);
      throw err;
    }
  },
);

route(
  "GET",
  /^\/api\/admin\/licenses\/(\d+)$/,
  "admin-auth",
  async ({ deps, params }) => {
    const id = Number(params[0]);
    const lic = Number.isInteger(id)
      ? await deps.store.getLicenseById(id)
      : null;
    if (!lic) return fail(404, "Lisensi tidak ditemukan.");
    const detail: LicenseDetail = {
      ...lic,
      events: await deps.store.listEventsForLicense(id, 50),
    };
    return json(200, { ok: true, license: detail });
  },
);

route(
  "PUT",
  /^\/api\/admin\/licenses\/(\d+)$/,
  "admin-auth",
  async ({ deps, params, body }) => {
    const { store, cf, config } = deps;
    const id = Number(params[0]);
    const current = Number.isInteger(id)
      ? await store.getLicenseById(id)
      : null;
    if (!current) return fail(404, "Lisensi tidak ditemukan.");
    const parsed = await parseLicenseInput(body, store, {
      admin: true,
      requireActiveDomain: false,
      fallback: {
        plan: current.plan,
        subdomainMode: current.subdomainMode,
        paid: current.paid,
        clientName: current.clientName,
      },
    });
    if (!parsed.ok) return fail(400, parsed.error, parsed.field);
    const input = parsed.value;
    const status =
      typeof body.status === "string" ? body.status : current.status;
    if (!LICENSE_STATUSES.includes(status)) {
      return fail(400, "Status lisensi tidak valid.", "status");
    }
    const notes =
      typeof body.notes === "string"
        ? body.notes.trim().slice(0, 500)
        : current.notes;
    const otherByIp = await store.getLicenseByIp(input.ip);
    if (otherByIp && otherByIp.id !== id) {
      return fail(409, "IP VPS ini sudah terdaftar di lisensi lain.", "ip");
    }
    const otherByFqdn = await store.getLicenseByFqdn(input.fqdn);
    if (otherByFqdn && otherByFqdn.id !== id) {
      return fail(
        409,
        `Subdomain ${input.fqdn} sudah dipakai lisensi lain.`,
        input.subdomainMode === "custom" ? "fqdn" : "subdomain",
      );
    }
    const otherByNs = await store.getLicenseByNsFqdn(input.nsFqdn);
    if (otherByNs && otherByNs.id !== id) {
      return fail(
        409,
        `NS SlowDNS ${input.nsFqdn} sudah dipakai lisensi lain.`,
        input.subdomainMode === "custom" ? "nsFqdn" : "subdomain",
      );
    }

    const plan = input.plan;
    const paid = input.paid;
    const expiresRequested = body.expiry !== undefined && body.expiry !== null;
    const expiryPatch: UpdateLicensePatch = expiresRequested
      ? expiryToFields(input.expiry, new Date())
      : {};
    if (
      !expiresRequested &&
      paid &&
      !current.paid &&
      plan === "vip" &&
      !current.lifetime &&
      !current.expiresAt &&
      current.expiryValue &&
      current.expiryUnit
    ) {
      expiryPatch.lifetime = false;
      expiryPatch.expiresAt = addDuration(
        new Date(),
        current.expiryValue,
        current.expiryUnit,
      ).toISOString();
    }

    const targetChanged =
      input.fqdn !== current.fqdn ||
      input.nsFqdn !== current.nsFqdn ||
      input.ip !== current.ip ||
      input.subdomainMode !== current.subdomainMode;
    let patch: UpdateLicensePatch = {
      ip: input.ip,
      domain: input.domain,
      subdomain: input.subdomain,
      fqdn: input.fqdn,
      nsFqdn: input.nsFqdn,
      status: status as LicenseStatus,
      notes,
      clientName: input.clientName,
      plan,
      subdomainMode: input.subdomainMode,
      paid,
      paidAt: paid ? (current.paid ? current.paidAt : nowIso()) : null,
      paidAmount:
        input.paidAmount !== null ? input.paidAmount : current.paidAmount,
      ...expiryPatch,
    };
    try {
      if (
        targetChanged &&
        current.subdomainMode === "managed" &&
        (current.dnsAId || current.dnsNsId)
      ) {
        const zoneId = await resolveZoneId(store, cf, config, current.domain);
        await removeLicenseDns(cf, zoneId, {
          aId: current.dnsAId,
          nsId: current.dnsNsId,
        });
        patch = {
          ...patch,
          dnsAId: null,
          dnsNsId: null,
          dnsCreatedAt: null,
          activatedAt: null,
          status: "issued",
        };
      } else if (input.subdomainMode !== current.subdomainMode) {
        patch = {
          ...patch,
          dnsAId: null,
          dnsNsId: null,
          dnsCreatedAt: null,
          activatedAt: null,
          status: "issued",
        };
      }
      const updated = await store.updateLicense(id, patch);
      await store.logEvent(
        "admin_license_updated",
        `Admin memperbarui lisensi ${current.code} (${updated?.fqdn})`,
        id,
      );
      return json(200, { ok: true, license: updated });
    } catch (err) {
      if (err instanceof CloudflareError) return fail(502, err.message);
      throw err;
    }
  },
);

route(
  "POST",
  /^\/api\/admin\/licenses\/(\d+)\/regenerate$/,
  "admin-auth",
  async ({ deps, params }) => {
    const id = Number(params[0]);
    const current = Number.isInteger(id)
      ? await deps.store.getLicenseById(id)
      : null;
    if (!current) return fail(404, "Lisensi tidak ditemukan.");
    const updated = await deps.store.updateLicense(id, {
      code: await deps.store.generateUniqueCode(),
    });
    await deps.store.logEvent(
      "admin_code_regenerated",
      `Kode lisensi ${current.code} diganti menjadi ${updated?.code}`,
      id,
    );
    return json(200, { ok: true, license: updated });
  },
);

route(
  "POST",
  /^\/api\/admin\/licenses\/(\d+)\/sync$/,
  "admin-auth",
  async ({ deps, params }) => {
    const { store, cf, config } = deps;
    const id = Number(params[0]);
    const lic = Number.isInteger(id) ? await store.getLicenseById(id) : null;
    if (!lic) return fail(404, "Lisensi tidak ditemukan.");
    if (lic.status === "revoked") return fail(403, "Lisensi sudah dicabut.");
    if (lic.subdomainMode !== "managed") {
      return fail(400, "Lisensi subdomain sendiri tidak memakai DNS admin.");
    }
    if (lic.plan === "vip" && !lic.paid) {
      return fail(403, "Pembayaran lisensi VIP belum diverifikasi admin.");
    }
    try {
      const zoneId = await resolveZoneId(store, cf, config, lic.domain);
      const dns = await ensureLicenseDns(cf, zoneId, {
        fqdn: lic.fqdn,
        nsFqdn: lic.nsFqdn,
        ip: lic.ip,
      });
      const ts = nowIso();
      const updated = await store.updateLicense(id, {
        dnsAId: dns.aId,
        dnsNsId: dns.nsId,
        dnsCreatedAt: lic.dnsCreatedAt ?? ts,
        status: "active",
        activatedAt: lic.activatedAt ?? ts,
      });
      await store.logEvent(
        "admin_dns_sync",
        `Admin sinkron DNS ${lic.code} (${lic.fqdn})`,
        id,
      );
      return json(200, {
        ok: true,
        license: updated,
        dns: { created: dns.created },
      });
    } catch (err) {
      if (err instanceof DnsConflictError) return fail(409, err.message);
      if (err instanceof CloudflareError) return fail(502, err.message);
      throw err;
    }
  },
);

route(
  "POST",
  /^\/api\/admin\/licenses\/(\d+)\/status$/,
  "admin-auth",
  async ({ deps, params, body }) => {
    const id = Number(params[0]);
    const lic = Number.isInteger(id)
      ? await deps.store.getLicenseById(id)
      : null;
    if (!lic) return fail(404, "Lisensi tidak ditemukan.");
    const status = typeof body.status === "string" ? body.status : "";
    if (!LICENSE_STATUSES.includes(status)) {
      return fail(400, "Status lisensi tidak valid.", "status");
    }
    const updated = await deps.store.updateLicense(id, {
      status: status as LicenseStatus,
    });
    await deps.store.logEvent(
      "admin_status_changed",
      `Status lisensi ${lic.code}: ${lic.status} → ${status}`,
      id,
    );
    return json(200, { ok: true, license: updated });
  },
);

route(
  "POST",
  /^\/api\/admin\/licenses\/(\d+)\/approve$/,
  "admin-auth",
  async ({ deps, params, body }) => {
    const { store } = deps;
    const id = Number(params[0]);
    const lic = Number.isInteger(id) ? await store.getLicenseById(id) : null;
    if (!lic) return fail(404, "Lisensi tidak ditemukan.");
    if (lic.plan !== "vip") {
      return fail(
        400,
        "Hanya lisensi paket VIP yang butuh verifikasi pembayaran.",
      );
    }
    const expiryParsed = parseExpiryInput(body.expiry);
    if (!expiryParsed.ok) return fail(400, expiryParsed.error, "expiry");
    const now = new Date();
    let expiryPatch: UpdateLicensePatch = {};
    if (expiryParsed.value) {
      expiryPatch = expiryToFields(expiryParsed.value, now);
    } else if (!lic.lifetime && !lic.expiresAt) {
      expiryPatch =
        lic.expiryValue && lic.expiryUnit
          ? {
              lifetime: false,
              expiresAt: addDuration(
                now,
                lic.expiryValue,
                lic.expiryUnit,
              ).toISOString(),
            }
          : {
              lifetime: true,
              expiresAt: null,
              expiryValue: null,
              expiryUnit: null,
            };
    }
    const paidAmount =
      typeof body.paidAmount === "number" && Number.isFinite(body.paidAmount)
        ? Math.max(0, Math.trunc(body.paidAmount))
        : lic.paidAmount;
    const updated = await store.updateLicense(id, {
      paid: true,
      paidAt: lic.paidAt ?? now.toISOString(),
      paidAmount,
      ...expiryPatch,
    });
    const label = updated?.lifetime
      ? " (Lifetime)"
      : updated?.expiresAt
        ? ` (aktif s/d ${formatExpiryDate(updated.expiresAt)})`
        : "";
    await store.logEvent(
      "vip_payment_approved",
      `Pembayaran VIP ${lic.code} diverifikasi admin${label}`,
      id,
    );
    return json(200, { ok: true, license: updated });
  },
);

route(
  "POST",
  /^\/api\/admin\/licenses\/(\d+)\/extend$/,
  "admin-auth",
  async ({ deps, params, body }) => {
    const { store } = deps;
    const id = Number(params[0]);
    const lic = Number.isInteger(id) ? await store.getLicenseById(id) : null;
    if (!lic) return fail(404, "Lisensi tidak ditemukan.");
    const expiryParsed = parseExpiryInput(body.expiry);
    if (!expiryParsed.ok) return fail(400, expiryParsed.error, "expiry");
    if (!expiryParsed.value) {
      return fail(400, "Pilih durasi perpanjangan atau Lifetime.", "expiry");
    }
    let patch: UpdateLicensePatch;
    if (expiryParsed.value.kind === "lifetime") {
      patch = {
        lifetime: true,
        expiresAt: null,
        expiryValue: null,
        expiryUnit: null,
      };
    } else {
      const now = new Date();
      const currentEnd =
        !lic.lifetime && lic.expiresAt ? Date.parse(lic.expiresAt) : NaN;
      const base =
        Number.isFinite(currentEnd) && currentEnd > now.getTime()
          ? new Date(currentEnd)
          : now;
      const next = addDuration(
        base,
        expiryParsed.value.value,
        expiryParsed.value.unit,
      );
      patch = {
        lifetime: false,
        expiresAt: next.toISOString(),
        expiryValue: expiryParsed.value.value,
        expiryUnit: expiryParsed.value.unit,
      };
    }
    const updated = await store.updateLicense(id, patch);
    const label = updated?.lifetime
      ? " (Lifetime)"
      : updated?.expiresAt
        ? ` sampai ${formatExpiryDate(updated.expiresAt)}`
        : "";
    await store.logEvent(
      "license_extended",
      `Masa aktif ${lic.code} diperpanjang admin${label}`,
      id,
    );
    return json(200, { ok: true, license: updated });
  },
);

route(
  "DELETE",
  /^\/api\/admin\/licenses\/(\d+)$/,
  "admin-auth",
  async ({ deps, params, url }) => {
    const { store, cf, config } = deps;
    const id = Number(params[0]);
    const lic = Number.isInteger(id) ? await store.getLicenseById(id) : null;
    if (!lic) return fail(404, "Lisensi tidak ditemukan.");
    const withDns =
      url.searchParams.get("dns") === "1" ||
      url.searchParams.get("dns") === "true";
    try {
      if (
        withDns &&
        lic.subdomainMode === "managed" &&
        (lic.dnsAId || lic.dnsNsId)
      ) {
        const zoneId = await resolveZoneId(store, cf, config, lic.domain);
        await removeLicenseDns(cf, zoneId, {
          aId: lic.dnsAId,
          nsId: lic.dnsNsId,
        });
      }
      await store.deleteLicense(id);
      await store.logEvent(
        "admin_license_deleted",
        `Admin menghapus lisensi ${lic.code} (${lic.fqdn})${withDns ? " + record DNS" : ""}`,
      );
      return json(200, { ok: true });
    } catch (err) {
      if (err instanceof CloudflareError) return fail(502, err.message);
      throw err;
    }
  },
);

// ---------- Admin: domains ----------
route("GET", /^\/api\/admin\/domains$/, "admin-auth", async ({ deps }) => {
  return json(200, {
    ok: true,
    domains: await deps.store.listDomainsWithCounts(),
  });
});

route(
  "POST",
  /^\/api\/admin\/domains$/,
  "admin-auth",
  async ({ deps, body }) => {
    const { store, cf, config } = deps;
    const name =
      typeof body.name === "string" ? body.name.trim().toLowerCase() : "";
    if (!isValidDomainName(name))
      return fail(400, "Nama domain tidak valid.", "name");
    if (await store.getDomainByName(name))
      return fail(409, "Domain sudah terdaftar.", "name");
    try {
      const zoneId = await resolveZoneId(store, cf, config, name);
      const existing = await store.listDomains();
      const domain = await store.addDomain({
        name,
        zoneId,
        active: body.active !== false,
        sortOrder:
          typeof body.sortOrder === "number" ? body.sortOrder : existing.length,
      });
      await store.logEvent(
        "admin_domain_added",
        `Admin menambah domain ${domain.name}`,
      );
      return json(201, { ok: true, domain });
    } catch (err) {
      if (err instanceof CloudflareError) return fail(502, err.message, "name");
      throw err;
    }
  },
);

route(
  "PUT",
  /^\/api\/admin\/domains\/(\d+)$/,
  "admin-auth",
  async ({ deps, params, body }) => {
    const id = Number(params[0]);
    const current = Number.isInteger(id)
      ? await deps.store.getDomainById(id)
      : null;
    if (!current) return fail(404, "Domain tidak ditemukan.");
    const active = typeof body.active === "boolean" ? body.active : undefined;
    const sortOrder =
      typeof body.sortOrder === "number" && Number.isFinite(body.sortOrder)
        ? Math.trunc(body.sortOrder)
        : undefined;
    const updated = await deps.store.updateDomain(id, { active, sortOrder });
    await deps.store.logEvent(
      "admin_domain_updated",
      `Admin memperbarui domain ${current.name}`,
    );
    return json(200, { ok: true, domain: updated });
  },
);

route(
  "POST",
  /^\/api\/admin\/domains\/(\d+)\/resync$/,
  "admin-auth",
  async ({ deps, params }) => {
    const id = Number(params[0]);
    const current = Number.isInteger(id)
      ? await deps.store.getDomainById(id)
      : null;
    if (!current) return fail(404, "Domain tidak ditemukan.");
    try {
      const zoneId = await deps.cf.findZoneId(current.name);
      const updated = await deps.store.updateDomain(id, { zoneId });
      return json(200, { ok: true, domain: updated });
    } catch (err) {
      if (err instanceof CloudflareError) return fail(502, err.message);
      throw err;
    }
  },
);

route(
  "DELETE",
  /^\/api\/admin\/domains\/(\d+)$/,
  "admin-auth",
  async ({ deps, params }) => {
    const id = Number(params[0]);
    const current = Number.isInteger(id)
      ? await deps.store.getDomainById(id)
      : null;
    if (!current) return fail(404, "Domain tidak ditemukan.");
    if ((await deps.store.countLicensesByDomain(current.name)) > 0) {
      return fail(409, "Domain masih dipakai lisensi. Hapus lisensinya dulu.");
    }
    await deps.store.deleteDomain(id);
    await deps.store.logEvent(
      "admin_domain_deleted",
      `Admin menghapus domain ${current.name}`,
    );
    return json(200, { ok: true });
  },
);

// ---------- Admin: settings, password, events ----------
route("GET", /^\/api\/admin\/settings$/, "admin-auth", async ({ deps }) => {
  return json(200, { ok: true, settings: await adminSettings(deps) });
});

route(
  "PUT",
  /^\/api\/admin\/settings$/,
  "admin-auth",
  async ({ deps, body }) => {
    const pick = (key: string, max: number): string | undefined => {
      const val = body[key];
      if (typeof val !== "string") return undefined;
      return val.length > max ? val.slice(0, max) : val;
    };
    await deps.store.updatePublicSettings({
      siteTitle: pick("siteTitle", 80),
      siteDescription: pick("siteDescription", 400),
      contactWhatsapp: pick("contactWhatsapp", 120),
      contactTelegram: pick("contactTelegram", 120),
      contactNote: pick("contactNote", 300),
      announcement: pick("announcement", 300),
      registrationOpen:
        typeof body.registrationOpen === "boolean"
          ? body.registrationOpen
          : undefined,
    });
    await deps.store.logEvent(
      "admin_settings_updated",
      "Admin memperbarui pengaturan situs",
    );
    return json(200, { ok: true, settings: await adminSettings(deps) });
  },
);

route(
  "POST",
  /^\/api\/admin\/password$/,
  "admin-auth",
  async ({ deps, body }) => {
    const current = typeof body.current === "string" ? body.current : "";
    const next = typeof body.next === "string" ? body.next : "";
    const stored = await deps.store.getSetting("admin_password_hash");
    if (!stored || !(await verifyPassword(current, stored))) {
      return fail(400, "Password saat ini salah.", "current");
    }
    if (next.length < 8) {
      return fail(400, "Password baru minimal 8 karakter.", "next");
    }
    await deps.store.setSetting(
      "admin_password_hash",
      await hashPassword(next),
    );
    await deps.store.logEvent(
      "admin_password_changed",
      "Admin mengganti password",
    );
    return json(200, { ok: true });
  },
);

route("GET", /^\/api\/admin\/events$/, "admin-auth", async ({ deps, url }) => {
  const rawLimit = Number(url.searchParams.get("limit") ?? 100);
  const limit = Number.isFinite(rawLimit) ? rawLimit : 100;
  const type = url.searchParams.get("type") ?? undefined;
  const [events, types] = await Promise.all([
    deps.store.listEvents(limit, type),
    deps.store.listEventTypes(),
  ]);
  return json(200, { ok: true, events, types });
});

route("DELETE", /^\/api\/admin\/events$/, "admin-auth", async ({ deps }) => {
  await deps.store.clearEvents();
  return json(200, { ok: true });
});

// ---------- Dispatcher ----------
export async function handleRequest(
  request: Request,
  deps: AppDeps,
): Promise<Response> {
  const url = new URL(request.url);
  const pathname =
    url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  if (!pathname.startsWith("/api")) {
    return fail(404, "Tidak ditemukan.");
  }
  const method = request.method.toUpperCase();
  const host = hostWithoutPort(
    request.headers.get("host") ?? url.host,
  ).toLowerCase();
  const mode = deps.config.hostModes[host] ?? null;

  const matched = routes.find(
    (r) => r.method === method && r.pattern.test(pathname),
  );
  if (!matched) return fail(404, "Endpoint tidak ditemukan.");

  const dual = deps.config.devDual && mode !== null;
  if (matched.access === "user" && mode !== "user" && !dual)
    return fail(404, "Tidak ditemukan.");
  if (
    (matched.access === "admin-open" || matched.access === "admin-auth") &&
    mode !== "admin" &&
    !dual
  ) {
    return fail(404, "Tidak ditemukan.");
  }
  if (
    !mode &&
    !(
      matched.access === "any" &&
      (pathname === "/api/setup/activate" || pathname === "/api/setup/check")
    )
  ) {
    return fail(404, "Host tidak dikenal.");
  }

  const auth = await buildAuthDeps(deps.config, deps.store);
  if (matched.access === "admin-auth") {
    if (
      !(await isAuthenticated(request.headers.get("cookie") ?? undefined, auth))
    ) {
      return fail(401, "Sesi berakhir. Silakan masuk lagi.");
    }
  }

  let body: Record<string, unknown> = {};
  if (method !== "GET" && method !== "HEAD" && method !== "DELETE") {
    const parsed = await readBody(request);
    if (!parsed.ok) return fail(400, "Body JSON tidak valid.");
    body = parsed.value;
  }

  const params = pathname.match(matched.pattern)?.slice(1) ?? [];
  try {
    return await matched.handler({
      request,
      url,
      deps,
      mode: mode ?? "user",
      ip: clientIp(request),
      params,
      body,
      auth,
    });
  } catch (err) {
    if (err instanceof SyntaxError) return fail(400, "Body JSON tidak valid.");
    console.error(err);
    return fail(500, "Terjadi kesalahan di server.");
  }
}

/** Adapter HTTP Node untuk dev server (Vite proxy) dan tes. */
export function createApp(deps: AppDeps): http.Server {
  return http.createServer(async (reqNode, res) => {
    try {
      const host = reqNode.headers.host ?? "localhost";
      const url = `http://${host}${reqNode.url ?? "/"}`;
      const method = reqNode.method ?? "GET";
      const headers = new Headers();
      for (const [key, value] of Object.entries(reqNode.headers)) {
        if (value === undefined) continue;
        headers.set(key, Array.isArray(value) ? value.join(", ") : value);
      }
      if (!headers.has("x-forwarded-for")) {
        headers.set(
          "x-forwarded-for",
          reqNode.socket.remoteAddress ?? "127.0.0.1",
        );
      }
      const chunks: Buffer[] = [];
      for await (const chunk of reqNode) chunks.push(chunk as Buffer);
      const hasBody =
        method !== "GET" && method !== "HEAD" && chunks.length > 0;
      const request = new Request(url, {
        method,
        headers,
        body: hasBody ? Buffer.concat(chunks) : undefined,
      });
      const response = await handleRequest(request, deps);
      res.statusCode = response.status;
      response.headers.forEach((value, key) => {
        if (key.toLowerCase() !== "set-cookie") res.setHeader(key, value);
      });
      const cookies = response.headers.getSetCookie?.() ?? [];
      if (cookies.length > 0) res.setHeader("set-cookie", cookies);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (err) {
      console.error(err);
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(
        JSON.stringify({ ok: false, error: "Terjadi kesalahan di server." }),
      );
    }
  });
}

function randomHex(bytes: number): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  let out = "";
  for (const b of buf) out += b.toString(16).padStart(2, "0");
  return out;
}

/** Inisialisasi awal: password admin, secret sesi, seed domain. Aman dipanggil berulang. */
export async function bootstrapStore(
  config: Config,
  store: Store,
  cf: CfClient,
): Promise<void> {
  const storedHash = await store.getSetting("admin_password_hash");
  const legacyHash =
    storedHash !== null && !isSupportedPasswordHash(storedHash);
  if (!storedHash || (legacyHash && config.adminPassword)) {
    if (config.adminPassword) {
      await store.setSetting(
        "admin_password_hash",
        await hashPassword(config.adminPassword),
      );
      if (legacyHash) {
        await store.logEvent(
          "admin_password_migrated",
          "Hash password admin format lama (scrypt dari VPS) diganti ke format Worker.",
        );
      }
    } else if (config.simulate) {
      await store.setSetting(
        "admin_password_hash",
        await hashPassword("admin"),
      );
    } else if (!legacyHash) {
      throw new Error(
        "LICENSE_ADMIN_PASSWORD wajib diisi saat pertama kali menjalankan server.",
      );
    }
  }
  if (!config.sessionSecret && !(await store.getSetting("session_secret"))) {
    await store.setSetting("session_secret", randomHex(32));
  }
  if ((await store.listDomains()).length === 0) {
    for (const [index, name] of config.seedDomains.entries()) {
      let zoneId: string | null = null;
      try {
        zoneId = await cf.findZoneId(name);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        await store.logEvent(
          "seed_warning",
          `Zona ${name} belum bisa dihubungi: ${reason}`,
        );
      }
      if (!(await store.getDomainByName(name)))
        await store.addDomain({ name, zoneId, sortOrder: index });
    }
    await store.logEvent(
      "seed_domains",
      `Domain awal ditambahkan: ${config.seedDomains.join(", ")}`,
    );
  }
}
