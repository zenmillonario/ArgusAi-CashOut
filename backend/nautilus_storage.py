"""Lossless, compare-and-swap snapshot writes; no trading authority."""
import json

HISTORY_FIELDS = frozenset(("candles", "emas", "quotes", "targets"))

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

