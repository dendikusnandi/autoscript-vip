import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const apiPort = Number(process.env.SERVER_PORT ?? 8797);

const DEV_API_DEFAULTS: Record<string, string> = {
  LICENSE_SIMULATE: '1',
  LICENSE_ALLOW_LOCAL_HOSTS: '1',
  LICENSE_COOKIE_SECURE: '0',
  LICENSE_DATA_DIR: path.resolve('data/dev'),
};

function licenseApi(port: number): Plugin {
  let child: ChildProcess | null = null;
  return {
    name: 'license-api',
    apply: 'serve',
    configureServer(server) {
      child = spawn('npx', ['tsx', 'watch', 'src/server/index.ts'], {
        stdio: 'inherit',
        env: { ...DEV_API_DEFAULTS, ...process.env, SERVER_PORT: String(port) },
      });
      const stop = () => {
        if (child && !child.killed) child.kill('SIGTERM');
        child = null;
      };
      server.httpServer?.once('close', stop);
      process.once('exit', stop);
    },
  };
}

export default defineConfig({
  root: 'web',
  plugins: [react(), licenseApi(apiPort)],
  server: {
    host: true,
    allowedHosts: true,
    port: 3000,
    strictPort: true,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: '../dist/web',
    emptyOutDir: true,
  },
});
