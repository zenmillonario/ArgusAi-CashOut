import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  roomLayoutStorageKey, defaultRoomLayout, readRoomLayout,
  saveRoomLayout, currentPaperEntrySignal, shouldRevealNewEntry,
} from './roomLayout.mjs';

const now = 1900000000;
const ticker = 'KXBTC15M-26NOV292100';
const source = () => ({
  native: {
    mode: 'PAPER_ONLY', readonly: true, server_now: now,
    run: { run_id: 'PAPER_NATIVE_001', stopped: false, review: false, fresh: true },
    market: { ticker, fresh: true, close_ts: now + 360 },
    positions: [{
      ticker, position_id: 'genuine-native-001', side: 'YES',
      entry_ts: now - 12, entry_ask: .19, remaining_qty: 30, closed: false,
    }],
  },
});

test('student and veteran views save only per-user room layout choices', () => {
  const values = new Map();
  const storage = {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => { values.set(key, value); },
  };
  assert.equal(defaultRoomLayout(false).sidebarOpen, true);
  assert.equal(defaultRoomLayout(true).sidebarOpen, false);
  assert.equal(defaultRoomLayout(true).dock.practice, false);
  const layout = defaultRoomLayout(false);
  layout.sidebarOpen = false;
  layout.cards.position = false;
  layout.dock.learn = true;
  assert.equal(saveRoomLayout(storage, 'member-1', 'BTC15M', false, layout), true);
  assert.deepEqual(readRoomLayout(storage, 'member-1', 'BTC15M', false), layout);
  assert.equal(readRoomLayout(storage, 'member-2', 'BTC15M', false).sidebarOpen, true);
  assert.equal(readRoomLayout(storage, 'member-1', 'ETH', false).dock.learn, false);
  assert.equal(readRoomLayout(storage, 'member-1', 'BTC15M', true).sidebarOpen, false);
  assert.notEqual(roomLayoutStorageKey('member-1','BTC15M',true),
    roomLayoutStorageKey('member-1','BTC15M',false));
});

test('a genuine new native position opens once; an existing entry at first load does not', () => {
  const p = source();
  const marker = currentPaperEntrySignal(p, now);
  assert.equal(marker.side, 'YES');
  assert.equal(marker.enteredAt, now - 12);
  assert.match(marker.key, /genuine-native-001/);
  assert.equal(shouldRevealNewEntry(undefined, marker, now), false);
  assert.equal(shouldRevealNewEntry(null, marker, now), true);
  assert.equal(shouldRevealNewEntry(marker.key, marker, now), false);
  assert.equal(shouldRevealNewEntry(null, marker, now + 95), false);
});

test('predictions, old positions, wrong contract, stopped feed and stale data never auto-open a position', () => {
  const invalid = [
    p => { p.native.mode = 'PREVIEW'; },
    p => { p.native.readonly = false; },
    p => { p.native.run.review = true; },
    p => { p.native.run.stopped = true; },
    p => { p.native.run.fresh = false; },
    p => { p.native.server_now = now - 21; },
    p => { p.native.market.fresh = false; },
    p => { p.native.market.close_ts = now - 1; },
    p => { p.native.positions[0].ticker = 'OLDER-CONTRACT'; },
    p => { p.native.positions[0].remaining_qty = 0; },
    p => { p.native.positions[0].closed = true; },
    p => { p.native.positions[0].entry_ts = now + 8; },
  ];
  for (const invalidate of invalid) {
    const p = source();
    invalidate(p);
    assert.equal(currentPaperEntrySignal(p,now), null);
  }
  assert.equal(currentPaperEntrySignal({ native: { looking_glass: { paths: [] } } }, now), null);
});

test('chart-first presentation preserves bot trade, practice and source chart components', async () => {
  const src = await readFile(new URL('./BotWorkspace.js', import.meta.url),'utf8');
  for (const required of [
    'className="nw-bottom-dock"',
    'className="nw-dock-panels"',
    'className="nw-rail-card',
    '<NautilusCanvas ',
    '<CurrentPosition ',
    '<BotTrades ',
    '<PracticeBox ',
    '<PracticeHistory ',
    '<EntryGuide ',
    'currentPaperEntrySignal(snapshot)',
    'shouldRevealNewEntry(previous, signal)',
    'setEntryNotice(null)',
    'Pin to right panel',
  ]) assert.ok(src.includes(required), 'missing '+required);
  assert.ok(src.includes('onBuyPractice={onBuyPractice}'));
  assert.ok(src.includes('onClosePractice={onClosePractice}'));
  assert.ok(src.includes('onResetPractice={onResetPractice}'));
  assert.match(src,/Realized \/ PAPER Net/);
});
