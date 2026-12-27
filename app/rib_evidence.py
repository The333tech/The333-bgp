"""Read-only comparison of GoBGP's IPv4 best paths with our publication."""
import re

_STANDARD = re.compile(r"\{Communities:\s*([^}]+)\}")
_LARGE = re.compile(r"\{LargeCommunity:\s*\[([^\]]*)\]\}")
_COMMUNITY = re.compile(r"\d+:\d+:\d+")


def owned_best_path(line: str, nexthop: str, community: str) -> tuple[str, str] | None:
    columns = line.split(None, 3)
    if len(columns) < 4 or columns[0] != "*>" or columns[2] != nexthop:
        return None
    tags = _STANDARD.search(columns[3])
    if not tags or community not in {tag.strip() for tag in tags[1].split(",")}:
        return None
    return columns[1], columns[3]


def compare_best_paths(rows: list[str], expected: set[str], attributes: dict[str, list[str]],
                       nexthop: str, community: str) -> dict:
    actual = set()
    changed = set()
    known = attributes.keys() == expected
    for line in rows:
        path = owned_best_path(line, nexthop, community)
        if not path:
            continue
        prefix, detail = path
        actual.add(prefix)
        if prefix not in attributes:
            continue
        large = _LARGE.search(detail)
        if not large and "LargeCommunity" in detail:
            known = False
            continue
        if set(_COMMUNITY.findall(large[1] if large else "")) != set(attributes[prefix]):
            changed.add(prefix)

    missing, extra = expected - actual, actual - expected
    return {
        "matches": not (missing or extra or changed) and len(rows) == len(actual),
        "attributes_checked": known,
        "missing_count": len(missing), "extra_count": len(extra),
        "changed_count": len(changed), "unclassified_count": len(rows) - len(actual),
        "missing": sorted(missing)[:10], "extra": sorted(extra)[:10], "changed": sorted(changed)[:10],
    }
