// Fee arithmetic shared by the server and the browser.
// Kalshi rounds the taker fee UP to the next cent once per order. Floating
// point can land a hair above an exact cent boundary, so normalize the cent
// value to six decimals before the ceiling.

export function ceilCents(amount) {
  if (!Number.isFinite(amount) || amount < 0) throw new Error('Fee amount must be a non-negative finite number.');
  return Math.ceil(Number((amount * 100).toFixed(9))) / 100;
}

/**
 * Fee models:
 *  - quadratic: Kalshi's round_up(rate * C * P * (1 - P)), once per order.
 *  - flat:      a fixed amount per contract.
 *  - unknown:   no schedule available; trading must be blocked.
 */
export function feeFor(fee, fills) {
  if (!fee) throw new Error('Fee schedule unavailable.');
  if (fee.model === 'quadratic') {
    if (!Number.isFinite(fee.rate) || fee.rate < 0) throw new Error('Fee schedule unavailable.');
    const unrounded = fills.reduce((sum, { price, quantity }) => sum + fee.rate * quantity * price * (1 - price), 0);
    return ceilCents(unrounded);
  }
  if (fee.model === 'flat') {
    if (!Number.isFinite(fee.rate) || fee.rate < 0) throw new Error('Fee schedule unavailable.');
    const amount = fee.rate * fills.reduce((sum, f) => sum + f.quantity, 0);
    return Math.round((amount + Number.EPSILON) * 100) / 100;
  }
  throw new Error('Fee schedule unavailable.');
}

/** Convenience scalar for callers that only need a rate (null when unknown). */
export function feeRateOf(fee) {
  return fee && (fee.model === 'quadratic' || fee.model === 'flat') && Number.isFinite(fee.rate) ? fee.rate : null;
}
