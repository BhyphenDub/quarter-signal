// Polymarket 15-minute Up/Down adapter (additive; the core desk is untouched).
//
// It normalises Gamma/CLOB data into the same canonical shapes as KalshiVenue:
//   discover() -> canonical market, refresh() -> market + book + fee,
//   fetchSettlement() -> { result, status } where status is 'finalized' only
//   after Polymarket's own resolution is published.
//
// Paper-only by design: placeOrder/cancelAll/killSwitch throw. No live path.

import { getJson as defaultGetJson } from '../net.js';
import { bookFromBids, emptyBook, feeFor, feeRateOf, number } from './canonical.js';

export const GAMMA_URL = 'https://gamma-api.polymarket.com';
export const CLOB_URL = 'https://clob.polymarket.com';
export const SUPPORTED_PROTOCOL = 'v1';

const outcomesOf = (raw) => {
  try { return JSON.parse(raw || '[]'); } catch { return []; }
};

/** Map a Gamma fee schedule onto the shared fee model. Unknown means no trades. */
export function feeFromGamma(m) {
  if (m?.feesEnabled === false) return { model: 'flat', rate: 0 };
  const rate = number(m?.feeSchedule?.rate);
  if (m?.feeSchedule?.exponent === 1 && rate !== null && rate >= 0) return { model: 'quadratic', rate };
  return { model: 'unknown', rate: null };
}

export class PolymarketVenue {
  constructor({ asset, gammaUrl = GAMMA_URL, clobUrl = CLOB_URL, protocol = SUPPORTED_PROTOCOL, getJson = defaultGetJson } = {}) {
    if (!asset || !asset.symbol || !asset.polyPrefix) throw new Error('PolymarketVenue requires an asset registry entry.');
    this.asset = asset;
    this.id = `polymarket-${asset.symbol.toLowerCase()}`;
    this.label = `Polymarket ${asset.symbol}`;
    this.gammaUrl = gammaUrl.replace(/\/$/, '');
    this.clobUrl = clobUrl.replace(/\/$/, '');
    this.protocol = protocol;
    this.getJson = getJson;
    this.slugs = new Map(); // conditionId -> slug, for settlement lookups
  }

  get configured() { return true; }
  get status() { return `protocol ${this.protocol}`; }

  slugFor(windowStartSec) { return `${this.asset.polyPrefix}-${windowStartSec}`; }

  /** Gamma exposes both live and resolved markets under /events?slug=. */
  async fetchEvent(windowStartSec) {
    const { data } = await this.getJson(`${this.gammaUrl}/events?slug=${this.slugFor(windowStartSec)}`);
    return Array.isArray(data) ? data[0] || null : null;
  }

  async discover(now = Date.now(), windowStartSec = Math.floor(now / 900_000) * 900) {
    const event = await this.fetchEvent(windowStartSec);
    const m = event?.markets?.[0];
    if (!m) return null;
    this.assertProtocol(m);
    const market = this.normalizeMarket(m, windowStartSec);
    if (market.status !== 'active') return null;
    return market;
  }

  assertProtocol(m) {
    // Fail closed if Gamma omits the version: absence is not proof of v1.
    if (m.version !== this.protocol) {
      throw new Error(`Unsupported Polymarket protocol ${m.version || '(missing)'}; this adapter is pinned to ${this.protocol}. No paper entries.`);
    }
  }

  /** closeTime is a window END in ms; derive the matching window START in seconds. */
  windowStartFromClose(closeTimeMs) {
    return Math.floor((closeTimeMs - 1) / 900_000) * 900;
  }

  normalizeMarket(m, windowStartSec) {
    this.assertProtocol(m);
    const labels = outcomesOf(m.outcomes);
    const tokens = outcomesOf(m.clobTokenIds);
    const upIndex = labels.findIndex((s) => /^(up|yes)$/i.test(String(s).trim()));
    const downIndex = labels.findIndex((s) => /^(down|no)$/i.test(String(s).trim()));
    if (upIndex < 0 || downIndex < 0 || !tokens[upIndex] || !tokens[downIndex]) {
      throw new Error('Unsupported Polymarket outcome labels or tokens.');
    }
    const fee = feeFromGamma(m);
    this.fee = fee; // feeFor() is called on the venue, not the market object
    const market = {
      venue: this.id,
      venueLabel: this.label,
      id: m.conditionId,
      slug: m.slug || this.slugFor(windowStartSec),
      title: m.question || `${this.asset.label} up in next 15 mins?`,
      // Fail closed: only an accepting, unclosed market is tradable.
      status: m.active && !m.closed && m.acceptingOrders ? 'active' : 'closed',
      openTime: windowStartSec * 1000,
      closeTime: Date.parse(m.endDate),
      // Gamma does not publish the strike for these contracts. The model must
      // not invent one from another venue's price, so this stays null.
      target: number(m.cryptoMarketConfig?.target ?? m.target ?? null),
      rules: m.description || '',
      source: m.resolutionSource || 'Chainlink 60-second TWAP',
      fee,
      feeRate: feeRateOf(fee),
      book: emptyBook(),
      bookAt: null,
      rtt: null,
      tokens: [tokens[upIndex], tokens[downIndex]],
      outcomeLabels: [labels[upIndex], labels[downIndex]],
      version: m.version,
      twapSeconds: number(m.cryptoMarketConfig?.twapLookbackSeconds),
      url: `https://polymarket.com/event/${m.slug || this.slugFor(windowStartSec)}`,
    };
    if (market.id) this.slugs.set(market.id, market.slug);
    return market;
  }

  /** Turn two CLOB token books into one canonical Up=YES / Down=NO book. */
  bookFromPayload(upBook, downBook) {
    const levels = (rows, direction) => (rows || [])
      .map((r) => [number(r.price), number(r.size)])
      .filter(([p, q]) => p !== null && q !== null && p > 0 && p < 1 && q > 0)
      .sort((a, b) => direction * (a[0] - b[0]));
    return bookFromBids(
      levels(upBook?.bids || [], -1),  // resting YES bids
      levels(downBook?.bids || [], -1), // resting NO bids -> implied YES asks
    );
  }

  async refresh(market, now = Date.now()) {
    const [up, down] = await Promise.all(market.tokens.map((t) =>
      this.getJson(`${this.clobUrl}/book?token_id=${encodeURIComponent(t)}`)));
    const book = this.bookFromPayload(up.data, down.data);
    const bookAt = Math.min(up.at, down.at);
    // A fee schedule is per market, not per refresh; keep the discovered one.
    return { ...market, book, bookAt, rtt: Math.max(up.rtt, down.rtt), refreshedAt: now };
  }

  async fetchMarket(id, closeTime = null) {
    const slug = this.slugs.get(id) || (closeTime
      ? this.slugFor(this.windowStartFromClose(closeTime))
      : null);
    if (!slug) throw new Error('Unknown Polymarket market; supply its close time for a settlement lookup.');
    const event = await this.fetchEvent(Number(slug.split('-').at(-1)));
    const m = event?.markets?.find((row) => row.conditionId === id);
    if (!m) throw new Error('Polymarket market not found for settlement.');
    return this.normalizeMarket(m, Number(slug.split('-').at(-1)));
  }

  /**
   * Final only when Polymarket reports a resolved, closed market with a
   * definitive 1/0 outcome. 'closed' or a deadline alone is NOT final.
   */
  async fetchSettlement(marketId, closeTime = null) {
    return this.resultFrom(marketId, closeTime);
  }

  async resultFrom(marketId, closeTime) {
    const slug = this.slugs.get(marketId) || (closeTime
      ? this.slugFor(this.windowStartFromClose(closeTime)) : null);
    if (!slug) return { result: null, status: 'pending' };
    const event = await this.fetchEvent(Number(slug.split('-').at(-1)));
    const m = event?.markets?.find((row) => row.conditionId === marketId);
    if (!m || !m.closed || !/resolved/i.test(m.umaResolutionStatus || '')) return { result: null, status: 'pending' };
    const prices = outcomesOf(m.outcomePrices).map(number);
    const labels = outcomesOf(m.outcomes).map((s) => String(s).toLowerCase());
    if (prices.length !== 2 || labels.length !== 2) return { result: null, status: 'pending' };
    const definitive = prices.filter((p) => p === 1).length === 1 && prices.filter((p) => p === 0).length === 1;
    if (!definitive) return { result: null, status: 'pending' };
    const upIndex = labels.findIndex((s) => s === 'up' || s === 'yes');
    if (upIndex < 0) return { result: null, status: 'pending' };
    return { result: prices[upIndex] === 1 ? 'yes' : 'no', status: 'finalized' };
  }

  feeFor(fills) { return feeFor(this.fee || { model: 'unknown', rate: null }, fills); }

  async placeOrder() { throw new Error('Polymarket live order placement is not implemented; paper execution is simulated locally.'); }
  async cancelAll() { throw new Error('Polymarket live order placement is not implemented; paper positions are held to settlement.'); }
  async killSwitch() { throw new Error('Polymarket has no exchange-level kill switch; use cancel-all and internal trading locks.'); }
}
