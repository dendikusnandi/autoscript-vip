import type { Entry, EntryInput } from '../shared/types.js';

export function entryFqdn(entry: Pick<Entry, 'subdomain' | 'zone'>): string {
  return entry.subdomain ? `${entry.subdomain}.${entry.zone}` : entry.zone;
}

export function entryUrl(entry: Pick<Entry, 'subdomain' | 'zone' | 'port'>, vpsIp: string): string {
  const fqdn = entryFqdn(entry);
  return `https://${fqdn} (port ${entry.port}, IP ${vpsIp})`;
}

const ZONE_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export interface ValidationResult {
  ok: boolean;
  error?: string;
  value?: EntryInput;
}

export function validateEntryInput(raw: unknown, existing: Entry[], ignoreId?: string): ValidationResult {
  if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'Data tidak valid.' };
  const body = raw as Record<string, unknown>;

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const zone = typeof body.zone === 'string' ? body.zone.trim().toLowerCase().replace(/\.$/, '') : '';
  let subdomain = typeof body.subdomain === 'string' ? body.subdomain.trim().toLowerCase().replace(/\.$/, '') : '';
  const port = typeof body.port === 'number' ? body.port : Number(body.port);
  const proxied = body.proxied === true;
  const rawTtl = body.ttl === undefined || body.ttl === null || body.ttl === '' ? undefined : Number(body.ttl);
  const ttl = proxied ? 1 : rawTtl ?? 300;
  const enabled = body.enabled !== false;
  const notes = typeof body.notes === 'string' ? body.notes.trim() : '';

  if (name.length < 1 || name.length > 60) return { ok: false, error: 'Nama wajib diisi (maksimal 60 karakter).' };
  if (!ZONE_RE.test(zone)) return { ok: false, error: 'Domain/zone tidak valid. Contoh: dendikusnandi.my.id' };
  if (subdomain === '@') subdomain = '';
  if (subdomain) {
    if (subdomain.includes('.')) {
      if (subdomain.length > 100 || !subdomain.split('.').every((l) => LABEL_RE.test(l))) {
        return { ok: false, error: 'Subdomain tidak valid. Gunakan huruf kecil, angka, dan tanda hubung.' };
      }
    } else if (!LABEL_RE.test(subdomain)) {
      return { ok: false, error: 'Subdomain tidak valid. Gunakan huruf kecil, angka, dan tanda hubung.' };
    }
  }
  const fqdn = subdomain ? `${subdomain}.${zone}` : zone;
  if (fqdn.length > 253) return { ok: false, error: 'Nama domain terlalu panjang.' };

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'Port harus angka bulat 1 sampai 65535.' };
  }
  if (!proxied && (!Number.isInteger(ttl) || (ttl !== 1 && (ttl < 60 || ttl > 86400)))) {
    return { ok: false, error: 'TTL mode abu-abu harus Auto (1) atau 60–86400 detik.' };
  }
  if (notes.length > 300) return { ok: false, error: 'Catatan maksimal 300 karakter.' };

  const duplicate = existing.find((e) => e.id !== ignoreId && entryFqdn(e) === fqdn);
  if (duplicate) {
    return { ok: false, error: `Subdomain ${fqdn} sudah dipakai oleh mapping "${duplicate.name}".` };
  }

  return { ok: true, value: { name, zone, subdomain, port, proxied, ttl, enabled, notes } };
}
