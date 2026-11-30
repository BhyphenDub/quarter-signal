#!/usr/bin/env node

/**
 * Idempotent, safe JSDoc enhancer.
 * Never rewrites a function signature: documentation is inserted verbatim in
 * front of the exact signature string. Writes are syntax-checked and rolled
 * back automatically if the result would be invalid JavaScript.
 */

import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const at = (rel) => path.join(ROOT, rel);

function safeWrite(filePath, content) {
  const backup = `${filePath}.bak`;
  const original = fs.readFileSync(filePath, 'utf8');
  fs.writeFileSync(backup, original);
  fs.writeFileSync(filePath, content);
  const check = spawnSync(process.execPath, ['--check', filePath], { encoding: 'utf8' });
  if (check.status !== 0) {
    fs.writeFileSync(filePath, original);
    fs.rmSync(backup);
    throw new Error(`Syntax check failed for ${filePath}; original restored.\n${check.stderr}`);
  }
  fs.rmSync(backup);
}

const annotations = [
  {
    file: 'server/domain.js',
    signature: "export function simulateFill({ levels, quantity, limitPrice, fee, slippageBps = 50 })",
    marker: '@param {Array} params.levels',
    doc: `/**
 * Simulate a taker fill by walking a canonical ask ladder.
 *
 * @param {Object} params - Fill simulation parameters
 * @param {Array} params.levels - Order book levels ([price, size]); prices are 0 < p < 1
 * @param {number} params.quantity - Whole contracts to fill (1-1,000)
 * @param {number} params.limitPrice - Maximum price limit (0 < p < 1)
 * @param {Object} params.fee - Fee model ({ model: 'quadratic' | 'flat', rate })
 * @param {number} params.slippageBps - Extra adverse-execution reserve in basis points
 * @returns {Object} fills, quantity, averagePrice, notional, fee, slippage and total
 * @throws {Error} If the quantity is invalid or visible depth is insufficient
 */`,
  },
  {
    file: 'server/domain.js',
    signature: "export function forecast({ candles, price, priceAt, target, closeTime, now = Date.now(), source = 'Coinbase proxy' })",
    marker: '@param {Array} params.candles',
    doc: `/**
 * Generate a probability forecast using completed one-minute candles.
 *
 * @param {Object} params - Forecast parameters
 * @param {Array} params.candles - Candles with time, close and fetchedAt
 * @param {number} params.price - Current reference price
 * @param {number} params.priceAt - Timestamp when price was obtained
 * @param {number} params.target - Official settlement target price
 * @param {number} params.closeTime - Market close timestamp
 * @param {number} params.now - Current timestamp
 * @param {string} params.source - Forecast source label
 * @returns {Object} probability (null when unavailable), reason, source, version and diagnostics
 */`,
  },
  {
    file: 'server/domain.js',
    signature: 'export function summarizePredictions(rows)',
    marker: '@param {Array} rows - Prediction records',
    doc: `/**
 * Summarize scored predictions for calibration analysis.
 *
 * @param {Array} rows - Prediction records to summarize
 * @returns {Object} counts, Brier scores, accuracy and calibration bins
 */`,
  },
  {
    file: 'server/store.js',
    signature: "  addTrade({ requestId, market, side, fill, model, note = '', now = Date.now(), blockers = [] })",
    marker: '@param {Object} params - Trade parameters',
    doc: `  /**
 * Add a paper trade after enforcing the shared entry and risk guard rails.
 *
 * @param {Object} params - Trade parameters
 * @param {string} params.requestId - Idempotency key for the request
 * @param {Object} params.market - Canonical market
 * @param {string} params.side - 'yes' or 'no'
 * @param {Object} params.fill - Simulated fill with quantity and total
 * @param {Object} params.model - Forecast model snapshot
 * @param {string} params.note - Optional note
 * @param {number} params.now - Current timestamp
 * @param {Array} params.blockers - Feed health blockers
 * @returns {Object} The stored trade record
 * @throws {Error} If entry conditions or risk limits are not met
 */`,
  },
];

function enhanceDocumentation() {
  for (const entry of annotations) {
    const filePath = at(entry.file);
    const content = fs.readFileSync(filePath, 'utf8');
    if (content.includes(entry.marker)) {
      console.log(`skip ${entry.file}: already documented`);
      continue;
    }
    if (!content.includes(entry.signature)) {
      console.log(`skip ${entry.file}: signature not found`);
      continue;
    }
    safeWrite(filePath, content.replace(entry.signature, `${entry.doc}\n${entry.signature}`));
    console.log(`documented ${entry.signature.trim().split('(')[0]} in ${entry.file}`);
  }
}

function generateApiDocs() {
  const target = at('API_DOCS.md');
  if (fs.existsSync(target)) {
    console.log('skip API_DOCS.md: already exists (delete it to regenerate)');
    return;
  }
  fs.writeFileSync(target, '# Quarter-Signal API Documentation\n\nRegenerate with `node scripts/auto-document.js` after deleting this file.\n');
  console.log('generated API_DOCS.md');
}

enhanceDocumentation();
generateApiDocs();
console.log('Documentation enhancement complete.');
