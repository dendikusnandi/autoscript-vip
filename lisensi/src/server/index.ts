import { bootstrapStore, createApp } from './app.js';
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
  const app = createApp({ config, store, cf });
  app.listen(config.port, config.bindHost, () => {
    console.log(`autoscript-license mendengarkan di http://${config.bindHost}:${config.port}`);
  });
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
