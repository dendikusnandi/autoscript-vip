import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { CloudflareError, createCfClient } from '../src/server/cloudflare.js';

interface Route {
  method: string;
  path: string;
  status?: number;
  body: unknown;
}

let server: http.Server;
let apiBase: string;
let routes: Route[] = [];

function setRoutes(next: Route[]) {
  routes = next;
}

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const match = routes.find((r) => r.method === req.method && url.pathname === r.path);
    if (!match) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, errors: [{ code: 7003, message: 'no route' }] }));
      return;
    }
    assert.equal(req.headers.authorization, 'Bearer tok-test');
    res.writeHead(match.status ?? 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(match.body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  apiBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
});

describe('klien Cloudflare', () => {
  it('verifikasi token aktif', async () => {
    setRoutes([{ method: 'GET', path: '/user/tokens/verify', body: { success: true, result: { status: 'active' } } }]);
    const cf = createCfClient({ token: 'tok-test', apiBase });
    assert.equal((await cf.verifyToken()).status, 'active');
  });

  it('mencari zone berdasarkan nama (case-insensitive)', async () => {
    setRoutes([
      {
        method: 'GET',
        path: '/zones',
        body: {
          success: true,
          result: [
            { id: 'z1', name: 'dendikusnandi.my.id' },
            { id: 'z2', name: 'dendikusnandi.tech' },
          ],
        },
      },
    ]);
    const cf = createCfClient({ token: 'tok-test', apiBase });
    const zone = await cf.findZoneByName('DENDIKUSNANDI.TECH');
    assert.deepEqual(zone, { id: 'z2', name: 'dendikusnandi.tech' });
  });

  it('membuat dan menghapus record', async () => {
    setRoutes([
      {
        method: 'POST',
        path: '/zones/z1/dns_records',
        body: {
          success: true,
          result: { id: 'rec-1', name: 'bot.dendikusnandi.my.id', type: 'A', content: '157.15.125.110', proxied: true, ttl: 1 },
        },
      },
      { method: 'DELETE', path: '/zones/z1/dns_records/rec-1', body: { success: true, result: { id: 'rec-1' } } },
    ]);
    const cf = createCfClient({ token: 'tok-test', apiBase });
    const created = await cf.createRecord('z1', {
      type: 'A',
      name: 'bot.dendikusnandi.my.id',
      content: '157.15.125.110',
      proxied: true,
      ttl: 1,
    });
    assert.equal(created.id, 'rec-1');
    await cf.deleteRecord('z1', 'rec-1');
  });

  it('meneruskan pesan error dari Cloudflare apa adanya', async () => {
    setRoutes([
      {
        method: 'GET',
        path: '/user/tokens/verify',
        status: 401,
        body: { success: false, errors: [{ code: 10000, message: 'Authentication error' }] },
      },
    ]);
    const cf = createCfClient({ token: 'tok-test', apiBase });
    await assert.rejects(
      () => cf.verifyToken(),
      (err: unknown) => err instanceof CloudflareError && err.message === 'Cloudflare: Authentication error' && err.status === 401,
    );
  });

  it('menyertakan pesan error izin dari Cloudflare', async () => {
    setRoutes([
      {
        method: 'POST',
        path: '/zones/z1/dns_records',
        status: 403,
        body: { success: false, errors: [{ code: 9109, message: 'Unauthorized to access requested resource' }] },
      },
    ]);
    const cf = createCfClient({ token: 'tok-test', apiBase });
    await assert.rejects(
      () => cf.createRecord('z1', { type: 'A', name: 'x.dendikusnandi.my.id', content: '157.15.125.110', proxied: true, ttl: 1 }),
      (err: unknown) => err instanceof CloudflareError && /Unauthorized to access requested resource/.test(err.message),
    );
  });

  it('memakai pesan HTTP bila Cloudflare tidak mengirim detail', async () => {
    setRoutes([{ method: 'GET', path: '/zones', status: 502, body: { success: false } }]);
    const cf = createCfClient({ token: 'tok-test', apiBase });
    await assert.rejects(
      () => cf.listZones(),
      (err: unknown) => err instanceof CloudflareError && err.message === 'Cloudflare: HTTP 502',
    );
  });

  it('membuat ruleset origin baru bila belum ada', async () => {
    setRoutes([
      { method: 'GET', path: '/zones/z1/rulesets', body: { success: true, result: [] } },
      {
        method: 'POST',
        path: '/zones/z1/rulesets',
        body: { success: true, result: { id: 'rs-1', rules: [{ ref: 'derista_abc' }] } },
      },
    ]);
    const cf = createCfClient({ token: 'tok-test', apiBase });
    await cf.ensureOriginRule('z1', {
      ref: 'derista_abc',
      expression: '(http.host eq "bot.dendikusnandi.my.id" and ssl)',
      description: 'Derista: bot -> port 2053',
      port: 2053,
    });
  });

  it('memperbarui ruleset origin yang sudah ada tanpa menghapus aturan lain', async () => {
    setRoutes([
      {
        method: 'GET',
        path: '/zones/z1/rulesets',
        body: { success: true, result: [{ id: 'rs-1', phase: 'http_request_origin', kind: 'zone' }] },
      },
      {
        method: 'GET',
        path: '/zones/z1/rulesets/rs-1',
        body: {
          success: true,
          result: {
            id: 'rs-1',
            phase: 'http_request_origin',
            kind: 'zone',
            rules: [
              { ref: 'lain', expression: '(http.host eq "x.dendikusnandi.my.id")', action: 'route', enabled: true },
              { ref: 'derista_abc', expression: '(http.host eq "lama.dendikusnandi.my.id" and ssl)', action: 'route', enabled: true },
            ],
          },
        },
      },
      { method: 'PUT', path: '/zones/z1/rulesets/rs-1', body: { success: true, result: { id: 'rs-1', rules: [] } } },
    ]);
    const cf = createCfClient({ token: 'tok-test', apiBase });
    await cf.ensureOriginRule('z1', {
      ref: 'derista_abc',
      expression: '(http.host eq "bot.dendikusnandi.my.id" and ssl)',
      description: 'Derista: bot -> port 2053',
      port: 2053,
    });
  });

  it('menghapus aturan origin milik panel saja', async () => {
    setRoutes([
      {
        method: 'GET',
        path: '/zones/z1/rulesets',
        body: { success: true, result: [{ id: 'rs-1', phase: 'http_request_origin', kind: 'zone' }] },
      },
      {
        method: 'GET',
        path: '/zones/z1/rulesets/rs-1',
        body: {
          success: true,
          result: {
            id: 'rs-1',
            phase: 'http_request_origin',
            kind: 'zone',
            rules: [
              { ref: 'lain', expression: '(http.host eq "x.dendikusnandi.my.id")', action: 'route', enabled: true },
              { ref: 'derista_abc', expression: '(http.host eq "bot.dendikusnandi.my.id" and ssl)', action: 'route', enabled: true },
            ],
          },
        },
      },
      { method: 'PUT', path: '/zones/z1/rulesets/rs-1', body: { success: true, result: { id: 'rs-1', rules: [] } } },
    ]);
    const cf = createCfClient({ token: 'tok-test', apiBase });
    await cf.deleteOriginRule('z1', 'derista_abc');
  });

  it('menaikkan SSL zona Flexible ke Full, dan tidak mengubah yang sudah Full/Strict', async () => {
    setRoutes([
      { method: 'GET', path: '/zones/z1/settings/ssl', body: { success: true, result: { value: 'flexible' } } },
      { method: 'PATCH', path: '/zones/z1/settings/ssl', body: { success: true, result: { value: 'full' } } },
      { method: 'GET', path: '/zones/z2/settings/ssl', body: { success: true, result: { value: 'strict' } } },
    ]);
    const cf = createCfClient({ token: 'tok-test', apiBase });
    assert.deepEqual(await cf.ensureZoneSsl('z1'), { changed: true, mode: 'full' });
    assert.deepEqual(await cf.ensureZoneSsl('z2'), { changed: false, mode: 'strict' });
  });
});
