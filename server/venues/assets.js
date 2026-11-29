// Asset registry for 15-minute crypto prediction markets (additive).
// The core desk stays BTC/Kalshi-only; the multi-market desk reads this map.
// Series/slug prefixes were verified against the live APIs on 2026-11-29.

export const ASSETS = Object.freeze({
  BTC: Object.freeze({
    symbol: 'BTC', label: 'Bitcoin',
    kalshiSeries: 'KXBTC15M', kalshiUrlSlug: 'kxbtc15m',
    polyPrefix: 'btc-updown-15m', coinbaseProduct: 'BTC-USD',
  }),
  ETH: Object.freeze({
    symbol: 'ETH', label: 'Ethereum',
    kalshiSeries: 'KXETH15M', kalshiUrlSlug: 'kxeth15m',
    polyPrefix: 'eth-updown-15m', coinbaseProduct: 'ETH-USD',
  }),
  SOL: Object.freeze({
    symbol: 'SOL', label: 'Solana',
    kalshiSeries: 'KXSOL15M', kalshiUrlSlug: 'kxsol15m',
    polyPrefix: 'sol-updown-15m', coinbaseProduct: 'SOL-USD',
  }),
});

export function getAsset(symbol) {
  const key = String(symbol || '').trim().toUpperCase();
  const asset = ASSETS[key];
  if (!asset) throw new Error(`Unsupported asset '${symbol}'. Supported: ${Object.keys(ASSETS).join(', ')}`);
  return asset;
}

/** Current 15-minute window, in epoch seconds. */
export function windowStart(now = Date.now()) {
  return Math.floor(now / 900_000) * 900;
}
