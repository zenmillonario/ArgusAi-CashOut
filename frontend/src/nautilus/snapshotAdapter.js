// Display five rooms; historical DOGE member data stays on the backend.
export const BOT_ASSETS = ['BTC', 'BTC15M', 'ETH', 'SOL', 'XRP'];
export const ASSET_NAMES = { BTC: 'Bitcoin · 1 hour', BTC15M: 'Bitcoin · 15 minutes', ETH: 'Ethereum', SOL: 'Solana', XRP: 'XRP' };
const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const iso = seconds => Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null;

// Execution assumptions describe the bot's simulated inventory only. They
// never make a native quote fresh or authorize a member's practice fill.
function paperExecution(record) {
  const mark = record?.last_verified_mark;
  const modeled = (record?.execution_model === 'FULL_BUDGET_QUOTE_01158'
    && record?.modeled_liquidity === true)
    || (mark?.source === 'PAPER_QUOTE_MODEL_01158'
      && mark?.execution_model === 'FULL_BUDGET_QUOTE_01158'
      && mark?.modeled_liquidity === true);
  return {
    executionModel: modeled ? 'FULL_BUDGET_QUOTE_01158' : record?.execution_model ?? null,
    modeledLiquidity: modeled,
    liquidityVerified: modeled ? false : record?.liquidity_verified === true,
    markSource: typeof mark?.source === 'string' ? mark.source : null,
    executionNote: modeled ? 'Observed quote; zero slippage assumed; depth not verified' : null,
  };
}

// The stream can be connected while its executable quote expires between
// 3-second browser polls. This is PRESENTATION only: it never extends a quote
// deadline or turns a stale bid/ask into a practice fill.
export function recentlyPublishedPaper(native, receivedAt, now = Date.now() / 1000) {
  const received = typeof receivedAt === 'string' ? Date.parse(receivedAt) / 1000 : NaN;
  const source = number(native?.server_now);
  const run = native?.run;
  const recent = value => Number.isFinite(value) && value > 0 && now - value >= -2 && now - value <= 12;
  return native?.mode === 'PAPER_ONLY' && native.readonly === true
    && run?.fresh === true && run.stopped === false && run.review === false
    && recent(received) && recent(source);
}

function quoteDisplay(market, quote, { current, replay, presentation, now }) {
  const unavailable = {
    displayQuotes: { yes: { bid: null, ask: null }, no: { bid: null, ask: null } },
    displayQuoteStatus: 'unavailable', displayQuoteObservedAt: null,
  };
  const verified = quote.last_verified;
  const observed = number(verified?.verified_at), close = number(market.close_ts);
  // This is a display-only record from one native book observation. Receipt
  // time, an earlier contract, or the opposite side cannot fill missing data.
  if (typeof market.ticker !== 'string' || !market.ticker.trim()
    || quote.ticker !== market.ticker || verified?.ticker !== market.ticker
    || quote.source !== 'KALSHI_PUBLIC_BOOK'
    || number(now) === null || now <= 0 || observed === null || observed <= 0
    || close === null || close <= 0 || observed >= close
    || !Number.isFinite(new Date(observed * 1000).getTime())
    || !Number.isFinite(new Date(close * 1000).getTime())
    // Match the server's bounded source-clock allowance; never renew expiry.
    || observed > now + 2 || (!replay && close <= now)) return unavailable;
  const displayQuotes = {};
  let hasPrice = false;
  for (const side of ['yes', 'no']) {
    const values = {
      bid: verified[side + '_bid'], ask: verified[side + '_ask'],
    };
    const prices = {};
    for (const kind of ['bid', 'ask']) {
      const value = values[kind];
      if (value != null && (number(value) === null || value < 0 || value > 1)) return unavailable;
      prices[kind] = value ?? null;
      if (value != null) hasPrice = true;
    }
    if (prices.bid !== null && prices.ask !== null && prices.bid > prices.ask) return unavailable;
    displayQuotes[side] = prices;
  }
  if (!hasPrice) return unavailable;
  return {
    displayQuotes,
    displayQuoteStatus: replay ? 'recorded' : current ? 'live' : presentation === 'offline' ? 'offline' : 'delayed',
    displayQuoteObservedAt: observed,
  };
}

/** Present native recorded values unchanged. A stale quote is never a live practice mark. */
export function adaptNativeSnapshot(native, asset, { state = 'offline', mode, receivedAt, now = Date.now() / 1000 } = {}) {
  if (!BOT_ASSETS.includes(asset)) throw new Error('Unsupported bot asset.');
  if (native?.asset?.symbol && native.asset.symbol !== asset) throw new Error('The bot feed asset does not match this tab.');
  const m = native?.market || {}, q = native?.quote || {};
  const feedConnected = recentlyPublishedPaper(native, receivedAt, now);
  const current = native?.mode === 'PAPER_ONLY' && native?.readonly === true
    && state === 'live' && native?.run?.stopped === false && native?.run?.review === false
    && native?.run?.fresh === true && m.fresh === true && q.fresh === true
    && number(q.valid_until) !== null && q.valid_until >= now
    && number(m.close_ts) !== null && m.close_ts > now;
  // Only an explicit preview override permits practice against recorded quotes.
  // A stopped/review packet arriving through the member API remains view-only.
  const explicitReplay = mode === 'replay' && native?.mode !== 'MARKET_HELPER_READONLY';
  const presentation = mode || (native?.run?.review ? 'replay' : !native || native.run?.stopped || state === 'offline' ? 'offline' : current ? 'live' : state === 'observing' ? 'observing' : 'stale');
  const replay = presentation === 'replay';
  const replayQuote = replay && q.last_verified?.ticker === m.ticker ? q.last_verified : q;
  const quotes = Object.fromEntries(['yes', 'no'].map(side => [side, {
    bid: current || replay ? number((replay ? replayQuote : q)[side + '_bid']) : null,
    ask: current || replay ? number((replay ? replayQuote : q)[side + '_ask']) : null,
  }]));
  const openPositions = (Array.isArray(native?.positions) ? native.positions : []).filter(position =>
    position && position.closed !== true && (number(position.remaining_qty) ?? number(position.qty) ?? 0) > 0);
  const p = openPositions.find(position => position.ticker === m.ticker) || openPositions[0];
  const mark = p?.last_verified_mark || {};
  const execution = paperExecution(p);
  const verifiedPnl = current && p?.mark_valid ? number(p.open_net_pnl) : number(p?.display_net_pnl) ?? number(mark.net_pnl);
  const verifiedRoi = current && p?.mark_valid ? number(p.open_net_roi) : number(p?.display_net_roi) ?? number(mark.net_roi);
  const position = p ? {
    side: p.side, quantity: p.remaining_qty ?? p.qty, entryPrice: number(p.entry_ask),
    currentBid: current && p.ticker === m.ticker ? quotes[p.side?.toLowerCase()]?.bid : null,
    netPnl: verifiedPnl, netReturnPct: verifiedRoi, ticker: p.ticker,
    ...execution,
    reason: execution.modeledLiquidity
      ? `${current && p.mark_valid ? 'Modeled PAPER position' : 'Last recorded modeled PAPER position'} · ${execution.executionNote}`
      : current && p.mark_valid ? 'Verified PAPER position' : 'Last recorded PAPER position',
  } : null;
  const trades = [...(native?.trades || [])].filter(t => number(t.exit_ts) !== null).slice(-5).map(t => ({
    id: t.key || String(t.trade_id), side: t.side, entryPrice: number(t.entry_ask), exitPrice: number(t.exit_bid),
    netPnl: number(t.net_pnl) ?? number(t.net_profit) ?? number(t.realized_net),
    netReturnPct: number(t.net_roi) ?? number(t.net_return_pct), closedAt: iso(t.exit_ts),
    ...paperExecution(t), nativeTrade: t,
  }));
  return {
    asset, symbol: asset, name: ASSET_NAMES[asset], mode: presentation,
    feedIndicator: feedConnected && !replay ? 'connected' : presentation,
    status: replay ? 'RECORDED PAPER' : feedConnected ? (position ? 'POSITION OPEN' : 'OBSERVING') : current ? (position ? 'POSITION OPEN' : 'OBSERVING') : presentation === 'observing' ? 'OBSERVING · WAIT' : presentation === 'stale' ? 'FEED DELAYED' : 'AWAITING FEED',
    reason: replay ? (explicitReplay ? 'Historical observation · practice uses recorded quotes' : 'Historical observation · practice needs a live quote') : feedConnected ? 'PAPER feed connected · practice requires a fresh verified quote' : current ? 'Nautilus PAPER feed connected' : presentation === 'observing' ? 'PAPER candles current · Commander WAIT · no selected executable quote' : presentation === 'stale' ? 'Feed delayed · practice waits for a fresh quote' : 'Connect the PAPER publisher to see this bot here.',
    updatedAt: iso(m.time) || receivedAt || null, price: number(m.btc),
    contract: { id: m.ticker || null, closeTime: iso(m.close_ts), target: number(m.target) },
    quotes, position, trades, native: native || null,
    ...quoteDisplay(m, q, { current, replay, presentation, now }),
    canPractice: current || explicitReplay,
    practiceMode: explicitReplay ? 'replay' : current ? 'live' : 'unavailable',
    quoteValidUntil: number(q.valid_until), feePolicy: 'Fees excluded',
  };
}

/** Independent market observations feed only the chart and its price header. */
export function adaptChartHelper(packet, asset, now = Date.now() / 1000) {
  const native = packet?.snapshot;
  if (packet?.role !== 'MARKET_HELPER' || native?.mode !== 'MARKET_HELPER_READONLY'
    || native.readonly !== true || native.asset?.symbol !== asset
    || native.run?.role !== 'CHART_HELPER' || native.chart_helper?.adviser_only !== true
    || native.chart_helper.execution_authority !== false
    || !Array.isArray(native.candles) || !native.candles.length) return null;
  const m = native.market || {}, q = native.quote || {};
  const fresh = packet.state === 'live' && native.run.fresh === true && m.fresh === true
    && number(m.time) !== null && now >= m.time - 2 && now - m.time <= 15
    && number(native.server_now) !== null && now >= native.server_now - 2 && now - native.server_now <= 15;
  const currentQuote = fresh && q.fresh === true && number(q.valid_until) !== null
    && q.valid_until >= now && number(m.close_ts) !== null && m.close_ts > now;
  // A REST completed minute must not be stretched into the current minute.
  // The helper supplies a separate, explicitly sampled partial candle made
  // only from ticks actually observed while a viewer was present. It belongs
  // to this display clone, never the cached completed-history/model inputs.
  const partial = native.observed_candle;
  const last = native.candles.at(-1);
  const sampled = partial?.complete === false && partial.quality === 'sampled'
    && partial.source === 'COINBASE_PUBLIC_TICK_SAMPLES'
    && number(partial.time) !== null && partial.time % 60 === 0
    && number(partial.last_tick_at) !== null && partial.last_tick_at === m.time
    && m.time >= partial.time && m.time < partial.time + 60
    && number(partial.first_tick_at) !== null && partial.first_tick_at >= partial.time
    && partial.first_tick_at <= partial.last_tick_at
    && Number.isInteger(partial.sample_count) && partial.sample_count >= 1
    && number(partial.known_at) !== null && partial.known_at >= partial.last_tick_at
    && partial.known_at <= native.server_now && partial.time > last.time
    && ['open', 'high', 'low', 'close'].every(key => number(partial[key]) !== null)
    && partial.low > 0 && partial.low <= Math.min(partial.open, partial.close)
    && partial.high >= Math.max(partial.open, partial.close) && partial.close === m.btc;
  const chartNative = { ...native, positions: [], trades: [], accounting: {} };
  if (sampled) {
    chartNative.candles = [...native.candles, { ...partial }];
    if (last.complete === true && m.time >= last.time + 60 && m.time < last.time + 120
      && native.history?.ema30_ready === true
      && number(m.e9) !== null && m.e9 > 0 && number(m.e30) !== null && m.e30 > 0) {
      chartNative.emas = [...(native.emas || []), { time: partial.time, e9: m.e9, e30: m.e30,
        basis: 'FORMING_ESTIMATE', known_at: partial.known_at }];
    }
  }
  return {
    asset, symbol: asset, name: ASSET_NAMES[asset], mode: fresh ? 'helper' : 'helper-stale',
    feedIndicator: fresh ? 'helper' : 'helper-stale',
    status: fresh ? 'LIVE CHART HELPER' : 'CHART HELPER DELAYED',
    reason: 'Independent market chart · bot records remain separate',
    updatedAt: iso(m.time), price: number(m.btc),
    contract: { id: m.ticker || null, closeTime: iso(m.close_ts), target: number(m.target) },
    quotes: { yes: { bid: null, ask: null }, no: { bid: null, ask: null } },
    ...quoteDisplay(m, q, { current: currentQuote, replay: false, presentation: 'stale', now }),
    position: null, trades: [], canPractice: false, practiceMode: 'unavailable', quoteValidUntil: null,
    native: chartNative,
  };
}

export function accountMarks(account, snapshots, now = Date.now() / 1000) {
  return Object.fromEntries((account?.positions || []).flatMap(position => {
    const snapshot = snapshots[position.asset];
    const bid = snapshot?.quotes?.[position.side.toLowerCase()]?.bid;
    const current = snapshot?.practiceMode === 'replay' || (snapshot?.practiceMode === 'live'
      && Number.isFinite(snapshot.quoteValidUntil) && snapshot.quoteValidUntil >= now
      && Date.parse(snapshot.contract?.closeTime) / 1000 > now);
    return current && snapshot?.contract?.id === position.contractId && Number.isFinite(bid) ? [[position.id, { bid, fee: 0 }]] : [];
  }));
}
