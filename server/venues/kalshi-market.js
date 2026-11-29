// Additive per-asset Kalshi adapter. Reuses the core KalshiVenue logic
// unchanged; only the registry id, label, title and deep-link differ.

import { KalshiVenue } from './kalshi.js';

export class KalshiMarketVenue extends KalshiVenue {
  constructor({ asset, ...config } = {}) {
    if (!asset || !asset.kalshiSeries) throw new Error('KalshiMarketVenue requires an asset registry entry.');
    super({ ...config, series: asset.kalshiSeries });
    this.asset = asset;
    this.id = `kalshi-${asset.symbol.toLowerCase()}`;
    this.label = `Kalshi ${asset.symbol}`;
  }

  normalizeMarket(m) {
    const base = super.normalizeMarket(m);
    return {
      ...base,
      title: m.title || `${this.asset.label} price up in next 15 mins?`,
      url: `https://kalshi.com/markets/${this.asset.kalshiUrlSlug}/${String(m.event_ticker || '').toLowerCase()}`,
    };
  }
}
