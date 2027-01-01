import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createDecipheriv, createHash } from "node:crypto";
import { after, before, describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import { bootstrapStore, createApp } from "../src/server/app.js";
import {
  HttpCloudflareClient,
  SimulatedCloudflareClient,
} from "../src/server/cloudflare.js";
import type { Config } from "../src/server/config.js";
import { NodeDb } from "../src/server/node-db.js";
import { Store } from "../src/server/store.js";
import type {
  ActivateResult,
  LicenseInfo,
  PublicLicenseResult,
} from "../src/shared/types.js";
import {
  addDuration,
  fqdnFor,
  FREE_EXPIRY_DAYS,
  isExpiredAt,
  isValidLicenseCode,
  isValidPublicIpv4,
  normalizeLicenseCode,
  nsFqdnFor,
  sanitizeClientName,
  validateClientName,
  validateCustomFqdn,
  validateCustomNs,
  validateExpiryDuration,
  validateSubdomainLabel,
} from "../src/shared/validation.js";

/** Nilai palsu khusus test (bukan kunci rilis asli). */
const FIXTURE_KEY_HEX = "0123456789abcdef".repeat(4);

interface Res {
  status: number;
  json: Record<string, unknown>;
  cookie: string | null;
  text: string;
  headers: http.IncomingHttpHeaders;
}

function makeHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lisensi-test-"));
  const config: Config = {
    port: 0,
    bindHost: "127.0.0.1",
    dataDir: dir,
    dbPath: path.join(dir, "license.db"),
    webDist: path.join(dir, "no-web"),
    userHost: "user.test",
    adminHost: "admins.test",
    cookieSecure: false,
    sessionSecret: "test-secret-key",
    adminPassword: "rahasia-admin-123",
    cfApiToken: "",
    cfAuthEmail: "",
    cfApiKey: "",
    scriptKey: FIXTURE_KEY_HEX,
    simulate: true,
    devDual: false,
    seedDomains: ["own.web.id", "dendikusnandi.my.id"],
    hostModes: { "user.test": "user", "admins.test": "admin" },
  };
  const db = new NodeDb(config.dbPath);
  const store = new Store(db);
  const cf = new SimulatedCloudflareClient();
  let server: http.Server;
  let port = 0;

  async function req(
    method: string,
    pathname: string,
    opts: {
      host?: string;
      body?: unknown;
      cookie?: string;
      headers?: Record<string, string>;
    } = {},
  ): Promise<Res> {
    const payload =
      opts.body === undefined ? undefined : JSON.stringify(opts.body);
    return new Promise((resolve, reject) => {
      const r = http.request(
        {
          host: "127.0.0.1",
          port,
          method,
          path: pathname,
          headers: {
            Host: opts.host ?? "user.test",
            ...(payload
              ? {
                  "Content-Type": "application/json",
                  "Content-Length": Buffer.byteLength(payload),
                }
              : {}),
            ...(opts.cookie ? { Cookie: opts.cookie } : {}),
            ...(opts.headers ?? {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let json: Record<string, unknown> = {};
            try {
              json = JSON.parse(text) as Record<string, unknown>;
            } catch {
              json = { raw: text };
            }
            const setCookie = res.headers["set-cookie"]?.[0];
            resolve({
              status: res.statusCode ?? 0,
              json,
              cookie: setCookie ? setCookie.split(";")[0]! : null,
              text,
              headers: res.headers,
            });
          });
        },
      );
      r.on("error", reject);
      if (payload) r.write(payload);
      r.end();
    });
  }

  async function start(): Promise<void> {
    await bootstrapStore(config, store, cf);
    const app = createApp({ config, store, cf });
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    port = (server.address() as AddressInfo).port;
  }

  async function stop(): Promise<void> {
    if (server) {
      server.close();
      await once(server, "close");
    }
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return { config, store, cf, req, start, stop };
}

async function loginAdmin(h: ReturnType<typeof makeHarness>): Promise<string> {
  const res = await h.req("POST", "/api/admin/login", {
    host: "admins.test",
    body: { password: "rahasia-admin-123" },
  });
  assert.equal(res.status, 200);
  assert.ok(res.cookie, "cookie sesi harus ada");
  return res.cookie!;
}

async function registerAccount(
  h: ReturnType<typeof makeHarness>,
  username: string,
  password = "rahasia-user-123",
): Promise<string> {
  const res = await h.req("POST", "/api/public/account/register", {
    body: { username, password },
  });
  assert.equal(res.status, 201);
  assert.ok(res.cookie, "cookie akun harus ada");
  return res.cookie!;
}

describe("validasi bersama", () => {
  it("membentuk FQDN dan NS SlowDNS ns-<subdomain>", () => {
    assert.equal(fqdnFor("sg", "own.web.id"), "sg.own.web.id");
    assert.equal(nsFqdnFor("sg.own.web.id"), "ns-sg.own.web.id");
    assert.equal(nsFqdnFor(fqdnFor("id", "own.web.id")), "ns-id.own.web.id");
  });

  it("menolak subdomain tidak valid dan yang dicadangkan", () => {
    assert.equal(validateSubdomainLabel("sg"), null);
    assert.equal(validateSubdomainLabel("SG"), null);
    assert.match(validateSubdomainLabel("ns-sg") ?? "", /ns-/);
    assert.match(validateSubdomainLabel("user") ?? "", /dicadangkan/);
    assert.match(validateSubdomainLabel("sg.own.web.id") ?? "", /satu label/);
    assert.notEqual(validateSubdomainLabel("-bad"), null);
    assert.notEqual(validateSubdomainLabel(""), null);
  });

  it("validasi IP publik dan kode lisensi", () => {
    assert.equal(isValidPublicIpv4("203.0.113.10"), true);
    assert.equal(isValidPublicIpv4("10.0.0.1"), false);
    assert.equal(isValidPublicIpv4("192.168.1.5"), false);
    assert.equal(isValidPublicIpv4("127.0.0.1"), false);
    assert.equal(isValidPublicIpv4("999.1.1.1"), false);
    assert.equal(isValidLicenseCode("DRS-ABCD-EFGH-JKLM"), true);
    assert.equal(
      normalizeLicenseCode("drs abcd efgh jklm"),
      "DRS-ABCD-EFGH-JKLM",
    );
    assert.equal(isValidLicenseCode("ABC"), false);
  });

  it("nama klien: huruf kecil, angka, tanpa spasi", () => {
    assert.equal(sanitizeClientName("Dendi Kusnandi"), "dendikusnandi");
    assert.equal(sanitizeClientName("  Budi_Santoso 88 "), "budisantoso88");
    assert.equal(sanitizeClientName("Café Ünder"), "cafeunder");
    assert.equal(sanitizeClientName("a".repeat(50)).length, 32);
    assert.equal(validateClientName("Dendi Kusnandi"), null);
    assert.match(validateClientName("  ") ?? "", /wajib/);
    assert.match(validateClientName("ab") ?? "", /minimal/);
  });

  it("masa aktif: menit/jam/hari/minggu/bulan/tahun dan Lifetime", () => {
    assert.equal(FREE_EXPIRY_DAYS, 7);
    const base = new Date("2027-01-31T10:00:00.000Z");
    assert.equal(
      addDuration(base, 2, "minutes").toISOString(),
      "2027-01-31T10:02:00.000Z",
    );
    assert.equal(
      addDuration(base, 3, "hours").toISOString(),
      "2027-01-31T13:00:00.000Z",
    );
    assert.equal(
      addDuration(base, 2, "months").toISOString(),
      "2027-03-31T10:00:00.000Z",
    );
    assert.equal(
      addDuration(base, 1, "years").toISOString(),
      "2028-01-31T10:00:00.000Z",
    );
    const now = new Date("2027-02-01T00:00:00.000Z");
    assert.equal(isExpiredAt("2027-01-31T23:59:59.000Z", false, now), true);
    assert.equal(isExpiredAt("2027-02-01T00:00:00.000Z", false, now), true);
    assert.equal(isExpiredAt("2027-02-01T00:00:01.000Z", false, now), false);
    assert.equal(
      isExpiredAt(null, true, now),
      false,
      "Lifetime tidak kedaluwarsa",
    );
    assert.equal(
      isExpiredAt(null, false, now),
      false,
      "tanpa tanggal kedaluwarsa tidak dianggap kedaluwarsa (VIP belum bayar dicek terpisah)",
    );
    assert.equal(validateExpiryDuration(1, "minutes"), null);
    assert.ok(validateExpiryDuration(0, "days"));
    assert.ok(validateExpiryDuration(1.5, "days"));
    assert.ok(validateExpiryDuration(10000, "years"));
  });

  it("subdomain sendiri: FQDN & NS SlowDNS", () => {
    assert.equal(validateCustomFqdn("sg.own.web.id"), null);
    assert.ok(validateCustomFqdn("sg"));
    assert.match(validateCustomFqdn("ns-sg.own.web.id") ?? "", /ns-/);
    assert.equal(validateCustomNs("ns-sg.own.web.id", "sg.own.web.id"), null);
    assert.ok(validateCustomNs("sg.own.web.id", "sg.own.web.id"));
    assert.ok(validateCustomNs("bukan ns", "sg.own.web.id"));
  });
});

describe("alur lisensi publik + aktivasi setup", () => {
  const h = makeHarness();
  let code = "";

  before(async () => {
    await h.start();
  });
  after(async () => {
    await h.stop();
  });

  it("meta user memuat domain aktif", async () => {
    const res = await h.req("GET", "/api/meta");
    assert.equal(res.status, 200);
    assert.equal(res.json.mode, "user");
    const domains = res.json.domains as { name: string }[];
    assert.deepEqual(
      domains.map((d) => d.name),
      ["own.web.id", "dendikusnandi.my.id"],
    );
  });

  it("menolak input tidak valid", async () => {
    const badIp = await h.req("POST", "/api/public/licenses", {
      body: {
        ip: "10.0.0.1",
        clientName: "dendi",
        plan: "free",
        method: "custom",
        fqdn: "sg.own.web.id",
      },
    });
    assert.equal(badIp.status, 400);
    assert.equal(badIp.json.field, "ip");

    const badClient = await h.req("POST", "/api/public/licenses", {
      body: {
        ip: "203.0.113.10",
        clientName: "   ",
        plan: "free",
        method: "custom",
        fqdn: "sg.own.web.id",
      },
    });
    assert.equal(badClient.status, 400);
    assert.equal(badClient.json.field, "clientName");

    const freeManaged = await h.req("POST", "/api/public/licenses", {
      body: {
        ip: "203.0.113.10",
        clientName: "dendi",
        plan: "free",
        method: "managed",
        domain: "own.web.id",
        subdomain: "sg",
      },
    });
    assert.equal(freeManaged.status, 400);
    assert.equal(freeManaged.json.field, "method");
    assert.match(String(freeManaged.json.error), /VIP/);

    const badFqdn = await h.req("POST", "/api/public/licenses", {
      body: {
        ip: "203.0.113.10",
        clientName: "dendi",
        plan: "free",
        method: "custom",
        fqdn: "sg",
      },
    });
    assert.equal(badFqdn.status, 400);
    assert.equal(badFqdn.json.field, "fqdn");
  });

  it("membuat lisensi gratis 7 hari (subdomain sendiri) lalu mengunci satu IP", async () => {
    const res = await h.req("POST", "/api/public/licenses", {
      body: {
        ip: "203.0.113.10",
        clientName: "Dendi Kusnandi",
        plan: "free",
        method: "custom",
        fqdn: "sg.own.web.id",
      },
    });
    assert.equal(res.status, 201);
    const lic = res.json.license as PublicLicenseResult;
    assert.match(lic.code, /^DRS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.equal(lic.clientName, "dendikusnandi");
    assert.equal(lic.plan, "free");
    assert.equal(lic.subdomainMode, "custom");
    assert.equal(lic.fqdn, "sg.own.web.id");
    assert.equal(lic.nsFqdn, "ns-sg.own.web.id");
    assert.equal(lic.status, "issued");
    assert.equal(lic.paid, true);
    assert.equal(lic.lifetime, false);
    assert.equal(lic.expired, false);
    const sevenDays = 7 * 24 * 60 * 60 * 1000;
    assert.ok(lic.expiresAt);
    const delta = Date.parse(lic.expiresAt!) - Date.now();
    assert.ok(
      delta > sevenDays - 60_000 && delta <= sevenDays,
      "masa aktif gratis harus 7 hari",
    );
    code = lic.code;

    const zoneId = await h.cf.findZoneId("own.web.id");
    assert.equal(
      (await h.cf.listRecords(zoneId, "sg.own.web.id")).length,
      0,
      "subdomain sendiri tidak membuat DNS otomatis",
    );

    const again = await h.req("POST", "/api/public/licenses", {
      body: {
        ip: "203.0.113.10",
        clientName: "dendi",
        plan: "free",
        method: "custom",
        fqdn: "lain.own.web.id",
      },
    });
    assert.equal(again.status, 409);
    assert.equal(again.json.field, "ip");

    const sameSub = await h.req("POST", "/api/public/licenses", {
      body: {
        ip: "203.0.113.11",
        clientName: "dendi",
        plan: "free",
        method: "custom",
        fqdn: "sg.own.web.id",
      },
    });
    assert.equal(sameSub.status, 409);
    assert.equal(sameSub.json.field, "fqdn");

    const lookup = await h.req(
      "GET",
      "/api/public/licenses/lookup?ip=203.0.113.10",
    );
    assert.equal(lookup.status, 200);
    assert.equal((lookup.json.license as PublicLicenseResult).code, code);

    const lookup404 = await h.req(
      "GET",
      "/api/public/licenses/lookup?ip=203.0.113.99",
    );
    assert.equal(lookup404.status, 404);
  });

  it("VIP domain admin: belum bayar ditolak, verifikasi admin lalu DNS dibuat saat aktivasi", async () => {
    const accountCookie = await registerAccount(h, "vipmanaged");
    const created = await h.req("POST", "/api/public/licenses", {
      cookie: accountCookie,
      body: {
        ip: "203.0.113.12",
        clientName: "VIP User",
        plan: "vip",
        method: "managed",
        domain: "own.web.id",
        subdomain: "dipakai",
        expiry: { kind: "duration", value: 1, unit: "months" },
      },
    });
    assert.equal(created.status, 201);
    const vip = created.json.license as PublicLicenseResult;
    const vipId = (await h.store.getLicenseByIp("203.0.113.12"))!.id;
    assert.equal(vip.plan, "vip");
    assert.equal(vip.subdomainMode, "managed");
    assert.equal(vip.paid, false);
    assert.equal(vip.expiresAt, null);
    assert.equal(vip.fqdn, "dipakai.own.web.id");

    const unpaidCheck = await h.req("POST", "/api/setup/check", {
      body: { code: vip.code, ip: "203.0.113.12" },
    });
    assert.equal(unpaidCheck.status, 200);
    assert.equal(unpaidCheck.json.valid, false);
    assert.equal(unpaidCheck.json.reason, "unpaid");

    const unpaidActivate = await h.req("POST", "/api/setup/activate", {
      body: { code: vip.code, ip: "203.0.113.12" },
    });
    assert.equal(unpaidActivate.status, 403);

    const cookie = await loginAdmin(h);
    const approved = await h.req(
      "POST",
      `/api/admin/licenses/${vipId}/approve`,
      {
        host: "admins.test",
        cookie,
        body: { paidAmount: 50000 },
      },
    );
    assert.equal(approved.status, 200);
    const paid = approved.json.license as LicenseInfo;
    assert.equal(paid.paid, true);
    assert.equal(paid.paidAmount, 50000);
    assert.ok(paid.paidAt);
    assert.ok(paid.expiresAt);
    const oneMonth = addDuration(new Date(), 1, "months").getTime();
    assert.ok(Math.abs(Date.parse(paid.expiresAt!) - oneMonth) < 60_000);

    const zoneId = await h.cf.findZoneId("own.web.id");
    await h.cf.createRecord(zoneId, {
      type: "A",
      name: "dipakai.own.web.id",
      content: "198.51.100.7",
      ttl: 1,
      proxied: false,
    });
    const conflict = await h.req("POST", "/api/setup/activate", {
      body: { code: vip.code, ip: "203.0.113.12" },
    });
    assert.equal(conflict.status, 409);
    assert.match(String(conflict.json.error), /sudah punya record/);

    const existing = await h.cf.listRecords(zoneId, "dipakai.own.web.id");
    for (const rec of existing) await h.cf.deleteRecord(zoneId, rec.id);

    const ok = await h.req("POST", "/api/setup/activate", {
      body: { code: vip.code, ip: "203.0.113.12" },
    });
    assert.equal(ok.status, 200);
    const result = ok.json as unknown as ActivateResult;
    assert.equal(result.status, "active");
    assert.equal(result.dns.managed, true);
    assert.equal(result.dns.created, true);
    assert.equal(result.plan, "vip");
    assert.equal(result.clientName, "vipuser");
    assert.deepEqual(result.dns.aRecord, {
      name: "dipakai.own.web.id",
      type: "A",
      content: "203.0.113.12",
    });
    assert.deepEqual(result.dns.nsRecord, {
      name: "ns-dipakai.own.web.id",
      type: "NS",
      content: "dipakai.own.web.id",
    });

    const a = await h.cf.listRecords(zoneId, "dipakai.own.web.id");
    assert.equal(a.length, 1);
    assert.equal(a[0]!.content, "203.0.113.12");
    const ns = await h.cf.listRecords(zoneId, "ns-dipakai.own.web.id");
    assert.equal(ns.length, 1);
    assert.equal(ns[0]!.content, "dipakai.own.web.id");

    const validCheck = await h.req("POST", "/api/setup/check", {
      body: { code: vip.code, ip: "203.0.113.12" },
    });
    assert.equal(validCheck.status, 200);
    assert.equal(validCheck.json.valid, true);
    assert.equal(validCheck.json.reason, "ok");
  });

  it("aktivasi setup lisensi gratis: validasi kode & IP, subdomain sendiri tanpa DNS otomatis", async () => {
    const wrongFormat = await h.req("POST", "/api/setup/activate", {
      body: { code: "xxx", ip: "203.0.113.10" },
    });
    assert.equal(wrongFormat.status, 400);

    const notFound = await h.req("POST", "/api/setup/activate", {
      body: { code: "DRS-AAAA-BBBB-CCCC", ip: "203.0.113.10" },
    });
    assert.equal(notFound.status, 404);

    const wrongIp = await h.req("POST", "/api/setup/activate", {
      body: { code, ip: "203.0.113.77" },
    });
    assert.equal(wrongIp.status, 403);

    const ok = await h.req("POST", "/api/setup/activate", {
      body: { code, ip: "203.0.113.10" },
    });
    assert.equal(ok.status, 200);
    const result = ok.json as unknown as ActivateResult;
    assert.equal(result.fqdn, "sg.own.web.id");
    assert.equal(result.ns, "ns-sg.own.web.id");
    assert.equal(result.status, "active");
    assert.equal(result.plan, "free");
    assert.equal(result.subdomainMode, "custom");
    assert.equal(result.clientName, "dendikusnandi");
    assert.equal(result.lifetime, false);
    assert.ok(result.expiresAt);
    assert.equal(result.dns.managed, false);
    assert.equal(result.dns.created, false);

    const zoneId = await h.cf.findZoneId("own.web.id");
    assert.equal((await h.cf.listRecords(zoneId, "sg.own.web.id")).length, 0);
    assert.equal(
      (await h.cf.listRecords(zoneId, "ns-sg.own.web.id")).length,
      0,
    );

    const replay = await h.req("POST", "/api/setup/activate", {
      body: { code, ip: "203.0.113.10" },
    });
    assert.equal(replay.status, 200);
    assert.equal((replay.json.dns as { created: boolean }).created, false);

    const stored = await h.store.getLicenseByIp("203.0.113.10");
    assert.equal(stored?.status, "active");
    assert.equal(stored?.dnsAId, null);
    assert.equal(stored?.dnsNsId, null);
    assert.ok(stored?.activatedAt);
  });

  it("cek izin setup: IP salah, kedaluwarsa, dan dicabut", async () => {
    const wrongIp = await h.req("POST", "/api/setup/check", {
      body: { code, ip: "203.0.113.77" },
    });
    assert.equal(wrongIp.status, 200);
    assert.equal(wrongIp.json.valid, false);
    assert.equal(wrongIp.json.reason, "ip");

    const lic = (await h.store.getLicenseByIp("203.0.113.10"))!;
    await h.store.updateLicense(lic.id, {
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const expiredCheck = await h.req("POST", "/api/setup/check", {
      body: { code, ip: "203.0.113.10" },
    });
    assert.equal(expiredCheck.status, 200);
    assert.equal(expiredCheck.json.valid, false);
    assert.equal(expiredCheck.json.reason, "expired");
    assert.equal(expiredCheck.json.expired, true);
    const expiredActivate = await h.req("POST", "/api/setup/activate", {
      body: { code, ip: "203.0.113.10" },
    });
    assert.equal(expiredActivate.status, 403);

    const future = new Date(Date.now() + 86_400_000).toISOString();
    await h.store.updateLicense(lic.id, {
      expiresAt: future,
      status: "revoked",
    });
    const revoked = await h.req("POST", "/api/setup/check", {
      body: { code, ip: "203.0.113.10" },
    });
    assert.equal(revoked.json.valid, false);
    assert.equal(revoked.json.reason, "revoked");
    const revokedActivate = await h.req("POST", "/api/setup/activate", {
      body: { code, ip: "203.0.113.10" },
    });
    assert.equal(revokedActivate.status, 403);
    await h.store.updateLicense(lic.id, { status: "active" });

    const okCheck = await h.req("POST", "/api/setup/check", {
      body: { code, ip: "203.0.113.10" },
    });
    assert.equal(okCheck.json.valid, true);
    assert.equal(okCheck.json.reason, "ok");
  });
});

describe("isolasi host & web admin", () => {
  const h = makeHarness();

  before(async () => {
    await h.start();
  });
  after(async () => {
    await h.stop();
  });

  it("admin hanya di host admin, publik hanya di host user", async () => {
    const pubOnAdmin = await h.req("POST", "/api/public/licenses", {
      host: "admins.test",
      body: { ip: "203.0.113.20", domain: "own.web.id", subdomain: "a1" },
    });
    assert.equal(pubOnAdmin.status, 404);

    const adminOnUser = await h.req("GET", "/api/admin/licenses");
    assert.equal(adminOnUser.status, 404);

    const loginOnUser = await h.req("POST", "/api/admin/login", {
      body: { password: "rahasia-admin-123" },
    });
    assert.equal(loginOnUser.status, 404);

    const unknownHost = await h.req("GET", "/api/meta", { host: "evil.test" });
    assert.equal(unknownHost.status, 404);
  });

  it("login, CRUD lisensi, domain, pengaturan, password, log", async () => {
    const unauth = await h.req("GET", "/api/admin/licenses", {
      host: "admins.test",
    });
    assert.equal(unauth.status, 401);

    const wrong = await h.req("POST", "/api/admin/login", {
      host: "admins.test",
      body: { password: "salah" },
    });
    assert.equal(wrong.status, 401);

    const cookie = await loginAdmin(h);
    const authHeaders = { host: "admins.test", cookie };

    const create = await h.req("POST", "/api/admin/licenses", {
      ...authHeaders,
      body: {
        ip: "203.0.113.30",
        domain: "dendikusnandi.my.id",
        subdomain: "vip1",
        notes: "tes admin",
      },
    });
    assert.equal(create.status, 201);
    const lic = create.json.license as LicenseInfo;
    assert.equal(lic.fqdn, "vip1.dendikusnandi.my.id");
    assert.equal(lic.nsFqdn, "ns-vip1.dendikusnandi.my.id");
    assert.equal(lic.status, "issued");

    const dupIp = await h.req("POST", "/api/admin/licenses", {
      ...authHeaders,
      body: {
        ip: "203.0.113.30",
        domain: "dendikusnandi.my.id",
        subdomain: "vip2",
      },
    });
    assert.equal(dupIp.status, 409);

    const list = await h.req("GET", "/api/admin/licenses?q=vip1", {
      ...authHeaders,
    });
    assert.equal(list.status, 200);
    assert.equal((list.json.licenses as LicenseInfo[]).length, 1);

    const edit = await h.req("PUT", `/api/admin/licenses/${lic.id}`, {
      ...authHeaders,
      body: {
        ip: "203.0.113.30",
        domain: "dendikusnandi.my.id",
        subdomain: "vip3",
        notes: "diganti",
      },
    });
    assert.equal(edit.status, 200);
    assert.equal(
      (edit.json.license as LicenseInfo).fqdn,
      "vip3.dendikusnandi.my.id",
    );
    assert.equal((edit.json.license as LicenseInfo).notes, "diganti");

    const regen = await h.req(
      "POST",
      `/api/admin/licenses/${lic.id}/regenerate`,
      { ...authHeaders },
    );
    assert.equal(regen.status, 200);
    const newCode = (regen.json.license as LicenseInfo).code;
    assert.notEqual(newCode, lic.code);

    const sync = await h.req("POST", `/api/admin/licenses/${lic.id}/sync`, {
      ...authHeaders,
    });
    assert.equal(sync.status, 200);
    assert.equal((sync.json.license as LicenseInfo).status, "active");
    const zoneId = await h.cf.findZoneId("dendikusnandi.my.id");
    assert.equal(
      (await h.cf.listRecords(zoneId, "vip3.dendikusnandi.my.id")).length,
      1,
    );
    assert.equal(
      (await h.cf.listRecords(zoneId, "ns-vip3.dendikusnandi.my.id")).length,
      1,
    );

    const revoke = await h.req("POST", `/api/admin/licenses/${lic.id}/status`, {
      ...authHeaders,
      body: { status: "revoked" },
    });
    assert.equal(revoke.status, 200);
    assert.equal((revoke.json.license as LicenseInfo).status, "revoked");

    const editTarget = await h.req("PUT", `/api/admin/licenses/${lic.id}`, {
      ...authHeaders,
      body: {
        ip: "203.0.113.30",
        domain: "dendikusnandi.my.id",
        subdomain: "vip4",
      },
    });
    assert.equal(editTarget.status, 200);
    const afterTarget = editTarget.json.license as LicenseInfo;
    assert.equal(afterTarget.fqdn, "vip4.dendikusnandi.my.id");
    assert.equal(afterTarget.dnsAId, null);
    assert.equal(afterTarget.status, "issued");
    assert.equal(
      (await h.cf.listRecords(zoneId, "vip3.dendikusnandi.my.id")).length,
      0,
    );

    const del = await h.req("DELETE", `/api/admin/licenses/${lic.id}?dns=1`, {
      ...authHeaders,
    });
    assert.equal(del.status, 200);
    assert.equal(await h.store.getLicenseById(lic.id), null);

    // Domain CRUD
    const domainsList = await h.req("GET", "/api/admin/domains", {
      ...authHeaders,
    });
    assert.equal(domainsList.status, 200);
    const own = (
      domainsList.json.domains as { id: number; name: string }[]
    ).find((d) => d.name === "own.web.id")!;

    const addDomain = await h.req("POST", "/api/admin/domains", {
      ...authHeaders,
      body: { name: "contoh.id" },
    });
    assert.equal(addDomain.status, 201);
    const newDomain = addDomain.json.domain as {
      id: number;
      name: string;
      zoneId: string;
    };
    assert.equal(newDomain.zoneId, "sim-zone-contoh.id");

    const toggle = await h.req("PUT", `/api/admin/domains/${own.id}`, {
      ...authHeaders,
      body: { active: false },
    });
    assert.equal(toggle.status, 200);
    assert.equal((toggle.json.domain as { active: boolean }).active, false);
    const metaOff = await h.req("GET", "/api/meta");
    assert.deepEqual(
      (metaOff.json.domains as { name: string }[]).map((d) => d.name),
      ["dendikusnandi.my.id", "contoh.id"],
    );
    await h.req("PUT", `/api/admin/domains/${own.id}`, {
      ...authHeaders,
      body: { active: true },
    });

    const usedByLicense = await h.req("POST", "/api/admin/licenses", {
      ...authHeaders,
      body: { ip: "203.0.113.31", domain: "contoh.id", subdomain: "app" },
    });
    assert.equal(usedByLicense.status, 201);
    const delUsedDomain = await h.req(
      "DELETE",
      `/api/admin/domains/${newDomain.id}`,
      { ...authHeaders },
    );
    assert.equal(delUsedDomain.status, 409);
    const usedLic = (usedByLicense.json.license as LicenseInfo).id;
    await h.req("DELETE", `/api/admin/licenses/${usedLic}`, { ...authHeaders });
    const delDomain = await h.req(
      "DELETE",
      `/api/admin/domains/${newDomain.id}`,
      { ...authHeaders },
    );
    assert.equal(delDomain.status, 200);

    // Settings
    const setRes = await h.req("PUT", "/api/admin/settings", {
      ...authHeaders,
      body: {
        siteTitle: "Lisensi Dendi",
        siteDescription: "Deskripsi baru",
        contactWhatsapp: "6281234567890",
        contactTelegram: "@dendi",
        contactNote: "Hubungi kami",
        registrationOpen: false,
      },
    });
    assert.equal(setRes.status, 200);
    assert.equal(
      (setRes.json.settings as { siteTitle: string }).siteTitle,
      "Lisensi Dendi",
    );
    assert.equal(
      (setRes.json.settings as { registrationOpen: boolean }).registrationOpen,
      false,
    );

    const closed = await h.req("POST", "/api/public/licenses", {
      body: { ip: "203.0.113.40", domain: "own.web.id", subdomain: "tutup" },
    });
    assert.equal(closed.status, 403);
    await h.req("PUT", "/api/admin/settings", {
      ...authHeaders,
      body: { registrationOpen: true },
    });

    // Password
    const badPass = await h.req("POST", "/api/admin/password", {
      ...authHeaders,
      body: { current: "salah", next: "password-baru-123" },
    });
    assert.equal(badPass.status, 400);
    const shortPass = await h.req("POST", "/api/admin/password", {
      ...authHeaders,
      body: { current: "rahasia-admin-123", next: "pendek" },
    });
    assert.equal(shortPass.status, 400);
    const changePass = await h.req("POST", "/api/admin/password", {
      ...authHeaders,
      body: { current: "rahasia-admin-123", next: "password-baru-123" },
    });
    assert.equal(changePass.status, 200);
    const oldLogin = await h.req("POST", "/api/admin/login", {
      host: "admins.test",
      body: { password: "rahasia-admin-123" },
    });
    assert.equal(oldLogin.status, 401);
    const newLogin = await h.req("POST", "/api/admin/login", {
      host: "admins.test",
      body: { password: "password-baru-123" },
    });
    assert.equal(newLogin.status, 200);

    // Events
    const events = await h.req("GET", "/api/admin/events?limit=50", {
      host: "admins.test",
      cookie,
    });
    assert.equal(events.status, 200);
    const types = (events.json.events as { type: string }[]).map((e) => e.type);
    assert.ok(
      types.includes("license_created") ||
        types.includes("admin_license_created"),
    );
    assert.ok(types.includes("admin_dns_sync"));
    assert.ok(types.includes("admin_password_changed"));

    const logout = await h.req("POST", "/api/admin/logout", {
      host: "admins.test",
      cookie,
    });
    assert.equal(logout.status, 200);
  });

  it("menolak akses API admin dengan cookie palsu", async () => {
    const res = await h.req("GET", "/api/admin/licenses", {
      host: "admins.test",
      cookie: "lisensi_session=palsu.signature",
    });
    assert.equal(res.status, 401);
  });
});

describe("fitur baru: ringkasan, detail, export, status DNS, pengumuman", () => {
  const h = makeHarness();
  let cookie = "";
  let licenseId = 0;

  before(async () => {
    await h.start();
    cookie = await loginAdmin(h);
  });

  after(async () => {
    await h.stop();
  });

  it("membuat lisensi admin lalu detail memuat riwayat", async () => {
    const created = await h.req("POST", "/api/admin/licenses", {
      host: "admins.test",
      cookie,
      body: {
        ip: "203.0.113.50",
        domain: "own.web.id",
        subdomain: "jakarta",
        notes: "tes detail",
      },
    });
    assert.equal(created.status, 201);
    licenseId = (created.json.license as { id: number }).id;

    const detail = await h.req("GET", `/api/admin/licenses/${licenseId}`, {
      host: "admins.test",
      cookie,
    });
    assert.equal(detail.status, 200);
    const lic = detail.json.license as {
      code: string;
      notes: string;
      events: { type: string }[];
    };
    assert.equal(lic.notes, "tes detail");
    assert.ok(lic.events.some((e) => e.type === "admin_license_created"));

    const missing = await h.req("GET", "/api/admin/licenses/99999", {
      host: "admins.test",
      cookie,
    });
    assert.equal(missing.status, 404);
  });

  it("ringkasan statistik dan jumlah lisensi per domain", async () => {
    const stats = await h.req("GET", "/api/admin/stats", {
      host: "admins.test",
      cookie,
    });
    assert.equal(stats.status, 200);
    const s = stats.json.stats as {
      total: number;
      issued: number;
      byDomain: { name: string; total: number; activeTotal: number }[];
    };
    assert.equal(s.total, 1);
    assert.equal(s.issued, 1);
    const own = s.byDomain.find((d) => d.name === "own.web.id");
    assert.ok(own);
    assert.equal(own?.total, 1);
    assert.equal(own?.activeTotal, 0);

    const domains = await h.req("GET", "/api/admin/domains", {
      host: "admins.test",
      cookie,
    });
    const ownDomain = (
      domains.json.domains as { name: string; licenseCount: number }[]
    ).find((d) => d.name === "own.web.id");
    assert.equal(ownDomain?.licenseCount, 1);

    const blocked = await h.req(
      "DELETE",
      `/api/admin/domains/${(domains.json.domains as { id: number; name: string }[]).find((d) => d.name === "own.web.id")?.id}`,
      {
        host: "admins.test",
        cookie,
      },
    );
    assert.equal(blocked.status, 409);
  });

  it("export CSV memuat header dan kode lisensi", async () => {
    const res = await h.req(
      "GET",
      "/api/admin/licenses/export?domain=own.web.id",
      {
        host: "admins.test",
        cookie,
      },
    );
    assert.equal(res.status, 200);
    assert.match(String(res.headers?.["content-type"] ?? ""), /text\/csv/);
    const text = res.text;
    assert.ok(
      text.startsWith(
        "code,ip,client_name,plan,subdomain_mode,lifetime,expires_at,paid,paid_at,paid_amount,domain,subdomain,fqdn,ns_fqdn,status,notes",
      ),
    );
    assert.ok(text.includes("jakarta.own.web.id"));
    assert.ok(text.includes("203.0.113.50"));
  });

  it("pengumuman tersimpan dan tampil di meta user; filter tipe log bekerja", async () => {
    const saved = await h.req("PUT", "/api/admin/settings", {
      host: "admins.test",
      cookie,
      body: { announcement: "Maintenance malam ini 22.00 WIB." },
    });
    assert.equal(saved.status, 200);
    assert.equal(
      (saved.json.settings as { announcement: string }).announcement,
      "Maintenance malam ini 22.00 WIB.",
    );

    const meta = await h.req("GET", "/api/meta", { host: "user.test" });
    assert.equal(meta.status, 200);
    assert.equal(
      (meta.json.settings as { announcement: string }).announcement,
      "Maintenance malam ini 22.00 WIB.",
    );

    const events = await h.req(
      "GET",
      "/api/admin/events?type=admin_license_created",
      {
        host: "admins.test",
        cookie,
      },
    );
    assert.equal(events.status, 200);
    const list = events.json.events as { type: string }[];
    assert.ok(list.length >= 1);
    assert.ok(list.every((e) => e.type === "admin_license_created"));
    assert.ok(
      (events.json.types as string[]).includes("admin_license_created"),
    );
  });

  it("cek status DNS publik dan sinkron semua DNS", async () => {
    const before = await h.req(
      "GET",
      "/api/public/licenses/status?ip=203.0.113.50",
      { host: "user.test" },
    );
    assert.equal(before.status, 200);
    const pre = before.json.license as {
      status: string;
      dns: { a: boolean; ns: boolean } | null;
    };
    assert.equal(pre.status, "issued");
    assert.deepEqual(
      { a: pre.dns?.a, ns: pre.dns?.ns },
      { a: false, ns: false },
    );

    const synced = await h.req("POST", "/api/admin/licenses/sync-all", {
      host: "admins.test",
      cookie,
    });
    assert.equal(synced.status, 200);
    assert.equal(synced.json.synced, 1);
    assert.equal(synced.json.failed, 0);

    const after = await h.req(
      "GET",
      "/api/public/licenses/status?ip=203.0.113.50",
      { host: "user.test" },
    );
    const post = after.json.license as {
      status: string;
      dns: { a: boolean; ns: boolean } | null;
    };
    assert.equal(post.status, "active");
    assert.deepEqual(
      { a: post.dns?.a, ns: post.dns?.ns },
      { a: true, ns: true },
    );
  });

  it("tes koneksi Cloudflare berjalan di mode simulasi", async () => {
    const res = await h.req("POST", "/api/admin/cloudflare/test", {
      host: "admins.test",
      cookie,
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.simulate, true);
  });
});

describe("HttpCloudflareClient", () => {
  it("memanggil fetch dengan this globalThis, bukan instance klien (Workers menolak Illegal invocation)", async () => {
    let calledThis: unknown = "unset";
    const fakeFetch = function (this: unknown) {
      calledThis = this;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            success: true,
            result: [{ id: "zone-1", name: "own.web.id" }],
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );
    } as unknown as typeof fetch;
    const cf = new HttpCloudflareClient({ token: "test" }, fakeFetch);
    const zoneId = await cf.findZoneId("own.web.id");
    assert.equal(zoneId, "zone-1");
    assert.equal(calledThis, globalThis);
  });
});

describe("izin lisensi VIP: login, verifikasi, perpanjang", () => {
  const h = makeHarness();
  let vipId = 0;
  let vipCode = "";
  let vipCookie = "";

  before(async () => {
    await h.start();
  });
  after(async () => {
    await h.stop();
  });

  it("membuat VIP durasi (belum bayar) lalu verifikasi admin mengaktifkan masa aktif", async () => {
    const accountCookie = await registerAccount(h, "vipuser60");
    const created = await h.req("POST", "/api/public/licenses", {
      cookie: accountCookie,
      body: {
        ip: "203.0.113.60",
        clientName: "VIP User",
        plan: "vip",
        method: "custom",
        fqdn: "vip.own.web.id",
        expiry: { kind: "duration", value: 30, unit: "days" },
      },
    });
    assert.equal(created.status, 201);
    const lic = created.json.license as PublicLicenseResult;
    assert.equal(lic.clientName, "vipuser");
    assert.equal(lic.plan, "vip");
    assert.equal(lic.paid, false);
    assert.equal(lic.lifetime, false);
    assert.equal(lic.expiresAt, null);
    const row = (await h.store.getLicenseByIp("203.0.113.60"))!;
    vipId = row.id;
    vipCode = lic.code;
    assert.equal(row.expiryValue, 30);
    assert.equal(row.expiryUnit, "days");
    assert.equal(row.paid, false);

    const check = await h.req("POST", "/api/setup/check", {
      body: { code: vipCode, ip: "203.0.113.60" },
    });
    assert.equal(check.json.valid, false);
    assert.equal(check.json.reason, "unpaid");

    vipCookie = await loginAdmin(h);
    const approved = await h.req(
      "POST",
      `/api/admin/licenses/${vipId}/approve`,
      {
        host: "admins.test",
        cookie: vipCookie,
        body: { paidAmount: 75000 },
      },
    );
    assert.equal(approved.status, 200);
    const paid = approved.json.license as LicenseInfo;
    assert.equal(paid.paid, true);
    assert.equal(paid.paidAmount, 75000);
    assert.ok(paid.expiresAt);
    const expected = addDuration(new Date(), 30, "days").getTime();
    assert.ok(Math.abs(Date.parse(paid.expiresAt!) - expected) < 60_000);

    const valid = await h.req("POST", "/api/setup/check", {
      body: { code: vipCode, ip: "203.0.113.60" },
    });
    assert.equal(valid.json.valid, true);
    assert.equal(valid.json.reason, "ok");
    assert.equal(valid.json.plan, "vip");
    assert.equal(valid.json.clientName, "vipuser");
  });

  it("perpanjang menambah durasi dari tanggal kedaluwarsa berjalan", async () => {
    const before = (await h.store.getLicenseById(vipId))!;
    const res = await h.req("POST", `/api/admin/licenses/${vipId}/extend`, {
      host: "admins.test",
      cookie: vipCookie,
      body: { expiry: { kind: "duration", value: 10, unit: "days" } },
    });
    assert.equal(res.status, 200);
    const after = res.json.license as LicenseInfo;
    const expected = addDuration(
      new Date(before.expiresAt!),
      10,
      "days",
    ).toISOString();
    assert.equal(after.expiresAt, expected);

    const bad = await h.req("POST", `/api/admin/licenses/${vipId}/extend`, {
      host: "admins.test",
      cookie: vipCookie,
      body: { expiry: { kind: "duration", value: 0, unit: "days" } },
    });
    assert.equal(bad.status, 400);

    const lifetime = await h.req(
      "POST",
      `/api/admin/licenses/${vipId}/extend`,
      {
        host: "admins.test",
        cookie: vipCookie,
        body: { expiry: { kind: "lifetime" } },
      },
    );
    assert.equal(lifetime.status, 200);
    const lic = lifetime.json.license as LicenseInfo;
    assert.equal(lic.lifetime, true);
    assert.equal(lic.expiresAt, null);
    const check = await h.req("POST", "/api/setup/check", {
      body: { code: vipCode, ip: "203.0.113.60" },
    });
    assert.equal(check.json.valid, true);
    assert.equal(check.json.lifetime, true);
  });

  it("edit admin tidak mereset masa aktif bila durasi tidak diubah", async () => {
    const accountCookie = await registerAccount(h, "durasi");
    const created = await h.req("POST", "/api/public/licenses", {
      cookie: accountCookie,
      body: {
        ip: "203.0.113.61",
        clientName: "durasi",
        plan: "vip",
        method: "custom",
        fqdn: "durasi.own.web.id",
        expiry: { kind: "duration", value: 15, unit: "days" },
      },
    });
    assert.equal(created.status, 201);
    const lic = created.json.license as PublicLicenseResult;
    const lid = (await h.store.getLicenseByIp("203.0.113.61"))!.id;
    const approved = await h.req("POST", `/api/admin/licenses/${lid}/approve`, {
      host: "admins.test",
      cookie: vipCookie,
      body: {},
    });
    const paid = approved.json.license as LicenseInfo;
    const put = await h.req("PUT", `/api/admin/licenses/${lid}`, {
      host: "admins.test",
      cookie: vipCookie,
      body: {
        ip: lic.ip,
        clientName: "durasi",
        plan: "vip",
        method: "custom",
        fqdn: lic.fqdn,
        nsFqdn: lic.nsFqdn,
        notes: "catatan baru",
        status: "active",
        paid: true,
        paidAmount: 10000,
      },
    });
    assert.equal(put.status, 200);
    const updated = put.json.license as LicenseInfo;
    assert.equal(updated.expiresAt, paid.expiresAt);
    assert.equal(updated.notes, "catatan baru");
  });

  it("login VIP: hanya paket VIP, bisa lihat status dan edit nama klien / subdomain sendiri", async () => {
    const free = await h.req("POST", "/api/public/licenses", {
      body: {
        ip: "203.0.113.62",
        clientName: "gratisan",
        plan: "free",
        method: "custom",
        fqdn: "gratis.own.web.id",
      },
    });
    assert.equal(free.status, 201);
    const freeCode = (free.json.license as PublicLicenseResult).code;
    const freeLogin = await h.req("POST", "/api/public/vip/login", {
      body: { code: freeCode },
    });
    assert.equal(freeLogin.status, 403);

    const login = await h.req("POST", "/api/public/vip/login", {
      body: { code: vipCode },
    });
    assert.equal(login.status, 200);
    assert.ok(login.cookie, "cookie sesi VIP harus ada");
    const session = login.cookie!;
    const me = await h.req("GET", "/api/public/vip/me", { cookie: session });
    assert.equal(me.status, 200);
    assert.equal((me.json.license as { code: string }).code, vipCode);

    const noSession = await h.req("GET", "/api/public/vip/me");
    assert.equal(noSession.status, 401);

    const edit = await h.req("PUT", "/api/public/vip/license", {
      cookie: session,
      body: {
        clientName: "Nama Baru",
        fqdn: "vipbaru.own.web.id",
        nsFqdn: "ns-vipbaru.own.web.id",
      },
    });
    assert.equal(edit.status, 200);
    const edited = edit.json.license as {
      clientName: string;
      fqdn: string;
      nsFqdn: string;
    };
    assert.equal(edited.clientName, "namabaru");
    assert.equal(edited.fqdn, "vipbaru.own.web.id");
    assert.equal(edited.nsFqdn, "ns-vipbaru.own.web.id");

    const badFqdn = await h.req("PUT", "/api/public/vip/license", {
      cookie: session,
      body: { fqdn: "ns-salah.own.web.id" },
    });
    assert.equal(badFqdn.status, 400);

    const logout = await h.req("POST", "/api/public/vip/logout", {
      cookie: session,
    });
    assert.equal(logout.status, 200);
  });

  it("VIP Lifetime: verifikasi admin tidak mengisi tanggal kedaluwarsa", async () => {
    const accountCookie = await registerAccount(h, "seumurhidup");
    const created = await h.req("POST", "/api/public/licenses", {
      cookie: accountCookie,
      body: {
        ip: "203.0.113.63",
        clientName: "seumurhidup",
        plan: "vip",
        method: "managed",
        domain: "own.web.id",
        subdomain: "lifetime",
        expiry: { kind: "lifetime" },
      },
    });
    assert.equal(created.status, 201);
    const lic = created.json.license as PublicLicenseResult;
    assert.equal(lic.lifetime, true);
    assert.equal(lic.paid, false);
    const lid = (await h.store.getLicenseByIp("203.0.113.63"))!.id;
    const approved = await h.req("POST", `/api/admin/licenses/${lid}/approve`, {
      host: "admins.test",
      cookie: vipCookie,
      body: {},
    });
    assert.equal(approved.status, 200);
    const paid = approved.json.license as LicenseInfo;
    assert.equal(paid.lifetime, true);
    assert.equal(paid.expiresAt, null);
    const check = await h.req("POST", "/api/setup/check", {
      body: { code: lic.code, ip: "203.0.113.63" },
    });
    assert.equal(check.json.valid, true);
    assert.equal(check.json.lifetime, true);
  });
});

describe("migrasi hash admin lama", () => {
  it("mengganti hash scrypt dari VPS saat ADMIN_PASSWORD diisi", async () => {
    const h = makeHarness();
    await h.store.setSetting("admin_password_hash", "scrypt$abc$def");
    await h.start();
    try {
      const login = await h.req("POST", "/api/admin/login", {
        host: "admins.test",
        body: { password: "rahasia-admin-123" },
      });
      assert.equal(login.status, 200);
      const stored = await h.store.getSetting("admin_password_hash");
      assert.ok(stored && stored.startsWith("pbkdf2$"));
    } finally {
      await h.stop();
    }
  });
});

describe("akun user, pembayaran, dan default gratis", () => {
  it("gratis tetap bisa dibuat tanpa login, VIP tanpa login ditolak", async () => {
    const h = makeHarness();
    await h.start();
    try {
      const free = await h.req("POST", "/api/public/licenses", {
        body: {
          ip: "203.0.113.70",
          clientName: "Gratis Tanpa Login",
          plan: "free",
          method: "custom",
          fqdn: "gratisan70.own.web.id",
          nsFqdn: "ns-gratisan70.own.web.id",
        },
      });
      assert.equal(free.status, 201);
      assert.equal(
        free.json.license && (free.json.license as PublicLicenseResult).plan,
        "free",
      );

      const vip = await h.req("POST", "/api/public/licenses", {
        body: {
          ip: "203.0.113.71",
          clientName: "vipguest",
          plan: "vip",
          method: "managed",
          domain: "own.web.id",
          subdomain: "vipguest",
          expiry: { kind: "duration", value: 30, unit: "days" },
        },
      });
      assert.equal(vip.status, 401);
    } finally {
      await h.stop();
    }
  });

  it("daftar akun langsung aktif, login, me, ganti password, logout", async () => {
    const h = makeHarness();
    await h.start();
    try {
      const reg = await h.req("POST", "/api/public/account/register", {
        body: { username: "Dendi Kusnandi 88", password: "password-kuat-1" },
      });
      assert.equal(reg.status, 201);
      const account = reg.json.account as { username: string; status: string };
      assert.equal(account.username, "dendikusnandi88");
      assert.equal(account.status, "active");
      const cookie = reg.cookie!;

      const dup = await h.req("POST", "/api/public/account/register", {
        body: { username: "dendikusnandi88", password: "password-kuat-1" },
      });
      assert.equal(dup.status, 409);

      const me = await h.req("GET", "/api/public/account/me", { cookie });
      assert.equal(me.status, 200);
      assert.equal(
        (me.json.account as { username: string }).username,
        "dendikusnandi88",
      );

      const badLogin = await h.req("POST", "/api/public/account/login", {
        body: { username: "dendikusnandi88", password: "salah-password" },
      });
      assert.equal(badLogin.status, 401);

      const login = await h.req("POST", "/api/public/account/login", {
        body: { username: "dendikusnandi88", password: "password-kuat-1" },
      });
      assert.equal(login.status, 200);
      assert.ok(login.cookie);

      const changed = await h.req("PUT", "/api/public/account/password", {
        cookie,
        body: { current: "password-kuat-1", next: "password-baru-2" },
      });
      assert.equal(changed.status, 200);
      const oldPass = await h.req("POST", "/api/public/account/login", {
        body: { username: "dendikusnandi88", password: "password-kuat-1" },
      });
      assert.equal(oldPass.status, 401);
      const newPass = await h.req("POST", "/api/public/account/login", {
        body: { username: "dendikusnandi88", password: "password-baru-2" },
      });
      assert.equal(newPass.status, 200);

      const logout = await h.req("POST", "/api/public/account/logout", {
        cookie,
      });
      assert.equal(logout.status, 200);
      const afterLogout = await h.req("GET", "/api/public/account/me", {
        cookie,
      });
      assert.equal(afterLogout.status, 200);
    } finally {
      await h.stop();
    }
  });

  it("VIP terhubung ke akun: kirim pembayaran, admin verifikasi, lalu ajukan perpanjangan", async () => {
    const h = makeHarness();
    await h.start();
    try {
      const cookie = await registerAccount(h, "pelangganvip");
      const adminCookie = await loginAdmin(h);
      const meta = await h.req("GET", "/api/meta", { cookie });
      assert.equal(meta.status, 200);
      const methods = meta.json.paymentMethods as PaymentMethodInfo[];
      assert.equal(methods.length, 1);
      assert.equal(methods[0]!.type, "qris");
      assert.equal(methods[0]!.imageUrl, "/payment/qris.png");
      assert.equal(methods[0]!.accountName, "DENDI ID CELL, KASOKANDEL");

      const created = await h.req("POST", "/api/public/licenses", {
        cookie,
        body: {
          ip: "203.0.113.80",
          clientName: "pelangganvip",
          plan: "vip",
          method: "managed",
          domain: "own.web.id",
          subdomain: "pelangganvip",
          expiry: { kind: "duration", value: 30, unit: "days" },
        },
      });
      assert.equal(created.status, 201);
      const lic = created.json.license as PublicLicenseResult;
      assert.equal(lic.paid, false);
      const row = (await h.store.getLicenseByIp("203.0.113.80"))!;
      assert.ok(row.accountId, "lisensi harus terhubung ke akun");
      assert.equal(row.paidAmount, 30 * 5000);

      const submitted = await h.req(
        "POST",
        `/api/public/account/licenses/${row.id}/payment`,
        {
          cookie,
          body: {
            paymentMethodId: methods[0]!.id,
            paymentRef: "DANA 0812xxxx a.n pelanggan",
          },
        },
      );
      assert.equal(submitted.status, 200);
      const submittedLic = submitted.json.license as LicenseInfo;
      assert.equal(submittedLic.paymentMethodId, methods[0]!.id);
      assert.ok(submittedLic.paymentSubmittedAt);

      const approved = await h.req(
        "POST",
        `/api/admin/licenses/${row.id}/approve`,
        {
          host: "admins.test",
          cookie: adminCookie,
          body: { paidAmount: 150000 },
        },
      );
      assert.equal(approved.status, 200);
      const activeLic = approved.json.license as LicenseInfo;
      assert.equal(activeLic.paid, true);
      assert.equal(activeLic.paidAmount, 150000);

      const renew = await h.req(
        "POST",
        `/api/public/account/licenses/${row.id}/payment`,
        {
          cookie,
          body: {
            paymentMethodId: methods[0]!.id,
            paymentRef: "QRIS 31 Des",
            expiry: { kind: "duration", value: 7, unit: "days" },
          },
        },
      );
      assert.equal(renew.status, 200);
      const renewLic = renew.json.license as LicenseInfo;
      assert.ok(renewLic.renewal);
      assert.equal(renewLic.renewal!.value, 7);
      assert.equal(renewLic.renewal!.amount, 7 * 5000);

      const before = Date.parse(renewLic.expiresAt!);
      const extended = await h.req(
        "POST",
        `/api/admin/licenses/${row.id}/extend`,
        {
          host: "admins.test",
          cookie: adminCookie,
          body: { expiry: { kind: "duration", value: 7, unit: "days" } },
        },
      );
      assert.equal(extended.status, 200);
      const extendedLic = extended.json.license as LicenseInfo;
      assert.equal(extendedLic.renewal, null);
      assert.equal(Date.parse(extendedLic.expiresAt!), before + 7 * 86400000);
    } finally {
      await h.stop();
    }
  });

  it("admin kelola akun, metode pembayaran, dan default gratis", async () => {
    const h = makeHarness();
    await h.start();
    try {
      const adminCookie = await loginAdmin(h);

      const createdAccount = await h.req("POST", "/api/admin/accounts", {
        host: "admins.test",
        cookie: adminCookie,
        body: {
          username: "klienadmin",
          password: "password-klien-1",
          notes: "VIP",
        },
      });
      assert.equal(createdAccount.status, 201);
      const account = createdAccount.json.account as {
        id: number;
        username: string;
      };
      assert.equal(account.username, "klienadmin");

      const suspend = await h.req("PUT", `/api/admin/accounts/${account.id}`, {
        host: "admins.test",
        cookie: adminCookie,
        body: { status: "suspended" },
      });
      assert.equal(suspend.status, 200);
      const blockedLogin = await h.req("POST", "/api/public/account/login", {
        body: { username: "klienadmin", password: "password-klien-1" },
      });
      assert.equal(blockedLogin.status, 403);

      const list = await h.req("GET", "/api/admin/accounts", {
        host: "admins.test",
        cookie: adminCookie,
      });
      assert.equal(list.status, 200);
      assert.equal((list.json.accounts as unknown[]).length, 1);

      const addBank = await h.req("POST", "/api/admin/payment-methods", {
        host: "admins.test",
        cookie: adminCookie,
        body: {
          type: "bank",
          name: "BCA",
          accountNumber: "1234567890",
          accountName: "Dendi",
          active: true,
        },
      });
      assert.equal(addBank.status, 201);
      const bank = addBank.json.paymentMethod as PaymentMethodInfo;
      assert.equal(bank.type, "bank");

      const addWallet = await h.req("POST", "/api/admin/payment-methods", {
        host: "admins.test",
        cookie: adminCookie,
        body: { type: "ewallet", name: "DANA", accountNumber: "08123456789" },
      });
      assert.equal(addWallet.status, 201);

      const badType = await h.req("POST", "/api/admin/payment-methods", {
        host: "admins.test",
        cookie: adminCookie,
        body: { type: "crypto", name: "BTC" },
      });
      assert.equal(badType.status, 400);

      const updateBank = await h.req(
        "PUT",
        `/api/admin/payment-methods/${bank.id}`,
        {
          host: "admins.test",
          cookie: adminCookie,
          body: {
            active: false,
            instructions: "Transfer tepat sesuai nominal",
          },
        },
      );
      assert.equal(updateBank.status, 200);
      assert.equal(
        (updateBank.json.paymentMethod as PaymentMethodInfo).active,
        false,
      );

      const publicMethods = await h.req("GET", "/api/public/payment-methods");
      const visible = publicMethods.json.paymentMethods as PaymentMethodInfo[];
      assert.equal(
        visible.some((m) => m.type === "bank"),
        false,
      );
      assert.equal(
        visible.some((m) => m.type === "ewallet"),
        true,
      );

      const settings = await h.req("PUT", "/api/admin/settings", {
        host: "admins.test",
        cookie: adminCookie,
        body: {
          freeEnabled: true,
          freeExpiryValue: 3,
          freeExpiryUnit: "days",
          vipPrices: {
            currency: "IDR",
            prices: { days: 7000, months: 90000 },
            lifetime: 1200000,
          },
        },
      });
      assert.equal(settings.status, 200);
      const meta = await h.req("GET", "/api/meta");
      const pub = meta.json.settings as PublicSettings;
      assert.equal(pub.freeExpiryValue, 3);
      assert.equal(pub.freeExpiryUnit, "days");
      assert.equal(pub.vipPrices.prices.days, 7000);
      assert.equal(pub.vipPrices.lifetime, 1200000);

      const free = await h.req("POST", "/api/public/licenses", {
        body: {
          ip: "203.0.113.90",
          clientName: "tigahari",
          plan: "free",
          method: "custom",
          fqdn: "tigahari.own.web.id",
          nsFqdn: "ns-tigahari.own.web.id",
        },
      });
      assert.equal(free.status, 201);
      const lic = free.json.license as PublicLicenseResult;
      const days =
        (Date.parse(lic.expiresAt!) - Date.parse(lic.createdAt)) / 86400000;
      assert.ok(
        days > 2.9 && days < 3.1,
        `masa aktif gratis harus 3 hari, dapat ${days}`,
      );

      const deleteBank = await h.req(
        "DELETE",
        `/api/admin/payment-methods/${bank.id}`,
        { host: "admins.test", cookie: adminCookie },
      );
      assert.equal(deleteBank.status, 200);
      const deleteAccount = await h.req(
        "DELETE",
        `/api/admin/accounts/${account.id}`,
        { host: "admins.test", cookie: adminCookie },
      );
      assert.equal(deleteAccount.status, 200);
    } finally {
      await h.stop();
    }
  });

  it("free bisa dinonaktifkan admin", async () => {
    const h = makeHarness();
    await h.start();
    try {
      const adminCookie = await loginAdmin(h);
      const off = await h.req("PUT", "/api/admin/settings", {
        host: "admins.test",
        cookie: adminCookie,
        body: { freeEnabled: false },
      });
      assert.equal(off.status, 200);
      const free = await h.req("POST", "/api/public/licenses", {
        body: {
          ip: "203.0.113.91",
          clientName: "tutup",
          plan: "free",
          method: "custom",
          fqdn: "tutup.own.web.id",
          nsFqdn: "ns-tutup.own.web.id",
        },
      });
      assert.equal(free.status, 403);
    } finally {
      await h.stop();
    }
  });
});

describe("kunci dekripsi script sekali pakai (30 menit)", () => {
  const h = makeHarness();
  const ipVps = "203.0.113.10";
  const hdr = (ip: string) => ({ "cf-connecting-ip": ip });
  let code = "";
  let licenseId = 0;

  before(async () => {
    await h.start();
    const created = await h.req("POST", "/api/public/licenses", {
      body: {
        ip: ipVps,
        clientName: "dendi",
        plan: "free",
        method: "custom",
        fqdn: "enskrip.own.web.id",
        nsFqdn: "ns-enskrip.own.web.id",
      },
    });
    assert.equal(created.status, 201);
    code = (created.json.license as PublicLicenseResult).code;
    const lic = await h.store.getLicenseByCode(code);
    assert.ok(lic);
    licenseId = lic.id;
  });

  after(async () => {
    await h.stop();
  });

  it("menerbitkan token 64 hex yang berlaku 30 menit untuk IP lisensi", async () => {
    const before = Date.now();
    const res = await h.req("POST", "/api/setup/unlock/issue", {
      body: { code },
      headers: hdr(ipVps),
    });
    assert.equal(res.status, 200);
    const token = String(res.json.token);
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.equal(res.json.ttlSeconds, 1800);
    const expiresAt = Date.parse(String(res.json.expiresAt));
    assert.ok(expiresAt >= before + 29 * 60_000);
    assert.ok(expiresAt <= Date.now() + 31 * 60_000);
  });

  it("menolak permintaan dari IP lain, kode salah format, dan kode tak dikenal", async () => {
    const otherIp = await h.req("POST", "/api/setup/unlock/issue", {
      body: { code },
      headers: hdr("198.51.100.7"),
    });
    assert.equal(otherIp.status, 403);

    const bad = await h.req("POST", "/api/setup/unlock/issue", {
      body: { code: "bukan-kode" },
      headers: hdr("198.51.100.8"),
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.field, "code");

    const unknown = await h.req("POST", "/api/setup/unlock/issue", {
      body: { code: "DRS-AAAA-BBBB-CCCC" },
      headers: hdr("198.51.100.9"),
    });
    assert.equal(unknown.status, 404);
  });

  it("route unlock tetap dilayani di host tak dikenal (agar bisa diuji sebelum DNS pindah)", async () => {
    const res = await h.req("POST", "/api/setup/unlock/issue", {
      host: "host-baru.test",
      body: { code: "bukan-kode" },
      headers: hdr("198.51.100.10"),
    });
    assert.equal(res.status, 400);
  });

  it("mengembalikan kunci rilis terbalut token, sekali pakai, terikat IP", async () => {
    const issued = await h.req("POST", "/api/setup/unlock/issue", {
      body: { code },
      headers: hdr(ipVps),
    });
    assert.equal(issued.status, 200);
    const token = String(issued.json.token);

    const wrongIp = await h.req("POST", "/api/setup/unlock/key", {
      body: { token },
      headers: hdr("198.51.100.11"),
    });
    assert.equal(wrongIp.status, 403);

    const malformed = await h.req("POST", "/api/setup/unlock/key", {
      body: { token: "zzz" },
      headers: hdr(ipVps),
    });
    assert.equal(malformed.status, 400);

    const missing = await h.req("POST", "/api/setup/unlock/key", {
      body: { token: "f".repeat(64) },
      headers: hdr(ipVps),
    });
    assert.equal(missing.status, 404);

    const ok = await h.req("POST", "/api/setup/unlock/key", {
      body: { token },
      headers: hdr(ipVps),
    });
    assert.equal(ok.status, 200);
    const blob = Buffer.from(String(ok.json.wrappedKey), "base64");
    assert.equal(blob.length, 64, "16 byte IV + 48 byte ciphertext");
    const decipher = createDecipheriv(
      "aes-256-cbc",
      Buffer.from(token, "hex"),
      blob.subarray(0, 16),
    );
    const raw = Buffer.concat([
      decipher.update(blob.subarray(16)),
      decipher.final(),
    ]);
    assert.equal(raw.toString("hex"), FIXTURE_KEY_HEX);

    const replay = await h.req("POST", "/api/setup/unlock/key", {
      body: { token },
      headers: hdr(ipVps),
    });
    assert.equal(replay.status, 410);
    assert.match(String(replay.json.error), /sudah dipakai/);
  });

  it("menolak token kedaluwarsa", async () => {
    const token = "a".repeat(64);
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await h.store.createUnlockToken({
      licenseId,
      tokenHash,
      ip: ipVps,
      nowMs: Date.now() - 31 * 60_000,
      expiresAtMs: Date.now() - 60_000,
    });
    const res = await h.req("POST", "/api/setup/unlock/key", {
      body: { token },
      headers: hdr(ipVps),
    });
    assert.equal(res.status, 410);
    assert.match(String(res.json.error), /kedaluwarsa/);
  });

  it("menolak pembukaan kunci jika lisensi dicabut setelah token terbit", async () => {
    const issued = await h.req("POST", "/api/setup/unlock/issue", {
      body: { code },
      headers: hdr(ipVps),
    });
    assert.equal(issued.status, 200);
    const token = String(issued.json.token);

    const adminCookie = await loginAdmin(h);
    const revoked = await h.req(
      "POST",
      `/api/admin/licenses/${licenseId}/status`,
      {
        host: "admins.test",
        cookie: adminCookie,
        body: { status: "revoked" },
      },
    );
    assert.equal(revoked.status, 200);

    const res = await h.req("POST", "/api/setup/unlock/key", {
      body: { token },
      headers: hdr(ipVps),
    });
    assert.equal(res.status, 403);

    const reissue = await h.req("POST", "/api/setup/unlock/issue", {
      body: { code },
      headers: hdr(ipVps),
    });
    assert.equal(reissue.status, 403);
  });

  it("503 jika kunci rilis belum diatur di server", async () => {
    const saved = h.config.scriptKey;
    h.config.scriptKey = "";
    try {
      const res = await h.req("POST", "/api/setup/unlock/issue", {
        body: { code },
        headers: hdr("198.51.100.30"),
      });
      assert.equal(res.status, 503);
    } finally {
      h.config.scriptKey = saved;
    }
  });

  it("membatasi 10 permintaan per 10 menit per IP", async () => {
    const ip = "198.51.100.20";
    let last = 400;
    for (let i = 0; i < 11; i += 1) {
      const res = await h.req("POST", "/api/setup/unlock/issue", {
        body: { code: "bukan-kode" },
        headers: hdr(ip),
      });
      last = res.status;
    }
    assert.equal(last, 429);
  });
});

describe("saldo akun, top up, dan bayar VIP pakai saldo", () => {
  const h = makeHarness();
  let accountCookie = "";
  let accountId = 0;
  let adminCookie = "";
  let vipCode = "";
  let vipId = 0;

  before(async () => {
    await h.start();
    accountCookie = await registerAccount(h, "walletuser");
    const me = await h.req("GET", "/api/public/account/me", {
      cookie: accountCookie,
    });
    accountId = (me.json.account as { id: number }).id;
    adminCookie = await loginAdmin(h);
    const created = await h.req("POST", "/api/public/licenses", {
      cookie: accountCookie,
      body: {
        ip: "203.0.113.77",
        clientName: "Wallet User",
        plan: "vip",
        method: "managed",
        domain: "own.web.id",
        subdomain: "wallet",
        expiry: { kind: "duration", value: 1, unit: "months" },
      },
    });
    assert.equal(created.status, 201);
    vipCode = (created.json.license as PublicLicenseResult).code;
    vipId = (await h.store.getLicenseByIp("203.0.113.77"))!.id;
  });

  after(async () => {
    await h.stop();
  });

  it("menolak top up di bawah minimal dan di atas batas", async () => {
    const low = await h.req("POST", "/api/public/topups", {
      cookie: accountCookie,
      body: { amount: 5000 },
    });
    assert.equal(low.status, 400);
    const high = await h.req("POST", "/api/public/topups", {
      cookie: accountCookie,
      body: { amount: 20_000_000 },
    });
    assert.equal(high.status, 400);
  });

  it("top up pending tidak menambah saldo; disetujui admin baru masuk", async () => {
    const req = await h.req("POST", "/api/public/topups", {
      cookie: accountCookie,
      body: { amount: 50_000, note: "transfer QRIS" },
    });
    assert.equal(req.status, 201);
    const topup = req.json.topup as { id: number; status: string };
    assert.equal(topup.status, "pending");

    const before = await h.req("GET", "/api/public/topups", {
      cookie: accountCookie,
    });
    assert.equal(before.json.balance, 0);

    const list = await h.req("GET", "/api/admin/topups?status=pending", {
      host: "admins.test",
      cookie: adminCookie,
    });
    assert.equal(list.status, 200);
    assert.ok(
      (list.json.topups as { id: number }[]).some((t) => t.id === topup.id),
    );

    const approve = await h.req(
      "POST",
      `/api/admin/topups/${topup.id}/approve`,
      { host: "admins.test", cookie: adminCookie },
    );
    assert.equal(approve.status, 200);
    assert.equal((approve.json.topup as { status: string }).status, "approved");

    const again = await h.req("POST", `/api/admin/topups/${topup.id}/approve`, {
      host: "admins.test",
      cookie: adminCookie,
    });
    assert.equal(again.status, 409, "tidak boleh dobel setujui");

    const after = await h.req("GET", "/api/public/topups", {
      cookie: accountCookie,
    });
    assert.equal(after.json.balance, 50_000);
  });

  it("top up ditolak tidak menambah saldo", async () => {
    const req = await h.req("POST", "/api/public/topups", {
      cookie: accountCookie,
      body: { amount: 25_000 },
    });
    assert.equal(req.status, 201);
    const id = (req.json.topup as { id: number }).id;
    const reject = await h.req("POST", `/api/admin/topups/${id}/reject`, {
      host: "admins.test",
      cookie: adminCookie,
    });
    assert.equal(reject.status, 200);
    const mine = await h.req("GET", "/api/public/topups", {
      cookie: accountCookie,
    });
    assert.equal(mine.json.balance, 50_000);
  });

  it("bayar perpanjangan dengan saldo: kurang ditolak, cukup langsung aktif dan saldo berkurang", async () => {
    // Aktifkan dulu lisensi VIP (belum bayar tidak bisa login).
    await h.store.updateLicense(vipId, {
      paid: true,
      paidAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
    });
    const login = await h.req("POST", "/api/public/vip/login", {
      body: { code: vipCode },
    });
    assert.equal(login.status, 200);
    const vipCookie = login.cookie!;

    // 1 bulan = Rp150.000, saldo cuma 50.000.
    const poor = await h.req("POST", "/api/public/vip/pay-balance", {
      cookie: vipCookie,
      body: { expiry: { kind: "duration", value: 1, unit: "months" } },
    });
    assert.equal(poor.status, 400);
    assert.match(String(poor.json.error), /Saldo tidak cukup/);

    // Admin tambah saldo manual +200.000 → total 250.000.
    const adjust = await h.req(
      "POST",
      `/api/admin/accounts/${accountId}/balance`,
      {
        host: "admins.test",
        cookie: adminCookie,
        body: { delta: 200_000 },
      },
    );
    assert.equal(adjust.status, 200);
    assert.equal((adjust.json.account as { balance: number }).balance, 250_000);

    const before = (await h.store.getLicenseById(vipId))!;
    const beforeEnd = Date.parse(before.expiresAt!);
    const paid = await h.req("POST", "/api/public/vip/pay-balance", {
      cookie: vipCookie,
      body: { expiry: { kind: "duration", value: 1, unit: "months" } },
    });
    assert.equal(paid.status, 200);
    const paidBalance = Number(paid.json.balance);
    assert.ok(paidBalance < 250_000, "saldo harus berkurang");
    assert.ok(
      (await h.store.getAccountBalance(accountId)) === paidBalance,
      "saldo tersimpan sama dengan respons",
    );
    const after = (await h.store.getLicenseById(vipId))!;
    assert.ok(
      Date.parse(after.expiresAt!) > beforeEnd + 27 * 86400_000,
      "masa aktif harus bertambah 1 bulan",
    );
  });

  it("bayar Lifetime pakai saldo mengubah lisensi jadi lifetime", async () => {
    const balanceBefore = await h.store.getAccountBalance(accountId);
    await h.req("POST", `/api/admin/accounts/${accountId}/balance`, {
      host: "admins.test",
      cookie: adminCookie,
      body: { delta: 2_000_000 },
    });
    const login = await h.req("POST", "/api/public/vip/login", {
      body: { code: vipCode },
    });
    const vipCookie = login.cookie!;
    const paid = await h.req("POST", "/api/public/vip/pay-balance", {
      cookie: vipCookie,
      body: { expiry: { kind: "lifetime" } },
    });
    assert.equal(paid.status, 200);
    const afterBalance = Number(paid.json.balance);
    assert.ok(
      afterBalance < balanceBefore + 2_000_000,
      "saldo harus terpotong harga Lifetime",
    );
    assert.equal(afterBalance, await h.store.getAccountBalance(accountId));
    const lic = (await h.store.getLicenseById(vipId))!;
    assert.equal(lic.lifetime, true);
    assert.equal(lic.expiresAt, null);
  });
});
