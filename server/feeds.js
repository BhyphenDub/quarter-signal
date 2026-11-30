import WebSocket from 'ws';
import { readFileSync } from 'node:fs';
import { createPrivateKey, sign, constants } from 'node:crypto';
import { getJson } from './net.js';
import { createVenues } from './venues/index.js';
import { KALSHI_MARKET_CHANNELS, KALSHI_PRIVATE_CHANNELS, snapshotBids, applyDelta, canonicalFromBids, kalshiQuote, kalshiTrade, kalshiLifecycle } from './venues/kalshi-stream.js';
import { number, forecast } from './domain.js';

const COINBASE = 'https://api.exchange.coinbase.com';
const GAMMA = 'https://gamma-api.polymarket.com';
const CLOB = 'https://clob.polymarket.com';

function repeating(fn, ms, timers) {
  let stopped = false;
  let timer;
  const run = async () => {
    try { await fn(); } catch (e) { console.error(e.message); }
    if (!stopped) timer = setTimeout(run, ms);
  };
  run();
  timers.push(() => { stopped = true; clearTimeout(timer); });
}

function stream(url, options, subscribe, receive, status, timers, reset = () => {}) {
  let stopped = false, socket, timer, watchdog, backoff = 1000;
  const connect = () => {
    if (stopped) return;
    let lastMessage = Date.now();
    try { socket = new WebSocket(url, typeof options === 'function' ? options() : options); }
    catch (e) { status('error', e.message); timer = setTimeout(connect, 30_000); return; }
    socket.on('open', () => { reset(); status('connected'); subscribe(socket); });
    socket.on('message', raw => {
      lastMessage = Date.now();
      backoff = 1000;
      try { receive(JSON.parse(raw.toString()), socket); } catch (e) { status('error', e.message); }
    });
    socket.on('ping', () => { lastMessage = Date.now(); });
    socket.on('error', e => status('error', e.message));
    watchdog = setInterval(() => { if (Date.now() - lastMessage > 20_000) socket.terminate(); }, 5000);
    socket.on('close', () => {
      clearInterval(watchdog);
      reset();
      status('reconnecting');
      if (!stopped) timer = setTimeout(connect, backoff + Math.random() * 300);
      backoff = Math.min(30_000, backoff * 2);
    });
  };
  connect();
  timers.push(() => { stopped = true; clearTimeout(timer); clearInterval(watchdog); socket?.terminate(); });
}

/** Fresh Kalshi WS auth headers per connection; null when no private key is set. */
function kalshiWsOptions() {
  if (!process.env.KALSHI_API_KEY_ID || !process.env.KALSHI_PRIVATE_KEY_PATH) return null;
  let key;
  try { key = createPrivateKey(readFileSync(process.env.KALSHI_PRIVATE_KEY_PATH)); }
  catch { return null; }
  const timestamp = String(Date.now());
  const message = Buffer.from(`${timestamp}GET/trade-api/ws/v2`);
  const signature = key.asymmetricKeyType === 'ed25519' ? sign(null, message, key)
    : sign('sha256', message, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST });
  return { headers: {
    'KALSHI-ACCESS-KEY': process.env.KALSHI_API_KEY_ID,
    'KALSHI-ACCESS-TIMESTAMP': timestamp,
    'KALSHI-ACCESS-SIGNATURE': signature.toString('base64'),
  } };
}

export class Feeds {
  constructor(store) {
    this.store = store;
    this.timers = [];
    this.venues = createVenues({
      kalshi: {
        baseUrl: process.env.KALSHI_BASE_URL || undefined,
        series: process.env.KALSHI_SERIES || undefined,
        apiKey: process.env.KALSHI_API_KEY_ID || null,
        privateKey: process.env.KALSHI_PRIVATE_KEY_PATH || null,
      },
      cde: {
        baseUrl: process.env.CDE_BASE_URL || undefined,
        apiKey: process.env.CDE_API_KEY || null,
        secret: process.env.CDE_API_SECRET || null,
        passphrase: process.env.CDE_API_PASSPHRASE || null,
      },
    });
    this.primary = this.venues.primary;
    this.candles = [];
    this.candleFetchedAt = null;
    this.price = null;
    this.priceAt = null;
    this.bid = null;
    this.ask = null;
    this.bids = new Map();
    this.asks = new Map();
    this.bookAt = null;
    this.lastSequence = 0;
    this.tape = [];
    this.market = null;
    this.polymarket = null;
    this.reference = null;
    this.settlementError = null;
    this.settlementErrorAt = null;
    this.primaryOkAt = null;
    this.primaryError = null;
    // Kalshi v2 market-data stream (public channels; private ones only when
    // credentials are configured). Books are bid ladders; asks are implied.
    this.kalshiWsSocket = null;
    this.kalshiWsTicker = null;
    this.kalshiBids = { yes: [], no: [] };
    this.kalshiWsBook = null;
    this.kalshiWsBookAt = null;
    this.kalshiWsSeq = 0;
    this.kalshiWsQuote = null;
    this.kalshiWsTape = [];
    this.kalshiWsFills = [];
    this.statuses = {
      coinbase: { state: 'connecting', transport: 'WebSocket · ticker + 50ms L2 batches' },
      [this.primary.id]: { state: 'connecting', transport: 'WebSocket · ticker + orderbook_delta + trade + lifecycle; REST metadata' },
      cde: { state: this.venues.byId.cde.status, transport: 'Coinbase Derivatives: Predictions · institutional' },
      polymarket: { state: 'connecting', transport: 'REST · 5s polling (may be cached)' },
      benchmark: { state: 'not configured', transport: 'Authenticated BRTI WebSocket · optional' },
    };
  }
  status(name, state, error) {
    this.statuses[name] = { ...this.statuses[name], state, error: error || null };
  }
  async loadCandles() {
    try {
      const fetchedAt = Date.now();
      // Coinbase's public candle endpoint is CDN-cached for ~3 minutes. A
      // cache-busting query keeps the snapshot current; without it the model
      // rejects the feed as stale.
      const { data } = await getJson(`${COINBASE}/products/BTC-USD/candles?granularity=60&_=${fetchedAt}`);
      // Keep only candles that had already closed (with a one-second grace)
      // before this fetch. The forming candle is excluded at the source, so a
      // later forecast cannot mistake an old partial snapshot for a final close.
      this.candles = data.map(([t, low, high, open, close, volume]) => ({ time: t * 1000, low, high, open, close, volume, fetchedAt }))
        .filter(c => [c.time, c.low, c.high, c.open, c.close, c.volume].every(Number.isFinite) && c.time + 61_000 <= fetchedAt)
        .sort((a, b) => a.time - b.time);
      this.candleFetchedAt = fetchedAt;
      this.candleError = null;
    } catch (e) { this.candleError = e.message; }
  }
  tick(m, transport) {
    const at = Date.parse(m.time);
    const p = number(m.price);
    if (!p || !Number.isFinite(at) || (this.priceAt && at < this.priceAt)) return;
    this.price = p;
    this.priceAt = at;
    this.bid = number(m.best_bid ?? m.bid);
    this.ask = number(m.best_ask ?? m.ask);
    this.statuses.coinbase = { ...this.statuses.coinbase, state: transport === 'WebSocket' ? 'connected' : 'REST fallback', lastAt: Date.now(), sourceAt: at, lag: Date.now() - at, error: null };
    if (transport === 'WebSocket') this.tape.push({ at, price: p, size: number(m.last_size) || 0, aggressor: m.side === 'sell' ? 'buy' : 'sell' });
    this.tape = this.tape.filter(t => t.at > Date.now() - 60_000).slice(-5000);
  }
  startCoinbase() {
    stream('wss://ws-feed.exchange.coinbase.com', {}, ws => ws.send(JSON.stringify({
      type: 'subscribe', product_ids: ['BTC-USD'], channels: ['ticker', 'heartbeat', 'level2_batch'],
    })), m => {
      if (m.type === 'error') throw new Error(m.message);
      if (m.type === 'ticker') {
        if (m.sequence <= this.lastSequence) return;
        this.lastSequence = m.sequence;
        this.tick(m, 'WebSocket');
      }
      if (m.type === 'snapshot') {
        this.bids = new Map(m.bids.map(([p, q]) => [Number(p), Number(q)]));
        this.asks = new Map(m.asks.map(([p, q]) => [Number(p), Number(q)]));
        this.bookAt = Date.now();
      }
      if (m.type === 'l2update' && this.bookAt) {
        for (const [side, price, size] of m.changes) {
          const book = side === 'buy' ? this.bids : this.asks;
          if (Number(size) === 0) book.delete(Number(price));
          else book.set(Number(price), Number(size));
        }
        this.bookAt = Date.now();
      }
    }, (state, error) => this.status('coinbase', state, error), this.timers,
    () => { this.bids.clear(); this.asks.clear(); this.bookAt = null; this.lastSequence = 0; });
    repeating(async () => {
      if (this.priceAt && Date.now() - this.priceAt < 10_000) return;
      try { const { data } = await getJson(`${COINBASE}/products/BTC-USD/ticker`); this.tick(data, 'REST'); }
      catch (e) { this.status('coinbase', 'error', e.message); }
    }, 5000, this.timers);
    repeating(() => this.loadCandles(), 30_000, this.timers);
  }

  /** Discover (or re-read) the current contract on the primary venue. */
  async refreshMarket(id) {
    let m;
    if (id) m = await this.primary.fetchMarket(id);
    else {
      m = await this.primary.discover();
      if (!m) { this.market = null; this.status(this.primary.id, 'waiting', 'No current BTC 15-minute market.'); return null; }
    }
    m = await this.primary.refresh(m);
    // WebSocket deltas are authoritative for the book; REST remains the source
    // of market metadata and fee schedule. Never mix books across contracts.
    if (this.kalshiWsBook && this.kalshiWsBookAt && this.kalshiWsTicker === m.id && Date.now() - this.kalshiWsBookAt < 12_000) {
      m = { ...m, book: this.kalshiWsBook, bookAt: this.kalshiWsBookAt };
    } else if (this.kalshiWsTicker && this.kalshiWsTicker !== m.id) {
      this.kalshiWsBook = null;
      this.kalshiWsBookAt = null;
      this.kalshiBids = { yes: [], no: [] };
      this.kalshiWsSeq = 0;
      this.subscribeKalshiMarket();
    }
    this.market = m;
    this.primaryOkAt = Date.now();
    this.primaryError = null;
    this.statuses[this.primary.id] = { ...this.statuses[this.primary.id], state: 'connected', lastAt: m.bookAt, rtt: m.rtt, error: null };
    return m;
  }

  /**
   * Reasons the desk should not open new paper entries. These are temporary
   * health conditions, distinct from the persisted manual kill switch: they
   * clear automatically when the feeds recover.
   */
  blockers(now = Date.now()) {
    const out = [];
    if (!this.market) return out;
    if (this.primaryError) out.push(`Primary venue feed error: ${this.primaryError}`);
    if (!this.primaryOkAt || now - this.primaryOkAt > 30_000) out.push('Primary venue feed has been stale for over 30 seconds.');
    const benchmarkFresh = this.reference && now - this.reference.at < 10_000;
    const priceAt = benchmarkFresh ? this.reference.at : this.priceAt;
    if (!priceAt || now - priceAt > 30_000) out.push('Reference price is stale.');
    if (this.settlementErrorAt && now - this.settlementErrorAt > 600_000) {
      out.push(`Settlement checks have failed for over 10 minutes: ${this.settlementError}`);
    }
    return out;
  }

  async refreshPoly() {
    const start = Math.floor(Date.now() / 900_000) * 900;
    let market = this.polymarket;
    if (!market || market.slug !== `btc-updown-15m-${start}` || Date.now() - market.metadataAt > 60_000) {
      const { data } = await getJson(`${GAMMA}/markets?slug=btc-updown-15m-${start}`);
      const m = data[0];
      if (!m || !m.active || m.closed || !m.acceptingOrders) { this.polymarket = null; this.status('polymarket', 'waiting', 'No current accepting market.'); return; }
      // The v1 CLOB adapter is deliberately version-gated.
      if (m.version !== 'v1') throw new Error(`Unsupported Polymarket protocol ${m.version}; adapter update required.`);
      const labels = JSON.parse(m.outcomes);
      const tokens = JSON.parse(m.clobTokenIds);
      const upIndex = labels.findIndex(s => s.toLowerCase() === 'up');
      const downIndex = labels.findIndex(s => s.toLowerCase() === 'down');
      if (upIndex < 0 || downIndex < 0) throw new Error('Unsupported outcome labels.');
      market = { id: m.conditionId, slug: m.slug, venue: 'Polymarket', title: m.question, tokens: [tokens[upIndex], tokens[downIndex]],
        closeTime: Date.parse(m.endDate), openTime: start * 1000, source: m.resolutionSource, rules: m.description,
        feeRate: m.feesEnabled === false ? 0 : m.feeSchedule?.exponent === 1 ? number(m.feeSchedule.rate) : null,
        twapSeconds: m.cryptoMarketConfig?.twapLookbackSeconds, metadataAt: Date.now(), url: `https://polymarket.com/event/${m.slug}` };
    }
    const books = await Promise.all(market.tokens.map(t => getJson(`${CLOB}/book?token_id=${encodeURIComponent(t)}`)));
    const levels = (rows, direction) => rows.map(r => [number(r.price), number(r.size)]).filter(([p, q]) => p > 0 && p < 1 && q > 0).sort((a, b) => direction * (a[0] - b[0]));
    this.polymarket = { ...market, book: { yes: levels(books[0].data.asks || [], 1), no: levels(books[1].data.asks || [], 1), yesBids: levels(books[0].data.bids || [], -1), noBids: levels(books[1].data.bids || [], -1) }, bookAt: Math.min(...books.map(b => b.at)), rtt: Math.max(...books.map(b => b.rtt)) };
    this.statuses.polymarket = { ...this.statuses.polymarket, state: 'connected', lastAt: this.polymarket.bookAt, rtt: this.polymarket.rtt, error: null };
  }

  startBenchmark() {
    if (!process.env.KALSHI_API_KEY_ID || !process.env.KALSHI_PRIVATE_KEY_PATH) return;
    if (!kalshiWsOptions()) { this.status('benchmark', 'error', 'Cannot load the configured private key file.'); return; }
    const wsUrl = process.env.KALSHI_WS_URL || (this.primary.baseUrl.includes('demo')
      ? 'wss://external-api-ws.demo.kalshi.co/trade-api/ws/v2'
      : 'wss://external-api-ws.kalshi.com/trade-api/ws/v2');
    stream(wsUrl, () => {
      const options = kalshiWsOptions();
      if (!options) throw new Error('Cannot load the configured private key file.');
      return options;
    }, ws => ws.send(JSON.stringify({ id: 1, cmd: 'subscribe', params: { channels: ['cfbenchmarks_value'], index_ids: ['BRTI'] } })),
    m => {
      if (m.type === 'error') throw new Error(m.msg?.msg || 'Benchmark subscription failed.');
      if (m.type !== 'cfbenchmarks_value' || m.msg?.index_id !== 'BRTI') return;
      try {
        const raw = typeof m.msg.data === 'string' ? JSON.parse(m.msg.data) : m.msg.data;
        // Accept epoch seconds or milliseconds; reject implausible timestamps.
        let at = number(raw?.time);
        if (at !== null && at > 0 && at < 1e12) at *= 1000;
        const price = number(raw?.value);
        if (!at || !price || Math.abs(Date.now() - at) > 300_000) throw new Error('invalid BRTI tick time or value');
        if (this.reference && at <= this.reference.at) return;
        this.reference = { price, at, average: number(m.msg.avg_60s_data?.value), finalMinute: m.msg.last_60s_windowed_average_15min };
        this.statuses.benchmark = { ...this.statuses.benchmark, state: 'connected', lastAt: Date.now(), sourceAt: at, lag: Date.now() - at, error: null };
      } catch (e) {
        this.status('benchmark', 'error', `BRTI message rejected: ${e.message}`);
      }
    }, (state, error) => this.status('benchmark', state, error), this.timers, () => { this.reference = null; });
  }

  /** Subscribe to the current contract; re-subscribe after every rollover. */
  subscribeKalshiMarket(socket = this.kalshiWsSocket) {
    const ticker = this.market?.id;
    if (!socket || socket.readyState !== WebSocket.OPEN || !ticker) return;
    const channels = [...KALSHI_MARKET_CHANNELS];
    if (kalshiWsOptions()) channels.push(...KALSHI_PRIVATE_CHANNELS);
    this.kalshiWsTicker = ticker;
    socket.send(JSON.stringify({ id: 2, cmd: 'subscribe', params: { channels, market_tickers: [ticker] } }));
  }

  /** Decode one v2 market-data message. No message may change risk state. */
  handleKalshiMarket(message) {
    if (message.type === 'error') throw new Error(message.msg?.msg || message.message || 'Kalshi WebSocket error');
    const payload = message.msg || message;
    const ticker = payload.market_ticker || message.market_ticker;
    if (ticker && this.market && ticker !== this.market.id) return;

    if (message.type === 'orderbook_snapshot') {
      const sequence = Number(message.sequence ?? payload.sequence ?? 0);
      if (sequence && sequence <= this.kalshiWsSeq) return;
      this.kalshiWsSeq = sequence;
      this.kalshiBids = snapshotBids(payload);
      this.kalshiWsBook = canonicalFromBids(this.kalshiBids, this.market?.book);
      this.kalshiWsBookAt = Date.now();
      return;
    }
    if (message.type === 'orderbook_delta') {
      const side = String(payload.side || '').toLowerCase();
      if (side !== 'yes' && side !== 'no') return;
      this.kalshiBids = { ...this.kalshiBids, [side]: applyDelta(this.kalshiBids[side], payload) };
      this.kalshiWsBook = canonicalFromBids(this.kalshiBids, this.market?.book);
      this.kalshiWsBookAt = Date.now();
      this.kalshiWsSeq = Number(message.sequence ?? payload.sequence ?? this.kalshiWsSeq);
      return;
    }
    if (message.type === 'ticker') {
      const quote = kalshiQuote(payload);
      if (quote.at && quote.price) this.kalshiWsQuote = { ...quote, lastAt: Date.now() };
      return;
    }
    if (message.type === 'trade') {
      const trade = kalshiTrade(payload);
      if (!trade.at || !trade.price || !(trade.size > 0)) return;
      this.kalshiWsTape.push(trade);
      this.kalshiWsTape = this.kalshiWsTape.filter(t => t.at > Date.now() - 60_000).slice(-5000);
      return;
    }
    if (message.type === 'fill' && payload.order_id) {
      this.kalshiWsFills.push({ ...payload, at: Date.now() });
      this.kalshiWsFills = this.kalshiWsFills.slice(-500);
      return;
    }
    if (message.type === 'market_lifecycle_v2') {
      const lifecycle = kalshiLifecycle(payload);
      if (!lifecycle.refresh) return;
      // Terminal state or a new tradable contract: discover the next market,
      // then re-subscribe with its ticker. Never settle from the WS event.
      this.kalshiWsBook = null;
      this.kalshiWsBookAt = null;
      this.kalshiBids = { yes: [], no: [] };
      this.kalshiWsSeq = 0;
      void this.refreshMarket().catch(e => this.status(this.primary.id, 'error', e.message))
        .finally(() => this.subscribeKalshiMarket());
    }
  }

  startKalshiMarket() {
    const wsUrl = process.env.KALSHI_WS_URL || (this.primary.baseUrl.includes('demo')
      ? 'wss://external-api-ws.demo.kalshi.co/trade-api/ws/v2'
      : 'wss://external-api-ws.kalshi.com/trade-api/ws/v2');
    stream(wsUrl, () => kalshiWsOptions() || {},
      socket => { this.kalshiWsSocket = socket; this.subscribeKalshiMarket(socket); },
      message => this.handleKalshiMarket(message),
      (state, error) => this.status(this.primary.id, state, error), this.timers,
      () => {
        this.kalshiWsSocket = null;
        this.kalshiWsTicker = null;
        this.kalshiBids = { yes: [], no: [] };
        this.kalshiWsBook = null;
        this.kalshiWsBookAt = null;
        this.kalshiWsSeq = 0;
        this.kalshiWsQuote = null;
        this.kalshiWsTape = [];
        this.kalshiWsFills = [];
      });
  }

  model(now = Date.now()) {
    const freshBenchmark = this.reference && now - this.reference.at < 10_000;
    const price = freshBenchmark ? this.reference.price : this.price;
    const priceAt = freshBenchmark ? this.reference.at : this.priceAt;
    const result = forecast({ candles: this.candles, price, priceAt,
      target: this.market?.target, closeTime: this.market?.closeTime, now, source: freshBenchmark ? 'BRTI spot + Coinbase volatility' : 'Coinbase proxy' });
    // Persist exactly which price series produced the frozen probability.
    return { ...result, priceUsed: price, priceAtUsed: priceAt };
  }

  snapshot() {
    const now = Date.now();
    const bids = [...this.bids].sort((a, b) => b[0] - a[0]).slice(0, 10);
    const asks = [...this.asks].sort((a, b) => a[0] - b[0]).slice(0, 10);
    const bidSize = bids.reduce((s, r) => s + r[1], 0), askSize = asks.reduce((s, r) => s + r[1], 0);
    const trades = this.tape.filter(t => t.at > now - 60_000);
    const buy = trades.filter(t => t.aggressor === 'buy').reduce((s, t) => s + t.size, 0);
    const sell = trades.filter(t => t.aggressor === 'sell').reduce((s, t) => s + t.size, 0);
    const completed = this.candles.filter(c => c.time + 60_000 <= now);
    const prior = completed.at(-6)?.close;
    const market = this.market && { ...this.market };
    if (market) delete market.raw;
    return {
      now, coinbase: { price: this.price, priceAt: this.priceAt, bid: this.bid, ask: this.ask, candles: this.candles.slice(-120), candleError: this.candleError,
        book: { bids, asks, at: this.bookAt }, imbalance: now - this.bookAt < 10_000 && bidSize + askSize > 0 ? (bidSize - askSize) / (bidSize + askSize) : null,
        flow: buy + sell > 0 ? buy / (buy + sell) : null, tradesObserved: trades.length, momentum: prior && this.price ? this.price / prior - 1 : null },
      market,
      // Backwards-compatible alias: the desk UI reads the primary venue as `kalshi`.
      kalshi: market,
      venues: this.venues.list.map(v => ({ id: v.id, label: v.label, status: v.status, configured: v.configured })),
      polymarket: this.polymarket, reference: this.reference, model: this.model(now), feeds: this.statuses,
    };
  }
  start() {
    this.startCoinbase();
    this.startKalshiMarket();
    this.startBenchmark();
    repeating(async () => {
      try { await this.refreshMarket(); }
      catch (e) {
        this.primaryError = e.message;
        this.status(this.primary.id, 'error', e.message);
      }
    }, 5000, this.timers);
    repeating(async () => {
      try { await this.refreshPoly(); }
      catch (e) { this.status('polymarket', 'error', e.message); }
    }, 5000, this.timers);
    repeating(async () => {
      let lastError = null;
      for (const p of this.store.pending()) {
        try {
          const venue = this.venues.byId[p.venue];
          if (!venue) { lastError = `${p.venue}/${p.marketId}: unknown venue; not settling against another exchange.`; continue; }
          const s = await venue.fetchSettlement(p.marketId);
          this.store.settle(p.venue, p.marketId, s.result, s.status);
        } catch (e) { lastError = `${p.venue}/${p.marketId}: ${e.message}`; }
      }
      // Clear on a clean pass so a recovered feed is visible in the UI.
      this.settlementError = lastError;
      if (lastError) this.settlementErrorAt = this.settlementErrorAt || Date.now();
      else this.settlementErrorAt = null;
    }, 20_000, this.timers);
    repeating(async () => {
      const model = this.model();
      if (this.market) {
        this.store.recordPrediction(this.market, model, {
          price: model.priceUsed, priceAt: model.priceAtUsed, target: this.market.target,
          reference: this.reference, candles: this.candles.slice(-121),
          book: this.market.book, bookAt: this.market.bookAt, rtt: this.market.rtt,
        });
      }
      this.store.observe({
        price: this.price, priceAt: this.priceAt, target: this.market?.target,
        marketId: this.market?.id, venue: this.market?.venue, probability: model.probability, modelSource: model.source,
        kalshiAsk: this.market?.book.yes[0]?.[0], kalshiBookAt: this.market?.bookAt, kalshiRtt: this.market?.rtt,
        polyAsk: this.polymarket?.book.yes[0]?.[0], polyBookAt: this.polymarket?.bookAt, polyRtt: this.polymarket?.rtt,
        candleFetchedAt: this.candleFetchedAt, candles: this.candles.slice(-3),
        benchPrice: this.reference?.price, benchAt: this.reference?.at, benchLag: this.reference ? Date.now() - this.reference.at : null,
      });
    }, 5000, this.timers);
  }
  stop() { for (const stop of this.timers) stop(); }
}
