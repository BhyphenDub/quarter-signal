import test from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { Store } from '../server/store.js';
import { createApp, isLoopbackHost } from '../server/app.js';

function marketFixture(closeInMs = 300_000) {
  const now = Date.now();
  return {
    id: `KXBTC15M-TEST-${now}`, venue: 'kalshi', venueLabel: 'Kalshi',
    title: 'BTC price up in next 15 mins?', status: 'active',
    openTime: now - 600_000, closeTime: now + closeInMs,
    target: 67_000, rules: 'test', fee: { model: 'quadratic', rate: 0.07 }, feeRate: 0.07,
    bookAt: now, book: { yes: [[0.5, 1_000]], no: [[0.5, 1_000]], yesBids: [[0.49, 500]], noBids: [[0.49, 500]] },
  };
}

function fakeFeeds({ market = marketFixture(), blockers = [], model = { probability: 0.6, source: 'test' } } = {}) {
  return {
    market, primary: { id: 'kalshi' }, settlementError: null,
    blockers: () => blockers,
    model: () => model,
    refreshMarket: async () => market,
    snapshot: () => ({ now: Date.now(), market, kalshi: market, polymarket: null, reference: null, feeds: {}, model }),
  };
}

async function mount(t, options = {}) {
  const store = options.store || new Store(':memory:');
  const feeds = fakeFeeds({
    market: options.feeds?.market,
    blockers: options.feeds?.blockers,
    model: options.feeds?.model,
  });
  const mounted = createApp({ store, feeds, logErrors: false, ...(options.app || {}) });
  const server = mounted.app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  t.after(() => { mounted.close(); server.close(); if (!options.store) store.close(); });
  const { port } = server.address();
  return { base: `http://127.0.0.1:${port}`, port, store, feeds, close: mounted.close };
}

function orderBody(overrides = {}) {
  return {
    requestId: 'test-order-000001', marketId: 'KXBTC15M-TEST', side: 'yes',
    quantity: 1, limitPrice: 0.5, note: 'api test', ...overrides,
  };
}

function post(base, path, body) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify(body),
  });
}

test('loopback host detection rejects rebinding hostnames', () => {
  assert.equal(isLoopbackHost('127.0.0.1:3100'), true);
  assert.equal(isLoopbackHost('localhost:5173'), true);
  assert.equal(isLoopbackHost('[::1]:3100'), true);
  assert.equal(isLoopbackHost('evil.example'), false);
  assert.equal(isLoopbackHost('192.168.1.5:3100'), false);
  assert.equal(isLoopbackHost(''), false);
});

test('non-loopback Host headers are rejected before routing', async (t) => {
  const { port } = await mount(t);
  const result = await new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: '/api/state', method: 'GET', headers: { Host: 'evil.example' } }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(result.status, 403);
  assert.match(result.body, /Loopback host required/);
});

test('paper orders validate input and malformed JSON', async (t) => {
  const { base } = await mount(t);
  const missing = await post(base, '/api/paper/orders', { requestId: 'short' });
  assert.equal(missing.status, 400);
  assert.match((await missing.json()).error, /Invalid paper-order input/);

  const badSide = await post(base, '/api/paper/orders', orderBody({ side: 'up' }));
  assert.equal(badSide.status, 400);

  const malformed = await fetch(base + '/api/paper/orders', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: '{',
  });
  assert.equal(malformed.status, 400);
  assert.match((await malformed.json()).error, /Malformed request/);

  const wrongType = await fetch(base + '/api/paper/orders', {
    method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: base }, body: 'hello',
  });
  assert.equal(wrongType.status, 415);
});

test('a kill switch blocks the order route and survives a release', async (t) => {
  const { base, store, feeds } = await mount(t);
  const invalid = await post(base, '/api/risk/kill', { engaged: 'yes' });
  assert.equal(invalid.status, 400);

  const engaged = await post(base, '/api/risk/kill', { engaged: true, reason: 'api test halt' });
  assert.equal(engaged.status, 200);
  assert.equal((await engaged.json()).halted, true);

  const blocked = await post(base, '/api/paper/orders', orderBody({ marketId: feeds.market.id }));
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /api test halt/);
  assert.equal(store.trades().length, 0);

  const released = await post(base, '/api/risk/kill', { engaged: false });
  assert.equal((await released.json()).halted, false);
  const allowed = await post(base, '/api/paper/orders', orderBody({ marketId: feeds.market.id }));
  assert.equal(allowed.status, 201);
});

test('feed-health blockers reject orders with a distinct reason', async (t) => {
  const { base } = await mount(t, { feeds: { blockers: ['Reference price is stale.'] } });
  const response = await post(base, '/api/paper/orders', orderBody());
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /Feed health halt: Reference price is stale/);
});

test('expired markets and stale books are rejected server-side', async (t) => {
  const late = marketFixture(30_000);
  const lateMount = await mount(t, { feeds: { market: late } });
  const lateOrder = orderBody({ marketId: late.id });
  const lateResponse = await post(lateMount.base, '/api/paper/orders', lateOrder);
  assert.equal(lateResponse.status, 400);
  assert.match((await lateResponse.json()).error, /paper-entry window/);

  const stale = marketFixture();
  stale.bookAt = Date.now() - 13_000;
  const staleMount = await mount(t, { feeds: { market: stale } });
  const staleResponse = await post(staleMount.base, '/api/paper/orders', orderBody({ marketId: stale.id }));
  assert.equal(staleResponse.status, 400);
  assert.match((await staleResponse.json()).error, /stale/);
});

test('a valid paper order is created once and replayed idempotently', async (t) => {
  const { base, feeds } = await mount(t);
  const body = orderBody({ marketId: feeds.market.id });
  const first = await post(base, '/api/paper/orders', body);
  assert.equal(first.status, 201);
  const trade = await first.json();
  assert.equal(trade.quantity, 1);
  assert.equal(trade.status, 'open');

  const replay = await post(base, '/api/paper/orders', body);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).id, trade.id);

  const state = await (await fetch(base + '/api/state')).json();
  assert.equal(state.portfolio.open, 1);
  assert.equal(state.risk.halted, false);
  assert.equal(state.risk.openAtRisk, trade.cost);
});

test('SSE sends an initial snapshot with risk and portfolio', async (t) => {
  const { base } = await mount(t, { app: { sseIntervalMs: 60_000 } });
  const controller = new AbortController();
  t.after(() => controller.abort());
  const response = await fetch(base + '/api/events', { signal: controller.signal });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const { value } = await reader.read();
  const text = new TextDecoder().decode(value);
  assert.match(text, /^data: /);
  const payload = JSON.parse(text.replace(/^data: /, '').trim());
  assert.ok(payload.risk);
  assert.ok(payload.portfolio);
  assert.equal(payload.settlementError, null);
  await reader.cancel();
});
