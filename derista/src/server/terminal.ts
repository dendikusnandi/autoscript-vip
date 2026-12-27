import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { TerminalJob } from '../shared/types.js';

const MAX_OUTPUT_CHARS = 256 * 1024;
const MAX_COMMAND_LENGTH = 2000;
const MAX_JOBS = 30;
const DEFAULT_TIMEOUT_MS = 10 * 60_000;

const DENY_RULES: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /\brm\s+(-[a-zA-Z-]+\s+)*(\/(\s|$|\*)|~\/?(\s|$)|\/\*)/,
    reason: 'Perintah menghapus root/home diblokir demi keamanan.',
  },
  { pattern: /\bmkfs(\.[a-z0-9]+)?\b/i, reason: 'Perintah format filesystem diblokir.' },
  { pattern: /\bdd\b[^\n]*\bof=\/dev\//, reason: 'Perintah menulis langsung ke device diblokir.' },
  { pattern: /(^|[;&|]\s*)(shutdown|reboot|poweroff|halt|init\s+0)\b/, reason: 'Perintah mematikan/reboot server diblokir dari terminal.' },
  { pattern: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'Fork bomb diblokir.' },
  {
    pattern: /\bch(own|mod)\s+-R\b[^\n]*\s\/(\s|$)/,
    reason: 'Mengubah izin/kepemilikan seluruh root filesystem diblokir.',
  },
];

export type TerminalRunOutcome = { ok: true; job: TerminalJob } | { ok: false; error: string };

export interface TerminalServiceOptions {
  defaultCwd?: string;
  timeoutMs?: number;
}

export class TerminalService {
  readonly defaultCwd: string;
  private readonly timeoutMs: number;
  private readonly jobs = new Map<string, TerminalJob>();
  private readonly children = new Map<string, ChildProcess>();
  private readonly timedOut = new Set<string>();

  constructor(opts: TerminalServiceOptions = {}) {
    const fallback = process.getuid?.() === 0 && fs.existsSync('/root') ? '/root' : process.cwd();
    this.defaultCwd = opts.defaultCwd ?? fallback;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  run(command: string, cwdInput?: string): TerminalRunOutcome {
    const commandText = typeof command === 'string' ? command.trim() : '';
    if (!commandText) return { ok: false, error: 'Perintah tidak boleh kosong.' };
    if (commandText.length > MAX_COMMAND_LENGTH) {
      return { ok: false, error: `Perintah maksimal ${MAX_COMMAND_LENGTH} karakter.` };
    }
    if (commandText.includes('\0')) return { ok: false, error: 'Perintah tidak valid.' };

    for (const rule of DENY_RULES) {
      if (rule.pattern.test(commandText)) return { ok: false, error: rule.reason };
    }

    let cwd = this.defaultCwd;
    if (typeof cwdInput === 'string' && cwdInput.trim()) {
      cwd = path.resolve(cwdInput.trim().startsWith('~') ? cwdInput.trim().replace(/^~/, process.env.HOME || '/root') : cwdInput.trim());
      let stat: fs.Stats;
      try {
        stat = fs.statSync(cwd);
      } catch {
        return { ok: false, error: `Folder tidak ditemukan: ${cwd}` };
      }
      if (!stat.isDirectory()) return { ok: false, error: `Bukan folder: ${cwd}` };
    }

    const id = crypto.randomUUID();
    const job: TerminalJob = {
      id,
      command: commandText,
      cwd,
      status: 'running',
      exitCode: null,
      output: '',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: null,
      truncated: false,
    };
    this.jobs.set(id, job);
    this.pruneJobs();

    let child: ChildProcess;
    try {
      child = spawn('/bin/bash', ['-lc', commandText], {
        cwd,
        detached: true,
        env: {
          ...process.env,
          TERM: 'dumb',
          DEBIAN_FRONTEND: 'noninteractive',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      job.status = 'error';
      job.output = err instanceof Error ? err.message : 'Gagal menjalankan perintah.';
      job.finishedAt = new Date().toISOString();
      job.durationMs = 0;
      return { ok: true, job };
    }

    this.children.set(id, child);
    const started = Date.now();

    const append = (chunk: Buffer): void => {
      if (job.truncated) return;
      const text = chunk.toString('utf8');
      if (job.output.length + text.length > MAX_OUTPUT_CHARS) {
        job.output += text.slice(0, Math.max(0, MAX_OUTPUT_CHARS - job.output.length));
        job.truncated = true;
        job.output += '\n… output dipotong karena terlalu panjang.';
        return;
      }
      job.output += text;
    };

    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    const timer = setTimeout(() => {
      if (job.status !== 'running') return;
      this.timedOut.add(id);
      this.killGroup(child);
    }, this.timeoutMs);
    timer.unref?.();

    child.on('error', (err) => {
      clearTimeout(timer);
      job.output += `\n${err.message}`;
      job.status = 'error';
      job.finishedAt = new Date().toISOString();
      job.durationMs = Date.now() - started;
      this.children.delete(id);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (job.status === 'running') {
        job.status = this.timedOut.has(id) ? 'timeout' : 'done';
        job.exitCode = code;
        if (job.status === 'timeout') {
          job.output += `\n… perintah dihentikan karena melebihi batas waktu ${Math.round(this.timeoutMs / 60000)} menit.`;
        }
      }
      job.finishedAt = new Date().toISOString();
      job.durationMs = Date.now() - started;
      this.children.delete(id);
      this.timedOut.delete(id);
    });

    return { ok: true, job };
  }

  get(id: string): TerminalJob | null {
    return this.jobs.get(id) ?? null;
  }

  cancel(id: string): boolean {
    const child = this.children.get(id);
    const job = this.jobs.get(id);
    if (!child || !job || job.status !== 'running') return false;
    this.killGroup(child);
    return true;
  }

  private killGroup(child: ChildProcess): void {
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
        return;
      } catch {
        // Fallback ke kill proses tunggal.
      }
    }
    try {
      child.kill('SIGKILL');
    } catch {
      // Proses sudah berhenti.
    }
  }

  private pruneJobs(): void {
    if (this.jobs.size <= MAX_JOBS) return;
    for (const [id, job] of this.jobs) {
      if (this.jobs.size <= MAX_JOBS) break;
      if (job.status !== 'running' && !this.children.has(id)) this.jobs.delete(id);
    }
  }
}
