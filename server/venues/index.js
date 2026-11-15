import { KalshiVenue } from './kalshi.js';
import { CdeVenue } from './cde.js';

/**
 * Build the venue registry from environment config.
 * Kalshi is the primary venue (live liquidity); CDE is secondary (sandbox).
 */
export function createVenues(config = {}) {
  const kalshi = new KalshiVenue(config.kalshi || {});
  const cde = new CdeVenue(config.cde || {});
  return {
    list: [kalshi, cde],
    byId: { kalshi, cde },
    primary: kalshi,
    secondary: cde,
  };
}

export { KalshiVenue, CdeVenue };
