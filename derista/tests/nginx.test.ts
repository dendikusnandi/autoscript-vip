import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Entry } from '../src/shared/types.js';
import { loadConfig } from '../src/server/config.js';
import { validateEntryInput } from '../src/server/entries-util.js';
import { applyNginxConfig, renderNginxConfig } from '../src/server/nginx.js';

function makeEntry(overrides: Partial<Entry> = {}): Entry {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    id: 'e1',
    name: 'Bot Telegram',
    zone: 'dendikusnandi.my.id',
    subdomain: 'bot',
    port: 3000,
    proxied: true,
    enabled: true,
    notes: '',
    cfRecordId: 'rec-1',
    dnsStatus: 'synced',
    dnsError: null,
    nginxActive: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('render konfigurasi nginx', () => {
  it('menghasilkan server block untuk mapping aktif', () => {
    const config = loadConfig({ simulate: true });
    const out = renderNginxConfig([makeEntry()], config);
    assert.match(out, /server_name bot\.dendikusnandi\.my\.id;/);
    assert.match(out, /proxy_pass http:\/\/127\.0\.0\.1:3000;/);
    assert.match(out, /proxy_set_header Upgrade \$http_upgrade;/);
    assert.match(out, /listen 443 ssl/);
  });

  it('melewati mapping nonaktif', () => {
    const config = loadConfig({ simulate: true });
    const out = renderNginxConfig([makeEntry({ enabled: false })], config);
    assert.doesNotMatch(out, /server_name/);
  });

  it('mendukung root domain (subdomain kosong)', () => {
    const config = loadConfig({ simulate: true });
    const out = renderNginxConfig([makeEntry({ subdomain: '', port: 8080 })], config);
    assert.match(out, /server_name dendikusnandi\.my\.id;/);
    assert.match(out, /proxy_pass http:\/\/127\.0\.0\.1:8080;/);
  });

  it('memakai port listen nginx dari konfigurasi', () => {
    const config = loadConfig({ simulate: true, nginxHttpPort: 2052, nginxHttpsPort: 2053 });
    const out = renderNginxConfig([makeEntry()], config);
    assert.match(out, /listen 2052;/);
    assert.match(out, /listen 2053 ssl http2;/);
    assert.doesNotMatch(out, /listen 80;/);
    assert.doesNotMatch(out, /listen 443 /);
  });

  it('mode simulasi tidak menyentuh file', async () => {
    const config = loadConfig({ simulate: true });
    const res = await applyNginxConfig([makeEntry()], config);
    assert.equal(res.ok, true);
    assert.equal(res.simulated, true);
  });
});

describe('validasi input mapping', () => {
  const base = { name: 'Bot', zone: 'dendikusnandi.my.id', subdomain: 'bot', port: 3000, proxied: true, enabled: true, notes: '' };

  it('menerima input valid dan menormalkan subdomain @', () => {
    const res = validateEntryInput({ ...base, subdomain: '@' }, []);
    assert.equal(res.ok, true);
    assert.equal(res.value?.subdomain, '');
  });

  it('menolak zone tidak valid', () => {
    assert.equal(validateEntryInput({ ...base, zone: 'bukan domain' }, []).ok, false);
  });

  it('menolak port nol / pecahan', () => {
    assert.equal(validateEntryInput({ ...base, port: 0 }, []).ok, false);
    assert.equal(validateEntryInput({ ...base, port: 3000.5 }, []).ok, false);
  });

  it('menolak nama kosong', () => {
    assert.equal(validateEntryInput({ ...base, name: '   ' }, []).ok, false);
  });
});
