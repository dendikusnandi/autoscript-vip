import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Entry } from '../shared/types.js';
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
}
