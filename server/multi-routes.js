// Additive read/paper-order routes for the multi-market desk.
// createApp()'s existing /api loopback + same-origin middleware also covers
// these routes because they are mounted on the same Express app after it.

import { setTimeout as delay } from 'node:timers/promises';
import { assertTradable, simulateFill } from './domain.js';

export function mountMultiRoutes(app, desk, store) {
  const state = () => ({
    ...desk.snapshot(),
    portfolio: store.portfolio(),
    metrics: store.metrics(),
    risk: store.risk(Date.now(), desk.blockers()),
  });

  app.get('/api/multi/state', (req, res) => res.json(state()));
  app.get('/api/multi/markets', (req, res) => {
    res.json(desk.venues.map((v) => ({
      id: v.id, label: v.label, status: v.status, configured: v.configured,
      market: (() => { const m = desk.markets.get(v.id); if (!m) return null; const { raw, ...rest } = m; return rest; })(),
      model: desk.modelFor(v.id),
    })));
  });

  let orderPending = false;
  app.post('/api/multi/paper/orders', async (req, res) => {
    const { requestId, venueId, marketId, side, quantity, limitPrice, note } = req.body || {};
    if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId) ||
        typeof venueId !== 'string' || typeof marketId !== 'string' ||
        !['yes', 'no'].includes(side) || !Number.isInteger(quantity) ||
        typeof limitPrice !== 'number' ||
        (note != null && (typeof note !== 'string' || note.length > 500))) {
      return res.status(400).json({ error: 'Invalid paper-order input.' });
    }
    const existing = store.byRequest(requestId);
    if (existing) return res.json(existing);
    const blockers = desk.blockers();
    const risk = store.risk(Date.now(), blockers);
    if (risk.halted) return res.status(409).json({ error: risk.reason || 'Paper trading is halted.' });
    if (orderPending) return res.status(409).json({ error: 'A paper order is already being evaluated.' });
    orderPending = true;
    try {
      // Delay then re-read: never grant a fill at the quote the user clicked.
      await delay(300);
      const market = await desk.refreshMarket(venueId, marketId);
      assertTradable(market, Date.now());
      // A paper entry without a frozen forecast is not a test of anything.
      // Polymarket has no published strike, so this deliberately blocks it.
      const model = desk.modelFor(venueId);
      if (!Number.isFinite(model.probability)) {
        throw new Error(`No usable forecast for ${venueId}: ${model.reason || 'model unavailable'}. Paper entries require a frozen probability.`);
      }
      // Recompute feed health after the delay; a blocker that arose while
      // waiting must still stop the order.
      const freshBlockers = desk.blockers();
      const freshRisk = store.risk(Date.now(), freshBlockers);
      if (freshRisk.halted) throw new Error(freshRisk.reason || 'Paper trading is halted.');
      const fill = simulateFill({ levels: market.book[side], quantity, limitPrice, fee: market.fee });
      const trade = store.addTrade({
        requestId, market, side, fill, model, note, blockers: freshBlockers,
      });
      res.status(201).json(trade);
    } catch (e) { res.status(400).json({ error: e.message }); }
    finally { orderPending = false; }
  });
}
