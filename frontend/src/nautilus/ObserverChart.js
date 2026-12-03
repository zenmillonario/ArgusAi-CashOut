import React,{useMemo,useState} from 'react';
import {historicalStudy} from './observerStudy.mjs';
import './observerChart.css';
const clock=t=>new Date(t*1000).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit',timeZone:'America/New_York'});
const money=p=>Number.isFinite(p)?'$'+p.toLocaleString('en-US',{maximumFractionDigits:p<10?5:2}):'—';
export default function ObserverChart({feed,title,interval=60,horizon=15,stock=false}){
 const [count,setCount]=useState(60),[end,setEnd]=useState(null),[glassOn,setGlassOn]=useState(true);
 const bars=feed?.candles||[],emas=feed?.emas||[],last=bars.at(-1),latest=last?.time+interval;
 const left=60,right=900,top=20,bottom=275;
 const stop=end===null?latest:Math.max(Math.min(latest,bars[0]?.time+count*interval),Math.min(latest,end));
 const from=stop-count*interval;
 const visible=bars.filter(b=>b.time>=from&&b.time<stop);
 const study=useMemo(()=>historicalStudy(bars,emas,interval,horizon,stock&&interval===900?9:15),[bars,emas,interval,horizon,stock]);
 const fresh=feed?.state==='live'&&feed?.spot&&Number.isFinite(feed.spot.observed_at)&&Date.now()/1000-feed.spot.observed_at<=20&&Date.now()/1000-feed.spot.observed_at>=-2;
 const show=Boolean(glassOn&&end===null&&study&&(stock?feed?.source==='TWELVE_DATA'&&feed?.state==='historical':fresh&&Date.now()/1000-study.asof<=150));
 const dock=show?right-230:right;
 const values=visible.flatMap(b=>[b.low,b.high]).filter(Number.isFinite);
 if(show) for(const p of study.paths)for(const point of p.points)values.push(point.price);
 if(fresh&&end===null)values.push(feed.spot.price);
 for(const e of emas)if(e.time>=from&&e.time<stop)for(const k of ['e9','e30'])if(Number.isFinite(e[k]))values.push(e[k]);
 const min=values.length?Math.min(...values):0,max=values.length?Math.max(...values):1;
 const padding=Math.max((max-min)*.1,Math.abs(max)*.00001,.000001);
 const lo=min-padding,hi=max+padding;
 const x=t=>left+(t-from)/(stop-from)*(dock-left);
 const y=v=>bottom-(v-lo)/(hi-lo)*(bottom-top);
 const fx=t=>dock+(t-study.asof)/(interval*horizon)*(right-dock);
 const weight=Math.max(.25,Math.min(9,(dock-left)/count*.66));
 const series=(key)=>{const paths=[];let prev=null,segment=[];for(const r of emas.filter(r=>r.time>=from&&r.time<stop)){if(!Number.isFinite(r[key])||(prev!==null&&r.time!==prev+interval)){if(segment.length)paths.push(segment.join(' '));segment=[];}if(Number.isFinite(r[key]))segment.push(x(r.time+interval*.5)+','+y(r[key]));prev=r.time;}if(segment.length)paths.push(segment.join(' '));return paths;};
 const move=sign=>{if(!last)return;const next=stop+sign*count*interval/2;setEnd(next>=latest?null:Math.max(Math.min(latest,bars[0].time+count*interval),next));};
 return <section className="observer-chart" aria-label={title+' observation chart'}>
  <header><div><strong>{title} · MARKET OBSERVER</strong><small>{stock?'Twelve Data · completed regular-session candles · delay not verified':fresh?'Live Coinbase spot · bot-independent':'Recorded candles · live spot unavailable'}</small></div><div className="observer-spot">{money(fresh?feed.spot.price:last?.close)}<small>{fresh?'Observed spot':'Last completed close'}</small></div></header>
  <div className="observer-controls"><span><i className="observer-ema9"/>NAEVYR 9</span><span><i className="observer-ema30"/>THAERYON 30</span><button type="button" onClick={()=>setGlassOn(!glassOn)} aria-pressed={glassOn}>Looking Glass {glassOn?'on':'off'}</button>{(stock?[30,60,180,600]:[60,180,360,1440]).map(n=><button type="button" key={n} aria-pressed={n===count} onClick={()=>{setCount(n);setEnd(null)}}>{stock?n+' bars':n===60?'1h':n===180?'3h':n===360?'6h':'24h'}</button>)}</div>
  {!last?<div className="observer-empty">Waiting for verified completed candles.</div>:<svg viewBox="0 0 940 320" role="img" aria-label="Completed candlesticks, two moving averages and conditional historical comparisons">
    {[0,1,2,3,4].map(i=>{const v=lo+(hi-lo)*i/4;return <g key={i}><line x1={left} x2={right} y1={y(v)} y2={y(v)} stroke="#476173" opacity=".3"/><text x={left-5} y={y(v)+4} textAnchor="end" fill="#a7bfcd" fontSize="9">{v.toFixed(v<10?4:1)}</text></g>})}
    {visible.map(b=>{const col=b.close>=b.open?'#3bc5ad':'#ed807c',cx=x(b.time+interval*.5);return <g key={b.time}><line x1={cx} x2={cx} y1={y(b.high)} y2={y(b.low)} stroke={col}/><rect x={cx-weight/2} y={Math.min(y(b.open),y(b.close))} width={weight} height={Math.max(1,Math.abs(y(b.open)-y(b.close)))} fill={col}/></g>})}
    {['e9','e30'].map((k,i)=>series(k).map((p,j)=><polyline key={k+j} points={p} fill="none" stroke={i?'#dca74f':'#25c6dd'} strokeWidth="1.6"/>))}
    {[0,1,2,3,4].map(i=><text key={i} x={left+(dock-left)*i/4} y={bottom+17} fill="#a7bfcd" fontSize="10" textAnchor={i===0?'start':i===4?'end':'middle'}>{stock?new Date((from+(stop-from)*i/4)*1000).toLocaleString('en-US',{month:'numeric',day:'numeric',hour:'numeric',minute:'2-digit',timeZone:'America/New_York'}):clock(from+(stop-from)*i/4)}</text>)}
    {show&&<g><rect x={dock} y={top} width={right-dock} height={bottom-top} fill="#143744" opacity=".45"/><line x1={dock} x2={dock} y1={top} y2={bottom} stroke="#41d1dc"/><text x={dock+8} y={top+10} fill="#91deed" fontSize="10">Historical analogs</text>{study.paths.map((p,i)=><polyline key={i} points={p.points.map(a=>fx(a.time)+','+y(a.price)).join(' ')} fill="none" stroke={i===0?'#e6bd63':'#81b4ca'} strokeWidth={i===0?2:1} opacity={i===0?.95:.38} strokeDasharray="4 4"/>)}<text x={right} y={bottom+17} textAnchor="end" fontSize="10" fill="#a7bfcd">{stock?'+'+horizon+' trading bars':clock(study.asof+horizon*interval)}</text></g>}
  </svg>}
  <footer><button type="button" disabled={!last||stop<=bars[0].time+count*interval} onClick={()=>move(-1)}>‹ Earlier</button><button type="button" disabled={!last||end===null} onClick={()=>move(1)}>Later ›</button><button type="button" onClick={()=>setEnd(null)}>Follow</button><span>{show?(stock?'Historical comparisons as of '+new Date(study.asof*1000).toLocaleString('en-US',{timeZone:'America/New_York'})+' ET · illustrative trading bars, not live forecasts':'Historical paths · not predictions or probabilities'):glassOn?'Comparisons wait for sufficient continuous history.':'Comparisons hidden.'}</span></footer>
 </section>;
}
