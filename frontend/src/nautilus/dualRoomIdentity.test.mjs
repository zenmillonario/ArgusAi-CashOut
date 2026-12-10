import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('./snapshotAdapter.js', import.meta.url), 'utf8');
const { BOT_ASSETS, adaptNativeSnapshot } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

test('exactly five rooms, hourly and 15m BTC distinct, DOGE hidden', () => {
  assert.deepEqual(BOT_ASSETS, ['BTC','BTC15M','ETH','SOL','XRP']);
});

test('separate BTC 15m room cannot display the hourly native packet', () => {
  const now=1900000000;
  const native={ mode:'PAPER_ONLY',readonly:true,asset:{symbol:'BTC'},run:{fresh:true,stopped:false,review:false},
    market:{ticker:'KXBTCD-TEST',fresh:true,btc:60000,time:now,close_ts:now+300},
    quote:{ticker:'KXBTCD-TEST',source:'KALSHI_PUBLIC_BOOK',fresh:true,valid_until:now+2},
    positions:[],trades:[] };
  assert.throws(()=>adaptNativeSnapshot(native,'BTC15M',{state:'live',now}));
});

test('server-routed BTC 15m native snapshot is separately displayable', () => {
  const now=1900000000;
  const ticker='KXBTC15M-26NOV292100';
  const native={mode:'PAPER_ONLY',readonly:true,asset:{symbol:'BTC15M'},run:{fresh:true,stopped:false,review:false},
    market:{ticker,fresh:true,btc:60000,target:60050,time:now,close_ts:now+300},
    quote:{ticker,source:'KALSHI_PUBLIC_BOOK',fresh:true,valid_until:now+2,
      yes_bid:.19,yes_ask:.20,no_bid:.79,no_ask:.80,
      last_verified:{ticker,verified_at:now,yes_bid:.19,yes_ask:.2,no_bid:.79,no_ask:.80}},
    positions:[],trades:[]};
  const room=adaptNativeSnapshot(native,'BTC15M',{state:'live',now});
  assert.equal(room.asset,'BTC15M');
  assert.equal(room.contract.id,ticker);
  assert.equal(room.canPractice,true);
});

test('fresh no-contract hourly observing does not enable practice', () => {
  const now=1900000000;
  const native={mode:'PAPER_ONLY',readonly:true,asset:{symbol:'BTC'},run:{fresh:true,stopped:false,review:false},
    server_now:now,market:{ticker:null,fresh:true,btc:60000,time:now,close_ts:null},
    quote:{ticker:null,source:'KALSHI_PUBLIC_BOOK',fresh:false,valid_until:null},
    candles:[],positions:[],trades:[]};
  const room=adaptNativeSnapshot(native,'BTC',{state:'observing',now});
  assert.equal(room.mode,'observing');
  assert.equal(room.canPractice,false);
  assert.equal(room.status,'OBSERVING · WAIT');
});
