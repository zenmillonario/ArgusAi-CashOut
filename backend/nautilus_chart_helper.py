"""Demand-driven public chart data; no bot, account or execution authority.

Only an authenticated visible viewer request performs a refresh. There is no
background polling task: leases bound retained viewer state, not an idle feed.
Resource locks coalesce concurrent viewers and the two Bitcoin rooms share one
underlying-price cache. Cached timestamps never become fresh on receipt.
"""
from __future__ import annotations

import asyncio
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
import math
import re
import time
from urllib.parse import quote
from uuid import uuid4

import httpx

try:
    from .nautilus_historical_paths import historical_scenario_fan
except ImportError:
    from nautilus_historical_paths import historical_scenario_fan

ROOMS = {
    'BTC': ('BTC-USD', 'KXBTCD', 3600),
    'BTC15M': ('BTC-USD', 'KXBTC15M', 900),
    'ETH': ('ETH-USD', 'KXETH15M', 900),
    'SOL': ('SOL-USD', 'KXSOL15M', 900),
    'XRP': ('XRP-USD', 'KXXRP15M', 900),
}
LEASE_SECONDS = 30
POLL_SECONDS = 6
HISTORY_SECONDS = 60
DISCOVERY_SECONDS = 30
MAX_LEASES = 2048
MAX_VIEWERS_PER_MEMBER = 12
MAX_HISTORY = 300
MAX_QUOTE_HISTORY = 180
MAX_MARKET_PAGES = 3
MAX_PAYLOAD_BYTES = 256 * 1024
MAX_SOURCE_BYTES = 1024 * 1024
SPOT_MAX_AGE = 10
QUOTE_MAX_AGE = 3
VIEWER_ID = re.compile(r'^[A-Za-z0-9_-]{8,80}$')
TICKER_ID = re.compile(r'^[A-Z0-9_.-]{1,100}$')
COINBASE = 'https://api.exchange.coinbase.com'
KALSHI = 'https://external-api.kalshi.com/trade-api/v2'


def number(value):
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        return None
    try:
        value = float(value)
    except (ValueError, OverflowError):
        return None
    return value if math.isfinite(value) else None


def epoch(value):
    if not isinstance(value, str) or len(value) > 80:
        return None
    try:
        stamp = datetime.fromisoformat(value.replace('Z', '+00:00'))
        return stamp.timestamp() if stamp.tzinfo is not None else None
    except (ValueError, OverflowError, OSError):
        return None


def iso(value):
    return datetime.fromtimestamp(value, timezone.utc).isoformat().replace('+00:00', 'Z')


def parse_candles(payload, now):
    """Preserve observed minute buckets and gaps; never manufacture a candle."""
    if not isinstance(payload, list) or len(payload) > MAX_HISTORY:
        raise ValueError('INVALID_CANDLE_RESPONSE')
    rows = {}
    for raw in payload:
        if not isinstance(raw, list) or len(raw) < 5:
            raise ValueError('INVALID_CANDLE_ROW')
        at, low, high, opening, close = [number(v) for v in raw[:5]]
        if (any(v is None for v in (at, low, high, opening, close))
                or at <= 0 or at % 60 != 0 or not 0 < low <= min(opening, close) <= max(opening, close) <= high):
            raise ValueError('INVALID_CANDLE_VALUES')
        if at + 60 > now:
            continue  # A REST developing bucket is never a completed reference.
        row = dict(time=at, open=opening, high=high, low=low, close=close,
                   known_at=now, source='COINBASE_EXCHANGE_REST', quality='source', complete=True)
        previous = rows.get(at)
        if previous and previous != row:
            raise ValueError('CONFLICTING_CANDLE_BUCKET')
        rows[at] = row
    return [rows[t] for t in sorted(rows)][-MAX_HISTORY:]


def ema_history(candles):
    """EMA9/30 restart at each real source gap; readiness is contiguous only."""
    emas, contiguous, last, e9, e30 = [], 0, None, None, None
    for row in candles:
        if last is None or row['time'] - last != 60:
            contiguous, e9, e30 = 0, row['close'], row['close']
        else:
            e9 += (2 / 10) * (row['close'] - e9)
            e30 += (2 / 31) * (row['close'] - e30)
        contiguous += 1
        last = row['time']
        emas.append(dict(time=last, e9=e9 if contiguous >= 9 else None,
                         e30=e30 if contiguous >= 30 else None, basis='COMPLETED_SOURCE_BARS',
                         segment_start=last - (contiguous - 1) * 60))
    return emas, contiguous


def observed_candle(previous, price, stamp, received):
    """A display-only partial bar from actual visible-view ticker samples.

    Its open/high/low are sampled observations, not a claimed exchange minute
    OHLC. This row never enters completed REST history or model references.
    """
    bucket = math.floor(stamp / 60) * 60
    if bucket != math.floor(received / 60) * 60:
        return None
    if previous and previous['time'] == bucket:
        if stamp == previous['last_tick_at']:
            return previous  # A repeated source tick is not a new sample.
        return dict(previous, high=max(previous['high'], price), low=min(previous['low'], price),
                    close=price, known_at=received, last_tick_at=stamp,
                    sample_count=previous['sample_count']+1)
    return dict(time=bucket, open=price, high=price, low=price, close=price,
                complete=False, quality='sampled', source='COINBASE_PUBLIC_TICK_SAMPLES',
                known_at=received, first_tick_at=stamp, last_tick_at=stamp, sample_count=1)


def choose_market(payload, asset, now, spot):
    """Select an actually listed current contract for display, never a signal."""
    _, series, duration = ROOMS[asset]
    if (not isinstance(payload, dict) or not isinstance(payload.get('markets'), list)
            or len(payload['markets']) > 200*MAX_MARKET_PAGES or payload.get('cursor')):
        raise ValueError('INVALID_MARKET_LIST')
    valid = []
    for market in payload['markets']:
        if not isinstance(market, dict):
            continue
        ticker = market.get('ticker')
        close = epoch(market.get('close_time'))
        opened = epoch(market.get('open_time'))
        if (not isinstance(ticker, str) or not TICKER_ID.fullmatch(ticker)
                or not ticker.startswith(series + '-')
                or market.get('series_ticker') not in (None, series)
                or market.get('market_type', 'binary') != 'binary'
                or market.get('status') not in ('active', 'open')
                or close is None or not now < close <= now + duration
                or opened is None or opened > now or opened >= close):
            continue
        target = number(market.get('floor_strike'))
        if target is not None and target <= 0:
            target = None
        valid.append(dict(ticker=ticker, close_ts=close, open_ts=opened,
                          target=target, observed_at=now))
    if not valid:
        return None
    # Hourly has a strike ladder; choose the nearest actual strike in the next
    # current close, not a made-up target or the bot's last selected contract.
    earliest = min(row['close_ts'] for row in valid)
    candidates = [row for row in valid if row['close_ts'] == earliest]
    candidates.sort(key=lambda row: (abs(row['target'] - spot)
                    if row['target'] is not None and spot is not None else math.inf, row['ticker']))
    return candidates[0]


def parse_orderbook(payload, market, received):
    if not isinstance(payload, dict) or not isinstance(payload.get('orderbook_fp'), dict):
        raise ValueError('INVALID_ORDERBOOK')
    bids = {}
    for side in ('yes', 'no'):
        rows = payload['orderbook_fp'].get(side + '_dollars')
        if not isinstance(rows, list) or len(rows) > 100:
            raise ValueError('INVALID_BOOK_SIDE')
        values = []
        seen = set()
        for row in rows:
            if not isinstance(row, list) or len(row) != 2:
                raise ValueError('INVALID_BOOK_LEVEL')
            price, size = number(row[0]), number(row[1])
            if price is None or size is None or not 0 < price < 1 or size < 0 or price in seen:
                raise ValueError('INVALID_BOOK_VALUE')
            seen.add(price)
            if size > 0:
                values.append(price)
        bids[side] = max(values) if values else None
    if all(bids[side] is not None for side in ('yes', 'no')) and bids['yes'] + bids['no'] > 1 + 1e-9:
        raise ValueError('CROSSED_ORDERBOOK')
    return dict(ticker=market['ticker'], verified_at=received,
                yes_bid=bids['yes'], no_bid=bids['no'],
                yes_ask=round(1-bids['no'], 8) if bids['no'] is not None else None,
                no_ask=round(1-bids['yes'], 8) if bids['yes'] is not None else None)


class PublicChartProvider:
    """Fixed public GET endpoints, bounded responses/concurrency/timeouts."""
    def __init__(self, transport=None):
        self.slots = asyncio.Semaphore(4)
        self.transport = transport

    async def _get(self, url, params=None):
        async def fetch():
            async with httpx.AsyncClient(timeout=httpx.Timeout(3), follow_redirects=False,
                                         transport=self.transport,
                                         headers={'Accept': 'application/json', 'User-Agent': 'NautilusChartHelper/1'}) as client:
                async with client.stream('GET', url, params=params) as response:
                    response.raise_for_status()
                    body = bytearray()
                    async for chunk in response.aiter_bytes():
                        body.extend(chunk)
                        if len(body) > MAX_SOURCE_BYTES:
                            raise ValueError('SOURCE_RESPONSE_TOO_LARGE')
                    return json.loads(body)
        async with self.slots:
            # Bound the whole response, including a peer that trickles chunks.
            return await asyncio.wait_for(fetch(), timeout=3)

    async def ticker(self, product):
        if product not in {row[0] for row in ROOMS.values()}:
            raise ValueError('UNSUPPORTED_PRODUCT')
        return await self._get(COINBASE + '/products/' + product + '/ticker')

    async def candles(self, product, now):
        if product not in {row[0] for row in ROOMS.values()}:
            raise ValueError('UNSUPPORTED_PRODUCT')
        end = int(now // 60) * 60
        return await self._get(COINBASE + '/products/' + product + '/candles',
                               {'granularity': 60, 'start': iso(end - 299 * 60), 'end': iso(end)})

    async def markets(self, series, now=None):
        if series not in {row[1] for row in ROOMS.values()}:
            raise ValueError('UNSUPPORTED_SERIES')
        now = time.time() if now is None else now
        duration = next(room[2] for room in ROOMS.values() if room[1] == series)
        # Kalshi does not combine open-status and close-time filters. Bound the
        # actual close horizon, then validate each returned lifecycle locally.
        params = dict(series_ticker=series, min_close_ts=int(now),
                      max_close_ts=int(now+duration), limit=200)
        markets, cursors = [], set()
        for _ in range(MAX_MARKET_PAGES):
            payload = await self._get(KALSHI + '/markets', params)
            if (not isinstance(payload, dict) or not isinstance(payload.get('markets'), list)
                    or len(payload['markets']) > 200):
                raise ValueError('INVALID_MARKET_LIST')
            markets.extend(payload['markets'])
            cursor = payload.get('cursor')
            if not cursor:
                return dict(markets=markets, cursor='')
            if not isinstance(cursor, str) or len(cursor)>512 or cursor in cursors:
                raise ValueError('INCOMPLETE_MARKET_LIST')
            cursors.add(cursor)
            params['cursor'] = cursor
        raise ValueError('INCOMPLETE_MARKET_LIST')

    async def book(self, ticker):
        if not TICKER_ID.fullmatch(ticker) or not any(ticker.startswith(v[1]+'-') for v in ROOMS.values()):
            raise ValueError('UNSUPPORTED_TICKER')
        return await self._get(KALSHI + '/markets/' + quote(ticker, safe='') + '/orderbook', {'depth': 1})


class ChartHelper:
    def __init__(self, provider=None, clock=time.time):
        self.provider = provider or PublicChartProvider()
        self.clock = clock
        self.generation = uuid4().hex[:12]
        self.leases = {}
        self.products = {name: dict(lock=asyncio.Lock(), ticker_at=-math.inf, history_at=-math.inf,
                                   price=None, source_ts=None, candles=[], scale=None, errors={}, observed_candle=None)
                         for name in {value[0] for value in ROOMS.values()}}
        self.rooms = {asset: dict(lock=asyncio.Lock(), discovery_at=-math.inf, book_at=-math.inf,
                                 market=None, book=None, targets=[], quotes=[], errors={}) for asset in ROOMS}

    def _prune(self, now):
        self.leases = {key: expiry for key, expiry in self.leases.items() if expiry > now}

    def touch(self, member, asset, viewer):
        if asset not in ROOMS or not isinstance(viewer, str) or not VIEWER_ID.fullmatch(viewer):
            raise ValueError('INVALID_HELPER_VIEW')
        now = self.clock()
        self._prune(now)
        key = (str(member), asset, viewer)
        if key not in self.leases and (len(self.leases) >= MAX_LEASES
                or sum(k[0] == str(member) for k in self.leases) >= MAX_VIEWERS_PER_MEMBER):
            raise ValueError('TOO_MANY_HELPER_VIEWS')
        self.leases[key] = now + LEASE_SECONDS
        return self.leases[key]

    def release(self, member, asset, viewer):
        self._prune(self.clock())
        self.leases.pop((str(member), asset, viewer), None)
        return dict(released=True, role='MARKET_HELPER')

    def active(self, asset):
        self._prune(self.clock())
        return any(key[1] == asset for key in self.leases)

    async def _product(self, product):
        cache = self.products[product]
        async with cache['lock']:
            now = self.clock()
            if cache['observed_candle'] and cache['observed_candle']['time'] != math.floor(now/60)*60:
                cache['observed_candle'] = None
            tasks = []
            if now - cache['ticker_at'] >= POLL_SECONDS:
                cache['ticker_at'] = now
                tasks.append(('spot', self.provider.ticker(product)))
            # Refresh once when a new completed minute becomes observable,
            # instead of letting the initial request's phase delay every bar.
            # A failed history read still has a full 60-second retry backoff.
            new_minute = (math.isfinite(cache['history_at'])
                          and math.floor(now/60) > math.floor(cache['history_at']/60))
            if (now - cache['history_at'] >= HISTORY_SECONDS
                    or (new_minute and not cache['errors'].get('candles'))):
                cache['history_at'] = now
                tasks.append(('candles', self.provider.candles(product, now)))
            results = await asyncio.gather(*(task for _, task in tasks), return_exceptions=True)
            received = self.clock()
            for (name, _), result in zip(tasks, results):
                try:
                    if isinstance(result, BaseException):
                        raise ValueError('PUBLIC_SOURCE_UNAVAILABLE')
                    if name == 'spot':
                        price, stamp = number(result.get('price')), epoch(result.get('time'))
                        if price is None or price <= 0 or stamp is None or not 0 < stamp <= received + 2:
                            raise ValueError('INVALID_TICKER')
                        if cache['source_ts'] is not None and stamp < cache['source_ts']:
                            raise ValueError('OUT_OF_ORDER_TICKER')
                        if stamp == cache['source_ts'] and price != cache['price']:
                            raise ValueError('CONFLICTING_TICKER')
                        cache['price'], cache['source_ts'] = price, stamp
                        cache['observed_candle'] = observed_candle(cache['observed_candle'], price, stamp, received)
                    else:
                        candles = parse_candles(result, received)
                        if not candles:
                            raise ValueError('NO_COMPLETED_CANDLES')
                        # Preserve first-observation times for unchanged rows.
                        previous = {row['time']: row for row in cache['candles']}
                        for row in candles:
                            old = previous.get(row['time'])
                            if old and all(old[k] == row[k] for k in ('open', 'high', 'low', 'close')):
                                row['known_at'] = old['known_at']
                        cache['candles'] = candles
                        if cache['scale'] is None:
                            cache['scale'] = 1 if product == 'BTC-USD' else 60000/candles[-1]['close']
                    cache['errors'].pop(name, None)
                except (ValueError, TypeError, AttributeError):
                    cache['errors'][name] = 'PUBLIC_SOURCE_UNAVAILABLE'
            return cache

    async def _room(self, asset, spot):
        cache = self.rooms[asset]
        async with cache['lock']:
            if not self.active(asset):
                return cache
            now = self.clock()
            market = cache['market']
            if market and market['close_ts'] <= now:
                cache['market'], cache['book'], cache['discovery_at'], cache['book_at'] = None, None, -math.inf, -math.inf
            if now - cache['discovery_at'] >= DISCOVERY_SECONDS:
                cache['discovery_at'] = now
                try:
                    payload = await self.provider.markets(ROOMS[asset][1], now)
                    market = choose_market(payload, asset, self.clock(), spot)
                    if (market or {}).get('ticker') != (cache['market'] or {}).get('ticker'):
                        cache['book'], cache['book_at'] = None, -math.inf
                    cache['market'] = market
                    if market and market['target'] is not None:
                        target = dict(ticker=market['ticker'], target=market['target'],
                                      start_ts=market['open_ts'], close_ts=market['close_ts'], observed_at=market['observed_at'])
                        previous = next((row for row in cache['targets'] if row['ticker'] == market['ticker']), None)
                        if not previous or any(previous[k] != target[k] for k in ('target', 'start_ts', 'close_ts')):
                            cache['targets'] = [row for row in cache['targets'] if row['ticker'] != market['ticker']]
                            cache['targets'].append(target)
                            cache['targets'] = cache['targets'][-32:]
                    cache['errors'].pop('market', None)
                except Exception as exc:
                    cache['errors']['market'] = ('INCOMPLETE_MARKET_LIST'
                        if isinstance(exc, ValueError) and str(exc) == 'INCOMPLETE_MARKET_LIST'
                        else 'PUBLIC_MARKET_UNAVAILABLE')
            market = cache['market']
            now = self.clock()
            if self.active(asset) and market and market['close_ts'] > now and now - cache['book_at'] >= POLL_SECONDS:
                cache['book_at'] = now
                try:
                    payload = await self.provider.book(market['ticker'])
                    received = self.clock()
                    if received >= market['close_ts']:
                        cache['market'], cache['book'] = None, None
                    else:
                        book = parse_orderbook(payload, market, received)
                        cache['book'] = book
                        cache['quotes'].append(dict(time=received, **{k: book[k] for k in ('ticker', 'yes_bid', 'yes_ask', 'no_bid', 'no_ask')}))
                        cache['quotes'] = cache['quotes'][-MAX_QUOTE_HISTORY:]
                    cache['errors'].pop('quote', None)
                except Exception:
                    cache['errors']['quote'] = 'PUBLIC_BOOK_UNAVAILABLE'
            return cache

    def _snapshot(self, asset, product, room):
        now = self.clock()
        candles = product['candles']
        emas, contiguous = ema_history(candles)
        spot, source = product['price'], product['source_ts']
        # The chart may show newly received/revised history, but a comparison
        # anchored to an earlier source tick cannot claim it was known then.
        # Its EMA anchor, slope, readiness and paths use one causal candle set.
        anchor_rows = [row for row in candles if source is not None
                       and row['known_at'] <= source and row['time']+60 <= source]
        anchor_emas, anchor_count = ema_history(anchor_rows)
        completed_e9 = anchor_emas[-1]['e9'] if anchor_emas else None
        completed_e30 = anchor_emas[-1]['e30'] if anchor_emas else None
        fresh = source is not None and 0 <= now-source <= SPOT_MAX_AGE and not product['errors'].get('spot')
        history_current = bool(candles and 0 <= now-candles[-1]['time']-60 <= 120)
        adjacent = bool(source is not None and anchor_rows and 0 <= source-anchor_rows[-1]['time']-60 < 60)
        e9 = completed_e9 + (2/10)*(spot-completed_e9) if adjacent and completed_e9 is not None and spot is not None else completed_e9
        e30 = completed_e30 + (2/31)*(spot-completed_e30) if adjacent and completed_e30 is not None and spot is not None else completed_e30
        market = room['market'] if room['market'] and room['market']['close_ts'] > now else None
        ticker, close = (market['ticker'], market['close_ts']) if market else (None, None)
        target = market['target'] if market else None
        slope = anchor_emas[-1]['e9'] - anchor_emas[-2]['e9'] if anchor_count >= 10 else None
        glass = dict(status='UNAVAILABLE', reason='Waiting for current source candles and a listed contract', execution_authority=False)
        if asset != 'BTC' and fresh and history_current and anchor_count >= 30 and adjacent and market:
            scale = product['scale'] or 1
            scaled = [dict(row, close=row['close']*scale) for row in anchor_rows]
            glass = historical_scenario_fan(scaled, source_ts=source, btc=spot*scale, e9=e9*scale,
                                             ticker=ticker, close_ts=close,
                                             observed_ema9_slope_per_min=slope*scale if slope is not None else None)
            if scale != 1:
                for path in glass.get('paths', []):
                    for point in path['points']:
                        point['btc'] /= scale
                        point['e9'] /= scale
                if glass.get('observations'):
                    glass['observations']['ema9_slope_per_min'] /= scale
            glass.update(kind='HISTORICAL_COMPARISON', comparison_ready=slope is not None,
                         anchor=dict(issued_at=source, btc=spot, ema9=e9, ema9_basis='FORMING_SOURCE_TICK',
                                     completed_bars=anchor_count, segment_start_ts=anchor_emas[-1]['segment_start']))
        elif asset == 'BTC':
            glass['reason'] = 'Hourly room: the 15-minute Looking Glass comparison is not issued here'
        book = room['book'] if market and room['book'] and room['book']['ticker'] == ticker else None
        quote_fresh = bool(book and any(book[key] is not None for key in ('yes_bid', 'no_bid'))
                           and 0 <= now-book['verified_at'] <= QUOTE_MAX_AGE and not room['errors'].get('quote'))
        values = {key: book[key] if quote_fresh else None for key in ('yes_bid','yes_ask','no_bid','no_ask')}
        quote_data = dict(ticker=ticker, source='KALSHI_PUBLIC_BOOK', fresh=quote_fresh,
                          valid_until=min(book['verified_at']+QUOTE_MAX_AGE, close) if book else None,
                          reason='Observed public quote for chart study only', last_verified=deepcopy(book), **values)
        snapshot = dict(mode='MARKET_HELPER_READONLY', readonly=True, server_now=now,
            application=dict(dashboard_build='CHART_HELPER_1', engine_version=None, ui_protocol=1),
            run=dict(name='MEMBER_CHART_HELPER', run_id=f'CHART_HELPER_{self.generation}_{asset}',
                     role='CHART_HELPER', fresh=fresh, stopped=False, review=False, updated=source),
            asset=dict(symbol=asset, source_product=ROOMS[asset][0], normalization=product['scale'] or 1,
                       actual_spot=spot, actual_target=target),
            market=dict(ticker=ticker, btc=spot, close_ts=close, time=source, fresh=fresh, target=target, e9=e9, e30=e30),
            quote=quote_data, candles=deepcopy(candles), emas=emas, targets=deepcopy(room['targets']),
            observed_candle=deepcopy(product['observed_candle']) if product['observed_candle']
                and product['observed_candle']['time'] == math.floor(now/60)*60 else None,
            quotes=deepcopy(room['quotes']), positions=[], trades=[], commands=[], feed=[], accounting={},
            clock=dict(verified=False, estimated=bool(market), close_ts=close,
                       valid_until=now+POLL_SECONDS if market else None, status='LISTED CONTRACT TIME · LOCAL DISPLAY ESTIMATE'),
            looking_glass=glass,
            history=dict(available_completed_minutes=len(candles), contiguous_completed=contiguous,
                         source_anchor_contiguous=anchor_count,
                         ema9_ready=contiguous>=9, ema30_ready=contiguous>=30,
                         status='CURRENT' if history_current else 'STALE'),
            health=dict(price=dict(status='CURRENT' if fresh else 'UNAVAILABLE', updated=source, reason='Coinbase public ticker'),
                        physical=dict(status='CURRENT' if history_current and contiguous>=30 else 'UNAVAILABLE',
                                      updated=source, reason='Completed public candles; gaps preserved'),
                        quotes=dict(status='CURRENT' if quote_fresh else 'UNAVAILABLE',
                                    updated=book['verified_at'] if book else None, reason='Kalshi public book · display only')),
            chart_helper=dict(adviser_only=True, execution_authority=False, source='PUBLIC_MARKET_DATA',
                              sampling='VIEWER_REQUESTED', bot_state='SEPARATE', quote_authority=False,
                              source_errors={**product['errors'], **room['errors']}))
        history = {key: snapshot[key] for key in ('candles','emas','targets')}
        version = hashlib.sha256(json.dumps(history, sort_keys=True, separators=(',', ':')).encode()).hexdigest()[:24]
        return snapshot, version, 'live' if fresh and candles else 'stale' if candles else 'unavailable'

    async def read(self, member, asset, viewer, history_version=None):
        lease = self.touch(member, asset, viewer)
        product_name = ROOMS[asset][0]
        # Discovery uses the last known spot only to choose a displayed hourly
        # strike; refresh the product first so a resumed view has a real anchor.
        product = await self._product(product_name)
        room = await self._room(asset, product['price']) if self.active(asset) else self.rooms[asset]
        snapshot, version, state = self._snapshot(asset, product, room)
        unchanged = history_version == version
        if unchanged:
            for key in ('candles','emas','targets'):
                snapshot.pop(key)
        result = dict(role='MARKET_HELPER', state=state, snapshot=snapshot,
                      history_version=version, history_unchanged=unchanged,
                      lease_until=lease, poll_after_ms=POLL_SECONDS*1000)
        if len(json.dumps(result, separators=(',', ':')).encode()) > MAX_PAYLOAD_BYTES:
            raise ValueError('HELPER_RESPONSE_TOO_LARGE')
        return result
