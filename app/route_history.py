"""Bounded local evidence. Never used to decide what to publish or restore."""
import hashlib
import ipaddress
import json
from bisect import bisect_right
from datetime import datetime
from pathlib import Path

from app.route_origins import lookup_origins, read_origins

MAX_HISTORY = 4 * 1024 * 1024
MAX_TRENDS = 128 * 1024
HISTORY_NAME = "route_changes.v1"
TRENDS_NAME = "source_trends.v1"


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode()


def pack(snapshot, value, limit):
    body = encode(value)
    header = snapshot["publication_id"].encode() + b":" + hashlib.sha256(body).hexdigest().encode()
    if len(body) + len(header) + 1 > limit:
        raise ValueError("diagnostic size limit")
    return header + b"\n" + body


def unpack(path: Path, snapshot, limit):
    identity = snapshot.get("publication_id")
    if not identity:
        return None
    try:
        if path.is_symlink() or path.stat().st_size > limit:
            return None
        with path.open("rb") as stream:
            raw = stream.read(limit + 1)
        header, _, body = raw.partition(b"\n")
        if len(raw) > limit or header != identity.encode() + b":" + hashlib.sha256(body).hexdigest().encode():
            return None
        value = json.loads(body)
        return value if isinstance(value, dict) else None
    except (OSError, ValueError, AttributeError, RecursionError):
        return None


def routes(snapshot):
    attributes = snapshot.get("route_communities", {})
    return {p: attributes.get(p, []) for p in snapshot["prefixes"]}


def make_changes(previous, current):
    # Store only replaced/removed values and a tombstone for each new route.
    before, after = routes(previous), routes(current)
    if not before or not datetime.fromisoformat(previous["updated_at"].replace("Z", "+00:00")).tzinfo:
        raise ValueError("no dated baseline")
    for p, values in before.items():
        if (str(ipaddress.IPv4Network(p)) != p or not isinstance(values, list)
                or not all(isinstance(v, str) for v in values)):
            raise ValueError("invalid baseline")
    changed = {p: before.get(p) for p in before.keys() | after.keys() if before.get(p) != after.get(p)}
    same = previous.get("origins") == current.get("origins")
    owners = None
    if not same and read_origins(previous.get("origins"), before) is not None:
        owners = previous["origins"]["owners"]
    return pack(current, {
        "previous_id": previous.get("publication_id") or hashlib.sha256(encode(before)).hexdigest(),
        "previous_at": previous["updated_at"], "changes": changed, "same_origins": same, "owners": owners,
    }, MAX_HISTORY)


def read_changes(path, snapshot):
    history = unpack(path.with_name(HISTORY_NAME), snapshot, MAX_HISTORY)
    if not history:
        return None
    try:
        if (not history["previous_id"] or history["previous_id"] == snapshot["publication_id"]
                or not history["previous_at"] or not isinstance(history["changes"], dict)
                or not isinstance(history["same_origins"], bool)):
            return None
        for owner in history["owners"] or []:
            owner["prefixes"] = [ipaddress.IPv4Network(p) for p in owner["prefixes"]]
    except (TypeError, ValueError, KeyError):
        return None
    return history


def compare_ip(history, ip, matches, origins, current_owners, excluded):
    if not history:
        return None
    old = {str(net): values for net, values in matches}
    changes = history["changes"]
    for length in range(33):
        prefix = str(ipaddress.IPv4Network((ip, length), strict=False))
        if prefix in changes:
            if changes[prefix] is None:
                old.pop(prefix, None)
            else:
                old[prefix] = changes[prefix]
    before = max(old, key=lambda p: int(p.split("/")[1]), default=None)
    after = str(matches[0][0]) if matches else None
    if before and not after:
        status = "excluded" if excluded else "lost"
    elif after and not before:
        status = "added"
    elif before != after:
        status = "aggregated" if int(before.split("/")[1]) > matches[0][0].prefixlen else "more_specific"
    else:
        status = "same" if before else "uncovered"
    owners = None
    if before:
        if history["same_origins"] and origins is not None:
            owners = current_owners if after else lookup_origins(origins, ip)
        elif history["owners"] is not None:
            owners = [{k: owner[k] for k in ("kind", "id", "title")} for owner in history["owners"]
                      if any(ip in network for network in owner["prefixes"])]
    def ids(values):
        return {(owner["kind"], owner["id"]) for owner in values}
    return {
        "previous_at": history["previous_at"], "previous_prefix": before, "coverage": status,
        "previous_communities": old.get(before, []), "previous_owners": owners,
        "owners_changed": ids(owners) != ids(current_owners) if owners is not None and current_owners is not None else None,
        "communities_changed": sorted(old[before]) != sorted(matches[0][1]) if before and after else None,
    }


def intervals(prefixes):
    result = []
    for network in sorted(ipaddress.IPv4Network(p) for p in prefixes):
        start, end = int(network.network_address), int(network.broadcast_address) + 1
        if result and result[-1][1] >= start:
            result[-1] = (result[-1][0], max(end, result[-1][1]))
        else:
            result.append((start, end))
    return result


def difference(left, right):
    """Subtract disjoint half-open IPv4 intervals without expanding addresses."""
    result = []
    i = 0
    for start, end in left:
        while i < len(right) and right[i][1] <= start:
            i += 1
        while i < len(right) and right[i][0] < end:
            if start < right[i][0]:
                result.append((start, right[i][0]))
            start = max(start, right[i][1])
            if start >= end:
                break
            i += 1
        if start < end:
            result.append((start, end))
    return result


def size(ranges):
    return sum(end - start for start, end in ranges)


def source_key(source):
    return hashlib.sha256(encode(source)).hexdigest()


def source_ranges(snapshot):
    origins = snapshot.get("origins") or {}
    return {o["id"]: intervals(o["prefixes"]) for o in origins.get("owners", []) if o["kind"] == "source"}


def make_trends(previous, current, stats, baseline):
    old, new = source_ranges(previous), source_ranges(current)
    # A removed source range may still be covered by another source or module.
    lost = difference(intervals(previous.get("prefixes", [])), intervals(current["prefixes"]))
    ends = [end for _, end in lost]
    trends = {}
    for stat in stats:
        name, key = stat.get("name"), stat.get("source_key")
        if not key or name not in new or not stat.get("selected") or stat.get("error"):
            continue
        prior = baseline.get(key) if name in old else None
        cached = bool(stat.get("cache_hit") or stat.get("stale")
                      or any(m.get("cache_hit") for m in stat.get("manual_stats", [])))
        point = {"at": current["updated_at"], "accepted": stat["accepted"], "coverage": size(new[name]),
                 "cached": cached, "streak": 0}
        if prior and not cached and not prior.get("cached"):
            removed = difference(old[name], new[name])
            uncovered = 0
            for start, end in removed:
                index = bisect_right(ends, start)
                while index < len(lost) and lost[index][0] < end:
                    a, b = lost[index]
                    uncovered += min(end, b) - max(start, a)
                    index += 1
            point.update(previous_at=prior["at"], accepted_delta=stat["accepted"] - prior["accepted"],
                         coverage_delta=point["coverage"] - prior["coverage"], removed=size(removed),
                         uncovered=uncovered, streak=min(999, prior["streak"] + 1) if uncovered else 0)
        trends[key] = point
    return pack(current, trends, MAX_TRENDS)


def visible_trends(path, snapshot, sources):
    values = unpack(path, snapshot, MAX_TRENDS) or {}
    return {s["name"]: values[key] for s in sources if isinstance(s, dict) and s.get("enabled")
            and isinstance(s.get("name"), str) and (key := source_key(s)) in values
            and isinstance(values[key], dict) and isinstance(values[key].get("streak"), int)}
