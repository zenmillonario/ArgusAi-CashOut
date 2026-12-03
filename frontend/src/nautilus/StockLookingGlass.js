import React,{useEffect,useState} from 'react';
import ObserverChart from './ObserverChart';
import {startVisiblePolling} from './roomPolling.mjs';
import {sessionHeaders} from '../sessionAuth.mjs';
const intervals=[['1min','1m',60,15],['5min','5m',300,12],['15min','15m',900,12]];
export default function StockLookingGlass({symbol,apiBase,currentUser}){
  const [interval,setInterval]=useState('1min');
  const [feed,setFeed]=useState(null),[error,setError]=useState('');
  const spec=intervals.find(r=>r[0]===interval);
  const userId=currentUser?.id,sessionId=currentUser?.active_session_id;
  useEffect(()=>{
    setFeed(null);setError('');
    if(!apiBase||!userId||!sessionId){setError('Sign in to use licensed stock history.');return undefined;}
    return startVisiblePolling(async signal=>{
      const controller=new AbortController();
      const cancel=()=>controller.abort();
      signal.addEventListener('abort',cancel,{once:true});
      if(signal.aborted)cancel();
      const timeout=window.setTimeout(cancel,15000);
      try{
        const q=new URLSearchParams({symbol,interval});
        const response=await fetch(apiBase+'/nautilus/stock-study?'+q,{headers:sessionHeaders({id:userId,active_session_id:sessionId}),signal:controller.signal,cache:'no-store'});
        const data=await response.json();
        if(signal.aborted)return;
        if(!response.ok){setError(typeof data?.detail==='string'?data.detail:'Stock history unavailable.');return;}
        if(data?.mode!=='OBSERVATION_ONLY'||data.execution_authority!==false||data.practice_available!==false||data.source!=='TWELVE_DATA'||data.interval!==spec[2]||!Array.isArray(data.candles)||!Array.isArray(data.emas))throw Error('Invalid stock history');
        setFeed(data);setError('');
      }catch(_){if(!signal.aborted)setError('Stock history could not be refreshed.');}
      finally{clearTimeout(timeout);signal.removeEventListener('abort',cancel);}
    },Math.max(60000,spec[2]*1000));
  },[symbol,interval,apiBase,userId,sessionId,spec]);
  return <div className="observer-chart"><div className="observer-controls" role="group" aria-label="Looking Glass candle interval">
    {intervals.map(([value,label])=><button type="button" key={value} aria-pressed={interval===value} onClick={()=>{setFeed(null);setInterval(value)}}>{label}</button>)}
  </div>{error&&<p role="status">{error} {feed?'Showing the previously received history.':'TradingView remains available.'}</p>}
  {feed?<ObserverChart key={symbol+interval} feed={feed} title={symbol} interval={spec[2]} horizon={spec[3]} stock/>:!error&&<p role="status">Loading completed licensed stock candles…</p>}
  <small>Historical comparisons are research illustrations, not probabilities or trading signals. Market closures and missing bars are not filled.</small></div>;
}
