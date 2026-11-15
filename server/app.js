import express from 'express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { assertTradable, simulateFill } from './domain.js';

// The API is a local single-user surface. Rejecting non-loopback Host headers
// blocks DNS-rebinding pages even when they omit an Origin header.
export function isLoopbackHost(header = '') {
  let host = String(header).trim().toLowerCase();
  if (!host) return false;
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    host = end > 0 ? host.slice(0, end + 1) : host;
  } else {
    host = host.split(':')[0];
  }
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

/**
 * Build the Express app without opening a port. `index.js` starts it; tests
 * mount it on an ephemeral port with fake feeds.
 */
export function createApp({ store, feeds, liveTrading = false, distDir = null, allowRemote = false, sseIntervalMs = 1000, logErrors = true }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!allowRemote && !isLoopbackHost(req.get('host'))) {
      return res.status(403).json({ error: 'Loopback host required.' });
    }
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
  const blockers = () => (typeof feeds.blockers === 'function' ? feeds.blockers() : []);
  const state = () => ({
    ...feeds.snapshot(),
    portfolio: store.portfolio(),
    metrics: store.metrics(),
    risk: store.risk(Date.now(), blockers()),
    settlementError: feeds.settlementError || null,
  });
  app.get('/api/state', (req, res) => res.json(state()));
  app.get('/api/health', (req, res) => res.json({
    ok: true, mode: liveTrading ? 'live-unimplemented' : 'paper', liveTrading,
    primaryVenue: feeds.primary.id, uptime: process.uptime(),
  }));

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
  }, sseIntervalMs);
  broadcast.unref?.();

  let orderPending = false;
  app.post('/api/paper/orders', async (req, res) => {
    const { requestId, marketId, side, quantity, limitPrice, note } = req.body || {};
    if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId) || typeof marketId !== 'string' ||
        !['yes', 'no'].includes(side) || !Number.isInteger(quantity) || typeof limitPrice !== 'number' ||
        (note != null && (typeof note !== 'string' || note.length > 500))) return res.status(400).json({ error: 'Invalid paper-order input.' });
    const existing = store.byRequest(requestId);
    if (existing) return res.json(existing);
    const feedBlockers = blockers();
    const risk = store.risk(Date.now(), feedBlockers);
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
      const trade = store.addTrade({ requestId, market, side, fill, model: feeds.model(), note, blockers: feedBlockers });
      res.status(201).json(trade);
    } catch (e) { res.status(400).json({ error: e.message }); }
    finally { orderPending = false; }
  });

  app.get('/api/risk', (req, res) => res.json(store.risk(Date.now(), blockers())));
  app.post('/api/risk/kill', (req, res) => {
    const { engaged, reason } = req.body || {};
    if (typeof engaged !== 'boolean' || (reason != null && (typeof reason !== 'string' || reason.length > 200))) {
      return res.status(400).json({ error: 'Invalid kill-switch input.' });
    }
    const killSwitch = store.setKillSwitch(engaged, reason);
    res.json({ ...store.risk(Date.now(), blockers()), killSwitch });
  });

  app.get('/api/export/:kind', (req, res) => {
    const readers = { trades: () => store.trades(), predictions: () => store.predictions(), observations: () => store.observations() };
    if (!Object.hasOwn(readers, req.params.kind)) return res.status(404).json({ error: 'Unknown export.' });
    res.attachment(`quarter-signal-${req.params.kind}.json`).json({
      exportedAt: new Date().toISOString(), mode: liveTrading ? 'live-unimplemented' : 'paper', records: readers[req.params.kind](),
    });
  });

  if (distDir && existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('/{*path}', (req, res, next) => req.path.startsWith('/api/') ? next() : res.sendFile(resolve(distDir, 'index.html')));
  }
  app.use((err, req, res, next) => { // Express error handler also covers malformed JSON.
    if (logErrors) console.error(err.message);
    res.status(err.status || 500).json({ error: err.status === 400 ? 'Malformed request.' : 'Unexpected server error.' });
  });

  function close() {
    clearInterval(broadcast);
    for (const client of clients) client.end();
    clients.clear();
  }
  return { app, close, state };
}
