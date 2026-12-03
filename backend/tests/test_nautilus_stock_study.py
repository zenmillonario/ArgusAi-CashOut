import asyncio
from datetime import datetime, timezone
from pathlib import Path
import os
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from nautilus_stock_study import StockStudy, StockUnavailable, configured, identity, parse_series

NOW=datetime(2026,12,2,16,0,tzinfo=timezone.utc).timestamp()

def payload():
    rows=[]
    for i in range(70):
        t=NOW-i*60
        rows.append({"datetime":datetime.fromtimestamp(t,timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
                     "open":100,"high":102,"low":99,"close":101})
    return {"status":"ok","meta":{"symbol":"AAPL","currency":"USD","interval":"1min","exchange":"NASDAQ","type":"Common Stock"},"values":rows}

class StockStudyTests(unittest.IsolatedAsyncioTestCase):
    def test_configuration_is_explicit(self):
        with patch.dict(os.environ,{"TWELVE_DATA_API_KEY":"test","NAUTILUS_STOCK_DISPLAY_LICENSED":"0"}):
            self.assertFalse(configured())
        with self.assertRaises(ValueError): identity("CRYPTO:BTC","1min")
        with self.assertRaises(ValueError): identity("AAPL","1day")
    def test_completed_bars_and_provenance(self):
        result=parse_series(payload(),identity("NASDAQ:AAPL","1min"),NOW)
        self.assertEqual(len(result["candles"]),69)
        self.assertLessEqual(result["history_end"]+60,NOW)
        self.assertFalse(result["execution_authority"])
        self.assertIsNone(result["contract"])
        self.assertIsNone(result["yes"])
        self.assertEqual(result["emas"][-1]["e30"],101)
        self.assertEqual(result["state"],"historical")
    def test_identity_mismatch(self):
        with self.assertRaises(StockUnavailable):
            parse_series(payload(),identity("NYSE:AAPL","1min"),NOW)
        with self.assertRaises(StockUnavailable):
            parse_series(payload(),identity("MSFT","1min"),NOW)
    async def test_shared_cache_and_disabled_gate(self):
        requests=[]
        async def fetch(key):
            requests.append(key)
            return payload()
        service=StockStudy(fetch=fetch,monotonic=lambda:100.0,clock=lambda:NOW)
        with patch.dict(os.environ,{"TWELVE_DATA_API_KEY":"test","NAUTILUS_STOCK_DISPLAY_LICENSED":"0"}):
            with self.assertRaises(StockUnavailable): await service.get("NASDAQ:AAPL","1min")
        self.assertEqual(requests,[])
        with patch.dict(os.environ,{"TWELVE_DATA_API_KEY":"test","NAUTILUS_STOCK_DISPLAY_LICENSED":"1"}):
            a=await service.get("NASDAQ:AAPL","1min")
            b=await service.get("NASDAQ:AAPL","1min")
        self.assertEqual(a["candles"],b["candles"])
        self.assertEqual(len(requests),1)
        self.assertEqual(b["cache_status"],"cached")
