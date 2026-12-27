import crypto from 'node:crypto';
import type { Entry, EntryInput, EntryView } from '../shared/types.js';
import { DEFAULT_ORIGIN_HTTPS_PORT, type Config } from './config.js';
import { CloudflareError, createCfClient, type CfClient, type CfRecordInput } from './cloudflare.js';
import { entryFqdn } from './entries-util.js';
import { applyNginxConfig } from './nginx.js';
import type { Store } from './store.js';
import { listListeningPorts } from './system.js';

export interface ServiceDeps {
  store: Store;
  config: Config;
  cfFactory?: (token: string) => CfClient;
}

function cfFor(deps: ServiceDeps, token: string): CfClient {
  if (deps.cfFactory) return deps.cfFactory(token);
  return createCfClient({ token, apiBase: deps.config.cfApiBase });
}

function errorMessage(err: unknown): string {
  if (err instanceof CloudflareError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

function desiredRecord(entry: Entry, vpsIp: string): CfRecordInput {
  return {
    type: 'A',
    name: entryFqdn(entry),
    content: vpsIp,
    proxied: entry.proxied,
    ttl: entry.proxied ? 1 : entry.ttl,
  };
}

async function deleteRemoteRecord(deps: ServiceDeps, entry: Entry, zoneName: string): Promise<string | null> {
  const token = deps.store.settings.cfToken;
  if (!token || !entry.cfRecordId) return null;
  const cf = cfFor(deps, token);
  try {
    const zone = await cf.findZoneByName(zoneName);
    if (!zone) return null;
    const records = await cf.listARecords(zone.id, entryFqdn(entry));
    const owned = records.find((r) => r.id === entry.cfRecordId);
    if (owned) await cf.deleteRecord(zone.id, owned.id);
    return null;
  } catch (err) {
    return errorMessage(err);
  }
}

function originRuleRef(entryId: string): string {
  return `deristaku_${entryId.replace(/-/g, '')}`;
}

function originPortOverride(port: number): number | null {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return port === DEFAULT_ORIGIN_HTTPS_PORT ? null : port;
}

async function ensureOriginRouting(
  deps: ServiceDeps,
  cf: CfClient,
  zoneId: string,
  entry: Entry,
  warnings: string[],
): Promise<void> {
  if (!cf.ensureOriginRule) return;
  const port = originPortOverride(deps.config.nginxHttpsPort);
  if (port === null) return;
  const fqdn = entryFqdn(entry);
  try {
    if (cf.ensureZoneSsl) {
      const ssl = await cf.ensureZoneSsl(zoneId);
      if (ssl.mode === 'strict') {
        warnings.push(
          `SSL/TLS zona ${entry.zone} mode Strict; ubah ke Full agar sertifikat origin Deristaku diterima Cloudflare.`,
        );
      }
    }
    await cf.ensureOriginRule(zoneId, {
      ref: originRuleRef(entry.id),
      expression: `(http.host eq "${fqdn}" and ssl)`,
      description: `Deristaku: ${fqdn} -> port ${port}`,
      port,
    });
  } catch (err) {
    warnings.push(
      `Aturan origin Cloudflare untuk ${fqdn} gagal dibuat: ${errorMessage(err)}. Pastikan token punya izin Origin Rules:Edit dan Zone Settings:Edit.`,
    );
  }
}

async function deleteOriginRouting(deps: ServiceDeps, entry: Entry, zoneName: string): Promise<string | null> {
  const token = deps.store.settings.cfToken;
  if (!token) return null;
  const cf = cfFor(deps, token);
  if (!cf.deleteOriginRule) return null;
  try {
    const zone = await cf.findZoneByName(zoneName);
    if (!zone) return null;
    await cf.deleteOriginRule(zone.id, originRuleRef(entry.id));
    return null;
  } catch (err) {
    return errorMessage(err);
  }
}

async function syncDns(deps: ServiceDeps, entry: Entry, warnings: string[]): Promise<Entry> {
  const settings = deps.store.settings;
  const now = new Date().toISOString();
  if (!settings.cfToken) {
    return { ...entry, dnsStatus: 'unconfigured', dnsError: null, updatedAt: now };
  }

  const cf = cfFor(deps, settings.cfToken);
  const fqdn = entryFqdn(entry);
  const desired = desiredRecord(entry, settings.vpsIp);

  try {
    const zone = await cf.findZoneByName(entry.zone);
    if (!zone) {
      throw new CloudflareError(`Zone ${entry.zone} tidak ditemukan di akun Cloudflare yang terhubung.`);
    }

    const sameName = await cf.listARecords(zone.id, fqdn);
    const owned = entry.cfRecordId ? sameName.find((r) => r.id === entry.cfRecordId) : undefined;
    const target = owned ?? sameName[0];
    if (target) {
      if (!owned && target.content !== settings.vpsIp) {
        throw new CloudflareError(
          `Record DNS ${fqdn} sudah ada dan mengarah ke ${target.content}. Ubah ke ${settings.vpsIp} atau hapus dulu di dashboard Cloudflare.`,
        );
      }
      const updated = await cf.updateRecord(zone.id, target.id, desired);
      await ensureOriginRouting(deps, cf, zone.id, entry, warnings);
      return { ...entry, cfRecordId: updated.id, dnsStatus: 'synced', dnsError: null, updatedAt: now };
    }

    const created = await cf.createRecord(zone.id, desired);
    await ensureOriginRouting(deps, cf, zone.id, entry, warnings);
    return { ...entry, cfRecordId: created.id, dnsStatus: 'synced', dnsError: null, updatedAt: now };
  } catch (err) {
    return { ...entry, dnsStatus: 'error', dnsError: errorMessage(err), updatedAt: now };
  }
}

async function applyRouting(deps: ServiceDeps, warnings: string[]): Promise<void> {
  const result = await applyNginxConfig(deps.store.listEntries(), deps.config);
  for (const e of deps.store.listEntries()) {
    const active = e.enabled && result.ok;
    if (e.nginxActive !== active) deps.store.replaceEntry({ ...e, nginxActive: active });
  }
  if (!result.ok) warnings.push(result.message);
}

export async function createEntry(deps: ServiceDeps, input: EntryInput): Promise<{ entry: Entry; warnings: string[] }> {
  const warnings: string[] = [];
  const now = new Date().toISOString();
  const entry: Entry = {
    id: crypto.randomUUID(),
    ...input,
    ttl: input.proxied ? 1 : input.ttl ?? 300,
    cfRecordId: null,
    dnsStatus: 'pending',
    dnsError: null,
    nginxActive: false,
    createdAt: now,
    updatedAt: now,
  };
  deps.store.insertEntry(entry);
  const synced = await syncDns(deps, entry, warnings);
  deps.store.replaceEntry(synced);
  await applyRouting(deps, warnings);
  collectEntryWarnings(synced, warnings);
  return { entry: deps.store.getEntry(entry.id) ?? synced, warnings };
}

export async function updateEntry(
  deps: ServiceDeps,
  id: string,
  input: EntryInput,
): Promise<{ entry: Entry; warnings: string[] } | null> {
  const prev = deps.store.getEntry(id);
  if (!prev) return null;
  const warnings: string[] = [];
  let cfRecordId = prev.cfRecordId;

  const moved = prev.zone !== input.zone || entryFqdn(prev) !== entryFqdn({ subdomain: input.subdomain, zone: input.zone });
  if (moved) {
    const ruleWarn = await deleteOriginRouting(deps, prev, prev.zone);
    if (ruleWarn) warnings.push(`Aturan origin lama ${entryFqdn(prev)} gagal dihapus: ${ruleWarn}`);
  }
  if (moved && prev.cfRecordId) {
    const warn = await deleteRemoteRecord(deps, prev, prev.zone);
    if (warn) warnings.push(`Record lama ${entryFqdn(prev)} gagal dihapus: ${warn}`);
    cfRecordId = null;
  }

  const next: Entry = {
    ...prev,
    ...input,
    ttl: input.proxied ? 1 : input.ttl ?? 300,
    cfRecordId,
    updatedAt: new Date().toISOString(),
  };
  deps.store.replaceEntry(next);

  const synced = await syncDns(deps, next, warnings);
  deps.store.replaceEntry(synced);
  await applyRouting(deps, warnings);
  collectEntryWarnings(synced, warnings);
  return { entry: deps.store.getEntry(id) ?? synced, warnings };
}

export async function removeEntry(deps: ServiceDeps, id: string): Promise<{ removed: boolean; warnings: string[] }> {
  const entry = deps.store.getEntry(id);
  if (!entry) return { removed: false, warnings: [] };
  const warnings: string[] = [];
  if (deps.store.settings.cfToken) {
    const ruleWarn = await deleteOriginRouting(deps, entry, entry.zone);
    if (ruleWarn) warnings.push(`Aturan origin mungkin belum terhapus: ${ruleWarn}`);
  }
  if (entry.cfRecordId && deps.store.settings.cfToken) {
    const warn = await deleteRemoteRecord(deps, entry, entry.zone);
    if (warn) warnings.push(`Record DNS mungkin belum terhapus: ${warn}`);
  } else if (entry.cfRecordId) {
    warnings.push('Token Cloudflare belum diatur, record DNS tidak dihapus otomatis.');
  }
  deps.store.deleteEntry(id);
  await applyRouting(deps, warnings);
  return { removed: true, warnings };
}

export async function syncEntry(deps: ServiceDeps, id: string): Promise<{ entry: Entry | null; warnings: string[] }> {
  const entry = deps.store.getEntry(id);
  if (!entry) return { entry: null, warnings: [] };
  const warnings: string[] = [];
  const synced = await syncDns(deps, entry, warnings);
  deps.store.replaceEntry(synced);
  await applyRouting(deps, warnings);
  collectEntryWarnings(synced, warnings);
  return { entry: deps.store.getEntry(id) ?? synced, warnings };
}

export async function listEntryViews(deps: ServiceDeps): Promise<EntryView[]> {
  const listening = new Set((await listListeningPorts()).map((p) => p.port));
  return deps.store.listEntries().map((e) => ({
    ...e,
    fqdn: entryFqdn(e),
    url: `${e.proxied ? 'https' : 'http'}://${entryFqdn(e)}`,
    portListening: listening.has(e.port),
  }));
}

function collectEntryWarnings(entry: Entry, warnings: string[]): void {
  if (entry.dnsStatus === 'error' && entry.dnsError) {
    warnings.push(entry.dnsError);
  } else if (entry.dnsStatus === 'unconfigured') {
    warnings.push('Token Cloudflare belum diatur, record DNS belum dibuat. Atur di menu Pengaturan.');
  }
}
