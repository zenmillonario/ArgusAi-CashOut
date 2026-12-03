"""Bounded, opt-in lossless snapshot transport. No practice or trade authority."""
from collections import OrderedDict
import json
import time
import asyncio

MAX_HISTORY_BYTES = 12 * 1024 * 1024
MAX_REVISIONS_PER_ROOM = 4
HISTORY_FIELDS = frozenset(("candles", "emas", "quotes", "targets"))

def snapshot_revision(document):
    return format(float(document["sourceAt"]), ".17g")

def snapshot_delta(previous, current):
    """Return a top-level patch; list splices preserve exact values and order."""
    patch = {"set": {}, "remove": sorted(set(previous) - set(current)), "arrays": {}}
    for key, value in current.items():
        if key in previous and previous[key] == value:
            continue
        old = previous.get(key)
        if key in HISTORY_FIELDS and isinstance(old, list) and isinstance(value, list):
            # Only optimize an exact shared segment. On corrections, resets or
            # ambiguous overlap, replacement is always legal and lossless.
            drop = 0
            if old and value and old[0] != value[0]:
                first = value[0]
                drop = next((i for i, row in enumerate(old) if row == first), 0)
            keep = 0
            while keep < min(len(old) - drop, len(value)) and old[drop + keep] == value[keep]:
                keep += 1
            if keep:
                patch["arrays"][key] = {"drop": drop, "keep": keep, "items": value[keep:]}
                continue
        patch["set"][key] = value
    return patch

class SnapshotTransport:
    def __init__(self, max_bytes=MAX_HISTORY_BYTES):
        self.max_bytes = max_bytes
        self.history = OrderedDict()
        self.size = 0
        self.latest = {}
        self.locks = {}

    async def read(self, collection, asset):
        # Each worker checks Mongo at least once per 0.5s when requested.
        # Native quote/receipt age still gets evaluated on every response.
        lock = self.locks.setdefault(asset, asyncio.Lock())
        async with lock:
            cached = self.latest.get(asset)
            if cached and time.monotonic() - cached[0] < 0.5:
                return cached[1]
            doc = await collection.find_one({"_id": asset})
            self.latest[asset] = (time.monotonic(), doc)
            return doc

    def accepted(self, asset, doc):
        # A concurrent read of an older document may finish afterward; read()
        # rechecks Mongo on its short TTL. Never update the trading ledger here.
        self.latest[asset] = (time.monotonic(), doc)

    def remember(self, asset, revision, snapshot):
        key = (asset, revision)
        if key in self.history:
            self.history.move_to_end(key)
            return
        encoded = json.dumps(snapshot, separators=(",", ":"), ensure_ascii=True)
        size = len(encoded)
        if size > self.max_bytes:
            return
        self.history[key] = encoded
        self.size += size
        while sum(k[0] == asset for k in self.history) > MAX_REVISIONS_PER_ROOM:
            oldest = next(k for k in self.history if k[0] == asset)
            self.size -= len(self.history.pop(oldest))
        while self.size > self.max_bytes:
            self.size -= len(self.history.popitem(last=False)[1])

    def response(self, asset, doc, base, state, received_at):
        if doc is None:
            return {"snapshot": None, "state": state, "receivedAt": received_at, "revision": None}
        current = doc["snapshot"]
        revision = snapshot_revision(doc)
        meta = {"state": state, "receivedAt": received_at, "revision": revision}
        if base == revision:
            return {**meta, "delta": {"base": base, "set": {}, "remove": [], "arrays": {}}}
        previous = self.history.get((asset, base))
        self.remember(asset, revision, current)
        if previous is not None:
            patch = {"base": base, **snapshot_delta(json.loads(previous), current)}
            if len(json.dumps(patch, separators=(",", ":"))) < len(self.history.get((asset, revision), "")):
                return {**meta, "delta": patch}
        return {**meta, "snapshot": current}
