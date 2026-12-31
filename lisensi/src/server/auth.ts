export const SESSION_COOKIE = "lisensi_session";
export const VIP_SESSION_COOKIE = "lisensi_vip";
export const ACCOUNT_COOKIE = "lisensi_account";
export const ACCOUNT_SESSION_DAYS = 30;

export interface AuthDeps {
  sessionSecret: string;
  cookieSecure: boolean;
}

const encoder = new TextEncoder();
const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_MAX_ITERATIONS = 2_000_000;

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function base64UrlDecode(text: string): Uint8Array<ArrayBuffer> {
  const padded =
    text.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

async function derivePbkdf2(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  bits: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const buf = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    key,
    bits,
  );
  return new Uint8Array(buf);
}

/** Format: pbkdf2$<iterasi>$<salt hex>$<hash hex>. Memakai WebCrypto agar jalan di Cloudflare Workers. */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePbkdf2(password, salt, PBKDF2_ITERATIONS, 256);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toHex(salt)}$${toHex(hash)}`;
}

const PBKDF2_HASH_PATTERN = /^pbkdf2\$(\d+)\$([0-9a-f]+)\$([0-9a-f]+)$/i;

/** True bila hash memakai format Worker (pbkdf2); hash lama dari VPS (scrypt) harus diganti. */
export function isSupportedPasswordHash(stored: string): boolean {
  return PBKDF2_HASH_PATTERN.test(stored);
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const match = PBKDF2_HASH_PATTERN.exec(stored);
  if (!match) return false;
  const iterations = Number(match[1]);
  const salt = fromHex(match[2] ?? "");
  const expected = fromHex(match[3] ?? "");
  if (
    !Number.isInteger(iterations) ||
    iterations < 1000 ||
    iterations > PBKDF2_MAX_ITERATIONS ||
    !salt ||
    !expected
  ) {
    return false;
  }
  const candidate = await derivePbkdf2(
    password,
    salt,
    iterations,
    expected.length * 8,
  );
  return bytesEqual(candidate, expected);
}

async function sign(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(data));
  return base64UrlEncode(new Uint8Array(sig));
}

export async function createSessionToken(
  secret: string,
  days: number,
): Promise<string> {
  const payload = base64UrlEncode(
    encoder.encode(JSON.stringify({ exp: Date.now() + days * 86400000 })),
  );
  const signature = await sign(secret, payload);
  return `${payload}.${signature}`;
}

export async function verifySessionToken(
  secret: string,
  token: string,
): Promise<boolean> {
  if (!secret || !token) return false;
  const idx = token.lastIndexOf(".");
  if (idx <= 0) return false;
  const payload = token.slice(0, idx);
  const signature = token.slice(idx + 1);
  const expected = await sign(secret, payload);
  if (!bytesEqual(encoder.encode(signature), encoder.encode(expected)))
    return false;
  try {
    const data = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(payload)),
    ) as { exp?: unknown };
    return typeof data.exp === "number" && data.exp > Date.now();
  } catch {
    return false;
  }
}

export function parseCookies(
  header: string | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(value);
      } catch {
        out[key] = value;
      }
    }
  }
  return out;
}

export function sessionCookie(token: string, deps: AuthDeps): string {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${5 * 86400}`,
  ];
  if (deps.cookieSecure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie(deps: AuthDeps): string {
  const parts = [
    `${SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (deps.cookieSecure) parts.push("Secure");
  return parts.join("; ");
}

export async function isAuthenticated(
  cookieHeader: string | undefined,
  deps: AuthDeps,
): Promise<boolean> {
  const cookies = parseCookies(cookieHeader);
  const token = cookies[SESSION_COOKIE];
  if (!token) return false;
  return verifySessionToken(deps.sessionSecret, token);
}

export async function createVipToken(
  secret: string,
  licenseId: number,
  days: number,
): Promise<string> {
  const payload = base64UrlEncode(
    encoder.encode(
      JSON.stringify({ vid: licenseId, exp: Date.now() + days * 86400000 }),
    ),
  );
  const signature = await sign(secret, payload);
  return `${payload}.${signature}`;
}

export async function verifyVipToken(
  secret: string,
  token: string,
): Promise<number | null> {
  if (!secret || !token) return null;
  const idx = token.lastIndexOf(".");
  if (idx <= 0) return null;
  const payload = token.slice(0, idx);
  const signature = token.slice(idx + 1);
  const expected = await sign(secret, payload);
  if (!bytesEqual(encoder.encode(signature), encoder.encode(expected)))
    return null;
  try {
    const data = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(payload)),
    ) as { vid?: unknown; exp?: unknown };
    if (typeof data.vid !== "number" || !Number.isInteger(data.vid))
      return null;
    if (typeof data.exp !== "number" || data.exp <= Date.now()) return null;
    return data.vid;
  } catch {
    return null;
  }
}

export function vipSessionCookie(token: string, deps: AuthDeps): string {
  const parts = [
    `${VIP_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${30 * 86400}`,
  ];
  if (deps.cookieSecure) parts.push("Secure");
  return parts.join("; ");
}

export function clearVipSessionCookie(deps: AuthDeps): string {
  const parts = [
    `${VIP_SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (deps.cookieSecure) parts.push("Secure");
  return parts.join("; ");
}

export async function vipLicenseId(
  cookieHeader: string | undefined,
  deps: AuthDeps,
): Promise<number | null> {
  const recipes = parseCookies(cookieHeader);
  const token = recipes[VIP_SESSION_COOKIE];
  if (!token) return null;
  return verifyVipToken(deps.sessionSecret, token);
}

export async function createAccountToken(
  secret: string,
  accountId: number,
  days: number,
): Promise<string> {
  const payload = base64UrlEncode(
    encoder.encode(
      JSON.stringify({ aid: accountId, exp: Date.now() + days * 86400000 }),
    ),
  );
  const signature = await sign(secret, payload);
  return `${payload}.${signature}`;
}

export async function verifyAccountToken(
  secret: string,
  token: string,
): Promise<number | null> {
  if (!secret || !token) return null;
  const idx = token.lastIndexOf(".");
  if (idx <= 0) return null;
  const payload = token.slice(0, idx);
  const signature = token.slice(idx + 1);
  const expected = await sign(secret, payload);
  if (!bytesEqual(encoder.encode(signature), encoder.encode(expected)))
    return null;
  try {
    const data = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(payload)),
    ) as { aid?: unknown; exp?: unknown };
    if (typeof data.aid !== "number" || !Number.isInteger(data.aid))
      return null;
    if (typeof data.exp !== "number" || data.exp <= Date.now()) return null;
    return data.aid;
  } catch {
    return null;
  }
}

export function accountSessionCookie(token: string, deps: AuthDeps): string {
  const parts = [
    `${ACCOUNT_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${ACCOUNT_SESSION_DAYS * 86400}`,
  ];
  if (deps.cookieSecure) parts.push("Secure");
  return parts.join("; ");
}

export function clearAccountSessionCookie(deps: AuthDeps): string {
  const parts = [
    `${ACCOUNT_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (deps.cookieSecure) parts.push("Secure");
  return parts.join("; ");
}

export async function accountIdFromCookie(
  cookieHeader: string | undefined,
  deps: AuthDeps,
): Promise<number | null> {
  const cookies = parseCookies(cookieHeader);
  const token = cookies[ACCOUNT_COOKIE];
  if (!token) return null;
  return verifyAccountToken(deps.sessionSecret, token);
}
