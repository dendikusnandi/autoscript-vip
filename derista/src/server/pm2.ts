import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  Pm2AppConfig,
  Pm2AppDetail,
  Pm2AppInput,
  Pm2AppView,
  Pm2ControlAction,
  Pm2LogFileInfo,
  Pm2Logs,
  Pm2Overview,
  Pm2ProcessDetail,
  Pm2ProcessState,
  Pm2ProcessStatus,
  Pm2StartupState,
} from '../shared/types.js';
import { APP_NAME_RE, splitArgs, validatePm2Input } from './pm2-util.js';

const execFileAsync = promisify(execFile);
const MAX_LOGS_LINES = 2000;
const PM2_TIMEOUT_MS = 30_000;

export class Pm2Error extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'Pm2Error';
    this.status = status;
  }
}

export interface Pm2ServiceOptions {
  dataDir: string;
  simulate: boolean;
}

interface SimProcess {
  pid: number;
  status: Pm2ProcessStatus;
  startedAt: string | null;
  restarts: number;
}

interface SimState {
  nextPid: number;
  processes: Record<string, SimProcess>;
  startupEnabled: boolean;
  savedAt: string | null;
}

interface RawPm2Process {
  name?: string;
  pm_id?: number;
  pid?: number;
  monit?: { cpu?: number; memory?: number };
  pm2_env?: Record<string, unknown>;
}

function mapRawProcess(p: RawPm2Process): Pm2ProcessState {
  const env = (p.pm2_env ?? {}) as Record<string, unknown>;
  const status = mapStatus(env.status);
  const uptime = typeof env.pm_uptime === 'number' && status === 'online' ? Math.max(0, Date.now() - env.pm_uptime) : null;
  const rawArgs = env.args;
  const args = Array.isArray(rawArgs) ? rawArgs.join(' ') : typeof rawArgs === 'string' ? rawArgs : '';
  return {
    name: p.name as string,
    status,
    pid: typeof p.pid === 'number' && p.pid > 0 ? p.pid : null,
    cpu: typeof p.monit?.cpu === 'number' ? p.monit.cpu : 0,
    memory: typeof p.monit?.memory === 'number' ? p.monit.memory : 0,
    restarts: typeof env.restart_time === 'number' ? env.restart_time : 0,
    uptimeMs: uptime,
    cwd: typeof env.pm_cwd === 'string' ? env.pm_cwd : null,
    script: typeof env.pm_exec_path === 'string' ? env.pm_exec_path : null,
    args,
    interpreter: typeof env.exec_interpreter === 'string' ? env.exec_interpreter : null,
    outLog: typeof env.pm_out_log_path === 'string' ? env.pm_out_log_path : null,
    errLog: typeof env.pm_err_log_path === 'string' ? env.pm_err_log_path : null,
  };
}

function logFileInfo(file: string | null): Pm2LogFileInfo {
  if (!file) return { path: null, sizeBytes: null, modifiedAt: null };
  try {
    const st = fs.statSync(file);
    return { path: file, sizeBytes: st.size, modifiedAt: st.mtime.toISOString() };
  } catch {
    return { path: file, sizeBytes: null, modifiedAt: null };
  }
}

function cleanAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

function errorText(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { stderr?: string | Buffer; stdout?: string | Buffer; message?: string };
    const parts = [e.stderr, e.stdout, e.message]
      .filter((p) => p !== undefined && p !== null && String(p).trim())
      .map((p) => cleanAnsi(String(p)).trim());
    const joined = parts.join('\n');
    if (joined) {
      const lines = joined.split('\n').map((l) => l.trim()).filter(Boolean);
      return lines.slice(-4).join(' ').slice(0, 400);
    }
  }
  return 'Perintah PM2 gagal dijalankan.';
}

function mapStatus(value: unknown): Pm2ProcessStatus {
  if (value === 'online' || value === 'stopped' || value === 'errored' || value === 'stopping' || value === 'launching') {
    return value;
  }
  return 'unknown';
}

function readTailLines(file: string, maxLines: number): string {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size === 0) return '';
    const maxBytes = 512 * 1024;
    const start = Math.max(0, stat.size - maxBytes);
    const length = stat.size - start;
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, start);
      const text = buf.toString('utf8');
      const lines = text.split(/\r?\n/);
      return lines.slice(Math.max(0, lines.length - maxLines)).join('\n').trimEnd();
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

function writeJsonAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Abaikan jika filesystem tidak mendukung chmod.
  }
}

function currentUser(): string {
  const sudoUser = process.env.SUDO_USER?.trim();
  if (sudoUser) return sudoUser;
  try {
    return os.userInfo().username || 'root';
  } catch {
    return 'root';
  }
}

function homeDir(): string {
  const user = currentUser();
  if (user === 'root' && fs.existsSync('/root')) return '/root';
  return process.env.HOME || os.homedir() || '/root';
}

export class Pm2Service {
  private readonly simulate: boolean;
  private readonly dataDir: string;
  private readonly appsFile: string;
  private readonly simFile: string;
  private readonly simLogDir: string;
  private readonly pm2Home: string;
  private readonly bin: string;
  private configs: Pm2AppConfig[];

  constructor(opts: Pm2ServiceOptions) {
    this.simulate = opts.simulate;
    this.dataDir = opts.dataDir;
    this.appsFile = path.join(this.dataDir, 'pm2-apps.json');
    this.simFile = path.join(this.dataDir, 'pm2-sim.json');
    this.simLogDir = path.join(this.dataDir, 'pm2-sim-logs');
    this.pm2Home = this.simulate
      ? path.join(this.dataDir, 'pm2-sim-home')
      : process.env.PM2_HOME || path.join(homeDir(), '.pm2');
    this.bin = process.env.PM2_BIN?.trim() || 'pm2';
    this.configs = this.loadConfigs();
  }

  // ---------- penyimpanan konfigurasi ----------
  private loadConfigs(): Pm2AppConfig[] {
    try {
      if (!fs.existsSync(this.appsFile)) return [];
      const parsed = JSON.parse(fs.readFileSync(this.appsFile, 'utf8')) as { apps?: unknown };
      if (!Array.isArray(parsed.apps)) return [];
      return parsed.apps.filter(
        (a): a is Pm2AppConfig =>
          !!a &&
          typeof a === 'object' &&
          typeof (a as Pm2AppConfig).id === 'string' &&
          typeof (a as Pm2AppConfig).name === 'string' &&
          typeof (a as Pm2AppConfig).cwd === 'string' &&
          typeof (a as Pm2AppConfig).script === 'string',
      );
    } catch {
      return [];
    }
  }

  private saveConfigs(): void {
    writeJsonAtomic(this.appsFile, { apps: this.configs });
  }

  listConfigs(): Pm2AppConfig[] {
    return [...this.configs];
  }

  // ---------- simulasi ----------
  private loadSim(): SimState {
    try {
      if (!fs.existsSync(this.simFile)) {
        return { nextPid: 1200, processes: {}, startupEnabled: false, savedAt: null };
      }
      const parsed = JSON.parse(fs.readFileSync(this.simFile, 'utf8')) as Partial<SimState>;
      return {
        nextPid: typeof parsed.nextPid === 'number' ? parsed.nextPid : 1200,
        processes: parsed.processes && typeof parsed.processes === 'object' ? parsed.processes : {},
        startupEnabled: parsed.startupEnabled === true,
        savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : null,
      };
    } catch {
      return { nextPid: 1200, processes: {}, startupEnabled: false, savedAt: null };
    }
  }

  private saveSim(state: SimState): void {
    writeJsonAtomic(this.simFile, state);
  }

  private simLogPaths(name: string): { out: string; err: string } {
    return {
      out: path.join(this.simLogDir, `${name}-out.log`),
      err: path.join(this.simLogDir, `${name}-error.log`),
    };
  }

  private simAppend(name: string, line: string, stream: 'out' | 'err' = 'out'): void {
    try {
      fs.mkdirSync(this.simLogDir, { recursive: true, mode: 0o700 });
      const paths = this.simLogPaths(name);
      fs.appendFileSync(stream === 'out' ? paths.out : paths.err, `${new Date().toISOString()} ${line}\n`);
    } catch {
      // Abaikan kegagalan menulis log simulasi.
    }
  }

  private simStart(config: Pm2AppConfig, preserveRestarts?: number): void {
    const state = this.loadSim();
    const prev = state.processes[config.name];
    const pid = state.nextPid++;
    state.processes[config.name] = {
      pid,
      status: 'online',
      startedAt: new Date().toISOString(),
      restarts: preserveRestarts ?? prev?.restarts ?? 0,
    };
    this.saveSim(state);
    this.simAppend(config.name, `[simulasi] ${config.name} dijalankan (pid ${pid}) di ${config.cwd}`);
  }

  private simStop(name: string): void {
    const state = this.loadSim();
    const proc = state.processes[name];
    if (!proc) return;
    proc.status = 'stopped';
    proc.pid = 0;
    this.saveSim(state);
    this.simAppend(name, `[simulasi] ${name} dihentikan`);
  }

  private simRestart(config: Pm2AppConfig): void {
    const state = this.loadSim();
    const prev = state.processes[config.name];
    const pid = state.nextPid++;
    state.processes[config.name] = {
      pid,
      status: 'online',
      startedAt: new Date().toISOString(),
      restarts: (prev?.restarts ?? 0) + 1,
    };
    this.saveSim(state);
    this.simAppend(config.name, `[simulasi] ${config.name} di-restart (pid ${pid})`);
  }

  private simRemove(name: string): void {
    const state = this.loadSim();
    delete state.processes[name];
    this.saveSim(state);
    const paths = this.simLogPaths(name);
    for (const f of [paths.out, paths.err]) {
      try {
        fs.rmSync(f, { force: true });
      } catch {
        // Abaikan.
      }
    }
  }

  private simProcessList(): Pm2ProcessState[] {
    const state = this.loadSim();
    const out: Pm2ProcessState[] = [];
    for (const config of this.configs) {
      const proc = state.processes[config.name];
      if (!proc) continue;
      const logs = this.simLogPaths(config.name);
      out.push({
        name: config.name,
        status: proc.status,
        pid: proc.status === 'online' && proc.pid ? proc.pid : null,
        cpu: proc.status === 'online' ? 0.4 : 0,
        memory: proc.status === 'online' ? 38 * 1024 * 1024 : 0,
        restarts: proc.restarts,
        uptimeMs: proc.status === 'online' && proc.startedAt ? Date.now() - Date.parse(proc.startedAt) : null,
        cwd: config.cwd,
        script: config.script,
        args: config.args,
        interpreter: config.interpreter,
        outLog: logs.out,
        errLog: logs.err,
      });
    }
    return out;
  }

  // ---------- PM2 asli ----------
  private augmentedPath(): string {
    const base = process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
    const extra = ['/usr/local/bin', '/usr/bin', '/bin', '/root/.local/bin', '/root/.bun/bin'];
    return [...new Set([...base.split(':'), ...extra])].join(':');
  }

  private pm2Env(extra?: Record<string, string>): NodeJS.ProcessEnv {
    return {
      ...process.env,
      PM2_HOME: this.pm2Home,
      PATH: this.augmentedPath(),
      ...(extra ?? {}),
    };
  }

  private async runPm2(
    args: string[],
    opts: { env?: Record<string, string>; timeoutMs?: number } = {},
  ): Promise<{ stdout: string; stderr: string }> {
    try {
      const res = await execFileAsync(this.bin, args, {
        timeout: opts.timeoutMs ?? PM2_TIMEOUT_MS,
        maxBuffer: 10 * 1024 * 1024,
        env: this.pm2Env(opts.env),
      });
      return { stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
    } catch (err) {
      throw new Pm2Error(`PM2 gagal: ${errorText(err)}`, 500);
    }
  }

  private async pm2Version(): Promise<{ available: boolean; version: string | null }> {
    try {
      const { stdout } = await execFileAsync(this.bin, ['-v'], {
        timeout: 5000,
        env: this.pm2Env(),
      });
      const version = cleanAnsi(stdout).trim().split('\n')[0] || null;
      return { available: true, version };
    } catch {
      return { available: false, version: null };
    }
  }

  private async requirePm2(): Promise<void> {
    const v = await this.pm2Version();
    if (!v.available) {
      throw new Pm2Error('PM2 belum terpasang di server ini. Pasang dulu lewat kartu Paket & Tools atau Terminal: npm install -g pm2.', 400);
    }
  }

  private async listRawReal(): Promise<RawPm2Process[]> {
    let stdout = '';
    try {
      const res = await this.runPm2(['jlist']);
      stdout = res.stdout;
    } catch (err) {
      throw err instanceof Pm2Error ? err : new Pm2Error(errorText(err), 500);
    }
    const start = stdout.indexOf('[');
    const end = stdout.lastIndexOf(']');
    if (start === -1 || end === -1 || end < start) return [];
    let raw: RawPm2Process[];
    try {
      raw = JSON.parse(stdout.slice(start, end + 1)) as RawPm2Process[];
    } catch {
      return [];
    }
    if (!Array.isArray(raw)) return [];
    return raw.filter((p) => typeof p.name === 'string' && p.name);
  }

  private async listReal(): Promise<Pm2ProcessState[]> {
    const raw = await this.listRawReal();
    return raw.map(mapRawProcess);
  }

  private buildStartArgs(config: Pm2AppConfig): string[] {
    const args: string[] = ['start', config.script, '--name', config.name, '--cwd', config.cwd];
    const isNpm = config.script === 'npm';
    if (!isNpm) {
      const interpreter = config.interpreter.includes('/')
        ? path.resolve(config.cwd, config.interpreter)
        : config.interpreter;
      args.push('--interpreter', interpreter);
    }
    if (config.interpreter === 'node' && config.instances > 1) args.push('-i', String(config.instances));
    if (!config.autorestart) args.push('--no-autorestart');
    if (config.watch) args.push('--watch');
    if (config.maxMemoryRestart) args.push('--max-memory-restart', config.maxMemoryRestart);
    if (config.cronRestart) args.push('--cron-restart', config.cronRestart);
    const appArgs = splitArgs(config.args);
    if (appArgs.length > 0) args.push('--', ...appArgs);
    return args;
  }

  private async startReal(config: Pm2AppConfig): Promise<void> {
    try {
      await this.runPm2(this.buildStartArgs(config), { env: config.env, timeoutMs: 45_000 });
    } catch (err) {
      const detail = err instanceof Error ? err.message : errorText(err);
      throw new Pm2Error(`Gagal menjalankan "${config.name}": ${detail}`, 400);
    }
  }

  private async deleteRealProcess(name: string): Promise<void> {
    try {
      await this.runPm2(['delete', name]);
    } catch {
      // Proses mungkin memang belum ada di PM2.
    }
  }

  private async saveReal(): Promise<void> {
    try {
      await this.runPm2(['save']);
    } catch {
      // pm2 save gagal tidak membatalkan aksi utama.
    }
  }

  private async startupReal(): Promise<Pm2StartupState> {
    const user = currentUser();
    const unit = `pm2-${user}`;
    let enabled = false;
    try {
      const { stdout } = await execFileAsync('systemctl', ['is-enabled', unit], { timeout: 5000 });
      enabled = stdout.trim() === 'enabled';
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string };
      const out = `${e.stdout ?? ''}\n${e.stderr ?? ''}`.trim();
      enabled = out.split('\n')[0]?.trim() === 'enabled';
    }
    const dumpPath = path.join(this.pm2Home, 'dump.pm2');
    let savedAt: string | null = null;
    try {
      savedAt = fs.statSync(dumpPath).mtime.toISOString();
    } catch {
      savedAt = null;
    }
    return { enabled, unit, savedAt, dumpPath };
  }

  async enableStartup(): Promise<Pm2StartupState> {
    if (this.simulate) {
      const state = this.loadSim();
      state.startupEnabled = true;
      state.savedAt = new Date().toISOString();
      this.saveSim(state);
      return this.startupState();
    }
    await this.requirePm2();
    const user = currentUser();
    const home = homeDir();
    let output = '';
    try {
      const res = await execFileAsync(this.bin, ['startup', 'systemd', '-u', user, '--hp', home], {
        timeout: 30_000,
        env: this.pm2Env(),
      });
      output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      output = `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`;
    }
    const unitFile = `/etc/systemd/system/pm2-${user}.service`;
    if (!fs.existsSync(unitFile) && process.getuid?.() === 0) {
      const match = /((?:sudo\s+)?env\s+[^\n]*pm2 startup[^\n]*)/.exec(cleanAnsi(output));
      if (match?.[1]) {
        try {
          await execFileAsync('/bin/bash', ['-lc', match[1].replace(/^sudo\s+/, '')], {
            timeout: 30_000,
            env: this.pm2Env(),
          });
        } catch {
          // Lanjut cek file unit di bawah.
        }
      }
    }
    if (!fs.existsSync(unitFile)) {
      throw new Pm2Error('Gagal mendaftarkan auto-start systemd. Coba jalankan "pm2 startup" lewat Terminal sebagai root.', 500);
    }
    try {
      await execFileAsync('systemctl', ['enable', `pm2-${user}`], { timeout: 15_000 });
    } catch {
      // pm2 startup biasanya sudah meng-enable unit.
    }
    await this.saveReal();
    return this.startupReal();
  }

  // ---------- startup state ----------
  private async startupState(): Promise<Pm2StartupState> {
    if (this.simulate) {
      const state = this.loadSim();
      return {
        enabled: state.startupEnabled,
        unit: 'pm2-sim',
        savedAt: state.savedAt,
        dumpPath: path.join(this.pm2Home, 'dump.pm2'),
      };
    }
    return this.startupReal();
  }

  // ---------- overview ----------
  async overview(): Promise<Pm2Overview> {
    let available = true;
    let version: string | null = '5.x (simulasi)';
    let processes: Pm2ProcessState[] = [];
    if (this.simulate) {
      processes = this.simProcessList();
    } else {
      const v = await this.pm2Version();
      available = v.available;
      version = v.version;
      if (available) {
        try {
          processes = await this.listReal();
        } catch {
          processes = [];
        }
      }
    }
    const byName = new Map(processes.map((p) => [p.name, p]));
    const names = new Set<string>([...this.configs.map((c) => c.name), ...processes.map((p) => p.name)]);
    const apps: Pm2AppView[] = [...names]
      .map((name) => ({
        name,
        config: this.configs.find((c) => c.name === name) ?? null,
        process: byName.get(name) ?? null,
      }))
      .sort((a, b) => {
        const rank = (app: Pm2AppView): number => (app.process?.status === 'online' ? 0 : app.process ? 1 : 2);
        return rank(a) - rank(b) || a.name.localeCompare(b.name, 'id');
      });
    return {
      available,
      version,
      simulate: this.simulate,
      pm2Home: this.simulate ? '(mode simulasi)' : this.pm2Home,
      apps,
      startup: await this.startupState(),
    };
  }

  private async processNames(): Promise<string[]> {
    if (this.simulate) return this.simProcessList().map((p) => p.name);
    const v = await this.pm2Version();
    if (!v.available) return [];
    try {
      return (await this.listReal()).map((p) => p.name);
    } catch {
      return [];
    }
  }

  private async viewFor(name: string): Promise<Pm2AppView> {
    const overview = await this.overview();
    return (
      overview.apps.find((a) => a.name === name) ?? {
        name,
        config: null,
        process: null,
      }
    );
  }

  // ---------- CRUD ----------
  async createApp(raw: unknown): Promise<Pm2AppView> {
    if (this.simulate) {
      const names = this.configs.map((c) => c.name);
      const check = validatePm2Input(raw, this.configs, names);
      if (!check.ok || !check.value) throw new Pm2Error(check.error ?? 'Data tidak valid.', 400);
      const now = new Date().toISOString();
      const config: Pm2AppConfig = {
        ...check.value,
        id: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
      };
      this.configs.push(config);
      try {
        this.simStart(config);
      } catch (err) {
        this.configs = this.configs.filter((c) => c.id !== config.id);
        throw err;
      }
      this.saveConfigs();
      return this.viewFor(config.name);
    }

    await this.requirePm2();
    const existingNames = await this.processNames();
    const check = validatePm2Input(raw, this.configs, existingNames);
    if (!check.ok || !check.value) throw new Pm2Error(check.error ?? 'Data tidak valid.', 400);
    const now = new Date().toISOString();
    const config: Pm2AppConfig = {
      ...check.value,
      id: crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    await this.startReal(config);
    this.configs.push(config);
    this.saveConfigs();
    await this.saveReal();
    return this.viewFor(config.name);
  }

  async updateApp(id: string, raw: unknown): Promise<Pm2AppView> {
    const existing = this.configs.find((c) => c.id === id);
    if (!existing) throw new Pm2Error('Aplikasi tidak ditemukan.', 404);
    const names = this.simulate ? this.configs.map((c) => c.name) : await this.processNames();
    const check = validatePm2Input(raw, this.configs, names, id);
    if (!check.ok || !check.value) throw new Pm2Error(check.error ?? 'Data tidak valid.', 400);
    const next: Pm2AppConfig = {
      ...check.value,
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    };

    if (this.simulate) {
      if (existing.name !== next.name) {
        const state = this.loadSim();
        delete state.processes[existing.name];
        this.saveSim(state);
      }
      this.configs = this.configs.map((c) => (c.id === id ? next : c));
      try {
        this.simStart(next);
      } catch (err) {
        this.configs = this.configs.map((c) => (c.id === id ? existing : c));
        throw err;
      }
      this.saveConfigs();
      return this.viewFor(next.name);
    }

    await this.requirePm2();
    await this.deleteRealProcess(existing.name);
    try {
      await this.startReal(next);
    } catch (err) {
      try {
        await this.startReal(existing);
        await this.saveReal();
      } catch {
        // Restore gagal; laporkan error utama.
      }
      throw err;
    }
    this.configs = this.configs.map((c) => (c.id === id ? next : c));
    this.saveConfigs();
    await this.saveReal();
    return this.viewFor(next.name);
  }

  async deleteApp(id: string): Promise<void> {
    const existing = this.configs.find((c) => c.id === id);
    if (!existing) throw new Pm2Error('Aplikasi tidak ditemukan.', 404);
    if (this.simulate) {
      this.simRemove(existing.name);
      this.configs = this.configs.filter((c) => c.id !== id);
      this.saveConfigs();
      return;
    }
    await this.requirePm2();
    await this.deleteRealProcess(existing.name);
    this.configs = this.configs.filter((c) => c.id !== id);
    this.saveConfigs();
    await this.saveReal();
  }

  async controlApp(name: string, action: string): Promise<Pm2AppView> {
    if (!APP_NAME_RE.test(name)) throw new Pm2Error('Nama aplikasi tidak valid.', 400);
    const allowed: Pm2ControlAction[] = ['start', 'stop', 'restart', 'reload', 'flush', 'reset'];
    if (!allowed.includes(action as Pm2ControlAction)) {
      throw new Pm2Error('Aksi tidak dikenal. Gunakan start, stop, restart, reload, flush, atau reset.', 400);
    }
    const act = action as Pm2ControlAction;
    const config = this.configs.find((c) => c.name === name) ?? null;

    if (this.simulate) {
      if (!config) throw new Pm2Error('Aplikasi tidak ditemukan.', 404);
      const state = this.loadSim();
      const proc = state.processes[name];
      if (act === 'start') {
        if (!proc || proc.status !== 'online') {
          if (proc) this.simRestart(config);
          else this.simStart(config);
        }
      } else if (act === 'stop') {
        if (proc) this.simStop(name);
      } else if (act === 'reload') {
        if (proc) this.simRestart(config);
        else this.simStart(config);
      } else if (act === 'restart') {
        if (proc) this.simRestart(config);
        else this.simStart(config);
      } else if (act === 'reset') {
        if (proc) {
          proc.restarts = 0;
          this.saveSim(state);
        }
      } else if (act === 'flush') {
        const paths = this.simLogPaths(name);
        for (const f of [paths.out, paths.err]) {
          try {
            if (fs.existsSync(f)) fs.writeFileSync(f, '');
          } catch {
            // Abaikan.
          }
        }
      }
      return this.viewFor(name);
    }

    await this.requirePm2();
    const processes = await this.listReal();
    const proc = processes.find((p) => p.name === name);
    if (!proc && !config) throw new Pm2Error('Aplikasi tidak ditemukan.', 404);
    const env = config?.env;
    if (act === 'start') {
      if (proc && proc.status === 'online') {
        // Sudah berjalan.
      } else if (proc) {
        await this.runPm2(['start', name], { env });
      } else if (config) {
        await this.startReal(config);
      }
    } else if (act === 'stop') {
      if (proc) await this.runPm2(['stop', name], { env });
    } else if (act === 'reload') {
      if (proc && proc.status === 'online') await this.runPm2(['reload', name, '--update-env'], { env });
      else if (proc) await this.runPm2(['start', name], { env });
      else if (config) await this.startReal(config);
    } else if (act === 'restart') {
      if (proc) await this.runPm2(['restart', name, '--update-env'], { env });
      else if (config) await this.startReal(config);
    } else if (act === 'reset') {
      if (proc) await this.runPm2(['reset', name]);
    } else if (act === 'flush') {
      await this.runPm2(['flush', name]);
    }
    if (act !== 'reset' && act !== 'flush') await this.saveReal();
    return this.viewFor(name);
  }

  async flushAll(): Promise<{ flushed: boolean }> {
    if (this.simulate) {
      for (const config of this.configs) {
        const paths = this.simLogPaths(config.name);
        for (const f of [paths.out, paths.err]) {
          try {
            if (fs.existsSync(f)) fs.writeFileSync(f, '');
          } catch {
            // Abaikan.
          }
        }
      }
      return { flushed: true };
    }
    await this.requirePm2();
    await this.runPm2(['flush']);
    return { flushed: true };
  }

  async describeApp(name: string): Promise<Pm2AppDetail> {
    if (!APP_NAME_RE.test(name)) throw new Pm2Error('Nama aplikasi tidak valid.', 400);
    const config = this.configs.find((c) => c.name === name) ?? null;
    if (this.simulate) {
      const proc = this.simProcessList().find((p) => p.name === name);
      if (!proc && !config) throw new Pm2Error('Aplikasi tidak ditemukan.', 404);
      if (!proc) return { name, config, process: null };
      const detail: Pm2ProcessDetail = {
        name,
        pmId: null,
        status: proc.status,
        pid: proc.pid,
        cpu: proc.cpu,
        memory: proc.memory,
        restarts: proc.restarts,
        unstableRestarts: 0,
        uptimeMs: proc.uptimeMs,
        script: proc.script,
        cwd: proc.cwd,
        args: proc.args,
        interpreter: proc.interpreter,
        execMode: 'fork',
        watch: config?.watch ?? false,
        maxMemoryRestart: config?.maxMemoryRestart ?? null,
        nodeVersion: process.version,
        outLog: logFileInfo(proc.outLog),
        errLog: logFileInfo(proc.errLog),
      };
      return { name, config, process: detail };
    }
    await this.requirePm2();
    const raw = (await this.listRawReal()).find((p) => p.name === name);
    if (!raw && !config) throw new Pm2Error('Aplikasi tidak ditemukan.', 404);
    if (!raw) return { name, config, process: null };
    const env = (raw.pm2_env ?? {}) as Record<string, unknown>;
    const state = mapRawProcess(raw);
    const detail: Pm2ProcessDetail = {
      name,
      pmId: typeof raw.pm_id === 'number' ? raw.pm_id : null,
      status: state.status,
      pid: state.pid,
      cpu: state.cpu,
      memory: state.memory,
      restarts: state.restarts,
      unstableRestarts: typeof env.unstable_restarts === 'number' ? env.unstable_restarts : 0,
      uptimeMs: state.uptimeMs,
      script: state.script,
      cwd: state.cwd,
      args: state.args,
      interpreter: state.interpreter,
      execMode: typeof env.exec_mode === 'string' ? env.exec_mode : null,
      watch: env.watch === true,
      maxMemoryRestart: typeof env.max_memory_restart === 'string' ? env.max_memory_restart : null,
      nodeVersion: typeof env.node_version === 'string' ? env.node_version : null,
      outLog: logFileInfo(state.outLog),
      errLog: logFileInfo(state.errLog),
    };
    return { name, config, process: detail };
  }

  async save(): Promise<Pm2StartupState> {
    if (this.simulate) {
      const state = this.loadSim();
      state.savedAt = new Date().toISOString();
      this.saveSim(state);
      return this.startupState();
    }
    await this.requirePm2();
    await this.runPm2(['save']);
    return this.startupState();
  }

  async logs(name: string, linesInput: number): Promise<Pm2Logs> {
    if (!APP_NAME_RE.test(name)) throw new Pm2Error('Nama aplikasi tidak valid.', 400);
    const lines = Math.min(MAX_LOGS_LINES, Math.max(10, Number.isFinite(linesInput) ? Math.floor(linesInput) : 200));

    if (this.simulate) {
      const paths = this.simLogPaths(name);
      return {
        name,
        stdout: readTailLines(paths.out, lines),
        stderr: readTailLines(paths.err, lines),
        outPath: paths.out,
        errPath: paths.err,
        lines,
      };
    }

    let outPath: string | null = null;
    let errPath: string | null = null;
    try {
      const v = await this.pm2Version();
      if (v.available) {
        const proc = (await this.listReal()).find((p) => p.name === name);
        outPath = proc?.outLog ?? null;
        errPath = proc?.errLog ?? null;
      }
    } catch {
      // Pakai path default PM2 di bawah.
    }
    if (!outPath) outPath = path.join(this.pm2Home, 'logs', `${name}-out.log`);
    if (!errPath) errPath = path.join(this.pm2Home, 'logs', `${name}-error.log`);
    return {
      name,
      stdout: readTailLines(outPath, lines),
      stderr: readTailLines(errPath, lines),
      outPath,
      errPath,
      lines,
    };
  }
}

export type { Pm2AppInput };
