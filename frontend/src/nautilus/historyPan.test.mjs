import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const sandbox={window:{matchMedia:()=>({matches:true})},console};
vm.runInNewContext(readFileSync(new URL('../../public/nautilus-chart.js',import.meta.url),'utf8'),sandbox);
const Chart=sandbox.window.NautilusChart;
function chart(){return Object.assign(Object.create(Chart.prototype),{
 data:{candles:Array.from({length:360},(_,i)=>({time:100000+i*60}))},end:121600,span:1800,viewportSpan:1800,follow:true,historyW:600,historyPlotRight:620,dockLeft:620,plotRight:800,divider:430,w:850,h:500,left:20,range:{low:100,high:200},touches:new Map(),pinch:null,drag:null,markers:[],canvas:{style:{},focus(){},setPointerCapture(){},releasePointerCapture(){}},tooltip:{classList:{add(){}}},localPoint:e=>({x:e.clientX,y:e.clientY}),priceAxisAt:()=>null,requestDraw(){},freezeViewport(){this.follow=false;this.viewportSpan=this.viewSpan()},saveSpan(){}
});}
const e=(x,y,pointerType='touch',pointerId=1)=>({clientX:x,clientY:y,pointerType,pointerId,button:0,preventDefault(){}});
test('finger horizontal pan freezes historical viewport',()=>{let c=chart();c.down(e(200,100));c.move(e(500,100));assert.ok(c.end<121600);assert.equal(c.follow,false);c.up(e(500,100));assert.equal(c.drag,null);assert.equal(c.touches.size,0);});
test('vertical gesture does not move chart',()=>{let c=chart();c.down(e(200,100));c.move(e(204,170));assert.equal(c.end,121600);assert.equal(c.follow,true);c.cancelPointer(e(204,170));});
test('mouse and horizontal trackpad can navigate on touch devices',()=>{let c=chart();c.down(e(200,100,'mouse'));c.move(e(500,100,'mouse'));c.up(e(500,100,'mouse'));assert.ok(c.end<121600);c=chart();c.wheel({...e(300,100),deltaX:-180,deltaY:0,deltaMode:0});assert.ok(c.end<121600);});
test('chart history is clamped to actual candle coverage',()=>{let c=chart();c.panHistory(-1e8);assert.equal(c.end,101800);c.panHistory(1e8);assert.equal(c.end,121600);});
test('pinch state ends without leaving a dragged viewport',()=>{let c=chart();c.down(e(180,100,'touch',1));c.down(e(380,100,'touch',2));c.move(e(500,100,'touch',2));assert.ok(c.span<1800);c.up(e(500,100,'touch',2));c.up(e(180,100,'touch',1));assert.equal(c.pinch,null);assert.equal(c.touches.size,0);});
