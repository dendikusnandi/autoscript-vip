import { bootstrapStore } from './app.js';
import { HttpCloudflareClient, SimulatedCloudflareClient } from './cloudflare.js';
import { loadConfig } from './config.js';
import { Store } from './store.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const store = new Store(config.dbPath);
  const cf = config.simulate
    ? new SimulatedCloudflareClient()
    : new HttpCloudflareClient({
        token: config.cfApiToken,
        email: config.cfAuthEmail,
        authKey: config.cfApiKey,
      });
  await bootstrapStore(config, store, cf);
  const domains = store.listDomains();
  console.log(`Seed selesai: ${domains.length} domain (${domains.map((d) => d.name).join(', ')})`);
  store.close();
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
