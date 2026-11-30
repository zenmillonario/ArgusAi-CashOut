import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Match the existing Node/CRA test convention without changing package type.
const adapterSource = await readFile(new URL('./snapshotAdapter.js', import.meta.url), 'utf8');
const { adaptNativeSnapshot, recentlyPublishedPaper } =
  await import(`data:text/javascript;base64,${Buffer.from(adapterSource).toString('base64')}`);

const now = 1900000000;
const ticker = 'KXBTC15M-26NOV292100';
const verified = { ticker, verified_at: now,
  yes_bid: .18, yes_ask: .20, no_bid: .79, no_ask: .81 };
const source = () => ({
  mode: 'PAPER_ONLY', readonly: true, server_now: now,
  run: { run_id: 'PAPER_TEST', fresh: true, stopped: false, review: false },
  asset: { symbol: 'BTC15M' },
  market: { time: now, ticker, btc: 60300, close_ts: now + 120, fresh: true },
  quote: { ticker, source: 'KALSHI_PUBLIC_BOOK', fresh: true,
    valid_until: now + 2, ...verified, last_verified: { ...verified } },
  candles: [], positions: [], trades: []
});
const receivedAt = new Date(now * 1000).toISOString();

test('live PAPER feed badge and helper stay stable across 3-second quote expiry', () => {
  const packet = source();
  const before = adaptNativeSnapshot(packet, 'BTC15M', { state: 'live', receivedAt, now });
  const after = adaptNativeSnapshot(packet, 'BTC15M',
    { state: 'stale', receivedAt, now: now + 3.2 });
  assert.equal(before.feedIndicator, 'connected');
  assert.equal(after.feedIndicator, 'connected');
  assert.equal(before.status, after.status);
  assert.equal(before.reason, after.reason);
  assert.equal(before.canPractice, true);
  assert.equal(after.canPractice, false);
  assert.equal(after.practiceMode, 'unavailable');
  assert.deepEqual(after.quotes, { yes: { bid: null, ask: null }, no: { bid: null, ask: null } });
  // Latest recorded book is visible as history but never returned as a buy ask.
  assert.deepEqual(after.displayQuotes, before.displayQuotes);
  assert.equal(after.displayQuoteStatus, 'delayed');
  assert.equal(after.displayQuoteObservedAt, now);
});

test('a genuinely stopped, old or untrusted feed cannot appear connected', () => {
  const stale = source();
  const timeExpired = adaptNativeSnapshot(stale, 'BTC15M',
    { state: 'stale', receivedAt, now: now + 13 });
  assert.equal(timeExpired.feedIndicator, 'stale');
  assert.equal(timeExpired.canPractice, false);
  const stopped = source();
  stopped.run.stopped = true;
  assert.equal(recentlyPublishedPaper(stopped, receivedAt, now), false);
  const untrusted = source();
  untrusted.readonly = false;
  assert.equal(recentlyPublishedPaper(untrusted, receivedAt, now), false);
  const future = source();
  future.server_now = now + 10;
  assert.equal(recentlyPublishedPaper(future, receivedAt, now), false);
});

test('practice helper and slot remain mounted but purchase gate is not relaxed', async () => {
  const workspace = await readFile(new URL('./BotWorkspace.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('./nautilus.css', import.meta.url), 'utf8');
  assert.match(workspace, /const canBuy = !busy && !disabledReason && onBuyPractice && purchase\.quantity > 0/);
  assert.match(workspace, /const missingAsk = purchase\.error === 'Waiting for an available ask quote\.'/);
  assert.match(workspace, /className="nw-practice-hint" aria-live="off">\{quoteHint\}/);
  assert.match(workspace, /<FeedBadge mode=\{snapshot\.feedIndicator \|\| mode\}/);
  assert.match(css, /\.nw-cockpit \.nw-practice-hint \{[^}]*min-height:/s);
  assert.match(css, /\.nw-cockpit \.nw-practice-buy:disabled/);
});
