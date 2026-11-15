import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store.js';
import { forecast, simulateFill, summarizePredictions } from '../server/domain.js';
import { feeFor } from '../shared/fees.js';

test('calibration bins report counts and observed outcomes', () => {
  const summary = summarizePredictions([
    { probability: 0.70, marketProbability: 0.50, outcome: 1 },
    { probability: 0.70, marketProbability: 0.50, outcome: 0 },
    { probability: 0.10, marketProbability: 0.20, outcome: 1 },
    { probability: 0.70, marketProbability: 0.50, outcome: null },
  ]);
  assert.equal(summary.count, 3);
  assert.equal(summary.pending, 1);
  const high = summary.bins[3];
  assert.equal(high.count, 2);
  assert.equal(high.predicted, 0.7);
  assert.equal(high.observed, 0.5);
  const low = summary.bins[0];
  assert.equal(low.count, 1);
  assert.equal(low.predicted, 0.1);
  assert.equal(low.observed, 1);
  assert.equal(summary.bins[1].count, 0);
  assert.equal(summary.bins[1].predicted, null);
  const withVoid = summarizePredictions([{ probability: 0.5, marketProbability: 0.5, outcome: null, voided: 1 }]);
  assert.equal(withVoid.count, 0);
  assert.equal(withVoid.pending, 0);
  assert.equal(withVoid.voided, 1);
});

test('fee rounding charges the exact cent once per order', () => {
  const fee = { model: 'quadratic', rate: 0.07 };
  // rate * C * P * (1 - P) at P = 0.5 is exactly C * 0.0175.
  assert.equal(feeFor(fee, [{ price: 0.5, quantity: 4 }]), 0.07);
  assert.equal(feeFor(fee, [{ price: 0.5, quantity: 8 }]), 0.14);
  assert.equal(feeFor(fee, [{ price: 0.5, quantity: 16 }]), 0.28);
  assert.equal(feeFor(fee, [{ price: 0.5, quantity: 100 }]), 1.75);
});

test('fee rounding still rounds up when the schedule lands off-cent', () => {
  const fee = { model: 'quadratic', rate: 0.07 };
  // 3 contracts at 0.37: 0.07 * 3 * 0.37 * 0.63 = 0.048951 -> 0.05
  assert.equal(feeFor(fee, [{ price: 0.37, quantity: 3 }]), 0.05);
  // Splitting one order across price levels must still round once, not per fill.
  assert.equal(feeFor(fee, [{ price: 0.5, quantity: 2 }, { price: 0.5, quantity: 2 }]), 0.07);
});

function candleFixture(now) {
  const last = now - 120_000;
  return Array.from({ length: 121 }, (_, i) => {
    const time = last - (120 - i) * 60_000;
    return { time, close: 67_000 + (i % 2 ? 40 : -40), fetchedAt: time + 61_000 };
  });
}

function forecastInput(now) {
  return {
    candles: candleFixture(now),
    price: 67_000,
    priceAt: now,
    target: 67_000,
    closeTime: now + 300_000,
    now,
  };
}

test('forecast is symmetric at the target and monotone in spot', () => {
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const base = forecast(forecastInput(now));
  assert.ok(Math.abs(base.probability - 0.5) < 1e-6, `expected ~0.5, got ${base.probability}`);
  const higher = forecast({ ...forecastInput(now), price: 67_100 });
  assert.ok(higher.probability > base.probability);
  const lower = forecast({ ...forecastInput(now), price: 66_900 });
  assert.ok(lower.probability < base.probability);
});

test('forecast ignores a candle fetched before it closed', () => {
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const input = forecastInput(now);
  const base = forecast(input);
  // A partial candle with an extreme close must not be treated as final merely
  // because wall-clock time has passed its nominal close.
  const forming = {
    time: input.candles.at(-1).time + 60_000,
    close: 9_999_999,
    fetchedAt: input.candles.at(-1).time + 90_000,
  };
  const withPartial = forecast({ ...input, candles: [...input.candles, forming] });
  assert.equal(withPartial.probability, base.probability);
});

test('forecast rejects stale candle snapshots and pauses in the final minute', () => {
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const input = forecastInput(now);
  const shifted = input.candles.map(c => ({ ...c, time: c.time - 180_000, fetchedAt: c.fetchedAt - 180_000 }));
  assert.equal(forecast({ ...input, candles: shifted }).probability, null);
  assert.match(forecast({ ...input, candles: shifted }).reason, /stale/);
  assert.equal(forecast({ ...input, closeTime: now + 60_000 }).probability, null);
  assert.equal(forecast({ ...input, closeTime: now + 45_000 }).probability, null);
  const oldTimes = input.candles.map(c => ({ ...c, time: c.time - 180_000 }));
  assert.match(forecast({ ...input, candles: oldTimes }).reason, /too old/);
});

function marketFixture(now, id = 'KXBTC15M-TEST') {
  return {
    id, venue: 'kalshi', venueLabel: 'Kalshi', title: 'BTC price up in next 15 mins?',
    status: 'active', openTime: now - 600_000, closeTime: now + 300_000,
    target: 67_000, rules: 'test', fee: { model: 'quadratic', rate: 0.07 }, feeRate: 0.07,
    bookAt: now, book: { yes: [[0.5, 1_000]], no: [[0.5, 1_000]], yesBids: [[0.49, 500]], noBids: [[0.49, 500]] },
  };
}

test('frozen forecasts persist the model together with its replay inputs', () => {
  const store = new Store(':memory:');
  try {
    const now = 1_800_000_000_000;
    const market = marketFixture(now);
    const inputs = { price: 67_000, priceAt: now, target: 67_000, candles: [{ time: now - 120_000, close: 67_000, fetchedAt: now - 59_000 }], book: market.book, bookAt: now, rtt: 42 };
    store.recordPrediction(market, { probability: 0.61, source: 'Coinbase proxy', version: 'test' }, inputs, now);
    const [row] = store.predictions();
    assert.equal(row.probability, 0.61);
    assert.equal(row.marketProbability, 0.495);
    assert.deepEqual(row.inputs, inputs);
  } finally { store.close(); }
});

test('forecasts are only frozen inside the five-minute window with a fresh book', () => {
  const store = new Store(':memory:');
  try {
    const now = 1_800_000_000_000;
    const model = { probability: 0.61, source: 'Coinbase proxy' };
    store.recordPrediction(marketFixture(now), model, {}, now); // 300s: inside
    const outside = marketFixture(now, 'KXBTC15M-OUTSIDE');
    outside.closeTime = now + 400_000;
    store.recordPrediction(outside, model, {}, now);
    const stale = marketFixture(now, 'KXBTC15M-STALE');
    stale.bookAt = now - 13_000;
    store.recordPrediction(stale, model, {}, now);
    assert.deepEqual(store.predictions().map(p => p.marketId), ['KXBTC15M-TEST']);
  } finally { store.close(); }
});

test('paper settlement waits for finalized, pays once, and settles forecasts', () => {
  const store = new Store(':memory:');
  try {
    const now = 1_800_000_000_000;
    const market = marketFixture(now);
    const fill = simulateFill({ levels: [[0.5, 100]], quantity: 10, limitPrice: 0.5, fee: market.fee });
    const args = { requestId: 'request-1', market, side: 'yes', fill, model: { probability: 0.5 }, now };
    const trade = store.addTrade(args);
    assert.equal(store.addTrade(args).id, trade.id, 'duplicate request must be idempotent');
    assert.equal(store.trades().length, 1);
    store.recordPrediction(market, { probability: 0.5, source: 'test' }, { price: 67_000 }, now);

    assert.equal(store.settle('kalshi', market.id, 'yes', 'determined'), false, 'determined is not final');
    assert.equal(store.portfolio().open, 1);
    assert.equal(store.predictions()[0].outcome, null);

    assert.equal(store.settle('kalshi', market.id, 'yes', 'finalized'), true);
    const first = store.portfolio();
    assert.equal(first.open, 0);
    assert.equal(first.settled, 1);
    assert.equal(first.realizedPnl, 10 - fill.total);
    assert.equal(store.predictions()[0].outcome, 1);

    store.settle('kalshi', market.id, 'yes', 'finalized');
    assert.equal(store.portfolio().cash, first.cash, 'repeat settlement must not pay twice');
    assert.equal(store.portfolio().realizedPnl, first.realizedPnl);
  } finally { store.close(); }
});

test('voided markets refund paper cost and stop polling', () => {
  const store = new Store(':memory:');
  try {
    const now = 1_800_000_000_000;
    const market = marketFixture(now);
    const fill = simulateFill({ levels: [[0.5, 100]], quantity: 10, limitPrice: 0.5, fee: market.fee });
    store.addTrade({ requestId: 'request-void', market, side: 'yes', fill, model: { probability: 0.5 }, now });
    store.recordPrediction(market, { probability: 0.5, source: 'test' }, { price: 67_000 }, now);

    assert.equal(store.settle('kalshi', market.id, '', 'finalized'), false, 'empty result stays pending');
    assert.equal(store.settle('kalshi', market.id, 'void', 'finalized'), true);
    const portfolio = store.portfolio();
    assert.equal(portfolio.void, 1);
    assert.equal(portfolio.open, 0);
    assert.equal(portfolio.cash, 10_000);
    assert.equal(portfolio.realizedPnl, 0);
    assert.equal(store.trades()[0].status, 'void');
    assert.equal(store.predictions()[0].voided, true);
    assert.equal(store.metrics().voided, 1);
    assert.equal(store.metrics().pending, 0);
    assert.equal(store.pending(now + 400_000).length, 0);
  } finally { store.close(); }
});

test('kill switch persists across restarts and blocks new entries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quarter-signal-'));
  const path = join(dir, 'risk.sqlite');
  try {
    const now = 1_800_000_000_000;
    const market = marketFixture(now);
    const fill = simulateFill({ levels: [[0.5, 100]], quantity: 10, limitPrice: 0.5, fee: market.fee });
    const first = new Store(path);
    assert.equal(first.risk(now).halted, false);
    first.setKillSwitch(true, 'test halt', now);
    assert.equal(first.risk(now).halted, true);
    assert.throws(() => first.addTrade({ requestId: 'halted-order', market, side: 'yes', fill, model: {}, now }), /halted/i);
    first.close();

    const reopened = new Store(path);
    assert.equal(reopened.risk(now).killSwitch.engaged, true);
    assert.equal(reopened.risk(now).reason, 'test halt');
    reopened.setKillSwitch(false, null, now);
    assert.equal(reopened.risk(now).halted, false);
    reopened.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('daily loss limit halts entries after settled losses', () => {
  const store = new Store(':memory:', { dailyLossLimit: 10 });
  try {
    const now = Date.UTC(2026, 10, 14, 12, 0, 0);
    const order = (id) => {
      const market = marketFixture(now, id);
      const fill = simulateFill({ levels: [[0.5, 100]], quantity: 10, limitPrice: 0.5, fee: market.fee });
      store.addTrade({ requestId: `request-${id}`, market, side: 'yes', fill, model: {}, now });
      return market;
    };
    order('LOSS-A');
    order('LOSS-B');
    store.settle('kalshi', 'LOSS-A', 'no', 'finalized', now);
    store.settle('kalshi', 'LOSS-B', 'no', 'finalized', now);

    const risk = store.risk(now);
    assert.ok(risk.realizedToday < -10, `expected losses above the limit, got ${risk.realizedToday}`);
    assert.equal(risk.dailyLossRemaining, 0);
    assert.match(risk.reason, /Daily loss/);

    const market = marketFixture(now, 'LOSS-C');
    const fill = simulateFill({ levels: [[0.5, 100]], quantity: 10, limitPrice: 0.5, fee: market.fee });
    assert.throws(() => store.addTrade({ requestId: 'request-LOSS-C', market, side: 'yes', fill, model: {}, now }), /Daily loss limit/);
  } finally { store.close(); }
});

test('explicit per-window contract cap rejects oversized orders', () => {
  const store = new Store(':memory:', { maxContractsPerWindow: 5 });
  try {
    const now = 1_800_000_000_000;
    const market = marketFixture(now, 'CAP');
    const fill = simulateFill({ levels: [[0.5, 100]], quantity: 6, limitPrice: 0.5, fee: market.fee });
    assert.equal(store.risk(now).maxContractsPerWindow, 5);
    assert.throws(() => store.addTrade({ requestId: 'cap-order', market, side: 'yes', fill, model: {}, now }), /Maximum 5 contracts per 15-minute window/);
  } finally { store.close(); }
});
