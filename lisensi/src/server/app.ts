import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { hasCloudflareAuth, type Config } from './config.js';
import type { CfClient } from './cloudflare.js';
import { CloudflareError } from './cloudflare.js';
import { DnsConflictError, assertDnsAvailable, ensureLicenseDns, removeLicenseDns } from './dns.js';
import { RateLimiter, clearSessionCookie, createSessionToken, hashPassword, isAuthenticated, sessionCookie, verifyPassword, type AuthDeps } from './auth.js';
import type { Store } from './store.js';
import {
  fqdnFor,
  hostWithoutPort,
  isValidDomainName,
  isValidLicenseCode,
  isValidPublicIpv4,
  normalizeLicenseCode,
  normalizeSubdomain,
  nsFqdnFor,
  validateSubdomainLabel,
} from '../shared/validation.js';
import type {
  ActivateResult,
  AdminSettings,
  ApiError,
  LicenseInfo,
  LicenseStatus,
  MetaResponse,
  PublicLicenseResult,
} from '../shared/types.js';

export interface AppDeps {
  config: Config;
  store: Store;
  cf: CfClient;
}

const SESSION_DAYS = 5;

type Mode = 'user' | 'admin';

function nowIso(): string {
  return new Date().toISOString();
}

function clientIp(req: Request): string {
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf.trim()) return cf.trim();
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0]!.trim();
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

function fail(res: Response, status: number, error: string, field?: string): void {
  const body: ApiError = field ? { ok: false, error, field } : { ok: false, error };
  res.status(status).json(body);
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
  };
}

interface ParsedLicenseInput {
  ip: string;
  domain: string;
  subdomain: string;
  fqdn: string;
  nsFqdn: string;
  notes: string;
}

function parseLicenseInput(
  body: unknown,
  store: Store,
  opts: { requireActiveDomain: boolean },
): { ok: true; value: ParsedLicenseInput } | { ok: false; error: string; field?: string } {
  const input = (body ?? {}) as Record<string, unknown>;
  const ip = typeof input.ip === 'string' ? input.ip.trim() : '';
  if (!ip) return { ok: false, error: 'IP VPS wajib diisi.', field: 'ip' };
  if (!isValidPublicIpv4(ip)) {
    return { ok: false, error: 'Format IP VPS tidak valid (contoh: 203.0.113.10).', field: 'ip' };
  }

  const domain = typeof input.domain === 'string' ? input.domain.trim().toLowerCase() : '';
  if (!domain) return { ok: false, error: 'Domain wajib dipilih.', field: 'domain' };
  const domainRow = store.getDomainByName(domain);
  if (!domainRow || !isValidDomainName(domain)) {
    return { ok: false, error: 'Domain tidak tersedia.', field: 'domain' };
  }
  if (opts.requireActiveDomain && !domainRow.active) {
    return { ok: false, error: 'Domain sedang tidak aktif.', field: 'domain' };
  }

  const rawSub = typeof input.subdomain === 'string' ? input.subdomain : '';
  const subError = validateSubdomainLabel(rawSub);
  if (subError) return { ok: false, error: subError, field: 'subdomain' };
  const subdomain = normalizeSubdomain(rawSub);
  const fqdn = fqdnFor(subdomain, domain);
  const nsFqdn = nsFqdnFor(fqdn);

  const notes = typeof input.notes === 'string' ? input.notes.trim().slice(0, 500) : '';
  return { ok: true, value: { ip, domain, subdomain, fqdn, nsFqdn, notes } };
}

async function resolveZoneId(store: Store, cf: CfClient, config: Config, name: string): Promise<string> {
  const row = store.getDomainByName(name);
  if (row?.zoneId) return row.zoneId;
  if (!config.simulate && !hasCloudflareAuth(config)) {
    throw new CloudflareError('Token Cloudflare belum diatur di server.');
  }
  const zoneId = await cf.findZoneId(name);
  if (row) store.updateDomain(row.id, { zoneId });
  return zoneId;
}

export function createApp(deps: AppDeps): Express {
  const { config, store, cf } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '32kb' }));

  const authDeps: AuthDeps = {
    getSecret: () => config.sessionSecret || store.getSetting('session_secret') || '',
    sessionDays: SESSION_DAYS,
  };

  const publicLimit = new RateLimiter(10, 10 * 60_000);
  const setupLimit = new RateLimiter(30, 60_000);
  const loginLimit = new RateLimiter(10, 10 * 60_000);

  function modeFor(req: Request): Mode | null {
    const host = hostWithoutPort(req.headers.host);
    if (host === config.adminHost) return 'admin';
    if (host === config.userHost) return 'user';
    if (config.allowLocalHosts) {
      if (host === 'admin.localhost') return 'admin';
      if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return 'user';
    }
    return null;
  }

  function adminSettings(): AdminSettings {
    return {
      ...store.getPublicSettings(),
      adminPasswordSet: Boolean(store.getSetting('admin_password_hash')),
      cloudflareConfigured: hasCloudflareAuth(config) && !config.simulate,
      simulate: config.simulate,
    };
  }

  const modeAdminOnly = (req: Request, res: Response, next: NextFunction): void => {
    if (modeFor(req) !== 'admin') {
      fail(res, 404, 'Tidak ditemukan.');
      return;
    }
    next();
  };

  const requireAdmin = (req: Request, res: Response, next: NextFunction): void => {
    if (!isAuthenticated(req, authDeps)) {
      fail(res, 401, 'Sesi berakhir. Silakan masuk lagi.');
      return;
    }
    next();
  };

  // ---------- Meta ----------
  app.get('/api/meta', (req, res) => {
    const mode = modeFor(req);
    if (!mode) {
      fail(res, 404, 'Host tidak dikenal.');
      return;
    }
    const settings = store.getPublicSettings();
    const body: MetaResponse = {
      mode,
      settings,
      domains: store
        .listDomains(true)
        .filter((d) => (mode === 'admin' ? true : d.active))
        .map((d) => ({ name: d.name })),
    };
    res.json({ ok: true, ...body });
  });

  // ---------- Public (user web) ----------
  app.post('/api/public/licenses', async (req, res) => {
    if (modeFor(req) !== 'user') {
      fail(res, 404, 'Tidak ditemukan.');
      return;
    }
    const ipKey = clientIp(req);
    if (!publicLimit.take(ipKey)) {
      fail(res, 429, 'Terlalu banyak percobaan. Coba lagi beberapa menit lagi.');
      return;
    }
    const settings = store.getPublicSettings();
    if (!settings.registrationOpen) {
      fail(res, 403, 'Pendaftaran lisensi sedang ditutup. Hubungi admin.');
      return;
    }
    const parsed = parseLicenseInput(req.body, store, { requireActiveDomain: true });
    if (!parsed.ok) {
      fail(res, 400, parsed.error, parsed.field);
      return;
    }
    const input = parsed.value;

    const byIp = store.getLicenseByIp(input.ip);
    if (byIp) {
      fail(
        res,
        409,
        'IP VPS ini sudah memiliki lisensi dan tidak bisa diubah lagi. Gunakan kode lisensi yang sudah dibuat.',
        'ip',
      );
      return;
    }
    if (store.getLicenseByFqdn(input.fqdn) || store.getLicenseByNsFqdn(input.nsFqdn)) {
      fail(res, 409, `Subdomain ${input.fqdn} sudah dipakai lisensi lain.`, 'subdomain');
      return;
    }

    try {
      const zoneId = await resolveZoneId(store, cf, config, input.domain);
      await assertDnsAvailable(cf, zoneId, { fqdn: input.fqdn, nsFqdn: input.nsFqdn, ip: input.ip });
      const lic = store.createLicense({
        ip: input.ip,
        domain: input.domain,
        subdomain: input.subdomain,
        fqdn: input.fqdn,
        nsFqdn: input.nsFqdn,
        notes: input.notes,
      });
      store.logEvent('license_created', `Lisensi ${lic.code} dibuat untuk ${lic.fqdn} (IP ${lic.ip})`, lic.id);
      res.status(201).json({ ok: true, license: publicLicenseView(lic) });
    } catch (err) {
      if (err instanceof DnsConflictError) {
        fail(res, 409, err.message, 'subdomain');
        return;
      }
      if (err instanceof CloudflareError) {
        fail(res, 502, err.message);
        return;
      }
      throw err;
    }
  });

  app.get('/api/public/licenses/lookup', (req, res) => {
    if (modeFor(req) !== 'user') {
      fail(res, 404, 'Tidak ditemukan.');
      return;
    }
    const ip = typeof req.query.ip === 'string' ? req.query.ip.trim() : '';
    if (!isValidPublicIpv4(ip)) {
      fail(res, 400, 'Format IP VPS tidak valid.', 'ip');
      return;
    }
    const lic = store.getLicenseByIp(ip);
    if (!lic) {
      fail(res, 404, 'Belum ada lisensi untuk IP tersebut.');
      return;
    }
    res.json({ ok: true, license: publicLicenseView(lic) });
  });

  // ---------- Setup VPS ----------
  app.post('/api/setup/activate', async (req, res) => {
    const ipKey = clientIp(req);
    if (!setupLimit.take(ipKey)) {
      fail(res, 429, 'Terlalu banyak percobaan aktivasi. Coba lagi sebentar.');
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawCode = typeof body.code === 'string' ? body.code : '';
    const code = normalizeLicenseCode(rawCode);
    if (!isValidLicenseCode(code)) {
      fail(res, 400, 'Format kode lisensi tidak valid (contoh: DRS-ABCD-EFGH-JKLM).', 'code');
      return;
    }
    const ip = typeof body.ip === 'string' ? body.ip.trim() : '';
    if (!isValidPublicIpv4(ip)) {
      fail(res, 400, 'IP VPS tidak valid.', 'ip');
      return;
    }
    const lic = store.getLicenseByCode(code);
    if (!lic) {
      fail(res, 404, 'Kode lisensi tidak ditemukan.');
      return;
    }
    if (lic.status === 'revoked') {
      fail(res, 403, 'Lisensi ini sudah dicabut oleh admin.');
      return;
    }
    if (lic.ip !== ip) {
      fail(res, 403, 'Lisensi ini terdaftar untuk IP VPS lain.');
      return;
    }

    try {
      const zoneId = await resolveZoneId(store, cf, config, lic.domain);
      const dns = await ensureLicenseDns(cf, zoneId, { fqdn: lic.fqdn, nsFqdn: lic.nsFqdn, ip: lic.ip });
      const ts = nowIso();
      const updated = store.updateLicense(lic.id, {
        dnsAId: dns.aId,
        dnsNsId: dns.nsId,
        dnsCreatedAt: lic.dnsCreatedAt ?? ts,
        status: 'active',
        activatedAt: lic.activatedAt ?? ts,
      });
      store.logEvent(
        dns.created ? 'dns_created' : 'activate',
        dns.created
          ? `Aktivasi ${lic.code}: record A ${lic.fqdn} → ${lic.ip} dan NS ${lic.nsFqdn} → ${lic.fqdn} dibuat`
          : `Aktivasi ulang ${lic.code}: record DNS sudah lengkap`,
        lic.id,
      );
      const result: ActivateResult = {
        ok: true,
        fqdn: lic.fqdn,
        ns: lic.nsFqdn,
        domain: lic.domain,
        subdomain: lic.subdomain,
        status: updated?.status ?? 'active',
        dns: {
          created: dns.created,
          aRecord: { name: lic.fqdn, type: 'A', content: lic.ip },
          nsRecord: { name: lic.nsFqdn, type: 'NS', content: lic.fqdn },
        },
      };
      res.json(result);
    } catch (err) {
      if (err instanceof DnsConflictError) {
        store.logEvent('dns_conflict', `Aktivasi ${lic.code} gagal: ${err.message}`, lic.id);
        fail(res, 409, err.message);
        return;
      }
      if (err instanceof CloudflareError) {
        store.logEvent('dns_error', `Aktivasi ${lic.code} gagal: ${err.message}`, lic.id);
        fail(res, 502, err.message);
        return;
      }
      throw err;
    }
  });

  // ---------- Admin auth ----------
  app.post('/api/admin/login', (req, res) => {
    if (modeFor(req) !== 'admin') {
      fail(res, 404, 'Tidak ditemukan.');
      return;
    }
    const ipKey = clientIp(req);
    if (!loginLimit.take(ipKey)) {
      fail(res, 429, 'Terlalu banyak percobaan masuk. Coba lagi beberapa menit lagi.');
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const password = typeof body.password === 'string' ? body.password : '';
    const stored = store.getSetting('admin_password_hash');
    if (!stored || !password || !verifyPassword(password, stored)) {
      fail(res, 401, 'Password salah.');
      return;
    }
    loginLimit.reset(ipKey);
    const token = createSessionToken(authDeps.getSecret(), SESSION_DAYS);
    res.setHeader('Set-Cookie', sessionCookie(token, SESSION_DAYS, config.cookieSecure));
    store.logEvent('admin_login', `Admin masuk dari ${ipKey}`);
    res.json({ ok: true, settings: adminSettings() });
  });

  app.post('/api/admin/logout', modeAdminOnly, (_req, res) => {
    res.setHeader('Set-Cookie', clearSessionCookie(config.cookieSecure));
    res.json({ ok: true });
  });

  app.get('/api/admin/session', modeAdminOnly, (req, res) => {
    res.json({ ok: true, authenticated: isAuthenticated(req, authDeps) });
  });

  // ---------- Admin API ----------
  const admin = express.Router();
  admin.use(modeAdminOnly, requireAdmin);

  admin.get('/licenses', (_req, res) => {
    res.json({ ok: true, licenses: store.listLicenses() });
  });

  admin.post('/licenses', async (req, res) => {
    const parsed = parseLicenseInput(req.body, store, { requireActiveDomain: false });
    if (!parsed.ok) {
      fail(res, 400, parsed.error, parsed.field);
      return;
    }
    const input = parsed.value;
    if (store.getLicenseByIp(input.ip)) {
      fail(res, 409, 'IP VPS ini sudah terdaftar di lisensi lain.', 'ip');
      return;
    }
    if (store.getLicenseByFqdn(input.fqdn)) {
      fail(res, 409, `Subdomain ${input.fqdn} sudah dipakai lisensi lain.`, 'subdomain');
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const skipDnsCheck = body.skipDnsCheck === true;
    try {
      if (!skipDnsCheck) {
        const zoneId = await resolveZoneId(store, cf, config, input.domain);
        await assertDnsAvailable(cf, zoneId, { fqdn: input.fqdn, nsFqdn: input.nsFqdn, ip: input.ip });
      }
      const lic = store.createLicense(input);
      store.logEvent('admin_license_created', `Admin membuat lisensi ${lic.code} untuk ${lic.fqdn}`, lic.id);
      res.status(201).json({ ok: true, license: lic });
    } catch (err) {
      if (err instanceof DnsConflictError) {
        fail(res, 409, err.message, 'subdomain');
        return;
      }
      if (err instanceof CloudflareError) {
        fail(res, 502, err.message);
        return;
      }
      throw err;
    }
  });

  admin.put('/licenses/:id', async (req, res) => {
    const id = Number(req.params.id);
    const current = Number.isInteger(id) ? store.getLicenseById(id) : null;
    if (!current) {
      fail(res, 404, 'Lisensi tidak ditemukan.');
      return;
    }
    const parsed = parseLicenseInput(req.body, store, { requireActiveDomain: false });
    if (!parsed.ok) {
      fail(res, 400, parsed.error, parsed.field);
      return;
    }
    const input = parsed.value;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const status = typeof body.status === 'string' ? body.status : current.status;
    if (!['issued', 'active', 'revoked'].includes(status)) {
      fail(res, 400, 'Status lisensi tidak valid.', 'status');
      return;
    }
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : current.notes;
    const otherByIp = store.getLicenseByIp(input.ip);
    if (otherByIp && otherByIp.id !== id) {
      fail(res, 409, 'IP VPS ini sudah terdaftar di lisensi lain.', 'ip');
      return;
    }
    const otherByFqdn = store.getLicenseByFqdn(input.fqdn);
    if (otherByFqdn && otherByFqdn.id !== id) {
      fail(res, 409, `Subdomain ${input.fqdn} sudah dipakai lisensi lain.`, 'subdomain');
      return;
    }

    const targetChanged = input.fqdn !== current.fqdn || input.nsFqdn !== current.nsFqdn || input.ip !== current.ip;
    let patch: Parameters<Store['updateLicense']>[1] = {
      ip: input.ip,
      domain: input.domain,
      subdomain: input.subdomain,
      fqdn: input.fqdn,
      nsFqdn: input.nsFqdn,
      status: status as LicenseStatus,
      notes,
    };
    try {
      if (targetChanged && (current.dnsAId || current.dnsNsId)) {
        const zoneId = await resolveZoneId(store, cf, config, current.domain);
        await removeLicenseDns(cf, zoneId, { aId: current.dnsAId, nsId: current.dnsNsId });
        patch = { ...patch, dnsAId: null, dnsNsId: null, dnsCreatedAt: null, activatedAt: null, status: 'issued' };
      }
      const updated = store.updateLicense(id, patch);
      store.logEvent('admin_license_updated', `Admin memperbarui lisensi ${current.code} (${updated?.fqdn})`, id);
      res.json({ ok: true, license: updated });
    } catch (err) {
      if (err instanceof CloudflareError) {
        fail(res, 502, err.message);
        return;
      }
      throw err;
    }
  });

  admin.post('/licenses/:id/regenerate', (req, res) => {
    const id = Number(req.params.id);
    const current = Number.isInteger(id) ? store.getLicenseById(id) : null;
    if (!current) {
      fail(res, 404, 'Lisensi tidak ditemukan.');
      return;
    }
    const updated = store.updateLicense(id, { code: store.generateUniqueCode() });
    store.logEvent('admin_code_regenerated', `Kode lisensi ${current.code} diganti menjadi ${updated?.code}`, id);
    res.json({ ok: true, license: updated });
  });

  admin.post('/licenses/:id/sync', async (req, res) => {
    const id = Number(req.params.id);
    const lic = Number.isInteger(id) ? store.getLicenseById(id) : null;
    if (!lic) {
      fail(res, 404, 'Lisensi tidak ditemukan.');
      return;
    }
    if (lic.status === 'revoked') {
      fail(res, 403, 'Lisensi sudah dicabut.');
      return;
    }
    try {
      const zoneId = await resolveZoneId(store, cf, config, lic.domain);
      const dns = await ensureLicenseDns(cf, zoneId, { fqdn: lic.fqdn, nsFqdn: lic.nsFqdn, ip: lic.ip });
      const ts = nowIso();
      const updated = store.updateLicense(id, {
        dnsAId: dns.aId,
        dnsNsId: dns.nsId,
        dnsCreatedAt: lic.dnsCreatedAt ?? ts,
        status: 'active',
        activatedAt: lic.activatedAt ?? ts,
      });
      store.logEvent('admin_dns_sync', `Admin sinkron DNS ${lic.code} (${lic.fqdn})`, id);
      res.json({ ok: true, license: updated, dns: { created: dns.created } });
    } catch (err) {
      if (err instanceof DnsConflictError) {
        fail(res, 409, err.message);
        return;
      }
      if (err instanceof CloudflareError) {
        fail(res, 502, err.message);
        return;
      }
      throw err;
    }
  });

  admin.post('/licenses/:id/status', (req, res) => {
    const id = Number(req.params.id);
    const lic = Number.isInteger(id) ? store.getLicenseById(id) : null;
    if (!lic) {
      fail(res, 404, 'Lisensi tidak ditemukan.');
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const status = typeof body.status === 'string' ? body.status : '';
    if (!['issued', 'active', 'revoked'].includes(status)) {
      fail(res, 400, 'Status lisensi tidak valid.', 'status');
      return;
    }
    const updated = store.updateLicense(id, { status: status as LicenseStatus });
    store.logEvent('admin_status_changed', `Status lisensi ${lic.code}: ${lic.status} → ${status}`, id);
    res.json({ ok: true, license: updated });
  });

  admin.delete('/licenses/:id', async (req, res) => {
    const id = Number(req.params.id);
    const lic = Number.isInteger(id) ? store.getLicenseById(id) : null;
    if (!lic) {
      fail(res, 404, 'Lisensi tidak ditemukan.');
      return;
    }
    const withDns = req.query.dns === '1' || req.query.dns === 'true';
    try {
      if (withDns && (lic.dnsAId || lic.dnsNsId)) {
        const zoneId = await resolveZoneId(store, cf, config, lic.domain);
        await removeLicenseDns(cf, zoneId, { aId: lic.dnsAId, nsId: lic.dnsNsId });
      }
      store.deleteLicense(id);
      store.logEvent('admin_license_deleted', `Admin menghapus lisensi ${lic.code} (${lic.fqdn})${withDns ? ' + record DNS' : ''}`);
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof CloudflareError) {
        fail(res, 502, err.message);
        return;
      }
      throw err;
    }
  });

  admin.get('/domains', (_req, res) => {
    res.json({ ok: true, domains: store.listDomains() });
  });

  admin.post('/domains', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim().toLowerCase() : '';
    if (!isValidDomainName(name)) {
      fail(res, 400, 'Nama domain tidak valid.', 'name');
      return;
    }
    if (store.getDomainByName(name)) {
      fail(res, 409, 'Domain sudah terdaftar.', 'name');
      return;
    }
    try {
      const zoneId = await resolveZoneId(store, cf, config, name);
      const domain = store.addDomain({
        name,
        zoneId,
        active: body.active !== false,
        sortOrder: typeof body.sortOrder === 'number' ? body.sortOrder : store.listDomains().length,
      });
      store.logEvent('admin_domain_added', `Admin menambah domain ${domain.name}`);
      res.status(201).json({ ok: true, domain });
    } catch (err) {
      if (err instanceof CloudflareError) {
        fail(res, 502, err.message, 'name');
        return;
      }
      throw err;
    }
  });

  admin.put('/domains/:id', (req, res) => {
    const id = Number(req.params.id);
    const current = Number.isInteger(id) ? store.getDomainById(id) : null;
    if (!current) {
      fail(res, 404, 'Domain tidak ditemukan.');
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const active = typeof body.active === 'boolean' ? body.active : undefined;
    const sortOrder = typeof body.sortOrder === 'number' && Number.isFinite(body.sortOrder) ? Math.trunc(body.sortOrder) : undefined;
    const updated = store.updateDomain(id, { active, sortOrder });
    store.logEvent('admin_domain_updated', `Admin memperbarui domain ${current.name}`);
    res.json({ ok: true, domain: updated });
  });

  admin.post('/domains/:id/resync', async (req, res) => {
    const id = Number(req.params.id);
    const current = Number.isInteger(id) ? store.getDomainById(id) : null;
    if (!current) {
      fail(res, 404, 'Domain tidak ditemukan.');
      return;
    }
    try {
      const zoneId = await cf.findZoneId(current.name);
      const updated = store.updateDomain(id, { zoneId });
      res.json({ ok: true, domain: updated });
    } catch (err) {
      if (err instanceof CloudflareError) {
        fail(res, 502, err.message);
        return;
      }
      throw err;
    }
  });

  admin.delete('/domains/:id', (req, res) => {
    const id = Number(req.params.id);
    const current = Number.isInteger(id) ? store.getDomainById(id) : null;
    if (!current) {
      fail(res, 404, 'Domain tidak ditemukan.');
      return;
    }
    if (store.countLicensesByDomain(current.name) > 0) {
      fail(res, 409, 'Domain masih dipakai lisensi. Hapus lisensinya dulu.');
      return;
    }
    store.deleteDomain(id);
    store.logEvent('admin_domain_deleted', `Admin menghapus domain ${current.name}`);
    res.json({ ok: true });
  });

  admin.get('/settings', (_req, res) => {
    res.json({ ok: true, settings: adminSettings() });
  });

  admin.put('/settings', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const pick = (key: string, max: number): string | undefined => {
      const val = body[key];
      if (val === undefined) return undefined;
      if (typeof val !== 'string') return undefined;
      if (val.length > max) return val.slice(0, max);
      return val;
    };
    const next = {
      siteTitle: pick('siteTitle', 80),
      siteDescription: pick('siteDescription', 400),
      contactWhatsapp: pick('contactWhatsapp', 120),
      contactTelegram: pick('contactTelegram', 120),
      contactNote: pick('contactNote', 300),
      registrationOpen: typeof body.registrationOpen === 'boolean' ? body.registrationOpen : undefined,
    };
    store.updatePublicSettings(next);
    store.logEvent('admin_settings_updated', 'Admin memperbarui pengaturan situs');
    res.json({ ok: true, settings: adminSettings() });
  });

  admin.post('/password', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const current = typeof body.current === 'string' ? body.current : '';
    const next = typeof body.next === 'string' ? body.next : '';
    const stored = store.getSetting('admin_password_hash');
    if (!stored || !verifyPassword(current, stored)) {
      fail(res, 400, 'Password saat ini salah.', 'current');
      return;
    }
    if (next.length < 8) {
      fail(res, 400, 'Password baru minimal 8 karakter.', 'next');
      return;
    }
    store.setSetting('admin_password_hash', hashPassword(next));
    store.logEvent('admin_password_changed', 'Admin mengganti password');
    res.json({ ok: true });
  });

  admin.get('/events', (req, res) => {
    const limit = Number(req.query.limit ?? 100);
    res.json({ ok: true, events: store.listEvents(Number.isFinite(limit) ? limit : 100) });
  });

  admin.delete('/events', (_req, res) => {
    store.clearEvents();
    res.json({ ok: true });
  });

  app.use('/api/admin', admin);

  app.use('/api', (_req, res) => {
    fail(res, 404, 'Endpoint tidak ditemukan.');
  });

  // ---------- Static SPA ----------
  const indexFile = path.join(config.webDist, 'index.html');
  const hasWeb = fs.existsSync(indexFile);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    if (hasWeb) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
      );
    }
    next();
  });
  if (hasWeb) {
    app.use(express.static(config.webDist, { index: false, maxAge: '1h' }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || !modeFor(req)) {
        next();
        return;
      }
      res.sendFile(indexFile);
    });
  } else {
    app.get('/', skipWithRes((res) => res.json({ ok: true, service: 'autoscript-license' })));
  }

  // ---------- Error handler ----------
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SyntaxError) {
      fail(res, 400, 'Body JSON tidak valid.');
      return;
    }
    console.error(err);
    fail(res, 500, 'Terjadi kesalahan di server.');
  });

  return app;
}

function skipWithRes(handler: (res: Response) => void) {
  return (_req: Request, res: Response) => handler(res);
}

/** Inisialisasi awal: password admin, secret sesi, seed domain. Dipanggil sekali saat server start. */
export async function bootstrapStore(config: Config, store: Store, cf: CfClient): Promise<void> {
  if (!store.getSetting('admin_password_hash')) {
    if (config.adminPassword) {
      store.setSetting('admin_password_hash', hashPassword(config.adminPassword));
    } else if (config.simulate) {
      store.setSetting('admin_password_hash', hashPassword('admin'));
    } else {
      throw new Error('LICENSE_ADMIN_PASSWORD wajib diisi saat pertama kali menjalankan server.');
    }
  }
  if (!config.sessionSecret && !store.getSetting('session_secret')) {
    store.setSetting('session_secret', crypto.randomBytes(32).toString('hex'));
  }
  if (store.listDomains().length === 0) {
    for (const [index, name] of config.seedDomains.entries()) {
      let zoneId: string | null = null;
      try {
        zoneId = await cf.findZoneId(name);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        store.logEvent('seed_warning', `Zona ${name} belum bisa dihubungi: ${reason}`);
      }
      if (!store.getDomainByName(name)) store.addDomain({ name, zoneId, sortOrder: index });
    }
    store.logEvent('seed_domains', `Domain awal ditambahkan: ${config.seedDomains.join(', ')}`);
  }
}
