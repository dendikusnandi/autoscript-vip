import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type {
  FolderInspect,
  FsListing,
  Pm2AppDetail,
  Pm2AppView,
  Pm2Logs,
  Pm2Overview,
  Pm2StartupState,
  SystemToolsResult,
  TerminalJob,
} from '../src/shared/types.js';
import { createApp } from '../src/server/app.js';
import { loadConfig } from '../src/server/config.js';
import { Store } from '../src/server/store.js';

interface Ctx {
  base: string;
  cookie: string;
  server: http.Server;
  dataDir: string;
  botDir: string;
  emptyDir: string;
}

let ctx: Ctx;

async function call<T>(
  method: string,
  route: string,
  body?: unknown,
  opts: { cookie?: string | null } = {},
): Promise<{ status: number; json: { ok: boolean; data?: T; error?: string } }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const cookie = opts.cookie === undefined ? ctx.cookie : opts.cookie;
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${ctx.base}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as { ok: boolean; data?: T; error?: string };
  return { status: res.status, json };
}

async function waitJob(id: string, timeoutMs = 8000): Promise<TerminalJob> {
  const start = Date.now();
  for (;;) {
    const res = await call<TerminalJob>('GET', `/api/terminal/jobs/${id}`);
    assert.equal(res.status, 200);
    const job = res.json.data;
    assert.ok(job);
    if (job.status !== 'running') return job;
    if (Date.now() - start > timeoutMs) throw new Error('Job terminal tidak selesai dalam batas waktu tes.');
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

const appInput = (overrides: Record<string, unknown> = {}) => ({
  name: 'bot-telegram',
  cwd: ctx.botDir,
  script: 'index.js',
  args: '',
  interpreter: 'node',
  env: {},
  instances: 1,
  autorestart: true,
  watch: false,
  maxMemoryRestart: '',
  cronRestart: '',
  notes: 'Bot uji',
  ...overrides,
});

before(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'derista-pm2-test-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const botDir = path.join(root, 'bot-telegram');
  fs.mkdirSync(botDir, { recursive: true });
  fs.writeFileSync(
    path.join(botDir, 'package.json'),
    JSON.stringify({ name: 'bot-telegram', main: 'index.js', scripts: { start: 'node index.js' } }, null, 2),
  );
  fs.writeFileSync(path.join(botDir, 'index.js'), 'console.log("bot");\n');
  const emptyDir = path.join(root, 'kosong');
  fs.mkdirSync(emptyDir, { recursive: true });

  const config = loadConfig({
    simulate: true,
    dataDir,
    adminPasswordEnv: 'test-admin-pw',
    vpsIp: '157.15.125.110',
    defaultZone: 'dendikusnandi.my.id',
  });
  const store = new Store(dataDir, {
    vpsIp: config.vpsIp,
    defaultZone: config.defaultZone,
    adminPasswordEnv: 'test-admin-pw',
  });
  const app = createApp({ store, config });
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${addr.port}`;
  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'test-admin-pw' }),
  });
  assert.equal(loginRes.status, 200);
  const setCookie = loginRes.headers.get('set-cookie');
  assert.ok(setCookie);
  ctx = { base, cookie: setCookie.split(';')[0] ?? '', server, dataDir, botDir, emptyDir };
});

after(() => {
  ctx.server.close();
});

describe('PM2 & Terminal: autentikasi', () => {
  it('menolak akses tanpa sesi', async () => {
    for (const route of ['/api/pm2', '/api/terminal/jobs/x', '/api/system/tools', '/api/pm2/fs']) {
      const res = await call('GET', route, undefined, { cookie: null });
      assert.equal(res.status, 401);
    }
  });
});

describe('PM2 & Terminal: tools dan folder', () => {
  it('mendeteksi daftar tool server', async () => {
    const res = await call<SystemToolsResult>('GET', '/api/system/tools');
    assert.equal(res.status, 200);
    const tools = res.json.data?.tools ?? [];
    assert.ok(tools.length >= 5);
    const keys = tools.map((t) => t.key);
    for (const key of ['node', 'npm', 'pm2', 'git', 'python3', 'pip3']) assert.ok(keys.includes(key), `tool ${key} hilang`);
    for (const t of tools) {
      assert.equal(typeof t.installed, 'boolean');
      assert.equal(typeof t.label, 'string');
      assert.equal(typeof t.purpose, 'string');
    }
  });

  it('menolak instal tool yang tidak dikenal', async () => {
    const res = await call('POST', '/api/system/tools/install', { key: 'tidak-ada' });
    assert.equal(res.status, 400);
  });

  it('menampilkan isi folder untuk pemilih folder', async () => {
    const res = await call<FsListing>('GET', `/api/pm2/fs?path=${encodeURIComponent(ctx.botDir)}`);
    assert.equal(res.status, 200);
    const data = res.json.data;
    assert.ok(data);
    assert.equal(data.path, ctx.botDir);
    assert.ok(data.files.some((f) => f.name === 'index.js'));
    assert.ok(data.files.some((f) => f.name === 'package.json'));
    assert.ok(Array.isArray(data.shortcuts));
  });

  it('menolak folder yang tidak ada', async () => {
    const res = await call('GET', '/api/pm2/fs?path=/tidak/ada/folder');
    assert.equal(res.status, 400);
    assert.equal(res.json.ok, false);
  });

  it('mendeteksi skrip, node_modules, dan saran perintah di folder bot', async () => {
    const res = await call<FolderInspect>('GET', `/api/pm2/inspect?path=${encodeURIComponent(ctx.botDir)}`);
    assert.equal(res.status, 200);
    const data = res.json.data;
    assert.ok(data);
    assert.ok(data.packageJson);
    assert.equal(data.packageJson?.scripts.start, 'node index.js');
    assert.equal(data.hasNodeModules, false);
    assert.equal(data.suggested?.script, 'index.js');
    assert.equal(data.suggested?.interpreter, 'node');
    assert.equal(data.suggested?.name, 'bot-telegram');
    assert.ok(data.issues.some((i) => i.includes('node_modules')));
    assert.ok(data.suggestions.some((s) => s.command === 'npm install'));
  });

  it('memberi peringatan untuk folder kosong', async () => {
    const res = await call<FolderInspect>('GET', `/api/pm2/inspect?path=${encodeURIComponent(ctx.emptyDir)}`);
    assert.equal(res.status, 200);
    const data = res.json.data;
    assert.ok(data);
    assert.equal(data.suggested, null);
    assert.ok(data.issues.length > 0);
  });
});

describe('PM2 & Terminal: CRUD aplikasi (mode simulasi)', () => {
  it('menolak input tidak valid', async () => {
    const badName = await call('POST', '/api/pm2/apps', appInput({ name: 'nama dengan spasi' }));
    assert.equal(badName.status, 400);

    const badCwd = await call('POST', '/api/pm2/apps', appInput({ cwd: '/tidak/ada/folder' }));
    assert.equal(badCwd.status, 400);

    const badScript = await call('POST', '/api/pm2/apps', appInput({ script: 'tidak-ada.js' }));
    assert.equal(badScript.status, 400);

    const badMem = await call('POST', '/api/pm2/apps', appInput({ maxMemoryRestart: 'banyak' }));
    assert.equal(badMem.status, 400);

    const badEnv = await call('POST', '/api/pm2/apps', appInput({ env: { '3SALAH': 'x' } }));
    assert.equal(badEnv.status, 400);
  });

  it('membuat aplikasi PM2 dan menjalankannya', async () => {
    const res = await call<Pm2AppView>('POST', '/api/pm2/apps', appInput({ env: { PORT: '3000' }, maxMemoryRestart: '300' }));
    assert.equal(res.status, 201);
    const app = res.json.data;
    assert.ok(app);
    assert.equal(app.name, 'bot-telegram');
    assert.equal(app.config?.maxMemoryRestart, '300M');
    assert.equal(app.config?.env.PORT, '3000');
    assert.equal(app.process?.status, 'online');
    assert.ok(app.process?.pid);

    const saved = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'pm2-apps.json'), 'utf8')) as {
      apps: { name: string }[];
    };
    assert.ok(saved.apps.some((a) => a.name === 'bot-telegram'), 'konfigurasi harus tersimpan untuk reboot');
  });

  it('menolak nama aplikasi duplikat', async () => {
    const dup = await call('POST', '/api/pm2/apps', appInput());
    assert.equal(dup.status, 400);
    assert.match(dup.json.error ?? '', /sudah dipakai/);
  });

  it('menampilkan overview dengan aplikasi online', async () => {
    const res = await call<Pm2Overview>('GET', '/api/pm2');
    assert.equal(res.status, 200);
    const data = res.json.data;
    assert.ok(data);
    assert.equal(data.available, true);
    assert.equal(data.simulate, true);
    const app = data.apps.find((a) => a.name === 'bot-telegram');
    assert.equal(app?.process?.status, 'online');
  });

  it('menghentikan, menyalakan, dan me-restart aplikasi', async () => {
    const stop = await call<Pm2AppView>('POST', '/api/pm2/apps/bot-telegram/stop');
    assert.equal(stop.status, 200);
    assert.equal(stop.json.data?.process?.status, 'stopped');

    const start = await call<Pm2AppView>('POST', '/api/pm2/apps/bot-telegram/start');
    assert.equal(start.status, 200);
    assert.equal(start.json.data?.process?.status, 'online');

    const restart = await call<Pm2AppView>('POST', '/api/pm2/apps/bot-telegram/restart');
    assert.equal(restart.status, 200);
    assert.equal(restart.json.data?.process?.status, 'online');
    assert.ok((restart.json.data?.process?.restarts ?? 0) >= 1);

    const unknownAction = await call('POST', '/api/pm2/apps/bot-telegram/hapus');
    assert.equal(unknownAction.status, 400);
  });

  it('mendukung reload, reset penghitung restart, flush log, dan detail proses', async () => {
    const reload = await call<Pm2AppView>('POST', '/api/pm2/apps/bot-telegram/reload');
    assert.equal(reload.status, 200);
    assert.equal(reload.json.data?.process?.status, 'online');

    const reset = await call<Pm2AppView>('POST', '/api/pm2/apps/bot-telegram/reset');
    assert.equal(reset.status, 200);
    assert.equal(reset.json.data?.process?.restarts, 0);

    const before = await call<Pm2Logs>('GET', '/api/pm2/logs?name=bot-telegram&lines=100');
    assert.match(before.json.data?.stdout ?? '', /bot-telegram/);

    const flush = await call<Pm2AppView>('POST', '/api/pm2/apps/bot-telegram/flush');
    assert.equal(flush.status, 200);
    const after = await call<Pm2Logs>('GET', '/api/pm2/logs?name=bot-telegram&lines=100');
    assert.equal(after.json.data?.stdout, '');
    assert.equal(after.json.data?.stderr, '');

    const detail = await call<Pm2AppDetail>('GET', '/api/pm2/apps/bot-telegram/detail');
    assert.equal(detail.status, 200);
    assert.equal(detail.json.data?.process?.name, 'bot-telegram');
    assert.equal(detail.json.data?.process?.status, 'online');
    assert.equal(detail.json.data?.process?.interpreter, 'node');
    assert.equal(typeof detail.json.data?.process?.outLog.sizeBytes, 'number');

    const missing = await call('GET', '/api/pm2/apps/tidak-ada/detail');
    assert.equal(missing.status, 404);

    const flushAll = await call<{ flushed: boolean }>('POST', '/api/pm2/flush');
    assert.equal(flushAll.status, 200);
    assert.equal(flushAll.json.data?.flushed, true);

    const restarted = await call<Pm2AppView>('POST', '/api/pm2/apps/bot-telegram/restart');
    assert.equal(restarted.status, 200);
    assert.equal(restarted.json.data?.process?.status, 'online');
  });

  it('menampilkan log aplikasi', async () => {
    const res = await call<Pm2Logs>('GET', '/api/pm2/logs?name=bot-telegram&lines=100');
    assert.equal(res.status, 200);
    assert.match(res.json.data?.stdout ?? '', /bot-telegram/);
    assert.equal(typeof res.json.data?.stderr, 'string');

    const bad = await call('GET', '/api/pm2/logs?name=../etc/passwd');
    assert.equal(bad.status, 400);
  });

  it('mengedit aplikasi dan me-restart dengan konfigurasi baru', async () => {
    const overview = await call<Pm2Overview>('GET', '/api/pm2');
    const id = overview.json.data?.apps.find((a) => a.name === 'bot-telegram')?.config?.id;
    assert.ok(id);
    const res = await call<Pm2AppView>('PUT', `/api/pm2/apps/${id}`, appInput({ args: '--mode polling', notes: 'Diperbarui' }));
    assert.equal(res.status, 200);
    assert.equal(res.json.data?.config?.args, '--mode polling');
    assert.equal(res.json.data?.config?.notes, 'Diperbarui');
    assert.equal(res.json.data?.process?.status, 'online');

    const missing = await call('PUT', '/api/pm2/apps/tidak-ada', appInput());
    assert.equal(missing.status, 404);
  });

  it('menyimpan konfigurasi dan mengaktifkan auto-start reboot', async () => {
    const save = await call<Pm2StartupState>('POST', '/api/pm2/save');
    assert.equal(save.status, 200);
    assert.ok(save.json.data?.savedAt);

    const startup = await call<Pm2StartupState>('POST', '/api/pm2/startup');
    assert.equal(startup.status, 200);
    assert.equal(startup.json.data?.enabled, true);

    const overview = await call<Pm2Overview>('GET', '/api/pm2');
    assert.equal(overview.json.data?.startup.enabled, true);
  });

  it('menghapus aplikasi beserta konfigurasinya', async () => {
    const overview = await call<Pm2Overview>('GET', '/api/pm2');
    const id = overview.json.data?.apps.find((a) => a.name === 'bot-telegram')?.config?.id;
    assert.ok(id);
    const del = await call('DELETE', `/api/pm2/apps/${id}`);
    assert.equal(del.status, 200);

    const afterOverview = await call<Pm2Overview>('GET', '/api/pm2');
    assert.equal(afterOverview.json.data?.apps.length, 0);

    const missing = await call('DELETE', `/api/pm2/apps/${id}`);
    assert.equal(missing.status, 404);
  });
});

describe('PM2 & Terminal: terminal web', () => {
  it('menjalankan perintah dan mengembalikan output', async () => {
    const res = await call<TerminalJob>('POST', '/api/terminal/run', { command: 'echo halo-derista' });
    assert.equal(res.status, 202);
    const started = res.json.data;
    assert.ok(started);
    assert.equal(started.status, 'running');
    const job = await waitJob(started.id);
    assert.equal(job.status, 'done');
    assert.equal(job.exitCode, 0);
    assert.match(job.output, /halo-derista/);
    assert.ok(job.durationMs !== null);
  });

  it('menjalankan perintah di folder yang dipilih', async () => {
    const res = await call<TerminalJob>('POST', '/api/terminal/run', { command: 'pwd', cwd: ctx.botDir });
    assert.equal(res.status, 202);
    const job = await waitJob(res.json.data?.id ?? '');
    assert.equal(job.exitCode, 0);
    assert.equal(job.output.trim(), ctx.botDir);
  });

  it('mengembalikan exit code saat perintah gagal', async () => {
    const res = await call<TerminalJob>('POST', '/api/terminal/run', { command: 'exit 3' });
    assert.equal(res.status, 202);
    const job = await waitJob(res.json.data?.id ?? '');
    assert.equal(job.status, 'done');
    assert.equal(job.exitCode, 3);
  });

  it('menolak perintah kosong, folder salah, dan perintah berbahaya', async () => {
    const empty = await call('POST', '/api/terminal/run', { command: '   ' });
    assert.equal(empty.status, 400);

    const badCwd = await call('POST', '/api/terminal/run', { command: 'pwd', cwd: '/tidak/ada' });
    assert.equal(badCwd.status, 400);

    const dangerous = await call('POST', '/api/terminal/run', { command: 'rm -rf /' });
    assert.equal(dangerous.status, 400);
    assert.match(dangerous.json.error ?? '', /diblokir/);

    const reboot = await call('POST', '/api/terminal/run', { command: 'reboot' });
    assert.equal(reboot.status, 400);

    const notFound = await call('GET', '/api/terminal/jobs/tidak-ada');
    assert.equal(notFound.status, 404);
  });
});

describe('PM2 & Terminal: analisis file proyek', () => {
  let portDir = '';
  let codePortDir = '';
  let pyDir = '';
  let pyVenvDir = '';
  let installDir = '';

  before(() => {
    const root = path.dirname(ctx.dataDir);
    portDir = path.join(root, 'port-env');
    fs.mkdirSync(path.join(portDir, 'node_modules', 'pkg-a'), { recursive: true });
    fs.writeFileSync(
      path.join(portDir, 'node_modules', 'pkg-a', 'package.json'),
      JSON.stringify({ name: 'pkg-a', version: '1.0.0' }),
    );
    fs.writeFileSync(
      path.join(portDir, 'package.json'),
      JSON.stringify({ name: 'port-env', main: 'index.js', dependencies: { 'pkg-a': '^1.0.0', 'pkg-b': '^1.0.0' } }),
    );
    fs.writeFileSync(path.join(portDir, '.env'), '# konfigurasi\nBOT_TOKEN=rahasia\nPORT=4100\n');
    fs.writeFileSync(path.join(portDir, 'index.js'), 'const port = process.env.PORT || 3000;\napp.listen(port);\n');

    codePortDir = path.join(root, 'port-code');
    fs.mkdirSync(codePortDir, { recursive: true });
    fs.writeFileSync(path.join(codePortDir, 'package.json'), JSON.stringify({ name: 'port-code', main: 'index.js' }));
    fs.writeFileSync(path.join(codePortDir, 'index.js'), 'const port = process.env.PORT || 5050;\napp.listen(port);\n');

    pyDir = path.join(root, 'py-bot');
    fs.mkdirSync(pyDir, { recursive: true });
    fs.writeFileSync(path.join(pyDir, 'requirements.txt'), 'python-telegram-bot==20.7\n# komentar\nderista-fake-pkg>=1.2\n');
    fs.writeFileSync(path.join(pyDir, 'bot.py'), 'print("bot")\n');

    pyVenvDir = path.join(root, 'py-venv');
    fs.mkdirSync(path.join(pyVenvDir, '.venv', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(pyVenvDir, '.venv', 'lib', 'python3.11', 'site-packages', 'derista_fake_pkg-1.2.0.dist-info'), {
      recursive: true,
    });
    fs.writeFileSync(path.join(pyVenvDir, '.venv', 'bin', 'python'), '#!/bin/sh\nexit 0\n');
    fs.chmodSync(path.join(pyVenvDir, '.venv', 'bin', 'python'), 0o755);
    fs.writeFileSync(path.join(pyVenvDir, 'requirements.txt'), 'derista-fake-pkg==1.2.0\nderista-belum-ada==9.9\n');
    fs.writeFileSync(path.join(pyVenvDir, 'bot.py'), 'print("bot")\n');

    installDir = path.join(root, 'auto-install');
    fs.mkdirSync(path.join(installDir, 'local-lib'), { recursive: true });
    fs.writeFileSync(
      path.join(installDir, 'local-lib', 'package.json'),
      JSON.stringify({ name: 'derista-local-lib', version: '1.0.0' }),
    );
    fs.writeFileSync(path.join(installDir, 'local-lib', 'index.js'), 'module.exports = {};\n');
    fs.writeFileSync(
      path.join(installDir, 'package.json'),
      JSON.stringify({ name: 'auto-install', main: 'index.js', dependencies: { 'derista-local-lib': 'file:./local-lib' } }),
    );
    fs.writeFileSync(path.join(installDir, 'index.js'), 'require("derista-local-lib");\n');
  });

  it('mendeteksi PORT dari .env dan paket Node yang belum terpasang', async () => {
    const res = await call<FolderInspect>('GET', `/api/pm2/inspect?path=${encodeURIComponent(portDir)}`);
    assert.equal(res.status, 200);
    const data = res.json.data;
    assert.ok(data);
    assert.equal(data.detectedPort?.port, 4100);
    assert.equal(data.detectedPort?.source, '.env');
    assert.deepEqual(data.missingNodePackages, ['pkg-b']);
    assert.equal(data.installSteps[0]?.ecosystem, 'node');
    assert.equal(data.installSteps[0]?.command, 'npm install --no-audit --no-fund');
    assert.equal(data.readyForRun, false);
    assert.ok(data.issues.some((i) => i.includes('pkg-b')));
  });

  it('mendeteksi port dari kode saat .env tidak ada', async () => {
    const res = await call<FolderInspect>('GET', `/api/pm2/inspect?path=${encodeURIComponent(codePortDir)}`);
    assert.equal(res.status, 200);
    const data = res.json.data;
    assert.equal(data?.detectedPort?.port, 5050);
    assert.equal(data?.detectedPort?.source, 'index.js');
    assert.equal(data?.portReferenced, 'index.js');
    assert.deepEqual(data?.missingNodePackages, []);
  });

  it('mendeteksi paket Python yang belum terpasang dan membuat rencana virtualenv', async () => {
    const res = await call<FolderInspect>('GET', `/api/pm2/inspect?path=${encodeURIComponent(pyDir)}`);
    assert.equal(res.status, 200);
    const data = res.json.data;
    assert.ok(data);
    assert.equal(data.pythonEnv, null);
    assert.deepEqual(data.missingPythonPackages, ['python-telegram-bot', 'derista-fake-pkg']);
    const step = data.installSteps.find((s) => s.ecosystem === 'python');
    assert.equal(step?.command, 'python3 -m venv .venv && .venv/bin/python -m pip install -r requirements.txt');
    assert.equal(data.suggested?.interpreter, 'python3');
  });

  it('memakai virtualenv yang sudah ada untuk memeriksa paket Python', async () => {
    const res = await call<FolderInspect>('GET', `/api/pm2/inspect?path=${encodeURIComponent(pyVenvDir)}`);
    assert.equal(res.status, 200);
    const data = res.json.data;
    assert.ok(data);
    assert.equal(data.pythonEnv, '.venv');
    assert.deepEqual(data.missingPythonPackages, ['derista-belum-ada']);
    const step = data.installSteps.find((s) => s.ecosystem === 'python');
    assert.equal(step?.command, '.venv/bin/python -m pip install -r requirements.txt');
    assert.equal(data.suggested?.interpreter, '.venv/bin/python');
  });

  it('memvalidasi interpreter virtualenv Python', async () => {
    const ok = await call<Pm2AppView>(
      'POST',
      '/api/pm2/apps',
      appInput({ name: 'bot-venv', cwd: pyVenvDir, script: 'bot.py', interpreter: '.venv/bin/python' }),
    );
    assert.equal(ok.status, 201);
    assert.equal(ok.json.data?.config?.interpreter, '.venv/bin/python');
    const id = ok.json.data?.config?.id;
    assert.ok(id);
    const del = await call('DELETE', `/api/pm2/apps/${id}`);
    assert.equal(del.status, 200);

    const missing = await call(
      'POST',
      '/api/pm2/apps',
      appInput({ name: 'bot-venv-2', cwd: pyDir, script: 'bot.py', interpreter: '.venv/bin/python' }),
    );
    assert.equal(missing.status, 400);
    assert.match(missing.json.error ?? '', /tidak ditemukan/);
  });

  it('memasang paket otomatis lewat endpoint dan folder kembali siap', async () => {
    const beforeInspect = await call<FolderInspect>('GET', `/api/pm2/inspect?path=${encodeURIComponent(installDir)}`);
    assert.deepEqual(beforeInspect.json.data?.missingNodePackages, ['derista-local-lib']);
    assert.equal(beforeInspect.json.data?.readyForRun, false);

    const run = await call<TerminalJob>('POST', '/api/pm2/install-deps', { path: installDir });
    assert.equal(run.status, 202);
    const job = await waitJob(run.json.data?.id ?? '', 40000);
    assert.equal(job.status, 'done');
    assert.equal(job.exitCode, 0, job.output);

    assert.ok(fs.existsSync(path.join(installDir, 'node_modules', 'derista-local-lib', 'package.json')));
    const afterInspect = await call<FolderInspect>('GET', `/api/pm2/inspect?path=${encodeURIComponent(installDir)}`);
    assert.deepEqual(afterInspect.json.data?.missingNodePackages, []);
    assert.equal(afterInspect.json.data?.installSteps.length, 0);

    const nothing = await call('POST', '/api/pm2/install-deps', { path: installDir });
    assert.equal(nothing.status, 400);
    const noPath = await call('POST', '/api/pm2/install-deps', { path: '' });
    assert.equal(noPath.status, 400);
  });
});

describe('PM2: deteksi require/import dari file yang dipilih', () => {
  let reqDir = '';
  let pyImpDir = '';

  before(() => {
    const root = path.dirname(ctx.dataDir);
    reqDir = path.join(root, 'req-scan');
    fs.mkdirSync(path.join(reqDir, 'node_modules', 'express'), { recursive: true });
    fs.writeFileSync(
      path.join(reqDir, 'node_modules', 'express', 'package.json'),
      JSON.stringify({ name: 'express', version: '4.19.0' }),
    );
    fs.writeFileSync(
      path.join(reqDir, 'package.json'),
      JSON.stringify({ name: 'req-scan', main: 'bot.js', dependencies: { express: '^4.0.0', 'pkg-decl': '^1.0.0' } }),
    );
    fs.writeFileSync(
      path.join(reqDir, 'bot.js'),
      [
        "const express = require('express');",
        "const axios = require('axios');",
        "const cheerio = require('cheerio');",
        "const cron = require('node-cron');",
        "const path = require('path');",
        "const { exec } = require('child_process');",
        "const helper = require('./helper');",
        "const fp = require('lodash/fp');",
        "const scoped = require('@scope/pkg/sub/path');",
        "const fs = require('node:fs');",
        "import thing from 'esm-lib';",
        "import type { T } from 'type-only-lib';",
        'module.exports = { express, axios, cheerio, cron, path, exec, helper, fp, scoped, fs, thing };',
      ].join('\n'),
    );
    fs.writeFileSync(path.join(reqDir, 'helper.js'), "const axios = require('axios');\nmodule.exports = axios;\n");

    pyImpDir = path.join(root, 'py-imports');
    fs.mkdirSync(pyImpDir, { recursive: true });
    fs.writeFileSync(
      path.join(pyImpDir, 'bot.py'),
      [
        'import os',
        'import json',
        'import derista_fake_module',
        'from derista_other_lib.sub import y',
        'from .local import z',
        'print(os, json, derista_fake_module, y, z)',
      ].join('\n'),
    );
  });

  it('mendeteksi require/import dan mengabaikan modul bawaan, relatif, serta subpath', async () => {
    const res = await call<FolderInspect>('GET', `/api/pm2/inspect?path=${encodeURIComponent(reqDir)}`);
    assert.equal(res.status, 200);
    const data = res.json.data;
    assert.ok(data);
    assert.equal(data.analyzedScript, 'bot.js');
    const names = data.imports.map((i) => i.name);
    assert.deepEqual(names, ['express', 'axios', 'cheerio', 'node-cron', 'lodash', '@scope/pkg', 'esm-lib']);
    assert.equal(data.imports.find((i) => i.name === 'express')?.installed, true);
    assert.equal(data.imports.find((i) => i.name === 'axios')?.installed, false);
    assert.deepEqual(data.missingNodePackages, [
      'pkg-decl',
      'axios',
      'cheerio',
      'node-cron',
      'lodash',
      '@scope/pkg',
      'esm-lib',
    ]);
    const step = data.installSteps.find((s) => s.ecosystem === 'node');
    assert.equal(
      step?.command,
      'npm install --no-audit --no-fund axios cheerio node-cron lodash @scope/pkg esm-lib',
    );
  });

  it('menganalisis file lain saat dipilih lewat parameter script', async () => {
    const res = await call<FolderInspect>(
      'GET',
      `/api/pm2/inspect?path=${encodeURIComponent(reqDir)}&script=helper.js`,
    );
    assert.equal(res.status, 200);
    const data = res.json.data;
    assert.equal(data?.analyzedScript, 'helper.js');
    assert.deepEqual(
      data?.imports.map((i) => i.name),
      ['axios'],
    );
    assert.deepEqual(data?.missingNodePackages, ['pkg-decl', 'axios']);
  });

  it('menolak script di luar folder dan tetap pakai saran utama', async () => {
    const res = await call<FolderInspect>(
      'GET',
      `/api/pm2/inspect?path=${encodeURIComponent(reqDir)}&script=../luar.js`,
    );
    assert.equal(res.status, 200);
    assert.equal(res.json.data?.analyzedScript, 'bot.js');
  });

  it('menyesuaikan saran dan penanda file saat file skrip lain yang dipilih', async () => {
    const auto = await call<FolderInspect>('GET', `/api/pm2/inspect?path=${encodeURIComponent(reqDir)}`);
    assert.equal(auto.status, 200);
    assert.deepEqual(
      auto.json.data?.candidateInfo.map((c) => [c.path, c.interpreter, c.recommended]),
      [
        ['bot.js', 'node', true],
        ['helper.js', 'node', false],
      ],
    );

    const picked = await call<FolderInspect>(
      'GET',
      `/api/pm2/inspect?path=${encodeURIComponent(reqDir)}&script=helper.js`,
    );
    assert.equal(picked.status, 200);
    const data = picked.json.data;
    assert.equal(data?.analyzedScript, 'helper.js');
    assert.equal(data?.suggested?.script, 'helper.js');
    assert.equal(data?.suggested?.interpreter, 'node');
    assert.equal(data?.suggested?.args, '');
    assert.deepEqual(
      data?.candidateInfo.map((c) => [c.path, c.recommended]),
      [
        ['bot.js', false],
        ['helper.js', true],
      ],
    );
  });

  it('mendeteksi import Python non-stdlib yang belum terpasang', async () => {
    const res = await call<FolderInspect>('GET', `/api/pm2/inspect?path=${encodeURIComponent(pyImpDir)}`);
    assert.equal(res.status, 200);
    const data = res.json.data;
    assert.ok(data);
    assert.equal(data.analyzedScript, 'bot.py');
    assert.deepEqual(
      data.imports.map((i) => i.name),
      ['derista_fake_module', 'derista_other_lib'],
    );
    assert.deepEqual(data.missingPythonPackages, ['derista-fake-module', 'derista-other-lib']);
    const step = data.installSteps.find((s) => s.ecosystem === 'python');
    assert.equal(
      step?.command,
      'python3 -m venv .venv && .venv/bin/python -m pip install derista-fake-module derista-other-lib',
    );
  });
});
