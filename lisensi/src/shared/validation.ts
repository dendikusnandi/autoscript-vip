export const LICENSE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const RESERVED_LABELS = new Set(['user', 'admins', 'admin', 'www', 'mail', 'ns', 'ns1', 'ns2', 'slowdns', 'dns']);

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/;
const DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

export function isValidDomainName(value: string): boolean {
  return DOMAIN_RE.test(value.trim().toLowerCase());
}

/** IPv4 publik; menolak private/loopback/link-local/CGNAT/reserved (RFC 6890). */
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

const NON_PUBLIC_IPV4_CIDRS: ReadonlyArray<readonly [base: number, prefix: number]> = [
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
  return ((ip & mask) >>> 0) === base;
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
  return !NON_PUBLIC_IPV4_CIDRS.some(([base, prefix]) => inIpv4Cidr(ip, base, prefix));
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
