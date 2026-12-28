import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { DetectedPort, ScriptImport } from '../shared/types.js';

const ENV_FILES = ['.env', '.env.local', '.env.production', '.env.example', '.env.sample'];
const SOURCE_EXT_RE = /\.(?:js|cjs|mjs|ts|mts|cts|jsx|tsx|py)$/i;
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'venv',
  '.venv',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '__pycache__',
  '.cache',
  'vendor',
  'logs',
  'tmp',
]);
const MAX_SCAN_FILES = 80;
const MAX_SCAN_BYTES = 300 * 1024;
const PORT_REF_RE =
  /process\.env\.(?:PORT|[A-Z][A-Z0-9_]*_PORT)\b|os\.(?:environ\.get|getenv)\(\s*['"](?:PORT|[A-Z][A-Z0-9_]*_PORT)['"]/;

function validPort(raw: string | number): number | null {
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) return null;
  return value;
}

function isPortKey(key: string | undefined): boolean {
  if (!key) return false;
  const upper = key.toUpperCase();
  return upper === 'PORT' || upper.endsWith('_PORT');
}

function parseEnvPort(dir: string): { detected: DetectedPort | null; referenced: string | null } {
  let referenced: string | null = null;
  for (const file of ENV_FILES) {
    let text: string;
    try {
      text = fs.readFileSync(path.join(dir, file), 'utf8');
    } catch {
      continue;
    }
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!match || !isPortKey(match[1])) continue;
      let value = (match[2] ?? '').trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      const port = validPort(value);
      if (port) return { detected: { port, source: file }, referenced: file };
      if (!referenced) referenced = file;
    }
  }
  return { detected: null, referenced };
}

function parseScriptsPort(scripts: Record<string, string>, preferFiles: string[] = []): DetectedPort | null {
  const prefer = preferFiles.map((f) => f.replace(/^\.\//, '')).filter(Boolean);
  const ordered = Object.entries(scripts).sort(([, a], [, b]) => {
    const sa = prefer.some((f) => a.includes(f)) ? 0 : 1;
    const sb = prefer.some((f) => b.includes(f)) ? 0 : 1;
    return sa - sb;
  });
  for (const [name, command] of ordered) {
    const match = /(?:--port|-p)[\s=]+(\d{2,5})\b/.exec(command) ?? /\bPORT=(\d{2,5})\b/.exec(command);
    if (!match) continue;
    const port = validPort(match[1] ?? '');
    if (port) return { port, source: `package.json (scripts.${name})` };
  }
  return null;
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string, depth: number): void => {
    if (out.length >= MAX_SCAN_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => Number(a.isDirectory()) - Number(b.isDirectory()) || a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= MAX_SCAN_FILES) return;
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (depth < 2) walk(full, depth + 1);
      } else if (entry.isFile() && SOURCE_EXT_RE.test(entry.name) && !entry.name.endsWith('.d.ts')) {
        out.push(full);
      }
    }
  };
  walk(dir, 0);
  return out;
}

function isPortVarName(name: string | undefined): boolean {
  if (!name) return false;
  if (name.toLowerCase() === 'port') return true;
  if (/_port$/i.test(name)) return true;
  return /[a-z0-9_]Port$/.test(name);
}

interface PortCandidate {
  port: number;
  score: number;
}

function firstPort(text: string, pattern: RegExp, group = 1, minPort = 1): number | null {
  for (const match of text.matchAll(pattern)) {
    const port = validPort(match[group] ?? '');
    if (port && port >= minPort) return port;
  }
  return null;
}

/** Nilai yang diberikan ke variabel `port`/`PORT`/`serverPort`, langsung atau default env. */
function assignedPortFor(text: string, name: string): number | null {
  const id = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `\\b(?:const|let|var)?\\s*${id}\\s*(?::\\s*[^=\\n;]+)?=\\s*` +
      `(?:process\\.env(?:\\.\\w+|\\[[^\\]]+\\])\\s*(?:\\|\\||\\?\\?)\\s*|os\\.(?:environ\\.get|getenv)\\([^)]*\\)\\s*(?:or\\s*)?)?` +
      `['"]?(\\d{2,5})['"]?`,
    'g',
  );
  return firstPort(text, pattern);
}

function portCandidate(text: string): PortCandidate | null {
  // 1. Port literal pada pemanggilan listen (port yang benar-benar dipakai app.listen(3005)).
  const listenLiteral =
    firstPort(text, /\blisten\s*\(\s*(\d{2,5})\s*(?:,|\))/g) ??
    firstPort(text, /\blisten\s*\(\s*\{[^}]{0,200}?\bport\s*:\s*(\d{2,5})\b/gi) ??
    firstPort(
      text,
      /\blisten\s*\(\s*(?:process\.env\.\w+|os\.(?:environ\.get|getenv)\([^)]*\))\s*(?:\|\||\?\?)\s*['"]?(\d{2,5})['"]?/g,
    );
  if (listenLiteral) return { port: listenLiteral, score: 1 };

  // 2. listen(port) -> resolve nilai variabel port (termasuk const port = 3002 / PORT || 3002).
  for (const match of text.matchAll(/\blisten\s*\(\s*([A-Za-z_$][\w$]*)\s*(?:,|\))/g)) {
    const name = match[1] ?? '';
    if (!isPortVarName(name)) continue;
    const port = assignedPortFor(text, name);
    if (port) return { port, score: 2 };
  }

  // 3. Default env: process.env.PORT || 3000 / process.env.X_PORT ?? 3000.
  for (const match of text.matchAll(/process\.env\.([A-Za-z_][A-Za-z0-9_]*)\s*(?:\|\||\?\?)\s*['"]?(\d{2,5})['"]?/g)) {
    if (!isPortKey(match[1])) continue;
    const port = validPort(match[2] ?? '');
    if (port) return { port, score: 3 };
  }
  for (const match of text.matchAll(
    /os\.(?:environ\.get|getenv)\(\s*['"]([A-Za-z][A-Za-z0-9_]*)['"]\s*(?:,\s*['"]?(\d{2,5})['"]?)?/g,
  )) {
    if (!isPortKey(match[1]) || !match[2]) continue;
    const port = validPort(match[2]);
    if (port) return { port, score: 3 };
  }

  // 4. Python: app.run(port=8000), uvicorn.run(..., port=8000), app.set('port', 3000).
  const pyOrSetPort =
    firstPort(text, /\bport\s*=\s*(\d{2,5})\b/g) ??
    firstPort(text, /\.set\(\s*['"]port['"]\s*,\s*(\d{2,5})\b/g);
  if (pyOrSetPort) return { port: pyOrSetPort, score: 4 };

  // 5. Deklarasi variabel/objek port: const port = 3002, PORT=3002, { port: 3000 }.
  for (const match of text.matchAll(
    /\b([A-Za-z_$][\w$]*)\s*(?::\s*[^=\n;]+)?=\s*(?:process\.env\.\w+\s*(?:\|\||\?\?)\s*|os\.(?:environ\.get|getenv)\([^)]*\)\s*(?:or\s*)?)?['"]?(\d{2,5})['"]?/g,
  )) {
    if (!isPortVarName(match[1])) continue;
    const port = validPort(match[2] ?? '');
    if (port) return { port, score: 5 };
  }
  const objectPort =
    firstPort(text, /\b(?:port|PORT)\s*:\s*(\d{2,5})\b/g) ??
    firstPort(text, /\b(?:const|let|var)?\s*(PORT|[A-Z][A-Z0-9_]*_PORT)\s*=\s*(\d{2,5})\b/g, 2);
  if (objectPort) return { port: objectPort, score: 5 };

  // 6. URL lokal: http://localhost:3000 / 127.0.0.1:3000 (terakhir, hanya port >= 1024).
  const urlPort = firstPort(text, /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})\b/g, 1, 1024);
  if (urlPort) return { port: urlPort, score: 6 };
  return null;
}

export function scanPort(
  dir: string,
  scripts: Record<string, string>,
  preferFiles: string[] = [],
): { detectedPort: DetectedPort | null; portReferenced: string | null } {
  const envResult = parseEnvPort(dir);
  let detected: DetectedPort | null = null;
  let detectedScore = 99;
  let referenced = envResult.referenced;
  const scriptResult = parseScriptsPort(scripts, preferFiles);
  const preferred = new Set(preferFiles.map((f) => path.normalize(f)));
  const files = collectSourceFiles(dir);
  if (preferred.size > 0) {
    files.sort((a, b) => {
      const pa = preferred.has(path.normalize(path.relative(dir, a))) ? 0 : 1;
      const pb = preferred.has(path.normalize(path.relative(dir, b))) ? 0 : 1;
      return pa - pb;
    });
  }
  let best: { port: number; source: string; score: number } | null = null;
  let codeUsesEnv = false;
  for (const file of files) {
    let text: string;
    try {
      if (fs.statSync(file).size > MAX_SCAN_BYTES) continue;
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const rel = path.relative(dir, file) || path.basename(file);
    const usesEnv = PORT_REF_RE.test(text);
    if (usesEnv) codeUsesEnv = true;
    if (!detected) {
      const candidate = portCandidate(text);
      if (candidate) {
        if (preferred.has(path.normalize(rel))) {
          detected = { port: candidate.port, source: rel };
          detectedScore = candidate.score;
        } else if (!best || candidate.score < best.score) {
          best = { port: candidate.port, source: rel, score: candidate.score };
        }
      }
    }
    if (!referenced && usesEnv) referenced = rel;
    if (detected && referenced) break;
  }
  if (!detected && best) {
    detected = { port: best.port, source: best.source };
    detectedScore = best.score;
  }
  if (!detected && scriptResult) {
    detected = scriptResult;
    detectedScore = 3;
  }
  // .env PORT dipakai bila kode memang membaca env; port literal di kode (mis. app.listen(3005))
  // lebih akurat daripada .env yang tidak dibaca kode.
  if (envResult.detected) {
    const codeOverridesEnv = detected !== null && detectedScore <= 2 && !codeUsesEnv;
    if (!codeOverridesEnv) detected = envResult.detected;
  }
  if (detected && !referenced) referenced = detected.source;
  return { detectedPort: detected, portReferenced: referenced };
}

export function checkNodePackages(
  dir: string,
  packageJson: { dependencies: string[]; devDependencies: string[] } | null,
): string[] {
  if (!packageJson) return [];
  const names = [...new Set([...packageJson.dependencies, ...packageJson.devDependencies])];
  const searchDirs: string[] = [];
  let current = path.resolve(dir);
  for (let i = 0; i < 6; i++) {
    searchDirs.push(path.join(current, 'node_modules'));
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const missing: string[] = [];
  for (const name of names) {
    const found = searchDirs.some((nm) => fs.existsSync(path.join(nm, name, 'package.json')));
    if (!found) missing.push(name);
  }
  return missing;
}

function normalizePyName(name: string): string {
  return name.trim().toLowerCase().replace(/[-_.]+/g, '-');
}

function parseRequirements(dir: string): string[] {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, 'requirements.txt'), 'utf8');
  } catch {
    return [];
  }
  const names: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.replace(/#.*$/, '').trim();
    if (!line || line.startsWith('-')) continue;
    if (line.includes('://') && !line.includes(' @ ')) continue;
    line = line.replace(/\[[^\]]*\]/g, '');
    const match = /^([A-Za-z][A-Za-z0-9._-]*)/.exec(line);
    if (!match) continue;
    const norm = normalizePyName(match[1] ?? '');
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      names.push(norm);
    }
  }
  return names;
}

function distNames(entries: string[]): Set<string> {
  const names = new Set<string>();
  for (const entry of entries) {
    if (!entry.endsWith('.dist-info') && !entry.endsWith('.egg-info')) continue;
    const base = entry.slice(0, entry.lastIndexOf('.'));
    if (!base) continue;
    const nameParts: string[] = [];
    for (const part of base.split('-')) {
      if (/^\d/.test(part)) break;
      nameParts.push(part);
    }
    names.add(normalizePyName(nameParts.length > 0 ? nameParts.join('-') : base));
  }
  return names;
}

function findPythonEnv(dir: string): string | null {
  for (const name of ['.venv', 'venv']) {
    const root = path.join(dir, name);
    for (const bin of ['bin/python', 'bin/python3', 'Scripts/python.exe']) {
      try {
        if (fs.statSync(path.join(root, bin)).isFile()) return name;
      } catch {
        // Coba kandidat berikutnya.
      }
    }
  }
  return null;
}

function venvDistNames(venvRoot: string): Set<string> {
  const entries: string[] = [];
  const collect = (siteDir: string): void => {
    try {
      entries.push(...fs.readdirSync(siteDir));
    } catch {
      // site-packages belum ada.
    }
  };
  const libDir = path.join(venvRoot, 'lib');
  try {
    for (const d of fs.readdirSync(libDir, { withFileTypes: true })) {
      if (d.isDirectory() && d.name.startsWith('python')) collect(path.join(libDir, d.name, 'site-packages'));
    }
  } catch {
    // Tidak ada folder lib.
  }
  collect(path.join(venvRoot, 'lib64'));
  collect(path.join(venvRoot, 'Lib', 'site-packages'));
  return distNames(entries);
}

function globalPipNames(): { ok: boolean; names: Set<string> } {
  try {
    const out = execFileSync(
      'python3',
      ['-m', 'pip', 'list', '--format=freeze', '--disable-pip-version-check'],
      { timeout: 6000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const names = new Set<string>();
    for (const line of out.split(/\r?\n/)) {
      const idx = line.indexOf('==');
      if (idx > 0) names.add(normalizePyName(line.slice(0, idx)));
    }
    return { ok: true, names };
  } catch {
    return { ok: false, names: new Set() };
  }
}

export function checkPythonPackages(
  dir: string,
  hasRequirements: boolean,
): { env: string | null; missing: string[]; pipOk: boolean } {
  const env = findPythonEnv(dir);
  const requirements = hasRequirements ? parseRequirements(dir) : [];
  if (requirements.length === 0) return { env, missing: [], pipOk: true };
  let names: Set<string>;
  let pipOk = true;
  if (env) {
    names = venvDistNames(path.join(dir, env));
  } else {
    const globalPip = globalPipNames();
    names = globalPip.names;
    pipOk = globalPip.ok;
  }
  const missing = requirements.filter((name) => !names.has(name));
  return { env, missing, pipOk };
}

export function commandAvailable(bin: string, cwd?: string): boolean {
  const checkFile = (file: string): boolean => {
    try {
      if (!fs.statSync(file).isFile()) return false;
      fs.accessSync(file, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  if (bin.includes('/')) {
    return checkFile(path.isAbsolute(bin) ? bin : path.resolve(cwd ?? process.cwd(), bin));
  }
  const home = process.env.HOME || os.homedir() || '/root';
  const base = process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
  const dirs = [
    ...new Set([
      ...base.split(':'),
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
      path.join(home, '.local/bin'),
      path.join(home, '.bun/bin'),
      '/root/.local/bin',
      '/root/.bun/bin',
    ]),
  ];
  return dirs.some((dir) => dir.length > 0 && checkFile(path.join(dir, bin)));
}

const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);

function normalizeNodePackage(spec: string): string | null {
  const raw = spec.trim();
  if (!raw) return null;
  if (raw.startsWith('.') || raw.startsWith('/') || raw.startsWith('~') || raw.startsWith('#')) return null;
  if (NODE_BUILTINS.has(raw)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  const parts = raw.split('/');
  if (raw.startsWith('@')) {
    if (parts.length < 2 || !parts[1]) return null;
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] ?? null;
}

export function scanNodeImports(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (spec: string | undefined): void => {
    if (!spec) return;
    const name = normalizeNodePackage(spec);
    if (name && !seen.has(name)) {
      seen.add(name);
      found.push(name);
    }
  };
  for (const match of text.matchAll(/\brequire\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g)) add(match[1]);
  const runtimeText = text
    .replace(/\b(?:import|export)\s+type\s+[^;]*?from\s+['"][^'"]+['"]\s*;?/g, '')
    .replace(/\btype\s+[A-Za-z_$][\w$]*\s*=\s*import\s*\(\s*['"][^'"]+['"]\s*\)/g, '');
  for (const match of runtimeText.matchAll(
    /\b(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]([^'"\n]+)['"]/g,
  )) {
    add(match[1]);
  }
  for (const match of runtimeText.matchAll(/\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g)) add(match[1]);
  for (const match of runtimeText.matchAll(/\bfrom\s+['"]([^'"\n]+)['"]/g)) add(match[1]);
  return found;
}

export function scanPythonImports(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string | undefined): void => {
    if (!raw) return;
    const name = raw.trim().split('.')[0] ?? '';
    if (!name || name === '__future__') return;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return;
    if (!seen.has(name)) {
      seen.add(name);
      found.push(name);
    }
  };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const fromMatch = /^from\s+([A-Za-z_.][A-Za-z0-9_.]*)\s+import\b/.exec(line);
    if (fromMatch) {
      if (!(fromMatch[1] ?? '').startsWith('.')) add(fromMatch[1]);
      continue;
    }
    const importMatch = /^import\s+(.+)$/.exec(line);
    if (importMatch) {
      for (const part of (importMatch[1] ?? '').split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0] ?? '';
        if (name && !name.startsWith('.')) add(name);
      }
    }
  }
  return found;
}

const PY_MODULE_PACKAGES: Record<string, string> = {
  PIL: 'pillow',
  cv2: 'opencv-python',
  dotenv: 'python-dotenv',
  telegram: 'python-telegram-bot',
  telebot: 'pytelegrambotapi',
  yaml: 'pyyaml',
  bs4: 'beautifulsoup4',
  sklearn: 'scikit-learn',
  Crypto: 'pycryptodome',
  jwt: 'pyjwt',
  dateutil: 'python-dateutil',
  discord: 'discord.py',
  OpenSSL: 'pyopenssl',
  serial: 'pyserial',
  magic: 'python-magic',
  MySQLdb: 'mysqlclient',
  psycopg2: 'psycopg2-binary',
};

const PY_IMPORT_CHECK = [
  'import importlib.util, json, sys',
  'stdlib = set(getattr(sys, "stdlib_module_names", ())) | set(sys.builtin_module_names)',
  'external, missing = [], []',
  'for m in sys.argv[1:]:',
  '    if m in stdlib:',
  '        continue',
  '    external.append(m)',
  '    try:',
  '        ok = importlib.util.find_spec(m) is not None',
  '    except Exception:',
  '        ok = False',
  '    if not ok:',
  '        missing.append(m)',
  'print(json.dumps({"external": external, "missing": missing}))',
].join('\n');

function pythonImportState(
  dir: string,
  env: string | null,
  modules: string[],
): { external: string[]; missing: string[] } {
  if (modules.length === 0) return { external: [], missing: [] };
  const bin = env ? path.join(dir, env, 'bin', 'python') : 'python3';
  try {
    const out = execFileSync(bin, ['-c', PY_IMPORT_CHECK, ...modules], {
      cwd: dir,
      timeout: 10000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const lastLine = out.trim().split(/\r?\n/).pop() ?? '{}';
    const parsed = JSON.parse(lastLine) as { external?: unknown; missing?: unknown };
    const external = Array.isArray(parsed.external)
      ? parsed.external.filter((x): x is string => typeof x === 'string')
      : modules;
    const missing = Array.isArray(parsed.missing)
      ? parsed.missing.filter((x): x is string => typeof x === 'string')
      : [];
    return { external, missing };
  } catch {
    return { external: modules, missing: modules };
  }
}

function nodePackageInstalled(dir: string, name: string): boolean {
  let current = path.resolve(dir);
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(current, 'node_modules', name, 'package.json'))) return true;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return false;
}

export interface ScriptAnalysis {
  imports: ScriptImport[];
  missingNode: string[];
  missingPy: string[];
}

export function analyzeScriptImports(dir: string, scriptRel: string, pythonEnv: string | null): ScriptAnalysis {
  const full = path.resolve(dir, scriptRel);
  let text = '';
  try {
    const stat = fs.statSync(full);
    if (stat.isFile() && stat.size <= MAX_SCAN_BYTES) text = fs.readFileSync(full, 'utf8');
  } catch {
    return { imports: [], missingNode: [], missingPy: [] };
  }
  const imports: ScriptImport[] = [];
  const missingNode: string[] = [];
  const missingPy: string[] = [];
  if (/\.(?:js|cjs|mjs|ts|mts|cts|jsx|tsx)$/i.test(scriptRel)) {
    for (const name of scanNodeImports(text)) {
      const installed = nodePackageInstalled(dir, name);
      imports.push({ name, ecosystem: 'node', installed });
      if (!installed) missingNode.push(name);
    }
  } else if (/\.py$/i.test(scriptRel)) {
    const modules = scanPythonImports(text);
    const state = pythonImportState(dir, pythonEnv, modules);
    for (const mod of state.external) {
      imports.push({ name: mod, ecosystem: 'python', installed: !state.missing.includes(mod) });
    }
    for (const mod of state.missing) {
      const pkg = PY_MODULE_PACKAGES[mod] ?? mod.toLowerCase().replace(/_/g, '-');
      if (!missingPy.includes(pkg)) missingPy.push(pkg);
    }
  }
  return { imports, missingNode, missingPy };
}
