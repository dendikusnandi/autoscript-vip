import type {
  ApiResult,
  AuthState,
  CreateSubdomainInput,
  CreateSubdomainResult,
  Entry,
  EntryInput,
  EntryView,
  FolderInspect,
  FsListing,
  RemoveSubdomainResult,
  SubdomainListData,
  WebSiteView,
  WebUploadFileInput,
  WebUploadResult,
  Pm2AppDetail,
  Pm2AppInput,
  Pm2AppView,
  Pm2ControlAction,
  Pm2FileContent,
  Pm2FileEntry,
  Pm2FileUploadInput,
  Pm2FileWriteInput,
  Pm2FileWriteResult,
  Pm2Logs,
  Pm2Overview,
  Pm2StartupState,
  PortCheckResult,
  PortsResponse,
  PublicSettings,
  SystemToolsResult,
  TerminalJob,
  ThemeColors,
  ZoneInfo,
} from '../../src/shared/types';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  /** true untuk pengecekan sesi; tidak memicu pemeriksaan ulang. */
  probe?: boolean;
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<{ data: T; warnings: string[] }> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: opts.method ?? 'GET',
      credentials: 'same-origin',
      headers: opts.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    throw new ApiError('Tidak bisa terhubung ke server panel. Periksa koneksi lalu coba lagi.', 0);
  }

  let payload: ApiResult<T> | null = null;
  try {
    payload = (await res.json()) as ApiResult<T>;
  } catch {
    payload = null;
  }

  if (!res.ok || !payload || payload.ok === false) {
    const message = payload && payload.ok === false ? payload.error : `Permintaan gagal (HTTP ${res.status}).`;
    if (!opts.probe) window.dispatchEvent(new Event('deristaku:request-failed'));
    throw new ApiError(message, res.status);
  }
  return { data: payload.data, warnings: payload.warnings ?? [] };
}

export const api = {
  me: (): Promise<AuthState> => request<AuthState>('/auth/me', { probe: true }).then((r) => r.data),
  login: (password: string) => request<{ authenticated: boolean }>('/auth/login', { method: 'POST', body: { password } }),
  logout: () => request<{ authenticated: boolean }>('/auth/logout', { method: 'POST' }),

  entries: () => request<EntryView[]>('/entries').then((r) => r.data),
  createEntry: (input: EntryInput) => request<Entry>('/entries', { method: 'POST', body: input }),
  updateEntry: (id: string, input: EntryInput) => request<Entry>(`/entries/${id}`, { method: 'PUT', body: input }),
  deleteEntry: (id: string) => request<{ removed: boolean }>(`/entries/${id}`, { method: 'DELETE' }),
  syncEntry: (id: string) => request<Entry>(`/entries/${id}/sync`, { method: 'POST' }),

  subdomains: () => request<SubdomainListData>('/subdomains').then((r) => r.data),
  createSubdomain: (input: CreateSubdomainInput) =>
    request<CreateSubdomainResult>('/subdomains', { method: 'POST', body: input }),
  removeSubdomain: (id: string) =>
    request<RemoveSubdomainResult>(`/subdomains/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  uploadWebFiles: (siteId: string, files: WebUploadFileInput[]) =>
    request<WebUploadResult>(`/web-sites/${encodeURIComponent(siteId)}/upload`, { method: 'POST', body: { files } }),
  deleteWebFile: (siteId: string, path: string) =>
    request<WebSiteView>(`/web-sites/${encodeURIComponent(siteId)}/files?path=${encodeURIComponent(path)}`, {
      method: 'DELETE',
    }).then((r) => r.data),

  ports: () => request<PortsResponse>('/ports').then((r) => r.data),
  checkPort: (port: number) =>
    request<PortCheckResult>('/ports/check', { method: 'POST', body: { port } }).then((r) => r.data),

  settings: () => request<PublicSettings>('/settings').then((r) => r.data),
  zones: () => request<ZoneInfo[]>('/zones').then((r) => r.data),
  testCloudflare: (token?: string) =>
    request<{ status: string; zones: ZoneInfo[] }>('/settings/test-cloudflare', {
      method: 'POST',
      body: token ? { token } : {},
    }).then((r) => r.data),
  saveSettings: (patch: {
    vpsIp?: string;
    defaultZone?: string;
    cfToken?: string;
    clearCfToken?: boolean;
    theme?: ThemeColors;
  }) => request<PublicSettings>('/settings', { method: 'PUT', body: patch }).then((r) => r.data),
  changePassword: (current: string, next: string) =>
    request<{ changed: boolean }>('/settings/password', { method: 'POST', body: { current, next } }),

  pm2Overview: () => request<Pm2Overview>('/pm2').then((r) => r.data),
  createPm2App: (input: Pm2AppInput) =>
    request<Pm2AppView>('/pm2/apps', { method: 'POST', body: input }).then((r) => r.data),
  updatePm2App: (id: string, input: Pm2AppInput) =>
    request<Pm2AppView>(`/pm2/apps/${encodeURIComponent(id)}`, { method: 'PUT', body: input }).then((r) => r.data),
  deletePm2App: (id: string) =>
    request<{ removed: boolean }>(`/pm2/apps/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  pm2Action: (name: string, action: Pm2ControlAction) =>
    request<Pm2AppView>(`/pm2/apps/${encodeURIComponent(name)}/${action}`, { method: 'POST' }).then((r) => r.data),
  pm2Detail: (name: string) =>
    request<Pm2AppDetail>(`/pm2/apps/${encodeURIComponent(name)}/detail`).then((r) => r.data),
  pm2FlushAll: () => request<{ flushed: boolean }>('/pm2/flush', { method: 'POST' }).then((r) => r.data),
  pm2Save: () => request<Pm2StartupState>('/pm2/save', { method: 'POST' }).then((r) => r.data),
  pm2EnableStartup: () => request<Pm2StartupState>('/pm2/startup', { method: 'POST' }).then((r) => r.data),
  pm2Logs: (name: string, lines: number) =>
    request<Pm2Logs>(`/pm2/logs?name=${encodeURIComponent(name)}&lines=${lines}`).then((r) => r.data),
  fsList: (path?: string) =>
    request<FsListing>(`/pm2/fs${path ? `?path=${encodeURIComponent(path)}` : ''}`).then((r) => r.data),
  inspectFolder: (path: string, script?: string) =>
    request<FolderInspect>(
      `/pm2/inspect?path=${encodeURIComponent(path)}${script ? `&script=${encodeURIComponent(script)}` : ''}`,
    ).then((r) => r.data),
  pm2Files: (path: string) =>
    request<{ path: string; files: Pm2FileEntry[] }>(`/pm2/files?path=${encodeURIComponent(path)}`).then((r) => r.data),
  readPm2File: (path: string, file: string) =>
    request<Pm2FileContent>(`/pm2/file?path=${encodeURIComponent(path)}&file=${encodeURIComponent(file)}`).then(
      (r) => r.data,
    ),
  createPm2File: (input: Pm2FileWriteInput) =>
    request<Pm2FileWriteResult>('/pm2/file', { method: 'POST', body: input }).then((r) => r.data),
  updatePm2File: (input: Pm2FileWriteInput) =>
    request<Pm2FileWriteResult>('/pm2/file', { method: 'PUT', body: input }).then((r) => r.data),
  deletePm2File: (path: string, file: string) =>
    request<{ rel: string; detectedPort: number | null }>(
      `/pm2/file?path=${encodeURIComponent(path)}&file=${encodeURIComponent(file)}`,
      { method: 'DELETE' },
    ).then((r) => r.data),
  uploadPm2File: (input: Pm2FileUploadInput) =>
    request<Pm2FileWriteResult>('/pm2/upload', { method: 'POST', body: input }).then((r) => r.data),
  pm2InstallDeps: (path: string, script?: string) =>
    request<TerminalJob>('/pm2/install-deps', { method: 'POST', body: { path, script } }).then((r) => r.data),

  systemTools: () => request<SystemToolsResult>('/system/tools').then((r) => r.data),
  installTool: (key: string) =>
    request<TerminalJob>('/system/tools/install', { method: 'POST', body: { key } }).then((r) => r.data),
  runTerminal: (command: string, cwd?: string) =>
    request<TerminalJob>('/terminal/run', { method: 'POST', body: { command, cwd } }).then((r) => r.data),
  terminalJob: (id: string) =>
    request<TerminalJob>(`/terminal/jobs/${encodeURIComponent(id)}`).then((r) => r.data),
  cancelTerminalJob: (id: string) =>
    request<{ cancelled: boolean }>(`/terminal/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }).then((r) => r.data),
};
