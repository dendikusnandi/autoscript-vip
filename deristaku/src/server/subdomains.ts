import crypto from 'node:crypto';
import type {
  CreateSubdomainResult,
  GeneratedSubdomain,
  RemoveSubdomainResult,
  SubdomainListData,
} from '../shared/types.js';
import { CloudflareError, createCfClient, type CfClient, type CfDnsRecord, type CfRecordInput } from './cloudflare.js';
import type { ServiceDeps } from './entries.js';
import { defaultSlowdns, type SlowdnsManager, type SlowdnsPorts } from './slowdns.js';
import {
  WebSiteError,
  applyWebSiteConfig,
  ensureWebSiteDir,
  removeWebSiteDir,
  webSiteView,
} from './web-sites.js';

export class SubdomainError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
    this.name = 'SubdomainError';
  }
}

export interface SubdomainDeps extends ServiceDeps {
  slowdns?: SlowdnsManager;
}

const TTL_FIVE_MINUTES = 300;
const TTL_AUTO = 1;
const MAX_ATTEMPTS = 50;

function slowdnsFor(deps: SubdomainDeps): SlowdnsManager {
  return deps.slowdns ?? defaultSlowdns;
}

function cfFor(deps: SubdomainDeps, token: string): CfClient {
  if (deps.cfFactory) return deps.cfFactory(token);
  return createCfClient({ token, apiBase: deps.config.cfApiBase });
}

function requireCfToken(deps: SubdomainDeps): string {
  const token = deps.store.settings.cfToken;
  if (!token) {
    throw new SubdomainError('Token Cloudflare belum diisi. Buka Pengaturan panel lalu simpan token Cloudflare.');
  }
  return token;
}

function requireVpsIp(deps: SubdomainDeps): string {
  const ip = deps.store.settings.vpsIp;
  if (!ip) throw new SubdomainError('IP VPS belum diatur. Buka Pengaturan panel lalu isi IP VPS.');
  return ip;
}

async function resolveZone(deps: SubdomainDeps, cf: CfClient): Promise<{ id: string; name: string }> {
  const zoneName = deps.config.subdomainZone;
  const zone = await cf.findZoneByName(zoneName);
  if (!zone) {
    throw new SubdomainError(`Zona Cloudflare ${zoneName} tidak ditemukan di akun token ini.`);
  }
  return { id: zone.id, name: zone.name };
}

function errorMessage(err: unknown): string {
  if (err instanceof CloudflareError || err instanceof SubdomainError || err instanceof WebSiteError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

function originExpression(fqdn: string): string {
  return `(http.host eq "${fqdn}" and ssl)`;
}

export function normalizeCustomLabel(raw: string, zone: string): string {
  let value = String(raw ?? '').trim().toLowerCase();
  value = value.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');
  if (!value) throw new SubdomainError('Subdomain wajib diisi.');
  if (value === zone) throw new SubdomainError('Masukkan nama subdomain (contoh: vpnku), bukan domain utama.');
  if (value.endsWith(`.${zone}`)) value = value.slice(0, -(zone.length + 1));
  if (value.includes('.') && value.endsWith(`.${zone}`)) value = value.slice(0, -(zone.length + 1));

  const labels = value.split('.');
  const labelRe = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
  for (const label of labels) {
    if (!labelRe.test(label)) {
      throw new SubdomainError(
        'Format subdomain tidak valid. Gunakan huruf kecil, angka, dan tanda minus (contoh: vpnku atau vpn.sg).',
      );
    }
  }
  const fqdn = `${value}.${zone}`;
  if (fqdn.length > 253) throw new SubdomainError('Subdomain terlalu panjang (maksimal 253 karakter).');

  const first = labels[0] ?? '';
  if (first === 'dns' || first === 'www' || first === 'my') {
    throw new SubdomainError(`Awalan "${first}" dipakai sistem. Pilih nama lain.`);
  }
  if (/^free-\d{5}$/.test(value) || /^web\d{5}$/.test(value) || /^dns\.free-\d{5}$/.test(value)) {
    throw new SubdomainError('Nama free-XXXXX dan webXXXXX khusus hasil generate random. Pilih nama lain.');
  }
  return value;
}

async function findRecords(cf: CfClient, zoneId: string, name: string): Promise<CfDnsRecord[]> {
  return cf.listRecords(zoneId, name);
}

async function createOwnedRecord(
  cf: CfClient,
  zoneId: string,
  input: CfRecordInput,
): Promise<CfDnsRecord> {
  const existing = await findRecords(cf, zoneId, input.name);
  const sameType = existing.filter((r) => r.type === input.type);
  if (sameType.length > 0) {
    throw new SubdomainError(
      `Record ${input.type} untuk ${input.name} sudah ada di Cloudflare. Hapus dulu record tersebut atau pilih nama lain.`,
    );
  }
  const other = existing[0];
  if (other) {
    throw new SubdomainError(
      `Nama ${input.name} sudah dipakai record ${other.type}. Pilih nama lain atau hapus dulu di Cloudflare.`,
    );
  }
  return cf.createRecord(zoneId, input);
}

async function createNsRecord(cf: CfClient, zoneId: string, name: string, target: string): Promise<CfDnsRecord> {
  try {
    return await createOwnedRecord(cf, zoneId, {
      type: 'NS',
      name,
      content: target,
      proxied: false,
      ttl: TTL_FIVE_MINUTES,
    });
  } catch (err) {
    const message = errorMessage(err).toLowerCase();
    if (message.includes('ttl')) {
      return createOwnedRecord(cf, zoneId, { type: 'NS', name, content: target, proxied: false, ttl: TTL_AUTO });
    }
    throw err;
  }
}

async function rollbackRandom(
  deps: SubdomainDeps,
  cf: CfClient,
  zoneId: string,
  state: {
    recordIds: string[];
    originRuleRef: string | null;
    slowdnsNumber: string | null;
    slowdnsFqdn: string | null;
    webSiteId: string | null;
  },
): Promise<string[]> {
  const warnings: string[] = [];
  for (const id of [...state.recordIds].reverse()) {
    try {
      await cf.deleteRecord(zoneId, id);
    } catch (err) {
      warnings.push(`Gagal menghapus record sementara: ${errorMessage(err)}`);
    }
  }
  if (state.originRuleRef && cf.deleteOriginRule) {
    try {
      await cf.deleteOriginRule(zoneId, state.originRuleRef);
    } catch (err) {
      warnings.push(`Gagal menghapus origin rule sementara: ${errorMessage(err)}`);
    }
  }
  if (state.slowdnsNumber && state.slowdnsFqdn) {
    try {
      const w = await slowdnsFor(deps).remove(deps.config, state.slowdnsNumber, state.slowdnsFqdn);
      warnings.push(...w);
    } catch (err) {
      warnings.push(`Gagal membersihkan SlowDNS sementara: ${errorMessage(err)}`);
    }
  }
  if (state.webSiteId) {
    try {
      deps.store.deleteWebSite(state.webSiteId);
      removeWebSiteDir(deps.config, state.webSiteId);
      await applyWebSiteConfig(deps.store.listWebSites(), deps.config);
    } catch (err) {
      warnings.push(`Gagal membersihkan situs web sementara: ${errorMessage(err)}`);
    }
  }
  return warnings;
}

async function pickRandomNumber(deps: SubdomainDeps, cf: CfClient, zoneId: string, zone: string): Promise<string | null> {
  const usedNumbers = new Set(
    deps.store
      .listSubdomains()
      .map((s) => s.number)
      .filter((n): n is string => Boolean(n)),
  );

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const number = String(crypto.randomInt(1, 100_000)).padStart(5, '0');
    if (usedNumbers.has(number)) continue;
    const names = [`free-${number}.${zone}`, `dns.free-${number}.${zone}`, `web${number}.${zone}`];
    let conflict = false;
    for (const name of names) {
      const records = await findRecords(cf, zoneId, name);
      if (records.length > 0) {
        conflict = true;
        break;
      }
    }
    if (conflict) {
      usedNumbers.add(number);
      continue;
    }
    return number;
  }
  return null;
}

export async function createRandomSubdomain(deps: SubdomainDeps): Promise<CreateSubdomainResult> {
  const token = requireCfToken(deps);
  const vpsIp = requireVpsIp(deps);
  const zone = deps.config.subdomainZone;
  const randomUsed = deps.store.listSubdomains().filter((s) => s.kind === 'random').length;
  if (randomUsed >= deps.config.maxRandomSubdomains) {
    throw new SubdomainError(
      `Batas subdomain random tercapai (${deps.config.maxRandomSubdomains}). Hapus salah satu dulu untuk mengosongkan slot.`,
    );
  }

  const cf = cfFor(deps, token);
  const zoneInfo = await resolveZone(deps, cf);
  const warnings: string[] = [];

  const number = await pickRandomNumber(deps, cf, zoneInfo.id, zone);
  if (!number) {
    throw new SubdomainError('Tidak menemukan angka 5 digit yang masih kosong. Coba lagi beberapa saat.');
  }

  const mainLabel = `free-${number}`;
  const mainFqdn = `${mainLabel}.${zone}`;
  const slowdnsFqdn = `dns.${mainFqdn}`;
  const webLabel = `web${number}`;
  const webFqdn = `${webLabel}.${zone}`;
  const originRuleRef = deps.config.nginxHttpsPort !== 443 ? `deristaku_web_${number}` : null;

  const state = {
    recordIds: [] as string[],
    originRuleRef: null as string | null,
    slowdnsNumber: null as string | null,
    slowdnsFqdn: null as string | null,
    webSiteId: null as string | null,
  };
  const slowdns = slowdnsFor(deps);
  const slowdnsAvailable = slowdns.isAvailable(deps.config);
  let slowdnsPorts: SlowdnsPorts | null = null;

  try {
    // 1) A free-XXXXX -> IP VPS, abu-abu (DNS only), TTL 5 menit
    const aMain = await createOwnedRecord(cf, zoneInfo.id, {
      type: 'A',
      name: mainFqdn,
      content: vpsIp,
      proxied: false,
      ttl: TTL_FIVE_MINUTES,
    });
    state.recordIds.push(aMain.id);

    // 2) A webXXXXX -> IP VPS, orange (proxied) agar HTTPS Cloudflare aktif
    const aWeb = await createOwnedRecord(cf, zoneInfo.id, {
      type: 'A',
      name: webFqdn,
      content: vpsIp,
      proxied: true,
      ttl: TTL_AUTO,
    });
    state.recordIds.push(aWeb.id);

    // 3) Origin rule agar webXXXXX diarahkan ke port nginx origin
    if (originRuleRef && cf.ensureOriginRule) {
      state.originRuleRef = originRuleRef;
      await cf.ensureOriginRule(zoneInfo.id, {
        ref: originRuleRef,
        expression: originExpression(webFqdn),
        description: `Web Deristaku ${webFqdn}`,
        port: deps.config.nginxHttpsPort,
      });
    }

    // 4) Situs Web Deristaku + konfigurasi nginx
    const now = new Date().toISOString();
    const site = { id: webLabel, subdomain: webLabel, fqdn: webFqdn, createdAt: now, updatedAt: now };
    state.webSiteId = site.id;
    ensureWebSiteDir(deps.config, site);
    deps.store.insertWebSite(site);
    const applyResult = await applyWebSiteConfig(deps.store.listWebSites(), deps.config);
    if (!applyResult.ok) throw new SubdomainError(`Gagal menerapkan nginx Web Deristaku: ${applyResult.message}`);

    // 5) SlowDNS: NS dns.free-XXXXX + instance dnstt
    if (slowdnsAvailable) {
      const added = await slowdns.add(deps.config, number, slowdnsFqdn);
      state.slowdnsNumber = number;
      state.slowdnsFqdn = slowdnsFqdn;
      slowdnsPorts = added.ports;
      warnings.push(...added.warnings);
      const ns = await createNsRecord(cf, zoneInfo.id, slowdnsFqdn, mainFqdn);
      state.recordIds.push(ns.id);
    } else {
      warnings.push(
        `SlowDNS belum terpasang di VPS — record NS ${slowdnsFqdn} tidak dibuat. Jalankan menu SlowDNS lalu generate ulang.`,
      );
    }

    const record: GeneratedSubdomain = {
      id: crypto.randomUUID(),
      kind: 'random',
      number,
      zone,
      subdomain: mainLabel,
      fqdn: mainFqdn,
      slowdnsFqdn: slowdnsAvailable ? slowdnsFqdn : null,
      webFqdn,
      slowdnsPorts,
      webSiteId: site.id,
      cfRecordIds: [...state.recordIds],
      originRuleRef,
      createdAt: now,
    };
    deps.store.insertSubdomain(record);
    return { subdomain: record, warnings };
  } catch (err) {
    const rollbackWarnings = await rollbackRandom(deps, cf, zoneInfo.id, state);
    const detail = errorMessage(err);
    throw new SubdomainError(`${detail}${rollbackWarnings.length ? ` (catatan rollback: ${rollbackWarnings.join('; ')})` : ''}`);
  }
}

export async function createCustomSubdomain(deps: SubdomainDeps, rawLabel: string): Promise<CreateSubdomainResult> {
  const token = requireCfToken(deps);
  const vpsIp = requireVpsIp(deps);
  const zone = deps.config.subdomainZone;
  const label = normalizeCustomLabel(rawLabel, zone);
  const fqdn = `${label}.${zone}`;

  if (deps.store.listSubdomains().some((s) => s.fqdn === fqdn)) {
    throw new SubdomainError(`Subdomain ${fqdn} sudah ada di daftar.`);
  }

  const cf = cfFor(deps, token);
  const zoneInfo = await resolveZone(deps, cf);

  let record: CfDnsRecord;
  try {
    record = await createOwnedRecord(cf, zoneInfo.id, {
      type: 'A',
      name: fqdn,
      content: vpsIp,
      proxied: false,
      ttl: TTL_FIVE_MINUTES,
    });
  } catch (err) {
    throw new SubdomainError(errorMessage(err));
  }

  const now = new Date().toISOString();
  const saved: GeneratedSubdomain = {
    id: crypto.randomUUID(),
    kind: 'custom',
    number: null,
    zone,
    subdomain: label,
    fqdn,
    slowdnsFqdn: null,
    webFqdn: null,
    slowdnsPorts: null,
    webSiteId: null,
    cfRecordIds: [record.id],
    originRuleRef: null,
    createdAt: now,
  };
  deps.store.insertSubdomain(saved);
  return { subdomain: saved, warnings: [] };
}

export async function removeSubdomain(deps: SubdomainDeps, id: string): Promise<RemoveSubdomainResult> {
  const record = deps.store.getSubdomain(id);
  if (!record) throw new SubdomainError('Subdomain tidak ditemukan.', 404);
  const warnings: string[] = [];

  const token = deps.store.settings.cfToken;
  if (token && record.cfRecordIds.length > 0) {
    try {
      const cf = cfFor(deps, token);
      const zoneInfo = await resolveZone(deps, cf);
      for (const recordId of record.cfRecordIds) {
        try {
          await cf.deleteRecord(zoneInfo.id, recordId);
        } catch (err) {
          warnings.push(`Gagal menghapus record DNS ${recordId}: ${errorMessage(err)}`);
        }
      }
      if (record.originRuleRef && cf.deleteOriginRule) {
        try {
          await cf.deleteOriginRule(zoneInfo.id, record.originRuleRef);
        } catch (err) {
          warnings.push(`Gagal menghapus origin rule: ${errorMessage(err)}`);
        }
      }
    } catch (err) {
      warnings.push(`Cloudflare tidak bisa dihubungi: ${errorMessage(err)}`);
    }
  }

  if (record.number && record.slowdnsFqdn) {
    try {
      const w = await slowdnsFor(deps).remove(deps.config, record.number, record.slowdnsFqdn);
      warnings.push(...w);
    } catch (err) {
      warnings.push(`Gagal menghapus layanan SlowDNS: ${errorMessage(err)}`);
    }
  }

  if (record.webSiteId) {
    try {
      deps.store.deleteWebSite(record.webSiteId);
      removeWebSiteDir(deps.config, record.webSiteId);
      const applied = await applyWebSiteConfig(deps.store.listWebSites(), deps.config);
      if (!applied.ok) warnings.push(applied.message);
    } catch (err) {
      warnings.push(`Gagal menghapus situs web: ${errorMessage(err)}`);
    }
  }

  deps.store.deleteSubdomain(id);
  return { removed: record, warnings };
}

export function listSubdomainData(deps: SubdomainDeps): SubdomainListData {
  const settings = deps.store.settings;
  const subdomains = deps.store.listSubdomains();
  return {
    status: {
      zone: deps.config.subdomainZone,
      vpsIp: settings.vpsIp,
      cfConfigured: Boolean(settings.cfToken),
      maxRandom: deps.config.maxRandomSubdomains,
      randomUsed: subdomains.filter((s) => s.kind === 'random').length,
      slowdnsAvailable: slowdnsFor(deps).isAvailable(deps.config),
      simulate: deps.config.simulate,
    },
    subdomains,
    webSites: deps.store.listWebSites().map((site) => webSiteView(deps.config, site)),
  };
}
