import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { after, before, describe, it } from "node:test";
import type { AddressInfo } from "node:net";

/**
 * Uji sisi VPS (plain/menu/license-check) terhadap server lisensi lokal:
 * - perubahan masa aktif dari admin langsung terlihat di cek berikutnya (realtime)
 * - cache hanya berlaku 1 detik, jadi menu tidak pernah memakai data lama
 * - state (/etc/xray/license.env) ikut diperbarui dengan masa aktif terbaru
 */
const SCRIPT = path.resolve(
  import.meta.dirname,
  "..",
  "..",
  "plain",
  "menu",
  "license-check",
);

interface ServerState {
  valid: boolean;
  lifetime: boolean;
  expiresAt: string | null;
  plan: string;
  clientName: string;
  reason: string;
  message: string;
}

describe("lisensi VPS realtime (cache 1 detik + sinkron state)", () => {
  let server: http.Server;
  let port = 0;
  let calls = 0;
  const state: ServerState = {
    valid: true,
    lifetime: false,
    expiresAt: new Date(Date.now() + 3 * 86400_000).toISOString(),
    plan: "free",
    clientName: "lama",
    reason: "ok",
    message: "",
  };
  let dir = "";

  before(async () => {
    server = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/api/setup/check") {
        calls += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(state));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    port = (server.address() as AddressInfo).port;
  });

  after(async () => {
    server.close();
    await once(server, "close");
  });

  function freshDir(): string {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "lisensi-vps-test-"));
    return dir;
  }

  function statePath(): string {
    return path.join(dir, "license.env");
  }

  function writeState(expires: string): void {
    fs.writeFileSync(
      statePath(),
      [
        "LICENSE_CODE='DRS-TEST-TEST-TEST'",
        `LICENSE_API='http://127.0.0.1:${port}'`,
        "LICENSE_CLIENT='lama'",
        "LICENSE_PLAN='free'",
        `LICENSE_EXPIRES='${expires}'`,
        "LICENSE_LIFETIME='0'",
      ].join("\n") + "\n",
    );
  }

  async function runCheck() {
    const script = [
      '. "$LICENSE_CHECK_FILE"',
      "rc=0",
      "license_check || rc=$?",
      'printf "RC=%s|EXP=%s|LIFE=%s|PLAN=%s|CLIENT=%s|REASON=%s\\n" "$rc" "$LIC_EXPIRES" "$LIC_LIFETIME" "$LIC_PLAN" "$LIC_CLIENT" "$LIC_REASON"',
    ].join("\n");
    const child = spawn("bash", ["-c", script], {
      env: {
        ...process.env,
        LICENSE_CHECK_FILE: SCRIPT,
        LICENSE_STATE: statePath(),
        LICENSE_CACHE: path.join(dir, "license.cache"),
        LICENSE_LOCK_STATE: path.join(dir, "license.lockstate"),
        LICENSE_IP_FILE: path.join(dir, "ip"),
        LICENSE_IP: "203.0.113.10",
        NO_PROXY: "127.0.0.1,localhost",
        no_proxy: "127.0.0.1,localhost",
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => (stdout += c.toString("utf8")));
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString("utf8")));
    const exitCode = await new Promise<number | null>((resolve) => {
      child.on("close", resolve);
    });
    assert.equal(exitCode, 0, stderr);
    const line = stdout.trim().split("\n").pop() ?? "";
    const pick = (key: string) =>
      line.match(new RegExp(`(?:^|\\|)${key}=([^|]*)`))?.[1] ?? "";
    return {
      rc: Number(pick("RC")),
      expires: pick("EXP"),
      lifetime: pick("LIFE"),
      plan: pick("PLAN"),
      client: pick("CLIENT"),
      reason: pick("REASON"),
    };
  }

  it("memakai masa aktif terbaru dari server, bukan nilai saat daftar", async () => {
    freshDir();
    calls = 0;
    const registrationExpiry = new Date(
      Date.now() + 7 * 86400_000,
    ).toISOString();
    const adminExpiry = new Date(Date.now() + 5 * 60_000).toISOString();
    writeState(registrationExpiry);
    state.valid = true;
    state.lifetime = false;
    state.expiresAt = adminExpiry;
    state.plan = "vip";
    state.clientName = "dendikusnawi";

    const r = await runCheck();
    assert.equal(r.rc, 0);
    assert.equal(r.expires, adminExpiry);
    assert.equal(r.plan, "vip");
    assert.equal(r.client, "dendikusnawi");
    assert.equal(calls, 1);
    const saved = fs.readFileSync(statePath(), "utf8");
    assert.ok(saved.includes(`LICENSE_EXPIRES='${adminExpiry}'`));
    assert.ok(saved.includes("LICENSE_PLAN='vip'"));
  });

  it("cache hanya 1 detik: setelahnya cek lagi ke server dan langsung melihat perpanjangan", async () => {
    freshDir();
    calls = 0;
    state.valid = false;
    state.lifetime = false;
    state.expiresAt = new Date(Date.now() - 60_000).toISOString();
    state.reason = "expired";
    state.message = "Masa aktif lisensi sudah habis.";
    writeState(state.expiresAt);

    // Server menyatakan kedaluwarsa.
    const first = await runCheck();
    assert.equal(first.rc, 1);
    assert.equal(first.reason, "expired");
    assert.equal(calls, 1);

    // Masih dalam 1 detik: pakai cache (tidak memanggil server lagi).
    const cached = await runCheck();
    assert.equal(cached.rc, 1);
    assert.equal(cached.reason, "expired");
    assert.equal(calls, 1);

    // Admin memperpanjang lisensi; setelah cache lewat, cek berikutnya langsung valid.
    state.valid = true;
    state.reason = "ok";
    state.expiresAt = new Date(Date.now() + 30 * 86400_000).toISOString();
    await new Promise((resolve) => setTimeout(resolve, 2200));
    const renewed = await runCheck();
    assert.equal(renewed.rc, 0);
    assert.equal(renewed.expires, state.expiresAt);
    assert.equal(calls, 2);
  });

  it("lisensi lifetime dari server langsung ditulis ke state", async () => {
    freshDir();
    calls = 0;
    state.valid = true;
    state.lifetime = true;
    state.expiresAt = null;
    state.reason = "ok";
    writeState("");
    const r = await runCheck();
    assert.equal(r.rc, 0);
    assert.equal(r.lifetime, "1");
    const saved = fs.readFileSync(statePath(), "utf8");
    assert.ok(saved.includes("LICENSE_LIFETIME='1'"));
  });
});
