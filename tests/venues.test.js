import test from 'node:test';
import assert from 'node:assert/strict';
import { assertTradable, bookFromBids, bookFromCde, bookFromKalshi, emptyBook, feeFor, feeRateOf } from '../server/venues/canonical.js';
import { KalshiVenue } from '../server/venues/kalshi.js';
import { CdeVenue } from '../server/venues/cde.js';
import { createVenues } from '../server/venues/index.js';
import { simulateFill } from '../server/domain.js';

test('bookFromBids derives asks as the complement of opposite bids', () => {
  const book = bookFromBids([[0.42, 10], [0.40, 5]], [[0.55, 7]]);
  assert.deepEqual(book.yesBids, [[0.42, 10], [0.40, 5]]);
  assert.deepEqual(book.noBids, [[0.55, 7]]);
  assert.deepEqual(book.yes, [[0.45, 7]]);          // YES ask = 1 - best NO bid
  assert.deepEqual(book.no, [[0.58, 10], [0.60, 5]]); // NO ask = 1 - YES bids
});

test('Kalshi and CDE book payloads normalize to the same canonical shape', () => {
  const fromKalshi = bookFromKalshi({ orderbook_fp: { yes_dollars: [['0.4200', '10.00']], no_dollars: [['0.5500', '7.00']] } });
  const fromCde = bookFromCde({ yes_price: [['0.420', '10.00']], no_price: [['0.550', '7.00']] });
  assert.deepEqual(fromKalshi, fromCde);
});

test('bookFromKalshi also accepts the legacy integer-cent schema', () => {
  const legacy = bookFromKalshi({ orderbook: { yes: [[42, 10], [40, 5]], no: [[55, 7]] } });
  const current = bookFromKalshi({ orderbook_fp: { yes_dollars: [['0.42', '10.00'], ['0.40', '5.00']], no_dollars: [['0.55', '7.00']] } });
  assert.deepEqual(legacy, current);
});

test('feeFor applies the Kalshi quadratic formula rounded up per order', () => {
  assert.equal(feeFor({ model: 'quadratic', rate: 0.07 }, [{ price: 0.5, quantity: 100 }]), 1.75);
  assert.equal(feeFor({ model: 'quadratic', rate: 0.07 }, [{ price: 0.1, quantity: 100 }]), 0.63);
});

test('feeFor supports a flat per-contract model and rejects unknown schedules', () => {
  assert.equal(feeFor({ model: 'flat', rate: 0.01 }, [{ price: 0.5, quantity: 100 }]), 1);
  assert.throws(() => feeFor({ model: 'unknown', rate: null }, [{ price: 0.5, quantity: 1 }]), /Fee schedule unavailable/);
  assert.throws(() => feeFor(null, [{ price: 0.5, quantity: 1 }]), /Fee schedule unavailable/);
});

test('feeRateOf exposes a scalar only when the schedule is known', () => {
  assert.equal(feeRateOf({ model: 'quadratic', rate: 0.07 }), 0.07);
  assert.equal(feeRateOf({ model: 'unknown', rate: null }), null);
});

test('simulateFill nets the canonical fee model into the total', () => {
  const fill = simulateFill({ levels: [[0.5, 100]], quantity: 100, limitPrice: 0.5, fee: { model: 'quadratic', rate: 0.07 } });
  assert.equal(fill.fee, 1.75);
  assert.equal(fill.total, 51.75 + 0.25); // notional 50 + fee 1.75 + 50 bps slippage 0.25
});

test('assertTradable enforces status, freshness, cutoff, and a known fee schedule', () => {
  const base = { status: 'active', target: 67_000, openTime: 0, closeTime: Date.now() + 300_000, bookAt: Date.now(), fee: { model: 'quadratic', rate: 0.07 } };
  assert.doesNotThrow(() => assertTradable(base));
  assert.throws(() => assertTradable({ ...base, status: 'closed' }), /No active market/);
  for (const target of [null, undefined, 0]) assert.throws(() => assertTradable({ ...base, target }), /target price/);
  assert.throws(() => assertTradable({ ...base, bookAt: Date.now() - 60_000 }), /stale/);
  assert.throws(() => assertTradable({ ...base, closeTime: Date.now() + 45_000 }), /paper-entry window/);
  assert.throws(() => assertTradable({ ...base, fee: { model: 'unknown', rate: null } }), /Market fee schedule unavailable/);
});

test('Kalshi adapter normalizes a native market and maps settlement status', () => {
  const venue = new KalshiVenue();
  const market = venue.normalizeMarket({
    ticker: 'KXBTC15M-26NOV140500-15', title: 'BTC price up in next 15 mins?', status: 'active',
    open_time: '2026-11-14T05:00:00Z', close_time: '2026-11-14T05:15:00Z', floor_strike: '75000.00',
    rules_primary: 'Rule', rules_secondary: 'Secondary', volume_fp: '1000', event_ticker: 'KXBTC15M-26NOV140500',
  });
  assert.equal(market.venue, 'kalshi');
  assert.equal(market.status, 'active');
  assert.equal(market.target, 75000);
  assert.deepEqual(market.book, emptyBook());
  const open = venue.normalizeMarket({
    ticker: 'KXBTC15M-26NOV140500-15', status: 'open', open_time: '2026-11-14T05:00:00Z',
    close_time: '2026-11-14T05:15:00Z', floor_strike: '75000.00', event_ticker: 'KXBTC15M-26NOV140500',
  });
  assert.equal(open.status, 'active', 'the open lifecycle state must be tradeable');
  assert.throws(() => venue.feeFor([{ price: 0.5, quantity: 100 }]), /Fee schedule unavailable/);
  venue.fee = { model: 'quadratic', rate: 0.07 };
  assert.equal(venue.feeFor([{ price: 0.5, quantity: 100 }]), 1.75);
});

test('CDE adapter is an unconfigured stub and refuses network calls', async () => {
  const venue = new CdeVenue();
  assert.equal(venue.configured, false);
  assert.equal(venue.status, 'not configured');
  await assert.rejects(() => venue.discover(), /sandbox-only/);
  const configured = new CdeVenue({ apiKey: 'k', secret: 's', passphrase: 'p' });
  assert.equal(configured.configured, true);
  assert.equal(configured.status, 'sandbox');
});

test('registry selects Kalshi as primary and CDE as secondary', () => {
  const venues = createVenues();
  assert.equal(venues.primary.id, 'kalshi');
  assert.equal(venues.secondary.id, 'cde');
  assert.deepEqual(venues.list.map(v => v.id), ['kalshi', 'cde']);
});
