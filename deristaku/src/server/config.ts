import fs from 'node:fs';
import path from 'node:path';

/** Port HTTPS bawaan Cloudflare ke origin; origin rule hanya perlu bila port berbeda. */
export const DEFAULT_ORIGIN_HTTPS_PORT = 443;

export interface Config {
  port: number;
  dataDir: string;
  webDist: string;
  simulate: boolean;
  nginxAvailableDir: string;
  nginxEnabledDir: string;
  nginxConfName: string;
  nginxHttpPort: number;
  nginxHttpsPort: number;
  originCert: string;
  originKey: string;
  cfApiBase: string;
  vpsIp: string;
  defaultZone: string;
  adminPasswordEnv: string | null;
  cookieSecure: boolean;
  cliKey: string | null;
  webConfName: string;
  webRoot: string;
  subdomainZone: string;
  maxRandomSubdomains: number;
  slowdnsDir: string;
  slowdnsDomainsFile: string;
  slowdnsSystemdDir: string;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return fallback;
  return n;
}

function parsePort(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) return fallback;
  return port;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const root = process.cwd();
  const nginxAvailableDir = process.env.DERISTAKU_NGINX_DIR ?? '/etc/nginx/sites-available';
  const simulateEnv = process.env.DERISTAKU_SIMULATE;
  const simulate =
    simulateEnv === '1'
      ? true
      : simulateEnv === '0'
        ? false
        : !fs.existsSync(nginxAvailableDir);

  return {
    port: Number(process.env.SERVER_PORT ?? process.env.PORT ?? 8080),
    dataDir: process.env.DERISTAKU_DATA_DIR ?? path.join(root, '.deristaku-data'),
    webDist: process.env.DERISTAKU_WEB_DIST ?? path.join(root, 'dist', 'web'),
    simulate,
    nginxAvailableDir,
    nginxEnabledDir: process.env.DERISTAKU_NGINX_ENABLED_DIR ?? '/etc/nginx/sites-enabled',
    nginxConfName: process.env.DERISTAKU_NGINX_CONF_NAME ?? 'deristaku-manager.conf',
    nginxHttpPort: parsePort(process.env.DERISTAKU_NGINX_HTTP_PORT, 80),
    nginxHttpsPort: parsePort(process.env.DERISTAKU_NGINX_HTTPS_PORT, DEFAULT_ORIGIN_HTTPS_PORT),
    originCert: process.env.DERISTAKU_ORIGIN_CERT ?? '/etc/ssl/deristaku/origin.crt',
    originKey: process.env.DERISTAKU_ORIGIN_KEY ?? '/etc/ssl/deristaku/origin.key',
    cfApiBase: process.env.DERISTAKU_CF_API_BASE ?? 'https://api.cloudflare.com/client/v4',
    vpsIp: process.env.DERISTAKU_VPS_IP ?? '157.15.125.110',
    defaultZone: process.env.DERISTAKU_DEFAULT_ZONE ?? '',
    adminPasswordEnv: process.env.DERISTAKU_ADMIN_PASSWORD ?? null,
    cookieSecure: process.env.DERISTAKU_COOKIE_SECURE === '1',
    cliKey: process.env.DERISTAKU_CLI_KEY?.trim() || null,
    webConfName: process.env.DERISTAKU_WEB_CONF_NAME ?? 'deristaku-web.conf',
    webRoot: process.env.DERISTAKU_WEB_ROOT ?? '/var/www/deristaku-web',
    subdomainZone: (process.env.DERISTAKU_SUBDOMAIN_ZONE ?? 'dendikusnandi.my.id').trim().toLowerCase(),
    maxRandomSubdomains: parsePositiveInt(process.env.DERISTAKU_MAX_RANDOM_SUBDOMAINS, 15),
    slowdnsDir: process.env.DERISTAKU_SLOWDNS_DIR ?? '/etc/slowdns',
    slowdnsDomainsFile: process.env.DERISTAKU_SLOWDNS_DOMAINS_FILE ?? '/etc/slowdns/router-domains.conf',
    slowdnsSystemdDir: process.env.DERISTAKU_SYSTEMD_DIR ?? '/etc/systemd/system',
    ...overrides,
  };
}
