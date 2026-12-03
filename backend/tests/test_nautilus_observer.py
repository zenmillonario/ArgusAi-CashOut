import unittest
from datetime import datetime, timezone
from nautilus_observer import NautilusObserver, parse_completed, ema_series, historical_glass

class ObserverTests(unittest.TestCase):
    def test_only_real_completed_candles(self):
        now=1800000000
        rows=[[now-60,9,11,10,10.5,1],[now,9,11,10,10.5,1],[now-120,12,11,10,10.5,1]]
        self.assertEqual(list(parse_completed(rows,now)),[now-60])

    def test_shared_btc_and_no_trade_authority(self):
        now=1800000000
        observer=NautilusObserver()
        rows=[[now-i*60,99,102,100,101,1] for i in range(1,61)]
        observer.update_candles("BTC-USD",rows,now)
        a=observer.view("BTC",now)
        b=observer.view("BTC15M",now)
        self.assertEqual(a["candles"],b["candles"])
        self.assertEqual(a["emas"],b["emas"])
        self.assertFalse(a["execution_authority"])
        self.assertFalse(a["practice_available"])
        self.assertIsNone(a["contract"])
        self.assertIsNone(a["yes"])
        self.assertIsNone(a["no"])
        self.assertIsNone(a["spot"])

    def test_ema_resets_at_missing_minute(self):
        rows=[{"time":i*60,"close":100} for i in range(30)]+[{"time":32*60,"close":105}]
        values=ema_series(rows)
        self.assertEqual(values[-2]["e30"],100)
        self.assertIsNone(values[-1]["e9"])
        self.assertIsNone(values[-1]["e30"])

    def test_stale_spot_not_exposed(self):
        now=1800000000
        observer=NautilusObserver()
        observer.ws_connected=True
        observer.update_spot({"type":"ticker","product_id":"BTC-USD","price":"100",
                              "time":datetime.fromtimestamp(now,timezone.utc).isoformat()},now)
        self.assertEqual(observer.view("BTC",now)["spot"]["price"],100)
        self.assertIsNone(observer.view("BTC",now+21)["spot"])
        observer.ws_connected=False
        self.assertIsNone(observer.view("BTC",now)["spot"])

    def test_historical_illustrations_are_causal(self):
        now=1800000000
        bars=[{"time":now-i*60,"close":100+i} for i in range(60,0,-1)]
        glass=historical_glass(bars,ema_series(bars),now,100)
        self.assertEqual(glass["state"],"ready")
        self.assertFalse(glass["execution_authority"])
        for path in glass["paths"]:
            self.assertLessEqual(path["source_end"],now)
            self.assertIsNone(path["probability"])
            self.assertEqual(path["points"][0]["time"],now)

if __name__=="__main__": unittest.main()
