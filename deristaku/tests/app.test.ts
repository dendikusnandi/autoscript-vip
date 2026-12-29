import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Entry, EntryView, PublicSettings, ThemeColors } from '../src/shared/types.js';
import { DEFAULT_THEME } from '../src/shared/theme.js';
import { createApp } from '../src/server/app.js';
import { CloudflareError, type CfClient, type CfDnsRecord, type CfRecordInput } from '../src/server/cloudflare.js';
import { loadConfig } from '../src/server/config.js';
import { renderNginxConfig } from '../src/server/nginx.js';
import { Store } from '../src/server/store.js';

class MockCf implements CfClient {
  zones = [{ id: 'zone-1', name: 'dendikusnandi.my.id' }];
  records: CfDnsRecord[] = [];
  private seq = 1;

  async verifyToken() {
    return { status: 'active' };
  }
  async listZones() {
    return this.zones;
  }
  async findZoneByName(name: string) {
    return this.zones.find((z) => z.name === name) ?? null;
  }
  async listARecords(_zoneId: string, name: string) {
    return this.records.filter((r) => r.name === name && r.type === 'A');
  }
  async listRecords(_zoneId: string, name: string, type?: string) {
    return this.records.filter((r) => r.name === name && (!type || r.type === type));
  }
  async createRecord(_zoneId: string, input: CfRecordInput) {
    const rec: CfDnsRecord = { id: `rec-${this.seq++}`, ...input };
    this.records.push(rec);
    return rec;
  }
  async updateRecord(_zoneId: string, id: string, input: CfRecordInput) {
    const idx = this.records.findIndex((r) => r.id === id);
    if (idx === -1) throw new CloudflareError('Record DNS tidak ditemukan.', 404, 81044);
    const rec: CfDnsRecord = { id, ...input };
    this.records[idx] = rec;
    return rec;
  }
  async deleteRecord(_zoneId: string, id: string) {
    this.records = this.records.filter((r) => r.id !== id);
  }
  originRules: { zoneId: string; ref: string; expression: string; port: number }[] = [];
  sslModes: Record<string, string> = {};
  async ensureOriginRule(zoneId: string, input: { ref: string; expression: string; description: string; port: number }) {
    this.originRules = this.originRules.filter((r) => !(r.zoneId === zoneId && r.ref === input.ref));
    this.originRules.push({ zoneId, ref: input.ref, expression: input.expression, port: input.port });
  }
  async deleteOriginRule(zoneId: string, ref: string) {
    this.originRules = this.originRules.filter((r) => !(r.zoneId === zoneId && r.ref === ref));
  }
  async ensureZoneSsl(zoneId: string) {
    const mode = this.sslModes[zoneId] ?? 'full';
    if (mode !== 'full' && mode !== 'strict') {
      this.sslModes[zoneId] = 'full';
      return { changed: true, mode: 'full' };
    }
    return { changed: false, mode };
  }
}

interface Ctx {
  base: string;
  cf: MockCf;
  store: Store;
  cookie: string;
  server: http.Server;
}

let ctx: Ctx;

async function call<T>(
  method: string,
  route: string,
  body?: unknown,
  opts: { cookie?: string | null } = {},
): Promise<{ status: number; json: { ok: boolean; data?: T; error?: string; warnings?: string[] } }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const cookie = opts.cookie === undefined ? ctx.cookie : opts.cookie;
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${ctx.base}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as { ok: boolean; data?: T; error?: string; warnings?: string[] };
  return { status: res.status, json };
}

const validEntry = {
  name: 'Bot Telegram',
  zone: 'dendikusnandi.my.id',
  subdomain: 'bot',
  port: 3000,
  proxied: true,
  enabled: true,
  notes: 'bot polling',
};

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'derista-test-'));
  const config = loadConfig({
    simulate: true,
    dataDir: dir,
    webRoot: path.join(dir, 'web-root'),
    nginxHttpPort: 2052,
    nginxHttpsPort: 2053,
    adminPasswordEnv: 'test-admin-pw',
    vpsIp: '157.15.125.110',
    defaultZone: 'dendikusnandi.my.id',
  });
  const store = new Store(dir, {
    vpsIp: config.vpsIp,
    defaultZone: config.defaultZone,
    adminPasswordEnv: 'test-admin-pw',
  });
  const cf = new MockCf();
  const app = createApp({ store, config, cfFactory: () => cf });
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${addr.port}`;

  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'test-admin-pw' }),
  });
  assert.equal(loginRes.status, 200);
  const setCookie = loginRes.headers.get('set-cookie');
  assert.ok(setCookie, 'login harus mengirim cookie sesi');
  ctx = { base, cf, store, cookie: setCookie.split(';')[0] ?? '', server };
});

after(() => {
  ctx.server.close();
});

describe('autentikasi', () => {
  it('menolak akses tanpa sesi', async () => {
    const res = await call('GET', '/api/entries', undefined, { cookie: null });
    assert.equal(res.status, 401);
  });

  it('menolak password salah', async () => {
    const res = await call('POST', '/api/auth/login', { password: 'salah' }, { cookie: null });
    assert.equal(res.status, 400);
    assert.equal(res.json.ok, false);
  });

  it('mengembalikan status login', async () => {
    const res = await call<{ authenticated: boolean }>('GET', '/api/auth/me');
    assert.equal(res.status, 200);
    assert.equal(res.json.data?.authenticated, true);
  });
});

describe('pengaturan Cloudflare', () => {
  it('menolak token kosong saat uji koneksi', async () => {
    const res = await call('POST', '/api/settings/test-cloudflare', {});
    assert.equal(res.status, 400);
  });

  it('menyimpan token dan menampilkan hint', async () => {
    const res = await call<PublicSettings>('PUT', '/api/settings', { cfToken: 'token-rahasia-1234' });
    assert.equal(res.status, 200);
    assert.equal(res.json.data?.cfTokenSet, true);
    assert.equal(res.json.data?.cfTokenHint, '••••1234');
    assert.equal(ctx.store.settings.cfToken, 'token-rahasia-1234');
  });

  it('daftar zone memakai token tersimpan', async () => {
    const res = await call<{ id: string; name: string }[]>('GET', '/api/zones');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.data?.map((z) => z.name), ['dendikusnandi.my.id']);
  });

  it('menolak IP VPS tidak valid', async () => {
    const res = await call('PUT', '/api/settings', { vpsIp: '999.1.1.1' });
    assert.equal(res.status, 400);
  });
});

describe('pengaturan tampilan', () => {
  it('memakai tema bawaan untuk panel baru', async () => {
    const res = await call<PublicSettings>('GET', '/api/settings');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.data?.theme, DEFAULT_THEME);
    const me = await call<{ theme: ThemeColors }>('GET', '/api/auth/me', undefined, { cookie: null });
    assert.deepEqual(me.json.data?.theme, DEFAULT_THEME);
  });

  it('menyimpan warna tema yang valid dan mengembalikannya', async () => {
    const res = await call<PublicSettings>('PUT', '/api/settings', {
      theme: { accent: '#0B7A5A', text: '#10201A', bg: '#F2F7F4' },
    });
    assert.equal(res.status, 200);
    const expected = { accent: '#0b7a5a', text: '#10201a', bg: '#f2f7f4' };
    assert.deepEqual(res.json.data?.theme, expected);
    assert.deepEqual(ctx.store.settings.theme, expected);
    const me = await call<{ theme: ThemeColors }>('GET', '/api/auth/me', undefined, { cookie: null });
    assert.deepEqual(me.json.data?.theme, expected);
  });

  it('menolak kode warna yang tidak valid', async () => {
    const res = await call('PUT', '/api/settings', {
      theme: { accent: 'biru', text: '#10201a', bg: '#f2f7f4' },
    });
    assert.equal(res.status, 400);
    assert.match(res.json.error ?? '', /Format warna tema/);
  });

  it('menolak teks dan latar dengan kontras di bawah 4.5:1', async () => {
    const res = await call('PUT', '/api/settings', {
      theme: { accent: '#1257d6', text: '#c8cdd4', bg: '#f4f6f9' },
    });
    assert.equal(res.status, 400);
    assert.match(res.json.error ?? '', /Kontras teks dan latar terlalu rendah/);
    assert.deepEqual(ctx.store.settings.theme, { accent: '#0b7a5a', text: '#10201a', bg: '#f2f7f4' });
  });

  it('migrasi data lama tanpa tema ke tema bawaan', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deristaku-theme-'));
    const opts = { vpsIp: '157.15.125.110', defaultZone: 'dendikusnandi.my.id', adminPasswordEnv: 'pw-lama-123' };
    const first = new Store(dir, opts);
    const raw = JSON.parse(fs.readFileSync(first.file, 'utf8')) as { settings: Record<string, unknown> };
    delete raw.settings.theme;
    fs.writeFileSync(first.file, JSON.stringify(raw));
    const reloaded = new Store(dir, opts);
    assert.deepEqual(reloaded.settings.theme, DEFAULT_THEME);
  });
});

describe('CRUD mapping + pointing Cloudflare', () => {
  let created: Entry;

  it('membuat mapping sekaligus record DNS A', async () => {
    const res = await call<Entry>('POST', '/api/entries', validEntry);
    assert.equal(res.status, 201);
    created = res.json.data as Entry;
    assert.equal(created.dnsStatus, 'synced');
    assert.ok(created.cfRecordId);
    assert.equal(created.nginxActive, true);
    assert.equal(ctx.cf.records.length, 1);
    const rec = ctx.cf.records[0];
    assert.equal(rec?.name, 'bot.dendikusnandi.my.id');
    assert.equal(rec?.content, '157.15.125.110');
    assert.equal(rec?.proxied, true);
    assert.equal(rec?.type, 'A');
  });

  it('menolak subdomain ganda', async () => {
    const res = await call('POST', '/api/entries', validEntry);
    assert.equal(res.status, 400);
    assert.match(res.json.error ?? '', /sudah dipakai/);
  });

  it('menolak port di luar rentang', async () => {
    const res = await call('POST', '/api/entries', { ...validEntry, subdomain: 'lain', port: 70000 });
    assert.equal(res.status, 400);
  });

  it('menolak subdomain tidak valid', async () => {
    const res = await call('POST', '/api/entries', { ...validEntry, subdomain: 'bad_sub!' });
    assert.equal(res.status, 400);
  });

  it('proxy aktif memaksa TTL Auto (1) meski TTL manual dikirim', async () => {
    const res = await call<Entry>('POST', '/api/entries', { ...validEntry, subdomain: 'proxyttl', ttl: 3600 });
    assert.equal(res.status, 201);
    assert.equal(res.json.data?.ttl, 1);
    const rec = ctx.cf.records.find((r) => r.name === 'proxyttl.dendikusnandi.my.id');
    assert.equal(rec?.ttl, 1);
    await call('DELETE', `/api/entries/${res.json.data?.id}`);
  });

  it('mode abu-abu menyimpan TTL manual ke record DNS', async () => {
    const res = await call<Entry>('POST', '/api/entries', {
      ...validEntry,
      subdomain: 'greyttl',
      proxied: false,
      ttl: 600,
    });
    assert.equal(res.status, 201);
    assert.equal(res.json.data?.ttl, 600);
    const rec = ctx.cf.records.find((r) => r.name === 'greyttl.dendikusnandi.my.id');
    assert.equal(rec?.proxied, false);
    assert.equal(rec?.ttl, 600);
    await call('DELETE', `/api/entries/${res.json.data?.id}`);
  });

  it('menolak TTL mode abu-abu di luar 60–86400 detik', async () => {
    const res = await call('POST', '/api/entries', { ...validEntry, subdomain: 'badttl', proxied: false, ttl: 30 });
    assert.equal(res.status, 400);
    assert.match(res.json.error ?? '', /TTL/);
  });

  it('mengubah port dan subdomain mengganti record lama dengan yang baru', async () => {
    const res = await call<Entry>('PUT', `/api/entries/${created.id}`, {
      ...validEntry,
      subdomain: 'bot2',
      port: 3001,
      proxied: false,
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.data?.port, 3001);
    assert.equal(res.json.data?.subdomain, 'bot2');
    assert.notEqual(res.json.data?.cfRecordId, created.cfRecordId);
    assert.equal(ctx.cf.records.length, 1);
    assert.equal(ctx.cf.records[0]?.name, 'bot2.dendikusnandi.my.id');
    assert.equal(ctx.cf.records[0]?.content, '157.15.125.110');
    assert.equal(ctx.cf.records[0]?.proxied, false);
  });

  it('mengubah port saja memperbarui record yang sama', async () => {
    const before = ctx.store.getEntry(created.id);
    const res = await call<Entry>('PUT', `/api/entries/${created.id}`, {
      ...validEntry,
      subdomain: 'bot2',
      port: 3002,
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.data?.cfRecordId, before?.cfRecordId);
    assert.equal(ctx.cf.records.length, 1);
    assert.equal(ctx.cf.records[0]?.proxied, true);
  });

  it('mengadopsi record yang sudah mengarah ke IP VPS', async () => {
    await ctx.cf.createRecord('zone-1', {
      type: 'A',
      name: 'lama.dendikusnandi.my.id',
      content: '157.15.125.110',
      proxied: true,
      ttl: 1,
    });
    const res = await call<Entry>('POST', '/api/entries', { ...validEntry, name: 'Lama', subdomain: 'lama', port: 3100 });
    assert.equal(res.status, 201);
    assert.equal(res.json.data?.dnsStatus, 'synced');
    assert.ok(res.json.data?.cfRecordId);
  });

  it('memberi error jelas bila record ada tapi mengarah ke IP lain', async () => {
    await ctx.cf.createRecord('zone-1', {
      type: 'A',
      name: 'asing.dendikusnandi.my.id',
      content: '203.0.113.9',
      proxied: true,
      ttl: 1,
    });
    const res = await call<Entry>('POST', '/api/entries', { ...validEntry, name: 'Asing', subdomain: 'asing', port: 3200 });
    assert.equal(res.status, 201);
    assert.equal(res.json.data?.dnsStatus, 'error');
    assert.match(res.json.data?.dnsError ?? '', /203\.0\.113\.9/);
    assert.match((res.json.warnings ?? []).join(' '), /sudah ada dan mengarah ke 203\.0\.113\.9/);
  });

  it('mapping dengan token kosong berstatus unconfigured', async () => {
    const saved = ctx.store.settings.cfToken;
    ctx.store.updateSettings({ cfToken: null });
    const res = await call<Entry>('POST', '/api/entries', { ...validEntry, name: 'Tanpa Token', subdomain: 'notoken', port: 3300 });
    assert.equal(res.status, 201);
    assert.equal(res.json.data?.dnsStatus, 'unconfigured');
    assert.match((res.json.warnings ?? []).join(' '), /Token Cloudflare belum diatur/);
    ctx.store.updateSettings({ cfToken: saved });
  });

  it('menonaktifkan mapping mematikan route nginx', async () => {
    const res = await call<Entry>('PUT', `/api/entries/${created.id}`, { ...validEntry, subdomain: 'bot2', enabled: false });
    assert.equal(res.status, 200);
    assert.equal(res.json.data?.enabled, false);
    assert.equal(res.json.data?.nginxActive, false);
    const render = renderNginxConfig(ctx.store.listEntries(), loadConfig({ simulate: true, dataDir: ctx.store.file }));
    assert.doesNotMatch(render, /bot2\.dendikusnandi\.my\.id/);
  });

  it('sinkron ulang memulihkan DNS dan nginx', async () => {
    await call('PUT', `/api/entries/${created.id}`, { ...validEntry, subdomain: 'bot2', enabled: true });
    ctx.cf.records = ctx.cf.records.filter((r) => r.id !== created.cfRecordId);
    ctx.store.replaceEntry({ ...(ctx.store.getEntry(created.id) as Entry), cfRecordId: 'rec-hilang' });
    const res = await call<Entry>('POST', `/api/entries/${created.id}/sync`);
    assert.equal(res.status, 200);
    assert.equal(res.json.data?.dnsStatus, 'synced');
    assert.notEqual(res.json.data?.cfRecordId, 'rec-hilang');
    assert.equal(ctx.store.getEntry(created.id)?.nginxActive, true);
  });

  it('daftar mapping menyertakan fqdn dan url', async () => {
    const res = await call<EntryView[]>('GET', '/api/entries');
    assert.equal(res.status, 200);
    const view = res.json.data?.find((e) => e.id === created.id);
    assert.equal(view?.fqdn, 'bot2.dendikusnandi.my.id');
    assert.equal(view?.url, 'https://bot2.dendikusnandi.my.id');
  });

  it('menghapus mapping ikut menghapus record DNS', async () => {
    const before = ctx.store.getEntry(created.id);
    assert.ok(before?.cfRecordId);
    const res = await call('DELETE', `/api/entries/${created.id}`);
    assert.equal(res.status, 200);
    assert.equal(ctx.store.getEntry(created.id), undefined);
    assert.equal(ctx.cf.records.some((r) => r.id === before?.cfRecordId), false);
  });

  it('menghapus mapping yang tidak ada mengembalikan 404', async () => {
    const res = await call('DELETE', '/api/entries/tidak-ada');
    assert.equal(res.status, 404);
  });
});

describe('cek port', () => {
  it('mendeteksi port terbuka dan tertutup', async () => {
    const srv = net.createServer();
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const port = (srv.address() as AddressInfo).port;

    const open = await call<{ port: number; open: boolean; latencyMs: number | null }>('POST', '/api/ports/check', { port });
    assert.equal(open.status, 200);
    assert.equal(open.json.data?.open, true);
    assert.equal(typeof open.json.data?.latencyMs, 'number');

    await new Promise<void>((resolve) => srv.close(() => resolve()));
    const closed = await call<{ open: boolean }>('POST', '/api/ports/check', { port });
    assert.equal(closed.json.data?.open, false);
  });

  it('menolak nomor port tidak valid', async () => {
    const res = await call('POST', '/api/ports/check', { port: 'abc' });
    assert.equal(res.status, 400);
  });

  it('daftar port listen berformat benar', async () => {
    const res = await call<{ ports: { port: number; addresses: string[] }[] }>('GET', '/api/ports');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.data?.ports));
    for (const p of res.json.data?.ports ?? []) {
      assert.ok(Number.isInteger(p.port) && p.port > 0);
      assert.ok(p.addresses.length > 0);
    }
  });
});

describe('subdomain & web deristaku', () => {
  it('generate random membuat free-XXXXX abu-abu TTL 300, SlowDNS NS, dan webXXXXX', async () => {
    const res = await call<{ subdomain: { id: string; number: string; fqdn: string; slowdnsFqdn: string; webFqdn: string; webSiteId: string }; warnings: string[] }>(
      'POST',
      '/api/subdomains',
      { kind: 'random' },
    );
    assert.equal(res.status, 201);
    const data = res.json.data!;
    assert.match(data.subdomain.number, /^\d{5}$/);
    const n = data.subdomain.number;
    assert.equal(data.subdomain.fqdn, `free-${n}.dendikusnandi.my.id`);
    assert.equal(data.subdomain.slowdnsFqdn, `dns.free-${n}.dendikusnandi.my.id`);
    assert.equal(data.subdomain.webFqdn, `web${n}.dendikusnandi.my.id`);

    const main = ctx.cf.records.find((r) => r.name === `free-${n}.dendikusnandi.my.id`);
    assert.ok(main);
    assert.equal(main.type, 'A');
    assert.equal(main.content, '157.15.125.110');
    assert.equal(main.proxied, false);
    assert.equal(main.ttl, 300);

    const ns = ctx.cf.records.find((r) => r.name === `dns.free-${n}.dendikusnandi.my.id`);
    assert.ok(ns);
    assert.equal(ns.type, 'NS');
    assert.equal(ns.content, `free-${n}.dendikusnandi.my.id`);

    const web = ctx.cf.records.find((r) => r.name === `web${n}.dendikusnandi.my.id`);
    assert.ok(web);
    assert.equal(web.type, 'A');
    assert.equal(web.proxied, true);
    assert.ok(ctx.cf.originRules.some((r) => r.ref === `deristaku_web_${n}`));

    const list = await call<{ webSites: { id: string; fqdn: string }[]; subdomains: unknown[] }>('GET', '/api/subdomains');
    assert.equal(list.status, 200);
    assert.ok(list.json.data?.webSites.some((s) => s.id === `web${n}`));
  });

  it('upload file dari perangkat ke webXXXXX lalu hapus file', async () => {
    const list = await call<{ webSites: { id: string }[] }>('GET', '/api/subdomains');
    const siteId = list.json.data!.webSites[0]!.id;
    const html = Buffer.from('<!doctype html><h1>Halo</h1>').toString('base64');

    const up = await call<{
      site: { files: { path: string; size: number }[] };
      uploaded: string[];
      replaced: string[];
    }>(
      'POST',
      `/api/web-sites/${siteId}/upload`,
      { files: [{ path: 'index.html', contentBase64: html }, { path: 'assets/app.js', contentBase64: Buffer.from('console.log(1)').toString('base64') }] },
    );
    assert.equal(up.status, 200);
    assert.deepEqual(up.json.data?.uploaded, ['assets/app.js']);
    assert.deepEqual(up.json.data?.replaced, ['index.html']);
    assert.ok(up.json.data?.site.files.some((f) => f.path === 'index.html' && f.size > 0));

    const bad = await call('POST', `/api/web-sites/${siteId}/upload`, {
      files: [{ path: '../keluar.txt', contentBase64: html }],
    });
    assert.equal(bad.status, 400);

    const del = await call<{ files: { path: string }[] }>('DELETE', `/api/web-sites/${siteId}/files?path=assets/app.js`);
    assert.equal(del.status, 200);
    assert.equal(del.json.data?.files.some((f) => f.path === 'assets/app.js'), false);
  });

  it('hapus subdomain random membersihkan Cloudflare', async () => {
    const list = await call<{ subdomains: { id: string; number: string }[] }>('GET', '/api/subdomains');
    const item = list.json.data!.subdomains.find((s) => s.number)!;
    const res = await call('DELETE', `/api/subdomains/${item.id}`);
    assert.equal(res.status, 200);
    const n = item.number;
    assert.equal(ctx.cf.records.some((r) => r.name.includes(`free-${n}.`) || r.name === `web${n}.dendikusnandi.my.id`), false);
    assert.equal(ctx.cf.originRules.some((r) => r.ref === `deristaku_web_${n}`), false);
  });

  it('subdomain sendiri hanya membuat record A abu-abu TTL 300 tanpa SlowDNS/web', async () => {
    const res = await call<{ subdomain: { fqdn: string; slowdnsFqdn: string | null; webFqdn: string | null } }>(
      'POST',
      '/api/subdomains',
      { kind: 'custom', label: 'vpnku' },
    );
    assert.equal(res.status, 201);
    assert.equal(res.json.data?.subdomain.fqdn, 'vpnku.dendikusnandi.my.id');
    assert.equal(res.json.data?.subdomain.slowdnsFqdn, null);
    assert.equal(res.json.data?.subdomain.webFqdn, null);
    const rec = ctx.cf.records.find((r) => r.name === 'vpnku.dendikusnandi.my.id');
    assert.equal(rec?.proxied, false);
    assert.equal(rec?.ttl, 300);
    assert.equal(ctx.cf.records.some((r) => r.name.startsWith('dns.vpnku') || r.name.startsWith('webvpnku')), false);

    const dup = await call('POST', '/api/subdomains', { kind: 'custom', label: 'vpnku' });
    assert.equal(dup.status, 400);
    const invalid = await call('POST', '/api/subdomains', { kind: 'custom', label: 'bad label!' });
    assert.equal(invalid.status, 400);
  });
});

describe('ganti password', () => {
  it('menolak password saat ini yang salah', async () => {
    const res = await call('POST', '/api/settings/password', { current: 'salah', next: 'passwordbaru123' });
    assert.equal(res.status, 400);
  });

  it('menolak password baru terlalu pendek', async () => {
    const res = await call('POST', '/api/settings/password', { current: 'test-admin-pw', next: 'pendek' });
    assert.equal(res.status, 400);
  });

  it('mengganti password dan sesi lama tetap berlaku', async () => {
    const res = await call('POST', '/api/settings/password', { current: 'test-admin-pw', next: 'passwordbaru123' });
    assert.equal(res.status, 200);
    const me = await call<{ authenticated: boolean }>('GET', '/api/auth/me');
    assert.equal(me.json.data?.authenticated, true);
  });
});
