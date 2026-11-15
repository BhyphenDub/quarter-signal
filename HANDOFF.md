# Quarter Signal — session handoff

**Project:** `~/Projects/quarter-signal`
**Purpose:** Bitcoin 15-minute prediction-market research desk with live Coinbase context and paper trading.
**Status:** Working locally; paper-only; no demonstrated edge yet.
**Verified:** 2026-11-14 — `npm test` 21/21 passing, `npm run build` succeeds, and a clean smoke test with a throwaway SQLite database returned live Coinbase/Kalshi/Polymarket data. All app processes were stopped afterward.

---

## What this is

A local-first web app that combines:

- **Coinbase Exchange** live BTC-USD ticker, 50 ms L2 batches, and 1-minute candles.
- **Kalshi `KXBTC15M`** as the research/execution primary: current contract, official target price, order book, fee schedule, rules, and finalized result.
- **Polymarket BTC 15m** as a comparison feed only.
- **Coinbase Derivatives: Predictions (CDE)** as a deliberately disabled secondary-venue stub (institutional, sandbox-only as of Nov 2026).
- An **experimental probability model** and a **paper-trading journal** with depth-aware simulated fills.

It does **not** claim a speed advantage, predictive edge, or risk-free cross-venue arbitrage.

---

## Key decisions

1. **Kalshi is primary.** It has live liquidity, a self-service API, and exposes the official target price. Coinbase consumer Predictions is operated by Kalshi and has no public bot API.
2. **Coinbase spot is context, not settlement.** Kalshi settles on the final-60-second average of CF Benchmarks BRTI. Polymarket uses a Chainlink 60-second TWAP. A Coinbase print is not a payout condition, and venue price gaps are not arbitrage.
3. **Paper by default, always.** `LIVE_TRADING` defaults to false; live order entry is not implemented. Any future live path must keep the existing guardrails.
4. **Official settlement only.** Paper trades settle only when Kalshi reports `status === "finalized"` and `result` is `yes`/`no`. No inference from spot price or deadlines. `determined` is not treated as final because it can be disputed.
5. **Prospective validation, not backfilled wins.** One forecast is frozen at roughly 5 minutes before close (±5 s), then scored after official settlement. Forecasts pause during the final minute. Metrics are Brier score, market-midpoint Brier, accuracy, and calibration bins.
6. **Fees and execution are modeled explicitly.** Kalshi quadratic taker fee `ceil(0.07 × C × P × (1−P))` per order; fills walk visible depth; 50 bps adverse-execution reserve; 300 ms delay then a fresh book before accepting a paper order.

---

## Current file map

| File | Role |
|---|---|
| `server/index.js` | Express API, SSE stream, paper-order endpoint, exports, static production serving |
| `server/feeds.js` | Coinbase WebSocket/L2/candles, market rotation, Polymarket polling, optional BRTI stream, prediction snapshots |
| `server/net.js` | Shared upstream JSON helper with 8 s timeout, RTT, and HTTP `Age` |
| `server/domain.js` | Model, fee/fill simulation, forecast scoring |
| `server/store.js` | SQLite persistence for trades, predictions, observations; settlement and portfolio accounting |
| `server/venues/canonical.js` | Venue-neutral book, fee, and tradability primitives |
| `server/venues/kalshi.js` | Kalshi REST adapter (market discovery, book, fee schedule, settlement) |
| `server/venues/cde.js` | Disabled CDE stub |
| `server/venues/index.js` | Venue registry: Kalshi primary, CDE secondary |
| `src/main.jsx` | React dashboard: overview, research notebook, paper journal, connections |
| `src/styles.css` | Responsive desk UI |
| `tests/venues.test.js` | Venue/book/fee/simulation tests |
| `tests/research.test.js` | Calibration, fee rounding, candle finalization, forecast persistence, settlement tests |
| `AGENTS.md` | Project rules for venues, settlement, safety, and review workflow |
| `opencode.json` | Agent config, including `predictions-auditor` and `risk-reviewer` |

Runtime data: `data/research.sqlite` (gitignored).
Build output: `dist/` (gitignored).

---

## Run

```bash
cd ~/Projects/quarter-signal
npm install
npm run dev          # API :3100, Vite UI :5173
npm test
npm run build && npm start   # single-process production preview
```

Optional env in `.env` (see `.env.example`):

- `KALSHI_API_KEY_ID` + `KALSHI_PRIVATE_KEY_PATH` — market-data-only key for the authenticated BRTI WebSocket.
- `KALSHI_BASE_URL`, `KALSHI_SERIES`, `CDE_*` — overrides; not required for paper research.

No Coinbase credentials are needed. Do not put secrets in the browser bundle.

---

## What is verified

- Live Kalshi series/market/order-book/fee endpoints respond without auth.
- Live Polymarket Gamma/CLOB endpoints respond; adapter is version-gated to `v1`.
- Live Coinbase ticker, candles, and WebSocket feed work.
- SSE state stream, paper-order validation, SQLite persistence, exports, and portfolio accounting are wired.
- `npm test`: 21/21 pass, including regression tests for calibration bins, exact-cent fee rounding, candle provenance, frozen-forecast replay inputs, finalized-only settlement, void refunds, and legacy/current order-book schemas.
- `npm run build`: succeeds.
- Smoke test: `/api/health` and `/api/state` returned live market data; server was then stopped.

### Research-accuracy fixes applied (2026-11-14)
- Calibration bins now use array length and sum observed outcomes correctly.
- Fee arithmetic is shared by server and UI (`shared/fees.js`) and rounds to the exact cent once per order.
- Candle snapshots retain `fetchedAt`; only candles that had closed before their fetch are eligible, and forecasts reject candle data older than 120 s. Candle requests include a per-fetch cache-buster because Coinbase's CDN can otherwise serve a ~3-minute-old snapshot.
- Frozen forecasts persist the exact replay inputs (price/provenance, target, recent candles, contemporaneous book) under `inputs`.
- Settlement polling uses the pending record's venue, and a clean retry clears `settlementError`; the UI now displays it.
- Vite's API proxy follows `PORT`, and the BRTI WebSocket can target demo/custom deployments via `KALSHI_WS_URL`.
- Audit hardening: Kalshi `open`/`active` status normalization and legacy cent order books; void results refund cost without a payout and stop settlement polling; unknown-venue rows are never settled against another exchange; BRTI ticks validate units/shape; SSE no longer re-parses every replay blob each second; `Origin: null` returns 403; SSE connections are capped; `market.raw` is stripped from browser state.

---

## Known gaps / risks

### Must do before any live trading
- Live Kalshi order placement is **not implemented**. `placeOrder`, `cancelAll`, and `killSwitch` throw by design.
- No daily loss limit, per-window contract cap beyond the current $100/order and $500/open caps, or persisted kill switch.
- No WebSocket `orderbook_delta`, `fill`, or `market_lifecycle_v2` handling; prediction-market books are REST-polled every 5 s.
- A venue audit was run 2026-11-14 through a read-only general subagent because the configured `predictions-auditor` agent was unavailable in the runtime; its findings were addressed. The `risk-reviewer` audit is still required before any live work.
- No reconciliation of real fills via private channels; no `client_order_id` live path.

### Research/model
- Model is an uncalibrated zero-drift diffusion proxy. It ignores jumps, volatility clustering, benchmark basis, and exact BRTI sampling/rounding.
- The optional BRTI feed now validates and stores incoming ticks, but the model still does not use the final 60-second BRTI average directly, and the tie-goes-to-Yes rule is not modelled.
- Coinbase is the volatility input even when the optional BRTI spot feed is connected.
- No historical backtest. With the app off, that window is missing; the store does not fabricate observations.
- Polymarket is comparison-only; no cross-venue execution or hedge.
- No proven speed edge. Quote age includes upstream caching; the app measures it rather than claiming a lead.

### Engineering
- Two sessions appear to have edited this folder concurrently; files changed during the build. Treat `AGENTS.md` and the venue abstraction as the current source of truth. The folder has since been initialized as a git repository (`abbbb74`), so there is now a commit history.
- Forecast math, calibration, fee rounding, candle provenance, forecast persistence, settlement, and void handling now have regression tests. API validation, SSE reconnect behavior, feed lifecycle, and the React UI still do not.
- Metrics no longer parse replay blobs on every SSE frame, and the portfolio is cached until a trade mutation. Very large journals would still benefit from pagination.
- A very old database that predates the composite prediction key may still need a manual table rebuild; newer databases use `(venue, market_id)`.
- `src/main.jsx` still imports some unused icons; cosmetic only.
- Google Fonts are loaded remotely; consider self-hosting for offline research.

---

## Recommended next steps (in order)

1. **Freeze and review.** Git is initialized and the working tree is committed (`abbbb74`) on `main`. The venue audit is complete; run the `risk-reviewer` audit before any live work.
2. **Run the desk continuously.** Let prospective forecasts and paper settlements accumulate for several days across volatility regimes. Do not tune on the first few outcomes.
3. **Add risk controls.** Persist a kill switch; add per-window contract cap, daily loss cap, and a server-side lock that survives restart; test failure paths.
4. **Add tests.** API validation, paper-order rejection cases, SSE reconnect behavior, feed lifecycle rotation, and store migrations still need coverage.
5. **Only then consider execution.** Implement Kalshi WebSocket snapshots/deltas and lifecycle rotation first; then signed order placement, fill reconciliation, and cancel-all. Keep paper mode as the default.
6. **Evaluate edge net of fees.** Require calibration and cost-adjusted performance across many independent windows, with uncertainty bounds, before increasing size or enabling live orders.

---

## Paste-ready note for the other session

> Quarter Signal is in `~/Projects/quarter-signal`. It is a working paper-only research desk: Coinbase WebSocket/L2/candles, Kalshi KXBTC15M as primary (target, book, fees, official settlement), Polymarket as comparison, CDE as a disabled stub. `npm test` 21/21, `npm run build` passes, live `/api/state` smoke-tested. Recent fixes: calibration bins, exact-cent fee rounding, candle fetch provenance and cache-busting, replay inputs on frozen forecasts, venue-aware settlement with a visible error banner, void refunds, legacy status/order-book handling, and lower-frequency SSE metric work. Read `AGENTS.md` and `HANDOFF.md` first. Current constraints: no live order path, no daily loss cap/kill switch, no Kalshi orderbook WebSocket, uncalibrated model, no historical performance. Next: run `risk-reviewer`, keep the desk running to accrue prospective forecasts, then add the remaining risk controls.
