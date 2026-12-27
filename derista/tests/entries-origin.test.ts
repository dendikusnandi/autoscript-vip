import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { CfClient, CfDnsRecord, CfOriginRuleInput, CfRecordInput } from '../src/server/cloudflare.js';
import { loadConfig } from '../src/server/config.js';
import { createEntry, removeEntry, syncEntry, updateEntry } from '../src/server/entries.js';
import { Store } from '../src/server/store.js';

class FakeCf implements CfClient {
  zones = [{ id: 'zone-1', name: 'dendikusnandi.my.id' }, { id: 'zone-2', name: 'dendikusnandi.tech' }];
  records: CfDnsRecord[] = [];
  originRules: { zoneId: string; ref: string; expression: string; port: number }[] = [];
  sslModes: Record<string, string> = { 'zone-2': 'flexible' };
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
  async createRecord(_zoneId: string, input: CfRecordInput) {
    const rec: CfDnsRecord = { id: `rec-${this.seq++}`, ...input };
    this.records.push(rec);
    return rec;
  }
  async updateRecord(_zoneId: string, id: string, input: CfRecordInput) {
    const idx = this.records.findIndex((r) => r.id === id);
    if (idx === -1) throw new Error('record tidak ditemukan');
    const rec: CfDnsRecord = { id, ...input };
    this.records[idx] = rec;
    return rec;
  }
  async deleteRecord(_zoneId: string, id: string) {
    this.records = this.records.filter((r) => r.id !== id);
  }
  async ensureOriginRule(zoneId: string, input: CfOriginRuleInput) {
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

function setup(nginxHttpsPort: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'derista-test-'));
  const config = loadConfig({
    simulate: true,
    dataDir: dir,
    adminPasswordEnv: 'test-admin-pw',
    vpsIp: '157.15.125.110',
    defaultZone: 'dendikusnandi.my.id',
    nginxHttpsPort,
  });
  const store = new Store(dir, { vpsIp: config.vpsIp, defaultZone: config.defaultZone, adminPasswordEnv: 'test-admin-pw' });
  store.updateSettings({ cfToken: 'token-rahasia-1234' });
  const cf = new FakeCf();
  return { deps: { store, config, cfFactory: () => cf }, cf };
}

const input = {
  name: 'Bot Telegram',
  zone: 'dendikusnandi.tech',
  subdomain: 'bot',
  port: 3000,
  proxied: true,
  enabled: true,
  notes: '',
};

describe('origin rule & SSL otomatis', () => {
  it('membuat origin rule per host dan menaikkan SSL zona Flexible ke Full', async () => {
    const { deps, cf } = setup(2053);
    const { entry, warnings } = await createEntry(deps, input);
    assert.equal(entry.dnsStatus, 'synced');
    assert.deepEqual(warnings, []);
    assert.equal(cf.originRules.length, 1);
    assert.equal(cf.originRules[0]?.zoneId, 'zone-2');
    assert.equal(cf.originRules[0]?.expression, '(http.host eq "bot.dendikusnandi.tech" and ssl)');
    assert.equal(cf.originRules[0]?.port, 2053);
    assert.equal(cf.sslModes['zone-2'], 'full');
  });

  it('tidak membuat origin rule bila nginx HTTPS di port 443', async () => {
    const { deps, cf } = setup(443);
    await createEntry(deps, input);
    assert.equal(cf.originRules.length, 0);
    assert.equal(cf.sslModes['zone-2'], 'flexible');
  });

  it('memindahkan host mengganti origin rule, menghapus mapping menghapus rule', async () => {
    const { deps, cf } = setup(2053);
    const { entry } = await createEntry(deps, input);
    await updateEntry(deps, entry.id, { ...input, subdomain: 'bot2' });
    assert.equal(cf.originRules.length, 1);
    assert.match(cf.originRules[0]?.expression ?? '', /bot2\.dendikusnandi\.tech/);

    await syncEntry(deps, entry.id);
    assert.equal(cf.originRules.length, 1);

    await removeEntry(deps, entry.id);
    assert.equal(cf.originRules.length, 0);
    assert.equal(cf.records.length, 0);
  });

  it('memberi peringatan bila SSL zona Strict', async () => {
    const { deps, cf } = setup(2053);
    cf.sslModes['zone-2'] = 'strict';
    const { warnings } = await createEntry(deps, input);
    assert.ok(warnings.some((w) => /Strict/.test(w)), `warnings: ${warnings.join(' | ')}`);
  });
});
