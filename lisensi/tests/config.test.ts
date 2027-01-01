import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleRequest, type AppDeps } from "../src/server/app.js";
import { loadConfig } from "../src/server/config.js";
import { configFromEnv } from "../src/server/worker.js";

describe("host panel admin privat", () => {
  it("config server tidak punya host admin bawaan", () => {
    const cfg = loadConfig({});
    assert.equal(cfg.adminHost, "");
    assert.deepEqual(cfg.hostModes, { "user.own.web.id": "user" });
  });

  it("host admin hanya aktif bila LICENSE_ADMIN_HOST diisi", () => {
    const cfg = loadConfig({ LICENSE_ADMIN_HOST: "Panel.Rahasia.test" });
    assert.equal(cfg.adminHost, "panel.rahasia.test");
    assert.equal(cfg.hostModes["panel.rahasia.test"], "admin");
    assert.equal(cfg.hostModes["user.own.web.id"], "user");
  });

  it("config Worker tidak punya host admin bawaan", () => {
    const cfg = configFromEnv({});
    assert.equal(cfg.adminHost, "");
    assert.deepEqual(cfg.hostModes, { "user.own.web.id": "user" });
  });

  it("Worker mengenali host admin dari ADMIN_HOST", () => {
    const cfg = configFromEnv({ ADMIN_HOST: "Panel.Rahasia.test" });
    assert.equal(cfg.adminHost, "panel.rahasia.test");
    assert.equal(cfg.hostModes["panel.rahasia.test"], "admin");
  });

  it("endpoint admin ditolak 404 pada host yang tidak dikonfigurasi", async () => {
    const cfg = loadConfig({ LICENSE_USER_HOST: "user.test" });
    const res = await handleRequest(
      new Request("https://panel.rahasia.test/api/admin/login", {
        method: "POST",
        body: "{}",
        headers: { "content-type": "application/json" },
      }),
      { config: cfg } as unknown as AppDeps,
    );
    assert.equal(res.status, 404);
  });
});
