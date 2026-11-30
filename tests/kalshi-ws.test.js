import test from 'node:test';
import assert from 'node:assert/strict';
import { Feeds } from '../server/feeds.js';
import {
  toDollars, snapshotBids, applyDelta, canonicalFromBids,
  kalshiQuote, kalshiTrade, kalshiLifecycle,
} from '../server/venues/kalshi-stream.js';

test('Kalshi prices accept dollars or cents and reject nonsense', () => {
  assert.equal(toDollars('0.48'), 0.48);
  assert.equal(toDollars(48), 0.48);
  assert.equal(toDollars(0), null);
  assert.equal(toDollars('nope'), null);
});

test('orderbook snapshot yields resting bids and implied asks', () => {
  const bids = snapshotBids({ yes_dollars: [[49, 3], [48, 5]], no_dollars: [[55, 2]] });
  assert.deepEqual(bids.yes, [[0.49, 3], [0.48, 5]]);
  const book = canonicalFromBids(bids);
  assert.deepEqual(book.yesBids[0], [0.49, 3]);
  // A NO bid at 0.55 is an implied YES ask at 0.45.
  assert.deepEqual(book.yes[0], [0.45, 2]);
});

test('book deltas update a level, remove on zero, and preserve the book shape', () => {
  let bids = snapshotBids({ yes_dollars: [[48, 2]], no_dollars: [[55, 1]] });
  bids = { ...bids, yes: applyDelta(bids.yes, { side: 'yes', price: '0.48', size: 7 }) };
  assert.deepEqual(bids.yes, [[0.48, 7]]);
  bids = { ...bids, no: applyDelta(bids.no, { side: 'no', price: 55, size: 0 }) };
  assert.deepEqual(bids.no, []);
  const book = canonicalFromBids(bids, { yes: [[0.4, 1]], no: [] });
  assert.deepEqual(book.yesBids, [[0.48, 7]]);
});

test('ticker, trade and lifecycle messages normalize without mutating risk state', () => {
  const quote = kalshiQuote({ last_price: 49, yes_bid: 48, yes_ask: 50, timestamp: '2026-11-30T18:00:00Z' });
  assert.equal(quote.price, 0.49);
  assert.equal(quote.bid, 0.48);
  assert.ok(quote.at > 0);
  const trade = kalshiTrade({ price: 49, size: 3, side: 'sell', timestamp: '2026-11-30T18:00:00Z' });
  assert.deepEqual([trade.price, trade.size, trade.aggressor], [0.49, 3, 'sell']);
  assert.equal(kalshiLifecycle({ event_type: 'closed' }).refresh, true);
  assert.equal(kalshiLifecycle({ event_type: 'market_ticker_update' }).refresh, false);
});

test('Feeds applies a snapshot then deltas, and ignores another contract', () => {
  const feeds = new Feeds({});
  feeds.market = { id: 'KXBTC15M-1', book: { yes: [], no: [], yesBids: [], noBids: [] } };
  feeds.handleKalshiMarket({ type: 'orderbook_snapshot', sequence: 1,
    msg: { market_ticker: 'KXBTC15M-1', yes_dollars: [[48, 2]], no_dollars: [[55, 1]] } });
  assert.deepEqual(feeds.kalshiWsBook.yesBids, [[0.48, 2]]);
  feeds.handleKalshiMarket({ type: 'orderbook_delta',
    msg: { market_ticker: 'KXBTC15M-1', side: 'yes', price: 0.48, size: 6 } });
  assert.deepEqual(feeds.kalshiWsBook.yesBids, [[0.48, 6]]);
  feeds.handleKalshiMarket({ type: 'orderbook_delta',
    msg: { market_ticker: 'KXBTC15M-2', side: 'yes', price: 0.30, size: 9 } });
  assert.deepEqual(feeds.kalshiWsBook.yesBids, [[0.48, 6]]);
});

test('lifecycle rollover clears the old book without settling locally', () => {
  const feeds = new Feeds({});
  feeds.market = { id: 'KXBTC15M-1' };
  feeds.kalshiWsTicker = 'KXBTC15M-1';
  feeds.kalshiWsBook = { yes: [[0.5, 1]] };
  feeds.kalshiWsBookAt = Date.now();
  let refreshed = 0;
  feeds.refreshMarket = async () => { refreshed++; };
  feeds.subscribeKalshiMarket = () => {};
  feeds.handleKalshiMarket({ type: 'market_lifecycle_v2', msg: { market_ticker: 'KXBTC15M-1', event_type: 'closed' } });
  assert.equal(refreshed, 1);
  assert.equal(feeds.kalshiWsBook, null);
  assert.equal(feeds.kalshiWsBookAt, null);
});
