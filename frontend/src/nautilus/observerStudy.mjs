// Shared spot/stock research model. Completed OHLC only; never a trade signal.
export function mergeObserver(previous, incoming) {
  if (!incoming || incoming.mode !== 'OBSERVATION_ONLY' || incoming.execution_authority !== false
      || incoming.practice_available !== false || typeof incoming.product !== 'string'
      || !Array.isArray(incoming.candles) || !Array.isArray(incoming.emas)) throw new Error('Invalid observer source');
  const same = previous?.product === incoming.product;
  const full = !same || incoming.full_history === true;
  const merge = (old, rows) => {
    if (!rows.every(r=>Number.isFinite(r?.time))) throw new Error('Invalid candle time');
    if (!rows.length && !full) return old;
    const byTime = new Map((full ? [] : old).map(row=>[row.time,row]));
    for (const row of rows) byTime.set(row.time,row);
    const sorted = [...byTime.values()].sort((a,b)=>a.time-b.time);
    const result = sorted.filter(r=>r.time >= (incoming.history_end ?? sorted.at(-1)?.time ?? 0)-86400).slice(-1440);
    return result.length === old.length && result.every((r,i)=>JSON.stringify(r)===JSON.stringify(old[i])) ? old : result;
  };
  return {...incoming,candles:merge(previous?.candles || [], incoming.candles),emas:merge(previous?.emas || [],incoming.emas)};
}
const valid = b => b && [b.time,b.open,b.high,b.low,b.close].every(Number.isFinite)
  && b.close > 0 && b.low > 0 && b.low <= Math.min(b.open,b.close) && b.high >= Math.max(b.open,b.close) && b.complete !== false;
export function historicalStudy(bars, emas, interval=60, horizon=15, context=15) {
  // Match historical EMA9/30 geometry + normalized spot shape. No future
  // bars from the current context, no path crossing data/session gaps.
  if (!Number.isInteger(interval) || interval < 60 || !Number.isInteger(horizon) || horizon < 1 || horizon > 60
      || !Number.isInteger(context) || context < 9 || context > 60 || bars.length < 2*context+horizon) return null;
  const n=bars.length, byTime=new Map(emas.map(e=>[e.time,e]));
  const contiguous=(a,b)=>{for(let j=a;j<=b;j++){if(!valid(bars[j])||(j>a&&bars[j].time!==bars[j-1].time+interval))return false;}return true};
  const feature=(a,b)=>{
    if(!contiguous(a,b))return null;
    const base=bars[a].close, rows=bars.slice(a,b+1);
    const steps=rows.slice(1).map((r,j)=>Math.log(r.close/rows[j].close));
    const scale=Math.sqrt(steps.reduce((s,v)=>s+v*v,0)/Math.max(1,steps.length));
    if(!(scale>1e-8))return null;
    const shape=[];
    for(const r of rows){const e=byTime.get(r.time);if(!Number.isFinite(e?.e9)||!Number.isFinite(e?.e30)||e.e9<=0||e.e30<=0)return null;
      shape.push(Math.log(r.close/base)/scale,Math.log(e.e9/e.e30)/scale,Math.log(r.close/e.e9)/scale);}
    return {shape,scale};
  };
  const start=n-context, current=feature(start,n-1);
  if(!current)return null;
  const candidates=[];
  for(let a=0;a+context-1+horizon<start;a+=2){
    const b=a+context-1;
    if(!contiguous(a,b+horizon))continue;
    const f=feature(a,b); if(!f)continue;
    const score=f.shape.reduce((sum,v,i)=>sum+(v-current.shape[i])**2,0)/f.shape.length;
    if(Number.isFinite(score))candidates.push({a,b,score});
  }
  candidates.sort((a,b)=>a.score-b.score);
  const selected=[];
  for(const item of candidates){if(selected.some(p=>Math.abs(p.b-item.b)<horizon))continue;selected.push(item);if(selected.length===10)break;}
  if(selected.length<2)return null;
  const anchor=bars[n-1].close,asof=bars[n-1].time+interval;
  return {asof,anchor,interval,horizon,paths:selected.map(p=>{
    const origin=bars[p.b].close;
    return {score:p.score,referenceEnd:bars[p.b+horizon].time+interval,
      points:Array.from({length:horizon+1},(_,j)=>({time:asof+j*interval,price:j===0?anchor:anchor*(bars[p.b+j].close/origin)}))};
  })};
}
