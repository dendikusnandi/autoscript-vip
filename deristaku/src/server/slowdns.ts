import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Config } from './config.js';
import { sanitizeExecError } from './nginx.js';

const execFileAsync = promisify(execFile);

const ROUTER_SERVICE = 'slowdns-router';
const UPSTREAM = '127.0.0.1:2210';
const LOW_PORT_BASE = 5320;
const HIGH_PORT_BASE = 5420;
const MAX_SLOTS = 60;

export interface SlowdnsPorts {
  low: number;
  high: number;
}

export interface SlowdnsManager {
  isAvailable(config: Config): boolean;
  add(config: Config, number: string, domain: string): Promise<{ ports: SlowdnsPorts; warnings: string[] }>;
  remove(config: Config, number: string, domain: string): Promise<string[]>;
}

function binaryPath(config: Config): string {
  return path.join(config.slowdnsDir, 'dnstt-server');
}

function keyPath(config: Config): string {
  return path.join(config.slowdnsDir, 'server.key');
}

export function lowUnitName(number: string): string {
  return `slowdns-free-${number}.service`;
}

export function highUnitName(number: string): string {
  return `slowdns-free-${number}-hi.service`;
}

function unitContent(domain: string, port: number, mtu: number, config: Config): string {
  const description =
    mtu === 512
      ? `Server SlowDNS (MTU 512, ${domain})`
      : `Server SlowDNS (EDNS besar, MTU ${mtu}, ${domain})`;
  return `[Unit]
Description=${description}
Documentation=https://github.com/dendikusnandi/autoscript-vip
After=network.target nss-lookup.target
[Service]
Type=simple
User=root
CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_BIND_SERVICE
AmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE
NoNewPrivileges=true
MemoryMax=32M
ExecStart=${binaryPath(config)} -udp :${port} -mtu ${mtu} -privkey-file ${keyPath(config)} ${domain} ${UPSTREAM}
Restart=on-failure
[Install]
WantedBy=multi-user.target
`;
}

function readDomainLines(config: Config): string[] {
  try {
    return fs.readFileSync(config.slowdnsDomainsFile, 'utf8').split('\n');
  } catch {
    return [];
  }
}

function usedPorts(lines: string[]): Set<number> {
  const used = new Set<number>();
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const low = Number(parts[1]);
    const high = Number(parts[2]);
    if (Number.isInteger(low)) used.add(low);
    if (Number.isInteger(high)) used.add(high);
  }
  return used;
}

export function allocatePorts(lines: string[]): SlowdnsPorts | null {
  const used = usedPorts(lines);
  for (let i = 0; i < MAX_SLOTS; i += 1) {
    const low = LOW_PORT_BASE + i;
    const high = HIGH_PORT_BASE + i;
    if (!used.has(low) && !used.has(high)) return { low, high };
  }
  return null;
}

async function run(command: string, args: string[]): Promise<void> {
  try {
    await execFileAsync(command, args, { timeout: 20_000 });
  } catch (err) {
    const detail = err instanceof Error ? sanitizeExecError(err) : String(err);
    throw new Error(`${command} ${args[0] ?? ''} gagal: ${detail}`);
  }
}

function removeDomainLine(config: Config, domain: string): void {
  const lines = readDomainLines(config);
  const filtered = lines.filter((line) => line.trim().split(/\s+/)[0] !== domain);
  if (filtered.length === lines.length) return;
  fs.writeFileSync(config.slowdnsDomainsFile, filtered.join('\n').replace(/\n+$/, '\n'), { mode: 0o644 });
}

export const defaultSlowdns: SlowdnsManager = {
  isAvailable(config) {
    if (config.simulate) return true;
    return fs.existsSync(binaryPath(config)) && fs.existsSync(keyPath(config));
  },

  async add(config, number, domain) {
    if (config.simulate) {
      return { ports: { low: LOW_PORT_BASE, high: HIGH_PORT_BASE }, warnings: [] };
    }

    const lines = readDomainLines(config);
    const existing = lines.find((line) => line.trim().split(/\s+/)[0] === domain);
    const portMatch = existing?.trim().split(/\s+/);
    const ports: SlowdnsPorts | null =
      portMatch && portMatch.length >= 3 && Number(portMatch[1]) && Number(portMatch[2])
        ? { low: Number(portMatch[1]), high: Number(portMatch[2]) }
        : allocatePorts(lines);
    if (!ports) throw new Error('Slot port SlowDNS penuh (maksimal 60 subdomain SlowDNS).');

    const lowUnit = lowUnitName(number);
    const highUnit = highUnitName(number);
    const lowPath = path.join(config.slowdnsSystemdDir, lowUnit);
    const highPath = path.join(config.slowdnsSystemdDir, highUnit);
    const warnings: string[] = [];

    const cleanupFiles = () => {
      fs.rmSync(lowPath, { force: true });
      fs.rmSync(highPath, { force: true });
      try {
        removeDomainLine(config, domain);
      } catch {
        /* file konfigurasi mungkin belum ada */
      }
    };

    try {
      fs.writeFileSync(lowPath, unitContent(domain, ports.low, 512, config), { mode: 0o644 });
      fs.writeFileSync(highPath, unitContent(domain, ports.high, 1232, config), { mode: 0o644 });
      if (!existing) {
        const lastLine = lines[lines.length - 1] ?? '';
        const current = lines.length > 0 && !lastLine.endsWith('\n') ? `${lines.join('\n')}\n` : lines.join('\n');
        fs.mkdirSync(path.dirname(config.slowdnsDomainsFile), { recursive: true });
        fs.writeFileSync(config.slowdnsDomainsFile, `${current}${domain} ${ports.low} ${ports.high}\n`, { mode: 0o644 });
      }

      await run('systemctl', ['daemon-reload']);
      await run('systemctl', ['enable', '--now', lowUnit, highUnit]);
      try {
        await run('systemctl', ['restart', ROUTER_SERVICE]);
      } catch (err) {
        warnings.push(err instanceof Error ? err.message : String(err));
      }
      return { ports, warnings };
    } catch (err) {
      try {
        await execFileAsync('systemctl', ['disable', '--now', lowUnit, highUnit], { timeout: 20_000 });
      } catch {
        /* unit mungkin belum sempat aktif */
      }
      cleanupFiles();
      try {
        await execFileAsync('systemctl', ['daemon-reload'], { timeout: 20_000 });
      } catch {
        /* abaikan */
      }
      throw err;
    }
  },

  async remove(config, number, domain) {
    if (config.simulate) return [];
    const warnings: string[] = [];
    const lowUnit = lowUnitName(number);
    const highUnit = highUnitName(number);
    try {
      await execFileAsync('systemctl', ['disable', '--now', lowUnit, highUnit], { timeout: 20_000 });
    } catch {
      /* unit mungkin sudah tidak aktif */
    }
    fs.rmSync(path.join(config.slowdnsSystemdDir, lowUnit), { force: true });
    fs.rmSync(path.join(config.slowdnsSystemdDir, highUnit), { force: true });
    try {
      removeDomainLine(config, domain);
    } catch (err) {
      warnings.push(err instanceof Error ? err.message : String(err));
    }
    try {
      await execFileAsync('systemctl', ['daemon-reload'], { timeout: 20_000 });
    } catch (err) {
      warnings.push(err instanceof Error ? sanitizeExecError(err) : String(err));
    }
    try {
      await execFileAsync('systemctl', ['restart', ROUTER_SERVICE], { timeout: 20_000 });
    } catch (err) {
      warnings.push(err instanceof Error ? sanitizeExecError(err) : String(err));
    }
    return warnings;
  },
};
