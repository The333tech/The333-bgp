"""Origins captured by the publication transaction, before route aggregation."""

import ipaddress
from bisect import bisect_right
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
from typing import Any

from app.route_policy import route_plan_sha256


MAX_ORIGIN_PREFIXES = 100_000
MAX_ORIGIN_OWNERS = 1024
_current: ContextVar["RouteOrigins | None"] = ContextVar("route_origins", default=None)


class RouteOrigins:
    def __init__(self) -> None:
        self.owners: dict[tuple[str, str], dict[str, Any]] = {}
        self.count = 0
        self.complete = True

    def add(self, kind: str, identifier: str, title: str, networks: set[ipaddress.IPv4Network]) -> None:
        if not self.complete or not networks:
            return
        key = (kind, identifier)
        if (kind not in {"source", "service"} or not identifier or len(identifier) > 256
                or not isinstance(title, str) or len(title) > 256
                or (key not in self.owners and len(self.owners) >= MAX_ORIGIN_OWNERS)):
            self.complete = False
            return
        owner = self.owners.setdefault(key, {"kind": kind, "id": identifier, "title": title, "networks": set()})
        for network in networks:
            if network not in owner["networks"]:
                if self.count >= MAX_ORIGIN_PREFIXES:
                    self.complete = False
                    return
                owner["networks"].add(network)
                self.count += 1

    def covers(self, routes: dict[str, list[str]]) -> bool:
        if not self.complete:
            return False
        coverage = list(ipaddress.collapse_addresses(
            network for owner in self.owners.values() for network in owner["networks"]
        ))
        # Never claim complete provenance when a collection path was not captured.
        index = 0
        for route in sorted(ipaddress.IPv4Network(prefix) for prefix in routes):
            while index < len(coverage) and coverage[index].broadcast_address < route.network_address:
                index += 1
            if index == len(coverage) or not route.subnet_of(coverage[index]):
                return False
        return True

    def snapshot(self, routes: dict[str, list[str]]) -> dict[str, Any] | None:
        if not self.covers(routes):
            return None
        return {
            "version": 1,
            "route_plan_sha256": route_plan_sha256(routes),
            "owners": [
                {"kind": owner["kind"], "id": owner["id"], "title": owner["title"],
                 "prefixes": [str(network) for network in ipaddress.collapse_addresses(sorted(owner["networks"]))]}
                for _, owner in sorted(self.owners.items())
            ],
        }


def capture_route_origins(function):
    @wraps(function)
    def wrapped(*args, **kwargs):
        with origin_collection():
            return function(*args, **kwargs)
    return wrapped


@contextmanager
def origin_collection():
    origins = RouteOrigins()
    token = _current.set(origins)
    try:
        yield origins
    finally:
        _current.reset(token)


def exclusion_owners(origins: RouteOrigins, exclusions: list[ipaddress.IPv4Network]):
    """Intersect pre-aggregation networks with sorted, disjoint exclusions."""
    if not exclusions:
        return []
    if not origins.complete or not origins.owners:
        return None
    starts = [int(network.network_address) for network in exclusions]
    matches = []
    for _, owner in sorted(origins.owners.items()):
        for network in owner["networks"]:
            index = bisect_right(starts, int(network.broadcast_address)) - 1
            if index >= 0 and exclusions[index].broadcast_address >= network.network_address:
                matches.append({"kind": owner["kind"], "title": owner["title"]})
                break
    return matches


def record_origin(kind: str, identifier: str, title: str, networks: set[ipaddress.IPv4Network]) -> None:
    collector = _current.get()
    if collector is not None:
        collector.add(kind, identifier, title, networks)


def captured_origins(routes: dict[str, list[str]]) -> dict[str, Any] | None:
    collector = _current.get()
    return collector.snapshot(routes) if collector is not None else None


def read_origins(value: Any, routes: dict[str, list[str]]) -> RouteOrigins | None:
    if (not isinstance(value, dict) or value.get("version") != 1
            or value.get("route_plan_sha256") != route_plan_sha256(routes)
            or not isinstance(value.get("owners"), list) or len(value["owners"]) > MAX_ORIGIN_OWNERS):
        return None
    result = RouteOrigins()
    count = 0
    try:
        for owner in value["owners"]:
            prefixes = owner["prefixes"]
            if not isinstance(prefixes, list) or any(not isinstance(prefix, str) for prefix in prefixes):
                return None
            count += len(prefixes)
            if count > MAX_ORIGIN_PREFIXES:
                return None
            if not all(isinstance(owner[field], str) for field in ("kind", "id", "title")):
                return None
            if (owner["kind"], owner["id"]) in result.owners:
                return None
            result.add(owner["kind"], owner["id"], owner["title"],
                       {ipaddress.IPv4Network(prefix, strict=True) for prefix in prefixes})
    except (KeyError, TypeError, ValueError):
        return None
    return result if result.covers(routes) else None


def lookup_origins(origins: RouteOrigins | None, address: ipaddress.IPv4Address) -> list[dict[str, str]]:
    if origins is None:
        return []
    return [
        {"kind": owner["kind"], "id": owner["id"], "title": owner["title"]}
        for _, owner in sorted(origins.owners.items())
        if any(address in network for network in owner["networks"])
    ]
