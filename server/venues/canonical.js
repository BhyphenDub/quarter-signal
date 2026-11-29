// Canonical prediction-market types shared by every venue adapter.
//
// A venue adapter turns its native market, book, fee, and lifecycle data into
// the shapes below so the model, risk, store, and API layers never import a
// venue-specific schema.

import { feeFor, feeRateOf } from '../../shared/fees.js';

export { feeFor, feeRateOf };

export const VENUE = { KALSHI: 'kalshi', CDE: 'cde' };

export const QUOTE_MAX_AGE = 12_000;

// Paper entries stop when the forecast freeze begins. After this point the
// model no longer updates, so a fill would not be tied to a frozen forecast
// and would mostly harvest stale-book arbitrage during the settlement minute.
export const ENTRY_CUTOFF_MS = 60_000;

export const round = (n, digits = 6) => Number(n.toFixed(digits));

export const number = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

export const emptyBook = () => ({ yes: [], no: [], yesBids: [], noBids: [] });

/**
 * Build the canonical book from YES and NO bid ladders.
 * `yes`/`no` are the implied ask ladders (best first); `yesBids`/`noBids` are
 * the resting bids (best first). A NO bid at price p is a YES offer at 1 - p.
 */
export function bookFromBids(yesBids = [], noBids = []) {
  const clean = (rows) => (rows || []).filter(([p, q]) => Number.isFinite(p) && Number.isFinite(q) && p > 0 && p < 1 && q > 0);
  const yes = clean(yesBids).sort((a, b) => b[0] - a[0]);
  const no = clean(noBids).sort((a, b) => b[0] - a[0]);
  return {
    yes: no.map(([p, q]) => [round(1 - p), q]).sort((a, b) => a[0] - b[0]),
    no: yes.map(([p, q]) => [round(1 - p), q]).sort((a, b) => a[0] - b[0]),
    yesBids: yes,
    noBids: no,
  };
}

/** Kalshi order-book payload (`orderbook_fp.yes_dollars` / `no_dollars`). */
export function bookFromKalshi(data) {
  const book = data?.orderbook_fp;
  if (book) {
    const clean = (rows) => (rows || []).map(([p, q]) => [number(p), number(q)]);
    return bookFromBids(clean(book.yes_dollars), clean(book.no_dollars));
  }
  // Older Kalshi payloads express the same ladders in integer cents.
  if (data?.orderbook) {
    const clean = (rows) => (rows || []).map(([p, q]) => [number(p) / 100, number(q)]);
    return bookFromBids(clean(data.orderbook.yes), clean(data.orderbook.no));
  }
  throw new Error('Unsupported Kalshi order-book schema.');
}

/** CDE order-book payload (`yes_price` / `no_price`, best first). */
export function bookFromCde(data) {
  const clean = (rows) => (rows || []).map(([p, q]) => [number(p), number(q)]);
  return bookFromBids(clean(data?.yes_price), clean(data?.no_price));
}

/** Guard rails shared by paper and live order paths. */
export function assertTradable(market, now = Date.now()) {
  if (!market || market.status !== 'active') throw new Error('No active market.');
  if (!Number.isFinite(market.openTime) || !Number.isFinite(market.closeTime) || now < market.openTime || market.closeTime - now < ENTRY_CUTOFF_MS) {
    throw new Error('Market is outside the paper-entry window (entries stop 60 seconds before close, when forecasts freeze).');
  }
  if (!Number.isFinite(market.target) || market.target <= 0) throw new Error('Official target price is not available yet.');
  if (!market.bookAt || now - market.bookAt > QUOTE_MAX_AGE || market.bookAt > now + 1000) throw new Error('Order book is stale. Wait for a fresh quote.');
  if (feeRateOf(market.fee) === null) throw new Error('Market fee schedule unavailable.');
}
