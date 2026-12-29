#!/usr/bin/env node
// CLI generate subdomain Deristaku — dipanggil menu terminal m-subdomain.
// Login ke panel lokal memakai password admin dari /etc/deristaku/deristaku.env.

import fs from 'node:fs';

const ENV_FILE = process.env.DERISTAKU_ENV_FILE || '/etc/deristaku/deristaku.env';

function readEnvFile() {
  const env = {};
  try {
    const text = fs.readFileSync(ENV_FILE, 'utf8');
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      env[key] = value;
    }
  } catch {
    /* env file tidak ada — pakai environment */
  }
  return env;
}

const envFile = readEnvFile();
const port = process.env.PORT || envFile.PORT || '8090';
const adminPassword = process.env.DERISTAKU_ADMIN_PASSWORD || envFile.DERISTAKU_ADMIN_PASSWORD || '';
const cliKey = process.env.DERISTAKU_CLI_KEY || envFile.DERISTAKU_CLI_KEY || '';
const baseUrl = (process.env.DERISTAKU_API_URL || `http://127.0.0.1:${port}`).replace(/\/$/, '');

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = c('1');
const green = c('92');
const yellow = c('93');
const red = c('91');
const cyan = c('96');
const dim = c('2');

const args = process.argv.slice(2);
const command = (args[0] || '').toLowerCase();

function usage() {
  console.log(`Pemakaian:
  subdomain.mjs random              Generate subdomain random 5 digit (free-XXXXX + SlowDNS + Web)
  subdomain.mjs custom <nama>       Buat subdomain sendiri (A abu-abu TTL 5 menit)
  subdomain.mjs list                Lihat daftar subdomain
  subdomain.mjs delete <target>     Hapus subdomain (ID / fqdn / angka 5 digit)
  subdomain.mjs status              Status konfigurasi`);
}

class ApiFailure extends Error {}

async function login() {
  if (!adminPassword) {
    throw new ApiFailure(
      `Password admin panel tidak ditemukan di ${ENV_FILE}. Pastikan panel deristaku sudah terpasang.`,
    );
  }
  let res;
  try {
    res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: adminPassword }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ApiFailure(
      `Panel deristaku tidak merespons di ${baseUrl}. Coba jalankan: systemctl restart deristaku`,
    );
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok) {
    throw new ApiFailure(body.error || 'Login ke panel deristaku gagal. Periksa password admin panel.');
  }
  const rawCookie =
    typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie()[0] : res.headers.get('set-cookie');
  if (!rawCookie) throw new ApiFailure('Panel tidak mengirim cookie sesi.');
  return rawCookie.split(';')[0];
}

async function acquireAuth() {
  if (cliKey) return { 'x-deristaku-cli-key': cliKey };
  return { Cookie: await login() };
}

async function api(authHeaders, method, path, payload) {
  let res;
  try {
    res = await fetch(`${baseUrl}/api${path}`, {
      method,
      headers: {
        ...authHeaders,
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
      signal: AbortSignal.timeout(90_000),
    });
  } catch {
    throw new ApiFailure('Koneksi ke panel deristaku terputus. Coba lagi.');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok) throw new ApiFailure(body.error || `Permintaan gagal (HTTP ${res.status}).`);
  return body;
}

function printWarnings(warnings) {
  for (const w of warnings || []) console.log(`${yellow('!')} ${w}`);
}

function printCreated(sub) {
  console.log('');
  console.log(`${green('✔')} Subdomain berhasil dibuat`);
  console.log(`  ${bold('Utama  ')} : ${cyan(sub.fqdn)} ${dim('(A abu-abu, TTL 5 menit)')}`);
  if (sub.slowdnsFqdn) {
    console.log(`  ${bold('SlowDNS')} : ${cyan(sub.slowdnsFqdn)} ${dim(`(NS -> ${sub.fqdn})`)}`);
  } else {
    console.log(`  ${bold('SlowDNS')} : ${dim('tidak dibuat')}`);
  }
  if (sub.webFqdn) {
    console.log(`  ${bold('Web    ')} : ${cyan('https://' + sub.webFqdn)} ${dim('(upload file lewat panel)')}`);
  }
  if (sub.kind === 'custom') {
    console.log(`  ${dim('Subdomain sendiri hanya membuat record A, tanpa SlowDNS dan Web Deristaku.')}`);
  }
}

function printList(data) {
  const { status, subdomains } = data;
  console.log('');
  console.log(bold(`Daftar subdomain (${subdomains.length}) — zona ${status.zone}`));
  if (subdomains.length === 0) {
    console.log(dim('  Belum ada subdomain.'));
    return;
  }
  for (const s of subdomains) {
    const kind = s.kind === 'random' ? green(`[random ${s.number}]`) : cyan('[sendiri]');
    console.log(`  ${kind} ${bold(s.fqdn)}`);
    if (s.slowdnsFqdn) console.log(`      SlowDNS : ${s.slowdnsFqdn}`);
    if (s.webFqdn) console.log(`      Web     : https://${s.webFqdn}`);
    console.log(`      ID      : ${dim(s.id)}`);
  }
}

async function main() {
  if (!command || command === '-h' || command === '--help' || command === 'help') {
    usage();
    return;
  }

  if (command === 'delete' && !args[1]) {
    throw new ApiFailure('Sebutkan target yang akan dihapus: ID, fqdn, atau angka 5 digit.');
  }

  const auth = await acquireAuth();

  if (command === 'random') {
    const body = await api(auth, 'POST', '/subdomains', { kind: 'random' });
    printCreated(body.data.subdomain);
    printWarnings(body.warnings);
    return;
  }

  if (command === 'custom') {
    const label = args.slice(1).join(' ').trim();
    if (!label) throw new ApiFailure('Masukkan nama subdomain, contoh: subdomain.mjs custom vpnku');
    const body = await api(auth, 'POST', '/subdomains', { kind: 'custom', label });
    printCreated(body.data.subdomain);
    printWarnings(body.warnings);
    return;
  }

  if (command === 'list') {
    const body = await api(auth, 'GET', '/subdomains');
    printList(body.data);
    return;
  }

  if (command === 'status') {
    const body = await api(auth, 'GET', '/subdomains');
    const s = body.data.status;
    console.log('');
    console.log(`  Domain            : ${bold(s.zone)}`);
    console.log(`  IP VPS            : ${s.vpsIp || red('belum diatur')}`);
    console.log(`  Token Cloudflare  : ${s.cfConfigured ? green('terisi') : red('belum diatur')}`);
    console.log(`  SlowDNS           : ${s.slowdnsAvailable ? green('aktif') : yellow('belum terpasang')}`);
    console.log(`  Slot random       : ${s.randomUsed}/${s.maxRandom}`);
    return;
  }

  if (command === 'delete') {
    const target = args.slice(1).join(' ').trim().toLowerCase();
    const body = await api(auth, 'GET', '/subdomains');
    const list = body.data.subdomains;
    const found =
      list.find((s) => s.id === target) ||
      list.find((s) => s.fqdn === target || s.subdomain === target) ||
      list.find((s) => s.number === target) ||
      list.find((s) => s.webFqdn === target || s.slowdnsFqdn === target);
    if (!found) throw new ApiFailure(`Subdomain "${target}" tidak ditemukan di daftar.`);
    const removed = await api(auth, 'DELETE', `/subdomains/${encodeURIComponent(found.id)}`);
    console.log(`${green('✔')} Subdomain ${bold(removed.data.removed.fqdn)} dihapus.`);
    printWarnings(removed.data.warnings);
    return;
  }

  usage();
  throw new ApiFailure(`Perintah tidak dikenal: ${command}`);
}

main().catch((err) => {
  const message = err instanceof ApiFailure || err instanceof Error ? err.message : String(err);
  console.error(`${red('✖')} ${message}`);
  process.exit(1);
});
