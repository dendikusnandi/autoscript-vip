import { bootstrapStore, handleRequest, type AppDeps } from "./app.js";
import {
  HttpCloudflareClient,
  SimulatedCloudflareClient,
  type CfClient,
} from "./cloudflare.js";
import type { Config, HostMode } from "./config.js";
import { fromD1, type D1DatabaseLike } from "./db.js";
import { Store } from "./store.js";

export interface AssetsFetcher {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  DB: D1DatabaseLike;
  ASSETS?: AssetsFetcher;
  CF_API_TOKEN?: string;
  CF_AUTH_EMAIL?: string;
  CF_API_KEY?: string;
  SCRIPT_KEY?: string;
  SESSION_SECRET?: string;
  ADMIN_PASSWORD?: string;
  SIMULATE?: string;
  SEED_DOMAINS?: string;
  USER_HOST?: string;
  ADMIN_HOST?: string;
  ALLOW_LOCAL_HOSTS?: string;
  COOKIE_SECURE?: string;
}

const LOCAL_ADMIN_HOSTS = ["admin.localhost"];
const LOCAL_USER_HOSTS = ["localhost", "127.0.0.1"];

function truthy(value: string | undefined): boolean {
  return (
    value === "1" ||
    value?.toLowerCase() === "true" ||
    value?.toLowerCase() === "yes"
  );
}

export function configFromEnv(env: Env): Config {
  const simulate = truthy(env.SIMULATE);
  const userHost = (env.USER_HOST || "user.own.web.id").toLowerCase();
  const adminHost = (env.ADMIN_HOST || "").trim().toLowerCase();
  const hostModes: Record<string, HostMode> = { [userHost]: "user" };
  if (adminHost) hostModes[adminHost] = "admin";
  if (truthy(env.ALLOW_LOCAL_HOSTS)) {
    for (const host of LOCAL_ADMIN_HOSTS) hostModes[host] = "admin";
    for (const host of LOCAL_USER_HOSTS) hostModes[host] = "user";
  }
  return {
    port: 0,
    bindHost: "",
    dataDir: "",
    dbPath: "",
    webDist: "",
    userHost,
    adminHost,
    cookieSecure:
      env.COOKIE_SECURE === undefined ? true : truthy(env.COOKIE_SECURE),
    sessionSecret: env.SESSION_SECRET || "",
    adminPassword: env.ADMIN_PASSWORD || "",
    cfApiToken: env.CF_API_TOKEN || "",
    cfAuthEmail: env.CF_AUTH_EMAIL || "",
    cfApiKey: env.CF_API_KEY || "",
    scriptKey: env.SCRIPT_KEY || "",
    simulate,
    devDual: simulate && truthy(env.ALLOW_LOCAL_HOSTS),
    seedDomains: (
      env.SEED_DOMAINS || "own.web.id,dendikusnandi.my.id,dendikusnandi.tech"
    )
      .split(",")
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean),
    hostModes,
  };
}

function depsFromEnv(env: Env): AppDeps {
  const config = configFromEnv(env);
  const store = new Store(fromD1(env.DB));
  const cf: CfClient = config.simulate
    ? new SimulatedCloudflareClient()
    : new HttpCloudflareClient({
        token: config.cfApiToken || undefined,
        email: config.cfAuthEmail || undefined,
        authKey: config.cfApiKey || undefined,
      });
  return { config, store, cf };
}

let bootstrappedFor: Env | null = null;
let bootstrapping: Promise<void> | null = null;

async function ensureBootstrap(deps: AppDeps, env: Env): Promise<void> {
  if (bootstrappedFor === env) return;
  if (!bootstrapping) {
    bootstrapping = bootstrapStore(deps.config, deps.store, deps.cf)
      .then(() => {
        bootstrappedFor = env;
      })
      .finally(() => {
        bootstrapping = null;
      });
  }
  await bootstrapping;
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api")) {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response(
        JSON.stringify({ ok: true, service: "autoscript-license" }),
        {
          status: 200,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        },
      );
    }
    const deps = depsFromEnv(env);
    try {
      await ensureBootstrap(deps, env);
      return await handleRequest(request, deps);
    } catch (err) {
      console.error(err);
      return new Response(
        JSON.stringify({ ok: false, error: "Terjadi kesalahan di server." }),
        {
          status: 500,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          },
        },
      );
    }
  },
};

export default worker;
