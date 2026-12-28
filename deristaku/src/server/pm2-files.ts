import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  Pm2FileContent,
  Pm2FileEntry,
  Pm2FileLanguage,
  Pm2FileUploadInput,
  Pm2FileWriteInput,
  Pm2FileWriteResult,
} from '../shared/types.js';
import { scanPort } from './project-analysis.js';

export class Pm2FileError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = 'Pm2FileError';
  }
}

const MAX_READ_BYTES = 512 * 1024;
const MAX_WRITE_BYTES = 1024 * 1024;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
const MAX_LIST = 200;

const ALLOWED_EXT = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.mts',
  '.cts',
  '.tsx',
  '.py',
  '.json',
  '.sh',
  '.bash',
  '.txt',
  '.yml',
  '.yaml',
  '.toml',
  '.ini',
  '.conf',
  '.cfg',
  '.csv',
  '.md',
]);
const ALLOWED_NAMES = new Set(['Dockerfile', 'Procfile']);

function allowedName(name: string): boolean {
  const base = path.basename(name);
  if (ALLOWED_NAMES.has(base) || /^\.env(\.[A-Za-z0-9_-]+)?$/.test(base)) return true;
  return ALLOWED_EXT.has(path.extname(base).toLowerCase());
}

function requireString(value: unknown, field: string, maxLen = 1024): string {
  if (typeof value !== 'string') throw new Pm2FileError(`Field ${field} wajib berupa teks.`);
  const out = value.trim();
  if (!out) throw new Pm2FileError(`Field ${field} wajib diisi.`);
  if (out.length > maxLen) throw new Pm2FileError(`Field ${field} terlalu panjang.`);
  if (out.includes('\0')) throw new Pm2FileError(`Field ${field} berisi karakter tidak valid.`);
  return out;
}

function resolveDir(raw: unknown): string {
  const dir = requireString(raw, 'path');
  if (!path.isAbsolute(dir)) throw new Pm2FileError('Folder harus berupa path absolut.');
  let stat: fs.Stats;
  try {
    stat = fs.statSync(dir);
  } catch {
    throw new Pm2FileError('Folder tidak ditemukan.', 404);
  }
  if (!stat.isDirectory()) throw new Pm2FileError('Path bukan folder.');
  return fs.realpathSync(dir);
}

function normalizeRel(raw: unknown): string {
  const rel = requireString(raw, 'file', 240).replace(/\\/g, '/');
  if (path.isAbsolute(rel)) throw new Pm2FileError('Nama file tidak boleh path absolut.');
  const parts = rel.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Pm2FileError('Nama file tidak valid (tidak boleh mengandung ..).');
  }
  if (!allowedName(rel)) {
    throw new Pm2FileError('Tipe file tidak diizinkan. Gunakan script/konfigurasi teks (.js, .ts, .py, .json, .sh, .env, dll).');
  }
  return parts.join('/');
}

function resolveTarget(dir: string, rel: string): { full: string; realParent: string } {
  const full = path.resolve(dir, rel);
  const diff = path.relative(dir, full);
  if (!diff || diff.startsWith('..') || path.isAbsolute(diff)) {
    throw new Pm2FileError('Path file di luar folder yang dipilih.');
  }
  const parent = path.dirname(full);
  let realParent: string;
  try {
    realParent = fs.realpathSync(parent);
  } catch {
    throw new Pm2FileError('Folder induk file tidak ditemukan.', 404);
  }
  if (realParent !== dir && !realParent.startsWith(dir + path.sep)) {
    throw new Pm2FileError('Path file di luar folder yang dipilih.');
  }
  try {
    const realFull = fs.realpathSync(full);
    if (realFull !== dir && !realFull.startsWith(dir + path.sep)) {
      throw new Pm2FileError('Symlink mengarah ke luar folder yang dipilih.');
    }
  } catch (err) {
    if (err instanceof Pm2FileError) throw err;
  }
  return { full, realParent };
}

function packageScripts(dir: string): Record<string, string> {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    return raw.scripts && typeof raw.scripts === 'object' ? raw.scripts : {};
  } catch {
    return {};
  }
}

function detectPort(dir: string, rel: string): number | null {
  const result = scanPort(dir, packageScripts(dir), [rel]);
  return result.detectedPort?.port ?? null;
}

function languageOf(name: string): Pm2FileLanguage {
  const base = path.basename(name);
  if (/^\.env(\..+)?$/.test(base)) return 'env';
  const ext = path.extname(base).toLowerCase();
  if (['.js', '.mjs', '.cjs', '.jsx'].includes(ext)) return 'javascript';
  if (['.ts', '.mts', '.cts', '.tsx'].includes(ext)) return 'typescript';
  if (ext === '.py') return 'python';
  if (ext === '.json') return 'json';
  if (['.sh', '.bash'].includes(ext)) return 'shell';
  return 'text';
}

function listEntries(dir: string): Pm2FileEntry[] {
  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    throw new Pm2FileError('Gagal membaca folder.', 500);
  }
  const out: Pm2FileEntry[] = [];
  for (const dirent of dirents) {
    if (out.length >= MAX_LIST) break;
    if (!dirent.isFile() || !allowedName(dirent.name)) continue;
    try {
      const stat = fs.statSync(path.join(dir, dirent.name));
      out.push({ name: dirent.name, size: stat.size, modifiedAt: stat.mtime.toISOString() });
    } catch {
      // file bisa hilang di antara readdir dan stat
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function writeAtomic(target: string, content: Buffer, existingMode: number | null): void {
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.tmp-${crypto.randomBytes(4).toString('hex')}`);
  try {
    fs.writeFileSync(tmp, content, { mode: existingMode ?? 0o644 });
    if (existingMode !== null) fs.chmodSync(tmp, existingMode);
    fs.renameSync(tmp, target);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // abaikan
    }
    throw new Pm2FileError(`Gagal menyimpan file: ${err instanceof Error ? err.message : String(err)}`, 500);
  }
}

function validateTextContent(content: unknown): string {
  if (typeof content !== 'string') throw new Pm2FileError('Field content wajib berupa teks.');
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > MAX_WRITE_BYTES) throw new Pm2FileError('Isi file terlalu besar (maksimal 1 MB).');
  if (content.includes('\0')) throw new Pm2FileError('File biner tidak didukung untuk edit.');
  return content;
}

export function listPm2Files(rawDir: unknown): { path: string; files: Pm2FileEntry[] } {
  const dir = resolveDir(rawDir);
  return { path: dir, files: listEntries(dir) };
}

export function readPm2File(rawDir: unknown, rawFile: unknown): Pm2FileContent {
  const dir = resolveDir(rawDir);
  const rel = normalizeRel(rawFile);
  const { full } = resolveTarget(dir, rel);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch {
    throw new Pm2FileError('File tidak ditemukan.', 404);
  }
  if (!stat.isFile()) throw new Pm2FileError('Path bukan file.');
  if (stat.size > MAX_READ_BYTES) throw new Pm2FileError('File terlalu besar untuk dibuka (maksimal 512 KB).');
  let content: string;
  try {
    content = fs.readFileSync(full, 'utf8');
  } catch {
    throw new Pm2FileError('Gagal membaca file.', 500);
  }
  if (content.includes('\0')) throw new Pm2FileError('File biner tidak bisa diedit sebagai teks.');
  return {
    path: full,
    rel,
    name: path.basename(full),
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    content,
    language: languageOf(full),
    detectedPort: detectPort(dir, rel),
  };
}

export function createPm2File(input: Partial<Pm2FileWriteInput>): Pm2FileWriteResult {
  const dir = resolveDir(input.path);
  const rel = normalizeRel(input.file);
  const content = validateTextContent(input.content);
  const { full } = resolveTarget(dir, rel);
  if (fs.existsSync(full)) throw new Pm2FileError('File sudah ada. Gunakan edit untuk mengubahnya.', 409);
  writeAtomic(full, Buffer.from(content, 'utf8'), null);
  return { path: full, rel, name: path.basename(full), size: Buffer.byteLength(content, 'utf8'), detectedPort: detectPort(dir, rel) };
}

export function updatePm2File(input: Partial<Pm2FileWriteInput>): Pm2FileWriteResult {
  const dir = resolveDir(input.path);
  const rel = normalizeRel(input.file);
  const content = validateTextContent(input.content);
  const { full } = resolveTarget(dir, rel);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch {
    throw new Pm2FileError('File tidak ditemukan.', 404);
  }
  if (!stat.isFile()) throw new Pm2FileError('Path bukan file.');
  writeAtomic(full, Buffer.from(content, 'utf8'), stat.mode & 0o777);
  return { path: full, rel, name: path.basename(full), size: Buffer.byteLength(content, 'utf8'), detectedPort: detectPort(dir, rel) };
}

export function deletePm2File(rawDir: unknown, rawFile: unknown): { rel: string; detectedPort: number | null } {
  const dir = resolveDir(rawDir);
  const rel = normalizeRel(rawFile);
  const { full } = resolveTarget(dir, rel);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch {
    throw new Pm2FileError('File tidak ditemukan.', 404);
  }
  if (!stat.isFile()) throw new Pm2FileError('Hanya file yang bisa dihapus.');
  try {
    fs.unlinkSync(full);
  } catch {
    throw new Pm2FileError('Gagal menghapus file.', 500);
  }
  return { rel, detectedPort: detectPort(dir, rel) };
}

export function uploadPm2File(input: Partial<Pm2FileUploadInput>): Pm2FileWriteResult {
  const dir = resolveDir(input.path);
  const rawName = requireString(input.filename, 'filename', 200).replace(/\\/g, '/');
  if (rawName.includes('/')) throw new Pm2FileError('Nama file upload harus nama file saja (tanpa folder).');
  const rel = normalizeRel(rawName);
  const b64Raw = input.contentBase64;
  if (typeof b64Raw !== 'string' || !b64Raw) throw new Pm2FileError('Field contentBase64 wajib diisi.');
  const b64 = b64Raw.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new Pm2FileError('Format base64 tidak valid.');
  if (b64.length > Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 4) throw new Pm2FileError('Ukuran file upload terlalu besar (maksimal 2 MB).');
  const buffer = Buffer.from(b64, 'base64');
  if (buffer.length > MAX_UPLOAD_BYTES) throw new Pm2FileError('Ukuran file upload terlalu besar (maksimal 2 MB).');
  if (buffer.includes(0)) throw new Pm2FileError('File biner tidak didukung. Upload file teks/script.');
  const { full } = resolveTarget(dir, rel);
  let mode: number | null = null;
  if (fs.existsSync(full)) {
    const stat = fs.statSync(full);
    if (!stat.isFile()) throw new Pm2FileError('Path sudah dipakai folder.', 400);
    if (input.overwrite !== true) throw new Pm2FileError('File dengan nama itu sudah ada.', 409);
    mode = stat.mode & 0o777;
  }
  writeAtomic(full, buffer, mode);
  return { path: full, rel, name: path.basename(full), size: buffer.length, detectedPort: detectPort(dir, rel) };
}
