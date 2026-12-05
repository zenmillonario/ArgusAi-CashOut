import React, { useEffect, useMemo, useState } from 'react';
import { moveContext, direction } from './moveTrackerModel.mjs';
const num=n=>typeof n==='number'&&Number.isFinite(n);
const fmt=v=>num(v)?(v>=0?'+':'')+v.toLocaleString('en-US',{maximumFractionDigits:Math.abs(v)>=1?1:5}):'—';
const kind=w=>w?direction(w.d)+' '+w.kind:'UNKNOWN';
const trend=t=>t?direction(t.d)+' '+fmt(t.angle)+'°':'WARMING';
export default function MoveTracker({native,mode,placement}){
 const [manual,setManual]=useState(null);
 const [now,setNow]=useState(()=>Date.now()/1000);
 useEffect(()=>{const tick=()=>setNow(Date.now()/1000);tick();const id=window.setInterval(tick,1000);return()=>window.clearInterval(id);},[]);
 const review=mode==='replay'||Boolean(placement?.review);
 const v=useMemo(()=>moveContext(native,now,{fresh:mode==='live'||mode==='observing',review}),[native,now,mode,review]);
 if(!placement)return null;
 const collapsed=manual??placement.tight;
 const location=v.location?v.location.zone+' '+Math.round(v.location.fraction*100)+'%':'—';
 return <section className="nw-move-tracker" data-state={v.status} data-collapsed={String(collapsed)}
   style={{right:placement.right,top:placement.lower?'auto':placement.top,bottom:placement.lower?placement.bottom:'auto',maxWidth:placement.width,maxHeight:placement.maxHeight}}
   aria-label="Move Tracker · experimental observation only">
   <div className="nw-mt-head"><strong>MOVE TRACKER</strong><button type="button" aria-expanded={!collapsed} title={collapsed?'Expand Move Tracker':'Collapse Move Tracker'} onClick={()=>setManual(!collapsed)}>{collapsed?'+':'−'}</button></div>
   <span className="nw-mt-state" role="status">{v.status}</span>
   {!collapsed&&<><dl><div><dt>15m</dt><dd>{kind(v.previous)}</dd></div><div><dt>45m</dt><dd>{v.three?direction(v.three.d)+' '+v.three.identity+(v.sequence?' · #'+v.sequence:''):'UNKNOWN'}</dd></div><div><dt>Location</dt><dd>{location}{v.location&&<span className="nw-mt-meter" aria-hidden="true"><i style={{left:Math.max(0,Math.min(100,v.location.fraction*100))+'%'}}/></span>}</dd></div><div><dt>EMA30 5/10</dt><dd>{trend(v.trend5)} / {trend(v.trend10)}</dd></div><div><dt>Pace 3m</dt><dd>{v.pace?fmt(v.pace[3])+'/min':'—'}</dd></div></dl>
   <small>{v.why} · Context only, not an entry instruction.</small><details><summary>Details</summary><p>Previous contracts: {v.windows.slice().reverse().map(kind).join(' | ')||'—'}. Pace 1/3/5m: {v.pace?[1,3,5].map(n=>fmt(v.pace[n])).join(' / '):'—'} price/min. To target: {num(v.needed)?fmt(v.needed)+'/min for '+v.side:'—'}. EMA30: {v.trend5?fmt(v.trend5.bp)+' bp/min':'warming'} / {v.trend10?fmt(v.trend10.bp)+' bp/min':'warming'}. Angles normalized to median candle range. PAPER observation only.</p></details></>}
 </section>;
}
