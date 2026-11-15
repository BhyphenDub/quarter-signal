import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { Feeds } from './feeds.js';
import { createApp } from './app.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Live trading is not implemented. Fail closed rather than let an operator
// believe the flag enables anything.
const LIVE_TRADING = process.env.LIVE_TRADING === 'true';
if (LIVE_TRADING) {
  console.error('LIVE_TRADING is not implemented. Unset it; this build is paper-only.');
  process.exit(1);
}
const store = new Store(process.env.DB_PATH || resolve(root, 'data/research.sqlite'));
const feeds = new Feeds(store);
const allowRemote = process.env.ALLOW_REMOTE === 'true';
const { app, close: closeApp } = createApp({
  store, feeds, liveTrading: LIVE_TRADING, distDir: resolve(root, 'dist'), allowRemote,
});

const server = app.listen(Number(process.env.PORT || 3100), process.env.HOST || '127.0.0.1', () => {
  const host = process.env.HOST || '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
    console.warn(`WARNING: HOST=${host} exposes this unauthenticated local app beyond loopback. Set ALLOW_REMOTE=true only if you intend this.`);
  }
  console.log(`Quarter Signal: http://${host}:${process.env.PORT || 3100} · paper research · venue ${feeds.primary.id}`);
  feeds.start();
});
function stop() {
  closeApp();
  feeds.stop();
  server.close(() => { store.close(); process.exit(0); });
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
