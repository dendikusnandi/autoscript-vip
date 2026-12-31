export const LICENSE_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const RESERVED_LABELS = new Set([
  "user",
  "admins",
  "admin",
  "www",
  "mail",
  "ns",
  "ns1",
  "ns2",
  "slowdns",
  "dns",
]);

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/;
const DOMAIN_RE =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

export function isValidDomainName(value: string): boolean {
  return DOMAIN_RE.test(value.trim().toLowerCase());
}

/** IPv4 publik; menolak private/loopback/link-local/CGNAT/reserved (RFC 6890). */
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

const NON_PUBLIC_IPV4_CIDRS: ReadonlyArray<
  readonly [base: number, prefix: number]
> = [
  [0x00000000, 8], // 0.0.0.0/8 "this network"
  [0x0a000000, 8], // 10.0.0.0/8 private
  [0x64400000, 10], // 100.64.0.0/10 CGNAT
  [0x7f000000, 8], // 127.0.0.0/8 loopback
  [0xa9fe0000, 16], // 169.254.0.0/16 link-local
  [0xac100000, 12], // 172.16.0.0/12 private
  [0xc0000000, 24], // 192.0.0.0/24 IETF protocol assignments
  [0xc0000200, 24], // 192.0.2.0/24 documentation
  [0xc0a80000, 16], // 192.168.0.0/16 private
  [0xc6120000, 15], // 198.18.0.0/15 benchmarking
  [0xe0000000, 4], // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
];

function ipv4ToInt(octets: number[]): number {
  return octets.reduce((acc, n) => ((acc << 8) | n) >>> 0, 0);
}

function inIpv4Cidr(ip: number, base: number, prefix: number): boolean {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ip & mask) >>> 0 === base;
}

export function isValidPublicIpv4(value: string): boolean {
  const match = IPV4_RE.exec(value.trim());
  if (!match) return false;
  const octets: number[] = [];
  for (const part of match.slice(1)) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return false;
    const n = Number(part);
    if (n > 255) return false;
    octets.push(n);
  }
  const ip = ipv4ToInt(octets);
  return !NON_PUBLIC_IPV4_CIDRS.some(([base, prefix]) =>
    inIpv4Cidr(ip, base, prefix),
  );
}

/** Label subdomain: huruf kecil, angka, tanda hubung; tanpa awalan ns-. */
export function normalizeSubdomain(value: string): string {
  return value.trim().toLowerCase().replace(/\.+$/, "");
}

export function validateSubdomainLabel(value: string): string | null {
  const label = normalizeSubdomain(value);
  if (!label) return "Subdomain wajib diisi.";
  if (label.includes("."))
    return "Cukup isi satu label subdomain (contoh: sg), bukan domain lengkap.";
  if (!LABEL_RE.test(label)) {
    return "Subdomain 1–30 karakter: huruf kecil, angka, tanda hubung, tidak diawali/diakhiri tanda hubung.";
  }
  if (label.startsWith("ns-"))
    return 'Subdomain tidak boleh diawali "ns-" (dipakai untuk nameserver).';
  if (RESERVED_LABELS.has(label))
    return `Subdomain "${label}" dicadangkan sistem; pilih nama lain.`;
  return null;
}

export function fqdnFor(subdomain: string, domain: string): string {
  return `${normalizeSubdomain(subdomain)}.${domain.trim().toLowerCase()}`;
}

/** Nameserver tunnel: ns- + FQDN subdomain. sg.own.web.id -> ns-sg.own.web.id */
export function nsFqdnFor(fqdn: string): string {
  return `ns-${fqdn.trim().toLowerCase()}`;
}

export function normalizeLicenseCode(value: string): string {
  const raw = value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  if (!raw.startsWith("DRS")) return raw;
  const body = raw.slice(3);
  const groups = body.match(/.{1,4}/g) ?? [];
  return ["DRS", ...groups].join("-");
}

export function isValidLicenseCode(value: string): boolean {
  const code = normalizeLicenseCode(value);
  return /^DRS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code);
}

export function hostWithoutPort(hostHeader: string | undefined): string {
  if (!hostHeader) return "";
  const host = hostHeader.trim().toLowerCase();
  if (host.startsWith("["))
    return host.replace(/^\[([^\]]+)\](?::\d+)?$/, "$1");
  return host.split(":")[0] ?? "";
}

export const FREE_EXPIRY_DAYS = 7;
export const CLIENT_NAME_MIN = 3;
export const CLIENT_NAME_MAX = 32;

/** Nama klien: huruf kecil dan angka saja; spasi/simbol dibuang. "Dendi Kusnandi" -> "dendikusnandi". */
export function sanitizeClientName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, CLIENT_NAME_MAX);
}

export function validateClientName(value: string): string | null {
  const name = sanitizeClientName(value);
  if (!name)
    return "Nama klien wajib diisi (huruf kecil dan angka, tanpa spasi).";
  if (name.length < CLIENT_NAME_MIN)
    return `Nama klien minimal ${CLIENT_NAME_MIN} karakter.`;
  return null;
}

export const EXPIRY_UNITS = [
  "minutes",
  "hours",
  "days",
  "weeks",
  "months",
  "years",
] as const;
export type ExpiryUnit = (typeof EXPIRY_UNITS)[number];
export const EXPIRY_UNIT_LABELS: Readonly<Record<ExpiryUnit, string>> = {
  minutes: "Menit",
  hours: "Jam",
  days: "Hari",
  weeks: "Minggu",
  months: "Bulan",
  years: "Tahun",
};

export function isExpiryUnit(value: unknown): value is ExpiryUnit {
  return (
    typeof value === "string" &&
    (EXPIRY_UNITS as readonly string[]).includes(value)
  );
}

export function validateExpiryDuration(
  value: unknown,
  unit: unknown,
): string | null {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 9999
  ) {
    return "Durasi harus angka bulat 1 sampai 9999.";
  }
  if (!isExpiryUnit(unit)) return "Satuan waktu tidak valid.";
  return null;
}

export function addDuration(base: Date, value: number, unit: ExpiryUnit): Date {
  const d = new Date(base.getTime());
  switch (unit) {
    case "minutes":
      d.setTime(d.getTime() + value * 60_000);
      break;
    case "hours":
      d.setTime(d.getTime() + value * 3_600_000);
      break;
    case "days":
      d.setTime(d.getTime() + value * 86_400_000);
      break;
    case "weeks":
      d.setTime(d.getTime() + value * 7 * 86_400_000);
      break;
    case "months": {
      const day = d.getUTCDate();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() + value);
      const lastDay = new Date(
        Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
      ).getUTCDate();
      d.setUTCDate(Math.min(day, lastDay));
      break;
    }
    case "years": {
      const day = d.getUTCDate();
      const month = d.getUTCMonth();
      d.setUTCDate(1);
      d.setUTCFullYear(d.getUTCFullYear() + value);
      d.setUTCMonth(month);
      const lastDay = new Date(
        Date.UTC(d.getUTCFullYear(), month + 1, 0),
      ).getUTCDate();
      d.setUTCDate(Math.min(day, lastDay));
      break;
    }
  }
  return d;
}

export function isExpiredAt(
  expiresAt: string | null | undefined,
  lifetime: boolean,
  now = Date.now(),
): boolean {
  if (lifetime) return false;
  if (!expiresAt) return false;
  const t = Date.parse(expiresAt);
  return Number.isFinite(t) && t <= now;
}

/** Subdomain sendiri (metode custom): FQDN lengkap minimal 3 label, contoh sg.domainanda.com. */
export function validateCustomFqdn(value: string): string | null {
  const fqdn = normalizeSubdomain(value);
  if (!fqdn) return "Subdomain wajib diisi (contoh: sg.domainanda.com).";
  if (!isValidDomainName(fqdn))
    return "Format subdomain tidak valid. Contoh: sg.domainanda.com";
  if (fqdn.split(".").length < 3)
    return "Isi subdomain lengkap minimal 3 bagian. Contoh: sg.domainanda.com";
  if (fqdn.startsWith("ns-"))
    return 'Subdomain tidak boleh diawali "ns-" (dipakai untuk nameserver).';
  return null;
}

export function validateCustomNs(value: string, fqdn: string): string | null {
  const ns = normalizeSubdomain(value);
  if (!ns) return "NS wajib diisi (contoh: ns-sg.domainanda.com).";
  if (!isValidDomainName(ns))
    return "Format NS tidak valid. Contoh: ns-sg.domainanda.com";
  if (ns === normalizeSubdomain(fqdn))
    return "NS tidak boleh sama dengan subdomain.";
  return null;
}

export const PAYMENT_METHOD_TYPES = ["ewallet", "bank", "qris"] as const;
export type PaymentMethodType = (typeof PAYMENT_METHOD_TYPES)[number];

export function isPaymentMethodType(value: string): value is PaymentMethodType {
  return (PAYMENT_METHOD_TYPES as readonly string[]).includes(value);
}

export const PAYMENT_TYPE_LABELS: Record<PaymentMethodType, string> = {
  ewallet: "E-Wallet",
  bank: "Transfer Bank",
  qris: "QRIS",
};

/** Harga default VIP (Rupiah); admin bisa mengubah semuanya lewat panel admin. */
export const DEFAULT_VIP_PRICES: Record<ExpiryUnit, number> = {
  minutes: 500,
  hours: 2000,
  days: 5000,
  weeks: 25000,
  months: 75000,
  years: 500000,
};
export const DEFAULT_VIP_LIFETIME_PRICE = 1000000;
export const DEFAULT_FREE_EXPIRY_VALUE = 7;
export const DEFAULT_FREE_EXPIRY_UNIT: ExpiryUnit = "days";

export function computeVipPrice(
  expiry:
    | { kind: "lifetime" }
    | { kind: "duration"; value: number; unit: ExpiryUnit },
  prices: Record<ExpiryUnit, number>,
  lifetimePrice: number,
): number {
  if (expiry.kind === "lifetime") return Math.max(0, Math.trunc(lifetimePrice));
  const unitPrice = prices[expiry.unit] ?? 0;
  return Math.max(0, Math.trunc(unitPrice * expiry.value));
}

export const ACCOUNT_PASSWORD_MIN = 8;
export const ACCOUNT_PASSWORD_MAX = 128;

export function validateAccountPassword(value: string): string | null {
  if (value.length < ACCOUNT_PASSWORD_MIN)
    return `Password minimal ${ACCOUNT_PASSWORD_MIN} karakter.`;
  if (value.length > ACCOUNT_PASSWORD_MAX)
    return `Password maksimal ${ACCOUNT_PASSWORD_MAX} karakter.`;
  return null;
}
