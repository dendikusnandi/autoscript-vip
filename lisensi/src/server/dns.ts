import { isCloudflareNotFound, type CfClient } from './cloudflare.js';

export class DnsConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DnsConflictError';
  }
}

export interface DnsTarget {
  fqdn: string;
  nsFqdn: string;
  ip: string;
}

export interface EnsureDnsResult {
  aId: string;
  nsId: string;
  created: boolean;
}

/** Pastikan record A (subdomain -> IP VPS) dan NS (ns-subdomain -> subdomain) ada, DNS only. */
export async function ensureLicenseDns(
  cf: CfClient,
  zoneId: string,
  target: DnsTarget,
): Promise<EnsureDnsResult> {
  const [aRecords, nsRecords] = await Promise.all([
    cf.listRecords(zoneId, target.fqdn),
    cf.listRecords(zoneId, target.nsFqdn),
  ]);

  const existingA = aRecords.find((r) => r.type === 'A' && r.content === target.ip);
  if (!existingA && aRecords.length > 0) {
    const other = aRecords[0];
    throw new DnsConflictError(
      `Subdomain ${target.fqdn} sudah punya record ${other?.type ?? 'lain'} di Cloudflare.`,
    );
  }

  const existingNs = nsRecords.find(
    (r) => r.type === 'NS' && r.content.toLowerCase().replace(/\.$/, '') === target.fqdn.toLowerCase(),
  );
  if (!existingNs && nsRecords.length > 0) {
    throw new DnsConflictError(`Record NS ${target.nsFqdn} sudah ada di Cloudflare dengan nilai lain.`);
  }

  let created = false;
  let aId = existingA?.id ?? '';
  if (!existingA) {
    const rec = await cf.createRecord(zoneId, {
      type: 'A',
      name: target.fqdn,
      content: target.ip,
      ttl: 1,
      proxied: false,
    });
    aId = rec.id;
    created = true;
  }

  let nsId = existingNs?.id ?? '';
  if (!existingNs) {
    try {
      const rec = await cf.createRecord(zoneId, {
        type: 'NS',
        name: target.nsFqdn,
        content: target.fqdn,
        ttl: 1,
        proxied: false,
      });
      nsId = rec.id;
      created = true;
    } catch (err) {
      if (aId && !existingA) {
        await cf.deleteRecord(zoneId, aId).catch(() => undefined);
      }
      throw err;
    }
  }

  return { aId, nsId, created };
}

/** Pastikan subdomain & NS belum dipakai record apa pun sebelum lisensi dibuat. */
export async function assertDnsAvailable(cf: CfClient, zoneId: string, target: DnsTarget): Promise<void> {
  const [aRecords, nsRecords] = await Promise.all([
    cf.listRecords(zoneId, target.fqdn),
    cf.listRecords(zoneId, target.nsFqdn),
  ]);
  if (aRecords.length > 0) {
    throw new DnsConflictError(`Subdomain ${target.fqdn} sudah terdaftar di DNS Cloudflare.`);
  }
  if (nsRecords.length > 0) {
    throw new DnsConflictError(`NS ${target.nsFqdn} sudah terdaftar di DNS Cloudflare.`);
  }
}

export interface DnsStatusResult {
  a: boolean;
  ns: boolean;
  checkedAt: string;
}

/** Cek apakah record A (subdomain → IP) dan NS (ns-subdomain → subdomain) masih ada di Cloudflare. */
export async function checkLicenseDns(cf: CfClient, zoneId: string, target: DnsTarget): Promise<DnsStatusResult> {
  const [aRecords, nsRecords] = await Promise.all([
    cf.listRecords(zoneId, target.fqdn),
    cf.listRecords(zoneId, target.nsFqdn),
  ]);
  const a = aRecords.some((r) => r.type === 'A' && r.content === target.ip);
  const ns = nsRecords.some(
    (r) => r.type === 'NS' && r.content.toLowerCase().replace(/\.$/, '') === target.fqdn.toLowerCase(),
  );
  return { a, ns, checkedAt: new Date().toISOString() };
}

export async function removeLicenseDns(
  cf: CfClient,
  zoneId: string,
  ids: { aId: string | null; nsId: string | null },
): Promise<void> {
  for (const id of [ids.aId, ids.nsId]) {
    if (!id) continue;
    try {
      await cf.deleteRecord(zoneId, id);
    } catch (err) {
      if (isCloudflareNotFound(err)) continue;
      throw err;
    }
  }
}
