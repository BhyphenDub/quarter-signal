# Project Rules: 15-Minute BTC Prediction Market Bot

## 1. Venues & Endpoints (CRITICAL)
- **Primary venue: Kalshi Trade API** (`KXBTC15M`). It is the only venue with live, deep liquidity and a self-service API. Build execution here first.
- **Secondary venue: Coinbase Derivatives: Predictions API (CDE)** — an institutional exchange API. Sandbox only as of Nov 2026 (production "coming soon"); requires Self-Clearing Member or Sponsored Firm/FCM access. Use only if access is granted; never the sole path.
- **Coinbase consumer Predictions (coinbase.com/predictions) is operated by Kalshi** — same order book, contracts, and BRTI settlement, plus a broker fee, and no public API. Not a bot target.
- **NEVER** use Coinbase Advanced Trade Spot/Futures endpoints (`/api/v3/brokerage/*`) for prediction contracts.

### Kalshi (primary)
- **REST**: `https://external-api.kalshi.com/trade-api/v2` (demo `external-api.demo.kalshi.co/trade-api/v2`). Public market data (`/series`, `/markets`, `/markets/{ticker}/orderbook`, `/trades`) needs no auth.
- **WebSocket**: `wss://external-api-ws.kalshi.com/trade-api/ws/v2`; dedicated fill/order feed `wss://warp-ws.kalshi.com/trade-api/ws/v2`.
- **Auth**: Ed25519 (recommended) or RSA-PSS signature over `timestamp + METHOD + path` (strip query/body). Headers `KALSHI-ACCESS-KEY`, `KALSHI-ACCESS-TIMESTAMP`, `KALSHI-ACCESS-SIGNATURE`.
- **Channels**: `ticker`, `orderbook_delta` (snapshot then deltas), `trade`, `fill`, `market_lifecycle_v2`, `cfbenchmarks_value`, `cfbenchmarks_value_5hz`, `user_orders`.
- **Orders**: limit-only; `POST /portfolio/events/orders`. Order book returns yes/no **bids only** (implied ask = 1 − best no bid).

### Coinbase Derivatives: Predictions (secondary)
- **REST**: catalog `/api/v1` (Series, Events, Instruments); execution/account `/api` (orders, fills, positions, balances, `/api/trading/kill-switch`).
- **WebSocket**: `wss://…/ws/v1`; channels `ticker`, `trade`, `orderbook` (snapshot + deltas), `instrument_lifecycle`, `event_lifecycle`.
- **Auth**: HMAC-SHA256 over `timestamp + method + path + body`, Base64-encoded, using the Base64-decoded secret. Headers `CB-ACCESS-KEY`, `CB-ACCESS-PASSPHRASE`, `CB-ACCESS-SIGN`, `CB-ACCESS-TIMESTAMP`.
- **Orders**: limit and market, IOC/FOK/GTC, post-only, self-match prevention. Order book returns `yes_price`/`no_price` bid arrays (best first).

## 2. Market Mechanics & Pricing Rules
- **15-Minute Rollover**: Contracts expire every 15 minutes. Use lifecycle channels/events (`market_lifecycle_v2` on Kalshi; `instrument_lifecycle`/`event_lifecycle` on CDE) to transition cleanly to the next contract without polling loops.
- **Pre-Expiry Cutoff**: Cancel all open/unfilled resting orders at least 15–30 seconds before contract expiration so no stale orders execute during final settlement volatility.
- **Settlement Pricing**: Contracts settle against the **60-second simple average of CF Benchmarks' Bitcoin Real-Time Index (`BRTI`)** immediately prior to expiration (ties resolve to **Yes**). Fair-value and signal models must account for this 60-second trailing window rather than raw spot price alone.
- **Fees**: Kalshi charges a quadratic taker fee `round_up(0.07 × C × P × (1−P))` (KXBTC15M multiplier 1, no maker fee, no settlement fee). CDE fees are not publicly published for predictions and must be read from the account fee schedule. Always evaluate edge net of fees.

## 3. Safety & Trading Guardrails
- **Paper/Sandbox Default**: Live trading must be disabled by default (`LIVE_TRADING=false` or sandbox environment) unless explicitly enabled via environment config.
- **Position & Risk Limits**: Enforce hard caps on max contracts per 15-minute window, max total exposure, and daily loss limits.
- **Kill Switch**: Expose a kill switch and an emergency `cancel_all` routine on shutdown, disconnect, or sequence gap errors. CDE provides a native `/api/trading/kill-switch`; on Kalshi implement cancel-all plus internal trading locks.
- **Idempotency**: Attach a unique client order ID to every order request (Kalshi `client_order_id`; CDE order client ID) and reconcile fills via WebSocket events before placing follow-up orders.

## 4. Agent Workflow Rules
- **Before Editing**: Run `@explore` first to inspect existing API clients and directory structure.
- **After Writing API/WS Code**: Run `@predictions-auditor` to verify venue endpoint paths, signed auth headers, order-book normalization, and WebSocket delta/lifecycle handling across Kalshi and CDE.
- **Before Enabling Live Trades**: Run `@risk-reviewer` to audit position caps, expiry cutoffs, fee netting, and BRTI settlement math.
