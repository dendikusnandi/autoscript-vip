import { execFile } from 'node:child_process';
import net from 'node:net';
import { promisify } from 'node:util';
import type { ListeningPort, PortCheckResult, SystemTool, SystemToolsResult } from '../shared/types.js';

const execFileAsync = promisify(execFile);

export async function listListeningPorts(): Promise<ListeningPort[]> {
  const byPort = new Map<number, Set<string>>();
  try {
    const { stdout } = await execFileAsync('ss', ['-ltnH'], { timeout: 5000 });
    for (const line of stdout.split('\n')) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 4) continue;
      const local = cols[3];
      if (!local) continue;
      const idx = local.lastIndexOf(':');
      if (idx === -1) continue;
      const port = Number(local.slice(idx + 1));
      const addr = local.slice(0, idx).replace(/^\[|\]$/g, '');
      if (!Number.isInteger(port) || port <= 0) continue;
      const set = byPort.get(port) ?? new Set<string>();
      set.add(addr);
      byPort.set(port, set);
    }
  } catch {
    // ss tidak tersedia; kembalikan daftar kosong.
  }
  return [...byPort.entries()]
    .map(([port, addrs]) => ({ port, addresses: [...addrs].sort() }))
    .sort((a, b) => a.port - b.port);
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
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (open: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ port, open, latencyMs: open ? Date.now() - started : null });
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, host);
  });
}
