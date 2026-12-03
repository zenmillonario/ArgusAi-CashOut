import unittest
from nautilus_snapshot_transport import SnapshotTransport, snapshot_delta

def apply(old, patch):
    result = dict(old)
    for k in patch["remove"]: result.pop(k, None)
    result.update(patch["set"])
    for k, p in patch["arrays"].items():
        result[k] = old[k][p["drop"]:p["drop"]+p["keep"]] + p["items"]
    return result

class SnapshotTransportTests(unittest.TestCase):
    def test_exact_append_correction_slide_and_reset(self):
        old = {"candles": [{"time": i, "close": i} for i in range(100)], "quote": {"fresh": True}, "obsolete": 1}
        for rows in (old["candles"] + [{"time":100,"close":100}],
                     old["candles"][2:] + [{"time":100,"close":100}],
                     old["candles"][:90] + [{"time":90,"close":999}],
                     [{"time":500,"close":8}], []):
            current = {"candles": rows, "quote": {"fresh":False}}
            self.assertEqual(apply(old, snapshot_delta(old,current)), current)
    def test_base_mismatch_full_and_no_cross_room(self):
        t = SnapshotTransport()
        d = {"sourceAt": 1.0, "snapshot":{"candles":[{"time":i,"close":i} for i in range(100)]}}
        full = t.response("BTC",d,None,"live","a")
        self.assertIn("snapshot", full)
        unchanged = t.response("BTC",d,full["revision"],"offline","a")
        self.assertEqual(unchanged["state"],"offline")
        self.assertNotIn("snapshot", unchanged)
        d2 = {"sourceAt":2.0,"snapshot":{"candles":d["snapshot"]["candles"]+[{"time":100,"close":100}]}}
        delta = t.response("BTC",d2,full["revision"],"live","b")
        self.assertEqual(apply(d["snapshot"], delta["delta"]),d2["snapshot"])
        self.assertIn("snapshot",t.response("XRP",d2,full["revision"],"live","b"))
    def test_history_cap(self):
        t=SnapshotTransport(200)
        for i in range(20): t.remember("BTC",str(i),{"candles":[i]*40})
        self.assertLessEqual(t.size,200)
        self.assertLessEqual(len(t.history),4)

if __name__=="__main__": unittest.main()
