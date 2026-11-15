import { getJson } from '../net.js';
import { bookFromKalshi, emptyBook, feeFor, feeRateOf, number } from './canonical.js';

export const KALSHI_BASE_URL = 'https://external-api.kalshi.com/trade-api/v2';
export const KALSHI_DEMO_BASE_URL = 'https://external-api.demo.kalshi.co/trade-api/v2';
export const KALSHI_WS_URL = 'wss://external-api-ws.kalshi.com/trade-api/ws/v2';
const DEFAULT_SERIES = 'KXBTC15M';
const FEE_REFRESH_MS = 3_600_000;

/**
 * Kalshi Trade API adapter (primary venue).
 *
 * Public market data needs no key. Live trading is not wired yet; paper
 * execution is simulated in domain.simulateFill from the canonical book.
 */
export class KalshiVenue {
  constructor({ baseUrl = KALSHI_BASE_URL, series = DEFAULT_SERIES, apiKey = null, privateKey = null } = {}) {
    this.id = 'kalshi';
    this.label = 'Kalshi';
    this.baseUrl = baseUrl;
    this.series = series;
    this.apiKey = apiKey;
    this.privateKey = privateKey;
    this.fee = { model: 'unknown', rate: null };
    this.feeAt = 0;
  }

  get configured() { return true; }
  get status() { return 'ready'; }

  /** Find the currently open contract for the series. */
  async discover(now = Date.now()) {
    const { data } = await getJson(`${this.baseUrl}/markets?series_ticker=${this.series}&status=open&limit=100`);
    const market = data.markets
      .filter((m) => Date.parse(m.open_time) <= now && Date.parse(m.close_time) > now)
      .sort((a, b) => Date.parse(a.close_time) - Date.parse(b.close_time))[0];
    return market ? this.normalizeMarket(market) : null;
  }

  async fetchMarket(id) {
    const { data } = await getJson(`${this.baseUrl}/markets/${encodeURIComponent(id)}`);
    return this.normalizeMarket(data.market);
  }

  normalizeMarket(m) {
    return {
      venue: this.id,
      venueLabel: this.label,
      id: m.ticker,
      title: m.title || 'BTC price up in next 15 mins?',
      status: ['active', 'open'].includes(m.status) ? 'active' : m.status,
      openTime: Date.parse(m.open_time),
      closeTime: Date.parse(m.close_time),
      target: number(m.floor_strike),
      rules: `${m.rules_primary}\n\n${m.rules_secondary}`,
      source: 'CF Benchmarks BRTI · final 60-second average',
      fee: this.fee,
      feeRate: feeRateOf(this.fee),
      book: emptyBook(),
      bookAt: null,
      rtt: null,
      volume: number(m.volume_fp),
      url: `https://kalshi.com/markets/kxbtc15m/${m.event_ticker.toLowerCase()}`,
      raw: m,
    };
  }

  /** Refresh the series fee schedule (hourly cache). */
  async refreshFee(now = Date.now()) {
    if (now - this.feeAt < FEE_REFRESH_MS) return this.fee;
    const { data } = await getJson(`${this.baseUrl}/series/${this.series}`);
    const multiplier = number(data.series.fee_multiplier);
    this.fee = data.series.fee_type === 'quadratic' && multiplier !== null && multiplier >= 0
      ? { model: 'quadratic', rate: 0.07 * multiplier }
      : { model: 'unknown', rate: null };
    this.feeAt = now;
    return this.fee;
  }

  /** Refresh a canonical market with the current book and fee schedule. */
  async refresh(market, now = Date.now()) {
    const fee = await this.refreshFee(now);
    const book = await getJson(`${this.baseUrl}/markets/${encodeURIComponent(market.id)}/orderbook?depth=100`);
    return { ...market, fee, feeRate: feeRateOf(fee), book: bookFromKalshi(book.data), bookAt: book.at, rtt: book.rtt };
  }

  /** Canonical settlement: `finalized` only once Kalshi posts the result. */
  async fetchSettlement(marketId) {
    const { data } = await getJson(`${this.baseUrl}/markets/${encodeURIComponent(marketId)}`);
    return { result: data.market?.result ?? null, status: data.market?.status === 'finalized' ? 'finalized' : 'pending' };
  }

  feeFor(fills) { return feeFor(this.fee, fills); }

  async placeOrder() {
    throw new Error('Kalshi live order placement is not implemented; paper execution is simulated locally.');
  }

  async cancelAll() {
    throw new Error('Kalshi live order placement is not implemented; paper positions are held to settlement.');
  }

  async killSwitch() {
    throw new Error('Kalshi has no exchange-level kill switch; use cancel-all and internal trading locks.');
  }
}
