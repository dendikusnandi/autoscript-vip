import crypto from 'node:crypto';
import { LICENSE_CODE_ALPHABET } from '../shared/validation.js';
import type { DomainInfo, EventInfo, LicenseInfo, LicenseStatus, PublicSettings } from '../shared/types.js';
import { openDatabase } from './db.js';

interface DomainRow {
  id: number;
  name: string;
  zone_id: string | null;
  active: number;
  sort_order: number;
  created_at: string;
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
}

export interface UpdateLicensePatch {
  ip?: string;
  domain?: string;
  subdomain?: string;
  fqdn?: string;
  nsFqdn?: string;
  status?: LicenseStatus;
  notes?: string;
  dnsAId?: string | null;
  dnsNsId?: string | null;
  dnsCreatedAt?: string | null;
  activatedAt?: string | null;
  code?: string;
}

const SETTING_DEFAULTS: Record<string, string> = {
  site_title: 'Derista License',
  site_description:
    'Buat kode lisensi untuk subdomain dan NS SlowDNS. Masukkan kode di setup autoscript-vip (opsi 2), DNS di Cloudflare dibuat otomatis.',
  contact_whatsapp: '',
  contact_telegram: '',
  contact_note: 'Hubungi admin jika mengalami kendala saat instalasi.',
};

const SETTING_FIELDS: [string, keyof PublicSettings][] = [
  ['site_title', 'siteTitle'],
  ['site_description', 'siteDescription'],
  ['contact_whatsapp', 'contactWhatsapp'],
  ['contact_telegram', 'contactTelegram'],
  ['contact_note', 'contactNote'],
];

function nowIso(): string {
  return new Date().toISOString();
}

function mapDomain(row: DomainRow): DomainInfo {
  return {
    id: Number(row.id),
    name: row.name,
    zoneId: row.zone_id,
    active: Boolean(row.active),
    sortOrder: Number(row.sort_order),
    createdAt: row.created_at,
  };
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
    dnsAId: row.dns_a_id,
    dnsNsId: row.dns_ns_id,
    dnsCreatedAt: row.dns_created_at,
    activatedAt: row.activated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class Store {
  private readonly db: ReturnType<typeof openDatabase>;

  constructor(dbPath: string) {
    this.db = openDatabase(dbPath);
  }

  close(): void {
    this.db.close();
  }

  private rows<T>(sql: string, ...params: (string | number)[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  private row<T>(sql: string, ...params: (string | number)[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  private run(sql: string, ...params: (string | number | null)[]): number {
    const res = this.db.prepare(sql).run(...params);
    return Number(res.lastInsertRowid);
  }

  // ---------- Settings ----------
  getSetting(key: string): string | null {
    const r = this.row<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
    return r ? r.value : null;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  getPublicSettings(): PublicSettings {
    const result: PublicSettings = {
      siteTitle: '',
      siteDescription: '',
      contactWhatsapp: '',
      contactTelegram: '',
      contactNote: '',
      registrationOpen: (this.getSetting('registration_open') ?? '1') === '1',
    };
    for (const [key, field] of SETTING_FIELDS) {
      const value = this.getSetting(key) ?? SETTING_DEFAULTS[key] ?? '';
      if (typeof result[field] === 'string') {
        (result as unknown as Record<string, string | boolean>)[field] = value;
      }
    }
    return result;
  }

  updatePublicSettings(input: Partial<PublicSettings>): void {
    for (const [key, field] of SETTING_FIELDS) {
      const val = input[field];
      if (typeof val === 'string') this.setSetting(key, val.trim());
    }
    if (typeof input.registrationOpen === 'boolean') {
      this.setSetting('registration_open', input.registrationOpen ? '1' : '0');
    }
  }

  // ---------- Domains ----------
  listDomains(activeOnly = false): DomainInfo[] {
    const sql = activeOnly
      ? 'SELECT * FROM domains WHERE active = 1 ORDER BY sort_order ASC, name ASC'
      : 'SELECT * FROM domains ORDER BY sort_order ASC, name ASC';
    return this.rows<DomainRow>(sql).map(mapDomain);
  }

  getDomainByName(name: string): DomainInfo | null {
    const r = this.row<DomainRow>('SELECT * FROM domains WHERE name = ?', name.toLowerCase());
    return r ? mapDomain(r) : null;
  }

  getDomainById(id: number): DomainInfo | null {
    const r = this.row<DomainRow>('SELECT * FROM domains WHERE id = ?', id);
    return r ? mapDomain(r) : null;
  }

  addDomain(input: { name: string; zoneId: string | null; active?: boolean; sortOrder?: number }): DomainInfo {
    const id = this.run(
      'INSERT INTO domains (name, zone_id, active, sort_order, created_at) VALUES (?, ?, ?, ?, ?)',
      input.name.toLowerCase(),
      input.zoneId,
      input.active === false ? 0 : 1,
      input.sortOrder ?? 0,
      nowIso(),
    );
    return this.getDomainById(id)!;
  }

  updateDomain(
    id: number,
    patch: { active?: boolean; sortOrder?: number; zoneId?: string | null },
  ): DomainInfo | null {
    const current = this.getDomainById(id);
    if (!current) return null;
    this.db
      .prepare('UPDATE domains SET active = ?, sort_order = ?, zone_id = ? WHERE id = ?')
      .run(
        (patch.active ?? current.active) ? 1 : 0,
        patch.sortOrder ?? current.sortOrder,
        patch.zoneId !== undefined ? patch.zoneId : current.zoneId,
        id,
      );
    return this.getDomainById(id);
  }

  deleteDomain(id: number): void {
    this.db.prepare('DELETE FROM domains WHERE id = ?').run(id);
  }

  countLicensesByDomain(domain: string): number {
    const r = this.row<{ n: number }>('SELECT COUNT(*) AS n FROM licenses WHERE domain = ?', domain);
    return Number(r?.n ?? 0);
  }

  // ---------- Licenses ----------
  listLicenses(filter: { q?: string; status?: string } = {}): LicenseInfo[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter.status && ['issued', 'active', 'revoked'].includes(filter.status)) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    if (filter.q && filter.q.trim()) {
      const like = `%${filter.q.trim().toLowerCase()}%`;
      clauses.push(
        '(lower(code) LIKE ? OR lower(ip) LIKE ? OR lower(fqdn) LIKE ? OR lower(ns_fqdn) LIKE ? OR lower(notes) LIKE ?)',
      );
      params.push(like, like, like, like, like);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.rows<LicenseRow>(
      `SELECT * FROM licenses ${where} ORDER BY created_at DESC, id DESC LIMIT 500`,
      ...params,
    );
    return rows.map(mapLicense);
  }

  getLicenseById(id: number): LicenseInfo | null {
    const r = this.row<LicenseRow>('SELECT * FROM licenses WHERE id = ?', id);
    return r ? mapLicense(r) : null;
  }

  getLicenseByCode(code: string): LicenseInfo | null {
    const r = this.row<LicenseRow>('SELECT * FROM licenses WHERE code = ?', code);
    return r ? mapLicense(r) : null;
  }

  getLicenseByIp(ip: string): LicenseInfo | null {
    const r = this.row<LicenseRow>('SELECT * FROM licenses WHERE ip = ?', ip);
    return r ? mapLicense(r) : null;
  }

  getLicenseByFqdn(fqdn: string): LicenseInfo | null {
    const r = this.row<LicenseRow>('SELECT * FROM licenses WHERE fqdn = ?', fqdn.toLowerCase());
    return r ? mapLicense(r) : null;
  }

  getLicenseByNsFqdn(nsFqdn: string): LicenseInfo | null {
    const r = this.row<LicenseRow>('SELECT * FROM licenses WHERE ns_fqdn = ?', nsFqdn.toLowerCase());
    return r ? mapLicense(r) : null;
  }

  generateUniqueCode(): string {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const groups: string[] = [];
      for (let g = 0; g < 3; g += 1) {
        let part = '';
        for (let i = 0; i < 4; i += 1) {
          part += LICENSE_CODE_ALPHABET[crypto.randomInt(0, LICENSE_CODE_ALPHABET.length)];
        }
        groups.push(part);
      }
      const code = `DRS-${groups.join('-')}`;
      if (!this.getLicenseByCode(code)) return code;
    }
    throw new Error('Gagal membuat kode lisensi unik.');
  }

  createLicense(input: CreateLicenseInput): LicenseInfo {
    const ts = nowIso();
    const id = this.run(
      `INSERT INTO licenses (code, ip, domain, subdomain, fqdn, ns_fqdn, status, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'issued', ?, ?, ?)`,
      this.generateUniqueCode(),
      input.ip,
      input.domain.toLowerCase(),
      input.subdomain.toLowerCase(),
      input.fqdn.toLowerCase(),
      input.nsFqdn.toLowerCase(),
      input.notes ?? '',
      ts,
      ts,
    );
    return this.getLicenseById(id)!;
  }

  updateLicense(id: number, patch: UpdateLicensePatch): LicenseInfo | null {
    const current = this.getLicenseById(id);
    if (!current) return null;
    this.db
      .prepare(
        `UPDATE licenses SET code = ?, ip = ?, domain = ?, subdomain = ?, fqdn = ?, ns_fqdn = ?, status = ?,
         notes = ?, dns_a_id = ?, dns_ns_id = ?, dns_created_at = ?, activated_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.code ?? current.code,
        patch.ip ?? current.ip,
        patch.domain ?? current.domain,
        patch.subdomain ?? current.subdomain,
        patch.fqdn ?? current.fqdn,
        patch.nsFqdn ?? current.nsFqdn,
        patch.status ?? current.status,
        patch.notes ?? current.notes,
        patch.dnsAId !== undefined ? patch.dnsAId : current.dnsAId,
        patch.dnsNsId !== undefined ? patch.dnsNsId : current.dnsNsId,
        patch.dnsCreatedAt !== undefined ? patch.dnsCreatedAt : current.dnsCreatedAt,
        patch.activatedAt !== undefined ? patch.activatedAt : current.activatedAt,
        nowIso(),
        id,
      );
    return this.getLicenseById(id);
  }

  deleteLicense(id: number): void {
    this.db.prepare('DELETE FROM licenses WHERE id = ?').run(id);
  }

  // ---------- Events ----------
  logEvent(type: string, message: string, licenseId: number | null = null): void {
    this.db
      .prepare('INSERT INTO events (license_id, type, message, created_at) VALUES (?, ?, ?, ?)')
      .run(licenseId, type, message, nowIso());
  }

  listEvents(limit = 100): EventInfo[] {
    const n = Math.min(Math.max(1, Math.floor(limit)), 500);
    return this.rows<EventRow>('SELECT * FROM events ORDER BY id DESC LIMIT ?', n).map((r) => ({
      id: Number(r.id),
      licenseId: r.license_id === null ? null : Number(r.license_id),
      type: r.type,
      message: r.message,
      createdAt: r.created_at,
    }));
  }

  clearEvents(): void {
    this.db.prepare('DELETE FROM events').run();
  }
}
