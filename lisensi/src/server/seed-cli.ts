import { bootstrapStore } from './app.js';
import { HttpCloudflareClient, SimulatedCloudflareClient } from './cloudflare.js';
import { loadConfig } from './config.js';
import { NodeDb } from './node-db.js';
import { Store } from './store.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = new NodeDb(config.dbPath);
  const store = new Store(db);
  const cf = config.simulate
    ? new SimulatedCloudflareClient()
    : new HttpCloudflareClient({
        token: config.cfApiToken || undefined,
        email: config.cfAuthEmail || undefined,
        authKey: config.cfApiKey || undefined,
      });
  await bootstrapStore(config, store, cf);
  const domains = await store.listDomains();
  console.log(`Seed selesai: ${domains.length} domain (${domains.map((d) => d.name).join(', ')})`);
  db.close();
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
