// Multi-market research desk (additive). It composes the existing core modules
// without editing them: venue adapters use canonical.js, the model is domain.js
// forecast(), and all persistence goes through Store's venue-agnostic API.

import { getJson } from './net.js';
import { KalshiMarketVenue } from './venues/kalshi-market.js';
import { PolymarketVenue } from './venues/polymarket.js';
import { ASSETS, getAsset, windowStart } from './venues/assets.js';
import { forecast, simulateFill } from './domain.js';
import { assertTradable, QUOTE_MAX_AGE } from './venues/canonical.js';

const COINBASE = 'https://api.exchange.coinbase.com';
const POLL_MS = 5_000;
const CANDLE_MS = 30_000;

function repeating(fn, ms, timers) {
  let stopped = false, timer;
  const run = async () => {
    try { await fn(); } catch (e) { console.error(`[multi] ${e.message}`); }
    if (!stopped) timer = setTimeout(run, ms);
  };
  run();
  timers.push(() => { stopped = true; clearTimeout(timer); });
}

const publicMarket = (market) => {
  if (!market) return null;
  const { raw, ...rest } = market;
  return rest;
};

export class MultiMarketDesk {
  constructor(store, { assets = Object.keys(ASSETS), config = {} } = {}) {
    this.store = store;
    this.timers = [];
    this.assets = assets.map(getAsset);
    this.venues = [];
    this.byId = {};
    this.venueAssets = new Map();
    for (const asset of this.assets) {
      for (const venue of [
        new KalshiMarketVenue({ asset, ...(config.kalshi || {}) }),
        new PolymarketVenue({ asset, ...(config.polymarket || {}) }),
      ]) {
        this.venues.push(venue);
        this.byId[venue.id] = venue;
        this.venueAssets.set(venue.id, asset);
      }
    }
    this.markets = new Map();      // venueId -> canonical market
    this.prices = new Map();       // asset symbol -> { price, at, bid, ask }
    this.candles = new Map();      // asset symbol -> closed 1-minute candles
    this.candleFetchedAt = new Map(); // asset symbol -> last candle fetch time
    this.statuses = {};
    this.settlementError = null;
    this.settlementErrorAt = null;
  }

  status(name, state, error) {
    this.statuses[name] = { ...this.statuses[name], state, error: error || null };
  }

  get primary() { return this.byId['kalshi-btc'] || this.venues[0]; }
  get market() { return this.markets.get(this.primary.id) || null; }

  blockers(now = Date.now()) {
    const out = [];
    if (!this.markets.size) return out;
    for (const [id, market] of this.markets) {
      const status = this.statuses[id];
      if (status?.state === 'error') out.push(`${id} feed error: ${status.error}`);
      // Match the entry gate's freshness requirement exactly (12s), not a looser banner.
      if (market.bookAt && now - market.bookAt > QUOTE_MAX_AGE) out.push(`${id} order book is stale.`);
    }
    for (const asset of this.assets) {
      const ref = this.prices.get(asset.symbol);
      if (!ref || now - ref.at > 30_000) out.push(`${asset.symbol} reference price is stale.`);
    }
    if (this.settlementErrorAt && now - this.settlementErrorAt > 600_000) {
      out.push(`Settlement checks have failed for over 10 minutes: ${this.settlementError}`);
    }
    return out;
  }

  async pollTicker(asset) {
    try {
      const { data } = await getJson(`${COINBASE}/products/${asset.coinbaseProduct}/ticker`);
      const price = Number(data.price);
      const at = Date.parse(data.time);
      if (price > 0 && Number.isFinite(at)) {
        this.prices.set(asset.symbol, { price, at, bid: Number(data.bid) || null, ask: Number(data.ask) || null });
        this.status(`ref-${asset.symbol}`, 'connected', null);
      }
    } catch (e) { this.status(`ref-${asset.symbol}`, 'error', e.message); }
  }

  async pollCandles(asset) {
    const stamp = Date.now();
    try {
      const { data } = await getJson(`${COINBASE}/products/${asset.coinbaseProduct}/candles?granularity=60&_=${stamp}`);
      this.candles.set(asset.symbol, data
        .map(([t, low, high, open, close, volume]) => ({ time: t * 1000, low, high, open, close, volume, fetchedAt: stamp }))
        .filter((c) => [c.time, c.low, c.high, c.open, c.close, c.volume].every(Number.isFinite) && c.time + 61_000 <= stamp)
        .sort((a, b) => a.time - b.time));
      this.candleFetchedAt.set(asset.symbol, stamp);
      this.status(`candles-${asset.symbol}`, 'connected', null);
    } catch (e) { this.status(`candles-${asset.symbol}`, 'error', e.message); }
  }

  async pollReference(asset) {
    await Promise.all([this.pollTicker(asset), this.pollCandles(asset)]);
  }

  async refreshVenue(id) {
    const venue = this.byId[id];
    if (!venue) return null;
    try {
      const market = await venue.discover();
      if (!market) {
        this.markets.delete(id);
        this.status(id, 'waiting', 'No current accepting market.');
        return null;
      }
      const fresh = await venue.refresh(market);
      this.markets.set(id, fresh);
      this.status(id, 'connected', null);
      return fresh;
    } catch (e) {
      // Never keep trading against a book from before the venue error.
      this.markets.delete(id);
      this.status(id, 'error', e.message);
      return null;
    }
  }

  async refreshMarket(venueId, marketId) {
    const venue = this.byId[venueId];
    if (!venue) throw new Error(`Unknown venue ${venueId}.`);
    const current = this.markets.get(venueId);
    if (!current || current.id !== marketId) throw new Error('The market has rotated. Review the current contract.');
    const fresh = await venue.refresh(current);
    this.markets.set(venueId, fresh);
    return fresh;
  }

  modelFor(venueId) {
    const market = this.markets.get(venueId);
    const asset = this.venueAssets.get(venueId);
    if (!market || !asset) return { probability: null, reason: 'No active market.' };
    const ref = this.prices.get(asset.symbol);
    return forecast({
      candles: this.candles.get(asset.symbol) || [],
      price: ref?.price, priceAt: ref?.at,
      target: market.target, closeTime: market.closeTime,
      source: `${asset.symbol} Coinbase proxy`,
    });
  }

  snapshot() {
    const btcRef = this.prices.get('BTC') || {};
    const legacy = this.markets.get('kalshi-btc') || null;
    return {
      now: Date.now(),
      assets: this.assets.map((a) => a.symbol),
      markets: this.venues.map((v) => ({ id: v.id, label: v.label, venue: publicMarket(this.markets.get(v.id)) })),
      feeds: this.statuses,
      models: Object.fromEntries(this.venues.map((v) => [v.id, this.modelFor(v.id)])),
      settlementError: this.settlementError,
      // Backwards-compatible shape for the existing core UI / createApp().
      coinbase: { price: btcRef.price, priceAt: btcRef.at, bid: btcRef.bid, ask: btcRef.ask,
        candles: this.candles.get('BTC') || [], book: { bids: [], asks: [], at: null },
        // The additive desk has no L2 WebSocket tape; report that honestly
        // while still supplying the fields the unmodified UI reads.
        candleError: this.statuses['candles-BTC']?.error || null,
        imbalance: null, flow: null, tradesObserved: 0,
        momentum: (() => {
          const completed = (this.candles.get('BTC') || []).filter(c => c.time + 60_000 <= Date.now());
          const prior = completed.at(-6)?.close;
          return prior && btcRef.price ? btcRef.price / prior - 1 : null;
        })() },
      market: publicMarket(legacy),
      kalshi: publicMarket(legacy),
      venues: this.venues.map((v) => ({ id: v.id, label: v.label, status: v.status, configured: v.configured })),
      polymarket: publicMarket(this.markets.get('polymarket-btc')),
      model: this.modelFor('kalshi-btc'),
    };
  }

  /** A feeds-shaped facade so the unmodified createApp() can drive this desk. */
  asFeeds() {
    const desk = this;
    return {
      get id() { return desk.primary.id; },
      get primary() { return { id: desk.primary.id }; },
      get market() { return desk.market; },
      get settlementError() { return desk.settlementError; },
      snapshot: () => desk.snapshot(),
      blockers: () => desk.blockers(),
      refreshMarket: (id) => desk.refreshMarket(desk.primary.id, id),
      model: () => desk.modelFor(desk.primary.id),
    };
  }

  start() {
    for (const asset of this.assets) {
      repeating(() => this.pollTicker(asset), POLL_MS, this.timers);
      repeating(() => this.pollCandles(asset), CANDLE_MS, this.timers);
    }
    for (const venue of this.venues) repeating(() => this.refreshVenue(venue.id), POLL_MS, this.timers);

    repeating(async () => {
      let lastError = null;
      for (const p of this.store.pending()) {
        const venue = this.byId[p.venue];
        if (!venue) { lastError = `${p.venue}/${p.marketId}: unknown venue; not settling against another exchange.`; continue; }
        try {
          const closeTime = this.closeTimeFor(p);
          const settlement = venue.id.startsWith('polymarket-')
            ? await venue.fetchSettlement(p.marketId, closeTime)
            : await venue.fetchSettlement(p.marketId);
          this.store.settle(p.venue, p.marketId, settlement.result, settlement.status);
        } catch (e) { lastError = `${p.venue}/${p.marketId}: ${e.message}`; }
      }
      this.settlementError = lastError;
      if (lastError) this.settlementErrorAt = this.settlementErrorAt || Date.now();
      else this.settlementErrorAt = null;
    }, 20_000, this.timers);

    repeating(() => this.recordPredictions(), 5_000, this.timers);
    repeating(() => this.recordObservations(), 5_000, this.timers);
  }

  recordPredictions(now = Date.now()) {
    for (const [venueId, market] of this.markets) {
      this.store.recordPrediction(market, this.modelFor(venueId), {
        price: this.prices.get(this.venueAssets.get(venueId)?.symbol)?.price,
        candles: this.candles.get(this.venueAssets.get(venueId)?.symbol)?.slice(-121),
        book: market.book, bookAt: market.bookAt, rtt: market.rtt,
      }, now);
    }
  }

  /** One row per tick with all assets; store.observe keys rows by timestamp. */
  recordObservations(now = Date.now()) {
    const byAsset = {};
    for (const asset of this.assets) {
      const key = asset.symbol.toLowerCase();
      const ref = this.prices.get(asset.symbol);
      const kalshi = this.markets.get(`kalshi-${key}`);
      const poly = this.markets.get(`polymarket-${key}`);
      const model = this.modelFor(`kalshi-${key}`);
      byAsset[asset.symbol] = {
        price: ref?.price, priceAt: ref?.at,
        target: kalshi?.target, marketId: kalshi?.id, venue: kalshi?.venue,
        probability: model.probability, modelSource: model.source,
        kalshiAsk: kalshi?.book.yes[0]?.[0], kalshiBookAt: kalshi?.bookAt, kalshiRtt: kalshi?.rtt,
        polyAsk: poly?.book.yes[0]?.[0], polyBookAt: poly?.bookAt, polyRtt: poly?.rtt,
        candleFetchedAt: this.candleFetchedAt.get(asset.symbol) || null,
        candles: this.candles.get(asset.symbol)?.slice(-3) || [],
      };
    }
    this.store.observe({ assets: byAsset }, now);
  }

  closeTimeFor(pending) {
    const trade = this.store.trades().find((t) => t.venue === pending.venue && t.marketId === pending.marketId);
    if (trade) return trade.closeTime;
    const prediction = this.store.predictions().find((r) => r.venue === pending.venue && r.marketId === pending.marketId);
    return prediction?.closeTime || null;
  }

  stop() { for (const stop of this.timers) stop(); }
}
