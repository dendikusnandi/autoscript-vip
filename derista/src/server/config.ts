import fs from 'node:fs';
import path from 'node:path';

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
}

function parsePort(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) return fallback;
  return port;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const root = process.cwd();
  const nginxAvailableDir = process.env.DERISTA_NGINX_DIR ?? '/etc/nginx/sites-available';
  const simulateEnv = process.env.DERISTA_SIMULATE;
  const simulate =
    simulateEnv === '1'
      ? true
      : simulateEnv === '0'
        ? false
        : !fs.existsSync(nginxAvailableDir);

  return {
    port: Number(process.env.SERVER_PORT ?? process.env.PORT ?? 8080),
    dataDir: process.env.DERISTA_DATA_DIR ?? path.join(root, '.derista-data'),
    webDist: process.env.DERISTA_WEB_DIST ?? path.join(root, 'dist', 'web'),
    simulate,
    nginxAvailableDir,
    nginxEnabledDir: process.env.DERISTA_NGINX_ENABLED_DIR ?? '/etc/nginx/sites-enabled',
    nginxConfName: process.env.DERISTA_NGINX_CONF_NAME ?? 'derista-manager.conf',
    nginxHttpPort: parsePort(process.env.DERISTA_NGINX_HTTP_PORT, 80),
    nginxHttpsPort: parsePort(process.env.DERISTA_NGINX_HTTPS_PORT, 443),
    originCert: process.env.DERISTA_ORIGIN_CERT ?? '/etc/ssl/derista/origin.crt',
    originKey: process.env.DERISTA_ORIGIN_KEY ?? '/etc/ssl/derista/origin.key',
    cfApiBase: process.env.DERISTA_CF_API_BASE ?? 'https://api.cloudflare.com/client/v4',
    vpsIp: process.env.DERISTA_VPS_IP ?? '157.15.125.110',
    defaultZone: process.env.DERISTA_DEFAULT_ZONE ?? 'dendikusnandi.my.id',
    adminPasswordEnv: process.env.DERISTA_ADMIN_PASSWORD ?? null,
    cookieSecure: process.env.DERISTA_COOKIE_SECURE === '1',
    ...overrides,
  };
}
