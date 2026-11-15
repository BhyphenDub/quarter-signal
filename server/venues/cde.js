import { feeFor, feeRateOf } from './canonical.js';

export const CDE_SANDBOX_BASE_URL = 'https://cpm-sandbox.coinbase.com';
export const CDE_WS_PATH = '/ws/v1';

/**
 * Coinbase Derivatives: Predictions (CDE) adapter — secondary venue.
 *
 * CDE is an institutional exchange API. As of Nov 2026 it is sandbox-only
 * ("production coming soon") and requires Self-Clearing Member or
 * Sponsored Firm/FCM access. This adapter is intentionally a stub: it exposes
 * the same interface as KalshiVenue so the rest of the app can be venue-agnostic,
 * but it refuses network calls until a production endpoint and credentials exist.
 */
export class CdeVenue {
  constructor({ baseUrl = CDE_SANDBOX_BASE_URL, apiKey = null, secret = null, passphrase = null } = {}) {
    this.id = 'cde';
    this.label = 'Coinbase Derivatives: Predictions';
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
    this.secret = secret;
    this.passphrase = passphrase;
    this.fee = { model: 'unknown', rate: null };
  }

  get configured() { return Boolean(this.apiKey && this.secret && this.passphrase); }
  get status() { return this.configured ? 'sandbox' : 'not configured'; }

  feeFor(fills) { return feeFor(this.fee, fills); }

  async discover() {
    throw new Error('CDE Predictions is sandbox-only and not available for production trading.');
  }

  async fetchMarket() {
    throw new Error('CDE Predictions is sandbox-only and not available for production trading.');
  }

  async refresh(market) {
    return { ...market, fee: this.fee, feeRate: feeRateOf(this.fee) };
  }

  async fetchSettlement() {
    throw new Error('CDE Predictions is sandbox-only and not available for production trading.');
  }

  async placeOrder() {
    throw new Error('CDE live order placement is not implemented.');
  }

  async cancelAll() {
    throw new Error('CDE live order placement is not implemented.');
  }

  async killSwitch() {
    throw new Error('CDE live order placement is not implemented; the native endpoint is POST /api/trading/kill-switch.');
  }
}
