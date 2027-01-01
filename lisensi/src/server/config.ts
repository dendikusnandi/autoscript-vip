import fs from "node:fs";
import path from "node:path";

export interface Config {
  port: number;
  bindHost: string;
  dataDir: string;
  dbPath: string;
  webDist: string;
  userHost: string;
  adminHost: string;
  cookieSecure: boolean;
  sessionSecret: string;
  adminPassword: string;
  cfApiToken: string;
  cfAuthEmail: string;
  cfApiKey: string;
  scriptKey: string;
  simulate: boolean;
  devDual: boolean;
  seedDomains: string[];
  hostModes: Record<string, HostMode>;
}

export type HostMode = "user" | "admin";

const LOCAL_ADMIN_HOSTS = ["admin.localhost"];
const LOCAL_USER_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"];

function envBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  return (
    value === "1" ||
    value.toLowerCase() === "true" ||
    value.toLowerCase() === "yes"
  );
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const simulate = envBool(env.LICENSE_SIMULATE, false);
  const dataDir = env.LICENSE_DATA_DIR || "/var/lib/autoscript-license";
  const userHost = (env.LICENSE_USER_HOST || "user.own.web.id").toLowerCase();
  const adminHost = (
    env.LICENSE_ADMIN_HOST || "admins.own.web.id"
  ).toLowerCase();
  const hostModes: Record<string, HostMode> = {
    [userHost]: "user",
    [adminHost]: "admin",
  };
  const allowLocal = envBool(env.LICENSE_ALLOW_LOCAL_HOSTS, simulate);
  if (allowLocal) {
    for (const host of LOCAL_ADMIN_HOSTS) hostModes[host] = "admin";
    for (const host of LOCAL_USER_HOSTS) hostModes[host] = "user";
  }
  return {
    port: Number(env.SERVER_PORT || env.LICENSE_PORT || 8090),
    bindHost: env.LICENSE_HOST || "127.0.0.1",
    dataDir,
    dbPath: env.LICENSE_DB_PATH || path.join(dataDir, "license.db"),
    webDist: env.LICENSE_WEB_DIST || path.resolve(process.cwd(), "dist/web"),
    userHost,
    adminHost,
    cookieSecure: envBool(env.LICENSE_COOKIE_SECURE, true),
    sessionSecret: env.LICENSE_SESSION_SECRET || "",
    adminPassword: env.LICENSE_ADMIN_PASSWORD || "",
    cfApiToken: env.LICENSE_CF_API_TOKEN || env.CLOUDFLARE_API_TOKEN || "",
    cfAuthEmail: env.LICENSE_CF_AUTH_EMAIL || "",
    cfApiKey:
      env.LICENSE_CF_API_KEY || readSecretFile(env.LICENSE_CF_API_KEY_FILE),
    scriptKey: env.LICENSE_SCRIPT_KEY || "",
    simulate,
    devDual: simulate && allowLocal,
    seedDomains: (
      env.LICENSE_SEED_DOMAINS ||
      "own.web.id,dendikusnandi.my.id,dendikusnandi.tech"
    )
      .split(",")
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean),
    hostModes,
  };
}

function readSecretFile(filePath: string | undefined): string {
  if (!filePath) return "";
  try {
    return fs.readFileSync(filePath, "utf8").trim();
  } catch {
    return "";
  }
}

export function hasCloudflareAuth(config: Config): boolean {
  return Boolean(config.cfApiToken || (config.cfAuthEmail && config.cfApiKey));
}
