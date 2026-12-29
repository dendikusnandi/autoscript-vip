import fs from 'node:fs';
import path from 'node:path';
import type { WebSite, WebSiteFile, WebSiteView, WebUploadFileInput, WebUploadResult } from '../shared/types.js';
import type { Config } from './config.js';
import { applyNginxFile, type ApplyResult } from './nginx.js';

export class WebSiteError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
    this.name = 'WebSiteError';
  }
}

const MAX_FILES_PER_UPLOAD = 200;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;
const MAX_PATH_LENGTH = 200;
const MAX_LIST_ENTRIES = 500;

const WEB_HEADER = `# Dikelola otomatis oleh Deristaku Manager (Web Deristaku). Jangan diedit manual.
# File konfigurasi ini menampilkan situs statis hasil upload dari panel.
`;

export function webSiteDir(config: Config, siteId: string): string {
  if (!/^web\d{5}$/.test(siteId)) throw new WebSiteError('ID situs web tidak valid.');
  return path.join(config.webRoot, siteId);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function placeholderHtml(fqdn: string): string {
  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Web Deristaku — ${escapeHtml(fqdn)}</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1020;color:#e6edf7;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:520px;padding:32px;text-align:center}
h1{margin:0 0 12px;font-size:22px}
p{margin:0;color:#9fb0c8;line-height:1.5}
code{color:#7dd3fc}
</style>
</head>
<body>
<main>
<h1>Web Deristaku siap</h1>
<p>Upload file <code>index.html</code> dan file lainnya dari menu <strong>Subdomain → Web Deristaku</strong> di panel untuk menampilkan situs di <code>${escapeHtml(fqdn)}</code>.</p>
</main>
</body>
</html>
`;
}

function staticServerBlock(site: WebSite, config: Config, tls: boolean): string {
  const lines: string[] = [];
  lines.push(`# ${site.fqdn} -> ${path.join(config.webRoot, site.id)}`);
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
  lines.push(`    server_name ${site.fqdn};`);
  lines.push(`    root ${webSiteDir(config, site.id)};`);
  lines.push('    index index.html;');
  lines.push('    charset utf-8;');
  lines.push('');
  lines.push('    location / {');
  lines.push('        try_files $uri $uri/ =404;');
  lines.push('    }');
  lines.push('    location ~ /\\.(?!well-known) {');
  lines.push('        deny all;');
  lines.push('    }');
  lines.push('    location ~* \\.(php|phtml|phar|cgi|pl|py|sh)$ {');
  lines.push('        return 404;');
  lines.push('    }');
  lines.push('}');
  return lines.join('\n');
}

export function renderWebSiteConfig(sites: WebSite[], config: Config): string {
  const tls = config.simulate || fs.existsSync(config.originCert);
  const blocks = [...sites]
    .sort((a, b) => a.fqdn.localeCompare(b.fqdn))
    .map((site) => staticServerBlock(site, config, tls));
  if (blocks.length === 0) return `${WEB_HEADER}\n`;
  return `${WEB_HEADER}\n${blocks.join('\n\n')}\n`;
}

export async function applyWebSiteConfig(sites: WebSite[], config: Config): Promise<ApplyResult> {
  return applyNginxFile(config, config.webConfName, renderWebSiteConfig(sites, config));
}

export function ensureWebSiteDir(config: Config, site: WebSite): void {
  const dir = webSiteDir(config, site.id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  const index = path.join(dir, 'index.html');
  if (!fs.existsSync(index)) fs.writeFileSync(index, placeholderHtml(site.fqdn), { mode: 0o644 });
}

export function removeWebSiteDir(config: Config, siteId: string): void {
  fs.rmSync(webSiteDir(config, siteId), { recursive: true, force: true });
}

export function sanitizeWebPath(raw: string): string {
  if (typeof raw !== 'string') throw new WebSiteError('Path file tidak valid.');
  let value = raw.replace(/\\/g, '/').trim();
  while (value.startsWith('./')) value = value.slice(2);
  if (!value) throw new WebSiteError('Path file wajib diisi.');
  if (value.startsWith('/') || value.length > MAX_PATH_LENGTH) {
    throw new WebSiteError('Path file harus relatif (tanpa awalan /) dan maksimal 200 karakter.');
  }
  const segments = value.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') throw new WebSiteError('Path file tidak boleh berisi . atau ..');
    if (segment.length > 100) throw new WebSiteError('Nama folder/file terlalu panjang (maksimal 100 karakter).');
    if (/[\u0000-\u001f\u007f]/.test(segment)) throw new WebSiteError('Path file mengandung karakter terlarang.');
    if (segment.startsWith('.') && segment !== '.well-known') {
      throw new WebSiteError('File/folder tersembunyi (diawali titik) tidak diizinkan.');
    }
  }
  return segments.join('/');
}

function resolveInsideSite(config: Config, siteId: string, relPath: string): string {
  const base = path.resolve(webSiteDir(config, siteId));
  const target = path.resolve(base, relPath);
  if (target !== base && !target.startsWith(`${base}${path.sep}`)) {
    throw new WebSiteError('Path file keluar dari folder situs.');
  }
  return target;
}

export function listWebSiteFiles(config: Config, siteId: string): WebSiteFile[] {
  const base = webSiteDir(config, siteId);
  if (!fs.existsSync(base)) return [];
  const result: WebSiteFile[] = [];

  const walk = (dir: string, prefix: string, depth: number): void => {
    if (depth > 6 || result.length >= MAX_LIST_ENTRIES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (result.length >= MAX_LIST_ENTRIES) return;
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel, depth + 1);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
          result.push({ path: rel, size: stat.size, modifiedAt: stat.mtime.toISOString() });
        } catch {
          /* file bisa hilang saat dibaca */
        }
      }
    }
  };

  walk(base, '', 0);
  return result;
}

export function webSiteView(config: Config, site: WebSite): WebSiteView {
  const files = listWebSiteFiles(config, site.id);
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  return { ...site, files, totalBytes };
}

function decodeBase64Strict(raw: string, label: string): Buffer {
  if (typeof raw !== 'string') throw new WebSiteError(`Isi file ${label} tidak valid.`);
  const cleaned = raw.replace(/\s+/g, '');
  if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new WebSiteError(`Isi file ${label} bukan base64 yang valid.`);
  }
  return Buffer.from(cleaned, 'base64');
}

export function uploadWebFiles(
  config: Config,
  site: WebSite,
  files: WebUploadFileInput[],
): WebUploadResult {
  if (!Array.isArray(files) || files.length === 0) throw new WebSiteError('Pilih minimal satu file untuk diupload.');
  if (files.length > MAX_FILES_PER_UPLOAD) {
    throw new WebSiteError(`Maksimal ${MAX_FILES_PER_UPLOAD} file dalam satu kali upload.`);
  }

  const prepared: { rel: string; target: string; buffer: Buffer }[] = [];
  let totalBytes = 0;

  for (const file of files) {
    if (!file || typeof file !== 'object') throw new WebSiteError('Data file tidak valid.');
    const rel = sanitizeWebPath(file.path);
    const buffer = decodeBase64Strict(file.contentBase64, rel);
    if (buffer.length > MAX_FILE_BYTES) {
      throw new WebSiteError(`File ${rel} terlalu besar (maksimal 5 MB per file).`);
    }
    totalBytes += buffer.length;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new WebSiteError('Total ukuran upload terlalu besar (maksimal 12 MB sekali upload).');
    }
    const target = resolveInsideSite(config, site.id, rel);
    prepared.push({ rel, target, buffer });
  }

  ensureWebSiteDir(config, site);

  const uploaded: string[] = [];
  const replaced: string[] = [];
  for (const item of prepared) {
    if (fs.existsSync(item.target) && fs.statSync(item.target).isDirectory()) {
      throw new WebSiteError(`Path ${item.rel} adalah folder, gunakan nama file lain.`);
    }
    const existed = fs.existsSync(item.target);
    fs.mkdirSync(path.dirname(item.target), { recursive: true, mode: 0o755 });
    const tmp = `${item.target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, item.buffer, { mode: 0o644 });
    fs.renameSync(tmp, item.target);
    if (existed) replaced.push(item.rel);
    else uploaded.push(item.rel);
  }

  return { site: webSiteView(config, site), uploaded, replaced };
}

export function deleteWebFile(config: Config, site: WebSite, rawPath: string): void {
  const rel = sanitizeWebPath(rawPath);
  const target = resolveInsideSite(config, site.id, rel);
  if (!fs.existsSync(target)) throw new WebSiteError(`File ${rel} tidak ditemukan.`, 404);
  const stat = fs.lstatSync(target);
  if (!stat.isFile()) throw new WebSiteError('Hanya file yang bisa dihapus.');
  fs.unlinkSync(target);

  const base = path.resolve(webSiteDir(config, site.id));
  let dir = path.dirname(target);
  while (dir !== base && dir.startsWith(`${base}${path.sep}`)) {
    try {
      if (fs.readdirSync(dir).length > 0) break;
      fs.rmdirSync(dir);
      dir = path.dirname(dir);
    } catch {
      break;
    }
  }
}
