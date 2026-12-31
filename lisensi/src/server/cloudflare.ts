export class CloudflareError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    readonly code: number | null = null,
  ) {
    super(message);
    this.name = 'CloudflareError';
  }
}

/** Cloudflare membalas 404 atau kode 81044 bila record DNS sudah tidak ada. */
export function isCloudflareNotFound(err: unknown): boolean {
  return err instanceof CloudflareError && (err.status === 404 || err.code === 81044);
}

export interface CfRecord {
  id: string;
  name: string;
  type: string;
  content: string;
  proxied: boolean;
  ttl: number;
}

export interface CfRecordInput {
  type: 'A' | 'NS' | 'CNAME' | 'TXT';
  name: string;
  content: string;
  ttl: number;
  proxied: boolean;
}

export interface CfClient {
  findZoneId(domain: string): Promise<string>;
  listRecords(zoneId: string, name: string): Promise<CfRecord[]>;
  createRecord(zoneId: string, input: CfRecordInput): Promise<CfRecord>;
  deleteRecord(zoneId: string, id: string): Promise<void>;
}

interface CfEnvelope<T> {
  success?: boolean;
  result?: T;
  errors?: { code?: number; message?: string }[];
}

export interface CloudflareAuth {
  token?: string;
  email?: string;
  authKey?: string;
}

export class HttpCloudflareClient implements CfClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly auth: CloudflareAuth,
    fetchImpl: typeof fetch = fetch,
    baseUrl = 'https://api.cloudflare.com/client/v4',
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    // Jangan panggil fetch sebagai method instance: Workers menolak fetch dengan `this` selain globalThis.
    this.fetchImpl = (input, init) => fetchImpl.call(globalThis, input, init);
  }

  private authHeaders(): Record<string, string> {
    if (this.auth.token) return { Authorization: `Bearer ${this.auth.token}` };
    if (this.auth.email && this.auth.authKey) {
      return { 'X-Auth-Email': this.auth.email, 'X-Auth-Key': this.auth.authKey };
    }
    throw new CloudflareError(
      'Kredensial Cloudflare belum diatur (LICENSE_CF_API_TOKEN atau LICENSE_CF_AUTH_EMAIL + LICENSE_CF_API_KEY).',
    );
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T | null> {
    const authHeaders = this.authHeaders();
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new CloudflareError(`Tidak bisa menghubungi Cloudflare: ${reason}`);
    }
    let payload: CfEnvelope<T> | null = null;
    try {
      payload = (await res.json()) as CfEnvelope<T>;
    } catch {
      payload = null;
    }
    if (!res.ok || !payload?.success) {
      const first = payload?.errors?.[0];
      const msg = first?.message ? `Cloudflare: ${first.message}` : `Cloudflare: HTTP ${res.status}`;
      throw new CloudflareError(msg, res.status, first?.code ?? null);
    }
    return payload.result ?? null;
  }

  async findZoneId(domain: string): Promise<string> {
    const result = await this.request<{ id: string; name: string }[]>(
      'GET',
      `/zones?name=${encodeURIComponent(domain)}&per_page=5`,
    );
    const zone = (result ?? []).find((z) => z.name === domain) ?? result?.[0];
    if (!zone) throw new CloudflareError(`Zona ${domain} tidak ditemukan di akun Cloudflare.`);
    return zone.id;
  }

  async listRecords(zoneId: string, name: string): Promise<CfRecord[]> {
    const result = await this.request<CfRecord[]>(
      'GET',
      `/zones/${encodeURIComponent(zoneId)}/dns_records?name=${encodeURIComponent(name)}&per_page=100`,
    );
    return (result ?? []).map(toCfRecord);
  }

  async createRecord(zoneId: string, input: CfRecordInput): Promise<CfRecord> {
    const result = await this.request<CfRecord>(
      'POST',
      `/zones/${encodeURIComponent(zoneId)}/dns_records`,
      input,
    );
    if (!result) throw new CloudflareError('Cloudflare tidak mengembalikan data record.');
    return toCfRecord(result);
  }

  async deleteRecord(zoneId: string, id: string): Promise<void> {
    await this.request<{ id: string }>(
      'DELETE',
      `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(id)}`,
    );
  }
}

function toCfRecord(raw: CfRecord): CfRecord {
  return {
    id: String(raw.id),
    name: String(raw.name),
    type: String(raw.type),
    content: String(raw.content),
    proxied: Boolean(raw.proxied),
    ttl: Number(raw.ttl ?? 1),
  };
}

/** Klien Cloudflare tiruan di memori untuk mode LICENSE_SIMULATE=1 dan tes. */
export class SimulatedCloudflareClient implements CfClient {
  private zones = new Map<string, string>();
  private records = new Map<string, CfRecord[]>();
  private seq = 0;

  async findZoneId(domain: string): Promise<string> {
    const known = this.zones.get(domain);
    if (known) return known;
    const id = `sim-zone-${domain}`;
    this.zones.set(domain, id);
    this.records.set(id, []);
    return id;
  }

  async listRecords(zoneId: string, name: string): Promise<CfRecord[]> {
    const list = this.records.get(zoneId) ?? [];
    return list.filter((r) => r.name.toLowerCase() === name.toLowerCase()).map((r) => ({ ...r }));
  }

  async createRecord(zoneId: string, input: CfRecordInput): Promise<CfRecord> {
    const list = this.records.get(zoneId) ?? [];
    const record: CfRecord = {
      id: `sim-rec-${++this.seq}`,
      name: input.name,
      type: input.type,
      content: input.content,
      proxied: input.proxied,
      ttl: input.ttl,
    };
    list.push(record);
    this.records.set(zoneId, list);
    return { ...record };
  }

  async deleteRecord(zoneId: string, id: string): Promise<void> {
    const list = this.records.get(zoneId) ?? [];
    this.records.set(
      zoneId,
      list.filter((r) => r.id !== id),
    );
  }
}
