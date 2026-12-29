import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Entry, GeneratedSubdomain, WebSite } from '../shared/types.js';
import { DEFAULT_THEME, mergeTheme, type ThemeColors } from '../shared/theme.js';
import { hashPassword } from './auth.js';

export interface Settings {
  cfToken: string | null;
  vpsIp: string;
  defaultZone: string;
  passwordHash: string;
  sessionSecret: string;
  theme: ThemeColors;
}

export interface StoreShape {
  entries: Entry[];
  subdomains: GeneratedSubdomain[];
  webSites: WebSite[];
  settings: Settings;
}

export class Store {
  readonly file: string;
  private data: StoreShape;
  /** Password admin yang dibuat otomatis saat pertama kali jalan (hanya di memori). */
  readonly initialPassword: string | null;

  constructor(dataDir: string, defaults: { vpsIp: string; defaultZone: string; adminPasswordEnv: string | null }) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.file = path.join(dataDir, 'db.json');

    if (fs.existsSync(this.file)) {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as StoreShape;
      parsed.entries = (parsed.entries ?? []).map((e) => ({
        ...e,
        ttl: typeof e.ttl === 'number' && Number.isInteger(e.ttl) ? e.ttl : e.proxied ? 1 : 300,
      }));
      parsed.subdomains = Array.isArray(parsed.subdomains) ? parsed.subdomains : [];
      parsed.webSites = Array.isArray(parsed.webSites) ? parsed.webSites : [];
      parsed.settings.theme = mergeTheme(parsed.settings.theme);
      this.data = parsed;
      this.initialPassword = null;
      return;
    }

    let initialPassword: string | null = null;
    let password = defaults.adminPasswordEnv;
    if (!password) {
      password = crypto.randomBytes(9).toString('base64url');
      initialPassword = password;
    }
    this.initialPassword = initialPassword;
    this.data = {
      entries: [],
      subdomains: [],
      webSites: [],
      settings: {
        cfToken: null,
        vpsIp: defaults.vpsIp,
        defaultZone: defaults.defaultZone,
        passwordHash: hashPassword(password),
        sessionSecret: crypto.randomBytes(32).toString('hex'),
        theme: { ...DEFAULT_THEME },
      },
    };
    this.save();
  }

  private save(): void {
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    try {
      fs.chmodSync(this.file, 0o600);
    } catch {
      // chmod tidak didukung di sebagian filesystem; abaikan.
    }
  }

  get settings(): Settings {
    return this.data.settings;
  }

  updateSettings(patch: Partial<Settings>): Settings {
    this.data.settings = { ...this.data.settings, ...patch };
    this.save();
    return this.data.settings;
  }

  listEntries(): Entry[] {
    return [...this.data.entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  getEntry(id: string): Entry | undefined {
    return this.data.entries.find((e) => e.id === id);
  }

  insertEntry(entry: Entry): Entry {
    this.data.entries.push(entry);
    this.save();
    return entry;
  }

  replaceEntry(entry: Entry): Entry {
    const idx = this.data.entries.findIndex((e) => e.id === entry.id);
    if (idx === -1) throw new Error('Entri tidak ditemukan');
    this.data.entries[idx] = entry;
    this.save();
    return entry;
  }

  deleteEntry(id: string): boolean {
    const before = this.data.entries.length;
    this.data.entries = this.data.entries.filter((e) => e.id !== id);
    if (this.data.entries.length === before) return false;
    this.save();
    return true;
  }

  listSubdomains(): GeneratedSubdomain[] {
    return [...this.data.subdomains].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getSubdomain(id: string): GeneratedSubdomain | undefined {
    return this.data.subdomains.find((s) => s.id === id);
  }

  insertSubdomain(subdomain: GeneratedSubdomain): GeneratedSubdomain {
    this.data.subdomains.push(subdomain);
    this.save();
    return subdomain;
  }

  deleteSubdomain(id: string): boolean {
    const before = this.data.subdomains.length;
    this.data.subdomains = this.data.subdomains.filter((s) => s.id !== id);
    if (this.data.subdomains.length === before) return false;
    this.save();
    return true;
  }

  listWebSites(): WebSite[] {
    return [...this.data.webSites].sort((a, b) => a.fqdn.localeCompare(b.fqdn));
  }

  getWebSite(id: string): WebSite | undefined {
    return this.data.webSites.find((w) => w.id === id);
  }

  insertWebSite(site: WebSite): WebSite {
    this.data.webSites.push(site);
    this.save();
    return site;
  }

  touchWebSite(id: string): WebSite | undefined {
    const site = this.data.webSites.find((w) => w.id === id);
    if (!site) return undefined;
    site.updatedAt = new Date().toISOString();
    this.save();
    return site;
  }

  deleteWebSite(id: string): boolean {
    const before = this.data.webSites.length;
    this.data.webSites = this.data.webSites.filter((w) => w.id !== id);
    if (this.data.webSites.length === before) return false;
    this.save();
    return true;
  }
}
