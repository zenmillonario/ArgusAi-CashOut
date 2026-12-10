import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { configureLookingGlassDisplay } from './lookingGlassDisplay.mjs';

// Exercise the actual app adapter and shipped native chart, not a substitute
// renderer. No venue, backend, account, or browser network access is involved.
const adapterSource = readFileSync(new URL('./snapshotAdapter.js', import.meta.url), 'utf8');
const { adaptNativeSnapshot, adaptChartHelper } = await import(`data:text/javascript;base64,${Buffer.from(adapterSource).toString('base64')}`);
const chartSource = readFileSync(new URL('../../public/nautilus-chart.js', import.meta.url), 'utf8');
const AT = 1800000000;
const clone = value => JSON.parse(JSON.stringify(value));

function chart() {
  const sandbox = {
    window: { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) },
    document: { addEventListener() {}, removeEventListener() {}, hidden: false },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    localStorage: { getItem: () => null, setItem() {} },
  };
  vm.runInNewContext(chartSource, sandbox);
  const c = new sandbox.window.NautilusChart({
    getContext: () => ({}), parentElement: {},
    style: { setProperty() {} }, addEventListener() {}, removeEventListener() {},
  }, { classList: { add() {}, remove() {} } }, () => {});
  configureLookingGlassDisplay(c, 'BTC15M', () => AT);
  return c;
}

function packet() {
  const ticker = 'KXBTC15M-26DEC091915-15', price = 50200, ema = 50232;
  const candles = Array.from({ length: 45 }, (_, i) => ({
    time: AT - (45 - i) * 60, open: price + 45 - i,
    high: price + 50 - i, low: price + 40 - i,
    close: price + 45 - i, complete: true, known_at: AT - (44 - i) * 60,
  }));
  const points = Array.from({ length: 16 }, (_, i) => ({
    time: AT + i * 60, btc: price - i * 5, e9: ema - i * 4,
  }));
  return {
    mode: 'PAPER_ONLY', readonly: true, server_now: AT,
    application: { engine_version: '0.0.11.59_EDGE_BURST_DIRECTIONAL_PAPER_ONLY' },
    asset: { symbol: 'BTC15M' },
    run: { run_id: 'SYNTHETIC_GLASS_01159', fresh: true, stopped: false, review: false, updated: AT },
    market: { ticker, time: AT, fresh: true, btc: price, e9: ema, e30: 50340,
      close_ts: AT + 300, target: 50432.86 },
    quote: { ticker, source: 'KALSHI_PUBLIC_BOOK', fresh: true, valid_until: AT + 3,
      yes_bid: .01, yes_ask: .011, no_bid: .989, no_ask: .99,
      last_verified: { ticker, verified_at: AT, yes_bid: .01, yes_ask: .011, no_bid: .989, no_ask: .99 } },
    candles, emas: candles.map(b => ({ time: b.time, e9: b.close + 20, e30: b.close + 100 })),
    positions: [], trades: [], quotes: [], targets: [],
    health: { physical: { status: 'CURRENT', updated: AT } },
    looking_glass: {
      version: 'LOOKING_GLASS_V3_ROLLING_PHYSICAL', status: 'PARTIAL',
      ticker, source_ts: AT, close_ts: AT + 300, valid_until: AT + 3,
      execution_authority: false, probabilities_calibrated: false,
      horizon_mode: 'ROLLING_PHYSICAL', projection_scope: 'BTC_EMA9_PHYSICAL_ONLY',
      horizon_seconds: 900, horizon_end_ts: AT + 900,
      paths: [{ id: 'RECORDED_COMPARISON', conditional: true, execution_authority: false,
        family: 'CONTINUATION', points }], active_pattern: null, research: { as_issued: [] },
    },
  };
}

test('valid underlying paths remain visible when an executable quote expires', () => {
  const p = packet();
  p.quote.fresh = false; p.quote.valid_until = AT - 1;
  const adapted = adaptNativeSnapshot(p, 'BTC15M', {
    state: 'stale', receivedAt: new Date(AT * 1000).toISOString(), now: AT,
  });
  assert.equal(adapted.mode, 'stale');
  assert.equal(adapted.canPractice, false);
  assert.equal(adapted.quotes.yes.bid, null);
  const c = chart(); c.setData(adapted.native);
  assert.equal(c.scenarioView().status, 'PARTIAL');
  assert.equal(c.scenarioView().paths.length, 1);
  assert.equal(p.quote.valid_until, AT - 1);
});

test('observing mode can show valid paths without authorizing practice', () => {
  const p = packet(); p.quote.fresh = false; p.quote.valid_until = null;
  const adapted = adaptNativeSnapshot(p, 'BTC15M', { state: 'observing', now: AT });
  assert.equal(adapted.mode, 'observing'); assert.equal(adapted.canPractice, false);
  const c = chart(); c.setData(adapted.native);
  assert.equal(c.scenarioView().status, 'PARTIAL');
});

test('wall time ages retained paths without a new packet or renewed validity', () => {
  const p = packet(), c = chart(), issued = JSON.stringify(p.looking_glass.paths);
  let now = AT; configureLookingGlassDisplay(c, 'BTC15M', () => now); c.setData(p);
  assert.equal(c.scenarioView().status, 'PARTIAL');
  now = AT + 4;
  assert.equal(c.scenarioView().status, 'STALE');
  assert.equal(c.scenarioView().retained, true);
  assert.match(c.scenarioView().reason, /not live/);
  assert.equal(JSON.stringify(c.scenarioView().paths), issued);
  assert.equal(p.looking_glass.valid_until, AT + 3);
  now = AT + 901;
  assert.equal(c.scenarioView().status, 'EXPIRED');
  assert.equal(JSON.stringify(c.scenarioView().paths), issued);
});

test('archived review hides current forecasts and inspection labels original issue', () => {
  const p = packet(), c = chart(); c.setData(p);
  c.selected = { entry_ts: AT - 120 };
  assert.equal(c.scenarioView().status, 'INSPECTING');
  assert.match(c.scenarioView().reason, /not an entry-time forecast/);
  const reviewed = clone(p); reviewed.run.review = true; c.setData(reviewed);
  assert.equal(c.scenarioView().status, 'REVIEW');
  assert.equal(c.scenarioView().paths.length, 0);
});

test('stopped sources keep only a labeled stale issue', () => {
  const p = packet(); p.run.stopped = true;
  const c = chart(); c.setData(p);
  assert.equal(c.scenarioView().status, 'STALE');
  assert.equal(c.scenarioView().retained, true);
});

test('invalid or missing horizons and mismatched contracts cannot create paths', () => {
  for (const mutate of [
    p => { p.looking_glass.horizon_end_ts += 60; },
    p => { delete p.looking_glass.horizon_end_ts; },
    p => { p.looking_glass.ticker = 'WRONG_CONTRACT'; },
    p => { p.looking_glass.execution_authority = true; },
    p => { p.looking_glass.paths[0].points[0].btc += 10; },
    p => { p.looking_glass = null; },
  ]) {
    const p = packet(); mutate(p); const c = chart(); c.setData(p);
    assert.equal(c.scenarioView().status, 'UNAVAILABLE');
    assert.equal(c.scenarioView().paths.length, 0);
  }
});

test('a new run clears old paths and hourly BTC keeps its existing no-15m-path display', () => {
  const c = chart(), p = packet(); c.setData(p);
  const newer = clone(p); newer.run.run_id = 'OTHER_RUN'; newer.looking_glass = null; c.setData(newer);
  assert.equal(c.scenarioView().paths.length, 0);
  c.setData(p); configureLookingGlassDisplay(c, 'BTC', () => AT);
  assert.equal(c.scenarioView().status, 'OFF');
});

test('the React wrapper uses display configuration on mount and refresh with timer cleanup', () => {
  const source = readFileSync(new URL('./BotWorkspace.js', import.meta.url), 'utf8');
  assert.match(source, /configureLookingGlassDisplay\(chart, asset\)/);
  assert.match(source, /configureLookingGlassDisplay\(chartRef\.current, asset\)/);
  assert.doesNotMatch(source, /showLookingGlass\s*=\s*mode\s*===\s*['"]live['"]/);
  assert.match(source, /return \(\) => window\.clearInterval\(timer\)/);
});

test('independent helper renders actual historical paths while the bot is stopped', () => {
  const p = packet(); p.mode = 'MARKET_HELPER_READONLY';
  p.run.role = 'CHART_HELPER'; p.run.run_id = 'HELPER_GENERATION_1';
  p.chart_helper = { adviser_only: true, execution_authority: false };
  const helper = adaptChartHelper({ role: 'MARKET_HELPER', state: 'live', snapshot: p }, 'BTC15M', AT);
  assert.equal(helper.mode, 'helper'); assert.equal(helper.canPractice, false);
  const c = chart(); c.setData(helper.native);
  assert.equal(c.scenarioView().status, 'PARTIAL');
  assert.equal(c.scenarioView().paths.length, 1);
  assert.equal(c.data.mode, 'MARKET_HELPER_READONLY');
});
