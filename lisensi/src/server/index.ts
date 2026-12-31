import { bootstrapStore, createApp } from './app.js';
import { HttpCloudflareClient, SimulatedCloudflareClient, type CfClient } from './cloudflare.js';
import { loadConfig } from './config.js';
import { NodeDb } from './node-db.js';
import { Store } from './store.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = new NodeDb(config.dbPath);
  const store = new Store(db);
  const cf: CfClient = config.simulate
    ? new SimulatedCloudflareClient()
    : new HttpCloudflareClient({
        token: config.cfApiToken || undefined,
        email: config.cfAuthEmail || undefined,
        authKey: config.cfApiKey || undefined,
      });
  await bootstrapStore(config, store, cf);
  const app = createApp({ config, store, cf });
  app.listen(config.port, config.bindHost, () => {
    console.log(`[lisensi-api] http://${config.bindHost}:${config.port}`);
  });
  const shutdown = () => {
    app.close();
    db.close();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
