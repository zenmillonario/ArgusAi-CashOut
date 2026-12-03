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

def storage_update(previous, current):
    """Atomic Mongo update pipeline, preserving the canonical full document.

    Reuses an unchanged array segment on the database server. Never trusts
    arbitrary Mongo expressions from an incoming packet: incoming values
    are literal data and only simple snapshot field names are eligible.
    None requests the legacy full replacement.
    """
    import re
    allowed = {"_id", "snapshot", "sourceAt", "receivedAt", "sessionRunId"}
    if set(previous) - allowed or set(current) != allowed or previous.get("_id") != current.get("_id"):
        return None
    old, new = previous.get("snapshot"), current.get("snapshot")
    if not isinstance(old, dict) or not isinstance(new, dict):
        return None
    if any(not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", k) for k in set(old) | set(new)):
        return None
    patch = snapshot_delta(old, new)
    fields = {key: {"$literal": current[key]} for key in ("sourceAt", "receivedAt", "sessionRunId")}
    fields.update({"snapshot."+key: {"$literal": val} for key,val in patch["set"].items()})
    for key, edit in patch["arrays"].items():
        fields["snapshot."+key] = {"$concatArrays": [
            {"$slice": ["$snapshot."+key, edit["drop"], edit["keep"]]},
            {"$literal": edit["items"]}
        ]}
    pipeline = [{"$set": fields}]
    if patch["remove"]:
        pipeline.append({"$unset": ["snapshot."+key for key in patch["remove"]]})
    # Full replacement is better for an unrelated session or large corrections.
    if len(json.dumps(pipeline, separators=(",", ":"))) >= len(json.dumps(current, separators=(",", ":"))):
        return None
    return pipeline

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
