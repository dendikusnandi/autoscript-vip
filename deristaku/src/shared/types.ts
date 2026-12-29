import type { ThemeColors } from './theme.js';

export type { ThemeColors };

export type DnsStatus = 'synced' | 'pending' | 'error' | 'unconfigured';

export interface Entry {
  id: string;
  name: string;
  zone: string;
  subdomain: string;
  port: number;
  proxied: boolean;
  /** TTL record DNS dalam detik (1 = Auto). Diabaikan saat proxied = true. */
  ttl: number;
  enabled: boolean;
  notes: string;
  cfRecordId: string | null;
  dnsStatus: DnsStatus;
  dnsError: string | null;
  nginxActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EntryView extends Entry {
  fqdn: string;
  url: string;
  portListening: boolean;
}

export interface EntryInput {
  name: string;
  zone: string;
  subdomain: string;
  port: number;
  proxied: boolean;
  ttl?: number;
  enabled: boolean;
  notes: string;
}

export interface ZoneInfo {
  id: string;
  name: string;
}

export interface PublicSettings {
  cfConfigured: boolean;
  cfTokenSet: boolean;
  cfTokenHint: string | null;
  vpsIp: string;
  defaultZone: string;
  simulate: boolean;
  nginxConfPath: string;
  originTls: boolean;
  theme: ThemeColors;
}

export interface PortProcess {
  pid: number;
  name: string;
  cwd: string | null;
}

export interface ListeningPort {
  port: number;
  addresses: string[];
  processes: PortProcess[];
}

export interface PortsResponse {
  ports: ListeningPort[];
  simulate: boolean;
}

export interface PortCheckResult {
  port: number;
  open: boolean;
  latencyMs: number | null;
  processes: PortProcess[];
}

export interface ApiOk<T> {
  ok: true;
  data: T;
  warnings?: string[];
}

export interface ApiErr {
  ok: false;
  error: string;
}

export type ApiResult<T> = ApiOk<T> | ApiErr;

export interface AuthState {
  authenticated: boolean;
  simulate: boolean;
  panelHost: string | null;
  theme: ThemeColors;
}

// ---------- Subdomain & Web Deristaku ----------
export type SubdomainKind = 'random' | 'custom';

export interface GeneratedSubdomain {
  id: string;
  kind: SubdomainKind;
  /** 5 digit angka generator (hanya untuk kind = random). */
  number: string | null;
  zone: string;
  subdomain: string;
  fqdn: string;
  /** dns.free-XXXXX.domain (NS record SlowDNS), hanya untuk random. */
  slowdnsFqdn: string | null;
  /** webXXXXX.domain (situs statis Web Deristaku), hanya untuk random. */
  webFqdn: string | null;
  slowdnsPorts: { low: number; high: number } | null;
  webSiteId: string | null;
  cfRecordIds: string[];
  originRuleRef: string | null;
  createdAt: string;
}

export interface SubdomainStatus {
  zone: string;
  vpsIp: string;
  cfConfigured: boolean;
  maxRandom: number;
  randomUsed: number;
  slowdnsAvailable: boolean;
  simulate: boolean;
}

export interface WebSiteFile {
  path: string;
  size: number;
  modifiedAt: string;
}

export interface WebSite {
  id: string;
  subdomain: string;
  fqdn: string;
  createdAt: string;
  updatedAt: string;
}

export interface WebSiteView extends WebSite {
  files: WebSiteFile[];
  totalBytes: number;
}

export interface SubdomainListData {
  status: SubdomainStatus;
  subdomains: GeneratedSubdomain[];
  webSites: WebSiteView[];
}

export interface CreateSubdomainInput {
  kind: SubdomainKind;
  label?: string;
}

export interface CreateSubdomainResult {
  subdomain: GeneratedSubdomain;
  warnings: string[];
}

export interface RemoveSubdomainResult {
  removed: GeneratedSubdomain;
  warnings: string[];
}

export interface WebUploadFileInput {
  path: string;
  contentBase64: string;
}

export interface WebUploadResult {
  site: WebSiteView;
  uploaded: string[];
  replaced: string[];
}

// ---------- PM2 & Terminal ----------
export interface Pm2AppInput {
  name: string;
  cwd: string;
  script: string;
  args: string;
  interpreter: string;
  env: Record<string, string>;
  instances: number;
  autorestart: boolean;
  watch: boolean;
  maxMemoryRestart: string;
  cronRestart: string;
  notes: string;
}

export interface Pm2AppConfig extends Pm2AppInput {
  id: string;
  createdAt: string;
  updatedAt: string;
}

export type Pm2ProcessStatus = 'online' | 'stopped' | 'errored' | 'stopping' | 'launching' | 'unknown';

export type Pm2ControlAction = 'start' | 'stop' | 'restart' | 'reload' | 'flush' | 'reset';

export interface Pm2LogFileInfo {
  path: string | null;
  sizeBytes: number | null;
  modifiedAt: string | null;
}

export interface Pm2ProcessDetail {
  name: string;
  pmId: number | null;
  status: Pm2ProcessStatus;
  pid: number | null;
  cpu: number;
  memory: number;
  restarts: number;
  unstableRestarts: number;
  uptimeMs: number | null;
  script: string | null;
  cwd: string | null;
  args: string | null;
  interpreter: string | null;
  execMode: string | null;
  watch: boolean;
  maxMemoryRestart: string | null;
  nodeVersion: string | null;
  outLog: Pm2LogFileInfo;
  errLog: Pm2LogFileInfo;
}

export interface Pm2AppDetail {
  name: string;
  config: Pm2AppConfig | null;
  process: Pm2ProcessDetail | null;
}

export interface Pm2ProcessState {
  name: string;
  status: Pm2ProcessStatus;
  pid: number | null;
  cpu: number;
  memory: number;
  restarts: number;
  uptimeMs: number | null;
  cwd: string | null;
  script: string | null;
  args: string | null;
  interpreter: string | null;
  outLog: string | null;
  errLog: string | null;
}

export interface Pm2AppView {
  name: string;
  config: Pm2AppConfig | null;
  process: Pm2ProcessState | null;
}

export interface Pm2StartupState {
  enabled: boolean;
  unit: string | null;
  savedAt: string | null;
  dumpPath: string | null;
}

export interface Pm2Overview {
  available: boolean;
  version: string | null;
  simulate: boolean;
  pm2Home: string;
  apps: Pm2AppView[];
  startup: Pm2StartupState;
}

export interface Pm2Logs {
  name: string;
  stdout: string;
  stderr: string;
  outPath: string | null;
  errPath: string | null;
  lines: number;
}

export interface FsEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
  size?: number;
}

export interface FsShortcut {
  label: string;
  path: string;
}

export interface FsListing {
  path: string;
  parent: string | null;
  dirs: FsEntry[];
  files: FsEntry[];
  shortcuts: FsShortcut[];
  truncated: boolean;
}

export interface DetectedPort {
  port: number;
  source: string;
}

export interface InstallStep {
  ecosystem: 'node' | 'python';
  label: string;
  command: string;
}

export interface ScriptImport {
  name: string;
  ecosystem: 'node' | 'python';
  installed: boolean;
}

export interface ScriptCandidateInfo {
  path: string;
  interpreter: string;
  recommended: boolean;
}

export interface FolderInspect {
  path: string;
  packageJson: {
    name: string | null;
    scripts: Record<string, string>;
    main: string | null;
    dependencies: string[];
    devDependencies: string[];
  } | null;
  packageManager: 'npm' | 'pnpm' | 'bun' | 'yarn' | null;
  hasNodeModules: boolean;
  hasRequirements: boolean;
  hasPyproject: boolean;
  hasGit: boolean;
  candidates: string[];
  candidateInfo: ScriptCandidateInfo[];
  suggested: Pm2AppInput | null;
  issues: string[];
  suggestions: { label: string; command: string }[];
  detectedPort: DetectedPort | null;
  portReferenced: string | null;
  missingNodePackages: string[];
  missingPythonPackages: string[];
  pythonEnv: string | null;
  runtimeTool: string | null;
  runtimeAvailable: boolean;
  installSteps: InstallStep[];
  readyForRun: boolean;
  analyzedScript: string | null;
  imports: ScriptImport[];
}

export interface SystemTool {
  key: string;
  label: string;
  purpose: string;
  installed: boolean;
  version: string | null;
  installable: boolean;
  installHint: string;
}

export interface SystemToolsResult {
  simulate: boolean;
  tools: SystemTool[];
}

export interface TerminalJob {
  id: string;
  command: string;
  cwd: string;
  status: 'running' | 'done' | 'timeout' | 'error';
  exitCode: number | null;
  output: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  truncated: boolean;
}

// ---------- File script PM2 (CRUD + upload) ----------
export type Pm2FileLanguage = 'javascript' | 'typescript' | 'python' | 'json' | 'shell' | 'env' | 'text';

export interface Pm2FileEntry {
  name: string;
  size: number;
  modifiedAt: string;
}

export interface Pm2FileContent extends Pm2FileEntry {
  path: string;
  rel: string;
  content: string;
  language: Pm2FileLanguage;
  detectedPort: number | null;
}

export interface Pm2FileWriteInput {
  path: string;
  file: string;
  content: string;
}

export interface Pm2FileUploadInput {
  path: string;
  filename: string;
  contentBase64: string;
  overwrite?: boolean;
}

export interface Pm2FileWriteResult {
  path: string;
  rel: string;
  name: string;
  size: number;
  detectedPort: number | null;
}
