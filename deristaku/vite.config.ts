import { spawn, type ChildProcess } from 'node:child_process';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const apiPort = Number(process.env.SERVER_PORT ?? 8787);

function deristakuApi(port: number): Plugin {
  let child: ChildProcess | null = null;
  return {
    name: 'deristaku-api',
    apply: 'serve',
    configureServer(server) {
      child = spawn('npx', ['tsx', 'watch', 'src/server/index.ts'], {
        stdio: 'inherit',
        env: { ...process.env, PORT: '', SERVER_PORT: String(port) },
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
  plugins: [react(), deristakuApi(apiPort)],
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
