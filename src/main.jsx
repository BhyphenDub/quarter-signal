import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, ArrowDownLeft, ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3, Bitcoin, BookOpen, Check, ChevronDown, ChevronRight, CircleHelp, Clock3, Download, ExternalLink, FlaskConical, Layers3, Radio, ShieldCheck, Signal, SlidersHorizontal, Target, Wallet, Wifi, X } from 'lucide-react';
import { feeFor } from '../shared/fees.js';
import './styles.css';

const money = (n, digits = 2) => n == null || !Number.isFinite(n) ? '—' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });
const pct = (n, digits = 1) => n == null || !Number.isFinite(n) ? '—' : `${(n * 100).toFixed(digits)}%`;
const cents = n => n == null ? '—' : `${(n * 100).toFixed(1)}¢`;
const num = (n, digits = 2) => n == null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: digits });
const time = t => t ? new Date(t).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }) : '—';
const age = (at, now) => !at ? '—' : `${Math.max(0, (now - at) / 1000).toFixed(1)}s`;
const signed = n => n == null ? '—' : `${n >= 0 ? '+' : ''}${pct(n)}`;
const exportLink = kind => `/api/export/${kind}`;
// Fees use the exact same arithmetic as the server, including per-order rounding.
const estimateFee = (fee, price, quantity) => {
  if (!fee || !(price > 0) || !(price < 1) || !Number.isInteger(quantity) || quantity < 1) return null;
  try { return feeFor(fee, [{ price, quantity }]); } catch { return null; }
};

function useDesk() {
  const [data, setData] = useState(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    const events = new EventSource('/api/events');
    events.onmessage = event => {
      try { setData(JSON.parse(event.data)); setConnected(true); setError(null); }
      catch { setError('Could not read the research feed.'); }
    };
    events.onerror = () => { setConnected(false); setError('Reconnecting to the research server…'); };
    return () => events.close();
  }, []);
  return { data, connected, error };
}

function Tag({ children, tone = '' }) { return <span className={`tag ${tone}`}>{children}</span>; }
function PanelTitle({ icon: Icon, title, children }) {
  return <div className="panel-title"><h2>{Icon && <Icon size={16} />}{title}</h2>{children}</div>;
}
function Empty({ icon: Icon = Activity, title, children }) {
  return <div className="empty"><Icon size={26} /><strong>{title}</strong><p>{children}</p></div>;
}

function PriceChart({ data }) {
  const [range, setRange] = useState(60);
  const [kind, setKind] = useState('candles');
  const [hover, setHover] = useState(null);
  const candles = data.coinbase.candles.slice(-range);
  const target = data.kalshi?.target;
  const w = 900, h = 310, top = 20, bottom = 258, right = 810;
  const values = candles.flatMap(c => [c.high, c.low]);
  if (target) values.push(target);
  if (data.coinbase.price) values.push(data.coinbase.price);
  const min = Math.min(...values), max = Math.max(...values);
  const padding = Math.max((max - min) * 0.14, 8);
  const low = min - padding, high = max + padding;
  const y = p => bottom - (p - low) / (high - low) * (bottom - top);
  const step = (right - 15) / Math.max(1, candles.length);
  const x = i => 15 + (i + 0.5) * step;
  const selected = hover !== null ? candles[hover] : candles.at(-1);
  const line = candles.map((c, i) => `${i === 0 ? 'M' : 'L'}${x(i)},${y(c.close)}`).join(' ');
  return <section className="panel chart-panel">
    <div className="chart-toolbar"><div><span className="pair-dot">₿</span><strong>BTC / USD</strong><span className="subtle">Coinbase Exchange</span><Tag>1m candles</Tag></div>
      <div className="chart-controls"><div className="segmented small">{[30, 60, 120].map(r => <button key={r} onClick={() => setRange(r)} className={range === r ? 'active' : ''}>{r === 30 ? '30m' : `${r / 60}h`}</button>)}</div><button className="icon-button" aria-label={`Switch to ${kind === 'candles' ? 'line' : 'candlestick'} chart`} onClick={() => setKind(kind === 'candles' ? 'line' : 'candles')}><BarChart3 size={17} /></button></div>
    </div>
    <div className="ohlc"><span>{selected ? time(selected.time) : '—'}</span>{['open', 'high', 'low', 'close'].map(k => <span key={k}>{k[0].toUpperCase()} <b>{num(selected?.[k])}</b></span>)}<span className="chart-status"><i className={`status-dot ${data.now - data.coinbase.priceAt > 10_000 ? 'muted' : ''}`} />{data.now - data.coinbase.priceAt > 10_000 ? 'Stale' : 'Live feed'}</span></div>
    {candles.length ? <svg className="price-chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Coinbase Bitcoin one-minute price chart with Kalshi benchmark target" onMouseLeave={() => setHover(null)} onMouseMove={e => {
      const rect = e.currentTarget.getBoundingClientRect();
      const point = (e.clientX - rect.left) / rect.width * w;
      setHover(Math.max(0, Math.min(candles.length - 1, Math.floor((point - 15) / step))));
    }}>
      <defs><linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#8fc6ac" stopOpacity=".2" /><stop offset="100%" stopColor="#8fc6ac" stopOpacity="0" /></linearGradient></defs>
      {Array.from({ length: 5 }, (_, i) => {
        const value = low + (high - low) * i / 4;
        return <g key={i}><line x1="0" x2={right} y1={y(value)} y2={y(value)} className="gridline" /><text x={right + 14} y={y(value) + 4}>{num(value, 0)}</text></g>;
      })}
      {candles.filter((_, i) => i % Math.max(1, Math.floor(candles.length / 6)) === 0).map(c => <text key={c.time} x={x(candles.indexOf(c))} y="298" textAnchor="middle">{time(c.time)}</text>)}
      {kind === 'line' ? <><path d={`${line} L${x(candles.length - 1)},${bottom} L${x(0)},${bottom} Z`} fill="url(#chart-fill)" /><path d={line} fill="none" stroke="#8fc6ac" strokeWidth="2" /></> :
        candles.map((c, i) => <g key={c.time} className={c.close >= c.open ? 'candle up' : 'candle down'}><line x1={x(i)} x2={x(i)} y1={y(c.high)} y2={y(c.low)} /><rect x={x(i) - step * .29} width={Math.max(1, step * .58)} y={Math.min(y(c.open), y(c.close))} height={Math.max(1.3, Math.abs(y(c.open) - y(c.close)))} /><rect className="volume-bar" x={x(i) - step * .29} y={bottom + 24 - c.volume / Math.max(...candles.map(r => r.volume), 1) * 20} width={step * .58} height={c.volume / Math.max(...candles.map(r => r.volume), 1) * 20} /></g>)}
      {target && <g><line x1="0" x2={right} y1={y(target)} y2={y(target)} stroke="#d8b574" strokeDasharray="5 5" opacity=".7" /><rect x="12" y={y(target) - 20} width="152" height="18" rx="3" fill="#29271e" /><text x="20" y={y(target) - 7} fill="#d8b574">KALSHI TARGET · {num(target, 0)}</text></g>}
      {data.coinbase.price && <g><line x1={x(candles.length - 1)} x2={right} y1={y(data.coinbase.price)} y2={y(data.coinbase.price)} stroke="#8fc6ac" strokeDasharray="3 3" /><rect x={right + 4} y={y(data.coinbase.price) - 11} width="80" height="23" rx="4" fill="#8fc6ac" /><text x={right + 44} y={y(data.coinbase.price) + 4} textAnchor="middle" fill="#111b15">{num(data.coinbase.price)}</text></g>}
      {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={top} y2={bottom + 24} stroke="#bcc5bd" strokeDasharray="3 5" opacity=".5" />}
    </svg> : <Empty title="Connecting to Coinbase">One-minute candles will appear when the exchange responds.</Empty>}
    <div className="chart-footer"><span><i className="legend-line" />Coinbase spot</span><span><i className="legend-line gold" />Kalshi target (different benchmark)</span><span className="push">Times shown in your local timezone</span></div>
  </section>;
}

function SignalPanel({ data }) {
  const { model, coinbase: c, kalshi: k } = data;
  const p = model.probability;
  const ask = k?.book.yes[0]?.[0];
  const fee10 = estimateFee(k?.fee, ask, 10);
  const cost = ask != null && fee10 != null ? ask + fee10 / 10 + ask * .005 : null;
  const gap = p != null && cost != null && data.now - k.bookAt < 12_000 ? p - cost : null;
  return <section className="panel signal-panel">
    <PanelTitle icon={FlaskConical} title="Probability lab"><Tag tone="gold">Experimental</Tag></PanelTitle>
    <div className="probability-row"><div><span className="eyebrow">ESTIMATED UP PROBABILITY</span><div className="probability">{pct(p)}<span> / 100%</span></div></div><div className="prob-icon"><Activity size={27} /></div></div>
    <div className="prob-bar"><div style={{ width: `${(p ?? .5) * 100}%` }} /></div>
    <div className="prob-labels"><span>Up {pct(p)}</span><span>Down {p == null ? '—' : pct(1 - p)}</span></div>
    <div className="signal-metrics"><div><span>5m spot momentum</span><b className={c.momentum >= 0 ? 'green-text' : 'red-text'}>{signed(c.momentum)}</b></div><div><span>15m realized vol.</span><b>{pct(model.volatility15m, 2)}</b></div><div><span>Top-10 depth imbalance</span><b>{signed(c.imbalance)}</b></div><div><span>Up gap after est. costs¹</span><b className="gold-text">{gap == null ? '—' : `${(gap * 100).toFixed(1)} pp`}</b></div></div>
    <div className="inline-note"><CircleHelp size={14} /><span>{model.source}. {p == null ? model.reason : 'Uncalibrated estimate, not a demonstrated edge. ¹10-contract top-ask estimate.'}</span></div>
  </section>;
}

function VenuePanel({ data }) {
  return <section className="panel venue-panel">
    <PanelTitle icon={Layers3} title="Venue comparison"><Tag>BTC · 15m</Tag></PanelTitle>
    <div className="venue-table"><div className="venue-head"><span>VENUE</span><span>UP ASK</span><span>DOWN ASK</span><span>AGE²</span></div>
      {[['Kalshi', data.kalshi, 'K'], ['Polymarket', data.polymarket, 'P']].map(([name, m, initial]) => <div className="venue-row" key={name}><div><span className={`venue-logo ${initial}`}>{initial}</span><span><strong>{name}</strong><small>{name === 'Kalshi' ? 'Research primary' : 'Comparison feed'}</small></span></div><b>{cents(m?.book.yes[0]?.[0])}</b><b>{cents(m?.book.no[0]?.[0])}</b><span className={data.now - m?.bookAt > 12_000 ? 'gold-text' : ''}>{age(m?.bookAt, data.now)}</span></div>)}
    </div>
    <div className="venue-details"><div><span>Kalshi settlement</span><strong>CF Benchmarks · 60s average</strong></div><div><span>Polymarket settlement</span><strong>Chainlink · {data.polymarket?.twapSeconds || '—'}s TWAP</strong></div></div>
    <div className="inline-note"><CircleHelp size={14} /><span>Different settlement benchmarks. Price differences are not risk-free arbitrage. ²Time since REST snapshot; exchange-side caching may add delay.</span></div>
  </section>;
}

function PaperTicket({ data, connected, onTrade }) {
  const [side, setSide] = useState('yes');
  const [quantity, setQuantity] = useState(10);
  const [limit, setLimit] = useState('');
  const [note, setNote] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState(null);
  const request = useRef(null);
  const k = data.kalshi;
  const ask = k?.book[side]?.[0]?.[0];
  const qty = Number(quantity);
  const lim = limit === '' ? ask : Number(limit) / 100;
  const notional = ask == null ? null : ask * qty;
  const fee = estimateFee(k?.fee, ask, qty);
  const slip = notional == null ? null : notional * .005;
  const total = fee == null ? null : notional + fee + slip;
  const halted = data.risk?.halted;
  const tooLate = !k || k.closeTime - data.now < 60_000;
  const stale = !k || !k.bookAt || data.now - k.bookAt > 12_000 || tooLate || k.status !== 'active' || !(k.target > 0);
  const entered = data.portfolio.trades.some(t => t.marketId === k?.id);
  useEffect(() => { setLimit(''); setMessage(null); request.current = null; }, [k?.id, side]);
  async function submit(e) {
    e.preventDefault();
    if (!k || pending) return;
    setPending(true); setMessage(null);
    const body = { marketId: k.id, side, quantity: qty, limitPrice: lim, note };
    const signature = JSON.stringify(body);
    if (!request.current || request.current.signature !== signature) request.current = { signature, id: crypto.randomUUID() };
    try {
      const res = await fetch('/api/paper/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, requestId: request.current.id }) });
      const result = await res.json();
      if (!res.ok) { request.current = null; throw new Error(result.error); }
      setMessage({ good: true, text: `${result.quantity} ${result.side === 'yes' ? 'UP' : 'DOWN'} contracts recorded. Total cost ${money(result.cost)}.` });
      request.current = null; onTrade();
    } catch (e) { setMessage({ good: false, text: e.message }); }
    finally { setPending(false); }
  }
  return <section className="panel ticket">
    <PanelTitle icon={Wallet} title="Paper order"><Tag tone="gold">Simulation</Tag></PanelTitle>
    <div className="ticket-contract"><span className="eyebrow">KALSHI · BITCOIN</span><h3>Higher or lower?</h3><span>{time(k?.openTime)} — {time(k?.closeTime)} <span className="subtle"> · 15 minutes</span></span></div>
    <div className="ticket-target"><span>Official target price</span><strong>{money(k?.target)}</strong></div>
    <form onSubmit={submit}>
      <div className="side-selector"><button type="button" className={side === 'yes' ? 'selected up' : ''} onClick={() => setSide('yes')}><ArrowUpRight size={17} />Up <b>{cents(k?.book.yes[0]?.[0])}</b></button><button type="button" className={side === 'no' ? 'selected down' : ''} onClick={() => setSide('no')}><ArrowDownRight size={17} />Down <b>{cents(k?.book.no[0]?.[0])}</b></button></div>
      <label className="input-label" htmlFor="quantity">Contracts <span>Whole contracts</span></label><div className="input-wrap"><input id="quantity" type="number" min="1" max="1000" step="1" value={quantity} onChange={e => { setQuantity(e.target.value); request.current = null; }} required /><span>contracts</span></div>
      <div className="quantity-presets">{[10, 25, 50, 100].map(n => <button type="button" key={n} className={qty === n ? 'active' : ''} onClick={() => { setQuantity(n); request.current = null; }}>{n}</button>)}</div>
      <label className="input-label" htmlFor="limit">Maximum price <span>Blank = current best ask</span></label><div className="input-wrap"><input id="limit" type="number" min=".1" max="99.9" step=".1" value={limit} onChange={e => setLimit(e.target.value)} placeholder={ask == null ? 'Waiting for quote' : (ask * 100).toFixed(1)} /><span>¢ / contract</span></div>
      <div className="order-breakdown"><div><span>Estimated position cost</span><b>{money(notional)}</b></div><div><span>Estimated taker fee</span><b>{money(fee)}</b></div><div><span>Adverse-execution reserve</span><b>{money(slip)}</b></div><div className="total"><span>Estimated total</span><b>{money(total)}</b></div><div><span>Payout if correct</span><b>{money(qty)}</b></div></div>
      <label className="input-label" htmlFor="note">Trade thesis <span>Optional</span></label><textarea id="note" value={note} maxLength={500} onChange={e => setNote(e.target.value)} placeholder="What are you testing on this trade?" rows={2} />
      <button className="primary-button" disabled={!connected || stale || pending || entered || halted || !Number.isInteger(qty) || qty < 1 || total == null || total > 100} type="submit">{pending ? 'Rechecking live depth…' : entered ? 'Entry recorded for this market' : halted ? 'Paper entries halted' : tooLate ? 'Entries stop 60s before close' : k && !(k.target > 0) ? 'Waiting for the target price' : stale ? 'Waiting for a fresh market' : 'Place paper order'}{!pending && !entered && !halted && <ArrowRight size={16} />}</button>
      {halted && <div role="status" className="form-message bad">{data.risk.reason}</div>}
      {message && <div role="status" className={`form-message ${message.good ? 'good' : 'bad'}`}>{message.good && <Check size={16} />}{message.text}</div>}
    </form>
    <div className="ticket-disclaimer"><ShieldCheck size={16} /><span>$10,000 simulated starting cash. $100/order. Today's realized losses plus open positions and the new order cannot exceed $100. Entries stop 60s before close, when forecasts freeze. Rechecked book, 300ms delay, depth-aware fills. Held to official settlement.</span></div>
    <div className="ticket-cash"><span>Available paper cash</span><strong>{money(data.portfolio.cash)}</strong></div>
  </section>;
}

function Microstructure({ data }) {
  const c = data.coinbase;
  const max = Math.max(...c.book.bids.map(r => r[1]), ...c.book.asks.map(r => r[1]), 1);
  const stale = !c.book.at || data.now - c.book.at > 10_000;
  return <section className="panel depth-panel">
    <PanelTitle icon={BarChart3} title="Coinbase microstructure"><Tag tone={stale ? '' : 'green'}>{stale ? 'Waiting / stale' : 'Streaming'}</Tag></PanelTitle>
    <div className="depth-grid"><div className="depth-book"><div className="depth-head"><span>BID (USD)</span><span>BTC</span><span>ASK (USD)</span><span>BTC</span></div>{Array.from({ length: 5 }, (_, i) => <div className="depth-row" key={i}>{[c.book.bids[i], c.book.asks[i]].map((r, j) => <React.Fragment key={j}><span className={j ? 'red-text' : 'green-text'} style={{ backgroundImage: r ? `linear-gradient(to left, ${j ? '#b87c7420' : '#85b99b20'} ${r[1] / max * 100}%, transparent 0)` : undefined }}>{num(r?.[0])}</span><span>{num(r?.[1], 5)}</span></React.Fragment>)}</div>)}</div><div className="flow"><span className="eyebrow">OBSERVED BUY FLOW · 60s</span><strong>{pct(c.flow)}</strong><div className="flow-bar"><div style={{ width: `${(c.flow ?? .5) * 100}%` }} /></div><p>{num(c.tradesObserved)} batched ticker observations. An indicative sample, not a complete trade tape.</p></div></div>
  </section>;
}

function Journal({ data }) {
  const p = data.portfolio;
  const [filter, setFilter] = useState('all');
  const [expanded, setExpanded] = useState(null);
  const rows = p.trades.filter(t => filter === 'all' || t.status === filter);
  return <><div className="page-intro"><div><span className="eyebrow">MEASURE BEFORE YOU SCALE</span><h1>Paper journal<span className="title-dot">.</span></h1><p>Every decision, cost, and official outcome in one place.</p></div><a className="secondary-button" href={exportLink('trades')} download><Download size={16} />Export trades</a></div>
    <div className="stats-grid"><Metric label="AVAILABLE CASH" value={money(p.cash)} detail="Starting balance $10,000" icon={Wallet} /><Metric label="REALIZED P&L" value={money(p.realizedPnl)} detail={`${p.settled} settled trades · net of costs`} icon={Activity} /><Metric label="OPEN COST BASIS" value={money(p.committed)} detail={`${p.open} positions awaiting settlement`} icon={Layers3} /><Metric label="PROFITABLE TRADE RATE" value={pct(p.winRate)} detail={`Total simulated fees ${money(p.fees)}`} icon={Target} /></div>
    <section className="panel"><PanelTitle icon={BookOpen} title="Trade ledger"><div className="segmented small">{['all', 'open', 'settled'].map(f => <button key={f} className={f === filter ? 'active' : ''} onClick={() => setFilter(f)}>{f}</button>)}</div></PanelTitle>
      {!rows.length ? <Empty icon={BookOpen} title="A clean slate">Place a paper order from the overview. Results appear only after Kalshi finalizes the market.</Empty> : <div className="table-scroll"><table><thead><tr><th>CONTRACT / TIME</th><th>SIDE</th><th>QTY</th><th>FILL PRICE</th><th>ALL-IN COST</th><th>STATUS</th><th>NET P&L</th><th /></tr></thead><tbody>{rows.map(t => <React.Fragment key={t.id}><tr onClick={() => setExpanded(expanded === t.id ? null : t.id)} className="trade-row"><td><strong>BTC · 15m</strong><small>{new Date(t.createdAt).toLocaleString()}</small></td><td><Tag tone={t.side === 'yes' ? 'green' : 'red'}>{t.side === 'yes' ? 'UP' : 'DOWN'}</Tag></td><td>{t.quantity}</td><td>{cents(t.fill.averagePrice)}</td><td>{money(t.cost)}</td><td>{t.status === 'settled' ? 'Settled' : t.status === 'void' ? 'Voided · refunded' : data.now > t.closeTime ? 'Awaiting official result' : 'Open'}</td><td className={t.pnl == null ? '' : t.pnl >= 0 ? 'green-text' : 'red-text'}>{money(t.pnl)}</td><td><button aria-label="Expand trade details" className="icon-button"><ChevronDown size={16} /></button></td></tr>{expanded === t.id && <tr><td colSpan="8"><div className="trade-detail"><b>{t.marketId}</b><p>{t.note || 'No thesis recorded.'}</p><p>Fees {money(t.fill.fee)} · Execution reserve {money(t.fill.slippage)} · Forecast at entry {pct(t.model.probability)} ({t.model.source})</p><p>{t.simulation}</p></div></td></tr>}</React.Fragment>)}</tbody></table></div>}
    </section></>;
}

const sources = [
  ['Coinbase Exchange feed', 'Ticker, heartbeat, and public 50ms level-2 batches.', 'https://docs.cdp.coinbase.com/exchange/websocket-feed/channels'],
  ['Kalshi crypto settlement', 'The last-minute average is not the last spot trade.', 'https://help.kalshi.com/en/articles/13823838-crypto-markets'],
  ['Kalshi order-book semantics', 'YES asks are the complement of NO bids.', 'https://docs.kalshi.com/api-reference/market/get-market-orderbook'],
  ['Kalshi BRTI reference stream', 'Authenticated benchmark ticks and final-minute averages.', 'https://docs.kalshi.com/websockets/cfbenchmarks-value'],
  ['Polymarket fee schedule', 'Crypto taker fees and per-market fee metadata.', 'https://docs.polymarket.com/trading/fees'],
  ['Polymarket market configuration', 'Outcome IDs, versioning, fees, and contract metadata.', 'https://docs.polymarket.com/market-data/market-details'],
];
function Research({ data }) {
  const m = data.metrics;
  return <><div className="page-intro"><div><span className="eyebrow">HYPOTHESES, NOT HYPE</span><h1>The research notebook<span className="title-dot">.</span></h1><p>A measurable path from a plausible signal to a demonstrated edge.</p></div><a className="secondary-button" href={exportLink('predictions')} download><Download size={16} />Export forecasts</a></div>
    <div className="stats-grid"><Metric label="FORWARD-SCORED WINDOWS" value={String(m.count)} detail={`${m.pending} forecasts awaiting official outcome`} icon={Clock3} /><Metric label="MODEL BRIER SCORE" value={num(m.brier, 4)} detail="Lower is better · 0.25 = constant 50%" icon={FlaskConical} /><Metric label="MARKET BRIER SCORE" value={num(m.marketBrier, 4)} detail="Same-time Kalshi midpoint baseline" icon={Layers3} /><Metric label="DIRECTION ACCURACY" value={pct(m.accuracy)} detail="One observation per 15-minute market" icon={Target} /></div>
    <div className="research-grid"><section className="panel"><PanelTitle icon={FlaskConical} title="What the model actually knows"><Tag tone="gold">v1 baseline</Tag></PanelTitle><div className="prose"><h3>Price-to-target + time + volatility.</h3><p>A zero-drift diffusion baseline uses up to 120 completed one-minute Coinbase returns. The forecast estimates the chance that the closing benchmark average exceeds Kalshi’s published target.</p><div className="formula">P(up) ≈ Φ( ln(price / target) / (σ × √((T − 40) / 60)) )</div><p>The variance adjustment approximates a final 60-second average. Coinbase is a proxy for BRTI unless the optional reference feed is connected. Even then, Coinbase volatility is a proxy. Jumps, changing volatility, benchmark basis, and rounding are not modeled.</p><p>Forecasts pause in the final minute. Momentum, depth, and flow are observations, not fitted probability boosts.</p><h3>Prospective validation, without backfilled wins.</h3><p>One forecast is frozen around five minutes before each close (±5 seconds), then scored only after the official result is finalized. The app must be running at that point. The same-time midpoint is the comparison baseline. No historical performance is fabricated.</p></div></section>
      <section className="panel"><PanelTitle icon={Target} title="Calibration"><Tag>{m.count} outcomes</Tag></PanelTitle><div className="calibration">{m.bins.map(b => <div className="calibration-row" key={b.label}><span>{b.label}</span><div className="calibration-track">{b.observed != null && <div style={{ width: `${b.observed * 100}%` }} />}</div><b>{pct(b.observed, 0)}</b><small>n={b.count}</small></div>)}<p className="subtle">Rows group predicted probabilities; bars show the actual fraction of UP outcomes. Empty bins mean no evidence yet.</p></div><div className="research-callout"><span className="eyebrow">EVIDENCE STATUS</span><h3>Edge not established</h3><p>Evaluate calibration, cost-adjusted returns, and uncertainty across many independent windows and market regimes before changing the model.</p></div></section></div>
    <section className="panel"><PanelTitle icon={BookOpen} title="Trader playbooks to test"><Tag>Research hypotheses</Tag></PanelTitle><div className="playbooks">{[
      ['01', 'The speed trader', 'Tests whether spot reprices before a contract does.', 'Measure source time, receive time, and actionable quote age. REST response time alone does not prove a lead.'],
      ['02', 'The liquidity provider', 'Earns spread by resting orders instead of crossing it.', 'Adverse selection and queue position can erase maker savings. This simulator models taker fills only.'],
      ['03', 'The momentum trader', 'Looks for continuation in price and aggressive flow.', 'Late entry and mean reversion can overwhelm a small signal. Compare to the zero-drift baseline out of sample.'],
      ['04', 'The settlement specialist', 'Studies the exact benchmark and averaging window.', 'A Coinbase spike is not a benchmark payout. Partial-window math requires a complete authoritative reference feed.'],
    ].map(([n, title, a, b]) => <article key={n}><span className="playbook-number">{n}</span><h3>{title}</h3><p>{a}</p><p className="subtle">{b}</p></article>)}</div></section>
    <section className="panel"><PanelTitle icon={BookOpen} title="Source library"><Tag>Official documentation</Tag></PanelTitle><div className="source-grid">{sources.map(([title, description, url]) => <a key={url} href={url} target="_blank" rel="noreferrer"><span><strong>{title}</strong><small>{description}</small></span><ExternalLink size={16} /></a>)}</div></section>
  </>;
}

function Connections({ data }) {
  const [riskBusy, setRiskBusy] = useState(false);
  const [riskMessage, setRiskMessage] = useState(null);
  const risk = data.risk || { halted: false, reason: null, killSwitch: { engaged: false }, realizedToday: 0, dailyLossRemaining: 0, dailyLossLimit: 0, maxContractsPerWindow: 0 };
  async function toggleKill() {
    setRiskBusy(true);
    setRiskMessage(null);
    try {
      const res = await fetch('/api/risk/kill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engaged: !risk.killSwitch.engaged, reason: 'Manual desk halt' }),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error);
      setRiskMessage({ good: true, text: result.killSwitch.engaged ? 'Kill switch engaged. New paper entries are blocked.' : 'Kill switch released. Paper entries are allowed again.' });
    } catch (e) { setRiskMessage({ good: false, text: e.message }); }
    finally { setRiskBusy(false); }
  }
  return <><div className="page-intro"><div><span className="eyebrow">KNOW WHAT YOU ARE SEEING</span><h1>Data & connections<span className="title-dot">.</span></h1><p>Transport health, source provenance, and measured delays.</p></div><a className="secondary-button" href={exportLink('observations')} download><Download size={16} />Export observations</a></div>
    <div className="connections-grid">{Object.entries(data.feeds).map(([key, f]) => <section className="panel connection-card" key={key}><PanelTitle icon={key === 'benchmark' ? ShieldCheck : Radio} title={{ coinbase: 'Coinbase Exchange', kalshi: 'Kalshi', cde: 'Coinbase Derivatives', polymarket: 'Polymarket', benchmark: 'CF Benchmarks · BRTI' }[key]}><Tag tone={f.state === 'connected' ? 'green' : 'gold'}>{f.state}</Tag></PanelTitle><p>{f.transport}</p><div className="signal-metrics"><div><span>Last received / fetched</span><b>{age(f.lastAt, data.now)}</b></div><div><span>HTTP round-trip time</span><b>{f.rtt == null ? '—' : `${f.rtt} ms`}</b></div><div><span>Reported source-time lag</span><b>{f.lag == null ? '—' : `${f.lag} ms`}</b></div></div>{f.error && <p className="form-message bad">{f.error}</p>}{key === 'benchmark' && <div className="inline-note"><CircleHelp size={15} /><span>Optional server configuration: <code>KALSHI_API_KEY_ID</code> and <code>KALSHI_PRIVATE_KEY_PATH</code>. Use a market-data-only key. No credentials are sent to the browser.</span></div>}</section>)}</div>
    <section className="panel" style={{ marginTop: 0 }}><PanelTitle icon={ShieldCheck} title="Risk controls"><Tag tone={risk.halted ? 'red' : 'green'}>{risk.halted ? 'Halted' : 'Armed'}</Tag></PanelTitle>
      <div className="signal-metrics"><div><span>Kill switch</span><b>{risk.killSwitch.engaged ? 'Engaged' : 'Off'}</b></div><div><span>Realized today · UTC</span><b className={risk.realizedToday < 0 ? 'red-text' : risk.realizedToday > 0 ? 'green-text' : ''}>{money(risk.realizedToday)}</b></div><div><span>Realized loss budget left</span><b>{money(risk.dailyLossRemaining)}</b></div><div><span>Open premium at risk</span><b>{money(risk.openAtRisk ?? 0)}</b></div><div><span>Max contracts per window</span><b>{risk.maxContractsPerWindow}</b></div></div>
      <div className="inline-note"><CircleHelp size={15} /><span>State persists in SQLite. The loss budget counts <b>settled</b> paper P&amp;L since 00:00 UTC; profits do not raise the hard cap, so open premium at risk is shown separately. Feed halts are temporary and clear when the primary venue, reference price, and settlement checks recover. Existing open positions still settle normally.</span></div>
      <div style={{ padding: '0 20px 20px' }}><button className={risk.killSwitch.engaged ? 'secondary-button' : 'primary-button'} style={{ margin: 0, width: '100%' }} onClick={toggleKill} disabled={riskBusy}>{riskBusy ? 'Updating…' : risk.killSwitch.engaged ? 'Resume paper entries' : 'Halt paper entries'}</button>{riskMessage && <div role="status" className={`form-message ${riskMessage.good ? 'good' : 'bad'}`} style={{ marginTop: 12 }}>{riskMessage.text}</div>}</div>
    </section>
    <section className="panel"><PanelTitle icon={Signal} title="Latency is a measurement, not a promise" /><div className="prose"><p>Coinbase uses a persistent WebSocket; prediction-market books are fetched every five seconds after the previous request completes. The order simulator introduces 300ms, then requests a new book. REST responses may be cached upstream; snapshot age includes an HTTP Age header when supplied.</p><p>Source-time lag includes network transport, batching, and local clock error. It is not one-way network latency. Synchronize the host clock before conducting lead/lag experiments.</p><p>Observations are retained locally for seven days. Trades and frozen forecasts persist in SQLite across restarts. The current version collects evidence; it does not claim a measured speed advantage.</p></div></section>
    <section className="panel"><PanelTitle icon={BookOpen} title="Current contract rules" /><div className="rules-grid">{[data.kalshi, data.polymarket].map((m, i) => <div key={i}><h3>{i ? 'Polymarket' : 'Kalshi'}</h3><pre>{m?.rules || 'Waiting for market metadata.'}</pre>{m && <a className="text-link" href={m.url} target="_blank" rel="noreferrer">Open official market <ExternalLink size={13} /></a>}</div>)}</div></section>
  </>;
}

function Metric({ label, value, detail, icon: Icon, tone }) {
  return <div className="metric"><div><span className="eyebrow">{label}</span><Icon size={16} /></div><strong className={tone ? `${tone}-text` : ''}>{value}</strong><p>{detail}</p></div>;
}

function App() {
  const { data, connected, error } = useDesk();
  const [tab, setTab] = useState('Overview');
  const [toast, setToast] = useState(false);
  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(false), 5000); return () => clearTimeout(t); } }, [toast]);
  const now = data?.now || Date.now();
  const remaining = data?.kalshi ? Math.max(0, Math.floor((data.kalshi.closeTime - now) / 1000)) : null;
  const countdown = remaining == null ? '—:—' : `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
  return <div className="app-shell">
    <header className="app-header"><a href="/" className="brand" aria-label="Quarter Signal home"><span className="brand-mark"><BarChart3 size={23} strokeWidth={2.2} /></span><span>quarter<span className="brand-light">signal</span><span className="brand-period">.</span></span></a><span className="header-divider" /><span className="desk-label">THE 15-MINUTE RESEARCH DESK</span><div className="header-right"><span className="paper-indicator"><span />PAPER MODE</span><span className="header-time">{new Date(now).toLocaleTimeString('en-GB', { timeZone: 'UTC' })}<small>UTC</small></span><div className="avatar">QS</div></div></header>
    <nav className="main-nav" aria-label="Main navigation"><div>{[[Activity, 'Overview'], [FlaskConical, 'Research'], [BookOpen, 'Paper journal'], [Radio, 'Data & connections']].map(([Icon, label]) => <button key={label} className={tab === label ? 'active' : ''} onClick={() => setTab(label)}><Icon size={16} />{label}{label === 'Paper journal' && data?.portfolio.open > 0 && <span className="nav-count">{data.portfolio.open}</span>}</button>)}</div><span className="connection-status"><i className={`status-dot ${connected ? '' : 'muted'}`} />{connected ? 'Research server connected' : 'Connecting…'}</span></nav>
    <main>{error && <div role="status" className="connection-banner"><Wifi size={16} />{error} {data && 'Displayed values may be stale; paper orders are paused.'}</div>}
      {data?.settlementError && <div role="status" className="connection-banner"><CircleHelp size={16} />Settlement check failed: {data.settlementError}. Open positions stay pending until Kalshi publishes a finalized result.</div>}
      {data?.risk?.halted && <div role="status" className="connection-banner"><ShieldCheck size={16} />Paper entries halted: {data.risk.reason}</div>}
      {!data ? <div className="loading-state"><div className="loading-mark"><Activity size={32} /></div><h1>Connecting the research desk</h1><p>Loading Coinbase, Kalshi, and Polymarket feeds…</p><small>Start the backend with <code>npm run dev</code> if this screen persists.</small></div> : tab === 'Overview' ? <>
        <div className="page-intro"><div><div className="breadcrumb">Markets <ChevronRight size={12} /> Crypto <ChevronRight size={12} /><span>Bitcoin</span></div><h1>Small windows. <span className="muted-heading">Clearer decisions.</span></h1><p>Live market context for the next fifteen minutes.</p></div><div className="window-card"><div className="window-icon"><Clock3 size={20} /></div><div><span className="eyebrow">CURRENT WINDOW CLOSES IN</span><strong>{countdown}<span>{time(data.kalshi?.closeTime)} local</span></strong></div></div></div>
        <div className="stats-grid"><Metric label="BITCOIN · COINBASE" value={money(data.coinbase.price)} detail={`${signed(data.coinbase.momentum)} over ~5m · source age ${age(data.coinbase.priceAt, now)}`} icon={Bitcoin} /><Metric label="KALSHI TARGET" value={money(data.kalshi?.target)} detail="Official opening BRTI average" icon={Target} /><Metric label="SPOT − TARGET" value={data.coinbase.price && data.kalshi?.target ? `${data.coinbase.price >= data.kalshi.target ? '+' : '−'}${money(Math.abs(data.coinbase.price - data.kalshi.target))}` : '—'} detail="Cross-benchmark difference, not a payout" icon={Activity} tone={data.coinbase.price >= data.kalshi?.target ? 'green' : 'red'} /><Metric label="PAPER REALIZED P&L" value={money(data.portfolio.realizedPnl)} detail={`${data.portfolio.settled} settled · ${data.portfolio.open} open · after costs`} icon={Wallet} /></div>
        <div className="workspace"><div className="analysis-column"><PriceChart data={data} /><div className="analysis-grid"><SignalPanel data={data} /><VenuePanel data={data} /></div><Microstructure data={data} /></div><aside><PaperTicket data={data} connected={connected} onTrade={() => setToast(true)} /><div className="desk-note"><span className="eyebrow"><BookOpen size={13} /> DESK NOTE</span><p>“The first edge is knowing exactly what settles your contract.”</p><button className="text-link" onClick={() => setTab('Research')}>Explore the research <ArrowRight size={14} /></button></div></aside></div>
      </> : tab === 'Research' ? <Research data={data} /> : tab === 'Paper journal' ? <Journal data={data} /> : <Connections data={data} />}
    </main>
    <footer><span><span className="footer-mark">QS.</span>Built for evidence. Designed for discipline.</span><span>Experimental forecasts <span className="footer-dot">·</span> Simulated execution <span className="footer-dot">·</span> Local-first research</span></footer>
    {toast && <div className="toast"><Check size={18} /><span>Paper entry added to your journal.</span><button onClick={() => { setTab('Paper journal'); setToast(false); }}>View</button><button className="icon-button" aria-label="Dismiss notification" onClick={() => setToast(false)}><X size={15} /></button></div>}
  </div>;
}

createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>);
