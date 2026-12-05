import test from 'node:test';
import assert from 'node:assert/strict';
import {moveContext,trackerPlacement} from './moveTrackerModel.mjs';
const start=1800000000,now=start+180;
function fixture(d){let p=1000;const candles=[];for(let t=start-240*60;t<now;t+=60){const o=p;p+=d;candles.push({time:t,known_at:t+60,open:o,high:Math.max(o,p)+.1,low:Math.min(o,p)-.1,close:p,source:'COINBASE_PUBLIC_COMPLETED_60S',quality:'coinbase-completed',complete:true});}return {mode:'PAPER_ONLY',readonly:true,run:{fresh:true},market:{ticker:'test',btc:p+d*.1,target:p+d*.6,time:now,close_ts:start+900,fresh:true},quote:{ticker:'test',fresh:true,valid_until:now+3,yes_ask:.5,no_ask:.5},candles};}
for(const d of [-1,1]){
 test('observed directional context '+d,()=>{const s=fixture(d),r=moveContext(s,now,{fresh:true});assert.equal(r.status,'PRIME CONTEXT');assert.equal(r.side,d<0?'NO':'YES');assert.equal(r.sequence,10);assert.equal(r.trend5.d,d);assert.equal(r.trend10.d,d)});
 test('expired, stale, review and missing history '+d,()=>{const s=fixture(d);assert.equal(moveContext(s,now+12,{fresh:true}).status,'WAIT');assert.equal(moveContext(s,now,{fresh:true,review:true}).status,'REVIEW');assert.equal(moveContext({...s,quote:{...s.quote,valid_until:now-1}},now,{fresh:true}).status,'WAIT');assert.notEqual(moveContext({...s,candles:s.candles.filter(b=>b.time!==start-600)},now,{fresh:true}).status,'PRIME CONTEXT')});
 test('overlay location and history inspection '+d,()=>{const chart={w:1000,h:600,left:10,top:13,mainBottom:500,plotRight:920,forecastW:270,range:{high:2000,low:0},end:now,data:fixture(d),follow:true,y:()=>d<0?420:90};const p=trackerPlacement(chart);assert.equal(p.lower,d>0);assert.ok(p.width<=246);assert.equal(p.right,86);assert.equal(trackerPlacement({...chart,follow:false}).review,true)});
}
