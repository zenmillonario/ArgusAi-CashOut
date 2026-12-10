"""Real helper/model/router behavior with public-source fixtures; no network."""
import asyncio
from collections import Counter
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi import FastAPI, HTTPException
import httpx
import nautilus_api as api
import nautilus_chart_helper as helper_module
from nautilus_chart_helper import ChartHelper, PublicChartProvider, ROOMS, parse_candles, parse_orderbook, choose_market, iso
from backend.tests.test_nautilus_api import FakeCollection, HEADERS, packet

NOW = 1_900_000_025.0
PRICES = {'BTC-USD': 50000, 'ETH-USD': 3000, 'SOL-USD': 100, 'XRP-USD': .8}


class Clock:
    def __init__(self): self.now = NOW
    def __call__(self): return self.now
    def advance(self, seconds): self.now += seconds


class Sources:
    def __init__(self, clock):
        self.clock, self.calls = clock, Counter()
        self.fail_spot = self.fail_book = self.fail_market = False
        self.fail_history = False
        self.gap = False
        self.revise_latest = False
        self.price_delta = 0
        self.tick_stamp = None
        self.pause = None

    async def ticker(self, product):
        self.calls['ticker', product] += 1
        if self.pause is not None: await self.pause.wait()
        if self.fail_spot: raise RuntimeError('source fixture failure')
        return dict(price=str(PRICES[product]+self.price_delta),
                    time=iso(self.clock()-.1 if self.tick_stamp is None else self.tick_stamp))

    async def candles(self, product, now):
        self.calls['candles', product] += 1
        if self.fail_history: raise RuntimeError('history fixture failure')
        end = int(now//60)*60
        price = PRICES[product]
        rows = []
        for index in range(100):
            at = end-(100-index)*60
            close = price*(1+(index%17-8)*.0001)
            if self.revise_latest and index == 99: close += price*.01
            if self.gap and index == 95: continue
            rows.append([at, close*.9999, close*1.0001, close*.99995, close, 2])
        # Include a real but unfinished API bucket; it must never be a reference.
        rows.append([end, price, price, price, price, 1])
        return list(reversed(rows))

    async def markets(self, series, now=None):
        self.calls['markets', series] += 1
        if self.fail_market: raise RuntimeError('market fixture failure')
        duration = 3600 if series == 'KXBTCD' else 900
        close = (int(self.clock()//duration)+1)*duration
        product = next(value[0] for value in ROOMS.values() if value[1] == series)
        return dict(markets=[dict(ticker=f'{series}-{int(close)}', market_type='binary', status='active',
                                 close_time=iso(close), open_time=iso(close-duration), floor_strike=PRICES[product])])

    async def book(self, ticker):
        self.calls['book', ticker] += 1
        if self.fail_book: raise RuntimeError('book fixture failure')
        return dict(orderbook_fp=dict(yes_dollars=[['0.1900', '2.00']], no_dollars=[['0.8000', '3.00']]))


class ChartHelperTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.clock = Clock()
        self.source = Sources(self.clock)
        self.helper = ChartHelper(self.source, self.clock)

    async def read(self, asset='BTC15M', viewer='viewer_123', version=None):
        return await self.helper.read('member', asset, viewer, version)

    async def test_zero_viewers_never_starts_a_feed_and_release_or_expiry_stops_new_work(self):
        await asyncio.sleep(0)
        self.assertEqual(self.source.calls, {})
        first = await self.read()
        self.assertTrue(self.helper.active('BTC15M'))
        count = self.source.calls.copy()
        self.helper.release('member', 'BTC15M', 'viewer_123')
        self.clock.advance(600)
        await asyncio.sleep(0)
        self.assertFalse(self.helper.active('BTC15M'))
        self.assertEqual(self.source.calls, count)
        await self.read()
        self.clock.advance(31)
        self.assertFalse(self.helper.active('BTC15M'))
        self.assertGreater(first['lease_until'], NOW)

    async def test_release_during_source_fetch_does_not_start_followup_market_requests(self):
        self.source.pause = asyncio.Event()
        pending = asyncio.create_task(self.read())
        await asyncio.sleep(0)
        self.helper.release('member', 'BTC15M', 'viewer_123')
        self.source.pause.set()
        await pending
        self.assertFalse(any(key[0] in ('markets','book') for key in self.source.calls))

    async def test_concurrent_viewers_share_requests_and_bitcoin_rooms_share_history(self):
        result = await asyncio.gather(*(self.helper.read(f'm{i}', 'BTC15M', f'viewer_{i:03d}') for i in range(20)))
        self.assertTrue(all(row['snapshot']['market']['btc'] == 50000 for row in result))
        self.assertEqual(self.source.calls['ticker','BTC-USD'], 1)
        self.assertEqual(self.source.calls['candles','BTC-USD'], 1)
        self.assertEqual(self.source.calls['markets','KXBTC15M'], 1)
        await self.read('BTC')
        self.assertEqual(self.source.calls['ticker','BTC-USD'], 1)
        self.assertEqual(self.source.calls['candles','BTC-USD'], 1)
        self.assertEqual(self.source.calls['markets','KXBTCD'], 1)

    async def test_history_revision_suppresses_duplicate_arrays_and_remains_bounded(self):
        first = await self.read()
        self.clock.advance(6.1)
        second = await self.read(version=first['history_version'])
        self.assertTrue(second['history_unchanged'])
        for name in ('candles','emas','targets'): self.assertNotIn(name, second['snapshot'])
        self.assertLess(len(json.dumps(second).encode()), helper_module.MAX_PAYLOAD_BYTES)
        self.assertEqual(self.source.calls['candles','BTC-USD'], 1)
        self.clock.advance(61)
        third = await self.read(version=first['history_version'])
        self.assertFalse(third['history_unchanged'])
        self.assertIn('candles', third['snapshot'])
        self.assertLessEqual(len(third['snapshot']['candles']), helper_module.MAX_HISTORY)

    async def test_partial_bar_is_only_observed_ticks_and_does_not_invalidate_completed_history(self):
        first = await self.read()
        self.clock.advance(6.1); self.source.price_delta = 20
        second = await self.read(version=first['history_version'])
        self.clock.advance(6.1); self.source.price_delta = -10
        third = await self.read(version=first['history_version'])
        row = third['snapshot']['observed_candle']
        self.assertEqual((row['open'],row['high'],row['low'],row['close']), (50000,50020,49990,49990))
        self.assertEqual(row['sample_count'], 3)
        self.assertEqual(row['time'], int(NOW//60)*60)
        self.assertFalse(row['complete']); self.assertEqual(row['quality'],'sampled')
        self.assertEqual(row['last_tick_at'], third['snapshot']['market']['time'])
        self.assertEqual(row['known_at'], third['snapshot']['server_now'])
        self.assertTrue(second['history_unchanged']); self.assertTrue(third['history_unchanged'])
        self.assertNotIn('candles', third['snapshot'])
        self.assertTrue(all(item['complete'] and item['quality']=='source' for item in first['snapshot']['candles']))

    async def test_partial_bar_clears_at_rollover_without_becoming_completed_history(self):
        first = await self.read(); old_bucket = first['snapshot']['observed_candle']['time']
        self.clock.now = old_bucket + 60.1
        self.source.fail_spot = True
        result = await self.read()
        self.assertIsNone(result['snapshot']['observed_candle'])
        self.assertTrue(all(row['complete'] and row['source']=='COINBASE_EXCHANGE_REST' for row in result['snapshot']['candles']))
        self.assertEqual(self.source.calls['candles','BTC-USD'], 2)

    async def test_sampled_ticks_are_monotone_and_conflicting_duplicates_cannot_change_the_bar(self):
        first = await self.read(); observed = first['snapshot']['observed_candle']
        self.source.tick_stamp = first['snapshot']['market']['time']
        self.clock.advance(6.1)
        duplicate = await self.read()
        self.assertEqual(duplicate['snapshot']['observed_candle'], observed)
        self.source.price_delta = 1; self.clock.advance(6.1)
        conflict = await self.read()
        self.assertEqual(conflict['snapshot']['observed_candle'], observed)
        self.assertFalse(conflict['snapshot']['run']['fresh'])
        self.source.tick_stamp -= 1; self.clock.advance(6.1)
        earlier = await self.read()
        self.assertEqual(earlier['snapshot']['observed_candle'], observed)

    async def test_history_refreshes_once_per_new_minute_and_failure_has_sixty_second_backoff(self):
        await self.read()
        self.clock.now = (int(NOW//60)+1)*60+.1
        self.source.fail_history = True
        await self.read()
        self.assertEqual(self.source.calls['candles','BTC-USD'], 2)
        self.clock.advance(6.1); await self.read()
        self.assertEqual(self.source.calls['candles','BTC-USD'], 2)
        self.clock.advance(54); self.source.fail_history = False
        result = await self.read()
        self.assertEqual(self.source.calls['candles','BTC-USD'], 3)
        self.assertEqual(result['snapshot']['candles'][-1]['time'], int(self.clock()//60)*60-60)

    async def test_market_and_book_failure_cannot_disable_actual_spot_chart_or_invent_contract(self):
        self.source.fail_market = True
        result = await self.read()
        self.assertEqual(result['state'], 'live')
        self.assertEqual(result['snapshot']['market']['btc'], 50000)
        for key in ('ticker','target','close_ts'): self.assertIsNone(result['snapshot']['market'][key])
        self.assertEqual(result['snapshot']['looking_glass']['status'], 'UNAVAILABLE')
        self.assertIsNone(result['snapshot']['quote']['yes_bid'])
        self.assertTrue(result['snapshot']['candles'])

    async def test_incomplete_discovery_is_explicit_without_a_partial_contract(self):
        async def incomplete(series, now=None):
            raise ValueError('INCOMPLETE_MARKET_LIST')
        self.source.markets = incomplete
        result = await self.read('BTC')
        self.assertEqual(result['snapshot']['chart_helper']['source_errors']['market'], 'INCOMPLETE_MARKET_LIST')
        self.assertIsNone(result['snapshot']['market']['ticker'])
        self.assertIsNone(result['snapshot']['market']['target'])
        self.assertFalse(any(key[0] == 'book' for key in self.source.calls))

    async def test_stale_sources_do_not_renew_quote_or_path_validity(self):
        first = await self.read()
        observed = first['snapshot']['quote']['last_verified']['verified_at']
        self.clock.advance(6.1)
        self.source.fail_book = True
        second = await self.read()
        self.assertFalse(second['snapshot']['quote']['fresh'])
        self.assertIsNone(second['snapshot']['quote']['yes_bid'])
        self.assertEqual(second['snapshot']['quote']['last_verified']['verified_at'], observed)
        self.source.fail_spot = True
        self.clock.advance(11)
        third = await self.read()
        self.assertEqual(third['state'], 'stale')
        self.assertFalse(third['snapshot']['run']['fresh'])
        self.assertEqual(third['snapshot']['looking_glass']['status'], 'UNAVAILABLE')

    async def test_real_gap_clears_ema_readiness_and_does_not_create_comparison_paths(self):
        self.source.gap = True
        first = await self.read()
        self.clock.advance(6.1)
        second = await self.read()
        self.assertEqual(first['snapshot']['history']['contiguous_completed'], 4)
        self.assertFalse(second['snapshot']['history']['ema30_ready'])
        self.assertEqual(second['snapshot']['looking_glass']['status'], 'UNAVAILABLE')
        self.assertIsNone(second['snapshot']['market']['e9'])

    async def test_newly_received_revision_cannot_change_an_earlier_tick_anchor_or_slope(self):
        await self.read()
        self.clock.advance(6.1)
        await self.read()
        # Force a history refresh without crossing a minute; the revised close
        # is learned after the exchange timestamp of this refresh's ticker.
        self.source.revise_latest = True
        self.helper.products['BTC-USD']['history_at'] = -float('inf')
        self.clock.advance(6.1)
        result = await self.read()
        snap = result['snapshot']; stamp = snap['market']['time']
        known = [row for row in snap['candles'] if row['known_at'] <= stamp and row['time']+60 <= stamp]
        em, count = helper_module.ema_history(known)
        self.assertEqual(snap['market']['e9'], em[-1]['e9'])
        self.assertEqual(snap['history']['source_anchor_contiguous'], count)
        self.assertGreater(snap['candles'][-1]['known_at'], stamp)
        self.assertEqual(snap['looking_glass']['status'], 'UNAVAILABLE')
        self.assertNotIn('observations', snap['looking_glass'])
        # A later actual source tick may now use the recorded revision.
        self.clock.advance(6.1)
        recovered = (await self.read())['snapshot']
        self.assertEqual(recovered['looking_glass']['status'], 'PARTIAL')
        self.assertEqual(recovered['looking_glass']['anchor']['ema9'], recovered['market']['e9'])

    async def test_historical_model_matches_native_file_and_all_paths_use_actual_completed_changes(self):
        model = Path(helper_module.__file__).with_name('nautilus_historical_paths.py')
        self.assertEqual(hashlib.sha256(model.read_bytes()).hexdigest(),
                         'da901f9ae0d13034cf8bc0c22271654ea1ba52cfd18772d29abb8819ffb04f83')
        await self.read()
        self.clock.advance(6.1)
        result = await self.read()
        snapshot, glass = result['snapshot'], result['snapshot']['looking_glass']
        self.assertEqual(glass['status'], 'PARTIAL')
        rows = {row['time']: row for row in snapshot['candles']}
        for path in glass['paths']:
            start = path['historical_source_start_ts']
            anchor = rows[start]['close']
            self.assertIs(path['execution_authority'], False)
            self.assertIsNone(path['probability'])
            for index, point in enumerate(path['points']):
                row = rows[start+index*60]
                self.assertLessEqual(row['time']+60, glass['source_ts'])
                self.assertLessEqual(row['known_at'], glass['source_ts'])
                self.assertAlmostEqual(point['btc'], snapshot['market']['btc']+row['close']-anchor)
            self.assertEqual(path['points'][0]['time'], snapshot['market']['time'])
            self.assertEqual(path['points'][-1]['time'], glass['source_ts']+900)
        self.assertEqual(glass['valid_until'], glass['source_ts']+3)

    async def test_all_five_rooms_use_correct_actual_prices_and_hourly_does_not_forge_15m_glass(self):
        for asset, (product, _, _) in ROOMS.items():
            await self.read(asset)
        self.clock.advance(6.1)
        for asset, (product, _, _) in ROOMS.items():
            result = await self.read(asset)
            snapshot = result['snapshot']
            self.assertEqual(snapshot['asset']['symbol'], asset)
            self.assertEqual(snapshot['market']['btc'], PRICES[product])
            if asset == 'BTC':
                self.assertEqual(snapshot['looking_glass']['status'], 'UNAVAILABLE')
            else:
                self.assertEqual(snapshot['looking_glass']['status'], 'PARTIAL')
                for path in snapshot['looking_glass']['paths']:
                    self.assertAlmostEqual(path['points'][0]['btc'], PRICES[product])
                    if asset == 'XRP': self.assertLess(max(p['btc'] for p in path['points']), 1)
            self.assertEqual(snapshot['positions'], [])
            self.assertEqual(snapshot['trades'], [])
            self.assertEqual(snapshot['mode'], 'MARKET_HELPER_READONLY')

    async def test_rollover_clears_prior_quote_and_only_uses_an_actual_new_listing(self):
        first = await self.read()
        old = first['snapshot']['market']['ticker']
        self.clock.now = first['snapshot']['market']['close_ts'] + .1
        self.source.fail_market = True
        result = await self.read()
        self.assertIsNone(result['snapshot']['market']['ticker'])
        self.assertIsNone(result['snapshot']['quote']['last_verified'])
        self.assertEqual(result['snapshot']['looking_glass']['status'], 'UNAVAILABLE')
        self.assertNotIn(old, str(result['snapshot']['quote']))

    async def test_viewer_limits_and_member_release_are_scoped(self):
        await self.read()
        self.helper.release('someone-else', 'BTC15M', 'viewer_123')
        self.assertTrue(self.helper.active('BTC15M'))
        for invalid in ('x', '../../key', 'x'*81, None):
            with self.assertRaises(ValueError):
                await self.helper.read('member', 'BTC15M', invalid)
        for i in range(helper_module.MAX_VIEWERS_PER_MEMBER-1):
            self.helper.touch('member', 'BTC15M', f'extra_{i:04d}')
        with self.assertRaisesRegex(ValueError, 'TOO_MANY'):
            self.helper.touch('member', 'BTC15M', 'extra_over_limit')


class PublicParsingTests(unittest.IsolatedAsyncioTestCase):
    async def test_provider_only_gets_fixed_public_endpoints_without_credentials_or_redirects(self):
        seen = []
        def reply(request):
            seen.append(request)
            return httpx.Response(200, json={'markets': [], 'cursor': ''} if request.url.path.endswith('/markets') else {})
        source = PublicChartProvider(httpx.MockTransport(reply))
        await source.ticker('BTC-USD')
        await source.candles('BTC-USD', NOW)
        await source.markets('KXBTC15M')
        await source.book('KXBTC15M-TEST')
        self.assertEqual(len(seen), 4)
        for request in seen:
            self.assertEqual(request.method, 'GET')
            self.assertNotIn('authorization', request.headers)
            self.assertNotIn('kalshi-access-key', request.headers)
            self.assertIn(request.url.host, ('api.exchange.coinbase.com','external-api.kalshi.com'))
        with self.assertRaises(ValueError): await source.ticker('https://anything')
        with self.assertRaises(ValueError): await source.book('../portfolio')
        redirect = PublicChartProvider(httpx.MockTransport(lambda r: httpx.Response(302, headers={'location':'https://another.example/'})))
        with self.assertRaises(httpx.HTTPStatusError): await redirect.ticker('BTC-USD')

    async def test_public_response_is_size_bounded(self):
        source = PublicChartProvider(httpx.MockTransport(lambda r: httpx.Response(200, content=b' '* (helper_module.MAX_SOURCE_BYTES+1))))
        with self.assertRaisesRegex(ValueError, 'TOO_LARGE'):
            await source.ticker('BTC-USD')

    async def test_market_discovery_bounds_the_horizon_and_pages_before_selecting_a_strike(self):
        close = (int(NOW//3600)+1)*3600
        def market(index, target):
            return dict(ticker=f'KXBTCD-{index}', status='active', market_type='binary',
                        open_time=iso(close-3600), close_time=iso(close), floor_strike=target)
        calls = []
        def reply(request):
            calls.append(request)
            self.assertEqual(request.url.params['min_close_ts'], str(int(NOW)))
            self.assertEqual(request.url.params['max_close_ts'], str(int(NOW+3600)))
            self.assertNotIn('status', request.url.params)
            page = [market(i, 50100+i) for i in range(200)] if len(calls)==1 else [market(201, 50000)]
            return httpx.Response(200, json=dict(markets=page, cursor='next-page' if len(calls)==1 else ''))
        source = PublicChartProvider(httpx.MockTransport(reply))
        payload = await source.markets('KXBTCD', NOW)
        selected = choose_market(payload, 'BTC', NOW, 50000)
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[1].url.params['cursor'], 'next-page')
        self.assertEqual(selected['ticker'], 'KXBTCD-201')

    async def test_incomplete_or_looping_market_pages_are_not_a_partial_ladder_selection(self):
        count = 0
        def reply(request):
            nonlocal count
            count += 1
            return httpx.Response(200, json=dict(markets=[], cursor=f'page-{count}'))
        source = PublicChartProvider(httpx.MockTransport(reply))
        with self.assertRaisesRegex(ValueError, 'INCOMPLETE_MARKET_LIST'):
            await source.markets('KXBTCD', NOW)
        self.assertEqual(count, helper_module.MAX_MARKET_PAGES)
        with self.assertRaises(ValueError):
            choose_market(dict(markets=[], cursor='unread-page'), 'BTC', NOW, 50000)

    def test_invalid_book_and_candle_values_cannot_become_a_display_quote_or_bar(self):
        market = dict(ticker='KXBTC15M-TEST')
        for yes, no in ([['.8','2']], [['.5','2']]), ([['NaN','2']], []), ([['.2','-1']], []):
            with self.assertRaises(ValueError):
                parse_orderbook(dict(orderbook_fp=dict(yes_dollars=yes,no_dollars=no)), market, NOW)
        empty = parse_orderbook(dict(orderbook_fp=dict(yes_dollars=[],no_dollars=[])), market, NOW)
        self.assertIsNone(empty['yes_ask'])
        with self.assertRaises(ValueError): parse_candles([[60, 5, 1, 2, 3]], NOW)
        with self.assertRaises(ValueError): parse_candles([[60, 1, 5, 2, 'NaN']], NOW)


class HelperRouterTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.clock = Clock()
        self.sources = Sources(self.clock)
        self.helper = ChartHelper(self.sources, self.clock)
        self.original = packet('BTC')
        self.original['run']['stopped'] = True
        self.db = SimpleNamespace(users=FakeCollection([dict(id='member-a', status='approved', active_session_id='session-a', is_admin=False)]),
                                  nautilus_snapshots=FakeCollection([dict(_id='BTC15M', snapshot=self.original, receivedAt=NOW)]))
        app = FastAPI()
        app.include_router(api.create_nautilus_router(self.db, chart_helper=self.helper))
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test')

    async def asyncTearDown(self): await self.client.aclose()

    async def test_auth_and_bounded_request_precede_any_source_read(self):
        body = dict(viewer_id='viewer_123')
        self.assertEqual((await self.client.post('/api/nautilus/chart-helper/BTC15M', json=body)).status_code, 401)
        self.assertEqual(self.sources.calls, {})
        for bad in ({'viewer_id':'bad'}, {'viewer_id':'viewer_123','fetch_url':'https://anything'}, {'viewer_id':'x'*600}):
            response = await self.client.post('/api/nautilus/chart-helper/BTC15M', headers=HEADERS, json=bad)
            self.assertIn(response.status_code, (413,422))
        self.assertEqual(self.sources.calls, {})

    async def test_helper_never_mutates_stopped_bot_or_authorizes_practice(self):
        original = deepcopy(self.db.nautilus_snapshots.documents)
        response = await self.client.post('/api/nautilus/chart-helper/BTC15M', headers=HEADERS, json={'viewer_id':'viewer_123'})
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(result['role'], 'MARKET_HELPER')
        self.assertEqual(self.db.nautilus_snapshots.documents, original)
        self.assertEqual(api.snapshot_state(original[0], NOW), 'offline')
        with self.assertRaises(HTTPException): api.sanitize_snapshot(result['snapshot'], 'BTC15M', NOW)
        with self.assertRaises(HTTPException):
            api.trusted_quote(dict(snapshot=result['snapshot'], receivedAt=NOW), 'BTC15M', result['snapshot']['market']['ticker'], 'YES', 'buy', NOW)
        released = await self.client.delete('/api/nautilus/chart-helper/BTC15M/viewer_123', headers=HEADERS)
        self.assertEqual(released.status_code, 200)
        self.assertFalse(self.helper.active('BTC15M'))


if __name__ == '__main__': unittest.main()
