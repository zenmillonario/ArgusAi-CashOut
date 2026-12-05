"""Isolated router tests: no Mongo server, local bots, or network is contacted."""
import asyncio
from base64 import b64encode
from copy import deepcopy
from datetime import datetime, timezone
import importlib.util
import io
import json
from pathlib import Path
from types import SimpleNamespace
import sys
import unittest
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
import httpx
from PIL import Image

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
import nautilus_api as api

NOW = 1_900_000_000.0
SECRET = "unit-test-publisher-secret-32-characters"
HEADERS = {"X-User-ID": "member-a", "X-Session-ID": "session-a"}


def packet(asset="BTC"):
    ticker = "KX" + asset + "15M-TEST"
    return {
        "mode": "PAPER_ONLY", "readonly": True, "version": "CLEAN-ROOM 0.0.10.7",
        "application": {"engine_version": "0.0.10.7_PAPER_ONLY", "dashboard_build": "0.0.8.4", "ui_protocol": 1},
        "server_now": NOW,
        "asset": {"symbol": asset, "normalization": 1},
        "run": {"run_id": "PAPER_TEST", "name": "PAPER_TEST", "updated": NOW, "fresh": True, "stopped": False, "review": False},
        "market": {"ticker": ticker, "time": NOW, "close_ts": NOW + 120, "btc": 60000, "fresh": True},
        "quote": {"ticker": ticker, "source": "KALSHI_PUBLIC_BOOK", "fresh": True, "valid_until": NOW + 3, "yes_bid": 0.18, "yes_ask": 0.20, "no_bid": 0.80, "no_ask": 0.82, "last_verified": {"ticker": ticker, "verified_at": NOW, "yes_bid": 0.18, "yes_ask": 0.20, "no_bid": 0.80, "no_ask": 0.82}},
        "candles": [{"time": NOW - 60, "open": 60000, "high": 60010, "low": 59990, "close": 60002}],
        "positions": [], "trades": [], "emas": [], "targets": [], "quotes": [],
    }


def _matches(document, query):
    for key, expected in query.items():
        value = document
        for part in key.split("."):
            value = value.get(part) if isinstance(value, dict) else None
        if value != expected:
            return False
    return True


class FakeCursor:
    def __init__(self, documents):
        self.documents = documents

    def sort(self, key, direction):
        self.documents.sort(key=lambda row: row[key], reverse=direction < 0)
        return self

    def limit(self, count):
        self.documents = self.documents[:count]
        return self

    async def to_list(self, length):
        return deepcopy(self.documents[:length])


class FakeCollection:
    def __init__(self, documents=None):
        self.documents = deepcopy(documents or [])

    async def find_one(self, query):
        result = next((deepcopy(row) for row in self.documents if _matches(row, query)), None)
        # Let concurrent requests both observe a prior revision, exercising CAS.
        await asyncio.sleep(0)
        return result

    async def insert_one(self, document):
        if any(row.get("_id") == document.get("_id") for row in self.documents):
            error = RuntimeError("duplicate")
            error.code = 11000
            raise error
        self.documents.append(deepcopy(document))
        return SimpleNamespace(inserted_id=document.get("_id"))

    async def update_one(self, query, update, upsert=False):
        if any(_matches(row, query) for row in self.documents):
            return SimpleNamespace(matched_count=1)
        if upsert:
            self.documents.append({**deepcopy(query), **deepcopy(update.get("$setOnInsert", {}))})
        return SimpleNamespace(matched_count=0)

    async def replace_one(self, query, replacement):
        for index, document in enumerate(self.documents):
            if _matches(document, query):
                self.documents[index] = deepcopy(replacement)
                return SimpleNamespace(matched_count=1)
        return SimpleNamespace(matched_count=0)

    def find(self, query, projection=None):
        documents = [deepcopy(row) for row in self.documents if _matches(row, query)]
        self.last_projection = projection
        if projection:
            for row in documents:
                for key, include in projection.items():
                    if include == 0:
                        row.pop(key, None)
        return FakeCursor(documents)


class NautilusAPITests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.clock = patch.object(api.time, "time", return_value=NOW)
        self.clock.start()
        self.environment = patch.dict(api.os.environ, {"NAUTILUS_PUBLISHER_KEY": SECRET})
        self.environment.start()
        self.db = SimpleNamespace(
            users=FakeCollection([{"_id": "member-a", "id": "member-a", "username": "Alice", "status": "approved", "active_session_id": "session-a", "is_admin": False}]),
            nautilus_snapshots=FakeCollection(), nautilus_practice=FakeCollection(), nautilus_chat=FakeCollection(),
        )
        app = FastAPI()
        app.include_router(api.create_nautilus_router(self.db))
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")

    async def asyncTearDown(self):
        await self.client.aclose()
        self.environment.stop()
        self.clock.stop()

    async def ingest(self, data=None, asset="BTC"):
        return await self.client.post("/api/nautilus/ingest/" + asset, json=data or packet(asset), headers={"X-Nautilus-Publisher-Key": SECRET})

    async def account(self):
        response = await self.client.get("/api/nautilus/practice", headers=HEADERS)
        self.assertEqual(response.status_code, 200)
        return response.json()

    def operation(self, view, transaction="tx1", **fields):
        return {"attemptId": view["account"]["attemptId"], "revision": view["revision"], "transactionId": transaction, **fields}

    async def buy(self, view, transaction="buy-1", **fields):
        body = self.operation(view, transaction, asset="BTC", contractId="KXBTC15M-TEST", side="YES", budget=25)
        body.update(fields)
        return await self.client.post("/api/nautilus/practice/buy", headers=HEADERS, json=body)

    async def test_session_and_membership_are_required(self):
        self.assertEqual((await self.client.get("/api/nautilus/practice")).status_code, 401)
        self.assertEqual((await self.client.get("/api/nautilus/practice", headers={**HEADERS, "X-Session-ID": "wrong"})).status_code, 401)
        user = self.db.users.documents[0]
        user["status"] = "pending"
        self.assertEqual((await self.client.get("/api/nautilus/practice", headers=HEADERS)).status_code, 403)
        user.update(status="trial", trial_end_date=datetime.fromtimestamp(NOW - 1, timezone.utc))
        self.assertEqual((await self.client.get("/api/nautilus/practice", headers=HEADERS)).status_code, 403)
        user["trial_end_date"] = datetime.fromtimestamp(NOW + 60, timezone.utc).isoformat()
        self.assertEqual((await self.client.get("/api/nautilus/practice", headers=HEADERS)).status_code, 200)

    async def test_publisher_identity_allowlist_and_ordering(self):
        denied = await self.client.post("/api/nautilus/ingest/BTC", json=packet(), headers=HEADERS)
        self.assertEqual(denied.status_code, 401)
        data = packet()
        data.update(account={"email": "private@example.test"}, env={"key": "hidden"})
        data["run"].update(path="/private/work", active_session_id="must-not-leak", name="/home/private/run")
        data["market"]["api_key"] = "must-not-leak"
        self.assertEqual((await self.ingest(data)).status_code, 200)
        response = await self.client.get("/api/nautilus/bots/BTC", headers=HEADERS)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["state"], "live")
        self.assertNotIn("must-not-leak", response.text)
        self.assertNotIn("private", response.text)
        self.assertNotIn("account", response.json()["snapshot"])
        repeated = await self.ingest()
        self.assertEqual(repeated.status_code, 200)
        self.assertFalse(repeated.json()["accepted"])
        older = packet()
        older["server_now"] -= 1
        self.assertEqual((await self.ingest(older)).status_code, 409)
        future = packet()
        future["server_now"] += 20
        self.assertEqual((await self.ingest(future)).status_code, 422)
        invalid = packet()
        invalid["mode"] = "LIVE"
        self.assertEqual((await self.ingest(invalid)).status_code, 422)
        self.assertEqual((await self.ingest(packet("ETH"), "BTC")).status_code, 422)

    async def test_shape_first_01127_display_publisher_identity(self):
        # Exact new PAPER identity is valid; arbitrary similar names are not.
        data = packet()
        new_version = "0.0.11.27_SHAPE_FIRST_CONNECTED_PAPER"
        data["application"]["engine_version"] = new_version
        data["run"]["version"] = new_version
        accepted = await self.ingest(data)
        self.assertEqual(accepted.status_code, 200)
        self.assertTrue(accepted.json()["accepted"])
        snapshot = await self.client.get("/api/nautilus/bots/BTC", headers=HEADERS)
        self.assertEqual(snapshot.status_code, 200)
        self.assertEqual(snapshot.json()["snapshot"]["application"]["engine_version"], new_version)

        mismatched = deepcopy(data)
        mismatched["run"]["version"] = "0.0.10.12_PAPER_ONLY"
        self.assertEqual((await self.ingest(mismatched)).status_code, 422)
        arbitrary = deepcopy(data)
        arbitrary["application"]["engine_version"] = "0.0.11.27_UNVERIFIED_CONNECTED_PAPER"
        arbitrary["run"]["version"] = arbitrary["application"]["engine_version"]
        self.assertEqual((await self.ingest(arbitrary)).status_code, 422)

    async def test_btc_hourly_publisher_ladder_and_personal_practice(self):
        hourly = packet()
        version = "0.0.11.32_BTC1H_REPRICING_MAIN_PAPER"
        ticker = "KXBTCD-26NOV2915-T60000"
        hourly["application"]["engine_version"] = version
        hourly["run"]["version"] = version
        hourly["market"]["ticker"] = ticker
        hourly["market"]["target"] = 60000.0
        hourly["market"]["close_ts"] = NOW + 1800
        hourly["quote"]["ticker"] = ticker
        hourly["quote"]["last_verified"]["ticker"] = ticker
        hourly["hourly_plan"] = {
            "status": "ESTABLISHED_EMA30_MAIN", "release_stage": "WAIT",
            "selected": {"ticker": ticker, "side": "YES", "strike": 60000.0},
            "ladder_observation": {"state": "CURRENT_LISTINGS", "rows": [
                {"ticker": ticker, "strike": 60000.0, "yes_listed_ask": 0.20,
                 "no_listed_ask": 0.82, "selected": True}
            ]}
        }
        response = await self.ingest(hourly)
        self.assertEqual(response.status_code, 200, response.text)
        read = await self.client.get("/api/nautilus/bots/BTC", headers=HEADERS)
        self.assertEqual(read.status_code, 200)
        self.assertEqual(read.json()["snapshot"]["hourly_plan"]["ladder_observation"]["rows"][0]["strike"], 60000.0)
        original = await self.account()
        bought = await self.buy(original, contractId=ticker)
        self.assertEqual(bought.status_code, 200, bought.text)
        account = bought.json()["account"]
        self.assertEqual(account["positions"][0]["contractId"], ticker)
        self.assertEqual(account["cashUnits"], 75_000_000)
        # After a verified publisher switch, a 15M ticker cannot use hourly quotes.
        from_15m = await self.buy(bought.json(), transaction="old-contract", contractId="KXBTC15M-TEST")
        self.assertEqual(from_15m.status_code, 409)
        other = packet("ETH")
        other["application"]["engine_version"] = version
        other["run"]["version"] = version
        self.assertEqual((await self.ingest(other, "ETH")).status_code, 422)
        wrong = deepcopy(hourly)
        wrong["application"]["engine_version"] = "0.0.11.32_UNVERIFIED_BTC1H_PAPER"
        self.assertEqual((await self.ingest(wrong)).status_code, 422)

    async def test_btc_hourly_previous_version_is_readonly_compatible(self):
        hourly = packet()
        hourly["application"]["engine_version"] = "0.0.11.31_BTC1H_RELEASE_MAIN_PAPER"
        hourly["run"]["version"] = hourly["application"]["engine_version"]
        hourly["market"]["ticker"] = "KXBTCD-26NOV2915-T60000"
        hourly["quote"]["ticker"] = hourly["market"]["ticker"]
        hourly["quote"]["last_verified"]["ticker"] = hourly["market"]["ticker"]
        self.assertEqual((await self.ingest(hourly)).status_code, 200)

    async def test_chat_is_asset_scoped_and_author_is_server_owned(self):
        response = await self.client.post("/api/nautilus/chat/BTC", headers=HEADERS, json={"text": "<b>Hello</b><script>doBadThing()</script>\x00 team"})
        self.assertEqual(response.status_code, 200)
        message = response.json()["message"]
        self.assertEqual(message["content"], "Hello team")
        self.assertEqual(message["author"], "Alice")
        self.assertFalse(message["isAdmin"])
        self.assertNotIn("authorId", message)
        btc = await self.client.get("/api/nautilus/chat/BTC", headers=HEADERS)
        eth = await self.client.get("/api/nautilus/chat/ETH", headers=HEADERS)
        self.assertEqual(len(btc.json()["messages"]), 1)
        self.assertEqual(eth.json()["messages"], [])
        spoof = await self.client.post("/api/nautilus/chat/BTC", headers=HEADERS, json={"text": "hello", "author": "Admin"})
        self.assertEqual(spoof.status_code, 422)
        long = await self.client.post("/api/nautilus/chat/BTC", headers=HEADERS, json={"text": "a" * 1001})
        self.assertEqual(long.status_code, 422)

    async def test_room_image_is_member_only_and_scoped_to_the_room(self):
        raw = io.BytesIO()
        Image.new("RGB", (128, 72), (12, 45, 60)).save(raw, format="PNG")
        image = "data:image/png;base64," + b64encode(raw.getvalue()).decode()
        endpoint = "/api/nautilus/chat/BTC15M/image"
        self.assertEqual((await self.client.post(endpoint, json={"text": "", "image": image})).status_code, 401)
        result = await self.client.post(endpoint, headers=HEADERS, json={"text": "<b>Chart</b>", "image": image})
        self.assertEqual(result.status_code, 200, result.text)
        message = result.json()["message"]
        self.assertEqual(message["content"], "Chart")
        self.assertEqual(message["author"], "Alice")
        self.assertTrue(message["hasImage"])
        self.assertNotIn("imageBytes", message)
        self.assertNotIn("authorId", message)
        room = await self.client.get("/api/nautilus/chat/BTC15M", headers=HEADERS)
        self.assertTrue(room.json()["imageAttachments"])
        self.assertEqual(room.json()["messages"], [message])
        self.assertEqual(self.db.nautilus_chat.last_projection, {"imageBytes": 0})
        path = endpoint + "/" + message["id"]
        self.assertEqual((await self.client.get(path)).status_code, 401)
        self.assertEqual((await self.client.get(path.replace("BTC15M", "BTC"), headers=HEADERS)).status_code, 404)
        picture = await self.client.get(path, headers=HEADERS)
        self.assertEqual(picture.status_code, 200)
        self.assertEqual(picture.headers["content-type"], "image/webp")
        self.assertEqual(picture.headers["cache-control"], "private, no-store")
        with Image.open(io.BytesIO(picture.content)) as decoded:
            self.assertEqual(decoded.size, (128, 72))
            self.assertEqual(decoded.format, "WEBP")
        self.db.users.documents[0]["status"] = "pending"
        self.assertEqual((await self.client.get(path, headers=HEADERS)).status_code, 403)
        self.assertEqual((await self.client.post(endpoint, headers=HEADERS, json={"text": "", "image": image})).status_code, 403)

    async def test_room_image_without_caption_and_invalid_uploads(self):
        raw = io.BytesIO()
        Image.new("RGB", (12, 12), (10, 30, 40)).save(raw, format="PNG")
        image = "data:image/png;base64," + b64encode(raw.getvalue()).decode()
        endpoint = "/api/nautilus/chat/XRP/image"
        for body in ({"text": "", "image": "data:image/svg+xml;base64,PHN2Zy8+"},
                     {"text": "", "image": "data:image/png;base64,not-a-picture"},
                     {"text": "", "image": image, "author": "Admin"},
                     {"text": "x" * 1001, "image": image}):
            self.assertEqual((await self.client.post(endpoint, headers=HEADERS, json=body)).status_code, 422)
        self.assertEqual(len(self.db.nautilus_chat.documents), 0)
        result = await self.client.post(endpoint, headers=HEADERS, json={"text": "", "image": image})
        self.assertEqual(result.status_code, 200)
        self.assertTrue(result.json()["message"]["hasImage"])
        self.assertEqual(result.json()["message"]["content"], "")

    async def test_trade_uses_native_prices_and_duplicate_is_idempotent(self):
        await self.ingest()
        original = await self.account()
        self.assertEqual(original["account"]["cashUnits"], 100_000_000)
        tampered = await self.buy(original, ask=0.001)
        self.assertEqual(tampered.status_code, 422)
        response = await self.buy(original)
        self.assertEqual(response.status_code, 200)
        bought = response.json()
        self.assertEqual(bought["account"]["cashUnits"], 75_000_000)
        self.assertEqual(bought["account"]["positions"][0]["quantity"], 125)
        self.assertEqual(bought["feePolicy"], "fees-excluded")
        duplicate = await self.buy(original)
        self.assertEqual(duplicate.status_code, 200)
        self.assertEqual(duplicate.json()["revision"], 1)
        self.assertEqual(duplicate.json()["account"]["cashUnits"], 75_000_000)
        self.assertEqual((await self.buy(original, budget=50)).status_code, 409)
        close = self.operation(bought, "close-1", positionId=bought["account"]["positions"][0]["id"])
        closed = await self.client.post("/api/nautilus/practice/close", headers=HEADERS, json=close)
        self.assertEqual(closed.status_code, 200)
        self.assertEqual(closed.json()["account"]["cashUnits"], 97_500_000)
        self.assertEqual(closed.json()["account"]["realizedPnlUnits"], -2_500_000)
        self.assertEqual(closed.json()["account"]["positions"], [])

    async def test_two_concurrent_requests_do_not_double_spend(self):
        await self.ingest()
        account = await self.account()
        first, second = await asyncio.gather(self.buy(account, "one", budget=75), self.buy(account, "two", budget=75))
        self.assertEqual(sorted([first.status_code, second.status_code]), [200, 409])
        final = await self.account()
        self.assertEqual(final["account"]["cashUnits"], 25_000_000)
        self.assertEqual(final["revision"], 1)
        self.assertEqual(len(final["account"]["transactions"]), 1)

    async def test_concurrent_same_transaction_returns_single_receipt(self):
        await self.ingest()
        account = await self.account()
        first, second = await asyncio.gather(self.buy(account), self.buy(account))
        self.assertEqual([first.status_code, second.status_code], [200, 200])
        self.assertEqual((await self.account())["account"]["cashUnits"], 75_000_000)

    async def test_reset_is_idempotent_and_old_attempt_cannot_buy_or_close(self):
        await self.ingest()
        initial = await self.account()
        bought = (await self.buy(initial)).json()
        old_close = self.operation(bought, "old-close", positionId=bought["account"]["positions"][0]["id"])
        reset_body = self.operation(bought, "reset-1")
        reset = await self.client.post("/api/nautilus/practice/reset", headers=HEADERS, json=reset_body)
        self.assertEqual(reset.status_code, 200)
        restarted = reset.json()
        self.assertEqual(restarted["account"]["cashUnits"], 100_000_000)
        self.assertEqual(restarted["revision"], 2)
        self.assertNotEqual(restarted["account"]["attemptId"], bought["account"]["attemptId"])
        self.assertEqual((await self.buy(bought, "late-buy")).status_code, 409)
        self.assertEqual((await self.client.post("/api/nautilus/practice/close", headers=HEADERS, json=old_close)).status_code, 409)
        repeated = await self.client.post("/api/nautilus/practice/reset", headers=HEADERS, json=reset_body)
        self.assertEqual(repeated.status_code, 200)
        self.assertEqual(repeated.json()["revision"], 2)
        self.assertEqual(repeated.json()["account"]["resetCount"], 1)

    async def test_stale_stopped_review_expired_and_wrong_contract_reject_fills(self):
        await self.ingest()
        account = await self.account()
        stored = self.db.nautilus_snapshots.documents[0]
        original = deepcopy(stored)
        for mutator in (
            lambda d: d.update(receivedAt=NOW - 16),
            lambda d: d["snapshot"]["run"].update(stopped=True),
            lambda d: d["snapshot"]["run"].update(review=True),
            lambda d: d["snapshot"]["market"].update(time=NOW - 6),
            lambda d: d["snapshot"]["market"].update(close_ts=NOW),
            lambda d: d["snapshot"]["quote"].update(valid_until=NOW - 1),
            lambda d: d["snapshot"]["quote"]["last_verified"].update(verified_at=NOW - 4),
            lambda d: d["snapshot"]["quote"].update(yes_ask=None),
        ):
            stored.clear()
            stored.update(deepcopy(original))
            mutator(stored)
            self.assertEqual((await self.buy(account)).status_code, 409)
        stored.clear()
        stored.update(original)
        self.assertEqual((await self.buy(account, contractId="KXETH15M-TEST")).status_code, 409)
        self.assertEqual((await self.account())["account"]["cashUnits"], 100_000_000)

    async def test_request_limits_and_nonfinite_numbers(self):
        headers = {"X-Nautilus-Publisher-Key": SECRET, "Content-Type": "application/json"}
        for raw in ('{"mode":NaN}', '{"mode":1,"mode":2}'):
            response = await self.client.post("/api/nautilus/ingest/BTC", headers=headers, content=raw)
            self.assertEqual(response.status_code, 422)
        oversized = await self.client.post("/api/nautilus/chat/BTC", headers=HEADERS, content=b"x" * (api.MAX_REQUEST_BYTES + 1))
        self.assertEqual(oversized.status_code, 413)
        data = packet()
        data["candles"][0]["high"] = 2
        self.assertEqual((await self.ingest(data)).status_code, 422)


class PublisherTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        location = BACKEND.parent / "scripts" / "publish_nautilus.py"
        spec = importlib.util.spec_from_file_location("publisher_under_test", location)
        cls.publisher = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.publisher)

    def test_only_https_or_explicit_local_development(self):
        normalize = self.publisher.backend_base
        self.assertEqual(normalize("https://example.test/api/"), "https://example.test")
        for value in ("http://example.test", "https://name:secret@example.test", "https://example.test?key=value", "file:///tmp/site", "https://example.test/#x"):
            with self.assertRaises(ValueError):
                normalize(value)
        self.assertEqual(normalize("http://127.0.0.1:8000", True), "http://127.0.0.1:8000")
        with self.assertRaises(ValueError):
            normalize("http://example.test", True)

    def test_fixed_five_source_ports_and_redirect_denial(self):
        self.assertEqual(self.publisher.ASSET_PORTS, {"BTC": 8792, "ETH": 8788, "SOL": 8789, "XRP": 8790, "DOGE": 8791})
        with self.assertRaises(self.publisher.HTTPError):
            self.publisher.NoRedirect().redirect_request(SimpleNamespace(full_url="https://example.test"), None, 302, "redirect", {}, "https://other.test")

    def publish_with_acknowledgement(self, acknowledgement, status=200):
        class Response:
            def __init__(self, body, status=200):
                self.body = body if isinstance(body, bytes) else json.dumps(body).encode()
                self.status = status
            def read(self, limit):
                return self.body[:limit]
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
        local_requests, remote_requests = [], []
        def local_open(request, timeout):
            local_requests.append(request)
            return Response(packet())
        def remote_open(request, timeout):
            remote_requests.append(request)
            return Response(acknowledgement, status)
        with patch.object(self.publisher, "build_opener", side_effect=[
                SimpleNamespace(open=local_open), SimpleNamespace(open=remote_open)]):
            result = self.publisher.publish_one("BTC", "https://example.test", SECRET)
        self.assertEqual(len(local_requests), 1)
        self.assertEqual(len(remote_requests), 1)
        self.assertNotIn(SECRET, str(local_requests[0].headers))
        self.assertEqual(remote_requests[0].get_header("X-nautilus-publisher-key"), SECRET)
        return result

    def test_publisher_requires_an_explicit_matching_acceptance(self):
        result = self.publish_with_acknowledgement({"accepted": True, "asset": "BTC", "receivedAt": "2026-11-25T20:00:00Z"})
        self.assertEqual(result, (True, "snapshot accepted"))

    def test_unchanged_source_is_not_reported_as_newly_published(self):
        result = self.publish_with_acknowledgement({"accepted": False, "asset": "BTC", "receivedAt": "2026-11-25T20:00:00Z"})
        self.assertEqual(result, (False, "source unchanged; no new snapshot accepted"))

    def test_malformed_wrong_asset_and_missing_receipt_acknowledgements_fail(self):
        for response in (b"not json", [], {},
                         {"accepted": True, "asset": "ETH", "receivedAt": "2026-11-25T20:00:00Z"},
                         {"accepted": 1, "asset": "BTC", "receivedAt": "2026-11-25T20:00:00Z"},
                         {"accepted": True, "asset": "BTC"},
                         {"accepted": True, "asset": "BTC", "receivedAt": "not a date"},
                         {"accepted": True, "asset": "BTC", "receivedAt": "2026-11-25T20:00:00"}):
            with self.subTest(response=response):
                self.assertEqual(self.publish_with_acknowledgement(response),
                                 (False, "invalid or oversized backend acknowledgement"))

    def test_unsuccessful_http_status_cannot_report_acceptance(self):
        result = self.publish_with_acknowledgement({"accepted": True, "asset": "BTC", "receivedAt": "2026-11-25T20:00:00Z"}, status=503)
        self.assertEqual(result, (False, "backend did not accept the packet"))

    def check_local_packet(self, asset, data):
        class Response:
            def read(self, limit):
                raw = data if isinstance(data, bytes) else json.dumps(data).encode()
                return raw[:limit]
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
        requests = []
        def local_open(request, timeout):
            requests.append((request, timeout))
            return Response()
        with patch.object(self.publisher, "build_opener", return_value=SimpleNamespace(open=local_open)) as opener:
            result = self.publisher.check_local_one(asset)
        opener.assert_called_once()
        self.assertEqual(opener.call_args.args[0].proxies, {})
        self.assertIsInstance(opener.call_args.args[1], self.publisher.NoRedirect)
        self.assertEqual(len(requests), 1)
        request, timeout = requests[0]
        self.assertEqual(request.full_url, f"http://127.0.0.1:{self.publisher.ASSET_PORTS[asset]}/api/nautilus")
        self.assertEqual(request.get_method(), "GET")
        self.assertEqual(timeout, 2)
        self.assertEqual(request.headers, {"Accept": "application/json"})
        return result

    def test_local_check_reads_only_fixed_loopback_paper_sources(self):
        for asset in self.publisher.ASSET_PORTS:
            with self.subTest(asset=asset):
                data = packet(asset)
                data["run"]["fresh"] = False
                data["quote"]["fresh"] = False
                # This mode checks identity, not current source/quote health.
                self.assertEqual(self.check_local_packet(asset, data),
                                 (True, "reachable; matching read-only PAPER identity"))

    def test_local_api_remains_compatible_when_the_dashboard_build_changes(self):
        # An inert newer monitor rejects obsolete browser cache identities,
        # while its stable API remains available to read-only tools. This
        # fixture contains no private engine implementation or market source.
        current_dashboard = "99.0.0"
        requests = []
        for asset in self.publisher.ASSET_PORTS:
            with self.subTest(asset=asset):
                data = packet(asset)
                data["application"]["dashboard_build"] = current_dashboard

                def local_open(request, timeout):
                    requests.append(request)
                    query = self.publisher.urlsplit(request.full_url).query
                    if query and query != "ui_build=" + current_dashboard:
                        return io.BytesIO(json.dumps({
                            "reload_required": True, "error": "Dashboard build mismatch",
                            "application": {"dashboard_build": current_dashboard},
                        }).encode())
                    return io.BytesIO(json.dumps(data).encode())

                with patch.object(self.publisher, "build_opener", return_value=SimpleNamespace(open=local_open)):
                    self.assertEqual(self.publisher.check_local_one(asset),
                                     (True, "reachable; matching read-only PAPER identity"))
                self.assertEqual(self.publisher.urlsplit(requests[-1].full_url).query, "")
                self.assertEqual(requests[-1].headers, {"Accept": "application/json"})
        self.assertEqual(len(requests), 5)

    def test_local_check_rejects_malformed_and_mismatched_identity(self):
        for data in ([], {}, {"mode": "LIVE", "readonly": True, "asset": {"symbol": "BTC"}},
                     {"mode": "PAPER_ONLY", "readonly": False, "asset": {"symbol": "BTC"}},
                     {"mode": "PAPER_ONLY", "readonly": True, "asset": []}, packet("ETH")):
            with self.subTest(data=data):
                self.assertEqual(self.check_local_packet("BTC", data),
                                 (False, "local source is not the matching read-only PAPER bot"))
        for raw in (b"not JSON", b"x" * (self.publisher.MAX_PACKET_BYTES + 1)):
            self.assertEqual(self.check_local_packet("BTC", raw),
                             (False, "invalid or oversized local PAPER packet"))

    def test_local_unavailable_source_does_not_trigger_another_request(self):
        with patch.object(self.publisher, "read_local_paper", side_effect=self.publisher.URLError("offline")) as source:
            self.assertEqual(self.publisher.check_local_one("BTC"), (False, "local source unavailable"))
        source.assert_called_once_with("BTC")

    def test_local_mode_never_reads_key_validates_backend_or_publishes(self):
        class NoKeyEnvironment(dict):
            def get(self, key, default=None):
                if key == "NAUTILUS_PUBLISHER_KEY":
                    raise AssertionError("local check must not read a publisher key")
                return super().get(key, default)
        for failed_asset, expected in ((None, 0), ("SOL", 1)):
            with self.subTest(failed_asset=failed_asset), \
                    patch.object(self.publisher.os, "environ", NoKeyEnvironment(NAUTILUS_BACKEND_URL="invalid backend")), \
                    patch.object(self.publisher, "backend_base") as backend, \
                    patch.object(self.publisher, "prompt_publisher_key") as prompt, \
                    patch.object(self.publisher, "publish_one") as publish, \
                    patch.object(self.publisher, "check_local_one", side_effect=lambda asset: (asset != failed_asset, "identity result")) as local, \
                    patch("sys.stdout", new_callable=io.StringIO) as output:
                self.assertEqual(self.publisher.main(["--check-local"]), expected)
                self.assertCountEqual([call.args[0] for call in local.call_args_list], list(self.publisher.ASSET_PORTS))
                backend.assert_not_called()
                prompt.assert_not_called()
                publish.assert_not_called()
                self.assertIn("backend acceptance and source/quote freshness are not checked", output.getvalue())

    def test_explicit_prompt_overrides_environment_only_for_this_run(self):
        environment_key = "different-existing-environment-key-123456"
        with patch.dict(self.publisher.os.environ, {"NAUTILUS_PUBLISHER_KEY": environment_key}), \
                patch.object(self.publisher.getpass, "getpass", return_value=SECRET) as prompt, \
                patch.object(self.publisher, "publish_one", return_value=(True, "snapshot accepted")) as publish, \
                patch("sys.stdout", new_callable=io.StringIO) as output, \
                patch("sys.stderr", new_callable=io.StringIO) as errors:
            self.assertEqual(self.publisher.main(["--backend", "https://example.test", "--prompt-key", "--once"]), 0)
            prompt.assert_called_once_with("Publisher key (hidden; not saved): ")
            self.assertEqual(len(publish.call_args_list), 5)
            for call in publish.call_args_list:
                self.assertEqual(call.args[1:], ("https://example.test", SECRET))
            self.assertEqual(self.publisher.os.environ["NAUTILUS_PUBLISHER_KEY"], environment_key)
            self.assertNotIn(SECRET, output.getvalue() + errors.getvalue())
            self.assertNotIn(environment_key, output.getvalue() + errors.getvalue())

    def test_hidden_prompt_refuses_getpass_echo_fallback_before_input(self):
        with patch.object(self.publisher.getpass, "getpass", self.publisher.getpass.fallback_getpass), \
                patch.object(self.publisher.getpass, "_raw_input") as echoed_input, \
                patch.object(self.publisher, "publish_one") as publish, \
                patch("sys.stderr", new_callable=io.StringIO) as errors:
            with self.assertRaises(SystemExit) as stopped:
                self.publisher.main(["--backend", "https://example.test", "--prompt-key", "--once"])
            self.assertEqual(stopped.exception.code, 2)
            echoed_input.assert_not_called()
            publish.assert_not_called()
            self.assertIn("Hidden key entry is unavailable", errors.getvalue())

    def test_failed_cancelled_or_invalid_key_prompt_never_starts_publishing(self):
        for outcome in (EOFError(), OSError("terminal unavailable"), "short"):
            with self.subTest(outcome=type(outcome).__name__), \
                    patch.object(self.publisher.getpass, "getpass", side_effect=[outcome]), \
                    patch.object(self.publisher, "publish_one") as publish, \
                    patch("sys.stderr", new_callable=io.StringIO):
                with self.assertRaises(SystemExit) as stopped:
                    self.publisher.main(["--backend", "https://example.test", "--prompt-key", "--once"])
                self.assertEqual(stopped.exception.code, 2)
                publish.assert_not_called()
        with patch.object(self.publisher.getpass, "getpass", side_effect=KeyboardInterrupt), \
                patch.object(self.publisher, "publish_one") as publish, patch("sys.stdout", new_callable=io.StringIO):
            self.assertEqual(self.publisher.main(["--backend", "https://example.test", "--prompt-key"]), 130)
            publish.assert_not_called()

    def test_local_check_and_prompt_modes_cannot_be_combined(self):
        with patch.object(self.publisher, "check_local_sources") as local, \
                patch.object(self.publisher, "prompt_publisher_key") as prompt, \
                patch("sys.stderr", new_callable=io.StringIO):
            with self.assertRaises(SystemExit) as stopped:
                self.publisher.main(["--check-local", "--prompt-key"])
            self.assertEqual(stopped.exception.code, 2)
            local.assert_not_called()
            prompt.assert_not_called()


if __name__ == "__main__":
    unittest.main()
