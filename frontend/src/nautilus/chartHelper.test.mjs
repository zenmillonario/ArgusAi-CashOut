import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { botChartIsCurrent, mergeChartHelper, startChartHelperPolling } from './chartHelper.mjs';
const source = await readFile(new URL('./snapshotAdapter.js', import.meta.url), 'utf8');
const { adaptNativeSnapshot, adaptChartHelper, accountMarks } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const at = 1800000000;
const clone = value => structuredClone(value);
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function helper() {
  return { role: 'MARKET_HELPER', state: 'live', history_version: 'v1', history_unchanged: false,
    snapshot: { mode: 'MARKET_HELPER_READONLY', readonly: true, server_now: at,
      asset: { symbol: 'BTC15M' }, run: { run_id: 'helper-1', role: 'CHART_HELPER', fresh: true, stopped: false, review: false },
      chart_helper: { adviser_only: true, execution_authority: false },
      market: { ticker: 'KXBTC15M-TEST', close_ts: at + 300, target: 50000, time: at, btc: 50100, fresh: true },
      quote: { ticker: 'KXBTC15M-TEST', source: 'KALSHI_PUBLIC_BOOK', fresh: true, valid_until: at + 3,
        yes_bid: .6, yes_ask: .61, no_bid: .39, no_ask: .4,
        last_verified: { ticker: 'KXBTC15M-TEST', verified_at: at, yes_bid: .6, yes_ask: .61, no_bid: .39, no_ask: .4 } },
      candles: [{ time: at - 60, close: 50090 }], emas: [{ time: at - 60, e9: 50080, e30: 50070 }], targets: [], quotes: [],
      positions: [], trades: [], accounting: {},
    },
  };
}
function bot() {
  const native = helper().snapshot;
  return { state: 'stale', receivedAt: new Date(at * 1000).toISOString(),
    snapshot: { ...native, mode: 'PAPER_ONLY', run: { ...native.run, role: undefined }, quote: { fresh: false } } };
}
function environment(initial = 'visible') {
  const listeners = new Set(), timers = new Map(); let next = 0;
  return {
    visibility: { visibilityState: initial,
      addEventListener: (_, listener) => listeners.add(listener), removeEventListener: (_, listener) => listeners.delete(listener) },
    listeners, timers,
    setTimer(callback, delay) { const id = ++next; timers.set(id, { callback, delay }); return id; },
    clearTimer(id) { timers.delete(id); },
    change(state) { this.visibility.visibilityState = state; for (const listener of [...listeners]) listener(); },
    tick() { const [id, timer] = timers.entries().next().value; timers.delete(id); timer.callback(); },
  };
}

test('quote expiry alone does not start an independent market fetch', () => {
  const feed = bot();
  assert.equal(botChartIsCurrent(feed, at), true);
  for (const mutate of [f => { f.snapshot.run.stopped = true; }, f => { f.snapshot.run.review = true; },
    f => { f.snapshot.market.fresh = false; }, f => { f.state = 'offline'; },
    f => { f.snapshot.market.time = at - 13; }, f => { f.snapshot.candles = []; }]) {
    const f = clone(feed); mutate(f); assert.equal(botChartIsCurrent(f, at), false);
  }
});

test('helper prices remain read-only even when all quote flags are fresh', () => {
  const packet = helper();
  const chart = adaptChartHelper(packet, 'BTC15M', at);
  assert.equal(chart.mode, 'helper'); assert.equal(chart.price, 50100);
  assert.equal(chart.displayQuotes.yes.ask, .61); assert.equal(chart.displayQuoteStatus, 'live');
  assert.equal(chart.quotes.yes.ask, null); assert.equal(chart.canPractice, false);
  const mistakenBot = adaptNativeSnapshot(packet.snapshot, 'BTC15M', { state: 'live', now: at });
  assert.equal(mistakenBot.canPractice, false);
  assert.equal(mistakenBot.quotes.yes.ask, null);
  const replayOverride = adaptNativeSnapshot(packet.snapshot, 'BTC15M', { mode: 'replay', now: at });
  assert.equal(replayOverride.canPractice, false);
  const account = { positions: [{ id: 'owned', asset: 'BTC15M', side: 'YES', contractId: 'KXBTC15M-TEST' }] };
  assert.deepEqual(accountMarks(account, { BTC15M: chart }, at), {});
  assert.equal(adaptChartHelper(packet, 'XRP', at), null);
});

test('unknown strike and contract stay unknown; stale helper keeps honest labels', () => {
  const packet = helper(); Object.assign(packet.snapshot.market, { ticker: null, target: null, close_ts: null });
  const chart = adaptChartHelper(packet, 'BTC15M', at);
  assert.deepEqual(chart.contract, { id: null, target: null, closeTime: null });
  assert.equal(chart.displayQuoteStatus, 'unavailable');
  assert.equal(adaptChartHelper(packet, 'BTC15M', at + 16).mode, 'helper-stale');
});

test('sampled current candle advances only the display clone and never completed history', () => {
  const packet = helper();
  packet.snapshot.candles[0].complete = true;
  packet.snapshot.history = { ema30_ready: true };
  packet.snapshot.market.e9 = 50080; packet.snapshot.market.e30 = 50070;
  packet.snapshot.observed_candle = { time: at, open: 50100, high: 50100, low: 50100, close: 50100,
    complete: false, quality: 'sampled', source: 'COINBASE_PUBLIC_TICK_SAMPLES',
    known_at: at, first_tick_at: at, last_tick_at: at, sample_count: 1 };
  const before = clone(packet);
  const view = adaptChartHelper(packet, 'BTC15M', at);
  assert.equal(view.native.candles.length, 2);
  assert.equal(view.native.candles.at(-1).complete, false);
  assert.equal(view.native.candles.at(-1).quality, 'sampled');
  assert.equal(view.native.emas.at(-1).basis, 'FORMING_ESTIMATE');
  assert.deepEqual(packet, before);
  assert.equal(packet.snapshot.candles.length, 1);
  for (const mutate of [p => { p.complete = true; }, p => { p.known_at = at + 1; },
    p => { p.last_tick_at = at + 1; }, p => { p.close = 50101; }, p => { p.time = at - 60; }]) {
    const bad = clone(packet); mutate(bad.snapshot.observed_candle);
    assert.equal(adaptChartHelper(bad, 'BTC15M', at).native.candles.length, 1);
  }
});

test('history deltas merge only the exact helper generation and history version', () => {
  const original = helper();
  const delta = helper(); delta.history_unchanged = true;
  delete delta.snapshot.candles; delete delta.snapshot.emas; delete delta.snapshot.targets;
  delta.snapshot.market.btc = 50105;
  const merged = mergeChartHelper(original, delta, 'BTC15M');
  assert.deepEqual(merged.snapshot.candles, original.snapshot.candles);
  assert.equal(merged.snapshot.market.btc, 50105);
  assert.equal(original.snapshot.market.btc, 50100);
  assert.equal(mergeChartHelper(null, delta, 'BTC15M'), null);
  const newGeneration = clone(delta); newGeneration.snapshot.run.run_id = 'helper-2';
  assert.equal(mergeChartHelper(original, newGeneration, 'BTC15M'), original);
  const wrongVersion = clone(delta); wrongVersion.history_version = 'v2';
  assert.equal(mergeChartHelper(original, wrongVersion, 'BTC15M'), original);
  const freshGeneration = helper(); freshGeneration.snapshot.run.run_id = 'helper-2';
  freshGeneration.snapshot.candles = [{ time: at, close: 50105 }];
  assert.deepEqual(mergeChartHelper(original, freshGeneration, 'BTC15M').snapshot.candles, freshGeneration.snapshot.candles);
});

test('helper merge cannot import bot inventory and rejects backward packets', () => {
  const original = helper(), injected = helper();
  injected.snapshot.positions = [{ side: 'YES', qty: 100 }]; injected.snapshot.trades = [{}]; injected.snapshot.accounting = { realized_net: 100 };
  const merged = mergeChartHelper(original, injected, 'BTC15M');
  assert.deepEqual(merged.snapshot.positions, []); assert.deepEqual(merged.snapshot.trades, []); assert.deepEqual(merged.snapshot.accounting, {});
  const backwards = helper(); backwards.snapshot.server_now = at - 1;
  assert.equal(mergeChartHelper(original, backwards, 'BTC15M'), original);
  const botPacket = helper(); botPacket.snapshot.mode = 'PAPER_ONLY';
  assert.equal(mergeChartHelper(original, botPacket, 'BTC15M'), original);
});

test('hidden viewers make zero requests; visible helper uses deltas and releases on hide', async () => {
  const env = environment('hidden'), calls = []; let stored;
  const stop = startChartHelperPolling({ ...env, assets: ['BTC15M'], viewerId: 'view-1', now: () => at,
    getBotFeed: () => ({ state: 'offline' }), getHelper: () => stored,
    request: async (path, options) => { calls.push({ path, options }); return helper(); },
    acceptHelper: (_, packet) => { stored = mergeChartHelper(stored, packet, 'BTC15M'); },
  });
  assert.equal(calls.length, 0);
  env.change('visible'); await flush();
  assert.equal(calls.length, 1); assert.equal(calls[0].options.method, 'POST');
  assert.equal([...env.timers.values()][0].delay, 6000);
  env.tick(); await flush();
  assert.equal(JSON.parse(calls[1].options.body).history_version, 'v1');
  env.change('hidden'); await flush();
  assert.equal(calls[2].options.method, 'DELETE'); assert.equal(env.timers.size, 0);
  stop(); assert.equal(calls.length, 3); assert.equal(env.listeners.size, 0);
});

test('bot recovery releases helper and preserves the bot feed unchanged', async () => {
  const env = environment(), calls = [], feed = bot(); feed.snapshot.run.stopped = true;
  const before = clone(feed);
  const stop = startChartHelperPolling({ ...env, assets: ['BTC15M'], viewerId: 'view-1', now: () => at,
    getBotFeed: () => feed, getHelper: () => null, acceptHelper: () => {},
    request: async (path, options) => { calls.push({ path, options }); return helper(); },
  });
  await flush(); assert.deepEqual(feed, before);
  feed.snapshot.run.stopped = false; env.tick(); await flush();
  assert.deepEqual(calls.map(c => c.options.method), ['POST', 'DELETE']);
  env.tick(); await flush(); assert.equal(calls.length, 2); stop();
});

test('switching rooms aborts in-flight helper and never accepts its late response', async () => {
  const env = environment(), calls = [], accepted = []; let finish;
  const stop = startChartHelperPolling({ ...env, assets: ['BTC15M'], viewerId: 'view-1', now: () => at,
    getBotFeed: () => ({ state: 'offline' }), getHelper: () => null, acceptHelper: (...args) => accepted.push(args),
    request: (path, options) => {
      calls.push({ path, options });
      return options.method === 'POST' ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({});
    },
  });
  stop(); assert.equal(calls[0].options.signal.aborted, true);
  finish(helper()); await flush();
  assert.equal(accepted.length, 0); assert.equal(env.timers.size, 0);
  assert.equal(calls[1].options.method, 'DELETE');
});
