import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FolderInspect, FsEntry, FsListing, FsShortcut, InstallStep, Pm2AppInput } from '../shared/types.js';
import {
  analyzeScriptImports,
  checkNodePackages,
  checkPythonPackages,
  commandAvailable,
  scanPort,
} from './project-analysis.js';
import { expandHome, sanitizeAppName, splitArgs } from './pm2-util.js';

const MAX_ENTRIES = 500;
const SKIP_NAMES = new Set(['node_modules']);

const PREFERRED_SCRIPTS = [
  'index.js',
  'bot.js',
  'app.js',
  'main.js',
  'server.js',
  'start.js',
  'index.ts',
  'bot.ts',
  'app.ts',
  'main.ts',
  'index.py',
  'bot.py',
  'main.py',
  'app.py',
  'run.py',
  'start.sh',
];

export type DirResult = { ok: true; dir: string } | { ok: false; error: string };

export function resolveDir(input: string | undefined, fallback: string): DirResult {
  const raw = typeof input === 'string' && input.trim() ? input.trim() : fallback;
  const target = path.resolve(fallback, expandHome(raw));
  try {
    const stat = fs.statSync(target);
    if (!stat.isDirectory()) return { ok: false, error: `Bukan folder: ${target}` };
    return { ok: true, dir: target };
  } catch {
    return { ok: false, error: `Folder tidak ditemukan: ${target}` };
  }
}

const LINUX_DIRS: { label: string; name: string }[] = [
  { label: 'Root', name: 'root' },
  { label: 'Aplikasi', name: 'opt' },
  { label: 'Layanan', name: 'srv' },
  { label: 'Web', name: 'var/www' },
  { label: 'Pengguna', name: 'home' },
  { label: 'Sementara', name: 'tmp' },
];

function shortcuts(fallback: string): FsShortcut[] {
  const home = process.env.HOME || os.homedir();
  const candidates: FsShortcut[] = [
    { label: 'Beranda', path: home },
    ...LINUX_DIRS.map((dir) => ({ label: `${dir.label} (/${dir.name})`, path: path.join(path.sep, dir.name) })),
    { label: 'Folder kerja', path: fallback },
  ];
  const seen = new Set<string>();
  const out: FsShortcut[] = [];
  for (const item of candidates) {
    let resolved: string;
    try {
      resolved = path.resolve(item.path);
      if (seen.has(resolved)) continue;
      if (!fs.statSync(resolved).isDirectory()) continue;
    } catch {
      continue;
    }
    seen.add(resolved);
    out.push({ label: item.label, path: resolved });
  }
  return out;
}

export function listDirectory(input: string | undefined, fallback: string): FsListing {
  const resolved = resolveDir(input, fallback);
  if (!resolved.ok) throw new Error(resolved.error);
  const dir = resolved.dir;

  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    throw new Error(`Tidak punya akses membaca folder: ${dir}`);
  }

  const dirs: FsEntry[] = [];
  const files: FsEntry[] = [];
  let truncated = false;

  for (const d of dirents) {
    if (d.name.startsWith('.') || SKIP_NAMES.has(d.name)) continue;
    if (dirs.length + files.length >= MAX_ENTRIES) {
      truncated = true;
      break;
    }
    const full = path.join(dir, d.name);
    if (d.isDirectory()) {
      dirs.push({ name: d.name, path: full, type: 'dir' });
    } else if (d.isFile()) {
      let size: number | undefined;
      try {
        size = fs.statSync(full).size;
      } catch {
        size = undefined;
      }
      files.push({ name: d.name, path: full, type: 'file', size });
    }
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name, 'id'));
  files.sort((a, b) => a.name.localeCompare(b.name, 'id'));

  const parent = path.dirname(dir);
  return {
    path: dir,
    parent: parent === dir ? null : parent,
    dirs,
    files,
    shortcuts: shortcuts(fallback),
    truncated,
  };
}

interface PackageJsonShape {
  name?: unknown;
  main?: unknown;
  scripts?: unknown;
  dependencies?: unknown;
  devDependencies?: unknown;
}

function readPackageJson(dir: string): FolderInspect['packageJson'] {
  const file = path.join(dir, 'package.json');
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as PackageJsonShape;
    const scriptsRaw = parsed.scripts && typeof parsed.scripts === 'object' ? (parsed.scripts as Record<string, unknown>) : {};
    const scripts: Record<string, string> = {};
    for (const [k, v] of Object.entries(scriptsRaw)) {
      if (typeof v === 'string') scripts[k] = v;
    }
    const depKeys = (obj: unknown): string[] =>
      obj && typeof obj === 'object' ? Object.keys(obj as Record<string, unknown>).sort() : [];
    return {
      name: typeof parsed.name === 'string' ? parsed.name : null,
      scripts,
      main: typeof parsed.main === 'string' ? parsed.main : null,
      dependencies: depKeys(parsed.dependencies),
      devDependencies: depKeys(parsed.devDependencies),
    };
  } catch {
    return null;
  }
}

function detectPackageManager(dir: string): FolderInspect['packageManager'] {
  const has = (f: string): boolean => fs.existsSync(path.join(dir, f));
  if (has('bun.lockb') || has('bun.lock')) return 'bun';
  if (has('pnpm-lock.yaml')) return 'pnpm';
  if (has('yarn.lock')) return 'yarn';
  if (has('package-lock.json')) return 'npm';
  return null;
}

function scanCandidates(dir: string): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && !d.name.startsWith('.') && /\.(js|cjs|mjs|ts|py|sh)$/.test(d.name))
      .map((d) => d.name);
  } catch {
    return [];
  }
  const preferredIndex = (name: string): number => {
    const idx = PREFERRED_SCRIPTS.indexOf(name);
    return idx === -1 ? PREFERRED_SCRIPTS.length : idx;
  };
  return names.sort((a, b) => preferredIndex(a) - preferredIndex(b) || a.localeCompare(b, 'id')).slice(0, 40);
}

function interpreterForFile(file: string): string {
  if (file.endsWith('.py')) return 'python3';
  if (file.endsWith('.ts')) return 'tsx';
  if (file.endsWith('.sh')) return 'bash';
  return 'node';
}

function existsIn(dir: string, file: string): boolean {
  try {
    return fs.statSync(path.resolve(dir, file)).isFile();
  } catch {
    return false;
  }
}

function parseStartCommand(dir: string, startCmd: string): { script: string; args: string; interpreter: string } | null {
  const tokens = splitArgs(startCmd);
  if (tokens.length === 0) return null;
  const direct = tokens[0] ?? '';
  if (tokens.length === 1 && existsIn(dir, direct)) {
    return { script: direct, args: '', interpreter: interpreterForFile(direct) };
  }
  const runtime = path.basename(direct);
  if (['node', 'bun', 'python3', 'python', 'tsx', 'ts-node', 'nodemon'].includes(runtime)) {
    const scriptIdx = tokens.findIndex((t, i) => i > 0 && !t.startsWith('-'));
    if (scriptIdx !== -1) {
      const file = tokens[scriptIdx] ?? '';
      if (file && existsIn(dir, file)) {
        const interpreter =
          runtime === 'node' || runtime === 'nodemon'
            ? 'node'
            : runtime === 'python'
              ? 'python3'
              : runtime === 'ts-node'
                ? 'tsx'
                : runtime;
        const args = tokens
          .filter((_, i) => i !== 0 && i !== scriptIdx)
          .map((t) => (/\s/.test(t) ? `"${t}"` : t))
          .join(' ');
        return { script: file, args, interpreter };
      }
    }
  }
  return null;
}

export function inspectFolder(input: string | undefined, fallback: string, requestedScript?: string): FolderInspect {
  const resolved = resolveDir(input, fallback);
  if (!resolved.ok) throw new Error(resolved.error);
  const dir = resolved.dir;

  const packageJson = readPackageJson(dir);
  const packageManager = detectPackageManager(dir);
  const hasNodeModules = fs.existsSync(path.join(dir, 'node_modules'));
  const hasRequirements = existsIn(dir, 'requirements.txt');
  const hasPyproject = existsIn(dir, 'pyproject.toml');
  const hasGit = fs.existsSync(path.join(dir, '.git'));
  const candidates = scanCandidates(dir);
  const baseName = sanitizeAppName(path.basename(dir));
  const pm = packageManager ?? 'npm';

  const makeInput = (script: string, args: string, interpreter: string): Pm2AppInput => ({
    name: baseName,
    cwd: dir,
    script,
    args,
    interpreter,
    env: {},
    instances: 1,
    autorestart: true,
    watch: false,
    maxMemoryRestart: '',
    cronRestart: '',
    notes: '',
  });

  const declaredNodeMissing = checkNodePackages(dir, packageJson);
  const pythonCheck = checkPythonPackages(dir, hasRequirements);
  const pythonInterpreter = pythonCheck.env ? `${pythonCheck.env}/bin/python` : 'python3';

  const resolveScriptCandidate = (value: string): string | null => {
    const raw = value.trim();
    if (!raw) return null;
    const target = path.resolve(dir, raw);
    if (!target.startsWith(dir + path.sep)) return null;
    try {
      if (fs.statSync(target).isFile()) return path.relative(dir, target);
    } catch {
      return null;
    }
    return null;
  };
  const relOf = (p: string): string => path.relative(dir, path.resolve(dir, p));

  const buildInputForScript = (relPath: string): Pm2AppInput => {
    let args = '';
    let interpreter = interpreterForFile(relPath);
    if (packageJson) {
      const entries = Object.entries(packageJson.scripts);
      const startEntry = entries.find(([k]) => k === 'start');
      const ordered = startEntry ? [startEntry, ...entries.filter(([k]) => k !== 'start')] : entries;
      for (const [, cmd] of ordered) {
        const parsed = parseStartCommand(dir, cmd);
        if (parsed && relOf(parsed.script) === relPath) {
          interpreter = parsed.interpreter;
          args = parsed.args;
          break;
        }
      }
    }
    if (interpreter === 'python3') interpreter = pythonInterpreter;
    return makeInput(relPath, args, interpreter);
  };

  const requestedResolved = requestedScript ? resolveScriptCandidate(requestedScript) : null;

  let suggested: Pm2AppInput | null = null;
  if (requestedResolved) {
    suggested = buildInputForScript(requestedResolved);
  } else {
    if (packageJson) {
      const startCmd = packageJson.scripts.start;
      if (startCmd) {
        const parsed = parseStartCommand(dir, startCmd);
        if (parsed) {
          const interp = parsed.interpreter === 'python3' ? pythonInterpreter : parsed.interpreter;
          suggested = makeInput(parsed.script, parsed.args, interp);
        } else suggested = makeInput('npm', 'run start', 'none');
      }
      if (!suggested && packageJson.main && existsIn(dir, packageJson.main)) {
        const interp = interpreterForFile(packageJson.main);
        suggested = makeInput(packageJson.main, '', interp === 'python3' ? pythonInterpreter : interp);
      }
    }
    if (!suggested && (hasRequirements || hasPyproject)) {
      const py = candidates.find((c) => c.endsWith('.py'));
      if (py) suggested = makeInput(py, '', pythonInterpreter);
    }
    if (!suggested) {
      const first = candidates[0];
      if (first) {
        const interp = interpreterForFile(first);
        suggested = makeInput(first, '', interp === 'python3' ? pythonInterpreter : interp);
      }
    }
  }

  let analyzedScript: string | null = requestedResolved;
  if (!analyzedScript && suggested && suggested.interpreter !== 'none') {
    analyzedScript = resolveScriptCandidate(suggested.script);
  }
  const portScan = scanPort(dir, packageJson?.scripts ?? {}, analyzedScript ? [analyzedScript] : []);
  const candidateInfo = candidates.map((c) => {
    const input = buildInputForScript(c);
    const recommended = Boolean(
      suggested &&
        suggested.interpreter !== 'none' &&
        relOf(suggested.script) === c &&
        suggested.interpreter === input.interpreter,
    );
    return { path: c, interpreter: input.interpreter, recommended };
  });
  const scriptAnalysis = analyzedScript ? analyzeScriptImports(dir, analyzedScript, pythonCheck.env) : null;
  const imports = scriptAnalysis?.imports ?? [];
  const missingNodeImports = scriptAnalysis?.missingNode ?? [];
  const missingPyImports = scriptAnalysis?.missingPy ?? [];
  const declaredNames = new Set([...(packageJson?.dependencies ?? []), ...(packageJson?.devDependencies ?? [])]);
  const nodeMissing = [...new Set([...declaredNodeMissing, ...missingNodeImports])];
  const pythonMissing = [...new Set([...pythonCheck.missing, ...missingPyImports])];

  const issues: string[] = [];
  const suggestions: { label: string; command: string }[] = [];
  const installSteps: InstallStep[] = [];

  const formatMissing = (names: string[]): string => {
    const shown = names.slice(0, 6).join(', ');
    return names.length > 6 ? `${shown}, dan ${names.length - 6} lainnya` : shown;
  };
  const quoteNames = (names: string[]): string =>
    names.map((name) => (/^[A-Za-z0-9@/._-]+$/.test(name) ? name : `'${name.replace(/'/g, '')}'`)).join(' ');

  if (packageJson) {
    if (nodeMissing.length > 0) {
      issues.push(
        `Paket Node.js belum terpasang (node_modules belum lengkap): ${formatMissing(nodeMissing)}. Pasang otomatis lewat tombol "Pasang Paket".`,
      );
    } else if (!hasNodeModules) {
      issues.push(`Dependensi Node.js belum terpasang (node_modules belum ada). Jalankan "${pm} install".`);
    }
    if (packageManager) {
      suggestions.push({ label: `Pasang dependensi (${pm})`, command: `${pm} install` });
    } else {
      suggestions.push({ label: 'Pasang dependensi (npm)', command: 'npm install' });
    }
    if (packageJson.scripts.start) {
      const directSelected =
        analyzedScript && suggested && suggested.interpreter !== 'none' && relOf(suggested.script) === analyzedScript
          ? [suggested.interpreter, suggested.script, suggested.args].filter(Boolean).join(' ')
          : null;
      suggestions.push(
        directSelected
          ? { label: 'Tes jalankan (file terpilih)', command: directSelected }
          : { label: 'Tes jalankan', command: `${pm} run start` },
      );
    }
  } else if (nodeMissing.length > 0) {
    issues.push(
      `Paket yang dibutuhkan ${analyzedScript ?? 'file skrip'} belum terpasang: ${formatMissing(nodeMissing)}. Pasang otomatis lewat tombol "Pasang Paket".`,
    );
  }

  if (nodeMissing.length > 0) {
    let chosen: 'npm' | 'pnpm' | 'yarn' | 'bun' = pm;
    if (!commandAvailable(chosen, dir)) {
      if (pm !== 'npm') issues.push(`Package manager ${pm} belum terpasang; paket akan dipasang memakai npm.`);
      chosen = 'npm';
    }
    const undeclared = missingNodeImports.filter((name) => !declaredNames.has(name));
    let command: string;
    if (chosen === 'npm') {
      command =
        undeclared.length > 0
          ? `npm install --no-audit --no-fund ${quoteNames(undeclared)}`
          : 'npm install --no-audit --no-fund';
    } else {
      const base = `${chosen} install`;
      const add = undeclared.length > 0 ? `${chosen} add ${quoteNames(undeclared)}` : '';
      command = declaredNodeMissing.length > 0 && add ? `${base} && ${add}` : add || base;
    }
    installSteps.push({
      ecosystem: 'node',
      label: `Pasang ${nodeMissing.length} paket Node.js (${chosen})`,
      command,
    });
  }

  if (hasRequirements || pythonMissing.length > 0) {
    if (pythonMissing.length > 0) {
      if (!pythonCheck.pipOk) {
        issues.push('python3/pip belum terpasang. Pasang lewat kartu "Paket & Tools" di halaman PM2.');
      }
      if (!pythonCheck.env) {
        issues.push(
          `Paket Python belum terpasang: ${formatMissing(pythonMissing)}. Virtualenv (.venv) akan dibuat otomatis saat memasang paket.`,
        );
      } else {
        issues.push(
          `Paket Python belum terpasang di ${pythonCheck.env}: ${formatMissing(pythonMissing)}. Pasang otomatis lewat tombol "Pasang Paket".`,
        );
      }
      const extraPy = missingPyImports.filter((name) => !pythonCheck.missing.includes(name));
      const installArgs = [
        ...(pythonCheck.missing.length > 0 ? ['-r requirements.txt'] : []),
        ...(extraPy.length > 0 ? [quoteNames(extraPy)] : []),
      ].join(' ');
      const envRel = pythonCheck.env ?? '.venv';
      installSteps.push({
        ecosystem: 'python',
        label: pythonCheck.env
          ? `Pasang ${pythonMissing.length} paket Python`
          : `Buat virtualenv & pasang ${pythonMissing.length} paket Python`,
        command: pythonCheck.env
          ? `${envRel}/bin/python -m pip install ${installArgs}`
          : `python3 -m venv .venv && .venv/bin/python -m pip install ${installArgs}`,
      });
    }
    if (hasRequirements) {
      suggestions.push({ label: 'Pasang dependensi Python', command: 'python3 -m pip install -r requirements.txt' });
    }
  }

  if (hasGit) {
    suggestions.push({ label: 'Tarik update (git pull)', command: 'git pull' });
  }

  if (!packageJson && !hasRequirements && !hasPyproject && candidates.length === 0) {
    issues.push('Folder ini belum berisi package.json, requirements.txt, atau file skrip (.js/.py/.sh). Clone atau unggah kode bot dulu lewat Terminal.');
    suggestions.push({ label: 'Clone repositori', command: 'git clone <url-repo> .' });
  }

  if (packageJson && !packageJson.scripts.start && !packageJson.main && candidates.length === 0) {
    issues.push('package.json tidak memiliki scripts.start atau main, dan tidak ada file skrip entry yang terdeteksi.');
  }

  let runtimeTool: string | null = null;
  let runtimeAvailable = true;
  if (suggested) {
    const interp = suggested.interpreter;
    runtimeTool = interp === 'none' ? path.basename(suggested.script.trim().split(/\s+/)[0] ?? '') : interp;
    if (runtimeTool) {
      if (interp === 'tsx') {
        runtimeAvailable =
          commandAvailable('tsx', dir) || commandAvailable('node_modules/.bin/tsx', dir);
      } else if (interp.includes('/')) {
        runtimeAvailable = commandAvailable(interp, dir);
      } else {
        runtimeAvailable = commandAvailable(runtimeTool, dir);
      }
      if (!runtimeAvailable) {
        const hints: Record<string, string> = {
          bun: ' Pasang lewat tombol "Pasang Bun" di kartu Paket & Tools.',
          tsx: ' Pasang dengan "npm install -D tsx" atau pilih interpreter Node.js.',
          python3: ' Pasang lewat kartu Paket & Tools.',
        };
        issues.push(
          `Runtime "${runtimeTool}" belum terpasang di server.${hints[runtimeTool] ?? ' Pasang lewat kartu Paket & Tools di halaman PM2.'}`,
        );
      }
    }
  }

  const readyForRun = Boolean(suggested) && runtimeAvailable && installSteps.length === 0;

  return {
    path: dir,
    packageJson,
    packageManager,
    hasNodeModules,
    hasRequirements,
    hasPyproject,
    hasGit,
    candidates,
    candidateInfo,
    suggested,
    issues,
    suggestions,
    detectedPort: portScan.detectedPort,
    portReferenced: portScan.portReferenced,
    missingNodePackages: nodeMissing,
    missingPythonPackages: pythonMissing,
    pythonEnv: pythonCheck.env,
    runtimeTool,
    runtimeAvailable,
    installSteps,
    readyForRun,
    analyzedScript,
    imports,
  };
}
