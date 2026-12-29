import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type {
  Pm2FileContent,
  Pm2FileEntry,
  Pm2FileWriteResult,
  PublicSettings,
} from '../src/shared/types.js';
import { createApp } from '../src/server/app.js';
import { loadConfig } from '../src/server/config.js';
import { scanPort } from '../src/server/project-analysis.js';
import { Store } from '../src/server/store.js';

interface Ctx {
  base: string;
  cookie: string;
  server: http.Server;
  dataDir: string;
  appDir: string;
  otherDir: string;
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

function writeSource(dir: string, name: string, content: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
}

before(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'derista-files-test-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const appDir = path.join(root, 'bot-app');
  const otherDir = path.join(root, 'lain');
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(otherDir, { recursive: true });

  const config = loadConfig({
    simulate: true,
    dataDir,
    adminPasswordEnv: 'test-admin-pw',
    vpsIp: '157.15.125.110',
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
  ctx = { base, cookie: setCookie.split(';')[0] ?? '', server, dataDir, appDir, otherDir };
});

after(() => {
  ctx.server.close();
});

describe('Deteksi port: prioritas kode listen() di atas variabel lain', () => {
  it('mengambil port dari app.listen walau ada const port lain di atas', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'derista-port-'));
    writeSource(
      dir,
      'server.js',
      "const port = 3002;\nconst app = {};\napp.listen(3005, () => console.log('Server Running on Port 3005'));\n",
    );
    const res = scanPort(dir, {});
    assert.equal(res.detectedPort?.port, 3005);
    assert.equal(res.detectedPort?.source, 'server.js');
  });

  it('mengambil port dari listen(port) lewat resolusi variabel', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'derista-port-'));
    writeSource(dir, 'index.js', 'const PORT = 4100;\napp.listen(PORT, () => console.log("up"));\n');
    const res = scanPort(dir, {});
    assert.equal(res.detectedPort?.port, 4100);
  });

  it('memakai default env saat kode membaca process.env.PORT', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'derista-port-'));
    writeSource(dir, 'index.js', 'const port = process.env.PORT || 4700;\napp.listen(port);\n');
    const res = scanPort(dir, {});
    assert.equal(res.detectedPort?.port, 4700);
  });

  it('mendeteksi port Python dari app.run', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'derista-port-'));
    writeSource(dir, 'bot.py', 'from flask import Flask\napp = Flask(__name__)\napp.run(host="0.0.0.0", port=4500)\n');
    const res = scanPort(dir, {});
    assert.equal(res.detectedPort?.port, 4500);
  });

  it('tidak mengira dukungan/donation sebagai port', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'derista-port-'));
    writeSource(dir, 'index.js', "const support = 3000;\nconst donate = 5000;\napp.listen(3007);\n");
    const res = scanPort(dir, {});
    assert.equal(res.detectedPort?.port, 3007);
  });
});

describe('Panel file PM2: autentikasi & CRUD', () => {
  it('menolak akses tanpa sesi', async () => {
    for (const [method, route] of [
      ['GET', `/api/pm2/files?path=${encodeURIComponent(ctx.appDir)}`],
      ['GET', `/api/pm2/file?path=${encodeURIComponent(ctx.appDir)}&file=index.js`],
      ['POST', '/api/pm2/file'],
      ['PUT', '/api/pm2/file'],
      ['DELETE', `/api/pm2/file?path=${encodeURIComponent(ctx.appDir)}&file=index.js`],
      ['POST', '/api/pm2/folder'],
      ['POST', '/api/pm2/upload'],
    ] as const) {
      const res = await call(method, route, method === 'GET' || method === 'DELETE' ? undefined : {}, { cookie: null });
      assert.equal(res.status, 401, `${method} ${route}`);
    }
  });

  it('membuat file baru 201 lalu menolak duplikat 409', async () => {
    const content = "const port = 3002;\napp.listen(3005, () => console.log('Server Running on Port 3005'));\n";
    const created = await call<Pm2FileWriteResult>('POST', '/api/pm2/file', {
      path: ctx.appDir,
      file: 'index.js',
      content,
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.data?.rel, 'index.js');
    assert.equal(created.json.data?.detectedPort, 3005);

    const dup = await call('POST', '/api/pm2/file', { path: ctx.appDir, file: 'index.js', content: 'x' });
    assert.equal(dup.status, 409);
  });

  it('membaca file dengan deteksi port, lalu update mengubah port', async () => {
    const read = await call<Pm2FileContent>(
      'GET',
      `/api/pm2/file?path=${encodeURIComponent(ctx.appDir)}&file=index.js`,
    );
    assert.equal(read.status, 200);
    assert.equal(read.json.data?.detectedPort, 3005);
    assert.equal(read.json.data?.language, 'javascript');

    const updated = await call<Pm2FileWriteResult>('PUT', '/api/pm2/file', {
      path: ctx.appDir,
      file: 'index.js',
      content: 'app.listen(3123);\n',
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.data?.detectedPort, 3123);
    assert.equal(fs.readFileSync(path.join(ctx.appDir, 'index.js'), 'utf8'), 'app.listen(3123);\n');
  });

  it('menolak traversal, path absolut, ekstensi berbahaya, dan folder tidak ada', async () => {
    const traversal = await call('PUT', '/api/pm2/file', {
      path: ctx.appDir,
      file: '../evil.js',
      content: 'x',
    });
    assert.equal(traversal.status, 400);

    const absolute = await call('PUT', '/api/pm2/file', {
      path: ctx.appDir,
      file: '/tmp/evil.js',
      content: 'x',
    });
    assert.equal(absolute.status, 400);

    const badExt = await call('POST', '/api/pm2/file', { path: ctx.appDir, file: 'shell.exe', content: 'x' });
    assert.equal(badExt.status, 400);

    const missingDir = await call('GET', `/api/pm2/files?path=${encodeURIComponent('/tidak/ada/folder')}`);
    assert.equal(missingDir.status, 404);

    const missingFile = await call<Pm2FileWriteResult>('PUT', '/api/pm2/file', {
      path: ctx.appDir,
      file: 'belum-ada.js',
      content: 'x',
    });
    assert.equal(missingFile.status, 404);
  });

  it('menampilkan daftar file di folder', async () => {
    writeSource(ctx.appDir, 'package.json', '{"name":"bot-app"}');
    writeSource(ctx.appDir, '.env', 'PORT=3999\n');
    fs.writeFileSync(path.join(ctx.appDir, 'biner.exe'), 'MZ');
    const res = await call<{ path: string; files: Pm2FileEntry[] }>(
      'GET',
      `/api/pm2/files?path=${encodeURIComponent(ctx.appDir)}`,
    );
    assert.equal(res.status, 200);
    const names = (res.json.data?.files ?? []).map((f) => f.name);
    assert.ok(names.includes('index.js'));
    assert.ok(names.includes('package.json'));
    assert.ok(names.includes('.env'));
    assert.ok(!names.includes('biner.exe'));
  });

  it('upload file base64 201, duplikat 409, overwrite true 201, lalu hapus', async () => {
    const content = 'console.log("uploaded");\n';
    const upload = await call<Pm2FileWriteResult>('POST', '/api/pm2/upload', {
      path: ctx.appDir,
      filename: 'worker.js',
      contentBase64: Buffer.from(content).toString('base64'),
    });
    assert.equal(upload.status, 201);
    assert.equal(upload.json.data?.rel, 'worker.js');
    assert.equal(fs.readFileSync(path.join(ctx.appDir, 'worker.js'), 'utf8'), content);

    const dup = await call('POST', '/api/pm2/upload', {
      path: ctx.appDir,
      filename: 'worker.js',
      contentBase64: Buffer.from('baru').toString('base64'),
    });
    assert.equal(dup.status, 409);

    const overwrite = await call<Pm2FileWriteResult>('POST', '/api/pm2/upload', {
      path: ctx.appDir,
      filename: 'worker.js',
      contentBase64: Buffer.from('app.listen(3333);\n').toString('base64'),
      overwrite: true,
    });
    assert.equal(overwrite.status, 201);
    assert.equal(overwrite.json.data?.detectedPort, 3333);

    const badExt = await call('POST', '/api/pm2/upload', {
      path: ctx.appDir,
      filename: 'run.exe',
      contentBase64: Buffer.from('x').toString('base64'),
    });
    assert.equal(badExt.status, 400);

    const removed = await call<{ rel: string }>(
      'DELETE',
      `/api/pm2/file?path=${encodeURIComponent(ctx.appDir)}&file=worker.js`,
    );
    assert.equal(removed.status, 200);
    assert.equal(removed.json.data?.rel, 'worker.js');
    assert.equal(fs.existsSync(path.join(ctx.appDir, 'worker.js')), false);
  });

  it('upload file dari perangkat berukuran besar (di atas 256 KB) diterima', async () => {
    const content = `// ${'a'.repeat(400 * 1024)}\n`;
    assert.ok(Buffer.byteLength(content) > 256 * 1024);
    const upload = await call<Pm2FileWriteResult>('POST', '/api/pm2/upload', {
      path: ctx.appDir,
      filename: 'besar.js',
      contentBase64: Buffer.from(content).toString('base64'),
    });
    assert.equal(upload.status, 201);
    assert.equal(upload.json.data?.rel, 'besar.js');
    assert.equal(fs.readFileSync(path.join(ctx.appDir, 'besar.js'), 'utf8'), content);

    const removed = await call('DELETE', `/api/pm2/file?path=${encodeURIComponent(ctx.appDir)}&file=besar.js`);
    assert.equal(removed.status, 200);
  });

  it('tidak bisa menulis ke folder lain lewat symlink keluar folder', async () => {
    fs.symlinkSync(ctx.otherDir, path.join(ctx.appDir, 'keluar'));
    const res = await call('POST', '/api/pm2/file', {
      path: ctx.appDir,
      file: 'keluar/bocor.js',
      content: 'x',
    });
    assert.ok(res.status === 400 || res.status === 404);
    assert.equal(fs.existsSync(path.join(ctx.otherDir, 'bocor.js')), false);
  });

  it('membuat folder baru, menolak duplikat & traversal, lalu menghapus folder kosong', async () => {
    const created = await call<{ rel: string }>('POST', '/api/pm2/folder', { path: ctx.appDir, folder: 'assets' });
    assert.equal(created.status, 201);
    assert.equal(created.json.data?.rel, 'assets');
    assert.equal(fs.statSync(path.join(ctx.appDir, 'assets')).isDirectory(), true);

    const dup = await call('POST', '/api/pm2/folder', { path: ctx.appDir, folder: 'assets' });
    assert.equal(dup.status, 409);

    const traversal = await call('POST', '/api/pm2/folder', { path: ctx.appDir, folder: '../luar' });
    assert.equal(traversal.status, 400);
    const badName = await call('POST', '/api/pm2/folder', { path: ctx.appDir, folder: 'a b' });
    assert.equal(badName.status, 400);

    const nested = await call<{ rel: string }>('POST', '/api/pm2/folder', { path: ctx.appDir, folder: 'assets/img' });
    assert.equal(nested.status, 201);
    assert.equal(fs.statSync(path.join(ctx.appDir, 'assets', 'img')).isDirectory(), true);

    const nonEmpty = await call('DELETE', `/api/pm2/file?path=${encodeURIComponent(ctx.appDir)}&file=assets`);
    assert.equal(nonEmpty.status, 400);

    const removed = await call('DELETE', `/api/pm2/file?path=${encodeURIComponent(ctx.appDir)}&file=assets/img`);
    assert.equal(removed.status, 200);
    const removedParent = await call('DELETE', `/api/pm2/file?path=${encodeURIComponent(ctx.appDir)}&file=assets`);
    assert.equal(removedParent.status, 200);
    assert.equal(fs.existsSync(path.join(ctx.appDir, 'assets')), false);
  });

  it('mendukung subfolder: buat file, upload, daftar folder, lalu baca dari subfolder', async () => {
    const created = await call<Pm2FileWriteResult>('POST', '/api/pm2/file', {
      path: ctx.appDir,
      file: 'src/app.js',
      content: 'app.listen(3444);\n',
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.data?.rel, 'src/app.js');
    assert.equal(created.json.data?.detectedPort, 3444);

    const upload = await call<Pm2FileWriteResult>('POST', '/api/pm2/upload', {
      path: ctx.appDir,
      filename: 'src/sub/worker.js',
      contentBase64: Buffer.from('console.log("sub");\n').toString('base64'),
    });
    assert.equal(upload.status, 201);
    assert.equal(upload.json.data?.rel, 'src/sub/worker.js');
    assert.equal(fs.existsSync(path.join(ctx.appDir, 'src', 'sub', 'worker.js')), true);

    const rootList = await call<{ path: string; files: Pm2FileEntry[] }>(
      'GET',
      `/api/pm2/files?path=${encodeURIComponent(ctx.appDir)}`,
    );
    assert.equal(rootList.status, 200);
    const rootDir = (rootList.json.data?.files ?? []).find((f) => f.name === 'src');
    assert.equal(rootDir?.kind, 'dir');

    const subList = await call<{ path: string; files: Pm2FileEntry[] }>(
      'GET',
      `/api/pm2/files?path=${encodeURIComponent(path.join(ctx.appDir, 'src'))}`,
    );
    assert.equal(subList.status, 200);
    const names = (subList.json.data?.files ?? []).map((f) => f.name);
    assert.ok(names.includes('app.js'));
    assert.ok(names.includes('sub'));

    const read = await call<Pm2FileContent>(
      'GET',
      `/api/pm2/file?path=${encodeURIComponent(ctx.appDir)}&file=src/app.js`,
    );
    assert.equal(read.status, 200);
    assert.equal(read.json.data?.detectedPort, 3444);

    const uploadTraversal = await call('POST', '/api/pm2/upload', {
      path: ctx.appDir,
      filename: '../bocor.js',
      contentBase64: Buffer.from('x').toString('base64'),
    });
    assert.equal(uploadTraversal.status, 400);
  });

  it('upload membuat folder tujuan otomatis bila belum ada', async () => {
    const freshDir = path.join(ctx.dataDir, 'bot-baru');
    const res = await call<Pm2FileWriteResult>('POST', '/api/pm2/upload', {
      path: freshDir,
      filename: 'bot.js',
      contentBase64: Buffer.from('console.log("new");\n').toString('base64'),
    });
    assert.equal(res.status, 201);
    assert.equal(fs.existsSync(path.join(freshDir, 'bot.js')), true);

    const missingParent = await call('POST', '/api/pm2/upload', {
      path: path.join(freshDir, 'a', 'b', 'c'),
      filename: 'x.js',
      contentBase64: Buffer.from('x').toString('base64'),
    });
    assert.ok(missingParent.status === 404 || missingParent.status === 400);
  });
});

describe('Pengaturan Cloudflare OFF sampai token diisi', () => {
  it('default domain kosong dan cfConfigured false sebelum token diisi', async () => {
    const res = await call<PublicSettings>('GET', '/api/settings');
    assert.equal(res.status, 200);
    assert.equal(res.json.data?.cfConfigured, false);
    assert.equal(res.json.data?.defaultZone, '');
    assert.equal(res.json.data?.cfTokenSet, false);

    const zones = await call<unknown[]>('GET', '/api/zones');
    assert.equal(zones.status, 200);
    assert.deepEqual(zones.json.data, []);
  });

  it('defaultZone boleh dikosongkan dan cfConfigured kembali false setelah token dihapus', async () => {
    const cleared = await call<PublicSettings>('PUT', '/api/settings', { defaultZone: '', clearCfToken: true });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.json.data?.defaultZone, '');
    assert.equal(cleared.json.data?.cfConfigured, false);
  });
});
