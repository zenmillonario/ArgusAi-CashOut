"""Opt-in, read-only Coinbase observer. Never supplies a PAPER fill or bot quote."""
import asyncio
import json
import math
import os
import time
from datetime import datetime, timezone

import aiohttp

PRODUCTS = ("BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD")
ROOM_PRODUCTS = {"BTC": "BTC-USD", "BTC15M": "BTC-USD", "ETH": "ETH-USD",
                 "SOL": "SOL-USD", "XRP": "XRP-USD"}
REST = "https://api.exchange.coinbase.com"
WS = "wss://ws-feed.exchange.coinbase.com"
HISTORY_MINUTES = 1440
WARMUP_MINUTES = 120

def enabled():
    return os.environ.get("NAUTILUS_OBSERVER_ENABLED", "0") == "1"

def positive(value):
    try:
        x = float(value)
        return x if math.isfinite(x) and x > 0 else None
    except (TypeError, ValueError, OverflowError):
        return None

def utc(value):
    return datetime.fromtimestamp(value, timezone.utc).isoformat().replace("+00:00", "Z")

def parse_completed(rows, now):
    """Coinbase [time,low,high,open,close,volume]; no synthetic gap filling."""
    out = {}
    if not isinstance(rows, list):
        return out
    for row in rows:
        if not isinstance(row, list) or len(row) < 6:
            continue
        t = positive(row[0])
        low, high, op, close = [positive(x) for x in row[1:5]]
        if (None in (t,low,high,op,close) or t % 60 or t + 60 > now or
                not low <= min(op,close) <= max(op,close) <= high):
            continue
        out[int(t)] = {"time":int(t),"open":op,"high":high,"low":low,"close":close,
                       "complete":True,"source":"COINBASE_EXCHANGE_REST"}
    return out

def ema_series(bars):
    result = []
    e9 = e30 = None
    previous = None
    count = 0
    for bar in bars:
        if previous is None or bar["time"] != previous + 60:
            e9 = e30 = None
            count = 0
        close = bar["close"]
        e9 = close if e9 is None else e9 + .2*(close-e9)
        e30 = close if e30 is None else e30 + (2/31)*(close-e30)
        count += 1
        result.append({"time":bar["time"],"e9":e9 if count >= 9 else None,
                       "e30":e30 if count >= 30 else None})
        previous = bar["time"]
    return result

def historical_glass(bars, emas, asof, anchor):
    """Historical analogs in spot-only space; not a forecast or trading signal."""
    if not bars or not emas or emas[-1]["e9"] is None or positive(anchor) is None:
        return {"state":"unavailable","paths":[],"execution_authority":False}
    candidates = []
    for i in range(0,len(bars)-15,6):
        seg = bars[i:i+16]
        if seg[-1]["time"]+60 > asof or any(seg[j]["time"] != seg[j-1]["time"]+60 for j in range(1,16)):
            continue
        candidates.append(seg)
    paths = []
    for seg in candidates[-10:]:
        base = seg[0]["close"]
        paths.append({"source_start":seg[0]["time"],"source_end":seg[-1]["time"]+60,
                      "points":[{"time":asof+j*60,"price":anchor*b["close"]/base}
                                for j,b in enumerate(seg)],"probability":None})
    return {"state":"ready" if len(paths)>=2 else "unavailable",
            "version":"OBSERVER_HISTORICAL_V1","asof":asof,"paths":paths if len(paths)>=2 else [],
            "execution_authority":False,"label":"Historical comparisons, not predicted prices"}

class NautilusObserver:
    def __init__(self):
        self.bars={p:{} for p in PRODUCTS}
        self.spot={}
        self.derived={}
        self.glass={}
        self.revision={p:0 for p in PRODUCTS}
        self.ws_connected=False
        self.running=False

    def update_candles(self, product, rows, now):
        if product not in PRODUCTS:
            return
        incoming=parse_completed(rows,now)
        old=self.bars[product]
        cutoff=int(now//60)*60-(HISTORY_MINUTES+WARMUP_MINUTES)*60
        merged={t:b for t,b in {**old,**incoming}.items() if t>=cutoff}
        if merged==old and product in self.derived:
            return
        self.bars[product]=merged
        bars=[merged[t] for t in sorted(merged)]
        emas=ema_series(bars)
        shown=[i for i,b in enumerate(bars) if b["time"]>=int(now//60)*60-HISTORY_MINUTES*60]
        k=shown[0] if shown else len(bars)
        self.derived[product]=(bars[k:],emas[k:])
        if bars:
            self.glass[product]=historical_glass(bars,emas,bars[-1]["time"]+60,bars[-1]["close"])
        self.revision[product]+=1

    def update_spot(self, message, received):
        if message.get("type")!="ticker":
            return
        p=message.get("product_id")
        price=positive(message.get("price"))
        try:
            ts=datetime.fromisoformat(message["time"].replace("Z","+00:00")).timestamp()
        except (KeyError,ValueError,TypeError,AttributeError):
            return
        if p not in PRODUCTS or price is None or not 0 < ts <= received+2 or received-ts>20:
            return
        old=self.spot.get(p)
        if old and ts<=old["observed_at"]:
            return
        self.spot[p]={"price":price,"observed_at":ts,"received_at":received}
        self.revision[p]+=1

    def view(self, room, now, since=None, include_glass=True):
        product=ROOM_PRODUCTS.get(room)
        if product is None:
            return None
        candles,emas=self.derived.get(product,([],[]))
        spot=self.spot.get(product)
        current=bool(self.ws_connected and spot and 0<=now-spot["observed_at"]<=20)
        # Do not pretend a completed candle, sample, or stale quote is a live trade.
        state="live" if current else "stale" if candles else "unavailable"
        last=candles[-1]["time"] if candles else None
        glass={"state":"unavailable","paths":[],"execution_authority":False}
        if include_glass and current and last is not None and 0<=now-(last+60)<=150:
            # Use the most recent completed-candle boundary as the comparison
            # issue time. Only earlier completed bars are permitted.
            glass=self.glass.get(product,glass)
        # Cursor is last completed minute; changed/reconciled recent candles are
        # repeated. No client cursor may cause unbounded historical responses.
        start=max(0,int(since)-120) if isinstance(since,int) and last is not None and since<=last else None
        selected=candles if start is None else [b for b in candles if b["time"]>=start]
        es=emas if start is None else [b for b in emas if b["time"]>=start]
        return {"mode":"OBSERVATION_ONLY","readonly":True,"execution_authority":False,
                "practice_available":False,"product":product,"room":room,"state":state,
                "source":"COINBASE_EXCHANGE","server_now":now,"revision":self.revision[product],
                "history_end":last,"full_history":start is None,"spot":spot if current else None,
                "candles":selected,"emas":es,"looking_glass":glass,
                "contract":None,"yes":None,"no":None}

    async def fetch_page(self, session, product, start, end):
        url=REST+"/products/"+product+"/candles"
        async with session.get(url,params={"start":utc(start),"end":utc(end),"granularity":"60"}) as resp:
            resp.raise_for_status()
            return await resp.json()

    async def candle_loop(self, session):
        while True:
            now=int(time.time()//60)*60
            earliest=now-(HISTORY_MINUTES+WARMUP_MINUTES)*60
            for product in PRODUCTS:
                last=max(self.bars[product],default=None)
                start=earliest if last is None else max(earliest,min(now-180,last-120))
                try:
                    rows=[]
                    for a in range(start,now,240*60):
                        rows.extend(await self.fetch_page(session,product,a,min(a+240*60,now)))
                        await asyncio.sleep(.15)
                    self.update_candles(product,rows,time.time())
                except (aiohttp.ClientError, asyncio.TimeoutError, ValueError, TypeError):
                    # Keep genuine history, and let timestamps expose staleness.
                    pass
            await asyncio.sleep(max(2,60-time.time()%60+3))

    async def spot_loop(self, session):
        backoff=2
        while True:
            try:
                async with session.ws_connect(WS,heartbeat=20,receive_timeout=35,max_msg_size=65536) as ws:
                    await ws.send_json({"type":"subscribe","product_ids":list(PRODUCTS),
                                        "channels":["ticker_batch","heartbeat"]})
                    self.ws_connected=True
                    backoff=2
                    async for event in ws:
                        if event.type==aiohttp.WSMsgType.TEXT:
                            try:
                                data=json.loads(event.data)
                                if isinstance(data,dict): self.update_spot(data,time.time())
                            except (ValueError,TypeError): pass
                        elif event.type in (aiohttp.WSMsgType.CLOSED,aiohttp.WSMsgType.ERROR):
                            break
            except (aiohttp.ClientError,asyncio.TimeoutError):
                pass
            finally:
                self.ws_connected=False
            await asyncio.sleep(backoff)
            backoff=min(60,backoff*2)

    async def run(self):
        if not enabled() or self.running:
            return
        self.running=True
        try:
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=12),
                                            headers={"User-Agent":"CashOutAI-Observer/0.1"}) as session:
                tasks=[asyncio.create_task(self.candle_loop(session)),asyncio.create_task(self.spot_loop(session))]
                try:
                    await asyncio.gather(*tasks)
                finally:
                    for task in tasks: task.cancel()
                    await asyncio.gather(*tasks,return_exceptions=True)
        finally:
            self.running=False
