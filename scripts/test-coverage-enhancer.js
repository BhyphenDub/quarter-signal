#!/usr/bin/env node

/**
 * Test-coverage enhancer.
 * Appends one curated, valid test block once. The previous version generated
 * tests with invalid prices/quantities and wrong assertions; this template is
 * checked against the real domain rules and syntax-checked before writing.
 */

import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const TARGET = path.join(ROOT, 'tests/research.test.js');
const MARKER = "test('assertTradable accepts a fresh active market";

const BLOCK = `
// Guard rails shared by paper and live order paths.
test('assertTradable accepts a fresh active market inside the entry window', () => {
  const now = Date.now();
  const market = {
    status: 'active', openTime: now - 1000, closeTime: now + 5 * 60_000,
    bookAt: now, fee: { model: 'quadratic', rate: 0.07 },
  };
  assert.doesNotThrow(() => assertTradable(market, now));
  assert.throws(() => assertTradable({ ...market, status: 'closed' }, now), /No active market/);
  assert.throws(() => assertTradable({ ...market, closeTime: now + 30_000 }, now), /paper-entry window/);
});

test('simulateFill walks the ask ladder and reports notional, fee and slippage', () => {
  const result = simulateFill({
    levels: [[0.48, 1], [0.49, 3]],
    quantity: 3,
    limitPrice: 0.5,
    fee: { model: 'quadratic', rate: 0.07 },
  });
  assert.equal(result.quantity, 3);
  assert.deepEqual(result.fills.map(f => f.price), [0.48, 0.49]);
  assert.ok(result.notional > 0 && result.fee > 0 && result.total > result.notional);
});

test('simulateFill rejects non-integer quantities and insufficient depth', () => {
  const levels = [[0.48, 1]];
  assert.throws(() => simulateFill({ levels, quantity: 2.5, limitPrice: 0.5, fee: { model: 'flat', rate: 0.01 } }), /whole contracts/);
  assert.throws(() => simulateFill({ levels, quantity: 2, limitPrice: 0.5, fee: { model: 'flat', rate: 0.01 } }), /Not enough visible depth/);
});

test('forecast returns an unavailable result instead of guessing from empty candles', () => {
  const now = Date.now();
  const result = forecast({ candles: [], price: 50_000, priceAt: now, target: 55_000, closeTime: now + 5 * 60_000, now });
  assert.equal(result.probability, null);
  assert.match(result.reason, /stale/);
});
`;

function main() {
  let content = fs.readFileSync(TARGET, 'utf8');
  if (content.includes(MARKER)) {
    console.log(`skip ${path.relative(ROOT, TARGET)}: curated tests already present`);
    return;
  }
  if (!content.includes('assertTradable, forecast, simulateFill, summarizePredictions')) {
    content = content.replace(
      "import { forecast, simulateFill, summarizePredictions } from '../server/domain.js';",
      "import { assertTradable, forecast, simulateFill, summarizePredictions } from '../server/domain.js';",
    );
  }
  const updated = content.trimEnd() + '\n' + BLOCK;
  const temp = `${TARGET}.tmp`;
  fs.writeFileSync(temp, updated);
  const check = spawnSync(process.execPath, ['--check', temp], { encoding: 'utf8' });
  if (check.status !== 0) {
    fs.rmSync(temp);
    throw new Error(`Generated tests would be invalid; nothing written.\n${check.stderr}`);
  }
  fs.renameSync(temp, TARGET);
  console.log(`appended curated tests to ${path.relative(ROOT, TARGET)}`);
}

main();
