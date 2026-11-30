// Pure transforms for the Kalshi v2 market-data WebSocket.
//
// Keeping the message decoding separate from the socket lifecycle makes the
// snapshot/delta, ticker, trade and lifecycle handling unit-testable without a
// network connection. Nothing here places an order or changes risk state.

import { bookFromBids } from './canonical.js';

export const KALSHI_MARKET_CHANNELS = ['ticker', 'orderbook_delta', 'trade', 'market_lifecycle_v2'];
export const KALSHI_PRIVATE_CHANNELS = ['fill', 'user_orders'];
export const KALSHI_TERMINAL_EVENTS = new Set(['closed', 'finalized', 'settled', 'expired']);

/** Kalshi quotes may be dollars or integer cents. Reject anything else. */
export function toDollars(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 1 ? n / 100 : n;
}

const levels = (rows) => (Array.isArray(rows) ? rows : [])
  .map((row) => [toDollars(row?.[0]), Number(row?.[1])])
  .filter(([price, size]) => price !== null && Number.isFinite(size) && size > 0);

/** The orderbook_delta channel starts with a full snapshot of both bid ladders. */
export function snapshotBids(msg = {}) {
  return {
    yes: levels(msg.yes_dollars ?? msg.yes_bids ?? msg.yes),
    no: levels(msg.no_dollars ?? msg.no_bids ?? msg.no),
  };
}

/** Apply one price-level delta. Size 0 removes the level. Returns a new array. */
export function applyDelta(bids, msg = {}) {
  const price = toDollars(msg.price);
  const size = Number(msg.size);
  const next = new Map((Array.isArray(bids) ? bids : []).map(([p, q]) => [p, q]));
  if (price === null || !Number.isFinite(size)) return [...next.entries()];
  if (size > 0) next.set(price, size);
  else next.delete(price);
  return [...next.entries()];
}

/** Convert resting YES/NO bids into the canonical book (asks are implied). */
export function canonicalFromBids(bids, fallback = {}) {
  return bookFromBids(bids?.yes ?? fallback.yes ?? [], bids?.no ?? fallback.no ?? []);
}

export function kalshiQuote(msg = {}) {
  const at = Date.parse(msg.timestamp ?? msg.time ?? '');
  return {
    price: toDollars(msg.last_price),
    bid: toDollars(msg.yes_bid ?? msg.best_bid),
    ask: toDollars(msg.yes_ask ?? msg.best_ask),
    at: Number.isFinite(at) ? at : null,
  };
}

export function kalshiTrade(msg = {}) {
  const at = Date.parse(msg.timestamp ?? msg.time ?? '');
  return {
    at: Number.isFinite(at) ? at : null,
    price: toDollars(msg.price),
    size: Number(msg.size),
    aggressor: String(msg.side || '').toLowerCase() === 'sell' ? 'sell' : 'buy',
  };
}

/**
 * Lifecycle channel messages drive clean 15-minute rollovers. Only a terminal
 * state or a newly tradable state should trigger a metadata refresh; a plain
 * ticker update must never force a REST request.
 */
export function kalshiLifecycle(msg = {}) {
  const event = String(msg.event_type ?? msg.type ?? '').toLowerCase();
  return {
    ticker: msg.market_ticker ?? null,
    event,
    terminal: KALSHI_TERMINAL_EVENTS.has(event),
    refresh: KALSHI_TERMINAL_EVENTS.has(event) || ['new', 'activated', 'open'].includes(event),
  };
}
