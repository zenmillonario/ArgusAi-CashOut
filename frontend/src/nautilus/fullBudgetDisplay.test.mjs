import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('./snapshotAdapter.js', import.meta.url), 'utf8');
const { adaptNativeSnapshot, accountMarks } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const now = 1800000000;
const model = { execution_model: 'FULL_BUDGET_QUOTE_01158', modeled_liquidity: true, liquidity_verified: false };
const packet = () => ({
  mode: 'PAPER_ONLY', readonly: true, server_now: now, asset: { symbol: 'BTC15M' },
  run: { stopped: false, review: false, fresh: true, ...model },
  market: { ticker: 'KXBTC15M-TEST', fresh: true, close_ts: now + 300, time: now, btc: 50000 },
  quote: { ticker: 'KXBTC15M-TEST', source: 'KALSHI_PUBLIC_BOOK', fresh: true,
    valid_until: now + 3, yes_bid: .17, yes_ask: .18, no_bid: .82, no_ask: .83 },
  positions: [{ ticker: 'KXBTC15M-TEST', side: 'YES', qty: 131, entry_ask: .18,
    entry_basis: 24.94, closed: false, mark_valid: true, open_net_pnl: -3.97,
    open_net_roi: -15.9182, display_net_pnl: -3.97, display_net_roi: -15.9182,
    last_verified_mark: { source: 'PAPER_QUOTE_MODEL_01158', bid: .17, net_pnl: -3.97, ...model }, ...model }],
});

test('full-budget position retains exact quantity, observed bid and modeled P&L with an honest label', () => {
  const native = packet(), original = structuredClone(native);
  const view = adaptNativeSnapshot(native, 'BTC15M', { state: 'live', now });
  assert.equal(view.position.quantity, 131);
  assert.equal(view.position.currentBid, .17);
  assert.equal(view.position.netPnl, -3.97);
  assert.equal(view.position.modeledLiquidity, true);
  assert.equal(view.position.liquidityVerified, false);
  assert.equal(view.position.markSource, 'PAPER_QUOTE_MODEL_01158');
  assert.match(view.position.reason, /^Modeled PAPER position/);
  assert.match(view.position.reason, /zero slippage assumed; depth not verified/);
  assert.equal(view.canPractice, true, 'an independently current native quote retains existing practice eligibility');
  assert.deepEqual(native, original);
});

test('expired modeled marks keep a recorded label and cannot revive a practice bid', () => {
  const native = packet();
  const view = adaptNativeSnapshot(native, 'BTC15M', { state: 'live', now: now + 4 });
  assert.equal(view.position.currentBid, null);
  assert.equal(view.position.netPnl, -3.97);
  assert.match(view.position.reason, /^Last recorded modeled PAPER position/);
  assert.equal(view.canPractice, false);
  assert.equal(view.practiceMode, 'unavailable');
  const account = { positions: [{ id: 'member', asset: 'BTC15M', contractId: 'KXBTC15M-TEST', side: 'YES' }] };
  assert.deepEqual(accountMarks(account, { BTC15M: view }, now + 4), {});
});

test('stopped, review and old-contract modeled inventory never gets a current bid', () => {
  for (const kind of ['stopped', 'review', 'contract']) {
    const native = packet();
    if (kind === 'contract') native.positions[0].ticker = 'KXBTC15M-OLD';
    else native.run[kind] = true;
    const view = adaptNativeSnapshot(native, 'BTC15M', { state: 'live', now });
    assert.equal(view.position.currentBid, null, kind);
    assert.equal(view.position.modeledLiquidity, true);
    if (kind !== 'contract') assert.equal(view.canPractice, false);
  }
});

test('record-level model evidence is required; a run flag never relabels an older native position', () => {
  const native = packet();
  delete native.positions[0].execution_model;
  delete native.positions[0].modeled_liquidity;
  native.positions[0].last_verified_mark = { source: 'KALSHI_NATIVE_BOOK' };
  const view = adaptNativeSnapshot(native, 'BTC15M', { state: 'live', now });
  assert.equal(view.position.modeledLiquidity, false);
  assert.equal(view.position.reason, 'Verified PAPER position');
  assert.equal(view.position.executionNote, null);
});

test('explicit model mark metadata is recognized even when row metadata is absent', () => {
  const native = packet();
  delete native.positions[0].execution_model;
  delete native.positions[0].modeled_liquidity;
  const view = adaptNativeSnapshot(native, 'BTC15M', { state: 'live', now });
  assert.equal(view.position.modeledLiquidity, true);
  assert.equal(view.position.liquidityVerified, false);
});

test('closed modeled trades retain model disclosure without changing recorded settlement or sale results', async () => {
  const native = packet();
  native.trades = [{ ...native.positions[0], key: 'PAPER:1', closed: true, exit_ts: now - 2,
    exit_bid: 0, net_pnl: -24.94, net_roi: -100, exit_type: 'OFFICIAL_SETTLEMENT' }];
  const view = adaptNativeSnapshot(native, 'BTC15M', { state: 'live', now });
  assert.equal(view.trades[0].modeledLiquidity, true);
  assert.equal(view.trades[0].exitPrice, 0);
  assert.equal(view.trades[0].netPnl, -24.94);
  assert.equal(view.trades[0].nativeTrade.exit_type, 'OFFICIAL_SETTLEMENT');
  const workspace = await readFile(new URL('./BotWorkspace.js', import.meta.url), 'utf8');
  assert.match(workspace, /trade\.modeledLiquidity \? ' · MODEL'/);
  assert.match(workspace, /title=\{trade\.executionNote \|\| undefined\}/);
});
