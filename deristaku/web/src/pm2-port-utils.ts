import type { Pm2AppView } from '../../src/shared/types';

export function inferAppPort(app: Pm2AppView): number | null {
  const env = app.config?.env ?? {};
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() !== 'PORT' && !key.toUpperCase().endsWith('_PORT')) continue;
    const raw = env[key]?.trim() ?? '';
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      if (n >= 1 && n <= 65535) return n;
    }
  }
  const args = app.config?.args ?? '';
  const match = args.match(/(?:--port[=\s]+|-p\s+|port[=\s]+)(\d{2,5})/i);
  if (match) {
    const n = Number(match[1]);
    if (n >= 1 && n <= 65535) return n;
  }
  return null;
}

export function slugifyName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}
