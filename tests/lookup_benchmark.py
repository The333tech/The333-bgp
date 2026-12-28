"""Local-only benchmark: python -m tests.lookup_benchmark [--runs 3].

The command response is synthetic. Measure the endpoint, on-disk snapshot,
parser and event loop, not network/CLI latency or the capacity of a real VM.
"""
import argparse
import asyncio
import json
import math
import os
import statistics
import subprocess
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

os.environ.setdefault("WEB_PASSWORD", "benchmark-only")
import app.main as main  # noqa: E402


class Query:
    def __init__(self, number):
        self.number = number

    async def json(self):
        return {"query": f"11.0.{self.number}.42"}


async def measure(size, concurrency, runs):
    prefixes = [f"11.{i // 256}.{i % 256}.0/24" for i in range(size)]
    main.write_json_atomic(main.LAST_GOOD_SNAPSHOT_FILE, {
        "prefixes": prefixes, "updated_at": main.now_iso(), "route_communities": {},
    })
    output = "\n".join(f"*> {p} {main.BGP_NEXTHOP} {{Communities: {main.BGP_COMMUNITY}}}" for p in prefixes)
    delays, gaps = [], []

    async def request(number):
        start = time.perf_counter()
        response = await main.api_route_lookup(Query(number))
        assert json.loads(response.body)["addresses"][0]["matches"][0]["in_gobgp_rib"] is True
        delays.append((time.perf_counter() - start) * 1000)

    with patch.object(main, "run_cmd", return_value=subprocess.CompletedProcess([], 0, output, "")) as rib:
        for _ in range(runs):
            batch = asyncio.gather(*(request(n) for n in range(concurrency)))
            while not batch.done():
                before = time.perf_counter()
                await asyncio.wait([batch], timeout=0.02)
                gaps.append((time.perf_counter() - before) * 1000)
            await batch
        print(json.dumps({"routes": size, "clients": concurrency, "runs": runs, "rib_reads": rib.call_count,
                          "median_ms": round(statistics.median(delays)),
                          "p95_ms": round(sorted(delays)[math.ceil(len(delays) * .95) - 1]),
                          "loop_max_ms": round(max(gaps)),
                          "peak_kib": peak_rss()}), flush=True)


def peak_rss():
    try:
        import resource
    except ImportError:
        return None
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=int, default=3)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        for name in ("LAST_GOOD_SNAPSHOT_FILE", "PUBLICATION_CONTROL_FILE", "GOBGP_GENERATION_FILE",
                     "ADVERTISED_FILE", "ADVERTISED_ROUTE_ATTRIBUTES_FILE", "ROUTE_EXCLUSIONS_FILE"):
            setattr(main, name, Path(tmp) / name)
        main.GOBGP_GENERATION_FILE.write_text("10000000-0000-0000-0000-000000000001")
        for size in (12727, 30000):
            for concurrency in (1, 5, 10):
                asyncio.run(measure(size, concurrency, args.runs))
