import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import { promisify } from 'node:util';
import type { ListeningPort, PortCheckResult, PortProcess, SystemTool, SystemToolsResult } from '../shared/types.js';

const execFileAsync = promisify(execFile);

interface RawPortProcess {
  pid: number;
  name: string;
}

interface ParsedSsLine {
  port: number;
  address: string;
  processes: RawPortProcess[];
}

function parseSsLine(line: string): ParsedSsLine | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const cols = trimmed.split(/\s+/);
  const local = cols[3];
  if (!local) return null;
  const idx = local.lastIndexOf(':');
  if (idx === -1) return null;
  const port = Number(local.slice(idx + 1));
  const address = local.slice(0, idx).replace(/^\[|\]$/g, '');
  if (!Number.isInteger(port) || port <= 0) return null;
  const processes: RawPortProcess[] = [];
  const re = /"([^"]+)",pid=(\d+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(trimmed)) !== null) {
    const pid = Number(match[2]);
    if (Number.isInteger(pid) && pid > 0) processes.push({ pid, name: match[1] ?? '' });
  }
  return { port, address, processes };
}

async function resolveProcesses(raw: RawPortProcess[]): Promise<PortProcess[]> {
  const unique = new Map<number, RawPortProcess>();
  for (const item of raw) {
    if (!unique.has(item.pid)) unique.set(item.pid, item);
  }
  const resolved = await Promise.all(
    [...unique.values()].map(async (item): Promise<PortProcess> => {
      let cwd: string | null = null;
      try {
        cwd = await fs.readlink(`/proc/${item.pid}/cwd`);
      } catch {
        cwd = null;
      }
      return { pid: item.pid, name: item.name, cwd };
    }),
  );
  return resolved.sort((a, b) => a.pid - b.pid);
}

export async function listListeningPorts(): Promise<ListeningPort[]> {
  let stdout = '';
  let withProcesses = true;
  try {
    ({ stdout } = await execFileAsync('ss', ['-ltnpH'], { timeout: 5000 }));
  } catch {
    withProcesses = false;
    try {
      ({ stdout } = await execFileAsync('ss', ['-ltnH'], { timeout: 5000 }));
    } catch {
      // ss tidak tersedia; kembalikan daftar kosong.
      return [];
    }
  }
  const byPort = new Map<number, { addresses: Set<string>; raw: RawPortProcess[] }>();
  for (const line of stdout.split('\n')) {
    const parsed = parseSsLine(line);
    if (!parsed) continue;
    const bucket = byPort.get(parsed.port) ?? { addresses: new Set<string>(), raw: [] };
    bucket.addresses.add(parsed.address);
    bucket.raw.push(...parsed.processes);
    byPort.set(parsed.port, bucket);
  }
  const entries = [...byPort.entries()];
  const resolved = await Promise.all(
    entries.map(async ([port, bucket]) => ({
      port,
      addresses: [...bucket.addresses].sort(),
      processes: withProcesses ? await resolveProcesses(bucket.raw) : [],
    })),
  );
  return resolved.sort((a, b) => a.port - b.port);
}

async function processesForPort(port: number): Promise<PortProcess[]> {
  try {
    const { stdout } = await execFileAsync('ss', ['-ltnpH', `sport = :${port}`], { timeout: 3000 });
    const raw: RawPortProcess[] = [];
    for (const line of stdout.split('\n')) {
      const parsed = parseSsLine(line);
      if (!parsed || parsed.port !== port) continue;
      raw.push(...parsed.processes);
    }
    return await resolveProcesses(raw);
  } catch {
    return [];
  }
}

interface ToolSpec {
  key: string;
  label: string;
  purpose: string;
  bin: string;
  args: string[];
  installable: boolean;
  installCommand?: string;
}

const APT_PYTHON = 'apt-get update && apt-get install -y python3 python3-pip python3-venv';

const TOOL_SPECS: ToolSpec[] = [
  {
    key: 'node',
    label: 'Node.js',
    purpose: 'Menjalankan bot dan aplikasi JavaScript (dipakai panel Deristaku).',
    bin: 'node',
    args: ['-v'],
    installable: false,
  },
  {
    key: 'npm',
    label: 'npm',
    purpose: 'Memasang paket Node.js (npm install, npm install -g).',
    bin: 'npm',
    args: ['-v'],
    installable: false,
  },
  {
    key: 'pm2',
    label: 'PM2',
    purpose: 'Menjalankan bot di latar belakang, restart otomatis, dan hidup lagi setelah reboot.',
    bin: 'pm2',
    args: ['-v'],
    installable: true,
    installCommand: 'npm install -g pm2',
  },
  {
    key: 'git',
    label: 'Git',
    purpose: 'Clone dan update kode bot dari repositori.',
    bin: 'git',
    args: ['--version'],
    installable: true,
    installCommand: 'apt-get update && apt-get install -y git',
  },
  {
    key: 'python3',
    label: 'Python 3',
    purpose: 'Menjalankan bot atau skrip Python.',
    bin: 'python3',
    args: ['--version'],
    installable: true,
    installCommand: APT_PYTHON,
  },
  {
    key: 'pip3',
    label: 'pip3',
    purpose: 'Memasang paket Python (pip install -r requirements.txt).',
    bin: 'python3',
    args: ['-m', 'pip', '--version'],
    installable: true,
    installCommand: APT_PYTHON,
  },
  {
    key: 'bun',
    label: 'Bun',
    purpose: 'Runtime JavaScript super cepat (opsional).',
    bin: 'bun',
    args: ['--version'],
    installable: true,
    installCommand: 'curl -fsSL https://bun.sh/install | bash',
  },
  {
    key: 'nginx',
    label: 'nginx',
    purpose: 'Reverse proxy subdomain ke port bot (dipakai panel Deristaku).',
    bin: 'nginx',
    args: ['-v'],
    installable: true,
    installCommand: 'apt-get update && apt-get install -y nginx',
  },
  {
    key: 'curl',
    label: 'curl',
    purpose: 'Mengunduh file dan menjalankan installer.',
    bin: 'curl',
    args: ['--version'],
    installable: true,
    installCommand: 'apt-get update && apt-get install -y curl',
  },
  {
    key: 'apt-get',
    label: 'apt-get',
    purpose: 'Manajer paket sistem Ubuntu/Debian.',
    bin: 'apt-get',
    args: ['--version'],
    installable: false,
  },
  {
    key: 'systemctl',
    label: 'systemd',
    purpose: 'Auto-start layanan saat VPS reboot.',
    bin: 'systemctl',
    args: ['--version'],
    installable: false,
  },
];

function firstLine(text: string): string | null {
  const line = text.split('\n').map((l) => l.trim()).find(Boolean);
  if (!line) return null;
  return line.length > 70 ? `${line.slice(0, 70)}…` : line;
}

async function probe(bin: string, args: string[]): Promise<{ installed: boolean; version: string | null }> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, { timeout: 4000, maxBuffer: 1024 * 1024 });
    const text = `${stdout}\n${stderr}`.trim();
    return { installed: true, version: firstLine(text) };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
    if (e.code === 'ENOENT') return { installed: false, version: null };
    const text = `${e.stdout ?? ''}\n${e.stderr ?? ''}`.trim();
    if (text) return { installed: true, version: firstLine(text) };
    return { installed: false, version: null };
  }
}

export async function checkSystemTools(simulate: boolean): Promise<SystemToolsResult> {
  const tools: SystemTool[] = await Promise.all(
    TOOL_SPECS.map(async (spec) => {
      const { installed, version } = await probe(spec.bin, spec.args);
      return {
        key: spec.key,
        label: spec.label,
        purpose: spec.purpose,
        installed,
        version,
        installable: spec.installable && !installed,
        installHint: spec.installCommand ?? '',
      };
    }),
  );
  return { simulate, tools };
}

export function installCommandForTool(key: string): string | null {
  const spec = TOOL_SPECS.find((t) => t.key === key);
  if (!spec || !spec.installable || !spec.installCommand) return null;
  return spec.installCommand;
}

export async function checkPort(port: number, host = '127.0.0.1', timeoutMs = 700): Promise<PortCheckResult> {
  const started = Date.now();
  const open = await new Promise<boolean>((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (result: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, host);
  });
  return {
    port,
    open,
    latencyMs: open ? Date.now() - started : null,
    processes: open ? await processesForPort(port) : [],
  };
}

async function iptables(args: string[], timeout = 4000): Promise<{ ok: boolean; stdout: string }> {
  try {
    const { stdout } = await execFileAsync('iptables', args, { timeout });
    return { ok: true, stdout };
  } catch {
    return { ok: false, stdout: '' };
  }
}

/**
 * Buka port aplikasi (TCP + UDP) di firewall iptables agar bisa diakses dari luar
 * walaupun policy INPUT ketat atau ada DNAT UDP Custom. Best-effort dan hanya
 * berjalan saat panel dijalankan sebagai root di Linux.
 */
export async function ensurePortOpen(port: number): Promise<boolean> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  if (process.platform !== 'linux' || process.getuid?.() !== 0) return false;
  const dport = String(port);
  let changed = false;
  let open = true;
  for (const proto of ['tcp', 'udp']) {
    const check = await iptables(['-C', 'INPUT', '-p', proto, '--dport', dport, '-j', 'ACCEPT']);
    if (!check.ok) {
      const add = await iptables(['-I', 'INPUT', '1', '-p', proto, '--dport', dport, '-j', 'ACCEPT']);
      if (add.ok) changed = true;
      else open = false;
    }
  }
  const natList = await iptables(['-t', 'nat', '-S', 'PREROUTING']);
  if (natList.ok && /--dport 1:65535 -j DNAT --to-destination :\d+/.test(natList.stdout)) {
    let iface = '';
    try {
      const { stdout } = await execFileAsync('ip', ['-4', 'route', 'ls', 'default'], { timeout: 3000 });
      const first = stdout.trim().split(/\s+/);
      iface = first[first.indexOf('dev') + 1] ?? first[4] ?? '';
    } catch {
      iface = '';
    }
    if (iface) {
      const natCheck = await iptables(['-t', 'nat', '-C', 'PREROUTING', '-i', iface, '-p', 'udp', '--dport', dport, '-j', 'RETURN']);
      if (!natCheck.ok) {
        const natAdd = await iptables(['-t', 'nat', '-I', 'PREROUTING', '1', '-i', iface, '-p', 'udp', '--dport', dport, '-j', 'RETURN']);
        if (natAdd.ok) changed = true;
      }
    }
  }
  if (changed) {
    try {
      await execFileAsync('netfilter-persistent', ['save'], { timeout: 8000 });
    } catch {
      try {
        const { stdout } = await execFileAsync('iptables-save', [], { timeout: 5000 });
        await fs.writeFile('/etc/iptables/rules.v4', stdout);
      } catch {
        // persistensi gagal; aturan tetap aktif sampai reboot
      }
    }
  }
  return open;
}
