// Multi-market entry point. Composes the UNMODIFIED core app + Store with the
// additive MultiMarketDesk. Paper-only; live trading remains unimplemented.

import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { MultiMarketDesk } from './multi.js';
import { createApp } from './app.js';
import { mountMultiRoutes } from './multi-routes.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (process.env.LIVE_TRADING === 'true') {
  console.error('LIVE_TRADING is not implemented. Unset it; this build is paper-only.');
  process.exit(1);
}

const store = new Store(process.env.DB_PATH || resolve(root, 'data/research.sqlite'));
const desk = new MultiMarketDesk(store, {
  assets: (process.env.MULTI_ASSETS || 'BTC,ETH,SOL').split(',').map((s) => s.trim()).filter(Boolean),
});
const allowRemote = process.env.ALLOW_REMOTE === 'true';
const { app, close: closeApp } = createApp({
  store, feeds: desk.asFeeds(), liveTrading: false,
  distDir: resolve(root, 'dist'), allowRemote,
});
mountMultiRoutes(app, desk, store);

const port = Number(process.env.PORT || 3100);
const host = process.env.HOST || '127.0.0.1';
const server = app.listen(port, host, () => {
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
    console.warn(`WARNING: HOST=${host} exposes this unauthenticated local app beyond loopback. Set ALLOW_REMOTE=true only if you intend this.`);
  }
  console.log(`Quarter Signal (multi): http://${host}:${port} · paper research · ${desk.venues.length} venue adapters`);
  desk.start();
});

function stop() {
  closeApp();
  desk.stop();
  server.close(() => { store.close(); process.exit(0); });
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
