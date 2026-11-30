import { assertTradable, feeFor, number, QUOTE_MAX_AGE, round } from './venues/canonical.js';

export const MODEL_VERSION = 'diffusion-proxy-v1';
export const STARTING_CASH = 10_000;
export const MAX_ORDER_COST = 100;
export const MAX_OPEN_COST = 500;
export const MAX_DAILY_LOSS = 100;
export const MAX_CONTRACTS_PER_WINDOW = 1_000;

// Venue-agnostic primitives live in venues/canonical.js; re-exported here so
// existing callers keep a single import site.
export { assertTradable, number, QUOTE_MAX_AGE, round };

/**
 * Simulate a taker fill by walking a canonical ask ladder.
 * `fee` is a canonical fee model ({ model: 'quadratic' | 'flat', rate }).
 * 
 * @param {Object} params - Fill simulation parameters
 * @param {Array} params.levels - Order book levels ([price, size])
 * @param {number} params.quantity - Quantity to fill
 * @param {number} params.limitPrice - Maximum price limit
 * @param {Object} params.fee - Fee structure ({ model: 'quadratic' | 'flat', rate })
 * @param {number} params.slippageBps - Slippage percentage (basis points)
 * @returns {Object} Fill details including fills, quantities, and costs
 * @throws {Error} If not enough visible depth within price limit
 */
export function simulateFill({ levels, quantity, limitPrice, fee, slippageBps = 50 }) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) throw new Error('Choose 1–1,000 whole contracts.');
  if (!Number.isFinite(limitPrice) || limitPrice <= 0 || limitPrice >= 1) throw new Error('Limit price must be between 0 and 1.');
  let remaining = quantity;
  const fills = [];
  for (const [price, size] of levels) {
    if (!Number.isFinite(price) || !Number.isFinite(size) || price <= 0 || price >= 1 || size <= 0) continue;
    if (price > limitPrice + 1e-9) break;
    const take = Math.min(remaining, size);
    if (take > 0) fills.push({ price, quantity: take });
    remaining -= take;
    if (remaining < 1e-8) break;
  }
  if (remaining > 1e-8) throw new Error('Not enough visible depth within your price limit. No simulated fill.');
  const notional = fills.reduce((sum, f) => sum + f.price * f.quantity, 0);
  const feeAmount = feeFor(fee, fills);
  // Extra adverse-execution reserve, in addition to crossing spread and walking depth.
  const slippage = round(notional * slippageBps / 10_000);
  return { fills, quantity, averagePrice: round(notional / quantity), notional: round(notional), fee: feeAmount, slippage, total: round(notional + feeAmount + slippage) };
}

function cdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp(-x * x / 2);
  const p = 1 - d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? p : 1 - p;
}

/**
 * Generate probability forecast for a prediction market based on historical data
 * 
 * @param {Object} params - Forecast parameters
 * @param {Array} params.candles - Historical price candles (1-minute intervals)
 * @param {number} params.price - Current reference price
 * @param {number} params.priceAt - Timestamp when price was obtained
 * @param {number} params.target - Target price for settlement
 * @param {number} params.closeTime - Market close timestamp
 * @param {number} params.now - Current timestamp (defaults to Date.now())
 * @param {string} params.source - Source of the forecast
 * @returns {Object} Forecast result with probability and metadata
 * @throws {Error} If forecast cannot be calculated due to invalid data
 */
export function forecast({ candles, price, priceAt, target, closeTime, now = Date.now(), source = 'Coinbase proxy' }) {
  const seconds = (closeTime - now) / 1000;
  const unavailable = (reason) => ({ probability: null, reason, source, version: MODEL_VERSION });
  if (!(target > 0)) return unavailable('Waiting for the official target price.');
  if (!(price > 0) || !priceAt || now - priceAt > 10_000 || priceAt > now + 1000) return unavailable('Reference price is missing or stale.');
  if (!(seconds > 60 && seconds <= 900)) return unavailable('Forecast paused during the final-minute settlement average.');
  // Only candles that had already closed before the fetch that produced them.
  // A mid-minute snapshot must not become "complete" just because wall time advanced.
  const completed = candles
    .filter(c => c.time + 60_000 <= now && Number.isFinite(c.fetchedAt) && c.fetchedAt >= c.time + 61_000)
    .sort((a, b) => a.time - b.time)
    .slice(-121);
  if (!completed.length || now - completed.at(-1).fetchedAt > 120_000) return unavailable('Candle data is stale.');
  const returns = [];
  for (let i = 1; i < completed.length; i++) {
    if (completed[i].time - completed[i - 1].time === 60_000) returns.push(Math.log(completed[i].close / completed[i - 1].close));
  }
  if (returns.length < 30) return unavailable('Collecting at least 30 recent one-minute returns.');
  if (now - (completed.at(-1)?.time || 0) > 180_000) return unavailable('Recent one-minute candles are too old.');
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const sigma = Math.sqrt(returns.reduce((a, b) => a + (b - mean) ** 2, 0) / (returns.length - 1));
  if (!(sigma > 1e-8)) return unavailable('Insufficient realized volatility.');
  // Linearized Brownian terminal 60s-average variance: sigma² * (T - 2L/3).
  // No fitted drift. Basis risk and jumps are not captured by this baseline.
  const std = sigma * Math.sqrt((seconds - 40) / 60);
  const probability = Math.max(0.01, Math.min(0.99, cdf(Math.log(price / target) / std)));
  return { probability, source, version: MODEL_VERSION, sigma, volatility15m: sigma * Math.sqrt(15), samples: returns.length, reason: 'Experimental baseline · not calibrated · benchmark basis risk remains' };
}

/**
 * Summarize prediction market outcomes for calibration analysis
 * 
 * @param {Array} rows - Prediction records to summarize
 * @returns {Object} Summary statistics including counts, Brier scores, and calibration bins
 */
export function summarizePredictions(rows) {
  const scored = rows.filter(r => r.outcome === 0 || r.outcome === 1);
  const voided = rows.filter(r => r.voided);
  const avg = fn => scored.length ? scored.reduce((s, r) => s + fn(r), 0) / scored.length : null;
  return {
    count: scored.length, pending: rows.filter(r => !r.voided && r.outcome !== 0 && r.outcome !== 1).length, voided: voided.length,
    brier: avg(r => (r.probability - r.outcome) ** 2),
    marketBrier: avg(r => (r.marketProbability - r.outcome) ** 2),
    accuracy: avg(r => Number((r.probability >= 0.5 ? 1 : 0) === r.outcome)),
    bins: Array.from({ length: 5 }, (_, i) => {
      const bin = scored.filter(r => Math.min(4, Math.floor(r.probability * 5)) === i);
      return { label: `${i * 20}–${(i + 1) * 20}%`, count: bin.length, predicted: bin.length ? bin.reduce((s, r) => s + r.probability, 0) / bin.length : null, observed: bin.length ? bin.reduce((s, r) => s + r.outcome, 0) / bin.length : null };
    }),
  };
}
