import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { allocatePorts } from '../src/server/slowdns.js';
import { SubdomainError, normalizeCustomLabel } from '../src/server/subdomains.js';
import { WebSiteError, renderWebSiteConfig, sanitizeWebPath } from '../src/server/web-sites.js';
import { loadConfig } from '../src/server/config.js';

const zone = 'dendikusnandi.my.id';

describe('normalisasi subdomain custom', () => {
  it('menerima label sederhana dan label bertingkat', () => {
    assert.equal(normalizeCustomLabel('VpnKu', zone), 'vpnku');
    assert.equal(normalizeCustomLabel('vpn.sg', zone), 'vpn.sg');
  });

  it('membuang domain utama dan skema URL', () => {
    assert.equal(normalizeCustomLabel(`https://vpnku.${zone}/`, zone), 'vpnku');
    assert.equal(normalizeCustomLabel(`vpnku.${zone}`, zone), 'vpnku');
  });

  it('menolak nama kosong, karakter salah, dan nama sistem', () => {
    for (const bad of ['', 'bad label!', '-awal', 'akhir-', 'www', 'dns', 'free-00123', 'web00123', 'dns.free-00123']) {
      assert.throws(() => normalizeCustomLabel(bad, zone), SubdomainError, `harus menolak "${bad}"`);
    }
  });
});

describe('alokasi port SlowDNS', () => {
  it('melewati port yang sudah terpakai', () => {
    const ports = allocatePorts(['dns.id.dendikusnandi.tech 5320 5420\n', 'dns.lain 5321 5421\n']);
    assert.deepEqual(ports, { low: 5322, high: 5422 });
  });

  it('mengembalikan null saat penuh', () => {
    const lines = Array.from({ length: 60 }, (_, i) => `dns.${i} ${5320 + i} ${5420 + i}`);
    assert.equal(allocatePorts(lines), null);
  });
});

describe('path file web deristaku', () => {
  it('menerima path relatif dan folder bertingkat', () => {
    assert.equal(sanitizeWebPath('index.html'), 'index.html');
    assert.equal(sanitizeWebPath('./assets/css/../app.css'.replace('css/../', '')), 'assets/app.css');
  });

  it('menolak traversal dan file tersembunyi', () => {
    for (const bad of ['../x', '/etc/passwd', 'a/../../b', '.env', 'folder//a', '']) {
      assert.throws(() => sanitizeWebPath(bad), WebSiteError, `harus menolak "${bad}"`);
    }
  });
});

describe('konfigurasi nginx web deristaku', () => {
  it('membuat server block statis untuk tiap situs', () => {
    const config = loadConfig({
      simulate: true,
      dataDir: '/tmp/derista-test',
      nginxHttpPort: 2052,
      nginxHttpsPort: 2053,
    });
    const out = renderWebSiteConfig(
      [{ id: 'web00001', subdomain: 'web00001', fqdn: `web00001.${zone}`, createdAt: '', updatedAt: '' }],
      config,
    );
    assert.match(out, /server_name web00001\.dendikusnandi\.my\.id;/);
    assert.match(out, /root \/var\/www\/deristaku-web\/web00001;/);
    assert.match(out, /listen 2053 ssl http2;/);
  });
});
