"""Five-room BTC hour/15m isolation tests. Offline; no venue calls."""
import sys
import time
import unittest
from pathlib import Path
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import nautilus_api as api
from kalshi_settlements import valid_ticker

NOW = 1_900_000_000.0

def packet(version, ticker):
    return {
        "mode":"PAPER_ONLY","readonly":True,"version":"READONLY",
        "application":{"engine_version":version,"dashboard_build":"0.0.8.4","ui_protocol":1},
        "asset":{"symbol":"BTC"},"server_now":NOW,
        "run":{"run_id":"PAPER_DUAL_ROOM","name":"PAPER_DUAL_ROOM","version":version,
               "fresh":True,"updated":NOW,"stopped":False,"review":False},
        "market":{"ticker":ticker,"time":NOW,"close_ts":NOW+360,"fresh":True,"btc":60300},
        "quote":{"ticker":ticker,"source":"KALSHI_PUBLIC_BOOK","fresh":True,"valid_until":NOW+3,
                 "yes_bid":.17,"yes_ask":.19,"no_bid":.8,"no_ask":.81,
                 "last_verified":{"ticker":ticker,"verified_at":NOW,
                                  "yes_bid":.17,"yes_ask":.19,"no_bid":.8,"no_ask":.81}},
        "candles":[{"time":NOW-60,"open":60300,"high":60320,"low":60290,"close":60305}],
        "positions":[],"trades":[],"emas":[],"targets":[],"quotes":[]
    }

class DualRoomTest(unittest.TestCase):
    def test_btc15m_keeps_native_btc_symbol_but_stores_distinct_room(self):
        source=packet("0.0.11.33_15M_EDGE_FADE_PAPER","KXBTC15M-26NOV292100")
        result=api.sanitize_snapshot(source,"BTC15M",now=NOW)
        self.assertEqual(source["asset"]["symbol"],"BTC")
        self.assertEqual(result["asset"]["symbol"],"BTC15M")
        self.assertEqual(api.trusted_quote({"snapshot":result,"receivedAt":NOW},
                         "BTC15M",result["market"]["ticker"],"YES","buy",now=NOW), .19)

    def test_btc_hourly_still_separate(self):
        p=packet("0.0.11.33_BTC1H_LATE_BOUNCE_MAIN_PAPER","KXBTCD-26NOV2921-T60499.99")
        self.assertEqual(api.sanitize_snapshot(p,"BTC",now=NOW)["asset"]["symbol"],"BTC")
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(p,"BTC15M",now=NOW)

    def test_contract_prefix_is_venue_specific(self):
        self.assertTrue(valid_ticker("BTC15M","KXBTC15M-26NOV292100"))
        self.assertFalse(valid_ticker("BTC15M","KXBTCD-26NOV2921-T60499.99"))
        self.assertTrue(valid_ticker("BTC","KXBTCD-26NOV2921-T60499.99"))

    def test_fresh_hourly_wait_is_observing_not_executable(self):
        p=packet("0.0.11.33_BTC1H_LATE_BOUNCE_MAIN_PAPER","KXBTCD-26NOV2921-T60499.99")
        p["market"]["ticker"]=None
        p["quote"]["ticker"]=None
        p["quote"]["last_verified"]["ticker"]=None
        p["market"]["close_ts"]=None
        source=api.sanitize_snapshot(p,"BTC",now=NOW)
        doc={"snapshot":source,"receivedAt":NOW}
        self.assertEqual(api.snapshot_state(doc,now=NOW),"observing")
        with self.assertRaises(HTTPException):
            api.trusted_quote(doc,"BTC","KXBTCD-26NOV2921-T60499.99","YES","buy",now=NOW)

    def test_proof_first_01134_is_isolated_to_the_four_15m_rooms(self):
        version = "0.0.11.34_15M_PROOF_JOIN_PAPER"
        cases = (
            ("BTC15M", "BTC", "KXBTC15M-26NOV292100"),
            ("ETH", "ETH", "KXETH15M-26NOV292100"),
            ("SOL", "SOL", "KXSOL15M-26NOV292100"),
            ("XRP", "XRP", "KXXRP15M-26NOV292100"),
        )
        for route, source, ticker in cases:
            with self.subTest(route=route):
                p = packet(version, ticker)
                p["asset"]["symbol"] = source
                projected = api.sanitize_snapshot(p, route, now=NOW)
                self.assertEqual(projected["asset"]["symbol"], route)
                self.assertEqual(projected["application"]["engine_version"], version)
                self.assertEqual(
                    api.trusted_quote({"snapshot": projected, "receivedAt": NOW},
                        route, ticker, "YES", "buy", now=NOW), .19)
        bad = packet(version, "KXBTCD-26NOV2921-T60000")
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(bad, "BTC", now=NOW)
        invalid = packet(version, "KXBTC15M-26NOV292100")
        invalid["run"]["version"] = "0.0.11.33_15M_EDGE_FADE_PAPER"
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(invalid, "BTC15M", now=NOW)

    def test_01135_hourly_and_tp_inherited_feed_are_separate_and_executable_only_fresh(self):
        hour = "0.0.11.35_BTC1H_SPINE_STRIKE_PAPER"
        q = packet(hour, "KXBTCD-26NOV2921-T60499.99")
        accepted = api.sanitize_snapshot(q, "BTC", now=NOW)
        self.assertEqual(accepted["asset"]["symbol"], "BTC")
        self.assertEqual(accepted["run"]["version"], hour)
        self.assertEqual(
            api.trusted_quote({"snapshot": accepted, "receivedAt": NOW},
                              "BTC", q["market"]["ticker"], "YES", "buy", now=NOW), .19)
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(q, "BTC15M", now=NOW)
        version = "0.0.11.35_15M_INHERITED_TP_PAPER"
        for route,source,ticker in (
            ("BTC15M", "BTC", "KXBTC15M-26NOV292100"),
            ("ETH", "ETH", "KXETH15M-26NOV292100"),
            ("SOL", "SOL", "KXSOL15M-26NOV292100"),
            ("XRP", "XRP", "KXXRP15M-26NOV292100"),
        ):
            with self.subTest(route=route):
                p = packet(version, ticker)
                p["asset"]["symbol"] = source
                projected = api.sanitize_snapshot(p, route, now=NOW)
                self.assertEqual(projected["asset"]["symbol"], route)
                self.assertEqual(
                    api.trusted_quote({"snapshot": projected, "receivedAt": NOW},
                        route, ticker, "YES", "buy", now=NOW), .19)
                with self.assertRaises(HTTPException):
                    api.trusted_quote({"snapshot": projected, "receivedAt": NOW},
                        route, ticker, "YES", "buy", now=NOW+8)
        wrong = packet(version, "KXBTCD-26NOV2921-T60499.99")
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(wrong, "BTC", now=NOW)
        wrong_version = packet(version, "KXBTC15M-26NOV292100")
        wrong_version["run"]["version"] = hour
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(wrong_version, "BTC15M", now=NOW)

    def test_01136_orbit_versions_accept_only_exact_isolated_paper_native_packets(self):
        hourly = "0.0.11.36_BTC1H_MULTI_HOUR_ORBIT_PAPER"
        hour_packet = packet(hourly, "KXBTCD-26NOV2921-T60499.99")
        accepted = api.sanitize_snapshot(hour_packet, "BTC", now=NOW)
        self.assertEqual(accepted["asset"]["symbol"], "BTC")
        self.assertEqual(
            api.trusted_quote({"snapshot": accepted, "receivedAt": NOW},
                              "BTC", hour_packet["market"]["ticker"], "YES", "buy", now=NOW), .19)
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(hour_packet, "BTC15M", now=NOW)
        version = "0.0.11.36_15M_ORBIT_TP_PAPER"
        for route, source, ticker in (
            ("BTC15M", "BTC", "KXBTC15M-26NOV292100"),
            ("ETH", "ETH", "KXETH15M-26NOV292100"),
            ("SOL", "SOL", "KXSOL15M-26NOV292100"),
            ("XRP", "XRP", "KXXRP15M-26NOV292100"),
        ):
            with self.subTest(route=route):
                p = packet(version, ticker)
                p["asset"]["symbol"] = source
                projected = api.sanitize_snapshot(p, route, now=NOW)
                self.assertEqual(projected["asset"]["symbol"], route)
                self.assertEqual(
                    api.trusted_quote({"snapshot": projected, "receivedAt": NOW},
                        route, ticker, "YES", "buy", now=NOW), .19)
                with self.assertRaises(HTTPException):
                    api.trusted_quote({"snapshot": projected, "receivedAt": NOW},
                        route, ticker, "YES", "buy", now=NOW+8)
        wrong = packet(version, "KXBTCD-26NOV2921-T60499.99")
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(wrong, "BTC", now=NOW)
        mismatch = packet(version, "KXBTC15M-26NOV292100")
        mismatch["run"]["version"] = hourly
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(mismatch, "BTC15M", now=NOW)

    def test_01137_exact_paper_version_and_two_btc_room_isolation(self):
        hourly = "0.0.11.37_BTC1H_ORBIT_STRIKE_PAPER"
        p = packet(hourly, "KXBTCD-26NOV2921-T60499.99")
        projected = api.sanitize_snapshot(p, "BTC", now=NOW)
        self.assertEqual(projected["asset"]["symbol"], "BTC")
        self.assertEqual(
            api.trusted_quote({"snapshot": projected, "receivedAt": NOW},
                "BTC", p["market"]["ticker"], "YES", "buy", now=NOW), .19)
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(p, "BTC15M", now=NOW)
        version = "0.0.11.37_15M_PREVIOUS_CONTRACT_PAPER"
        for route, symbol, ticker in (
            ("BTC15M", "BTC", "KXBTC15M-26NOV292100"),
            ("ETH", "ETH", "KXETH15M-26NOV292100"),
            ("SOL", "SOL", "KXSOL15M-26NOV292100"),
            ("XRP", "XRP", "KXXRP15M-26NOV292100"),
        ):
            with self.subTest(route=route):
                pkt = packet(version, ticker)
                pkt["asset"]["symbol"] = symbol
                projected = api.sanitize_snapshot(pkt, route, now=NOW)
                self.assertEqual(projected["asset"]["symbol"], route)
                self.assertEqual(
                    api.trusted_quote({"snapshot": projected, "receivedAt": NOW},
                        route, ticker, "YES", "buy", now=NOW), .19)
                with self.assertRaises(HTTPException):
                    api.trusted_quote({"snapshot": projected, "receivedAt": NOW},
                        route, ticker, "YES", "buy", now=NOW+8)
        wrong = packet(version, "KXBTCD-26NOV2921-T60499.99")
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(wrong, "BTC", now=NOW)
        pkt = packet(version, "KXBTC15M-26NOV292100")
        pkt["run"]["version"] = hourly
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(pkt, "BTC15M", now=NOW)

    def test_01138_exact_room_identities_and_fresh_practice(self):
        hourly = "0.0.11.38_BTC1H_VALUE_BAND_PAPER"
        location = "0.0.11.38_15M_LOCATION_PAPER"
        for route, symbol, ticker, version in (
            ("BTC", "BTC", "KXBTCD-26NOV2921-T60499.99", hourly),
            ("BTC15M", "BTC", "KXBTC15M-26NOV292100", location),
            ("XRP", "XRP", "KXXRP15M-26NOV292100", location),
            ("ETH", "ETH", "KXETH15M-26NOV292100", "0.0.11.37_15M_PREVIOUS_CONTRACT_PAPER"),
            ("SOL", "SOL", "KXSOL15M-26NOV292100", "0.0.11.37_15M_PREVIOUS_CONTRACT_PAPER"),
        ):
            with self.subTest(route=route):
                p = packet(version, ticker)
                p["asset"]["symbol"] = symbol
                projected = api.sanitize_snapshot(p, route, now=NOW)
                self.assertEqual(projected["asset"]["symbol"], route)
                self.assertEqual(projected["run"]["version"], version)
                doc = {"snapshot": projected, "receivedAt": NOW}
                self.assertEqual(api.trusted_quote(doc, route, ticker, "YES", "buy", now=NOW), .19)
                with self.assertRaises(HTTPException):
                    api.trusted_quote(doc, route, ticker, "YES", "buy", now=NOW+8)
                p["run"]["version"] = "mismatched"
                with self.assertRaises(HTTPException):
                    api.sanitize_snapshot(p, route, now=NOW)

    def test_01138_wrong_room_and_hourly_wait(self):
        hourly = "0.0.11.38_BTC1H_VALUE_BAND_PAPER"
        location = "0.0.11.38_15M_LOCATION_PAPER"
        p = packet(hourly, "KXBTCD-26NOV2921-T60499.99")
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(p, "BTC15M", now=NOW)
        p["market"]["ticker"] = None
        p["quote"]["ticker"] = None
        p["quote"]["last_verified"]["ticker"] = None
        p["market"]["close_ts"] = None
        source = api.sanitize_snapshot(p, "BTC", now=NOW)
        doc = {"snapshot": source, "receivedAt": NOW}
        self.assertEqual(api.snapshot_state(doc, now=NOW), "observing")
        with self.assertRaises(HTTPException):
            api.trusted_quote(doc, "BTC", "KXBTCD-26NOV2921-T60499.99", "YES", "buy", now=NOW)
        p = packet(location, "KXBTCD-26NOV2921-T60499.99")
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(p, "BTC", now=NOW)
        for route in ("ETH", "SOL"):
            p = packet(location, "KX"+route+"15M-26NOV292100")
            p["asset"]["symbol"] = route
            with self.assertRaises(HTTPException):
                api.sanitize_snapshot(p, route, now=NOW)

    def test_false_symbol_or_version_not_accepted(self):
        p=packet("0.0.11.33_15M_EDGE_FADE_PAPER","KXBTC15M-26NOV292100")
        p["asset"]["symbol"]="DOGE"
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(p,"BTC15M",now=NOW)
        p["asset"]["symbol"]="BTC"
        p["run"]["version"]="unverified"
        with self.assertRaises(HTTPException):
            api.sanitize_snapshot(p,"BTC15M",now=NOW)

if __name__=="__main__":
    unittest.main()
