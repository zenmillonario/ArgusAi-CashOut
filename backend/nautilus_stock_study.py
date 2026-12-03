"""Licensed stock-candle research adapter; disabled until display rights are confirmed.

Only completed US equity/ETF intraday candles, no quote/execution authority.
A bounded shared memory cache and request budget protect upstream usage.
"""
import asyncio
from collections import OrderedDict, deque
from datetime import datetime, timezone
import json
import math
import os
import re
import time
from zoneinfo import ZoneInfo

import aiohttp

BASE = "https://api.twelvedata.com/time_series"
INTERVALS = {"1min": 60, "5min": 300, "15min": 900}
EXCHANGES = {"NASDAQ": ("NASDAQ",), "NYSE": ("NYSE",),
             "AMEX": ("NYSE AMERICAN", "NYSE ARCA", "NYSE MKT", "AMEX")}
US_EXCHANGES = {v for values in EXCHANGES.values() for v in values}
TYPES = {"Common Stock", "ETF", "Exchange Traded Fund", "American Depositary Receipt",
         "Depositary Receipt", "Preferred Stock", "REIT", "Closed-end Fund"}
MAX_ROWS = 600
MAX_CACHE = 24
MAX_RESPONSE = 1024 * 1024

class StockUnavailable(Exception):
    pass

def configured():
    return (os.environ.get("NAUTILUS_STOCK_DISPLAY_LICENSED") == "1"
            and bool(os.environ.get("TWELVE_DATA_API_KEY", "").strip()))

def identity(symbol, interval):
    if not isinstance(symbol, str) or interval not in INTERVALS:
        raise ValueError("Unsupported stock interval.")
    symbol = symbol.strip().upper()
    if not re.fullmatch(r"(?:(?:NASDAQ|NYSE|AMEX):)?[A-Z][A-Z0-9.\-]{0,14}", symbol):
        raise ValueError("Looking Glass supports US-listed stock/ETF tickers.")
    exchange, ticker = symbol.split(":", 1) if ":" in symbol else ("", symbol)
    return exchange, ticker, interval

def positive(value):
    try:
        p = float(value)
        return p if math.isfinite(p) and p > 0 else None
    except (ValueError, TypeError, OverflowError):
        return None

def parse_series(payload, key, now):
    exchange, ticker, interval = key
    seconds = INTERVALS[interval]
    if not isinstance(payload, dict) or payload.get("status") != "ok":
        raise StockUnavailable("Stock history is unavailable.")
    meta = payload.get("meta")
    rows = payload.get("values")
    if (not isinstance(meta, dict) or not isinstance(rows, list) or len(rows)>MAX_ROWS+1
            or meta.get("symbol") != ticker or meta.get("currency") != "USD"
            or meta.get("interval") != interval or meta.get("exchange") not in US_EXCHANGES
            or (exchange and meta.get("exchange") not in EXCHANGES[exchange])
            or meta.get("type") not in TYPES):
        raise StockUnavailable("The returned stock identity did not match the supported request.")
    bars = {}
    for row in rows:
        if not isinstance(row, dict): continue
        try:
            # The request explicitly asks for UTC intraday timestamps.
            stamp = datetime.strptime(row["datetime"], "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
            t = int(stamp.timestamp())
        except (KeyError, TypeError, ValueError, OverflowError):
            continue
        local = stamp.astimezone(ZoneInfo("America/New_York"))
        minutes = local.hour*60+local.minute
        if (t % seconds or t + seconds > now or local.weekday()>=5
                or not 570 <= minutes < 960 or (minutes-570) % (seconds//60)):
            continue
        o,h,l,c = [positive(row.get(k)) for k in ("open","high","low","close")]
        if None in (o,h,l,c) or not l <= min(o,c) <= max(o,c) <= h:
            continue
        bar = {"time":t,"open":o,"high":h,"low":l,"close":c,
               "complete":True,"source":"TWELVE_DATA"}
        if t in bars and bars[t] != bar:
            raise StockUnavailable("Conflicting candle observations.")
        bars[t] = bar
    ordered = [bars[t] for t in sorted(bars)][-MAX_ROWS:]
    if not ordered:
        raise StockUnavailable("No completed regular-session candles returned.")
    # Standard EMA over actual observed trading bars (no overnight filler).
    # Analog comparison separately disallows windows spanning timestamp gaps.
    e9=e30=None
    emas=[]
    for i,b in enumerate(ordered):
        c=b["close"]
        e9=c if e9 is None else e9+.2*(c-e9)
        e30=c if e30 is None else e30+(2/31)*(c-e30)
        emas.append({"time":b["time"],"e9":e9 if i>=8 else None,"e30":e30 if i>=29 else None})
    return {"mode":"OBSERVATION_ONLY","readonly":True,"execution_authority":False,
            "practice_available":False,"state":"historical","source":"TWELVE_DATA",
            "product":meta["exchange"]+":"+ticker,"interval":seconds,
            "history_end":ordered[-1]["time"],"full_history":True,
            "candles":ordered,"emas":emas,"spot":None,"server_now":now,
            "contract":None,"yes":None,"no":None,"market_data_delay":"not_verified"}

class StockStudy:
    def __init__(self, fetch=None, monotonic=time.monotonic, clock=time.time):
        self.fetch=fetch or self.fetch_provider
        self.monotonic=monotonic
        self.clock=clock
        self.cache=OrderedDict()
        self.calls=deque()
        self.lock=asyncio.Lock()
        self.block_until=0

    async def fetch_provider(self, key):
        exchange,ticker,interval=key
        params={"symbol":ticker,"interval":interval,"timezone":"UTC",
                "outputsize":str(MAX_ROWS),"country":"United States",
                "prepost":"false","order":"desc"}
        if exchange in ("NASDAQ","NYSE"): params["exchange"]=exchange
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=12),
                        headers={"Authorization":"apikey "+os.environ["TWELVE_DATA_API_KEY"]}) as session:
            async with session.get(BASE,params=params,allow_redirects=False) as resp:
                if resp.status != 200: raise StockUnavailable("Stock provider unavailable.")
                raw=bytearray()
                async for chunk in resp.content.iter_chunked(16384):
                    raw.extend(chunk)
                    if len(raw)>MAX_RESPONSE: raise StockUnavailable("Stock response exceeded limit.")
                return json.loads(raw)

    async def get(self,symbol,interval):
        if not configured(): raise StockUnavailable("Licensed stock data is not configured.")
        key=identity(symbol,interval)
        # Fail quickly instead of queuing a large number of member requests.
        if self.lock.locked():
            cached=self.cache.get(key)
            if cached and cached[1]:
                return {**cached[1],"state":"historical","cache_status":"cached"}
            raise StockUnavailable("Stock history is being refreshed. Try again shortly.")
        async with self.lock:
            now=self.monotonic()
            cached=self.cache.get(key)
            if cached:
                self.cache.move_to_end(key)
                if now<cached[0]:
                    if cached[1]: return {**cached[1],"cache_status":"cached"}
                    raise StockUnavailable("Stock history temporarily unavailable.")
            while self.calls and now-self.calls[0]>=86400: self.calls.popleft()
            if now<self.block_until or len(self.calls)>=300 or sum(now-t<60 for t in self.calls)>=8:
                if cached and cached[1]: return {**cached[1],"state":"historical","cache_status":"budget-limited"}
                raise StockUnavailable("Stock study request budget reached.")
            self.calls.append(now)
            try:
                payload=await self.fetch(key)
                feed=parse_series(payload,key,self.clock())
            except (StockUnavailable,aiohttp.ClientError,asyncio.TimeoutError,ValueError,KeyError,TypeError):
                self.block_until=now+30
                self.cache[key]=(now+60,cached[1] if cached else None)
                while len(self.cache)>MAX_CACHE: self.cache.popitem(last=False)
                if cached and cached[1]: return {**cached[1],"cache_status":"stale"}
                raise StockUnavailable("Stock history temporarily unavailable.") from None
            self.cache[key]=(now+max(60,INTERVALS[interval]),feed)
            while len(self.cache)>MAX_CACHE: self.cache.popitem(last=False)
            return {**feed,"cache_status":"refreshed"}
