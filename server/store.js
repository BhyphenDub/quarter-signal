import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { STARTING_CASH, MAX_ORDER_COST, MAX_OPEN_COST, MAX_DAILY_LOSS, MAX_CONTRACTS_PER_WINDOW, assertTradable, round, summarizePredictions } from './domain.js';

// A paper row that never finalizes would otherwise hold cash and open exposure
// forever. Surface it long before an operator has to intervene.
const STUCK_TRADE_MS = 6 * 3600_000;

// Add a column to an existing table when upgrading an older database.
function ensureColumn(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name);
  if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

export class Store {
  constructor(path, { dailyLossLimit = MAX_DAILY_LOSS, maxContractsPerWindow = MAX_CONTRACTS_PER_WINDOW } = {}) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.dailyLossLimit = dailyLossLimit;
    this.maxContractsPerWindow = maxContractsPerWindow;
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS trades (
        id TEXT PRIMARY KEY, request_id TEXT UNIQUE NOT NULL, market_id TEXT NOT NULL,
        venue TEXT NOT NULL DEFAULT 'kalshi',
        created_at INTEGER NOT NULL, close_time INTEGER NOT NULL, side TEXT NOT NULL,
        quantity INTEGER NOT NULL, cost REAL NOT NULL, status TEXT NOT NULL,
        payout REAL, pnl REAL, settled_at INTEGER, details TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS predictions (
        venue TEXT NOT NULL DEFAULT 'kalshi', market_id TEXT NOT NULL,
        close_time INTEGER NOT NULL, created_at INTEGER NOT NULL,
        probability REAL NOT NULL, market_probability REAL NOT NULL, outcome INTEGER,
        voided INTEGER NOT NULL DEFAULT 0,
        details TEXT NOT NULL,
        PRIMARY KEY (venue, market_id)
      );
      CREATE TABLE IF NOT EXISTS observations (
        at INTEGER PRIMARY KEY, details TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
    `);
    // Non-destructive upgrades for databases created before these columns.
    ensureColumn(this.db, 'trades', 'venue', "TEXT NOT NULL DEFAULT 'kalshi'");
    ensureColumn(this.db, 'trades', 'settled_at', 'INTEGER');
    ensureColumn(this.db, 'predictions', 'venue', "TEXT NOT NULL DEFAULT 'kalshi'");
    ensureColumn(this.db, 'predictions', 'voided', 'INTEGER NOT NULL DEFAULT 0');
    this._portfolio = null;
  }
  trades() {
    return this.db.prepare('SELECT * FROM trades ORDER BY created_at DESC').all().map(r => ({
      ...JSON.parse(r.details), id: r.id, requestId: r.request_id, marketId: r.market_id, venue: r.venue || 'kalshi',
      createdAt: r.created_at, closeTime: r.close_time, side: r.side, quantity: r.quantity,
      cost: r.cost, status: r.status, payout: r.payout, pnl: r.pnl, settledAt: r.settled_at ?? null,
    }));
  }
  byRequest(id) { return this.trades().find(t => t.requestId === id); }
  setting(key) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : null;
  }
  setSetting(key, value, now = Date.now()) {
    this.db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(key, JSON.stringify(value), now);
  }
  killSwitch() {
    return this.setting('kill_switch') || { engaged: false, reason: null, at: null };
  }
  setKillSwitch(engaged, reason = null, now = Date.now()) {
    const state = { engaged: Boolean(engaged), reason: engaged ? (reason || 'Manual desk halt') : null, at: now };
    this.setSetting('kill_switch', state, now);
    return state;
  }
  stuck(now = Date.now(), ageMs = STUCK_TRADE_MS) {
    return this.db.prepare("SELECT venue, market_id AS marketId, close_time AS closeTime FROM trades WHERE status = 'open' AND close_time < ?").all(now - ageMs);
  }
  risk(now = Date.now(), blockers = []) {
    const dayStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
    const rows = this.db.prepare("SELECT pnl, settled_at, close_time FROM trades WHERE status = 'settled'").all();
    // Older settled rows predate settled_at; their close time is the best proxy.
    const realizedToday = round(rows.filter(r => (r.settled_at ?? r.close_time) >= dayStart).reduce((s, r) => s + r.pnl, 0));
    // Profitable days do not expand risk capacity beyond the configured loss cap.
    const dailyLossRemaining = round(Math.max(0, this.dailyLossLimit + Math.min(0, realizedToday)));
    const openAtRisk = round(this.db.prepare("SELECT COALESCE(SUM(cost), 0) AS total FROM trades WHERE status = 'open'").get().total);
    const stuckTrades = this.stuck(now).length;
    const feedBlockers = Array.isArray(blockers) ? blockers.filter(Boolean) : [];
    const killSwitch = this.killSwitch();
    const reason = killSwitch.engaged ? (killSwitch.reason || 'Kill switch engaged.')
      : dailyLossRemaining <= 0 ? 'Daily realized loss limit reached.'
      : feedBlockers.length ? `Feed health halt: ${feedBlockers[0]}`
      : null;
    return {
      halted: Boolean(reason), reason, killSwitch, dayStart, realizedToday,
      dailyLossLimit: this.dailyLossLimit, dailyLossRemaining,
      openAtRisk, stuckTrades, feedBlockers, feedHalted: feedBlockers.length > 0,
      maxContractsPerWindow: this.maxContractsPerWindow,
    };
  }
  assertRiskOpen(now = Date.now(), blockers = []) {
    const risk = this.risk(now, blockers);
    if (risk.killSwitch.engaged) throw new Error(`Paper trading is halted: ${risk.killSwitch.reason || 'kill switch engaged'}.`);
    if (risk.dailyLossRemaining <= 0) throw new Error('Daily realized loss limit reached. No new paper entries today.');
    if (risk.feedBlockers.length) throw new Error(`Paper trading is halted: ${risk.feedBlockers[0]}`);
    return risk;
  }
  portfolio() {
    if (this._portfolio) return this._portfolio;
    const rows = this.trades();
    const closed = rows.filter(t => t.status === 'settled');
    const open = rows.filter(t => t.status === 'open');
    const refunded = rows.filter(t => t.status === 'void');
    const cash = round(STARTING_CASH - rows.reduce((s, t) => s + t.cost, 0) + closed.reduce((s, t) => s + t.payout, 0) + refunded.reduce((s, t) => s + t.payout, 0));
    this._portfolio = { startingCash: STARTING_CASH, cash, committed: round(open.reduce((s, t) => s + t.cost, 0)), realizedPnl: round(closed.reduce((s, t) => s + t.pnl, 0)), settled: closed.length, open: open.length, void: refunded.length, winRate: closed.length ? closed.filter(t => t.pnl > 0).length / closed.length : null, fees: round(rows.reduce((s, t) => s + t.fill.fee, 0)), trades: rows };
    return this._portfolio;
  }
  /**
 * Add a new trade to the portfolio with risk validation
 * 
 * @param {Object} params - Trade parameters
 * @param {string} params.requestId - Unique identifier for the request
 * @param {Object} params.market - Market information
 * @param {string} params.side - Trade side ('yes' or 'no')
 * @param {Object} params.fill - Fill details
 * @param {Object} params.model - Forecast model used
 * @param {string} params.note - Optional trade note
 * @param {number} params.now - Current timestamp
 * @param {Array} params.blockers - Feed blockers that might prevent the trade
 * @returns {Object} The created trade record
 * @throws {Error} If risk limits are exceeded or trade is invalid
 */
  addTrade({ requestId, market, side, fill, model, note = '', now = Date.now(), blockers = [] }) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.byRequest(requestId);
      if (existing) { this.db.exec('COMMIT'); return existing; }
      // Single entry gate: expiry, status, quote freshness, and fee
      // availability are enforced here, not only in the HTTP route, so any
      // future executor cannot bypass them.
      assertTradable(market, now);
      this.assertRiskOpen(now, blockers);
      const portfolio = this.portfolio();
      if (fill.total > MAX_ORDER_COST) throw new Error(`Maximum paper cost is $${MAX_ORDER_COST} per order.`);
      if (fill.total > portfolio.cash) throw new Error('Insufficient paper cash.');
      if (fill.total + portfolio.committed > MAX_OPEN_COST) throw new Error(`Maximum open paper exposure is $${MAX_OPEN_COST}.`);
      const venue = market.venue || 'kalshi';
      const priorContracts = this.db.prepare("SELECT COALESCE(SUM(quantity), 0) AS total FROM trades WHERE venue = ? AND market_id = ? AND status = 'open'").get(venue, market.id).total;
      if (priorContracts + fill.quantity > this.maxContractsPerWindow) throw new Error(`Maximum ${this.maxContractsPerWindow} contracts per 15-minute window.`);
      if (portfolio.trades.some(t => t.marketId === market.id && t.venue === venue)) throw new Error('One paper entry per market prevents reusing displayed liquidity.');
      const id = randomUUID();
      const details = { fill, model, note, title: market.title, target: market.target, feeRate: market.feeRate, feeModel: market.fee, rules: market.rules, bookAt: market.bookAt, quoteSource: `${market.venueLabel || venue} REST snapshot`, simulation: 'Taker depth walk + 50 bps adverse-execution reserve; hold to official settlement' };
      this.db.prepare('INSERT INTO trades (id, request_id, market_id, venue, created_at, close_time, side, quantity, cost, status, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, requestId, market.id, venue, now, market.closeTime, side, fill.quantity, fill.total, 'open', JSON.stringify(details));
      this.db.exec('COMMIT');
      this._portfolio = null;
      return this.byRequest(requestId);
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  recordPrediction(market, model, inputs = {}, now = Date.now()) {
    const seconds = (market.closeTime - now) / 1000;
    const bid = market.book?.yesBids[0]?.[0], ask = market.book?.yes[0]?.[0];
    if (seconds < 295 || seconds > 305 || model.probability === null || bid == null || ask == null || ask < bid || now - market.bookAt > 12_000) return;
    // Freeze the model output together with the exact inputs used, so a
    // forecast can be replayed rather than merely believed.
    this.db.prepare('INSERT OR IGNORE INTO predictions (venue, market_id, close_time, created_at, probability, market_probability, outcome, details) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)')
      .run(market.venue || 'kalshi', market.id, market.closeTime, now, model.probability, (bid + ask) / 2,
        JSON.stringify({ ...model, mid: (bid + ask) / 2, inputs }));
  }
  predictions() {
    return this.db.prepare('SELECT * FROM predictions ORDER BY created_at DESC').all().map(r => ({
      venue: r.venue || 'kalshi', marketId: r.market_id, closeTime: r.close_time, createdAt: r.created_at,
      probability: r.probability, marketProbability: r.market_probability, outcome: r.outcome, voided: r.voided === 1, ...JSON.parse(r.details),
    }));
  }
  metrics() {
    // Only the scored columns are needed; parsing every replay blob once a
    // second would block the event loop as forecasts accumulate.
    const rows = this.db.prepare('SELECT probability, market_probability AS marketProbability, outcome, voided FROM predictions').all();
    return summarizePredictions(rows);
  }
  pending(now = Date.now()) {
    return this.db.prepare(`SELECT venue, market_id AS marketId FROM trades WHERE status = 'open' AND close_time < ?
      UNION SELECT venue, market_id AS marketId FROM predictions WHERE outcome IS NULL AND voided = 0 AND close_time < ?`).all(now, now);
  }
  settle(venue, marketId, result, status, now = Date.now()) {
    // Never infer a result from a price, a deadline, or "determined" (which can be disputed).
    if (status !== 'finalized') return false;
    if (result === 'void') {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        // A void is terminal: refund the simulated cost and stop polling.
        const trades = this.db.prepare("SELECT * FROM trades WHERE venue = ? AND market_id = ? AND status = 'open'").all(venue, marketId);
        for (const t of trades) {
          this.db.prepare("UPDATE trades SET status = 'void', payout = ?, pnl = 0, settled_at = ? WHERE id = ?").run(t.cost, now, t.id);
        }
        this.db.prepare('UPDATE predictions SET voided = 1 WHERE venue = ? AND market_id = ? AND outcome IS NULL').run(venue, marketId);
        this.db.exec('COMMIT');
        this._portfolio = null;
        return true;
      } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    }
    if (!['yes', 'no'].includes(result)) return false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const trades = this.db.prepare("SELECT * FROM trades WHERE venue = ? AND market_id = ? AND status = 'open'").all(venue, marketId);
      for (const t of trades) {
        const payout = t.side === result ? t.quantity : 0;
        this.db.prepare("UPDATE trades SET status = 'settled', payout = ?, pnl = ?, settled_at = ? WHERE id = ?").run(payout, round(payout - t.cost), now, t.id);
      }
      this.db.prepare('UPDATE predictions SET outcome = ? WHERE venue = ? AND market_id = ? AND outcome IS NULL').run(result === 'yes' ? 1 : 0, venue, marketId);
      this.db.exec('COMMIT');
      this._portfolio = null;
      return true;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  observe(data, now = Date.now()) {
    this.db.prepare('INSERT OR REPLACE INTO observations VALUES (?, ?)').run(now, JSON.stringify(data));
    this.db.prepare('DELETE FROM observations WHERE at < ?').run(now - 7 * 86400_000);
  }
  observations() { return this.db.prepare('SELECT * FROM observations ORDER BY at').all().map(r => ({ at: r.at, ...JSON.parse(r.details) })); }
  close() { this.db.close(); }
}
