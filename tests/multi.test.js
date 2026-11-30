// Offline tests for the additive multi-market venue adapters and desk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { getAsset, ASSETS, windowStart } from '../server/venues/assets.js';
import { PolymarketVenue, feeFromGamma } from '../server/venues/polymarket.js';
import { KalshiMarketVenue } from '../server/venues/kalshi-market.js';
import { MultiMarketDesk } from '../server/multi.js';

const WINDOW = Math.floor(1_790_000_000 / 900) * 900; // 15m-aligned: 1_789_999_200
const slug = `${ASSETS.BTC.polyPrefix}-${WINDOW}`;

function polyEvent({ closed = false, resolved = false, prices = ['0.6', '0.4'], version = 'v1' } = {}) {
  return [{
    markets: [{
      conditionId: '0xabc', slug, version, active: true, closed, acceptingOrders: !closed,
      umaResolutionStatus: resolved ? 'resolved' : 'pending',
      question: 'Bitcoin up in next 15 mins?', description: 'rule text', endDate: new Date((WINDOW + 900) * 1000).toISOString(),
      outcomes: JSON.stringify(['Up', 'Down']), outcomePrices: JSON.stringify(prices),
      clobTokenIds: JSON.stringify(['tok-up', 'tok-down']),
      feeSchedule: { exponent: 1, rate: 0.05, takerOnly: true }, feesEnabled: true,
      resolutionSource: 'Chainlink',
    }],
  }];
}

const fakeGetJson = (event) => async () => ({ data: event, at: Date.now(), rtt: 1 });

test('asset registry covers BTC/ETH/SOL and rejects unknown symbols', () => {
  assert.deepEqual(Object.keys(ASSETS), ['BTC', 'ETH', 'SOL']);
  assert.equal(getAsset('eth').kalshiSeries, 'KXETH15M');
  assert.equal(getAsset(' sol ').coinbaseProduct, 'SOL-USD');
  assert.throws(() => getAsset('DOGE'), /Unsupported asset/);
  assert.equal(windowStart(WINDOW * 1000 + 1000), WINDOW);
});

test('Polymarket fee schedule maps to the shared fee model', () => {
  assert.deepEqual(feeFromGamma({ feeSchedule: { exponent: 1, rate: 0.05 }, feesEnabled: true }), { model: 'quadratic', rate: 0.05 });
  assert.deepEqual(feeFromGamma({ feesEnabled: false }), { model: 'flat', rate: 0 });
  assert.deepEqual(feeFromGamma({ feeSchedule: { exponent: 2, rate: 0.05 }, feesEnabled: true }), { model: 'unknown', rate: null });
});

test('Polymarket normalizes outcomes, tokens and fee; rejects v2 fail-closed', () => {
  const venue = new PolymarketVenue({ asset: ASSETS.BTC, getJson: fakeGetJson(polyEvent()) });
  const market = venue.normalizeMarket(polyEvent()[0].markets[0], WINDOW);
  assert.equal(market.venue, 'polymarket-btc');
  assert.equal(market.status, 'active');
  assert.deepEqual(market.tokens, ['tok-up', 'tok-down']);
  assert.deepEqual(market.outcomeLabels, ['Up', 'Down']);
  assert.deepEqual(market.fee, { model: 'quadratic', rate: 0.05 });
  assert.equal(market.target, null); // no invented strike
  assert.throws(
    () => venue.normalizeMarket(polyEvent({ version: 'v2' })[0].markets[0], WINDOW),
    /Unsupported Polymarket protocol v2/,
  );
});

test('Polymarket close-time maps to the correct window, including after a restart', async () => {
  const venue = new PolymarketVenue({
    asset: ASSETS.BTC,
    getJson: fakeGetJson(polyEvent({ closed: true, resolved: true, prices: ['1', '0'] })),
  });
  assert.equal(venue.windowStartFromClose((WINDOW + 900) * 1000), WINDOW);
  // Fresh process: no in-memory slug map, only the stored closeTime.
  assert.deepEqual(await venue.fetchSettlement('0xabc', (WINDOW + 900) * 1000), { result: 'yes', status: 'finalized' });
});

test('Polymarket refuses a missing protocol version and feeFor uses the cached schedule', () => {
  const venue = new PolymarketVenue({ asset: ASSETS.BTC, getJson: fakeGetJson(polyEvent()) });
  const raw = polyEvent()[0].markets[0];
  const noVersion = { ...raw };
  delete noVersion.version;
  assert.throws(() => venue.normalizeMarket(noVersion, WINDOW), /Unsupported Polymarket protocol/);
  venue.normalizeMarket(raw, WINDOW);
  // 0.05 * 100 contracts * 0.5 * 0.5 = $1.25, rounded up once per order.
  assert.equal(venue.feeFor([{ price: 0.5, quantity: 100 }]), 1.25);
});

test('Polymarket book conversion derives YES asks from NO bids', () => {
  const venue = new PolymarketVenue({ asset: ASSETS.BTC, getJson: fakeGetJson(polyEvent()) });
  const book = venue.bookFromPayload(
    { bids: [{ price: '0.60', size: '10' }, { price: '0.55', size: '5' }], asks: [{ price: '0.62', size: '4' }] },
    { bids: [{ price: '0.30', size: '8' }], asks: [{ price: '0.35', size: '3' }] },
  );
  assert.deepEqual(book.yesBids, [[0.6, 10], [0.55, 5]]);
  assert.deepEqual(book.noBids, [[0.3, 8]]);
  assert.deepEqual(book.yes, [[0.7, 8]]);
  assert.deepEqual(book.no, [[0.4, 10], [0.45, 5]]);
});

test('Polymarket settlement is final only on resolved prices', async () => {
  const final = new PolymarketVenue({ asset: ASSETS.BTC, getJson: fakeGetJson(polyEvent({ closed: true, resolved: true, prices: ['1', '0'] })) });
  final.normalizeMarket(polyEvent()[0].markets[0], WINDOW);
  assert.deepEqual(await final.fetchSettlement('0xabc'), { result: 'yes', status: 'finalized' });

  const unresolved = new PolymarketVenue({ asset: ASSETS.BTC, getJson: fakeGetJson(polyEvent({ closed: true, resolved: false, prices: ['1', '0'] })) });
  unresolved.normalizeMarket(polyEvent()[0].markets[0], WINDOW);
  assert.deepEqual(await unresolved.fetchSettlement('0xabc'), { result: null, status: 'pending' });

  const fuzzy = new PolymarketVenue({ asset: ASSETS.BTC, getJson: fakeGetJson(polyEvent({ closed: true, resolved: true, prices: ['0.6', '0.4'] })) });
  fuzzy.normalizeMarket(polyEvent()[0].markets[0], WINDOW);
  assert.deepEqual(await fuzzy.fetchSettlement('0xabc'), { result: null, status: 'pending' });
});

test('per-asset Kalshi venue keeps core logic with a unique registry id', () => {
  const venue = new KalshiMarketVenue({ asset: ASSETS.ETH });
  assert.equal(venue.id, 'kalshi-eth');
  assert.equal(venue.series, 'KXETH15M');
  const market = venue.normalizeMarket({
    ticker: 'KXETH15M-TEST', status: 'open', open_time: new Date(WINDOW * 1000).toISOString(),
    close_time: new Date((WINDOW + 900) * 1000).toISOString(), floor_strike: 3000,
    rules_primary: 'a', rules_secondary: 'b', event_ticker: 'KXETH15M-TEST',
  });
  assert.equal(market.venue, 'kalshi-eth');
  assert.match(market.title, /Ethereum/);
  assert.equal(market.target, 3000);
});

test('multi desk exposes all venue adapters and fails open only when healthy', () => {
  const desk = new MultiMarketDesk({ portfolio: () => ({}), metrics: () => ({}), risk: () => ({}) });
  assert.equal(desk.venues.length, 6);
  assert.deepEqual(desk.assets.map((a) => a.symbol), ['BTC', 'ETH', 'SOL']);
  assert.deepEqual(desk.blockers(), []); // no markets yet: no false halt
  const snap = desk.snapshot();
  assert.deepEqual(snap.assets, ['BTC', 'ETH', 'SOL']);
  assert.equal(snap.markets.length, 6);
  assert.equal(snap.model.probability, null);
});

test('multi desk writes one observation row covering every asset', () => {
  const seen = [];
  const desk = new MultiMarketDesk({
    observe: (data, now) => seen.push({ data, now }),
    recordPrediction: () => {},
    portfolio: () => ({}), metrics: () => ({}), risk: () => ({}),
  });
  desk.recordObservations(1234);
  assert.equal(seen.length, 1); // one row per tick, no timestamp collisions
  assert.equal(seen[0].now, 1234);
  assert.deepEqual(Object.keys(seen[0].data.assets), ['BTC', 'ETH', 'SOL']);
});
