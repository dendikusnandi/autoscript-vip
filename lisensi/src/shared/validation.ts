export const LICENSE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const RESERVED_LABELS = new Set(['user', 'admins', 'admin', 'www', 'mail', 'ns', 'ns1', 'ns2', 'slowdns', 'dns']);

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/;
const DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

export function isValidDomainName(value: string): boolean {
  return DOMAIN_RE.test(value.trim().toLowerCase());
}

/** IPv4 publik; menolak private/loopback/link-local/CGNAT/reserved. */
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isValidPublicIpv4(value: string): boolean {
  const match = IPV4_RE.exec(value.trim());
  if (!match) return false;
  const nums: number[] = [];
  for (const part of match.slice(1)) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return false;
    const n = Number(part);
    if (n > 255) return false;
    nums.push(n);
  }
  const [a, b] = nums as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (nums[2] === 0 || nums[2] === 2)) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a >= 224) return false;
  return true;
}

/** Label subdomain: huruf kecil, angka, tanda hubung; tanpa awalan ns-. */
export function normalizeSubdomain(value: string): string {
  return value.trim().toLowerCase().replace(/\.+$/, '');
}

export function validateSubdomainLabel(value: string): string | null {
  const label = normalizeSubdomain(value);
  if (!label) return 'Subdomain wajib diisi.';
  if (label.includes('.')) return 'Cukup isi satu label subdomain (contoh: sg), bukan domain lengkap.';
  if (!LABEL_RE.test(label)) {
    return 'Subdomain 1–30 karakter: huruf kecil, angka, tanda hubung, tidak diawali/diakhiri tanda hubung.';
  }
  if (label.startsWith('ns-')) return 'Subdomain tidak boleh diawali "ns-" (dipakai untuk NS SlowDNS).';
  if (RESERVED_LABELS.has(label)) return `Subdomain "${label}" dicadangkan sistem; pilih nama lain.`;
  return null;
}

export function fqdnFor(subdomain: string, domain: string): string {
  return `${normalizeSubdomain(subdomain)}.${domain.trim().toLowerCase()}`;
}

/** NS SlowDNS: ns- + FQDN subdomain. sg.own.web.id -> ns-sg.own.web.id */
export function nsFqdnFor(fqdn: string): string {
  return `ns-${fqdn.trim().toLowerCase()}`;
}

export function normalizeLicenseCode(value: string): string {
  const raw = value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!raw.startsWith('DRS')) return raw;
  const body = raw.slice(3);
  const groups = body.match(/.{1,4}/g) ?? [];
  return ['DRS', ...groups].join('-');
}

export function isValidLicenseCode(value: string): boolean {
  const code = normalizeLicenseCode(value);
  return /^DRS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code);
}

export function hostWithoutPort(hostHeader: string | undefined): string {
  if (!hostHeader) return '';
  const host = hostHeader.trim().toLowerCase();
  if (host.startsWith('[')) return host.replace(/^\[([^\]]+)\](?::\d+)?$/, '$1');
  return host.split(':')[0] ?? '';
}
