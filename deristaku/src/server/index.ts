import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { Store } from './store.js';

const config = loadConfig();
const store = new Store(config.dataDir, {
  vpsIp: config.vpsIp,
  defaultZone: config.defaultZone,
  adminPasswordEnv: config.adminPasswordEnv,
});

if (store.initialPassword) {
  console.warn(`[deristaku] Password admin awal dibuat otomatis: ${store.initialPassword}`);
  console.warn('[deristaku] Segera ganti lewat menu Pengaturan setelah masuk.');
}

const app = createApp({ store, config });
const host = process.env.HOST ?? '127.0.0.1';

app.listen(config.port, host, () => {
  console.log(`[deristaku] Panel berjalan di http://${host}:${config.port}`);
  console.log(`[deristaku] Mode: ${config.simulate ? 'simulasi (nginx tidak diubah)' : 'live (nginx dikelola)'}`);
});
