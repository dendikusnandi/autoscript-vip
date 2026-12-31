export type ApiErrorKind = 'network' | 'unauthorized' | 'not_found' | 'conflict' | 'client' | 'server';

const KIND_BY_STATUS: Readonly<Record<number, ApiErrorKind>> = {
  401: 'unauthorized',
  404: 'not_found',
  409: 'conflict',
};

function kindForStatus(status: number): ApiErrorKind {
  if (status === 0) return 'network';
  const known = KIND_BY_STATUS[status];
  if (known) return known;
  return status >= 500 ? 'server' : 'client';
}

export class ApiRequestError extends Error {
  field?: string;
  status: number;
  kind: ApiErrorKind;

  constructor(message: string, status: number, field?: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.field = field;
    this.kind = kindForStatus(status);
  }

  get isUnauthorized(): boolean {
    return this.kind === 'unauthorized';
  }

  get isNotFound(): boolean {
    return this.kind === 'not_found';
  }
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? 'GET',
      credentials: 'same-origin',
      headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiRequestError('Tidak bisa terhubung ke server. Periksa koneksi lalu coba lagi.', 0);
  }
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    data = {};
  }
  if (!res.ok || data.ok === false) {
    const message = typeof data.error === 'string' ? data.error : `Permintaan gagal (HTTP ${res.status}).`;
    const field = typeof data.field === 'string' ? data.field : undefined;
    throw new ApiRequestError(message, res.status, field);
  }
  return data as T;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
}
