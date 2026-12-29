import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import type {
  AuthState,
  CreateSubdomainInput,
  EntryView,
  FolderInspect,
  PublicSettings,
  SubdomainKind,
  ZoneInfo,
} from '../shared/types.js';
import type { SlowdnsManager } from './slowdns.js';
import {
  SubdomainError,
  createCustomSubdomain,
  createRandomSubdomain,
  listSubdomainData,
  removeSubdomain,
  type SubdomainDeps,
} from './subdomains.js';
import {
  WebSiteError,
  deleteWebFile,
  uploadWebFiles,
  webSiteView,
} from './web-sites.js';
import { contrastRatio, formatRatio, MIN_TEXT_CONTRAST, parseTheme, type ThemeColors } from '../shared/theme.js';
import {
  clearSessionCookie,
  createSessionToken,
  hashPassword,
  isAuthenticated,
  requireAuth,
  sessionCookie,
  verifyPassword,
} from './auth.js';
import { CloudflareError, createCfClient, type CfClient } from './cloudflare.js';
import type { Config } from './config.js';
import { createEntry, listEntryViews, removeEntry, syncEntry, updateEntry, type ServiceDeps } from './entries.js';
import { validateEntryInput } from './entries-util.js';
import { inspectFolder, listDirectory } from './fsbrowser.js';
import { nginxConfPath } from './nginx.js';
import { Pm2Error, Pm2Service } from './pm2.js';
import {
  Pm2FileError,
  createPm2File,
  deletePm2File,
  listPm2Files,
  readPm2File,
  updatePm2File,
  uploadPm2File,
} from './pm2-files.js';
import { scanPort } from './project-analysis.js';
import type { Store } from './store.js';
import { checkPort, checkSystemTools, ensurePortOpen, installCommandForTool, listListeningPorts } from './system.js';
import { TerminalService } from './terminal.js';

const SESSION_DAYS = 7;
const IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}$/;
const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

type Handler = (req: Request, res: Response) => Promise<void> | void;

function routeParam(req: Request, key: string): string {
  const value = (req.params as Record<string, string | string[] | undefined>)[key];
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

function queryString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function wrap(fn: Handler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

interface LoginAttempt {
  fails: number;
  lockedUntil: number;
}

export interface AppOptions {
  store: Store;
  config: Config;
  cfFactory?: (token: string) => CfClient;
  slowdns?: SlowdnsManager;
}

export function createApp(opts: AppOptions): express.Express {
  const { store, config } = opts;
  const deps: ServiceDeps = { store, config, ...(opts.cfFactory ? { cfFactory: opts.cfFactory } : {}) };
  const subdomainDeps: SubdomainDeps = {
    ...deps,
    ...(opts.slowdns ? { slowdns: opts.slowdns } : {}),
  };
  const app = express();
  app.disable('x-powered-by');
  const smallJson = express.json({ limit: '256kb' });
  const uploadJson = express.json({ limit: '20mb' });
  app.use((req, res, next) => {
    if (req.method === 'POST' && /^\/api\/web-sites\/[^/]+\/upload\/?$/.test(req.path)) {
      uploadJson(req, res, next);
      return;
    }
    smallJson(req, res, next);
  });

  const authDeps = {
    getSecret: () => store.settings.sessionSecret,
    sessionDays: SESSION_DAYS,
    cliKey: config.cliKey,
  };
  const attempts = new Map<string, LoginAttempt>();
  const zoneCache: { at: number; zones: ZoneInfo[] } = { at: 0, zones: [] };

  function clientIp(req: Request): string {
    return req.ip ?? req.socket.remoteAddress ?? 'unknown';
  }

  function makeCf(token: string): CfClient {
    if (opts.cfFactory) return opts.cfFactory(token);
    return createCfClient({ token, apiBase: config.cfApiBase });
  }

  function publicSettings(): PublicSettings {
    const s = store.settings;
    return {
      cfConfigured: Boolean(s.cfToken),
      cfTokenSet: Boolean(s.cfToken),
      cfTokenHint: s.cfToken ? `••••${s.cfToken.slice(-4)}` : null,
      vpsIp: s.vpsIp,
      defaultZone: s.defaultZone,
      simulate: config.simulate,
      nginxConfPath: nginxConfPath(config),
      originTls: config.simulate || fs.existsSync(config.originCert),
      theme: s.theme,
    };
  }

  function fail(res: Response, status: number, error: string): void {
    res.status(status).json({ ok: false, error });
  }

  // ---------- Auth ----------
  app.get(
    '/api/auth/me',
    wrap((req, res) => {
      const state: AuthState = {
        authenticated: isAuthenticated(req, authDeps),
        simulate: config.simulate,
        panelHost: req.headers.host ?? null,
        theme: store.settings.theme,
      };
      res.json({ ok: true, data: state });
    }),
  );

  app.post(
    '/api/auth/login',
    wrap((req, res) => {
      const ip = clientIp(req);
      const now = Date.now();
      const attempt = attempts.get(ip) ?? { fails: 0, lockedUntil: 0 };
      if (attempt.lockedUntil > now) {
        const waitSec = Math.ceil((attempt.lockedUntil - now) / 1000);
        fail(res, 429, `Terlalu banyak percobaan. Coba lagi dalam ${waitSec} detik.`);
        return;
      }

      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!password || !verifyPassword(password, store.settings.passwordHash)) {
        attempt.fails += 1;
        if (attempt.fails >= 8) {
          attempt.fails = 0;
          attempt.lockedUntil = now + 5 * 60_000;
        }
        attempts.set(ip, attempt);
        fail(res, 400, 'Password salah.');
        return;
      }
      attempts.delete(ip);
      const token = createSessionToken(store.settings.sessionSecret, SESSION_DAYS);
      const secure = config.cookieSecure || req.headers['x-forwarded-proto'] === 'https';
      res.setHeader('Set-Cookie', sessionCookie(token, SESSION_DAYS, secure));
      res.json({ ok: true, data: { authenticated: true } });
    }),
  );

  app.post(
    '/api/auth/logout',
    wrap((_req, res) => {
      res.setHeader('Set-Cookie', clearSessionCookie(config.cookieSecure));
      res.json({ ok: true, data: { authenticated: false } });
    }),
  );

  // Semua route di bawah ini butuh login.
  const authed = express.Router();
  authed.use(requireAuth(authDeps));

  const terminal = new TerminalService({ defaultCwd: config.simulate ? process.cwd() : undefined });
  const pm2 = new Pm2Service({ dataDir: config.dataDir, simulate: config.simulate });
  const browseDefault = config.simulate ? process.cwd() : process.env.HOME || '/root';

  function handlePm2Error(res: Response, err: unknown): void {
    if (err instanceof Pm2Error) {
      fail(res, err.status, err.message);
      return;
    }
    throw err;
  }

  function handleSubdomainError(res: Response, err: unknown): void {
    if (err instanceof SubdomainError || err instanceof WebSiteError) {
      fail(res, err.status, err.message);
      return;
    }
    if (err instanceof CloudflareError) {
      fail(res, 400, err.message);
      return;
    }
    throw err;
  }

  // ---------- Entries ----------
  authed.get(
    '/entries',
    wrap(async (_req, res) => {
      const entries: EntryView[] = await listEntryViews(deps);
      res.json({ ok: true, data: entries });
    }),
  );

  authed.post(
    '/entries',
    wrap(async (req, res) => {
      const check = validateEntryInput(req.body, store.listEntries());
      if (!check.ok || !check.value) {
        fail(res, 400, check.error ?? 'Data tidak valid.');
        return;
      }
      const { entry, warnings } = await createEntry(deps, check.value);
      res.status(201).json({ ok: true, data: entry, warnings });
    }),
  );

  authed.put(
    '/entries/:id',
    wrap(async (req, res) => {
      const id = routeParam(req, 'id');
      const check = validateEntryInput(req.body, store.listEntries(), id);
      if (!check.ok || !check.value) {
        fail(res, 400, check.error ?? 'Data tidak valid.');
        return;
      }
      const result = await updateEntry(deps, id, check.value);
      if (!result) {
        fail(res, 404, 'Mapping tidak ditemukan.');
        return;
      }
      res.json({ ok: true, data: result.entry, warnings: result.warnings });
    }),
  );

  authed.delete(
    '/entries/:id',
    wrap(async (req, res) => {
      const result = await removeEntry(deps, routeParam(req, 'id'));
      if (!result.removed) {
        fail(res, 404, 'Mapping tidak ditemukan.');
        return;
      }
      res.json({ ok: true, data: { removed: true }, warnings: result.warnings });
    }),
  );

  authed.post(
    '/entries/:id/sync',
    wrap(async (req, res) => {
      const result = await syncEntry(deps, routeParam(req, 'id'));
      if (!result.entry) {
        fail(res, 404, 'Mapping tidak ditemukan.');
        return;
      }
      res.json({ ok: true, data: result.entry, warnings: result.warnings });
    }),
  );

  // ---------- Ports ----------
  authed.get(
    '/ports',
    wrap(async (_req, res) => {
      const ports = await listListeningPorts();
      res.json({ ok: true, data: { ports, simulate: config.simulate } });
    }),
  );

  authed.post(
    '/ports/check',
    wrap(async (req, res) => {
      const port = Number(req.body?.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        fail(res, 400, 'Port harus angka bulat 1 sampai 65535.');
        return;
      }
      const result = await checkPort(port);
      res.json({ ok: true, data: result });
    }),
  );

  // ---------- Settings ----------
  authed.get(
    '/settings',
    wrap((_req, res) => {
      res.json({ ok: true, data: publicSettings() });
    }),
  );

  authed.get(
    '/zones',
    wrap(async (_req, res) => {
      const token = store.settings.cfToken;
      if (!token) {
        res.json({ ok: true, data: [] });
        return;
      }
      if (Date.now() - zoneCache.at < 5 * 60_000) {
        res.json({ ok: true, data: zoneCache.zones });
        return;
      }
      try {
        const zones = await makeCf(token).listZones();
        zoneCache.at = Date.now();
        zoneCache.zones = zones;
        res.json({ ok: true, data: zones });
      } catch {
        res.json({ ok: true, data: [] });
      }
    }),
  );

  authed.post(
    '/settings/test-cloudflare',
    wrap(async (req, res) => {
      const bodyToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
      const token = bodyToken || store.settings.cfToken;
      if (!token) {
        fail(res, 400, 'Token Cloudflare belum diisi.');
        return;
      }
      try {
        const cf = makeCf(token);
        const verify = await cf.verifyToken();
        if (verify.status !== 'active') {
          fail(res, 400, `Token Cloudflare berstatus "${verify.status}", bukan active.`);
          return;
        }
        const zones = await cf.listZones();
        if (!bodyToken) {
          zoneCache.at = Date.now();
          zoneCache.zones = zones;
        }
        res.json({ ok: true, data: { status: verify.status, zones } });
      } catch (err) {
        fail(res, 400, err instanceof CloudflareError ? err.message : 'Gagal memverifikasi token Cloudflare.');
      }
    }),
  );

  authed.put(
    '/settings',
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const patch: { vpsIp?: string; defaultZone?: string; cfToken?: string | null; theme?: ThemeColors } = {};

      if (typeof body.vpsIp === 'string' && body.vpsIp.trim()) {
        const ip = body.vpsIp.trim();
        const okIp = IPV4_RE.test(ip) && ip.split('.').every((p) => Number(p) >= 0 && Number(p) <= 255);
        if (!okIp) {
          fail(res, 400, 'IP VPS tidak valid.');
          return;
        }
        patch.vpsIp = ip;
      }

      if (typeof body.defaultZone === 'string') {
        const zone = body.defaultZone.trim().toLowerCase().replace(/\.$/, '');
        if (!zone) {
          patch.defaultZone = '';
        } else {
          if (!DOMAIN_RE.test(zone)) {
            fail(res, 400, 'Domain default tidak valid.');
            return;
          }
          patch.defaultZone = zone;
        }
      }

      if (body.clearCfToken === true) {
        patch.cfToken = null;
      } else if (typeof body.cfToken === 'string' && body.cfToken.trim()) {
        const token = body.cfToken.trim();
        try {
          const verify = await makeCf(token).verifyToken();
          if (verify.status !== 'active') {
            fail(res, 400, `Token Cloudflare berstatus "${verify.status}", bukan active.`);
            return;
          }
        } catch (err) {
          fail(res, 400, err instanceof CloudflareError ? err.message : 'Token Cloudflare tidak valid.');
          return;
        }
        patch.cfToken = token;
        zoneCache.at = 0;
      }

      if (body.theme !== undefined) {
        const theme = parseTheme(body.theme);
        if (!theme) {
          fail(res, 400, 'Format warna tema tidak valid. Gunakan kode hex #rrggbb.');
          return;
        }
        const ratio = contrastRatio(theme.text, theme.bg);
        if (ratio < MIN_TEXT_CONTRAST) {
          fail(res, 400, `Kontras teks dan latar terlalu rendah (${formatRatio(ratio)}). Minimal 4.5:1.`);
          return;
        }
        patch.theme = theme;
      }

      const saved = store.updateSettings(patch);
      // Sinkronkan ulang semua mapping bila IP VPS berubah.
      if (patch.vpsIp && patch.vpsIp !== config.vpsIp) {
        for (const e of store.listEntries()) {
          await syncEntry(deps, e.id);
        }
      }
      res.json({ ok: true, data: { ...publicSettings(), vpsIp: saved.vpsIp } });
    }),
  );

  authed.post(
    '/settings/password',
    wrap((req, res) => {
      const current = typeof req.body?.current === 'string' ? req.body.current : '';
      const next = typeof req.body?.next === 'string' ? req.body.next : '';
      if (!verifyPassword(current, store.settings.passwordHash)) {
        fail(res, 400, 'Password saat ini salah.');
        return;
      }
      if (next.length < 8) {
        fail(res, 400, 'Password baru minimal 8 karakter.');
        return;
      }
      store.updateSettings({ passwordHash: hashPassword(next) });
      const token = createSessionToken(store.settings.sessionSecret, SESSION_DAYS);
      const secure = config.cookieSecure || req.headers['x-forwarded-proto'] === 'https';
      res.setHeader('Set-Cookie', sessionCookie(token, SESSION_DAYS, secure));
      res.json({ ok: true, data: { changed: true } });
    }),
  );

  // ---------- PM2 ----------
  authed.get(
    '/pm2',
    wrap(async (_req, res) => {
      res.json({ ok: true, data: await pm2.overview() });
    }),
  );

  authed.post(
    '/pm2/apps',
    wrap(async (req, res) => {
      try {
        const created = await pm2.createApp(req.body);
        if (created.config) await openAppPorts(created.config.cwd, created.config.script, created.config.env);
        res.status(201).json({ ok: true, data: created });
      } catch (err) {
        handlePm2Error(res, err);
      }
    }),
  );

  authed.put(
    '/pm2/apps/:id',
    wrap(async (req, res) => {
      try {
        const updated = await pm2.updateApp(routeParam(req, 'id'), req.body);
        if (updated.config) await openAppPorts(updated.config.cwd, updated.config.script, updated.config.env);
        res.json({ ok: true, data: updated });
      } catch (err) {
        handlePm2Error(res, err);
      }
    }),
  );

  authed.delete(
    '/pm2/apps/:id',
    wrap(async (req, res) => {
      try {
        await pm2.deleteApp(routeParam(req, 'id'));
        res.json({ ok: true, data: { removed: true } });
      } catch (err) {
        handlePm2Error(res, err);
      }
    }),
  );

  authed.post(
    '/pm2/apps/:name/:action',
    wrap(async (req, res) => {
      try {
        const action = routeParam(req, 'action');
        const updated = await pm2.controlApp(routeParam(req, 'name'), action);
        if ((action === 'start' || action === 'restart' || action === 'reload') && updated.config) {
          await openAppPorts(updated.config.cwd, updated.config.script, updated.config.env);
        }
        res.json({ ok: true, data: updated });
      } catch (err) {
        handlePm2Error(res, err);
      }
    }),
  );

  authed.get(
    '/pm2/apps/:name/detail',
    wrap(async (req, res) => {
      try {
        const detail = await pm2.describeApp(routeParam(req, 'name'));
        res.json({ ok: true, data: detail });
      } catch (err) {
        handlePm2Error(res, err);
      }
    }),
  );

  authed.post(
    '/pm2/flush',
    wrap(async (_req, res) => {
      try {
        res.json({ ok: true, data: await pm2.flushAll() });
      } catch (err) {
        handlePm2Error(res, err);
      }
    }),
  );

  authed.get(
    '/pm2/logs',
    wrap(async (req, res) => {
      try {
        const result = await pm2.logs(queryString(req.query.name), Number(queryString(req.query.lines) || '200'));
        res.json({ ok: true, data: result });
      } catch (err) {
        handlePm2Error(res, err);
      }
    }),
  );

  authed.post(
    '/pm2/save',
    wrap(async (_req, res) => {
      try {
        res.json({ ok: true, data: await pm2.save() });
      } catch (err) {
        handlePm2Error(res, err);
      }
    }),
  );

  authed.post(
    '/pm2/startup',
    wrap(async (_req, res) => {
      try {
        res.json({ ok: true, data: await pm2.enableStartup() });
      } catch (err) {
        handlePm2Error(res, err);
      }
    }),
  );

  authed.get(
    '/pm2/fs',
    wrap((req, res) => {
      try {
        res.json({ ok: true, data: listDirectory(queryString(req.query.path), browseDefault) });
      } catch (err) {
        fail(res, 400, err instanceof Error ? err.message : 'Gagal membaca folder.');
      }
    }),
  );

  authed.get(
    '/pm2/inspect',
    wrap((req, res) => {
      try {
        const script = queryString(req.query.script) || undefined;
        res.json({ ok: true, data: inspectFolder(queryString(req.query.path), browseDefault, script) });
      } catch (err) {
        fail(res, 400, err instanceof Error ? err.message : 'Gagal memeriksa folder.');
      }
    }),
  );

  // ---------- File script PM2 (CRUD + upload) ----------
  function handlePm2FileError(res: Response, err: unknown): void {
    if (err instanceof Pm2FileError) {
      fail(res, err.status, err.message);
      return;
    }
    throw err;
  }

  async function openAppPorts(cwd: string, script: string, env: Record<string, string> | undefined): Promise<void> {
    if (config.simulate) return;
    let port = Number(env?.PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      try {
        port = scanPort(cwd, {}, [script]).detectedPort?.port ?? NaN;
      } catch {
        port = NaN;
      }
    }
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      try {
        await ensurePortOpen(port);
      } catch {
        // pembukaan firewall bersifat best-effort
      }
    }
  }

  authed.get(
    '/pm2/files',
    wrap((req, res) => {
      try {
        res.json({ ok: true, data: listPm2Files(queryString(req.query.path)) });
      } catch (err) {
        handlePm2FileError(res, err);
      }
    }),
  );

  authed.get(
    '/pm2/file',
    wrap((req, res) => {
      try {
        res.json({ ok: true, data: readPm2File(queryString(req.query.path), queryString(req.query.file)) });
      } catch (err) {
        handlePm2FileError(res, err);
      }
    }),
  );

  authed.post(
    '/pm2/file',
    wrap((req, res) => {
      try {
        const body = (req.body ?? {}) as { path?: unknown; file?: unknown; content?: unknown };
        const created = createPm2File({
          path: typeof body.path === 'string' ? body.path : undefined,
          file: typeof body.file === 'string' ? body.file : undefined,
          content: typeof body.content === 'string' ? body.content : undefined,
        });
        res.status(201).json({ ok: true, data: created });
      } catch (err) {
        handlePm2FileError(res, err);
      }
    }),
  );

  authed.put(
    '/pm2/file',
    wrap((req, res) => {
      try {
        const body = (req.body ?? {}) as { path?: unknown; file?: unknown; content?: unknown };
        const updated = updatePm2File({
          path: typeof body.path === 'string' ? body.path : undefined,
          file: typeof body.file === 'string' ? body.file : undefined,
          content: typeof body.content === 'string' ? body.content : undefined,
        });
        res.json({ ok: true, data: updated });
      } catch (err) {
        handlePm2FileError(res, err);
      }
    }),
  );

  authed.delete(
    '/pm2/file',
    wrap((req, res) => {
      try {
        res.json({ ok: true, data: deletePm2File(queryString(req.query.path), queryString(req.query.file)) });
      } catch (err) {
        handlePm2FileError(res, err);
      }
    }),
  );

  authed.post(
    '/pm2/upload',
    wrap((req, res) => {
      try {
        const body = (req.body ?? {}) as {
          path?: unknown;
          filename?: unknown;
          contentBase64?: unknown;
          overwrite?: unknown;
        };
        const saved = uploadPm2File({
          path: typeof body.path === 'string' ? body.path : undefined,
          filename: typeof body.filename === 'string' ? body.filename : undefined,
          contentBase64: typeof body.contentBase64 === 'string' ? body.contentBase64 : undefined,
          overwrite: body.overwrite === true,
        });
        res.status(201).json({ ok: true, data: saved });
      } catch (err) {
        handlePm2FileError(res, err);
      }
    }),
  );

  authed.post(
    '/pm2/install-deps',
    wrap((req, res) => {
      const rawPath = typeof req.body?.path === 'string' ? req.body.path : '';
      const rawScript = typeof req.body?.script === 'string' ? req.body.script : undefined;
      if (!rawPath.trim()) {
        fail(res, 400, 'Folder aplikasi wajib dipilih.');
        return;
      }
      let inspect: FolderInspect;
      try {
        inspect = inspectFolder(rawPath, browseDefault, rawScript);
      } catch (err) {
        fail(res, 400, err instanceof Error ? err.message : 'Gagal memeriksa folder.');
        return;
      }
      if (inspect.installSteps.length === 0) {
        fail(res, 400, 'Semua paket sudah terpasang. Tidak ada yang perlu dipasang.');
        return;
      }
      const command = inspect.installSteps.map((step) => step.command).join(' && ');
      const outcome = terminal.run(command, inspect.path);
      if (!outcome.ok) {
        fail(res, 400, outcome.error);
        return;
      }
      res.status(202).json({ ok: true, data: outcome.job });
    }),
  );

  // ---------- Paket & Tools ----------
  authed.get(
    '/system/tools',
    wrap(async (_req, res) => {
      res.json({ ok: true, data: await checkSystemTools(config.simulate) });
    }),
  );

  authed.post(
    '/system/tools/install',
    wrap((req, res) => {
      const key = typeof req.body?.key === 'string' ? req.body.key : '';
      const command = installCommandForTool(key);
      if (!command) {
        fail(res, 400, 'Tool tidak dikenal atau tidak bisa dipasang otomatis.');
        return;
      }
      const outcome = terminal.run(command);
      if (!outcome.ok) {
        fail(res, 400, outcome.error);
        return;
      }
      res.status(202).json({ ok: true, data: outcome.job });
    }),
  );

  // ---------- Subdomain & Web Deristaku ----------
  authed.get(
    '/subdomains',
    wrap((_req, res) => {
      res.json({ ok: true, data: listSubdomainData(subdomainDeps) });
    }),
  );

  authed.post(
    '/subdomains',
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as Partial<CreateSubdomainInput>;
      const kind: SubdomainKind | null = body.kind === 'random' || body.kind === 'custom' ? body.kind : null;
      if (!kind) {
        fail(res, 400, 'Jenis subdomain harus "random" atau "custom".');
        return;
      }
      try {
        const result =
          kind === 'random'
            ? await createRandomSubdomain(subdomainDeps)
            : await createCustomSubdomain(subdomainDeps, typeof body.label === 'string' ? body.label : '');
        res.status(201).json({ ok: true, data: result, ...(result.warnings.length ? { warnings: result.warnings } : {}) });
      } catch (err) {
        handleSubdomainError(res, err);
      }
    }),
  );

  authed.delete(
    '/subdomains/:id',
    wrap(async (req, res) => {
      try {
        const result = await removeSubdomain(subdomainDeps, routeParam(req, 'id'));
        res.json({ ok: true, data: result, ...(result.warnings.length ? { warnings: result.warnings } : {}) });
      } catch (err) {
        handleSubdomainError(res, err);
      }
    }),
  );

  authed.get(
    '/web-sites/:id/files',
    wrap((req, res) => {
      const site = store.getWebSite(routeParam(req, 'id'));
      if (!site) {
        fail(res, 404, 'Situs web tidak ditemukan.');
        return;
      }
      res.json({ ok: true, data: webSiteView(config, site) });
    }),
  );

  authed.post(
    '/web-sites/:id/upload',
    wrap((req, res) => {
      const site = store.getWebSite(routeParam(req, 'id'));
      if (!site) {
        fail(res, 404, 'Situs web tidak ditemukan.');
        return;
      }
      const files = Array.isArray(req.body?.files) ? req.body.files : null;
      if (!files) {
        fail(res, 400, 'Data upload tidak valid. Pilih file dari perangkat lalu coba lagi.');
        return;
      }
      try {
        const result = uploadWebFiles(config, site, files);
        store.touchWebSite(site.id);
        res.json({ ok: true, data: result });
      } catch (err) {
        handleSubdomainError(res, err);
      }
    }),
  );

  authed.delete(
    '/web-sites/:id/files',
    wrap((req, res) => {
      const site = store.getWebSite(routeParam(req, 'id'));
      if (!site) {
        fail(res, 404, 'Situs web tidak ditemukan.');
        return;
      }
      try {
        deleteWebFile(config, site, queryString(req.query.path));
        store.touchWebSite(site.id);
        res.json({ ok: true, data: webSiteView(config, site) });
      } catch (err) {
        handleSubdomainError(res, err);
      }
    }),
  );

  // ---------- Terminal ----------
  authed.post(
    '/terminal/run',
    wrap((req, res) => {
      const command = typeof req.body?.command === 'string' ? req.body.command : '';
      const cwd = typeof req.body?.cwd === 'string' ? req.body.cwd : undefined;
      const outcome = terminal.run(command, cwd);
      if (!outcome.ok) {
        fail(res, 400, outcome.error);
        return;
      }
      res.status(202).json({ ok: true, data: outcome.job });
    }),
  );

  authed.get(
    '/terminal/jobs/:id',
    wrap((req, res) => {
      const job = terminal.get(routeParam(req, 'id'));
      if (!job) {
        fail(res, 404, 'Job terminal tidak ditemukan.');
        return;
      }
      res.json({ ok: true, data: job });
    }),
  );

  authed.delete(
    '/terminal/jobs/:id',
    wrap((req, res) => {
      const id = routeParam(req, 'id');
      const job = terminal.get(id);
      if (!job) {
        fail(res, 404, 'Job terminal tidak ditemukan.');
        return;
      }
      res.json({ ok: true, data: { cancelled: terminal.cancel(id) } });
    }),
  );

  app.use('/api', authed);

  app.use('/api', (_req, res) => {
    fail(res, 404, 'Endpoint tidak ditemukan.');
  });

  // ---------- Frontend statis ----------
  const indexFile = path.join(config.webDist, 'index.html');
  app.use(express.static(config.webDist, { index: false }));
  app.use((req, res, next) => {
    if (req.method !== 'GET') {
      next();
      return;
    }
    if (fs.existsSync(indexFile)) {
      res.sendFile(indexFile);
    } else {
      res.status(503).type('text/plain').send('Frontend belum dibuild. Jalankan "npm run build" atau "npm run dev".');
    }
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if ((err as { type?: string })?.type === 'entity.too.large') {
      fail(res, 413, 'Ukuran upload terlalu besar (maksimal 12 MB sekali upload).');
      return;
    }
    if ((err as { type?: string })?.type === 'entity.parse.failed') {
      fail(res, 400, 'Format data request tidak valid.');
      return;
    }
    const message = err instanceof Error ? err.message : 'Terjadi kesalahan pada server.';
    fail(res, 500, message);
  });

  return app;
}
