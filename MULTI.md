# Multi-market extension (additive)

This adds Polymarket + ETH/SOL 15-minute markets **without changing any existing
core file**. All new behaviour lives in new files; the original BTC/Kalshi desk,
`canonical.js`, `domain.js`, `store.js`, `app.js` and `feeds.js` are untouched.

## Run

```bash
npm test              # includes the new offline multi tests
npm run dev:multi     # multi API on :3100, existing UI on :5173
npm run build && npm run start:multi
```

`MULTI_ASSETS` (default `BTC,ETH,SOL`) selects assets. `PORT`, `HOST`,
`ALLOW_REMOTE`, `DB_PATH`, and the fail-closed `LIVE_TRADING` flag behave exactly
as in the original entry point.

## New files

| File | Role |
|---|---|
| `server/venues/assets.js` | BTC / ETH / SOL registry: Kalshi series, Polymarket slug prefix, Coinbase product |
| `server/venues/polymarket.js` | Gamma/CLOB adapter → canonical market/book/fee/settlement |
| `server/venues/kalshi-market.js` | Per-asset subclass of the existing `KalshiVenue` (unique registry id) |
| `server/multi.js` | Polls every venue + reference price, records forecasts, settles via Store |
| `server/multi-routes.js` | `/api/multi/state`, `/api/multi/markets`, `/api/multi/paper/orders` |
| `server/index-multi.js` | Composition entry point; paper-only |
| `tests/multi.test.js` | Offline tests for registry, fees, books, settlement and desk |

## Venue ids

`kalshi-btc`, `kalshi-eth`, `kalshi-sol`, `polymarket-btc`, `polymarket-eth`,
`polymarket-sol`. They are stored verbatim in `trades.venue` /
`predictions.venue`, so settlement never cross-references another exchange.

## Verified live on 2026-11-29

- Kalshi `KXBTC15M`, `KXETH15M`, `KXSOL15M` all return 200 from `/series`.
- Polymarket BTC and ETH 15m markets are protocol **v1** with fee rates 0.05 and
  0.01 (read per market, never hardcoded). Coinbase products `BTC-USD`,
  `ETH-USD`, `SOL-USD` are used for context only.

## Deliberate limits (do not remove without a review)

1. **Paper only.** Every new venue's `placeOrder`/`cancelAll`/`killSwitch`
   throws. `LIVE_TRADING=true` still aborts startup.
2. **SOL on Polymarket is protocol v2.** The adapter is pinned to v1 and
   returns a visible error for SOL; it does not fake support. Update the adapter
   deliberately after reading the v2 API.
3. **No invented strikes.** Gamma does not publish the 15m strike, so
   `market.target` is null for Polymarket and `forecast()` reports
   "Waiting for the official target price." Do not substitute Kalshi's target:
   that would imply a shared strike across venues.
4. **Final settlement only.** Polymarket rows settle only when Gamma reports
   `closed === true`, `umaResolutionStatus: resolved`, and a definitive 1/0
   outcome. `closed`, a deadline, or a non-definitive price stays `pending`.
5. **The core book/fee/entry gates still apply.** All new paper orders go
   through `assertTradable()` and `Store.addTrade()` (kill switch, daily loss,
   per-window cap, one entry per market, freshness).
6. **Reference prices are REST-polled**, not WebSocket. Quote age is measured
   and fed into `QUOTE_MAX_AGE`; no speed advantage is claimed.

## Audit note

The repo's `AGENTS.md` asks for `@explore`, `@predictions-auditor` and
`@risk-reviewer`. `@explore` was attempted but the runtime returned HTTP 404;
the venue/settlement paths were therefore checked with direct live API probes
and offline tests instead. No live-trade audit was needed because no live path
exists. Re-run both agents in an environment where they are available before
considering execution.

Both agents have since run with the $0 model config. Confirmed additive defects were fixed:
close-time-to-window off-by-one in settlement lookups, a fail-open protocol check when Gamma omits
`version`, an unassigned `this.fee` that made `feeFor()` throw, paper entries with a null forecast,
stale markets retained after a venue error, and a 30s banner threshold looser than the 12s entry gate.
The claim that the Polymarket fee model was wrong was rejected: the official formula is
`C × feeRate × p × (1-p)`, which the shared quadratic model already implements. `npm test` is 46/46.

A later check found the desk recorded predictions but never wrote `store.observe()` rows; `recordObservations()`
now writes one row per tick covering all three assets, with a regression test.

Remaining audit items are live-execution only (no cancel-all/kill wiring, no per-contract pre-expiry
cancel band, no sequence-gap detection) and are documented as unimplemented in `HANDOFF.md`.
