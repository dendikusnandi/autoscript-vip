import type { ZoneInfo } from '../shared/types.js';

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

export interface CfDnsRecord {
  id: string;
  name: string;
  type: string;
  content: string;
  proxied: boolean;
  ttl: number;
}

export interface CfRecordInput {
  type: 'A' | 'NS';
  name: string;
  content: string;
  proxied: boolean;
  ttl: number;
}

interface CfEnvelope<T> {
  success: boolean;
  errors?: { code?: number; message?: string }[];
  result?: T;
}

export interface CfOriginRuleInput {
  ref: string;
  expression: string;
  description: string;
  port: number;
}

export interface CfZoneSslState {
  changed: boolean;
  mode: string;
}

interface CfRulesetRule {
  ref?: string;
  expression: string;
  description?: string;
  enabled?: boolean;
  action: string;
  action_parameters?: Record<string, unknown>;
}

interface CfRuleset {
  id: string;
  phase?: string;
  kind?: string;
  rules?: CfRulesetRule[];
}

export interface CfClient {
  verifyToken(): Promise<{ status: string }>;
  listZones(): Promise<ZoneInfo[]>;
  findZoneByName(name: string): Promise<ZoneInfo | null>;
  listARecords(zoneId: string, name: string): Promise<CfDnsRecord[]>;
  listRecords(zoneId: string, name: string, type?: string): Promise<CfDnsRecord[]>;
  createRecord(zoneId: string, input: CfRecordInput): Promise<CfDnsRecord>;
  updateRecord(zoneId: string, recordId: string, input: CfRecordInput): Promise<CfDnsRecord>;
  deleteRecord(zoneId: string, recordId: string): Promise<void>;
  ensureOriginRule?(zoneId: string, input: CfOriginRuleInput): Promise<void>;
  deleteOriginRule?(zoneId: string, ref: string): Promise<void>;
  ensureZoneSsl?(zoneId: string): Promise<CfZoneSslState>;
}

function writableRule(rule: CfRulesetRule): CfRulesetRule {
  const out: CfRulesetRule = {
    expression: rule.expression,
    enabled: rule.enabled !== false,
    action: rule.action,
  };
  if (rule.ref) out.ref = rule.ref;
  if (rule.description) out.description = rule.description;
  if (rule.action_parameters) out.action_parameters = rule.action_parameters;
  return out;
}

export function createCfClient(opts: { token: string; apiBase: string; timeoutMs?: number }): CfClient {
  const timeoutMs = opts.timeoutMs ?? 15_000;

  async function request<T>(method: string, path: string, body?: unknown): Promise<T | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetch(`${opts.apiBase}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${opts.token}`,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const reason = err instanceof Error ? err.message : String(err);
      throw new CloudflareError(`Tidak bisa menghubungi Cloudflare: ${reason}`);
    }
    clearTimeout(timer);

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
    return (payload.result ?? null) as T | null;
  }

  return {
    async verifyToken() {
      try {
        const result = await request<{ status: string }>('GET', '/user/tokens/verify');
        if (result?.status) return result;
      } catch (err) {
        // Token milik akun (account-owned token) ditolak endpoint /user/tokens/verify.
        // Verifikasi lewat daftar zona agar token akun tetap dikenali.
        const fallbackable =
          err instanceof CloudflareError &&
          err.status === 401 &&
          (err.code === 1000 || /invalid api token/i.test(err.message));
        if (!fallbackable) throw err;
      }
      const zones = await request<{ id: string; name: string }[]>('GET', '/zones?per_page=1&status=active');
      return Array.isArray(zones) ? { status: 'active' } : { status: 'unknown' };
    },

    async listZones() {
      const result = await request<{ id: string; name: string }[]>('GET', '/zones?per_page=50&status=active');
      return (result ?? []).map((z) => ({ id: z.id, name: z.name }));
    },

    async findZoneByName(name) {
      const result = await request<{ id: string; name: string }[]>(
        'GET',
        `/zones?name=${encodeURIComponent(name)}&per_page=50`,
      );
      const match = (result ?? []).find((z) => z.name.toLowerCase() === name.toLowerCase());
      return match ? { id: match.id, name: match.name } : null;
    },

    async listARecords(zoneId, name) {
      const result = await request<CfDnsRecord[]>(
        'GET',
        `/zones/${zoneId}/dns_records?type=A&name=${encodeURIComponent(name)}&per_page=100`,
      );
      return result ?? [];
    },

    async listRecords(zoneId, name, type) {
      const typeQuery = type ? `&type=${encodeURIComponent(type)}` : '';
      const result = await request<CfDnsRecord[]>(
        'GET',
        `/zones/${zoneId}/dns_records?name=${encodeURIComponent(name)}${typeQuery}&per_page=100`,
      );
      return result ?? [];
    },

    async createRecord(zoneId, input) {
      const result = await request<CfDnsRecord>('POST', `/zones/${zoneId}/dns_records`, input);
      if (!result) throw new CloudflareError('Cloudflare tidak mengembalikan data record');
      return result;
    },

    async updateRecord(zoneId, recordId, input) {
      const result = await request<CfDnsRecord>('PUT', `/zones/${zoneId}/dns_records/${recordId}`, input);
      if (!result) throw new CloudflareError('Cloudflare tidak mengembalikan data record');
      return result;
    },

    async deleteRecord(zoneId, recordId) {
      await request<{ id: string }>('DELETE', `/zones/${zoneId}/dns_records/${recordId}`);
    },

    async ensureOriginRule(zoneId, input) {
      const rule: CfRulesetRule = {
        ref: input.ref,
        expression: input.expression,
        description: input.description,
        enabled: true,
        action: 'route',
        action_parameters: { origin: { port: input.port } },
      };
      const ruleset = await getOriginRuleset(zoneId);
      if (!ruleset) {
        await request<CfRuleset>('POST', `/zones/${zoneId}/rulesets`, {
          name: 'Deristaku origin rules',
          kind: 'zone',
          phase: 'http_request_origin',
          rules: [rule],
        });
        return;
      }
      const current = ruleset.rules ?? [];
      const exists = current.some((r) => r.ref === input.ref);
      const rules = exists
        ? current.map((r) => (r.ref === input.ref ? rule : writableRule(r)))
        : [...current.map(writableRule), rule];
      await request<CfRuleset>('PUT', `/zones/${zoneId}/rulesets/${ruleset.id}`, { rules });
    },

    async deleteOriginRule(zoneId, ref) {
      const ruleset = await getOriginRuleset(zoneId);
      if (!ruleset) return;
      const current = ruleset.rules ?? [];
      const remaining = current.filter((r) => r.ref !== ref).map(writableRule);
      if (remaining.length === current.length) return;
      if (remaining.length === 0) {
        await request<{ id: string }>('DELETE', `/zones/${zoneId}/rulesets/${ruleset.id}`);
        return;
      }
      await request<CfRuleset>('PUT', `/zones/${zoneId}/rulesets/${ruleset.id}`, { rules: remaining });
    },

    async ensureZoneSsl(zoneId) {
      const current = await request<{ value: string }>('GET', `/zones/${zoneId}/settings/ssl`);
      const mode = current?.value ?? 'off';
      if (mode === 'full' || mode === 'strict') return { changed: false, mode };
      await request<{ value: string }>('PATCH', `/zones/${zoneId}/settings/ssl`, { value: 'full' });
      return { changed: true, mode: 'full' };
    },
  };

  async function getOriginRuleset(zoneId: string): Promise<CfRuleset | null> {
    const list = await request<CfRuleset[]>('GET', `/zones/${zoneId}/rulesets`);
    const entry = (list ?? []).find((r) => r.phase === 'http_request_origin' && r.kind === 'zone');
    if (!entry) return null;
    return request<CfRuleset>('GET', `/zones/${zoneId}/rulesets/${entry.id}`);
  }
}

