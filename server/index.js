import express from 'express';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from './store.js';
import { Feeds } from './feeds.js';
import { assertTradable, simulateFill } from './domain.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const store = new Store(process.env.DB_PATH || resolve(root, 'data/research.sqlite'));
const feeds = new Feeds(store);
// Live trading is not implemented; execution is always simulated. The flag is
// surfaced so the guard is explicit and testable.
const LIVE_TRADING = process.env.LIVE_TRADING === 'true';
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    // Local single-user application. Same-origin JSON writes only.
    const origin = req.get('origin');
    if (origin) {
      let host;
      try { host = new URL(origin).host; } catch { return res.status(403).json({ error: 'Same-origin requests required.' }); }
      if (host !== req.get('host')) return res.status(403).json({ error: 'Same-origin requests required.' });
    }
    if (!req.is('application/json')) return res.status(415).json({ error: 'JSON required.' });
  }
  next();
});
const state = () => ({ ...feeds.snapshot(), portfolio: store.portfolio(), metrics: store.metrics(), risk: store.risk(), settlementError: feeds.settlementError || null });
app.get('/api/state', (req, res) => res.json(state()));
app.get('/api/health', (req, res) => res.json({ ok: true, mode: LIVE_TRADING ? 'live-unimplemented' : 'paper', liveTrading: LIVE_TRADING, primaryVenue: feeds.primary.id, uptime: process.uptime() }));
const clients = new Set();
const MAX_SSE_CLIENTS = 50;
app.get('/api/events', (req, res) => {
  if (clients.size >= MAX_SSE_CLIENTS) return res.status(503).json({ error: 'Too many live connections.' });
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(`data: ${JSON.stringify(state())}\n\n`);
  clients.add(res);
  req.on('close', () => clients.delete(res));
});
const broadcast = setInterval(() => {
  if (!clients.size) return;
  const data = `data: ${JSON.stringify(state())}\n\n`;
  for (const client of clients) {
    if (client.writableLength > 1_000_000) { client.end(); clients.delete(client); }
    else client.write(data);
  }
}, 1000);

let orderPending = false;
app.post('/api/paper/orders', async (req, res) => {
  const { requestId, marketId, side, quantity, limitPrice, note } = req.body || {};
  if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId) || typeof marketId !== 'string' ||
      !['yes', 'no'].includes(side) || !Number.isInteger(quantity) || typeof limitPrice !== 'number' ||
      (note != null && (typeof note !== 'string' || note.length > 500))) return res.status(400).json({ error: 'Invalid paper-order input.' });
  const existing = store.byRequest(requestId);
  if (existing) return res.json(existing);
  const risk = store.risk();
  if (risk.halted) return res.status(409).json({ error: risk.reason || 'Paper trading is halted.' });
  if (orderPending) return res.status(409).json({ error: 'A paper order is already being evaluated.' });
  orderPending = true;
  try {
    if (feeds.market?.id !== marketId) throw new Error('The market has rotated. Review the current contract.');
    // Delay then re-read: never grant a fill at the old quote the user clicked.
    await delay(300);
    const market = await feeds.refreshMarket(marketId);
    assertTradable(market);
    const fill = simulateFill({ levels: market.book[side], quantity, limitPrice, fee: market.fee });
    const trade = store.addTrade({ requestId, market, side, fill, model: feeds.model(), note });
    res.status(201).json(trade);
  } catch (e) { res.status(400).json({ error: e.message }); }
  finally { orderPending = false; }
});

app.get('/api/risk', (req, res) => res.json(store.risk()));
app.post('/api/risk/kill', (req, res) => {
  const { engaged, reason } = req.body || {};
  if (typeof engaged !== 'boolean' || (reason != null && (typeof reason !== 'string' || reason.length > 200))) {
    return res.status(400).json({ error: 'Invalid kill-switch input.' });
  }
  const killSwitch = store.setKillSwitch(engaged, reason);
  res.json({ ...store.risk(), killSwitch });
});

app.get('/api/export/:kind', (req, res) => {
  const readers = { trades: () => store.trades(), predictions: () => store.predictions(), observations: () => store.observations() };
  if (!Object.hasOwn(readers, req.params.kind)) return res.status(404).json({ error: 'Unknown export.' });
  res.attachment(`quarter-signal-${req.params.kind}.json`).json({ exportedAt: new Date().toISOString(), mode: LIVE_TRADING ? 'live-unimplemented' : 'paper', records: readers[req.params.kind]() });
});
const dist = resolve(root, 'dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get('/{*path}', (req, res, next) => req.path.startsWith('/api/') ? next() : res.sendFile(resolve(dist, 'index.html')));
}
app.use((err, req, res, next) => { // Express error handler also covers malformed JSON.
  console.error(err.message);
  res.status(err.status || 500).json({ error: err.status === 400 ? 'Malformed request.' : 'Unexpected server error.' });
});
const server = app.listen(Number(process.env.PORT || 3100), process.env.HOST || '127.0.0.1', () => {
  const host = process.env.HOST || '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) console.warn(`WARNING: HOST=${host} exposes this unauthenticated local app beyond loopback.`);
  console.log(`Quarter Signal: http://${host}:${process.env.PORT || 3100} · paper research · venue ${feeds.primary.id}`);
  feeds.start();
});
function stop() {
  clearInterval(broadcast);
  feeds.stop();
  for (const client of clients) client.end();
  server.close(() => { store.close(); process.exit(0); });
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
