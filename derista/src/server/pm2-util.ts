import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Pm2AppConfig, Pm2AppInput } from '../shared/types.js';

export const PM2_INTERPRETERS = ['node', 'python3', 'bun', 'tsx', 'bash', 'sh', 'none'] as const;
export const VENV_INTERPRETER_RE = /^(?:\.venv|venv)\/bin\/python3?$/;

export const APP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,49}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_MEM_RE = /^\d+(\.\d+)?[KMG]?$/i;
const CRON_RE = /^(\S+\s+){4,5}\S+$/;
const SCRIPT_FORBIDDEN_RE = /[\n\r\0;|&`$<>(){}]/;

export interface Pm2ValidationResult {
  ok: boolean;
  error?: string;
  value?: Pm2AppInput;
}

export function splitArgs(input: string): string[] {
  const out: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let hasToken = false;
  for (const ch of input.trim()) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken || current) {
        out.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken || current) out.push(current);
  return out;
}

export function expandHome(input: string): string {
  const home = process.env.HOME || os.homedir() || '/root';
  if (input === '~') return home;
  if (input.startsWith('~/')) return path.join(home, input.slice(2));
  return input;
}

export function sanitizeAppName(raw: string): string {
  let name = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+$/g, '')
    .slice(0, 40);
  if (!name) name = 'app';
  return name;
}

function parseEnv(raw: unknown): { ok: true; env: Record<string, string> } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, env: {} };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Format environment tidak valid.' };
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 60) return { ok: false, error: 'Variabel environment maksimal 60.' };
  const env: Record<string, string> = {};
  for (const [key, val] of entries) {
    if (!ENV_KEY_RE.test(key)) {
      return { ok: false, error: `Nama variabel environment tidak valid: "${key}". Gunakan huruf, angka, dan garis bawah.` };
    }
    if (typeof val !== 'string' && typeof val !== 'number' && typeof val !== 'boolean') {
      return { ok: false, error: `Nilai environment "${key}" harus berupa teks.` };
    }
    const value = String(val);
    if (value.length > 2000 || value.includes('\0')) {
      return { ok: false, error: `Nilai environment "${key}" terlalu panjang atau tidak valid.` };
    }
    env[key] = value;
  }
  return { ok: true, env };
}

export function validatePm2Input(
  raw: unknown,
  existingConfigs: Pm2AppConfig[],
  processNames: string[],
  ignoreId?: string,
): Pm2ValidationResult {
  if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'Data tidak valid.' };
  const body = raw as Record<string, unknown>;

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!APP_NAME_RE.test(name)) {
    return {
      ok: false,
      error: 'Nama aplikasi wajib diisi, diawali huruf/angka, dan hanya boleh berisi huruf, angka, titik, garis bawah, atau tanda hubung (maks 50).',
    };
  }

  const rawCwd = typeof body.cwd === 'string' ? body.cwd.trim() : '';
  if (!rawCwd) return { ok: false, error: 'Folder aplikasi wajib dipilih.' };
  const cwd = path.resolve(expandHome(rawCwd));
  try {
    const stat = fs.statSync(cwd);
    if (!stat.isDirectory()) return { ok: false, error: `Bukan folder: ${cwd}` };
  } catch {
    return { ok: false, error: `Folder tidak ditemukan: ${cwd}` };
  }

  const interpreterRaw = typeof body.interpreter === 'string' ? body.interpreter.trim().toLowerCase() : '';
  const interpreter = interpreterRaw || 'node';
  const isVenvInterpreter = VENV_INTERPRETER_RE.test(interpreter);
  if (!isVenvInterpreter && !(PM2_INTERPRETERS as readonly string[]).includes(interpreter)) {
    return {
      ok: false,
      error: `Interpreter tidak didukung. Pilih: ${PM2_INTERPRETERS.join(', ')} (atau .venv/bin/python untuk virtualenv Python).`,
    };
  }
  if (isVenvInterpreter) {
    const interpPath = path.resolve(cwd, interpreter);
    try {
      if (!fs.statSync(interpPath).isFile()) {
        return { ok: false, error: `Interpreter ${interpreter} tidak ditemukan. Pasang paket Python dulu.` };
      }
    } catch {
      return { ok: false, error: `Interpreter ${interpreter} tidak ditemukan di folder ${cwd}. Pasang paket Python dulu.` };
    }
  }

  const script = typeof body.script === 'string' ? body.script.trim() : '';
  if (!script || script.length > 200) return { ok: false, error: 'File/command skrip wajib diisi (maks 200 karakter).' };
  if (SCRIPT_FORBIDDEN_RE.test(script)) return { ok: false, error: 'Nama file skrip mengandung karakter tidak valid.' };

  const looksLikePath = script.includes('/') || script.startsWith('.') || !/^[A-Za-z0-9._-]+$/.test(script);
  const resolvedScript = path.isAbsolute(script) ? script : path.resolve(cwd, script);
  const fileInCwd = fs.existsSync(resolvedScript);
  if (looksLikePath || fileInCwd) {
    if (!fileInCwd) return { ok: false, error: `File skrip tidak ditemukan: ${resolvedScript}` };
    try {
      if (fs.statSync(resolvedScript).isDirectory()) return { ok: false, error: 'Skrip harus berupa file, bukan folder.' };
    } catch {
      return { ok: false, error: `File skrip tidak ditemukan: ${resolvedScript}` };
    }
  } else if (interpreter !== 'none') {
    return { ok: false, error: `File skrip "${script}" tidak ditemukan di folder ${cwd}.` };
  } else if (/\s/.test(script)) {
    return { ok: false, error: 'Nama command tidak boleh mengandung spasi.' };
  }

  const args = typeof body.args === 'string' ? body.args.trim() : '';
  if (args.length > 500) return { ok: false, error: 'Argumen maksimal 500 karakter.' };
  if (/[\n\r\0]/.test(args)) return { ok: false, error: 'Argumen tidak boleh berisi baris baru.' };

  const envResult = parseEnv(body.env);
  if (!envResult.ok) return { ok: false, error: envResult.error };

  const instancesNum = body.instances === undefined || body.instances === null || body.instances === '' ? 1 : Number(body.instances);
  if (!Number.isInteger(instancesNum) || instancesNum < 1 || instancesNum > 16) {
    return { ok: false, error: 'Jumlah instance harus angka bulat 1 sampai 16.' };
  }
  const instances = interpreter === 'node' ? instancesNum : 1;

  const autorestart = body.autorestart !== false;
  const watch = body.watch === true;

  let maxMemoryRestart = typeof body.maxMemoryRestart === 'string' ? body.maxMemoryRestart.trim() : '';
  if (/^\d+$/.test(maxMemoryRestart)) maxMemoryRestart = `${maxMemoryRestart}M`;
  if (maxMemoryRestart && !MAX_MEM_RE.test(maxMemoryRestart)) {
    return { ok: false, error: 'Batas memori tidak valid. Contoh: 300M atau 1G.' };
  }

  const cronRestart = typeof body.cronRestart === 'string' ? body.cronRestart.trim() : '';
  if (cronRestart && (cronRestart.length > 100 || !CRON_RE.test(cronRestart))) {
    return { ok: false, error: 'Jadwal restart tidak valid. Gunakan format cron 5 kolom, contoh: 0 4 * * *.' };
  }

  const notes = typeof body.notes === 'string' ? body.notes.trim() : '';
  if (notes.length > 300) return { ok: false, error: 'Catatan maksimal 300 karakter.' };

  const otherConfig = existingConfigs.find((c) => c.id !== ignoreId && c.name === name);
  if (otherConfig) return { ok: false, error: `Nama aplikasi "${name}" sudah dipakai.` };

  const ignoreConfig = ignoreId ? existingConfigs.find((c) => c.id === ignoreId) : undefined;
  const processConflict = processNames.includes(name) && ignoreConfig?.name !== name;
  if (processConflict) {
    return { ok: false, error: `Proses PM2 bernama "${name}" sudah ada. Pilih nama lain.` };
  }

  return {
    ok: true,
    value: {
      name,
      cwd,
      script,
      args,
      interpreter,
      env: envResult.env,
      instances,
      autorestart,
      watch,
      maxMemoryRestart: maxMemoryRestart.toUpperCase(),
      cronRestart,
      notes,
    },
  };
}

export function parseEnvText(text: string): { ok: true; env: Record<string, string> } | { ok: false; error: string } {
  const env: Record<string, string> = {};
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim() ?? '';
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx === -1) return { ok: false, error: `Baris ${i + 1}: gunakan format KEY=nilai.` };
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if (!ENV_KEY_RE.test(key)) return { ok: false, error: `Baris ${i + 1}: nama variabel "${key}" tidak valid.` };
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return { ok: true, env };
}

export function envToText(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}
