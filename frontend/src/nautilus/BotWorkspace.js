import React, { useEffect, useMemo, useRef, useState } from 'react';
import { deriveContractClock } from './contractClock.mjs';
import { readRoomLayout, saveRoomLayout, currentPaperEntrySignal, shouldRevealNewEntry } from './roomLayout.mjs';
import './nautilus.css';
import MoveTracker from './MoveTracker';
import RoomChatImage from './RoomChatImage';
import { prepareRoomAttachment, pastedRoomImage } from './roomChatImages.mjs';
import { trackerPlacement } from './moveTrackerModel.mjs';
import { FLEET_ASSETS } from './roomPolling.mjs';
import { configureLookingGlassDisplay } from './lookingGlassDisplay.mjs';

const ASSETS = {
  BTC: { name: 'Bitcoin', mark: '₿', color: '#f2ae54' },
  BTC15M: { name: 'Bitcoin · 15m', mark: '₿', color: '#f2ae54' },
  ETH: { name: 'Ethereum', mark: 'Ξ', color: '#a99cff' },
  SOL: { name: 'Solana', mark: '◎', color: '#79e6c6' },
  XRP: { name: 'XRP', mark: '×', color: '#80bcf1' },
  DOGE: { name: 'Dogecoin', mark: 'Ð', color: '#e7ce78' },
};
const valid = value => typeof value === 'number' && Number.isFinite(value);
const currency = (value, decimals = 2) => valid(value)
  ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value)
  : '—';
const signedCash = value => valid(value) ? `${value > 0 ? '+' : value < 0 ? '−' : ''}${currency(Math.abs(value))}` : '—';
const percent = value => valid(value) ? `${value > 0 ? '+' : ''}${value.toFixed(1)}%` : '—';
const cents = value => valid(value) ? `${(value * 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}¢` : '—';
const price = value => currency(value, valid(value) && value < 10 ? 4 : 2);
const timestamp = value => typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : Date.parse(value);
const clock = value => {
  const ms = timestamp(value);
  return Number.isFinite(ms) ? new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' }) : '—';
};

function Icon({ name, size = 18, ...props }) {
  const icons = {
    expand: <><path d="M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5" /></>,
    collapse: <><path d="M3 8h5V3M21 8h-5V3M16 21v-5h5M8 21v-5H3" /></>,
    monitor: <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></>,
    menu: <><path d="M4 6h16M4 12h16M4 18h16" /></>,
    reset: <><path d="M3 10a9 9 0 1 1 2.6 8.4M3 4v6h6" /></>,
    send: <><path d="m21 3-7 18-4-7-7-4L21 3ZM10 14l5-5" /></>,
    arrow: <><path d="M5 12h14m-6-6 6 6-6 6" /></>,
    target: <><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2" /><path d="M12 2v3m10 7h-3M12 22v-3M2 12h3" /></>,
    chat: <><path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-2 2V11.5a9.5 9.5 0 0 1 19 0Z" /><path d="M7 11h10M7 15h6" /></>,
    pulse: <><path d="M2 12h4l3-7 5 14 3-7h5" /></>,
    chevron: <path d="m6 9 6 6 6-6" />,
    book: <><path d="M3 4h6a4 4 0 0 1 3 2 4 4 0 0 1 3-2h6v16h-6a4 4 0 0 0-3 2 4 4 0 0 0-3-2H3V4Z" /><path d="M12 6v16" /></>,
    close: <path d="m6 6 12 12M6 18 18 6" />,
    shield: <><path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z" /><path d="m8 12 3 3 5-6" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>{icons[name] || icons.pulse}</svg>;
}

function FeedBadge({ mode, updatedAt, status }) {
  const labels = { live: 'Live feed', connected: 'PAPER feed connected', observing: 'PAPER observing', replay: 'Recorded PAPER run', demo: 'Preview · sample data', offline: 'Bot feed offline', stale: 'Bot feed delayed', helper: 'Live chart helper', 'helper-stale': 'Chart helper delayed' };
  return <span className={`nw-feed-badge nw-feed-${mode || 'offline'}`} title={updatedAt ? `Source updated ${clock(updatedAt)}` : 'Waiting for a source update'}><span className="nw-status-dot" />{labels[mode] || status || 'Feed offline'}</span>;
}

function QuoteInstrument({ side, quotes, status, observedAt }) {
  // Retained values are read-only observations, never practice execution marks.
  const quote = quotes?.[side.toLowerCase()] || {};
  const ask = cents(quote.ask), bid = cents(quote.bid);
  const retained = status === 'delayed' || status === 'offline';
  const note = retained ? `Last verified quote${valid(observedAt) ? ` at ${clock(observedAt)} ET` : ''}. ${status === 'offline' ? 'Feed offline.' : 'Waiting for a current quote.'} Practice waits for a fresh quote.` : status === 'recorded' ? 'Recorded contract quotes.' : status === 'unavailable' ? 'Waiting for verified contract quotes.' : 'Current contract quotes.';
  return <div className={`nw-quote-instrument nw-quote-instrument-${side.toLowerCase()} ${retained ? 'nw-quote-retained' : ''}`} role="group" aria-label={`${side} ${retained ? 'last verified' : 'contract'} quotes`} title={note}>
    <span className="nw-quote-side">{side}</span>
    <dl><div><dt>Last ask</dt><dd className={ask.length > 4 ? 'nw-quote-value-long' : undefined}>{ask}</dd></div><div><dt>Last bid</dt><dd className={bid.length > 4 ? 'nw-quote-value-long' : undefined}>{bid}</dd></div></dl>
  </div>;
}

function NautilusCanvas({ native, span, television, asset, mode, onSelectTrade, onLookingGlassInfo, chartRef, compactChart = false }) {
  const contractSeconds = asset === 'BTC' ? 3600 : 900;
  const canvasRef = useRef(null);
  const tooltipRef = useRef(null);
  const latestData = useRef(native);
  const selectRef = useRef(onSelectTrade);
  const lookingGlassInfoRef = useRef(onLookingGlassInfo);
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState('');
  const [placement, setPlacement] = useState(null);
  const [sonar, setSonar] = useState({ entry: null, contact: null, exit: null });
  const entryTradeRef = useRef(null);
  const sonarMemory = useRef({ initialized: false, closed: new Set(), orbitAt: null, contact: null, exit: null });
  const latestModeRef = useRef(mode);
  latestModeRef.current = mode;
  const updateSonar = chart => {
    const packet = chart.data || {};
    const memory = sonarMemory.current;
    const idOf = t => [t?.ticker, t?.position_id ?? t?.trade_id ?? t?.key, t?.entry_ts, t?.side].join('|');
    const closed = (packet.trades || []).filter(t => Number.isFinite(t.exit_ts) && t.closed === true);
    const closedKeys = new Set(closed.map(t => idOf(t) + ':' + t.exit_ts));
    if (memory.initialized && latestModeRef.current === 'live') {
      const latest = closed.filter(t => !memory.closed.has(idOf(t) + ':' + t.exit_ts))
        .sort((a,b) => b.exit_ts - a.exit_ts)[0];
      const observed = latest?.exit_btc;
      if (latest && observed?.available === true && Number.isFinite(observed.price)) {
        memory.exit = { time: latest.exit_ts, price: observed.price, until: Date.now() + 2500 };
        window.setTimeout(() => {
          if (sonarMemory.current.exit?.time === latest.exit_ts) {
            sonarMemory.current.exit = null;
            setSonar(old => ({ ...old, exit: null }));
          }
        }, 2600);
      }
    }
    memory.closed = closedKeys;
    memory.initialized = true;
    // Detection contacts come ONLY from completed source EMA observations.
    const ema = (packet.emas || []).filter(e => Number.isFinite(e.time) &&
      Number.isFinite(e.e9) && Number.isFinite(e.e30) && e.basis !== 'FORMING_ESTIMATE');
    if (ema.length >= 4 && latestModeRef.current === 'live') {
      const current = ema.at(-1), prior = ema.at(-4);
      const now = Number(packet.market?.time);
      const gap = current.e9-current.e30, previous = prior.e9-prior.e30;
      const newCross = gap*previous < 0;
      const expand = Math.abs(gap) > Math.abs(previous)*1.28 &&
        (current.e9-prior.e9)*gap>0 && Math.abs(gap-previous)>1e-6;
      if ((newCross || expand) && current.time !== memory.orbitAt &&
          Number.isFinite(now) && Math.abs(now-current.time)<180) {
        memory.orbitAt = current.time;
        memory.contact = { time: current.time, price: current.e9, until: Date.now()+2300 };
        window.setTimeout(() => {
          if (sonarMemory.current.contact?.time === current.time) {
            sonarMemory.current.contact = null;
            setSonar(old => ({ ...old, contact: null }));
          }
        }, 2400);
      }
    }
    const coord = (x,y, label,side='YES') =>
      Number.isFinite(x) && Number.isFinite(y) &&
      x>=chart.left+5 && x<=chart.historyPlotRight-8 &&
      y>=chart.top+9 && y<=chart.mainBottom-5
        ? { left: x, top: y, label, side } : null;
    const open = (packet.positions || []).find(p => p.ticker===packet.market?.ticker &&
      p.state !== 'AWAIT_OFFICIAL_SETTLEMENT' && p.closed !== true);
    const selected = chart.selected && [...(packet.trades || []), ...(packet.positions || [])]
      .find(trade => idOf(trade) === idOf(chart.selected));
    const candidate = selected || (open &&
      ((packet.trades || []).find(t => idOf(t) === idOf(open)) || open));
    // Entry details live outside the canvas and remain available while panning.
    // Marker geometry still comes exclusively from the native event renderer.
    entryTradeRef.current = candidate || null;
    const observation = candidate && chart.entryBtcView(candidate);
    const entry = candidate && ['YES', 'NO'].includes(candidate.side) &&
      Number.isFinite(candidate.entry_ts) && Number.isFinite(candidate.entry_ask) ? {
        key: idOf(candidate), runKey: chart.runKey(), side: candidate.side, time: candidate.entry_ts,
        price: candidate.entry_ask, selected: Boolean(selected),
        exit: candidate.closed === true && Number.isFinite(candidate.exit_ts)
          ? candidate.exit_bid : null,
        note: !observation ? 'Candle placement' : observation.source_conflict ? 'Source review' : null,
      } : null;
    const point = v => v && Number.isFinite(chart.range?.low) && Number.isFinite(chart.range?.high)
      ? coord(chart.x(v.time),chart.y(v.price),'OBSERVED','CONTACT') : null;
    const contact = point(memory.contact), exit = point(memory.exit);
    const next = { entry, contact, exit };
    setSonar(old => JSON.stringify(old) === JSON.stringify(next) ? old : next);
  };
  latestData.current = native;
  selectRef.current = onSelectTrade;
  lookingGlassInfoRef.current = onLookingGlassInfo;

  useEffect(() => {
    let disposed = false;
    const mount = () => {
      if (disposed || chartRef.current || !window.NautilusChart || !canvasRef.current || !tooltipRef.current) return;
      try {
        const chart = new window.NautilusChart(canvasRef.current, tooltipRef.current, trade => {
          if (selectRef.current) selectRef.current(trade);
          else chartRef.current?.inspect(trade);
        });
        chart.focusVisual = true;
        chart.showTradeLabels = false;
        chart.fontScale = compactChart ? 0.78 : window.innerWidth <= 540 ? 0.88 : 1.1;
        configureLookingGlassDisplay(chart, asset);
        chart.showLookingGlassInfo = false;
        chart.onLookingGlassInfo = lines => { if (!disposed) lookingGlassInfoRef.current?.(lines); };
        chart.onViewport = () => { if (!disposed) { updateSonar(chart); const next = trackerPlacement(chart); setPlacement(old => JSON.stringify(old) === JSON.stringify(next) ? old : next); } };
        chart.setSpan(span * contractSeconds, { persist: false });
        chartRef.current = chart;
        if (latestData.current) chart.setData(latestData.current);
        setReady(true);
      } catch (error) {
        setFailure('The chart could not load. The rest of the room is available.');
      }
    };
    mount();
    window.addEventListener('nautilus:ready', mount);
    return () => {
      disposed = true;
      window.removeEventListener('nautilus:ready', mount);
      const chart = chartRef.current;
      if (chart?.destroy) chart.destroy();
      else if (chart) {
        chart.resizeObserver?.disconnect();
        window.cancelAnimationFrame(chart.raf);
        window.clearTimeout(chart.pulseTimer);
        chart.requestDraw = () => {};
      }
      chartRef.current = null;
    };
    // The native chart persists while asset data changes, preserving zoom and avoiding duplicate listeners.
  }, []);

  useEffect(() => {
    if (chartRef.current) {
      try { configureLookingGlassDisplay(chartRef.current, asset); chartRef.current.setData(native || { run: { run_id: `offline-${asset}` }, candles: [], emas: [], trades: [], quotes: [], market: {} }); updateSonar(chartRef.current); setFailure(''); }
      catch (error) { setFailure('This chart snapshot is incomplete. Waiting for the next update.'); }
    }
  }, [native, asset, chartRef, ready, mode]);

  useEffect(() => {
    if (!ready || asset === 'BTC') return;
    // Age labels must advance even when the same packet remains on screen.
    const timer = window.setInterval(() => {
      if (!document.hidden) chartRef.current?.requestDraw();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [asset, chartRef, ready]);

  useEffect(() => {
    if (chartRef.current) {
      chartRef.current.setSpan(span * contractSeconds, { persist: false });
      chartRef.current.toLive();
    }
  }, [span, chartRef, ready, contractSeconds]);

  useEffect(() => {
    const updateFont = () => {
      if (!chartRef.current) return;
      chartRef.current.fontScale = compactChart ? 0.78 : window.innerWidth <= 540 ? 0.88 : television ? 1.4 : 1.1;
      chartRef.current.requestDraw();
    };
    updateFont();
    window.addEventListener('resize', updateFont);
    return () => window.removeEventListener('resize', updateFont);
  }, [television, chartRef, ready, compactChart]);

  const hasData = Array.isArray(native?.candles) && native.candles.length > 0;
  return <>
    {!compactChart && ready && hasData && !failure && sonar.entry?.runKey &&
      sonar.entry.runKey === (native?.run?.run_id ?? native?.run?.name) &&
      <div className="nw-entry-strip" role="group" aria-label="Bot trade on chart">
      <span className="nw-entry-context">{sonar.entry.selected ? 'Selected trade' : 'PAPER entry'}</span>
      <strong className={`nw-entry-side nw-entry-side-${sonar.entry.side.toLowerCase()}`}>{sonar.entry.side}</strong>
      <span className="nw-entry-value">{cents(sonar.entry.price)} <small>entry</small></span>
      <time>{clock(sonar.entry.time)} ET</time>
      {valid(sonar.entry.exit) && <span className="nw-entry-value"><small>Exit</small> {cents(sonar.entry.exit)}</span>}
      {sonar.entry.note && <span className="nw-entry-note">{sonar.entry.note}</span>}
      <button type="button" className="nw-entry-inspect"
        onClick={() => {
          if (!entryTradeRef.current) return;
          if (selectRef.current) selectRef.current(entryTradeRef.current);
          else chartRef.current?.inspect(entryTradeRef.current);
        }}
        aria-label={`Inspect ${sonar.entry.side} entry at ${cents(sonar.entry.price)}, ${clock(sonar.entry.time)} Eastern`}>
        <Icon name="target" size={13} />Inspect
      </button>
    </div>}
    <div className="nw-chart-host">
    <canvas className="nw-native-canvas" ref={canvasRef} tabIndex={0} aria-label={`${asset} Nautilus chart. Arrow keys pan, plus and minus zoom, Home follows the latest data.`} />
    <div className="nw-chart-tooltip hidden" ref={tooltipRef} role="status" />
    {!compactChart && asset !== 'BTC' && ready && hasData && !failure && <MoveTracker key={asset} native={native} mode={mode} placement={placement} />}
    {sonar.contact && <div className="nw-sonar-pin nw-sonar-contact"
      style={{ left: sonar.contact.left, top: sonar.contact.top }} aria-hidden="true"><i /></div>}
    {sonar.exit && <div className="nw-sonar-pin nw-sonar-exit"
      style={{ left: sonar.exit.left, top: sonar.exit.top }} aria-hidden="true"><i /></div>}
    {(!ready || !hasData || failure) && <div className="nw-chart-empty"><div className="nw-empty-orbit"><Icon name="pulse" size={30} /></div><strong>{failure || (!ready ? 'Preparing Nautilus' : 'Waiting for market data')}</strong><span>{!failure && (hasData ? 'Opening the recorded chart' : 'The chart will appear when market observations are available.')}</span></div>}
    </div>
  </>;
}

function BTC1HPlan({ snapshot }) {
  const native = snapshot?.native || {};
  const plan = native.hourly_plan || {};
  const observation = plan.ladder_observation || {};
  const rows = Array.isArray(observation.rows) ? observation.rows : [];
  const selected = plan.selected || {};
  const held = snapshot?.position || null;
  const strike = held ? native?.market?.target : (selected.strike ?? native?.market?.target);
  const activeSide = held?.side || selected.side || plan.side;
  const freshBid = snapshot?.mode === 'live' && activeSide
    ? snapshot?.quotes?.[String(activeSide).toLowerCase()]?.bid : null;
  const selectedTicker = held?.contractId || native?.market?.ticker || selected.ticker;
  return <section className="nw-panel nw-hourly-plan" aria-label="BTC hourly strike ladder and collection">
    <div className="nw-panel-heading"><h3>BTC 1H · Strike ladder</h3><span className="nw-mini-label">LISTED ASKS · NOT FILLS</span></div>
    <div className="nw-hourly-terrain">
      <strong>{plan.status || 'Awaiting hourly EMA30 terrain'}</strong>
      <span>Release {plan.release_stage || 'WAIT'}{plan.release_side ? ` · ${plan.release_side}` : ''}</span>
    </div>
    <div className="nw-hourly-ladder-head"><span>Strike</span><span>YES ask</span><span>NO ask</span></div>
    {rows.length ? <div className="nw-hourly-ladder-rows">
      {rows.map(row => <div key={row.ticker} className={row.selected || row.ticker === selectedTicker ? 'nw-hourly-selected' : ''}>
        <span>{price(row.strike)}</span><span>{cents(row.yes_listed_ask)}</span><span>{cents(row.no_listed_ask)}</span>
      </div>)}
    </div> : <p className="nw-hourly-unavailable">{observation.state === 'NO_CURRENT_HOURLY_MARKETS' ? 'No current hourly strikes were returned.' : 'Waiting for Kalshi hourly listings. EMA30 can remain WAIT while the ladder loads.'}</p>}
    <details className="nw-hourly-collection" key={selectedTicker || "waiting"} defaultOpen={Boolean(selectedTicker)}>
      <summary>Strike & collection <span>{valid(strike) ? price(strike) : "WAIT · no strike"}</span></summary>
      <dl>
        <div><dt>Kalshi strike</dt><dd>{price(strike)}</dd></div>
        <div><dt>Underlying gap</dt><dd>{valid(strike) && valid(snapshot?.price) ? currency(Math.abs(strike - snapshot.price)) : '—'}</dd></div>
        <div><dt>Selected side</dt><dd>{activeSide || 'WAIT'}</dd></div>
        <div><dt>Bot entry</dt><dd>{cents(held?.entryPrice)}</dd></div>
        <div><dt>Fresh executable bid</dt><dd>{cents(freshBid)}</dd></div>
        <div><dt>Net bot P&L</dt><dd className={valid(held?.netPnl) && held.netPnl < 0 ? 'nw-negative' : 'nw-positive'}>{signedCash(held?.netPnl)}</dd></div>
      </dl>
      <p>Collection is managed by the PAPER profit manager. A listed ask is not an executable sell quote.</p>
    </details>
  </section>;
}

function LargerParentInsight({ snapshot }) {
  const native = snapshot?.native || {}, parent = native.parent_arc || {};
  const age = native.server_now - parent.known_at;
  const current = snapshot?.mode === 'live' && Number.isFinite(age) && age >= 0 && age <= 300;
  const status = current ? (String(parent.flow_direction || 'WAIT') + ' · ' +
    String(parent.phase || 'OBSERVED').replaceAll('_', ' ')) : 'WAIT · source unavailable';
  return <section className="nw-panel nw-parent-insight" aria-label="Larger Parent and Looking Glass">
    <div className="nw-panel-heading"><h3>Larger Parent / Looking Glass</h3><span className="nw-mini-label">OBSERVED · NO FORECAST</span></div>
    <strong>{status}</strong>
    <p>{current ? 'Recorded larger-parent geometry; no hourly path is issued.' : 'Waiting for a fresh parent. Stale scenarios are hidden.'}</p>
  </section>;
}

function RailCard({ label, expanded, onToggle, active = false, children }) {
  return <section className={`nw-rail-card ${active ? 'nw-rail-contact' : ''}`}
    aria-label={label}>
    <button type="button" className="nw-rail-toggle" onClick={onToggle}
      aria-expanded={expanded} aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label}`}>
      <span>{label}</span><Icon name="chevron" size={15}
        style={{ transform: expanded ? 'rotate(180deg)' : 'none' }} />
    </button>
    {expanded && <div className="nw-rail-card-body">{children}</div>}
  </section>;
}

function CurrentPosition({ snapshot }) {
  const position = snapshot?.position;
  const pnl = position?.netPnl;
  return <section className="nw-panel nw-position-panel" aria-label="Bot current position">
    <div className="nw-panel-heading"><h3>Bot Current Position</h3><span className="nw-mini-label">BOT · PAPER</span></div>
    {position ? <>
      <div className="nw-position-main"><span className={`nw-side-pill nw-side-${String(position.side).toLowerCase()}`}>{String(position.side).toUpperCase()}</span><span className={`nw-position-pnl ${valid(pnl) && pnl < 0 ? 'nw-negative' : 'nw-positive'}`}>{signedCash(pnl)}<small>{percent(position.netReturnPct)}</small></span></div>
      <dl className="nw-position-details"><div><dt>Entry</dt><dd>{cents(position.entryPrice)}</dd></div><div><dt>Current bid</dt><dd>{cents(position.currentBid)}</dd></div><div><dt>Contracts</dt><dd>{valid(position.quantity) ? position.quantity.toLocaleString() : '—'}</dd></div></dl>
      {(position.reason || snapshot.reason) && <p className="nw-position-reason"><span className="nw-status-dot" />{position.reason || snapshot.reason}</p>}
    </> : <div className="nw-waiting-position"><Icon name="target" size={25} /><div><strong>{snapshot?.status || 'Waiting for a setup'}</strong><p>{snapshot?.reason || 'No open bot position in this snapshot.'}</p></div></div>}
  </section>;
}

function BotTrades({ trades = [], onInspectTrade, selectedTrade }) {
  const recent = (Array.isArray(trades) ? [...trades] : []).slice(-4).reverse();
  return <section className="nw-panel nw-trades-panel" aria-label="Past bot trades">
    <div className="nw-panel-heading"><h3>Past Bot Trades</h3><span className="nw-mini-label">BOT · NET</span></div>
    <div className="nw-trade-table"><div className="nw-trade-table-head"><span>Side / entry</span><span>Exit</span><span>Return</span></div>
      {recent.length ? recent.map((trade, index) => <button type="button" key={trade.id || index} className={`nw-trade-row ${selectedTrade?.id === trade.id && trade.id ? 'is-selected' : ''}`} onClick={() => onInspectTrade?.(trade)} disabled={!onInspectTrade} title={trade.executionNote || undefined} aria-label={`Inspect ${trade.side} ${trade.modeledLiquidity ? 'modeled PAPER ' : ''}trade, return ${percent(trade.netReturnPct)}`}><span><b className={`nw-trade-side nw-${String(trade.side).toLowerCase()}`}>{String(trade.side).toUpperCase()}</b><small>{cents(trade.entryPrice)}{trade.modeledLiquidity ? ' · MODEL' : ''}</small></span><span>{cents(trade.exitPrice)}<small>{clock(trade.closedAt)}</small></span><span className={trade.netPnl < 0 ? 'nw-negative' : 'nw-positive'}><b>{percent(trade.netReturnPct)}</b><small>{signedCash(trade.netPnl)}</small></span></button>) : <div className="nw-empty-trades">Completed bot trades will appear here.</div>}
    </div>
  </section>;
}

function PracticeHistory({ asset, practice }) {
  const [visibleCount, setVisibleCount] = useState(4);
  const results = (practice.results || []).filter(result => result.asset === asset);
  return <section className="nw-panel nw-personal-history" aria-label={`Your past ${asset} practice trades`}>
    <div className="nw-panel-heading"><h3>Your Past Practice Trades</h3><span className="nw-mini-label">YOU · VIRTUAL</span></div>
    <p className="nw-history-note">{asset} only · Your current practice attempt · {results.length} completed</p>
    <div className="nw-trade-table">
      <div className="nw-trade-table-head"><span>Side / invested</span><span>Exit</span><span>Your return</span></div>
      {practice.ready === false ? <div className="nw-empty-trades">Loading your practice history…</div> : results.length ? results.slice(0, visibleCount).map(result =>
        <div className="nw-trade-row nw-personal-trade" key={result.id}>
          <span><b className={`nw-trade-side nw-${String(result.side).toLowerCase()}`}>{result.side}</b><small>{currency(result.costBasis)}</small></span>
          <span>{cents(result.exitPrice)}<small>{result.type === 'SETTLE' ? 'Settled' : 'Closed'}</small><small>{clock(result.timestamp)} ET</small></span>
          <span className={valid(result.realizedPnl) && result.realizedPnl < 0 ? 'nw-negative' : valid(result.realizedPnl) ? 'nw-positive' : ''}><b>{percent(result.returnPct)}</b><small>{signedCash(result.realizedPnl)}</small></span>
        </div>
      ) : <div className="nw-empty-trades">Your closed and settled practice trades will appear here.</div>}
    </div>
    {results.length > 4 && <div className="nw-history-actions">
      {results.length > visibleCount && <button type="button" className="nw-button" onClick={() => setVisibleCount(n => n + 20)}>Show more ({results.length - visibleCount})</button>}
      {visibleCount > 4 && <button type="button" className="nw-button" onClick={() => setVisibleCount(4)}>Show less</button>}
    </div>}
  </section>;
}

function PracticeBox({ asset, snapshot, practice = {}, selection, onBuyPractice, onClosePractice, onResetPractice }) {
  const [side, setSide] = useState('YES');
  const [budget, setBudget] = useState('25');
  const [exitPrice, setExitPrice] = useState('');
  const [resetOpen, setResetOpen] = useState(false);
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const panelRef = useRef(null);
  const quotes = snapshot?.quotes || {};
  const quote = quotes[side.toLowerCase()] || {};
  const displayQuotes = snapshot?.displayQuotes || quotes;
  const displayQuote = displayQuotes[side.toLowerCase()] || {};
  const retainedQuote = ['delayed', 'offline'].includes(snapshot?.displayQuoteStatus);
  const positions = (practice.positions || []).filter(position => position.asset === asset && position.quantity > 0);
  const needsSettlement = position => {
    if (snapshot?.practiceMode === 'replay') return false;
    const heldContractClose = timestamp(position.contractCloseTime);
    if (Number.isFinite(heldContractClose) && heldContractClose <= Date.now()) return true;
    return Boolean(snapshot?.contract?.id) && (position.contractId !== snapshot.contract.id
      || (Number.isFinite(timestamp(snapshot.contract.closeTime)) && timestamp(snapshot.contract.closeTime) <= Date.now()));
  };
  const amount = Number(budget);
  const purchase = useMemo(() => {
    if (!valid(quote.ask)) return { error: 'Waiting for an available ask quote.' };
    if (!Number.isFinite(amount) || amount <= 0) return { error: 'Enter a budget greater than zero.' };
    if (!practice.quotePurchase) return { error: 'Practice pricing is not connected yet.' };
    try { return practice.quotePurchase({ asset, contractId: snapshot?.contract?.id, side, budget: amount, ask: quote.ask }) || {}; }
    catch (error) { return { error: error.message || 'This practice trade is unavailable.' }; }
  }, [quote.ask, amount, practice, asset, snapshot?.contract?.id, side]);
  const fee = purchase.fees ?? purchase.fee;
  const hypotheticalExit = exitPrice === '' ? quote.bid : Number(exitPrice) / 100;
  let estimatedExitFee = valid(practice.exitFee) ? practice.exitFee : null;
  if (practice.estimateExitFee && valid(purchase.quantity) && valid(hypotheticalExit)) {
    try { estimatedExitFee = Number(practice.estimateExitFee({ quantity: purchase.quantity, price: hypotheticalExit })); }
    catch (error) { estimatedExitFee = null; }
  }
  const projectedPnl = valid(hypotheticalExit) && hypotheticalExit >= 0 && hypotheticalExit <= 1 && valid(purchase.quantity) && valid(purchase.totalCost) && valid(estimatedExitFee) ? purchase.quantity * hypotheticalExit - estimatedExitFee - purchase.totalCost : null;
  const projectedReturn = valid(projectedPnl) && purchase.totalCost > 0 ? projectedPnl / purchase.totalCost * 100 : null;
  const disabledReason = practice.disabledReason || (practice.ready === false ? 'Loading your practice account…' : null) || purchase.error || (!snapshot?.contract?.id ? 'Waiting for a contract.' : null);
  // Presentation stability never changes the executable quote: the buy action
  // remains disabled until the native 3-second quote and budget are valid.
  const missingAsk = purchase.error === 'Waiting for an available ask quote.'
    || purchase.error === 'Practice entries need a current bot quote.';
  const quoteHint = practice.disabledReason
    || (practice.ready === false ? 'Loading your practice account…'
      : (!missingAsk && purchase.error) || (!snapshot?.contract?.id ? 'Waiting for a contract.'
        : 'Practice requires a current verified ask. Quotes refresh automatically.'));
  const busy = pending || practice.busy;
  const canBuy = !busy && !disabledReason && onBuyPractice && purchase.quantity > 0 && purchase.canAfford !== false;
  const budgetAssumption = practice.budgetLabel || (practice.feesIncluded === false || /excluded|not included/i.test(practice.feeLabel || '') ? 'fees excluded' : 'fees included');
  const runAction = async (action, success) => {
    setPending(true); setActionError(''); setNotice('');
    try {
      const result = await action();
      if (result === false) { setActionError(practice.error || 'The practice update was not accepted. Please try again.'); return false; }
      setNotice(success);
      return true;
    }
    catch (error) { setActionError(error.message || 'The practice action could not be completed.'); }
    finally { setPending(false); }
  };
  useEffect(() => { setActionError(''); setNotice(''); setExitPrice(''); setResetOpen(false); }, [asset]);
  useEffect(() => {
    if (!selection || selection.asset !== asset || !['YES', 'NO'].includes(selection.side)) return;
    setSide(selection.side);
    setActionError('');
    setNotice(`${selection.side} selected. Review the quote and budget, then choose whether to practice.`);
    panelRef.current?.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    panelRef.current?.querySelector('input')?.focus({ preventScroll: true });
  }, [selection, asset]);

  return <section ref={panelRef} className="nw-panel nw-practice-panel" aria-label="Your practice calculator">
    <div className="nw-panel-heading"><h3><Icon name="book" size={16} />Your practice</h3><button className="nw-icon-button nw-reset-button" type="button" onClick={() => setResetOpen(!resetOpen)} aria-label="Reset practice balance to one hundred dollars" aria-expanded={resetOpen} title="Start again with $100"><Icon name="reset" size={15} /><span>Reset $100</span></button></div>
    {resetOpen && <div className="nw-reset-confirm" role="group" aria-label="Confirm practice reset"><strong>Start again with $100?</strong><p>This starts a fresh attempt and clears your practice positions and history across all five bots.</p><div><button type="button" className="nw-button nw-button-subtle" onClick={() => setResetOpen(false)}>Keep practicing</button><button type="button" className="nw-button nw-button-primary" disabled={busy || practice.ready === false || !onResetPractice} onClick={() => runAction(async () => { const result = await onResetPractice(); if (result !== false) setResetOpen(false); return result; }, 'New $100 practice attempt started.')}>Reset</button></div></div>}
    <div className="nw-practice-balance"><div><span className="nw-eyebrow">Practice equity</span><strong>{currency(practice.equity)}</strong></div><span className={`nw-balance-return ${valid(practice.equity) && practice.equity < 100 ? 'nw-negative' : 'nw-positive'}`}>{valid(practice.equity) ? signedCash(practice.equity - 100) : 'Unpriced'}</span></div>
    <div className="nw-practice-cash"><span>Available cash <b>{currency(practice.cash)}</b></span><span>Realized <b className={practice.realizedPnl < 0 ? 'nw-negative' : ''}>{signedCash(practice.realizedPnl)}</b></span></div>
    <div className="nw-side-selector" role="group" aria-label="Choose practice side">
      {['YES', 'NO'].map(value => <button type="button" key={value} className={`nw-side-option nw-side-option-${value.toLowerCase()} ${side === value ? 'is-active' : ''}`} aria-pressed={side === value} onClick={() => { setSide(value); setActionError(''); }}><span>{value}</span><strong>{cents(displayQuotes[value.toLowerCase()]?.ask)}</strong><small>last ask</small></button>)}
    </div>
    <label className="nw-field-label" htmlFor={`practice-budget-${asset}`}>Practice budget <span>{budgetAssumption}</span></label>
    <div className="nw-budget-row"><div className="nw-money-field"><span>$</span><input id={`practice-budget-${asset}`} aria-label="Practice budget in dollars" type="number" min="0.01" step="0.01" inputMode="decimal" value={budget} onChange={event => { setBudget(event.target.value); setActionError(''); }} /></div><div className="nw-contract-count"><strong>{valid(purchase.quantity) ? purchase.quantity.toLocaleString() : '—'}</strong><span>contracts</span></div></div>
    <div className="nw-practice-cost"><span>Total <b>{currency(purchase.totalCost)}</b></span><span>Fee <b>{currency(fee)}</b></span><span>Last bid <b>{cents(displayQuote.bid)}</b></span></div>
    <button type="button" className={`nw-practice-buy nw-buy-${side.toLowerCase()}`} disabled={!canBuy} onClick={() => runAction(() => onBuyPractice({ asset, contractId: snapshot.contract.id, side, budget: amount }), `${side} practice position opened.`)}><span>{busy ? 'Updating practice…' : `Practice ${side}`}</span><Icon name="arrow" size={18} /></button>
    <p className="nw-practice-hint" aria-live="off">{quoteHint}</p>
    <p className="nw-fee-note">{practice.feeLabel || 'Practice fees are configured separately.'}</p>
    <button type="button" className="nw-calculator-toggle" onClick={() => setCalculatorOpen(!calculatorOpen)} aria-expanded={calculatorOpen}><span>What if I exit at…</span><Icon name="chevron" size={14} style={{ transform: calculatorOpen ? 'rotate(180deg)' : 'none' }} /></button>
    {calculatorOpen && <div className="nw-exit-calculator"><label htmlFor={`practice-exit-${asset}`}>Hypothetical exit price</label><div><div className="nw-money-field"><input id={`practice-exit-${asset}`} type="number" min="0" max="100" step="0.1" inputMode="decimal" placeholder={valid(quote.bid) ? String(Math.round(quote.bid * 1000) / 10) : '0'} value={exitPrice} onChange={event => setExitPrice(event.target.value)} /><span>¢</span></div><strong className={projectedPnl < 0 ? 'nw-negative' : 'nw-positive'}>{signedCash(projectedPnl)}<small>{percent(projectedReturn)}</small></strong></div><p>{valid(estimatedExitFee) ? `Includes ${currency(estimatedExitFee)} estimated exit fee.` : 'An exit-fee estimate is needed to calculate net profit.'}</p></div>}
    {positions.length > 0 && <div className="nw-your-positions"><span className="nw-eyebrow">Your {asset} Current Practice Positions</span>{positions.map(position => <div className="nw-practice-position" key={position.id}><div><b className={`nw-${String(position.side).toLowerCase()}`}>{position.side}</b><span>{position.quantity} × {cents(position.entryPrice)}</span><small className={position.unrealizedPnl < 0 ? 'nw-negative' : 'nw-positive'}>{signedCash(position.unrealizedPnl)}</small></div>{needsSettlement(position) ? <span className="nw-practice-hint" style={{ padding: 0, fontSize: 9, maxWidth: 100 }}>Awaiting verified settlement</span> : <button type="button" disabled={busy || practice.ready === false || !valid(position.currentBid) || !onClosePractice} onClick={() => runAction(() => onClosePractice(position.id), 'Practice position closed.')} title={valid(position.currentBid) ? `Sell at the quoted bid of ${cents(position.currentBid)}` : 'A fresh matching bid is needed to close this practice position'}>Close <span>{cents(position.currentBid)}</span></button>}</div>)}{positions.some(needsSettlement) && <p className="nw-fee-note">Cash stays reserved until Kalshi publishes a verified final result. Reset $100 starts a new practice attempt.</p>}</div>}
    <div className="nw-practice-message" aria-live="polite">{actionError ? <span className="nw-negative" role="alert">{actionError}</span> : notice ? <span className="nw-positive">{notice}</span> : null}</div>
    <div className="nw-practice-foot"><Icon name="shield" size={12} /><span>Simulated money · one balance across five bots</span></div>
  </section>;
}

function sourceEntry(snapshot, selectedTrade) {
  const completeEntry = entry => entry && ['YES', 'NO'].includes(entry.side) && valid(entry.entry_ts) && valid(entry.entry_ask);
  const selected = selectedTrade?.nativeTrade || selectedTrade?.native || selectedTrade;
  const positions = (snapshot.native?.positions || []).filter(entry => completeEntry(entry) && entry.closed !== true && (entry.remaining_qty ?? entry.qty ?? 0) > 0);
  const trades = (snapshot.native?.trades || snapshot.trades?.map(trade => trade.nativeTrade || trade.native).filter(Boolean) || []).filter(completeEntry);
  const position = [...positions].sort((a, b) => b.entry_ts - a.entry_ts)[0];
  const entry = completeEntry(selected) ? selected : position || [...trades].sort((a, b) => b.entry_ts - a.entry_ts)[0];
  if (!entry) return null;
  const current = snapshot.mode === 'live' && positions.some(p => p === entry || (p.entry_ts === entry.entry_ts && p.ticker === entry.ticker && p.side === entry.side)) && entry.ticker === snapshot.contract?.id;
  return { native: entry, side: entry.side, ask: entry.entry_ask, quantity: entry.original_qty ?? entry.qty, enteredAt: entry.entry_ts, current, selected: completeEntry(selected), reason: entry.entry_context?.reason || entry.mission?.reason || entry.entry_reason || null };
}

function EntryGuide({ asset, snapshot, selectedTrade, onInspect, onPracticeSide }) {
  const entry = sourceEntry(snapshot, selectedTrade);
  return <section className="nw-panel nw-entry-guide" aria-label={`${asset} bot entry study guide`}>
    <div className="nw-guide-heading"><div><Icon name="book" size={15} /><h3>Learn from the entry</h3></div><span>{entry ? entry.current ? 'CURRENT BOT ENTRY' : entry.selected ? 'SELECTED RECORDING' : 'LATEST RECORDED ENTRY' : 'AWAITING AN ENTRY'}</span></div>
    {entry ? <>
      <div className="nw-guide-content"><div className="nw-guide-facts"><span className={`nw-guide-side nw-side-${entry.side.toLowerCase()}`}>{entry.side}</span><div><span>Entry ask</span><strong>{cents(entry.ask)}</strong></div><div><span>Contracts</span><strong>{valid(entry.quantity) ? entry.quantity.toLocaleString() : '—'}</strong></div><div><span>Entered · ET</span><strong>{clock(entry.enteredAt)}</strong></div></div><div className="nw-guide-actions"><button type="button" className="nw-button" onClick={() => onInspect(entry.native)}><Icon name="target" size={14} />Inspect entry</button><button type="button" className="nw-button nw-guide-practice" title={`Select ${entry.side} in your practice calculator`} onClick={() => onPracticeSide(entry.side)}>Choose {entry.side}<Icon name="arrow" size={14} /></button></div></div>
      <p className="nw-guide-reason" title={entry.reason || 'Inspect the source record to study this entry.'}>{entry.reason ? String(entry.reason).replaceAll('_', ' ') : 'Inspect this recorded entry with the chart and native spread.'}</p>
      <p className="nw-guide-foot">Recorded PAPER entry · your practice uses its own fresh quote</p>
    </> : <div className="nw-guide-empty"><span>The bot’s next recorded entry will appear here, ready to inspect on Nautilus.</span><span>Observe the chart. Choose a side. Review your practice.</span></div>}
  </section>;
}

function ChatRoomDialog({ asset, onClose, ...chatProps }) {
  const dialogRef = useRef(null);
  useEffect(() => {
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const target = dialogRef.current?.querySelector('input:not([disabled]):not([hidden]):not([tabindex="-1"])') || dialogRef.current?.querySelector('button');
    target?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus?.({ preventScroll: true });
    };
  }, []);
  const keyDown = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); return; }
    if (event.key !== 'Tab') return;
    const items = [...(dialogRef.current?.querySelectorAll('button:not([disabled]), input:not([disabled]):not([hidden]):not([tabindex="-1"]), [tabindex="0"]') || [])];
    const first = items[0], last = items[items.length - 1];
    if (!first) { event.preventDefault(); return; }
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  return <div className="nw-chat-modal-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div ref={dialogRef} className="nw-chat-modal" role="dialog" aria-modal="true" aria-labelledby={`chat-title-${asset}`} aria-describedby={`chat-description-${asset}`} onKeyDown={keyDown} tabIndex={-1}>
      <div className="nw-chat-modal-heading"><div><span className="nw-eyebrow">CASHOUTAI COMMUNITY</span><h2 id={`chat-title-${asset}`}><Icon name="chat" size={23} />{asset} room</h2><p id={`chat-description-${asset}`}>Watch the bot. Share the setup. Learn together.</p></div><button type="button" className="nw-chat-modal-close" onClick={onClose} aria-label={`Close ${asset} chat room`}><Icon name="close" size={20} /></button></div>
      <BotChat asset={asset} {...chatProps} />
      <div className="nw-chat-modal-foot"><span>{chatProps.chatStatus || (chatProps.chatMode === 'preview' ? 'Preview chat · saved in this browser' : 'Community messages')}</span><span>Esc to return to Nautilus</span></div>
    </div>
  </div>;
}

export function RoomChatDock({ asset, messages = [], onOpenRoom, ...chatProps }) {
  const [open, setOpen] = useState(false);
  const [distance, setDistance] = useState(0);
  const viewportRef = useRef(null);
  const groupRef = useRef(null);
  const recent = messages.slice(-4);
  const signature = recent.map(message => `${message.id || ''}:${message.hasImage ? 'image:' : ''}${message.content || message.body || message.text || ''}`).join('|');
  useEffect(() => {
    const measure = () => {
      const width = groupRef.current?.scrollWidth || 0;
      const visible = viewportRef.current?.clientWidth || 0;
      setDistance(messages.length > 0 && width > visible + 4 ? width : 0);
    };
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    if (viewportRef.current) observer?.observe(viewportRef.current);
    if (groupRef.current) observer?.observe(groupRef.current);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [signature, messages.length]);
  const renderMessages = () => recent.map((message, index) => <span className="nw-strip-message" key={message.id || index}><b>{message.isSelf ? 'You' : message.username || message.author || 'Member'}</b><span>{message.hasImage ? '📷 ' : ''}{String(message.content || message.body || message.text || (message.hasImage ? 'Shared image' : '')).slice(0, 180)}{String(message.content || message.body || message.text || '').length > 180 ? '…' : ''}</span></span>);
  return <>
    <button type="button" className={`nw-chat-strip ${distance > 0 ? 'nw-strip-moving' : ''} ${open ? 'is-open' : ''}`} onClick={() => onOpenRoom ? onOpenRoom(asset) : setOpen(true)} aria-label={`Open ${asset} chat room${messages.length ? `, ${messages.length} recent messages` : ', no messages yet'}`} aria-haspopup={onOpenRoom ? undefined : 'dialog'} aria-expanded={onOpenRoom ? undefined : open}>
      <span className="nw-strip-label"><Icon name="chat" size={15} /><strong>{asset} room</strong><span className="nw-room-dot" /></span>
      <span className="nw-strip-viewport" ref={viewportRef}><span className="nw-strip-track" style={{ '--strip-distance': `${distance}px`, '--strip-duration': `${Math.max(36, distance / 16)}s` }}><span className="nw-strip-group" ref={groupRef}>{recent.length ? renderMessages() : <span className="nw-strip-empty">No messages yet. Open the room and start a conversation.</span>}</span>{distance > 0 && <span className="nw-strip-group nw-strip-copy" aria-hidden="true">{renderMessages()}</span>}</span></span>
      <span className="nw-strip-open">Open chat<Icon name="arrow" size={14} /></span>
    </button>
    {open && <ChatRoomDialog asset={asset} messages={messages} onClose={() => setOpen(false)} {...chatProps} />}
  </>;
}

function BotChat({ asset, messages = [], onSendChat, onLoadChatImage, chatMode = 'community', chatStatus, currentUser }) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const scrollRef = useRef(null);
  const fileInput = useRef(null);
  const attachmentVersion = useRef(0);
  const sendLock = useRef(false);
  const [attachment, setAttachment] = useState(null);
  const [preparing, setPreparing] = useState(false);
  const latest = useRef(messages.length);
  useEffect(() => () => { attachmentVersion.current++; }, []);
  const removeAttachment = () => {
    attachmentVersion.current++;
    setAttachment(null); setPreparing(false);
    if (fileInput.current) fileInput.current.value = '';
  };
  const attach = async file => {
    if (!file || !onLoadChatImage || sendLock.current) return;
    const version = ++attachmentVersion.current;
    setPreparing(true); setAttachment(null); setError('');
    try {
      const next = await prepareRoomAttachment(file);
      if (version === attachmentVersion.current) setAttachment(next);
    } catch (err) {
      if (version === attachmentVersion.current) setError(err.message || 'Could not prepare the image.');
    } finally {
      if (version === attachmentVersion.current) setPreparing(false);
    }
  };
  const paste = event => {
    if (!onLoadChatImage || sendLock.current) return;
    const file = pastedRoomImage(event);
    if (file) { event.preventDefault(); attach(file); }
  };
  useEffect(() => { setDraft(''); setError(''); }, [asset]);
  useEffect(() => {
    const el = scrollRef.current;
    if (el && (messages.length !== latest.current || el.scrollHeight - el.scrollTop - el.clientHeight < 100)) el.scrollTop = el.scrollHeight;
    latest.current = messages.length;
  }, [messages, asset]);
  const submit = async event => {
    event.preventDefault();
    const text = draft.trim();
    if ((!text && !attachment) || preparing || sendLock.current || !onSendChat) return;
    sendLock.current = true; setSending(true); setError('');
    try {
      const result = await onSendChat(text, attachment || undefined);
      if (result === false) { setError('Your message was not sent. Please try again.'); return; }
      setDraft(''); removeAttachment();
    }
    catch (err) { setError(err.message || 'Your message could not be sent.'); }
    finally { sendLock.current = false; setSending(false); }
  };
  return <section className="nw-panel nw-chat-panel" aria-label={`${asset} chat room`}>
    <div className="nw-panel-heading"><h3><Icon name="chat" size={16} />{asset} room<span className="nw-room-dot" /></h3><span className="nw-chat-status">{chatStatus || (chatMode === 'preview' ? 'Preview chat · this browser' : 'Community chat')}</span></div>
    <div className="nw-chat-messages" ref={scrollRef} role="log" aria-live="polite" aria-relevant="additions text">{messages.length ? messages.map((message, index) => {
      const author = message.username || message.author || 'Member';
      const isSelf = message.isSelf || (currentUser?.id && (message.user_id || message.authorId) === currentUser.id);
      return <div key={message.id || index} className={`nw-chat-message ${message.system ? 'nw-system-message' : ''}`}><div className={`nw-chat-avatar ${isSelf ? 'nw-chat-avatar-self' : ''}`}>{message.system ? <Icon name="pulse" size={13} /> : author.slice(0, 1).toUpperCase()}</div><div className="nw-chat-message-body"><div><strong>{isSelf ? 'You' : author}</strong><time>{clock(message.timestamp || message.createdAt)}</time></div>{(message.content || message.body || message.text) && <p>{message.content || message.body || message.text}</p>}{message.hasImage && <RoomChatImage message={message} loadImage={onLoadChatImage} />}</div></div>;
    }) : <div className="nw-chat-empty"><Icon name="chat" size={24} /><p>Watch the move. Share what you see.</p><span>Start a conversation in the {asset} room.</span></div>}</div>
    {onLoadChatImage && (attachment || preparing) && <div className="nw-chat-attachment" role="status">{attachment ? <><img src={attachment.data} alt="Attachment preview" /><span>{attachment.name}<small>Ready to attach · caption optional</small></span></> : <span>Preparing screenshot…</span>}<button type="button" disabled={sending} onClick={removeAttachment} aria-label="Remove attached image">×</button></div>}
    <form className="nw-chat-composer" onSubmit={submit}>
      <label className="nw-sr-only" htmlFor={`room-message-${asset}`}>Message the {asset} room</label>
      <input id={`room-message-${asset}`} placeholder={attachment ? 'Optional caption…' : `Message the ${asset} room…`} value={draft} onChange={event => setDraft(event.target.value)} onPaste={paste} maxLength={1000} autoComplete="off" disabled={!onSendChat || sending} />
      {onLoadChatImage && <><input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" hidden tabIndex={-1} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; attach(file); }} /><button type="button" className="nw-chat-attach-button" disabled={preparing || sending} onClick={() => fileInput.current?.click()} title="Attach or paste a screenshot" aria-label="Attach image"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 11.5 12 20a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8" /></svg></button></>}
      <button type="submit" disabled={(!draft.trim() && !attachment) || preparing || sending || !onSendChat} aria-label={sending ? 'Sending message' : attachment ? 'Send attached image' : `Send message to ${asset} room`}><Icon name="send" size={17} /></button>
    </form>
    {error && <p className="nw-chat-error" role="alert">{error}</p>}
  </section>;
}

/**
 * A single bot's room. native data is passed unchanged into the shipped Nautilus renderer.
 * Practice values are a dollar-based view model; account persistence and execution belong to the caller.
 */
export default function BotWorkspace({
  asset = 'BTC', snapshot = {}, chartSnapshot, practice = {}, account, chatMessages = [], chatMode = 'community', chatStatus,
  currentUser, onSendChat, onLoadChatImage, onBuyPractice, onClosePractice, onResetPractice, onRequestFullscreen,
  onInspectTrade, fullscreen = false,
}) {
  const info = ASSETS[asset] || { name: asset, mark: asset.slice(0, 1), color: '#80cfce' };
  const workspaceRef = useRef(null);
  const chartRef = useRef(null);
  const [span, setSpan] = useState(3);
  const [television, setTelevision] = useState(false);
  const compact = typeof window !== 'undefined' && window.innerWidth < 900;
  const roomId = `${currentUser?.id || 'guest'}:${asset}:${compact ? 'compact' : 'wide'}`;
  const storage = (() => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } })();
  const [layoutState, setLayoutState] = useState(() => ({
    roomId, ...readRoomLayout(storage, currentUser?.id, asset, compact),
  }));
  const layout = layoutState.roomId === roomId ? layoutState
    : { roomId, ...readRoomLayout(storage, currentUser?.id, asset, compact) };
  const sidebarOpen = layout.sidebarOpen;
  const [entryNotice, setEntryNotice] = useState(null);
  const entryTracker = useRef({ asset, initialized: false, key: undefined });
  const updateLayout = updater => setLayoutState(old => ({
    ...old, ...updater(old.roomId === roomId ? old : layout), roomId,
  }));
  const toggleDock = section => updateLayout(prev => ({
    dock: { ...prev.dock, [section]: !prev.dock[section] },
  }));
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [selectedTrade, setSelectedTrade] = useState(null);
  const [practiceSelection, setPracticeSelection] = useState(null);
  const [lookingGlassInfo, setLookingGlassInfo] = useState([]);
  const [now, setNow] = useState(Date.now());
  const isFull = fullscreen || nativeFullscreen || focusMode;
  const mode = snapshot.mode || 'offline';
  const marketView = chartSnapshot || snapshot;
  const chartMode = marketView.mode || mode;
  const independentChart = marketView.native?.mode === 'MARKET_HELPER_READONLY';
  const normalizedPractice = Object.keys(practice).length ? practice : (account || {});
  const contractClock = deriveContractClock(marketView, now);
  const ticking = contractClock.kind === 'countdown' && !contractClock.ended;

  useEffect(() => {
    const update = () => setNativeFullscreen(document.fullscreenElement === workspaceRef.current);
    document.addEventListener('fullscreenchange', update);
    const escape = event => { if (event.key === 'Escape') setFocusMode(false); };
    window.addEventListener('keydown', escape);
    return () => { document.removeEventListener('fullscreenchange', update); window.removeEventListener('keydown', escape); };
  }, []);
  useEffect(() => {
    if (!ticking) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking, marketView.contract?.id, marketView.contract?.closeTime]);
  useEffect(() => {
    if (layoutState.roomId !== roomId) {
      setLayoutState({ roomId, ...readRoomLayout(storage, currentUser?.id, asset, compact) });
    }
  }, [roomId, layoutState.roomId]);
  useEffect(() => {
    if (layoutState.roomId === roomId) {
      saveRoomLayout(storage, currentUser?.id, asset, compact, layoutState);
    }
  }, [layoutState, roomId]);
  useEffect(() => {
    setSelectedTrade(null); setPracticeSelection(null); setLookingGlassInfo([]);
    setEntryNotice(null);
    entryTracker.current = { asset, initialized: false, key: undefined };
    chartRef.current?.toLive();
  }, [asset]);
  useEffect(() => {
    if (entryTracker.current.asset !== asset) entryTracker.current = { asset, initialized: false, key: undefined };
    const source = snapshot?.native;
    if (!source || !Number.isFinite(source.server_now)) return;
    const signal = currentPaperEntrySignal(snapshot);
    const previous = entryTracker.current.key;
    entryTracker.current.key = signal?.key ?? null;
    if (!entryTracker.current.initialized) {
      entryTracker.current.initialized = true;
      return; // An already-owned trade on first load is not a new entry.
    }
    if (shouldRevealNewEntry(previous, signal)) {
      setEntryNotice(signal);
      updateLayout(old => ({ cards: { ...old.cards, position: true } }));
    } else if (!signal) {
      setEntryNotice(null);
    }
  }, [asset, snapshot?.native]);
  useEffect(() => {
    if (!focusMode) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, [focusMode]);

  const requestFullscreen = async () => {
    if (focusMode) { setFocusMode(false); return; }
    if (document.fullscreenElement === workspaceRef.current) { await document.exitFullscreen?.(); return; }
    if (onRequestFullscreen) { try { await onRequestFullscreen(workspaceRef.current); } catch (error) { setFocusMode(true); } return; }
    if (workspaceRef.current?.requestFullscreen) {
      try { await workspaceRef.current.requestFullscreen(); }
      catch (error) { setFocusMode(true); }
    } else setFocusMode(true);
  };
  const inspectTrade = trade => {
    setSelectedTrade(trade);
    updateLayout(old => ({ dock: { ...old.dock, learn: true } }));
    if (trade.native || trade.nativeTrade || valid(trade.entry_ts)) chartRef.current?.inspect(trade.native || trade.nativeTrade || trade);
    onInspectTrade?.(trade);
  };
  const inspectEntry = nativeEntry => {
    inspectTrade(nativeEntry);
    if (chartRef.current && valid(nativeEntry.entry_ts)) {
      chartRef.current.end = nativeEntry.entry_ts + chartRef.current.viewSpan() / 2;
      chartRef.current.requestDraw();
      chartRef.current.canvas?.focus({ preventScroll: true });
      chartRef.current.canvas?.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  };
  const remaining = contractClock.remainingSeconds;
  const timeLeft = valid(remaining) ? `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(Math.floor(remaining % 60)).padStart(2, '0')}` : valid(contractClock.closeTime) ? clock(contractClock.closeTime) : '—';
  const timeLabel = contractClock.ended ? 'Contract ended' : valid(remaining) ? contractClock.kind === 'recorded' ? 'Recorded time left' : 'Time remaining' : 'Contract close · ET';
  const closePeriod = !valid(remaining) ? timeLeft.match(/\s+(AM|PM)$/)?.[1] : null;
  const clockValue = closePeriod ? timeLeft.replace(/\s+(AM|PM)$/, '') : timeLeft;
  const native = snapshot.native;
  const chartNative = marketView.native;
  const latestPrice = marketView.price ?? chartNative?.market?.btc;
  const priceLabel = price(latestPrice);
  const target = marketView.contract?.target ?? chartNative?.market?.target;
  const distance = valid(latestPrice) && valid(target) ? latestPrice - target : null;
  const hourlyBTC = asset === 'BTC';

  const realizedBotNet = native?.accounting?.realized_net;
  const toggleCard = name => {
    updateLayout(old => ({ cards: { ...old.cards, [name]: !old.cards[name] } }));
    if (name === 'position') setEntryNotice(null);
  };
  const showPractice = side => {
    setPracticeSelection({ asset, side, key: Date.now() });
    updateLayout(old => ({ dock: { ...old.dock, practice: true } }));
  };

  return <div ref={workspaceRef} className={`nw-workspace nw-cockpit nw-student-room ${sidebarOpen ? '' : 'nw-sidebar-collapsed'} ${television ? 'nw-tv' : ''} ${isFull ? 'nw-is-fullscreen' : ''} ${focusMode ? 'nw-focus-mode' : ''}`} style={{ '--asset-color': info.color }} data-asset={asset}>
    <div className="nw-workspace-toolbar">
      <div className="nw-room-title"><span className="nw-asset-mark">{info.mark}</span><div><div className="nw-title-line"><h2>{asset === 'BTC' ? 'Bitcoin · 1 Hour Contract' : asset === 'BTC15M' ? 'Bitcoin · 15 Minute Contract' : `${info.name} · 15 Minute Contract`}</h2><span>{asset} / USD</span></div><p>CHART CARTOGRAPHY <span> · </span> LOOKING GLASS <span> / </span> NAUTILUS</p></div></div>
      <div className="nw-toolbar-actions">{independentChart && <FeedBadge mode={marketView.feedIndicator} updatedAt={marketView.updatedAt} />}<FeedBadge mode={snapshot.feedIndicator || mode} updatedAt={snapshot.updatedAt} /><button
          className="nw-button nw-panel-toggle" type="button"
          onClick={() => { updateLayout(old => ({ sidebarOpen: !old.sidebarOpen })); setEntryNotice(null); }} aria-expanded={sidebarOpen}
          aria-label={sidebarOpen ? 'Hide right information panel' : 'Show right information panel'}
          title={sidebarOpen ? 'Give the chart maximum space' : 'Show position, trades and practice'}>
          <Icon name="menu" size={15}/><span>{sidebarOpen ? 'Hide panel' : 'Show panel'}</span>
        </button><button className={`nw-button nw-tv-button ${television ? 'is-active' : ''}`} type="button" onClick={() => setTelevision(!television)} aria-pressed={television} title="Larger type for viewing across the room"><Icon name="monitor" /><span>TV mode</span></button><button className="nw-button nw-fullscreen-button" type="button" onClick={requestFullscreen} aria-label={isFull ? 'Exit full screen' : `Open ${asset} full screen`}><Icon name={isFull ? 'collapse' : 'expand'} /><span>{isFull ? 'Exit full screen' : 'Full screen'}</span></button></div>
    </div>
        <div className="nw-flight-deck" aria-label={`${asset} market and contract prices`}>
          <div className="nw-target-instrument"><span className="nw-eyebrow">{hourlyBTC ? 'Hourly strike' : 'To beat'}</span><strong>{price(target)}</strong></div>
          <div className="nw-price-instrument"><span className="nw-eyebrow">{marketView.feedIndicator === 'connected' || ['live', 'helper'].includes(chartMode) || !valid(latestPrice) ? 'Underlying price' : 'Snapshot price'}</span><div className={`nw-market-price ${priceLabel.length > 10 ? 'nw-market-price-long' : ''}`}>{priceLabel}<span className="nw-market-pair">{asset}</span></div></div>
          <QuoteInstrument side="YES" quotes={marketView.displayQuotes || marketView.quotes} status={marketView.displayQuoteStatus} observedAt={marketView.displayQuoteObservedAt} />
          <QuoteInstrument side="NO" quotes={marketView.displayQuotes || marketView.quotes} status={marketView.displayQuoteStatus} observedAt={marketView.displayQuoteObservedAt} />
          <div className={`nw-countdown nw-clock-instrument ${valid(remaining) && remaining <= 60 && !contractClock.ended ? 'nw-clock-urgent' : ''}`}><span className="nw-eyebrow">{timeLabel}</span><strong className={closePeriod ? 'nw-clock-close' : undefined}>{clockValue}{closePeriod && <small> {closePeriod}</small>}</strong><span className="nw-clock-caption">{contractClock.ended ? 'Awaiting next contract' : hourlyBTC ? '1-hour threshold contract' : '15-minute contract'}</span></div>
          <div className="nw-distance-instrument"><span className="nw-eyebrow">Above / below target</span><strong className={valid(distance) && distance < 0 ? 'nw-negative' : 'nw-positive'}>{valid(distance) ? (distance<0?'−':distance>0?'+':'')+price(Math.abs(distance)) : '—'}</strong></div>
          <div className="nw-net-instrument" aria-label="Realized PAPER bot net profit and loss">
            <span className="nw-eyebrow">Realized / PAPER Net</span>
            <strong className={valid(realizedBotNet) && realizedBotNet < 0 ? 'nw-negative' : 'nw-positive'}>{signedCash(realizedBotNet)}</strong>
          </div>
        </div>
    <div className="nw-layout">
      <div className="nw-left-column">
      <section className="nw-panel nw-chart-panel" aria-label={`${asset} Nautilus`}>
        <div className="nw-chart-controls"><div className="nw-chart-legend"><span><i className="nw-legend-ema9" />NAEVYR <b>9</b></span><span><i className="nw-legend-ema30" />THAERYON <b>30</b></span>{!hourlyBTC && <span className="nw-route-legend"><i className="nw-legend-route" />Looking Glass</span>}</div><div className="nw-range-controls" role="group" aria-label="Chart history range">{[1, 2, 3].map(count => <button type="button" key={count} onClick={() => setSpan(count)} className={span === count ? 'is-active' : ''} aria-pressed={span === count} title={`${count} contract${count > 1 ? 's' : ''} · ${count * (hourlyBTC ? 60 : 15)} minutes`}>{count}<span>{count === 1 ? ' contract' : ' contracts'}</span></button>)}</div></div>
        <NautilusCanvas native={chartNative} span={span} television={television} asset={asset} mode={chartMode} onSelectTrade={inspectTrade} onLookingGlassInfo={setLookingGlassInfo} chartRef={chartRef} />
        <div className="nw-chart-footer">
          {!hourlyBTC && <details key={asset} className="nw-looking-glass-details"><summary><Icon name="pulse" size={14} /><span>Looking Glass info</span><Icon name="chevron" size={13} /></summary><div className="nw-looking-glass-body"><p>Looking Glass compares historical observations with conditional scenario paths. Each path depends on its source data and can change as new observations arrive.</p>{Array.isArray(lookingGlassInfo) && lookingGlassInfo.length > 0 ? <ul>{lookingGlassInfo.filter(line => typeof line === 'string').map((line, index) => <li key={index}>{line}</li>)}</ul> : <p>Source notes will appear when a chart snapshot is available.</p>}</div></details>}
          <div className="nw-chart-footer-tools"><span className="nw-chart-footer-status"><span className="nw-status-dot" />{marketView.status || (chartMode === 'offline' ? 'Waiting for source data' : 'PAPER observation')}{independentChart ? ' · Bot records are separate' : ''}</span><button type="button" onClick={() => chartRef.current?.panHistory(hourlyBTC ? -3600 : -900)} title="Go back one contract" aria-label="Previous contract">‹ Earlier</button><button type="button" onClick={() => chartRef.current?.panHistory(hourlyBTC ? 3600 : 900)} title="Go forward one contract" aria-label="Next contract">Later ›</button><button type="button" onClick={() => { chartRef.current?.fitPriceScale(); }} title="Fit the chart to observed prices">Fit chart</button><button type="button" onClick={() => { chartRef.current?.toLive(); setSelectedTrade(null); }} title="Follow the newest source snapshot"><Icon name="target" size={12} />Follow</button></div>
        </div>
      </section>
      <RoomChatDock key={asset} asset={asset} messages={chatMessages} onSendChat={onSendChat} onLoadChatImage={onLoadChatImage} chatMode={chatMode} chatStatus={chatStatus} currentUser={currentUser} />
      </div>
      <aside className="nw-sidebar" aria-label="Bot position, trades and hourly strike information">
        <div className="nw-rail-top">
          <strong>BOT / NAVIGATION</strong>
          <button type="button" onClick={() => { updateLayout(() => ({ sidebarOpen: false })); setEntryNotice(null); }}
            aria-label="Collapse right information panel">Hide panel</button>
        </div>
        <RailCard label="Current Position" expanded={layout.cards.position}
          active={Boolean(entryNotice)} onToggle={() => toggleCard('position')}>
          <CurrentPosition snapshot={snapshot} />
        </RailCard>
        <RailCard label="Past Bot Trades" expanded={layout.cards.trades}
          onToggle={() => toggleCard('trades')}>
          <BotTrades trades={snapshot.trades} selectedTrade={selectedTrade} onInspectTrade={inspectTrade} />
        </RailCard>
        {hourlyBTC && <RailCard label="Hourly Strike Ladder" expanded={layout.cards.ladder}
          onToggle={() => toggleCard('ladder')}>
          <BTC1HPlan snapshot={snapshot} />
        </RailCard>}
      </aside>
    </div>
    <section className="nw-bottom-dock" aria-label="Optional student practice and learning panels">
      <div className="nw-dock-tabs" role="group" aria-label="Expand or collapse learning panels">
        <button type="button" aria-expanded={layout.dock.practice}
          className={layout.dock.practice ? 'is-active' : ''} onClick={() => toggleDock('practice')}>Your Practice</button>
        <button type="button" aria-expanded={layout.dock.history}
          className={layout.dock.history ? 'is-active' : ''} onClick={() => toggleDock('history')}>Your Practice Trades</button>
        <button type="button" aria-expanded={layout.dock.learn}
          className={layout.dock.learn ? 'is-active' : ''} onClick={() => toggleDock('learn')}>Learn from the Entry</button>
        {hourlyBTC && <button type="button" aria-expanded={layout.dock.parent}
          className={layout.dock.parent ? 'is-active' : ''} onClick={() => toggleDock('parent')}>EMA30 / Looking Glass</button>}
        <span className="nw-dock-hint">Chart-first · open only what you need</span>
      </div>
      <div className="nw-dock-panels">
        <div className="nw-dock-panel" hidden={!layout.dock.practice}>
          <PracticeBox asset={asset} snapshot={snapshot} practice={normalizedPractice}
            selection={practiceSelection} onBuyPractice={onBuyPractice}
            onClosePractice={onClosePractice} onResetPractice={onResetPractice} />
        </div>
        <div className="nw-dock-panel" hidden={!layout.dock.history}>
          <PracticeHistory key={`${asset}:${normalizedPractice.attemptId || ''}`} asset={asset} practice={normalizedPractice} />
        </div>
        <div className="nw-dock-panel" hidden={!layout.dock.learn}>
          <EntryGuide asset={asset} snapshot={snapshot} selectedTrade={selectedTrade}
            onInspect={inspectEntry} onPracticeSide={showPractice} />
        </div>
        {hourlyBTC && <div className="nw-dock-panel" hidden={!layout.dock.parent}>
          <LargerParentInsight snapshot={snapshot} />
        </div>}
      </div>
    </section>
    {entryNotice && !sidebarOpen && <aside className="nw-position-popout" role="dialog" aria-modal="false"
      aria-label={`New PAPER ${entryNotice.side} bot position`}>
      <div className="nw-popout-head"><strong>BOT ENTRY DETECTED</strong>
        <button type="button" onClick={() => setEntryNotice(null)} aria-label="Dismiss current position popup">Hide</button>
      </div>
      <CurrentPosition snapshot={snapshot} />
      <button type="button" className="nw-popout-pin" onClick={() => {
        updateLayout(old => ({ sidebarOpen: true, cards: { ...old.cards, position: true } }));
        setEntryNotice(null);
      }}>Pin to right panel</button>
    </aside>}
    <div className="nw-workspace-foot"><span><Icon name="shield" size={12} />PAPER trading · simulated funds</span><span>{mode === 'demo' ? 'Design preview — sample prices and positions' : mode === 'replay' ? 'Recorded source data — not a live feed' : snapshot.updatedAt ? `Source update ${clock(snapshot.updatedAt)}` : 'No source connected'}{isFull && <span className="nw-escape-hint"> · Esc to exit</span>}</span></div>
  </div>;
}


// Read-only multi-room bridge. All data is supplied by BotTabContainer's
// shared authenticated, visibility-aware polling loop. No trading callbacks.
function FleetTile({ asset, snapshot = {}, chartSnapshot, span, now, collapsed, onTogglePosition, focused, onFocus }) {
  const chartRef = useRef(null);
  const info = ASSETS[asset];
  const mode = snapshot.mode || 'offline';
  const chartView = chartSnapshot || snapshot;
  const independentChart = chartView.native?.mode === 'MARKET_HELPER_READONLY';
  const position = snapshot.position;
  const book = chartView.displayQuotes || chartView.quotes || {};
  const quoteStatus = chartView.displayQuoteStatus || 'unavailable';
  const observed = quoteStatus === 'live' ? 'Current book' : quoteStatus === 'recorded' ? 'Recorded book' :
    quoteStatus === 'unavailable' ? 'Book unavailable' : 'Last verified book';
  const contractClock = deriveContractClock(chartView, now);
  const remaining = contractClock.remainingSeconds;
  const countdown = valid(remaining) ? String(Math.floor(remaining / 60)).padStart(2, '0') + ':' + String(remaining % 60).padStart(2, '0') :
    valid(contractClock.closeTime) ? clock(contractClock.closeTime) + ' ET' : '—';
  const net = snapshot.native?.accounting?.realized_net;
  const pnlClass = value => valid(value) ? (value < 0 ? 'nw-negative' : 'nw-positive') : '';
  const assetLabel = asset === 'BTC15M' ? 'BTC' : asset;
  const positionLabel = assetLabel + ' current position';
  const showBookTime = quoteStatus !== 'live' && valid(chartView.displayQuoteObservedAt);
  return <article className="nw-fleet-tile" style={{ '--asset-color': info.color }} aria-label={assetLabel + ' 15-minute bot'}>
    <header className="nw-fleet-tile-head">
      <div className="nw-fleet-ident"><span className="nw-fleet-mark">{info.mark}</span><h3>{assetLabel} <small>15m</small></h3></div>
      <FeedBadge mode={snapshot.feedIndicator || mode} updatedAt={snapshot.updatedAt} />
      {independentChart && <FeedBadge mode={chartView.feedIndicator} updatedAt={chartView.updatedAt} />}
      <div className="nw-fleet-total"><span>Realized PAPER</span><strong className={pnlClass(net)}>{signedCash(net)}</strong></div>
      <button type="button" className="nw-fleet-button nw-fleet-focus" onClick={onFocus} aria-label={focused ? 'Return to four charts' : 'Enlarge ' + assetLabel + ' chart'} title={focused ? 'Return to fleet' : 'Enlarge chart'}><Icon name={focused ? 'collapse' : 'expand'} size={16}/><span>{focused ? 'Fleet' : 'Focus'}</span></button>
    </header>
    <div className="nw-fleet-quotes" aria-label={assetLabel + ' contract and quote data'}>
      <div><small>Price</small><strong>{price(chartView.price)}</strong></div>
      <div><small>To beat</small><strong>{price(chartView.contract?.target)}</strong></div>
      <div><small>YES ask / bid</small><strong className="nw-positive">{cents(book.yes?.ask)} / {cents(book.yes?.bid)}</strong></div>
      <div><small>NO ask / bid</small><strong className="nw-negative">{cents(book.no?.ask)} / {cents(book.no?.bid)}</strong></div>
      <div><small>{contractClock.ended ? 'Ended' : 'Time left / close'}</small><strong>{countdown}</strong></div>
    </div>
    <div className="nw-fleet-book-label" title={showBookTime ? observed + ' at ' + clock(chartView.displayQuoteObservedAt) + ' ET' : observed}>
      <span>{observed}{showBookTime ? ' · ' + clock(chartView.displayQuoteObservedAt) + ' ET' : ''}</span>
      <span>EMA9 <i className="nw-fleet-ema9"/> EMA30 <i className="nw-fleet-ema30"/></span>
      <button type="button" onClick={() => chartRef.current?.toLive()} className="nw-fleet-follow">Follow</button>
    </div>
    <NautilusCanvas native={chartView.native} span={span} asset={asset} mode={chartView.mode || mode} television={false} chartRef={chartRef} compactChart={!focused} />
    <div className="nw-fleet-position">
      <button type="button" className="nw-fleet-position-toggle" onClick={onTogglePosition} aria-expanded={!collapsed} aria-label={(collapsed ? 'Expand ' : 'Minimize ') + positionLabel}>
        <span className="nw-fleet-position-label">Current position</span>
        {position ? <><strong className={position.side === 'YES' ? 'nw-positive' : 'nw-negative'}>{position.side} · {cents(position.entryPrice)}</strong><strong className={pnlClass(position.netPnl)}>{signedCash(position.netPnl)} · {percent(position.netReturnPct)}</strong></> : <span>{snapshot.status || 'Waiting for setup'}</span>}
        <Icon name="chevron" size={14} style={{ transform: collapsed ? 'none' : 'rotate(180deg)' }}/>
      </button>
      {!collapsed && <div className="nw-fleet-position-detail">
        {position ? <><span>Bid <b>{cents(position.currentBid)}</b></span><span>Qty <b>{valid(position.quantity) ? position.quantity.toLocaleString() : '—'}</b></span><span>{position.reason || 'PAPER position'}</span></> : <span>{snapshot.reason || 'No open bot position in this snapshot.'}</span>}
      </div>}
    </div>
  </article>;
}

export function FleetWorkspace({ snapshots = {}, chartSnapshots = {}, now = Date.now(), fullscreen = false, onRequestFullscreen, onFocusedAssetChange }) {
  const [focused, setFocused] = useState(null);
  const [collapsed, setCollapsed] = useState({});
  const [span, setSpan] = useState(3);
  const allCollapsed = FLEET_ASSETS.every(asset => collapsed[asset]);
  useEffect(() => { onFocusedAssetChange?.(focused); }, [focused, onFocusedAssetChange]);
  useEffect(() => {
    const escape = event => { if (event.key === 'Escape') setFocused(null); };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, []);
  return <div className="nw-workspace nw-fleet-view">
    <header className="nw-fleet-toolbar">
      <div><h2>THE NAUTILUS <span> / FLEET</span></h2><p>Four 15-minute bots · PAPER observation</p></div>
      <div className="nw-fleet-actions">
        <div className="nw-fleet-ranges" role="group" aria-label="Fleet chart history range">
          {[1,2,3].map(count => <button className="nw-fleet-button" key={count} type="button" aria-pressed={span === count} onClick={() => setSpan(count)}>{count * 15}m</button>)}
        </div>
        <button type="button" className="nw-fleet-button" aria-pressed={allCollapsed} onClick={() => setCollapsed(Object.fromEntries(FLEET_ASSETS.map(asset => [asset, !allCollapsed])))}>{allCollapsed ? 'Expand positions' : 'Minimize positions'}</button>
        <button type="button" className="nw-fleet-button" onClick={onRequestFullscreen}><Icon name={fullscreen ? 'collapse' : 'expand'} size={16}/>{fullscreen ? 'Exit full screen' : 'Full screen'}</button>
      </div>
    </header>
    <div className={'nw-fleet-grid' + (focused ? ' nw-fleet-focused' : '')}>
      {FLEET_ASSETS.filter(asset => !focused || asset === focused).map(asset => <FleetTile key={asset} asset={asset} snapshot={snapshots[asset]} chartSnapshot={chartSnapshots[asset]} span={span} now={now}
        collapsed={Boolean(collapsed[asset])} onTogglePosition={() => setCollapsed(old => ({ ...old, [asset]: !old[asset] }))} focused={focused === asset}
        onFocus={() => setFocused(old => old === asset ? null : asset)} />)}
    </div>
    <p className="nw-fleet-foot">Read-only PAPER feed · Fleet refreshes approximately every 6 seconds while visible. Open a bot room for practice, trade history and chat.</p>
  </div>;
}
