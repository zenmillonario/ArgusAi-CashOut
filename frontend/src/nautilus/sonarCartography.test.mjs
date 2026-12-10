import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read = async n => readFile(new URL(n, import.meta.url),'utf8');

test('student contract names are distinct for hourly and 15-minute Bitcoin rooms', async () => {
 const src=await read('./BotWorkspace.js');
 assert.match(src,/Bitcoin · 1 Hour Contract/);
 assert.match(src,/Bitcoin · 15 Minute Contract/);
 assert.match(src,/CHART CARTOGRAPHY/);
 assert.match(src,/LOOKING GLASS/);
});
test('entry details use the recorded trade while sonar contacts use completed EMA only', async () => {
 const src=await read('./BotWorkspace.js');
 assert.match(src,/const candidate = selected \|\|/);
 assert.match(src,/chart\.entryBtcView\(candidate\)/);
 assert.match(src,/Candle placement/);
 assert.match(src,/e\.basis !== 'FORMING_ESTIMATE'/);
 assert.match(src,/coord\(chart\.x\(v\.time\),chart\.y\(v\.price\)/);
 assert.doesNotMatch(src,/Math\.random\(/);
});
test('chart view can hide right panel without altering practice or quote gates',async () => {
 const src=await read('./BotWorkspace.js'), css=await read('./nautilus.css');
 assert.match(src,/updateLayout\(old => \(\{ sidebarOpen: !old\.sidebarOpen \}\)\)/);
 assert.match(src,/nw-sidebar-collapsed/);
 assert.match(src,/onBuyPractice=\{onBuyPractice\}/);
 assert.match(css,/\.nw-cockpit\.nw-sidebar-collapsed \.nw-sidebar\s*\{\s*display:\s*none;/);
 assert.match(css,/prefers-reduced-motion:\s*no-preference/);
});

test('removing trade boxes preserves recorded points and touch selection', async () => {
 const { default: vm }=await import('node:vm');
 const sandbox={window:{}};
 vm.runInNewContext(await read('../../public/nautilus-chart.js'),sandbox);
 const Chart=sandbox.window.NautilusChart, at=1796853600;
 const trade={ticker:'RECORDED_FIXTURE',position_id:1,side:'YES',entry_ts:at+120,
   entry_ask:.5,exit_ts:at+240,exit_bid:0,closed:true};
 for(const [event,price] of [['entry',50000],['exit',50010]]){
   const time=trade[event+'_ts'];
   trade[event+'_btc']={basis:'RECORDED_PAPER_EVENT_BTC_OBSERVATION',available:true,
     annotation:false,event,btc_fill_claim:false,execution_authority:false,
     source:'RECORDED_PAPER_JOURNAL',run_id:'MARKER_TEST',ticker:trade.ticker,
     side:trade.side,position_id:1,paper_event_ts:time,price,
     observed_at:time-.1,received_ts:time-.1};
 }
 let boxes=0;
 const ctx={save(){},restore(){},beginPath(){},moveTo(){},lineTo(){},closePath(){},
   fill(){},stroke(){},fillRect(){boxes+=1;},strokeRect(){},fillText(){},
   measureText(text){return {width:text.length*6};}};
 const chart=Object.assign(Object.create(Chart.prototype),{
   ctx,data:{run:{run_id:'MARKER_TEST'},trades:[trade],positions:[]},fontScale:1,
   left:20,top:20,historyW:740,historyPlotRight:780,mainBottom:400,end:at+900,
   x:time=>60+time-at,y:price=>250-(price-50000)*2,line(){},selected:null,
 });
 chart.drawTradeMarkers([],at);
 const original=chart.markers.map(m=>[m.event,m.x,m.y]);
 assert.equal(boxes,2);
 assert.deepEqual(Array.from(original,m=>Array.from(m)),[['entry',180,250],['exit',300,230]]);
 chart.showTradeLabels=false;boxes=0;chart.drawTradeMarkers([],at);
 assert.equal(boxes,0);
 assert.deepEqual(chart.markers.map(m=>[m.event,m.x,m.y]),original);
 for(const marker of chart.markers){
   assert.equal(marker.labelBounds,undefined);
   assert.equal(chart.tradeMarkerAt({x:marker.x+15,y:marker.y},20).trade,trade);
 }
 chart.selected=trade;chart.follow=false;
 chart.syncLiveViewport=()=>{};chart.requestDraw=()=>{};chart.toLive();
 assert.equal(chart.selected,null);
 assert.equal(chart.follow,true);
});

test('entry row follows current records offscreen and clears on helper data', async () => {
 const { default: vm }=await import('node:vm'),src=await read('./BotWorkspace.js');
 const start=src.indexOf('const updateSonar = chart => {');
 const end=src.indexOf('  latestData.current = native;',start);
 let state={entry:null,contact:null,exit:null};
 const entryRef={current:null};
 const sandbox={sonarMemory:{current:{initialized:true,closed:new Set(),contact:null,exit:null}},
   latestModeRef:{current:'helper'},entryTradeRef:entryRef,
   setSonar:updater=>{state=updater(state);},window:{setTimeout(){}},Date};
 const update=vm.runInNewContext(src.slice(start,end)+'\nupdateSonar',sandbox);
 const original={ticker:'FIXTURE',position_id:7,entry_ts:1796853720,side:'YES',entry_ask:.5,closed:false};
 const closed={...original,closed:true,exit_ts:1796854200,exit_bid:0};
 const chart={selected:original,data:{market:{ticker:'FIXTURE'},trades:[closed],positions:[]},
   markers:[],entryBtcView:()=>null,runKey:()=> 'RUN_A'};
 update(chart);
 assert.equal(state.entry.price,.5);
 assert.equal(state.entry.exit,0);
 assert.equal(state.entry.selected,true);
 assert.equal(state.entry.note,'Candle placement');
 assert.equal(entryRef.current,closed);
 // An old native selection cannot produce an entry in an independent helper.
 chart.data={mode:'MARKET_HELPER_READONLY',market:{ticker:'FIXTURE'},trades:[],positions:[]};
 chart.runKey=()=> 'HELPER_B';
 update(chart);
 assert.equal(state.entry,null);
 assert.equal(entryRef.current,null);
 // A first live snapshot may detect a contact before canvas geometry exists.
 sandbox.latestModeRef.current='live';
 chart.data.market.time=1796853720;
 chart.data.emas=[-180,-120,-60,0].map((delta,index)=>({time:1796853720+delta,
   e9:49999+index,e30:50000,basis:'COMPLETED_SOURCE_BARS'}));
 chart.y=()=>{throw Error('No first-draw price range yet');};
 assert.doesNotThrow(()=>update(chart));
 assert.equal(state.contact,null);
});
