import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Config } from './config.js';
import type { Entry } from '../shared/types.js';
import { entryFqdn } from './entries-util.js';

const execFileAsync = promisify(execFile);

const HEADER = `# Dikelola otomatis oleh Deristaku Manager. Jangan diedit manual.
# Perubahan manual akan tertimpa saat mapping diubah dari panel.
`;

export function nginxConfPath(config: Config): string {
  return path.join(config.nginxAvailableDir, config.nginxConfName);
}

function serverBlock(entry: Entry, config: Config, tls: boolean): string {
  const fqdn = entryFqdn(entry);
  const target = `http://127.0.0.1:${entry.port}`;
  const lines: string[] = [];
  lines.push(`# ${entry.name} -> ${fqdn} -> 127.0.0.1:${entry.port}`);
  lines.push('server {');
  if (config.nginxHttpPort > 0) {
    lines.push(`    listen ${config.nginxHttpPort};`);
    lines.push(`    listen [::]:${config.nginxHttpPort};`);
  }
  if (tls && config.nginxHttpsPort > 0) {
    lines.push(`    listen ${config.nginxHttpsPort} ssl http2;`);
    lines.push(`    listen [::]:${config.nginxHttpsPort} ssl http2;`);
    lines.push(`    ssl_certificate ${config.originCert};`);
    lines.push(`    ssl_certificate_key ${config.originKey};`);
  }
  lines.push(`    server_name ${fqdn};`);
  lines.push('');
  lines.push('    location / {');
  lines.push(`        proxy_pass ${target};`);
  lines.push('        proxy_http_version 1.1;');
  lines.push('        proxy_set_header Upgrade $http_upgrade;');
  lines.push('        proxy_set_header Connection "upgrade";');
  lines.push('        proxy_set_header Host $host;');
  lines.push('        proxy_set_header X-Real-IP $remote_addr;');
  lines.push('        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;');
  lines.push('        proxy_set_header X-Forwarded-Proto $scheme;');
  lines.push('        proxy_read_timeout 3600s;');
  lines.push('        proxy_send_timeout 3600s;');
  lines.push('    }');
  lines.push('}');
  return lines.join('\n');
}

export function renderNginxConfig(entries: Entry[], config: Config): string {
  const tls = config.simulate || fs.existsSync(config.originCert);
  const blocks = entries
    .filter((e) => e.enabled)
    .sort((a, b) => entryFqdn(a).localeCompare(entryFqdn(b)))
    .map((e) => serverBlock(e, config, tls));
  if (blocks.length === 0) return `${HEADER}\n`;
  return `${HEADER}\n${blocks.join('\n\n')}\n`;
}

export interface ApplyResult {
  ok: boolean;
  simulated: boolean;
  message: string;
}

export async function applyNginxConfig(entries: Entry[], config: Config): Promise<ApplyResult> {
  const content = renderNginxConfig(entries, config);
  return applyNginxFile(config, config.nginxConfName, content);
}

export async function applyNginxFile(config: Config, fileName: string, content: string): Promise<ApplyResult> {
  if (config.simulate) {
    return {
      ok: true,
      simulated: true,
      message: 'Mode simulasi: konfigurasi nginx tidak ditulis (panel tidak berjalan di VPS).',
    };
  }

  const available = path.join(config.nginxAvailableDir, fileName);
  const enabledLink = path.join(config.nginxEnabledDir, fileName);
  const previous = fs.existsSync(available) ? fs.readFileSync(available, 'utf8') : null;

  try {
    fs.mkdirSync(config.nginxAvailableDir, { recursive: true });
    const tmp = `${available}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, content, { mode: 0o644 });
    fs.renameSync(tmp, available);

    fs.mkdirSync(config.nginxEnabledDir, { recursive: true });
    if (!fs.existsSync(enabledLink)) fs.symlinkSync(available, enabledLink);

    try {
      await execFileAsync('nginx', ['-t'], { timeout: 15_000 });
    } catch (err) {
      if (previous === null) fs.rmSync(available, { force: true });
      else fs.writeFileSync(available, previous, { mode: 0o644 });
      const detail = err instanceof Error ? sanitizeExecError(err) : String(err);
      return { ok: false, simulated: false, message: `Konfigurasi nginx ditolak (nginx -t): ${detail}` };
    }

    try {
      await execFileAsync('nginx', ['-s', 'reload'], { timeout: 15_000 });
    } catch (err) {
      const detail = err instanceof Error ? sanitizeExecError(err) : String(err);
      return { ok: false, simulated: false, message: `Konfigurasi tersimpan, tapi reload nginx gagal: ${detail}` };
    }

    return { ok: true, simulated: false, message: 'Konfigurasi nginx diterapkan dan di-reload.' };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, simulated: false, message: `Gagal menulis konfigurasi nginx: ${detail}` };
  }
}

export function sanitizeExecError(err: Error & { stderr?: string }): string {
  const text = (err.stderr || err.message || 'unknown').trim();
  const lines = text.split('\n').filter(Boolean);
  return lines.slice(-3).join(' | ');
}
