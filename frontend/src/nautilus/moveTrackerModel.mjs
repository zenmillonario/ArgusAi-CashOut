// Display-only contract context, based on local Lab 006. No order or practice authority.
const num = n => typeof n === 'number' && Number.isFinite(n);
const sign = (v,t=0) => v>t?1:v< -t?-1:0;
export const direction = n => n>0?'UP':n<0?'DOWN':'SIDEWAYS';
const side = n => n>0?'YES':n<0?'NO':'—';
const median = xs => {const a=xs.slice().sort((a,b)=>a-b),n=a.length;return n?(a[(n-1)>>1]+a[n>>1])/2:null;};
const valid = (b,now) => b && b.complete===true && b.quality==='coinbase-completed' && b.source==='COINBASE_PUBLIC_COMPLETED_60S' && ['time','known_at','open','high','low','close'].every(k=>num(b[k])) && b.time%60===0 && b.time+60<=now && b.known_at<=now && b.low>0 && b.low<=Math.min(b.open,b.close) && Math.max(b.open,b.close)<=b.high;
const contiguous = a => a.length>0 && a.every((b,i)=>!i||b.time===a[i-1].time+60);
const unit = a => median(a.map(b=>b.high-b.low));
function path(a,spot){const x=[a[0].open,...a.map(b=>b.close)];if(num(spot))x.push(spot);const net=x.at(-1)-x[0],length=x.slice(1).reduce((s,v,i)=>s+Math.abs(v-x[i]),0);return {net,eff:length?Math.abs(net)/length:0};}
function describe(a,start,end){
 if(a.length!==(end-start)/60||!contiguous(a)||a[0].time!==start||a.at(-1).time+60!==end)return null;
 const u=unit(a),{net,eff}=path(a),lo=Math.min(...a.map(b=>b.low)),hi=Math.max(...a.map(b=>b.high));
 const d=u>0?sign(net,.75*u):0;
 const kind=u>0?(d&&eff>=.60?'RAIL':d&&eff>=.26?'ROLLING':hi-lo>=2*u?'ACTIVE SIDEWAYS':'DORMANT'):hi===lo?'DORMANT':'UNKNOWN SCALE';
 return {start,end,kind,d,net,eff,lo,hi};
}
export function moveContext(s,now,{fresh=false,review=false}={}){
 const base={status:'WAIT',why:'Waiting for fresh source',previous:null,windows:[],three:null,sequence:0,trend5:null,trend10:null,location:null,pace:null,side:null,needed:null,late:false};
 const m=s?.market||{},q=s?.quote||{},r=s?.run||{};
 if(review||r.review||r.stopped)return {...base,status:'REVIEW',why:'Live context paused while inspecting history'};
 if(!fresh||s?.mode!=='PAPER_ONLY'||s.readonly!==true||!r.fresh||r.pointer_changed||m.fresh!==true||!num(now)||!num(m.time)||Math.abs(now-m.time)>3||!num(m.btc)||m.btc<=0||!num(m.target)||m.target<=0||!num(m.close_ts)||m.close_ts-now<=0||m.close_ts-now>900||m.close_ts%900!==0)return base;
 const start=m.close_ts-900,spot=m.btc,left=m.close_ts-now,late=now-start>=450;
 const input=(Array.isArray(s.candles)?s.candles:[]).filter(b=>valid(b,now)).slice(-240);
 const by=new Map();for(const b of input){if(by.has(b.time))return {...base,why:'Duplicate completed candle'};by.set(b.time,b);}
 const rows=[...by.values()].sort((a,b)=>a.time-b.time),exact=(a,b)=>rows.filter(r=>r.time>=a&&r.time<b);
 const windows=[1,2,3].map(i=>describe(exact(start-i*900,start-(i-1)*900),start-i*900,start-(i-1)*900));
 const previous=windows[0],three=windows.every(Boolean)?describe(exact(start-2700,start),start-2700,start):null;
 if(three){const ds=windows.map(w=>w.d);three.identity=ds[0]&&ds[0]===ds[2]&&ds[0]===-ds[1]?'ALTERNATING':three.d&&windows.filter(w=>w.d===three.d&&['RAIL','ROLLING'].includes(w.kind)).length>=2?'DIRECTIONAL CHAIN':three.kind;}
 let sequence=0;if(previous&&['RAIL','ROLLING'].includes(previous.kind)&&previous.d)for(let i=1;i<=10;i++){const w=describe(exact(start-i*900,start-(i-1)*900),start-i*900,start-(i-1)*900);if(!w||w.d!==previous.d||!['RAIL','ROLLING'].includes(w.kind))break;sequence++;}
 const cont=[];for(let i=rows.length-1;i>=0;i--){if(cont.length&&cont[0].time!==rows[i].time+60)break;cont.unshift(rows[i]);}
 const u=cont.length>=15?unit(cont.slice(-45)):null;
 const vals=Array(cont.length).fill(null);if(cont.length>=30){let e=cont.slice(0,30).reduce((t,b)=>t+b.close,0)/30;vals[29]=e;for(let i=30;i<cont.length;i++){e+=2/31*(cont[i].close-e);vals[i]=e;}}
 function trend(n){if(!(u>0)||vals.length<=n||!num(vals.at(-1-n)))return null;const old=vals.at(-1-n),p=(vals.at(-1)-old)/n;return {d:sign(p,.02*u),rate:p,bp:10000*p/old,angle:Math.atan(p/u)*180/Math.PI};}
 const location=three&&three.hi>three.lo?{fraction:(spot-three.lo)/(three.hi-three.lo)}:null;
 if(location){const f=location.fraction;location.zone=f<0?'BELOW RANGE':f>1?'ABOVE RANGE':f<=.25?'LOWER EDGE':f>=.75?'UPPER EDGE':'MIDDLE';}
 Object.assign(base,{previous,windows,three,sequence,trend5:trend(75),trend10:trend(150),location,late,left,elapsed:now-start});
 if(!(u>0)||cont.length<5||now-cont.at(-1).time-60>90)return {...base,why:'Completed candle history warming or gap'};
 const pace={};for(const n of [1,3,5]){const a=cont.slice(-n);pace[n]=path(a,spot).net/((now-a[0].time)/60);}
 base.pace=pace;const d=sign(pace[3],.10*u);base.current=d;
 if(!previous||!three)return {...base,why:'Previous or three-contract memory incomplete'};
 if(previous.kind==='DORMANT'||(!d&&Math.abs(pace[1])<.20*u))return {...base,why:'Dormant or slow sideways movement'};
 if(!d)return {...base,status:'CAUTION',why:'Short pulse without sustained direction'};
 base.side=side(d);const required=Math.max(0,d*(m.target-spot))/(left/60);base.needed=required;
 const ask=d>0?q.yes_ask:q.no_ask;
 if(q.fresh!==true||q.ticker!==m.ticker||!num(q.valid_until)||now>q.valid_until||!num(ask)||ask<=0||ask>=1)return {...base,why:'Current native quote unavailable'};
 if(now-start<60||left<=120)return {...base,why:left<=120?'Final two minutes':'Opening observation minute'};
 if(late&&(d*pace[3]<.10*u||d*pace[1]<0&&d*pace[5]<.10*u))return {...base,why:'Late movement weak or adverse'};
 if(late&&required>Math.max(2*Math.max(d*pace[3],d*pace[1],0),.50*u)&&d*pace[3]<.30*u&&d*pace[1]<.50*u)return {...base,why:'Distant target with weak travel'};
 if(previous.d!==d||!['RAIL','ROLLING'].includes(previous.kind)||three.identity==='ALTERNATING'||three.d!==d)return {...base,status:'CAUTION',why:'Local movement differs from inherited terrain'};
 if([base.trend5,base.trend10].some(t=>t&&t.d===-d))return {...base,status:'CAUTION',why:'Longer EMA30 trend conflicts'};
 if(!base.trend5||!base.trend10)return {...base,status:'CAUTION',why:'Longer EMA30 history warming'};
 if(d*pace[1]<=0||d*pace[5]<=0)return {...base,status:'CAUTION',why:'Current movement not yet sustained'};
 return {...base,status:'PRIME CONTEXT',why:direction(d)+' movement aligned · '+base.side+' direction'};
}
// Chart geometry, not price prediction. Put the panel in the less occupied
// vertical half of the latest visible price history. Keep it inside the plot.
export function trackerPlacement(chart){
 if(!chart||!num(chart.mainBottom)||!num(chart.plotRight)||!num(chart.w)||!num(chart.top)||!chart.range)return null;
 const points=(chart.data?.candles||[]).filter(b=>b.time<=chart.end+60&&b.time>=chart.end-600&&num(b.close)).slice(-8);
 const ys=points.map(b=>chart.y(b.close)).filter(num);
 const mid=(chart.top+chart.mainBottom)/2,avg=ys.length?ys.reduce((a,b)=>a+b,0)/ys.length:mid;
 return {right:Math.max(6,Math.round(chart.w-chart.plotRight+6)),top:Math.round(chart.top+14),bottom:Math.max(12,Math.round(chart.h-chart.mainBottom+18)),lower:avg<mid,tight:chart.w<620||chart.mainBottom-chart.top<270||chart.forecastW<185,width:Math.max(100,Math.min(246,chart.plotRight-chart.left-18,Math.max(185,chart.forecastW-14))),maxHeight:Math.max(45,Math.round(chart.mainBottom-chart.top-32)),review:!chart.follow||chart.reviewMode||chart.forecastPinned};
}
