import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { bootstrapStore, createApp } from '../src/server/app.js';
import { SimulatedCloudflareClient } from '../src/server/cloudflare.js';
import type { Config } from '../src/server/config.js';
import { Store } from '../src/server/store.js';
import type { ActivateResult, LicenseInfo, PublicLicenseResult } from '../src/shared/types.js';
import {
  fqdnFor,
  isValidLicenseCode,
  isValidPublicIpv4,
  normalizeLicenseCode,
  nsFqdnFor,
  validateSubdomainLabel,
} from '../src/shared/validation.js';

interface Res {
  status: number;
  json: Record<string, unknown>;
  cookie: string | null;
}

function makeHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lisensi-test-'));
  const config: Config = {
    port: 0,
    bindHost: '127.0.0.1',
    dataDir: dir,
    dbPath: path.join(dir, 'license.db'),
    webDist: path.join(dir, 'no-web'),
    userHost: 'user.test',
    adminHost: 'admins.test',
    cookieSecure: false,
    sessionSecret: 'test-secret-key',
    adminPassword: 'rahasia-admin-123',
    cfApiToken: '',
    cfAuthEmail: '',
    cfApiKey: '',
    simulate: true,
    seedDomains: ['own.web.id', 'dendikusnandi.my.id'],
    hostModes: { 'user.test': 'user', 'admins.test': 'admin' },
  };
  const store = new Store(config.dbPath);
  const cf = new SimulatedCloudflareClient();
  let server: http.Server;
  let port = 0;

  async function req(
    method: string,
    pathname: string,
    opts: { host?: string; body?: unknown; cookie?: string } = {},
  ): Promise<Res> {
    const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    return new Promise((resolve, reject) => {
      const r = http.request(
        {
          host: '127.0.0.1',
          port,
          method,
          path: pathname,
          headers: {
            Host: opts.host ?? 'user.test',
            ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
            ...(opts.cookie ? { Cookie: opts.cookie } : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json: Record<string, unknown> = {};
            try {
              json = JSON.parse(text) as Record<string, unknown>;
            } catch {
              json = { raw: text };
            }
            const setCookie = res.headers['set-cookie']?.[0];
            resolve({
              status: res.statusCode ?? 0,
              json,
              cookie: setCookie ? setCookie.split(';')[0]! : null,
            });
          });
        },
      );
      r.on('error', reject);
      if (payload) r.write(payload);
      r.end();
    });
  }

  async function start(): Promise<void> {
    await bootstrapStore(config, store, cf);
    const app = createApp({ config, store, cf });
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    port = (server.address() as AddressInfo).port;
  }

  async function stop(): Promise<void> {
    if (server) {
      server.close();
      await once(server, 'close');
    }
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return { config, store, cf, req, start, stop };
}

async function loginAdmin(h: ReturnType<typeof makeHarness>): Promise<string> {
  const res = await h.req('POST', '/api/admin/login', {
    host: 'admins.test',
    body: { password: 'rahasia-admin-123' },
  });
  assert.equal(res.status, 200);
  assert.ok(res.cookie, 'cookie sesi harus ada');
  return res.cookie!;
}

describe('validasi bersama', () => {
  it('membentuk FQDN dan NS SlowDNS ns-<subdomain>', () => {
    assert.equal(fqdnFor('sg', 'own.web.id'), 'sg.own.web.id');
    assert.equal(nsFqdnFor('sg.own.web.id'), 'ns-sg.own.web.id');
    assert.equal(nsFqdnFor(fqdnFor('id', 'own.web.id')), 'ns-id.own.web.id');
  });

  it('menolak subdomain tidak valid dan yang dicadangkan', () => {
    assert.equal(validateSubdomainLabel('sg'), null);
    assert.equal(validateSubdomainLabel('SG'), null);
    assert.match(validateSubdomainLabel('ns-sg') ?? '', /ns-/);
    assert.match(validateSubdomainLabel('user') ?? '', /dicadangkan/);
    assert.match(validateSubdomainLabel('sg.own.web.id') ?? '', /satu label/);
    assert.notEqual(validateSubdomainLabel('-bad'), null);
    assert.notEqual(validateSubdomainLabel(''), null);
  });

  it('validasi IP publik dan kode lisensi', () => {
    assert.equal(isValidPublicIpv4('203.0.113.10'), true);
    assert.equal(isValidPublicIpv4('10.0.0.1'), false);
    assert.equal(isValidPublicIpv4('192.168.1.5'), false);
    assert.equal(isValidPublicIpv4('127.0.0.1'), false);
    assert.equal(isValidPublicIpv4('999.1.1.1'), false);
    assert.equal(isValidLicenseCode('DRS-ABCD-EFGH-JKLM'), true);
    assert.equal(normalizeLicenseCode('drs abcd efgh jklm'), 'DRS-ABCD-EFGH-JKLM');
    assert.equal(isValidLicenseCode('ABC'), false);
  });
});

describe('alur lisensi publik + aktivasi setup', () => {
  const h = makeHarness();
  let code = '';

  before(async () => {
    await h.start();
  });
  after(async () => {
    await h.stop();
  });

  it('meta user memuat domain aktif', async () => {
    const res = await h.req('GET', '/api/meta');
    assert.equal(res.status, 200);
    assert.equal(res.json.mode, 'user');
    const domains = res.json.domains as { name: string }[];
    assert.deepEqual(
      domains.map((d) => d.name),
      ['own.web.id', 'dendikusnandi.my.id'],
    );
  });

  it('menolak input tidak valid', async () => {
    const badIp = await h.req('POST', '/api/public/licenses', {
      body: { ip: '10.0.0.1', domain: 'own.web.id', subdomain: 'sg' },
    });
    assert.equal(badIp.status, 400);
    assert.equal(badIp.json.field, 'ip');

    const badSub = await h.req('POST', '/api/public/licenses', {
      body: { ip: '203.0.113.10', domain: 'own.web.id', subdomain: 'ns-sg' },
    });
    assert.equal(badSub.status, 400);
    assert.equal(badSub.json.field, 'subdomain');

    const reserved = await h.req('POST', '/api/public/licenses', {
      body: { ip: '203.0.113.10', domain: 'own.web.id', subdomain: 'user' },
    });
    assert.equal(reserved.status, 400);

    const badDomain = await h.req('POST', '/api/public/licenses', {
      body: { ip: '203.0.113.10', domain: 'tidak-ada.com', subdomain: 'sg' },
    });
    assert.equal(badDomain.status, 400);
    assert.equal(badDomain.json.field, 'domain');
  });

  it('membuat lisensi lalu mengunci satu IP hanya untuk satu lisensi', async () => {
    const res = await h.req('POST', '/api/public/licenses', {
      body: { ip: '203.0.113.10', domain: 'own.web.id', subdomain: 'sg' },
    });
    assert.equal(res.status, 201);
    const lic = res.json.license as PublicLicenseResult;
    assert.match(lic.code, /^DRS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.equal(lic.fqdn, 'sg.own.web.id');
    assert.equal(lic.nsFqdn, 'ns-sg.own.web.id');
    assert.equal(lic.status, 'issued');
    code = lic.code;

    const again = await h.req('POST', '/api/public/licenses', {
      body: { ip: '203.0.113.10', domain: 'own.web.id', subdomain: 'lain' },
    });
    assert.equal(again.status, 409);
    assert.equal(again.json.field, 'ip');

    const sameSub = await h.req('POST', '/api/public/licenses', {
      body: { ip: '203.0.113.11', domain: 'own.web.id', subdomain: 'sg' },
    });
    assert.equal(sameSub.status, 409);
    assert.equal(sameSub.json.field, 'subdomain');

    const lookup = await h.req('GET', '/api/public/licenses/lookup?ip=203.0.113.10');
    assert.equal(lookup.status, 200);
    assert.equal((lookup.json.license as PublicLicenseResult).code, code);

    const lookup404 = await h.req('GET', '/api/public/licenses/lookup?ip=203.0.113.99');
    assert.equal(lookup404.status, 404);
  });

  it('menolak subdomain yang sudah ada di DNS Cloudflare', async () => {
    const zoneId = await h.cf.findZoneId('own.web.id');
    await h.cf.createRecord(zoneId, {
      type: 'A',
      name: 'dipakai.own.web.id',
      content: '198.51.100.7',
      ttl: 1,
      proxied: false,
    });
    const res = await h.req('POST', '/api/public/licenses', {
      body: { ip: '203.0.113.12', domain: 'own.web.id', subdomain: 'dipakai' },
    });
    assert.equal(res.status, 409);
    assert.match(String(res.json.error), /sudah terdaftar di DNS/);
  });

  it('aktivasi setup: validasi kode & IP, lalu buat record A + NS', async () => {
    const wrongFormat = await h.req('POST', '/api/setup/activate', { body: { code: 'xxx', ip: '203.0.113.10' } });
    assert.equal(wrongFormat.status, 400);

    const notFound = await h.req('POST', '/api/setup/activate', {
      body: { code: 'DRS-AAAA-BBBB-CCCC', ip: '203.0.113.10' },
    });
    assert.equal(notFound.status, 404);

    const wrongIp = await h.req('POST', '/api/setup/activate', { body: { code, ip: '203.0.113.77' } });
    assert.equal(wrongIp.status, 403);

    const ok = await h.req('POST', '/api/setup/activate', { body: { code, ip: '203.0.113.10' } });
    assert.equal(ok.status, 200);
    const result = ok.json as unknown as ActivateResult;
    assert.equal(result.fqdn, 'sg.own.web.id');
    assert.equal(result.ns, 'ns-sg.own.web.id');
    assert.equal(result.status, 'active');
    assert.equal(result.dns.created, true);
    assert.deepEqual(result.dns.aRecord, { name: 'sg.own.web.id', type: 'A', content: '203.0.113.10' });
    assert.deepEqual(result.dns.nsRecord, { name: 'ns-sg.own.web.id', type: 'NS', content: 'sg.own.web.id' });

    const zoneId = await h.cf.findZoneId('own.web.id');
    const a = await h.cf.listRecords(zoneId, 'sg.own.web.id');
    assert.equal(a.length, 1);
    assert.equal(a[0]!.type, 'A');
    assert.equal(a[0]!.content, '203.0.113.10');
    assert.equal(a[0]!.proxied, false);
    const ns = await h.cf.listRecords(zoneId, 'ns-sg.own.web.id');
    assert.equal(ns.length, 1);
    assert.equal(ns[0]!.type, 'NS');
    assert.equal(ns[0]!.content, 'sg.own.web.id');

    const replay = await h.req('POST', '/api/setup/activate', { body: { code, ip: '203.0.113.10' } });
    assert.equal(replay.status, 200);
    assert.equal((replay.json.dns as { created: boolean }).created, false);
    assert.equal((await h.cf.listRecords(zoneId, 'sg.own.web.id')).length, 1);
    assert.equal((await h.cf.listRecords(zoneId, 'ns-sg.own.web.id')).length, 1);

    const stored = h.store.getLicenseByIp('203.0.113.10');
    assert.equal(stored?.status, 'active');
    assert.ok(stored?.dnsAId);
    assert.ok(stored?.dnsNsId);
    assert.ok(stored?.activatedAt);
  });

  it('menolak lisensi yang dicabut', async () => {
    const lic = h.store.getLicenseByIp('203.0.113.10')!;
    h.store.updateLicense(lic.id, { status: 'revoked' });
    const res = await h.req('POST', '/api/setup/activate', { body: { code, ip: '203.0.113.10' } });
    assert.equal(res.status, 403);
    h.store.updateLicense(lic.id, { status: 'active' });
  });
});

describe('isolasi host & web admin', () => {
  const h = makeHarness();

  before(async () => {
    await h.start();
  });
  after(async () => {
    await h.stop();
  });

  it('admin hanya di host admin, publik hanya di host user', async () => {
    const pubOnAdmin = await h.req('POST', '/api/public/licenses', {
      host: 'admins.test',
      body: { ip: '203.0.113.20', domain: 'own.web.id', subdomain: 'a1' },
    });
    assert.equal(pubOnAdmin.status, 404);

    const adminOnUser = await h.req('GET', '/api/admin/licenses');
    assert.equal(adminOnUser.status, 404);

    const loginOnUser = await h.req('POST', '/api/admin/login', { body: { password: 'rahasia-admin-123' } });
    assert.equal(loginOnUser.status, 404);

    const unknownHost = await h.req('GET', '/api/meta', { host: 'evil.test' });
    assert.equal(unknownHost.status, 404);
  });

  it('login, CRUD lisensi, domain, pengaturan, password, log', async () => {
    const unauth = await h.req('GET', '/api/admin/licenses', { host: 'admins.test' });
    assert.equal(unauth.status, 401);

    const wrong = await h.req('POST', '/api/admin/login', { host: 'admins.test', body: { password: 'salah' } });
    assert.equal(wrong.status, 401);

    const cookie = await loginAdmin(h);
    const authHeaders = { host: 'admins.test', cookie };

    const create = await h.req('POST', '/api/admin/licenses', {
      ...authHeaders,
      body: { ip: '203.0.113.30', domain: 'dendikusnandi.my.id', subdomain: 'vip1', notes: 'tes admin' },
    });
    assert.equal(create.status, 201);
    const lic = create.json.license as LicenseInfo;
    assert.equal(lic.fqdn, 'vip1.dendikusnandi.my.id');
    assert.equal(lic.nsFqdn, 'ns-vip1.dendikusnandi.my.id');
    assert.equal(lic.status, 'issued');

    const dupIp = await h.req('POST', '/api/admin/licenses', {
      ...authHeaders,
      body: { ip: '203.0.113.30', domain: 'dendikusnandi.my.id', subdomain: 'vip2' },
    });
    assert.equal(dupIp.status, 409);

    const list = await h.req('GET', '/api/admin/licenses?q=vip1', { ...authHeaders });
    assert.equal(list.status, 200);
    assert.equal((list.json.licenses as LicenseInfo[]).length, 1);

    const edit = await h.req('PUT', `/api/admin/licenses/${lic.id}`, {
      ...authHeaders,
      body: { ip: '203.0.113.30', domain: 'dendikusnandi.my.id', subdomain: 'vip3', notes: 'diganti' },
    });
    assert.equal(edit.status, 200);
    assert.equal((edit.json.license as LicenseInfo).fqdn, 'vip3.dendikusnandi.my.id');
    assert.equal((edit.json.license as LicenseInfo).notes, 'diganti');

    const regen = await h.req('POST', `/api/admin/licenses/${lic.id}/regenerate`, { ...authHeaders });
    assert.equal(regen.status, 200);
    const newCode = (regen.json.license as LicenseInfo).code;
    assert.notEqual(newCode, lic.code);

    const sync = await h.req('POST', `/api/admin/licenses/${lic.id}/sync`, { ...authHeaders });
    assert.equal(sync.status, 200);
    assert.equal((sync.json.license as LicenseInfo).status, 'active');
    const zoneId = await h.cf.findZoneId('dendikusnandi.my.id');
    assert.equal((await h.cf.listRecords(zoneId, 'vip3.dendikusnandi.my.id')).length, 1);
    assert.equal((await h.cf.listRecords(zoneId, 'ns-vip3.dendikusnandi.my.id')).length, 1);

    const revoke = await h.req('POST', `/api/admin/licenses/${lic.id}/status`, {
      ...authHeaders,
      body: { status: 'revoked' },
    });
    assert.equal(revoke.status, 200);
    assert.equal((revoke.json.license as LicenseInfo).status, 'revoked');

    const editTarget = await h.req('PUT', `/api/admin/licenses/${lic.id}`, {
      ...authHeaders,
      body: { ip: '203.0.113.30', domain: 'dendikusnandi.my.id', subdomain: 'vip4' },
    });
    assert.equal(editTarget.status, 200);
    const afterTarget = editTarget.json.license as LicenseInfo;
    assert.equal(afterTarget.fqdn, 'vip4.dendikusnandi.my.id');
    assert.equal(afterTarget.dnsAId, null);
    assert.equal(afterTarget.status, 'issued');
    assert.equal((await h.cf.listRecords(zoneId, 'vip3.dendikusnandi.my.id')).length, 0);

    const del = await h.req('DELETE', `/api/admin/licenses/${lic.id}?dns=1`, { ...authHeaders });
    assert.equal(del.status, 200);
    assert.equal(h.store.getLicenseById(lic.id), null);

    // Domain CRUD
    const domainsList = await h.req('GET', '/api/admin/domains', { ...authHeaders });
    assert.equal(domainsList.status, 200);
    const own = (domainsList.json.domains as { id: number; name: string }[]).find((d) => d.name === 'own.web.id')!;

    const addDomain = await h.req('POST', '/api/admin/domains', { ...authHeaders, body: { name: 'contoh.id' } });
    assert.equal(addDomain.status, 201);
    const newDomain = addDomain.json.domain as { id: number; name: string; zoneId: string };
    assert.equal(newDomain.zoneId, 'sim-zone-contoh.id');

    const toggle = await h.req('PUT', `/api/admin/domains/${own.id}`, { ...authHeaders, body: { active: false } });
    assert.equal(toggle.status, 200);
    assert.equal((toggle.json.domain as { active: boolean }).active, false);
    const metaOff = await h.req('GET', '/api/meta');
    assert.deepEqual(
      (metaOff.json.domains as { name: string }[]).map((d) => d.name),
      ['dendikusnandi.my.id', 'contoh.id'],
    );
    await h.req('PUT', `/api/admin/domains/${own.id}`, { ...authHeaders, body: { active: true } });

    const usedByLicense = await h.req('POST', '/api/admin/licenses', {
      ...authHeaders,
      body: { ip: '203.0.113.31', domain: 'contoh.id', subdomain: 'app' },
    });
    assert.equal(usedByLicense.status, 201);
    const delUsedDomain = await h.req('DELETE', `/api/admin/domains/${newDomain.id}`, { ...authHeaders });
    assert.equal(delUsedDomain.status, 409);
    const usedLic = (usedByLicense.json.license as LicenseInfo).id;
    await h.req('DELETE', `/api/admin/licenses/${usedLic}`, { ...authHeaders });
    const delDomain = await h.req('DELETE', `/api/admin/domains/${newDomain.id}`, { ...authHeaders });
    assert.equal(delDomain.status, 200);

    // Settings
    const setRes = await h.req('PUT', '/api/admin/settings', {
      ...authHeaders,
      body: {
        siteTitle: 'Lisensi Dendi',
        siteDescription: 'Deskripsi baru',
        contactWhatsapp: '6281234567890',
        contactTelegram: '@dendi',
        contactNote: 'Hubungi kami',
        registrationOpen: false,
      },
    });
    assert.equal(setRes.status, 200);
    assert.equal((setRes.json.settings as { siteTitle: string }).siteTitle, 'Lisensi Dendi');
    assert.equal((setRes.json.settings as { registrationOpen: boolean }).registrationOpen, false);

    const closed = await h.req('POST', '/api/public/licenses', {
      body: { ip: '203.0.113.40', domain: 'own.web.id', subdomain: 'tutup' },
    });
    assert.equal(closed.status, 403);
    await h.req('PUT', '/api/admin/settings', { ...authHeaders, body: { registrationOpen: true } });

    // Password
    const badPass = await h.req('POST', '/api/admin/password', {
      ...authHeaders,
      body: { current: 'salah', next: 'password-baru-123' },
    });
    assert.equal(badPass.status, 400);
    const shortPass = await h.req('POST', '/api/admin/password', {
      ...authHeaders,
      body: { current: 'rahasia-admin-123', next: 'pendek' },
    });
    assert.equal(shortPass.status, 400);
    const changePass = await h.req('POST', '/api/admin/password', {
      ...authHeaders,
      body: { current: 'rahasia-admin-123', next: 'password-baru-123' },
    });
    assert.equal(changePass.status, 200);
    const oldLogin = await h.req('POST', '/api/admin/login', {
      host: 'admins.test',
      body: { password: 'rahasia-admin-123' },
    });
    assert.equal(oldLogin.status, 401);
    const newLogin = await h.req('POST', '/api/admin/login', {
      host: 'admins.test',
      body: { password: 'password-baru-123' },
    });
    assert.equal(newLogin.status, 200);

    // Events
    const events = await h.req('GET', '/api/admin/events?limit=50', { host: 'admins.test', cookie });
    assert.equal(events.status, 200);
    const types = (events.json.events as { type: string }[]).map((e) => e.type);
    assert.ok(types.includes('license_created') || types.includes('admin_license_created'));
    assert.ok(types.includes('admin_dns_sync'));
    assert.ok(types.includes('admin_password_changed'));

    const logout = await h.req('POST', '/api/admin/logout', { host: 'admins.test', cookie });
    assert.equal(logout.status, 200);
  });

  it('menolak akses API admin dengan cookie palsu', async () => {
    const res = await h.req('GET', '/api/admin/licenses', {
      host: 'admins.test',
      cookie: 'lisensi_session=palsu.signature',
    });
    assert.equal(res.status, 401);
  });
});
