import asyncio
import ipaddress
import json
import os
import random
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

os.environ.setdefault("WEB_PASSWORD", "unit-test-password")
import app.main as main
from app import route_history as history
from app.route_origins import origin_collection, record_origin


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for name in ("LAST_GOOD_SNAPSHOT_FILE", "LAST_GOOD_FILE", "ROUTE_EXCLUSIONS_FILE", "SOURCES_FILE"):
            self.enterContext(patch.object(main, name, self.root / name))
        self.source = {"name": "feed", "enabled": True, "type": "url", "url": "https://example.org/list?token=private"}
        self.enterContext(patch.object(main, "read_sources_config", return_value=[self.source]))
        self.enterContext(patch.object(main, "source_freshness", return_value=None))

    def publish(self, prefixes, other=(), tags=(), cached=False):
        with origin_collection():
            record_origin("source", "feed", "Feed", {ipaddress.IPv4Network(p) for p in prefixes})
            record_origin("service", "second", "Second", {ipaddress.IPv4Network(p) for p in other})
            all_routes = list(set(prefixes) | set(other))
            main.write_last_good_snapshot(all_routes, {p: list(tags) for p in all_routes}, [{
                "name": "feed", "selected": True, "source_key": history.source_key(self.source),
                "accepted": len(prefixes), "cache_hit": cached,
            }])

    def trend(self):
        return json.loads(main.api_get_sources().body)["trends"].get("feed")

    def change(self, address="11.1.1.1"):
        return main.route_lookup_evidence(main.route_lookup_snapshot(history=True),
                                          None, [], [address], None)[0][0]["comparison"]

    def test_polling_reuses_small_snapshot_metadata_until_atomic_replacement(self):
        self.assertEqual(main.current_snapshot_metadata(), {})
        self.publish(["11.1.1.0/24"])
        with patch.object(main, "read_json", wraps=main.read_json) as read:
            meta = main.current_snapshot_metadata()
            self.assertEqual(set(meta), {"updated_at", "publication_id"})
            self.trend()
            self.trend()
            read.assert_called_once()
        self.publish(["11.1.2.0/24"])
        self.assertNotEqual(meta["publication_id"], main.current_snapshot_metadata()["publication_id"])
        self.assertEqual(self.trend()["uncovered"], 256)

    def test_compare_two_snapshots_only(self):
        self.publish(["11.1.1.0/24"])
        self.assertIsNone(self.change())
        self.publish(["11.1.0.0/23"])
        self.assertEqual(self.change()["coverage"], "aggregated")
        self.assertEqual(self.change("11.1.0.1")["coverage"], "added")
        self.assertFalse(self.change()["owners_changed"])
        self.publish([], ["11.1.1.0/24"])
        change = self.change()
        self.assertEqual(change["coverage"], "more_specific")
        self.assertTrue(change["owners_changed"])
        self.assertEqual(change["previous_owners"][0]["id"], "feed")
        self.publish([], ["11.1.1.0/24"], tags=["64500:530:2"])
        self.assertEqual(self.change()["coverage"], "same")
        self.assertFalse(self.change()["owners_changed"])
        self.assertTrue(self.change()["communities_changed"])
        self.publish(["11.1.3.0/24"])
        self.assertEqual(self.change()["coverage"], "lost")
        self.assertEqual(self.change()["previous_communities"], ["64500:530:2"])
        main.write_json_atomic(main.ROUTE_EXCLUSIONS_FILE, {"version": 1, "active": ["11.1.1.1/32"]})
        self.assertEqual(self.change()["coverage"], "excluded")
        self.assertEqual(self.change("11.3.1.1")["coverage"], "uncovered")

    def test_disconnected_history_and_errors_are_not_a_failed_publication(self):
        self.publish(["11.1.1.0/24"])
        self.publish(["11.1.2.0/24"])
        path = self.root / history.HISTORY_NAME
        baseline = path.read_bytes()
        path.write_bytes(baseline[:-1])
        self.assertIsNone(self.change())
        path.write_bytes(baseline)
        with patch.object(history, "MAX_HISTORY", 4):
            self.assertIsNone(self.change())
            self.publish(["11.1.3.0/24"])
        self.assertIsNone(self.change())
        write = main.write_bytes_atomic

        def fail_auxiliary(p, value):
            if p.name in {history.HISTORY_NAME, history.TRENDS_NAME}:
                raise OSError("no space")
            write(p, value)

        with patch.object(main, "write_bytes_atomic", side_effect=fail_auxiliary):
            self.publish(["11.1.4.0/24"])
        self.assertEqual(main.read_last_good_snapshot()[0], ["11.1.4.0/24"])
        self.assertIsNone(self.change())
        self.assertIsNone(self.trend())

    def test_real_loss_despite_equal_counts_and_overlapping_owners(self):
        self.publish(["11.1.1.0/24", "11.1.2.0/24"])
        self.publish(["11.1.3.0/24", "11.1.2.0/24"], ["11.1.1.0/25"])
        point = self.trend()
        self.assertEqual(point["coverage_delta"], 0)
        self.assertEqual(point["accepted_delta"], 0)
        self.assertEqual(point["removed"], 256)
        self.assertEqual(point["uncovered"], 128)
        self.assertEqual(point["streak"], 1)
        self.publish(["11.1.4.0/24", "11.1.2.0/24"])
        self.assertEqual(self.trend()["streak"], 2)
        self.publish(["11.1.4.0/24", "11.1.2.0/24"])
        self.assertEqual(self.trend()["streak"], 0)
        self.publish(["11.1.5.0/24"], ["11.1.0.0/21"])
        self.assertEqual(self.trend()["uncovered"], 0)

    def test_cache_configuration_and_preview_are_not_declines(self):
        self.publish(["11.1.1.0/24"])
        path = self.root / history.TRENDS_NAME
        baseline = path.read_bytes()
        self.assertNotIn(b"private", baseline)
        self.assertNotIn(b"example.org", baseline)
        with patch.object(main, "_fetch_remote", side_effect=TimeoutError()):
            main.collect_one_source(self.source, preview=True)
        self.assertEqual(path.read_bytes(), baseline)
        self.publish(["11.1.2.0/24"], cached=True)
        self.assertNotIn("previous_at", self.trend())
        self.publish(["11.1.3.0/24"])
        self.assertNotIn("previous_at", self.trend())
        self.source["url"] = "https://example.org/new"
        self.assertIsNone(self.trend())
        self.publish(["11.1.4.0/24"])
        self.assertNotIn("previous_at", self.trend())
        before = (self.root / history.HISTORY_NAME).read_bytes()
        self.change("11.1.3.99")
        self.assertEqual(before, (self.root / history.HISTORY_NAME).read_bytes())

    def test_ranges_match_exhaustive_enumeration(self):
        rng = random.Random(43)
        for _ in range(100):
            sets = [[ipaddress.IPv4Network((rng.randrange(256), rng.randrange(24, 33)), strict=False)
                     for _ in range(rng.randrange(9))] for _ in range(2)]
            old, new = [{int(ip) for network in group for ip in network} for group in sets]
            actual = history.difference(*map(history.intervals, sets))
            self.assertEqual(history.size(actual), len(old - new))
            self.assertEqual({ip for a, b in actual for ip in range(a, b)}, old - new)


class LookupReadTests(unittest.IsolatedAsyncioTestCase):
    async def test_cancelled_waiter_and_independent_generations(self):
        gate, entered = threading.Event(), threading.Event()
        calls = []

        def read():
            calls.append(1)
            entered.set()
            gate.wait(5)
            return "ok"

        async def submit(core):
            return await main.shared_lookup_read(("snapshot", core), read)

        one = asyncio.create_task(submit("one"))
        self.assertTrue(await asyncio.to_thread(entered.wait, 2))
        two = asyncio.create_task(submit("one"))
        three = asyncio.create_task(submit("two"))
        await asyncio.sleep(0)
        one.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await one
        gate.set()
        self.assertEqual(await asyncio.gather(two, three), ["ok", "ok"])
        self.assertEqual(len(calls), 2)
        self.assertEqual(await submit("one"), "ok")
        self.assertEqual(len(calls), 3)
        self.assertFalse(main._lookup_reads)

    async def test_failed_or_completed_read_is_not_reused(self):
        with patch.object(main, "gobgp_current_prefixes", side_effect=[RuntimeError(), {"fresh"}]):
            with self.assertRaises(RuntimeError):
                await main.shared_lookup_read(("snapshot", "core"), main.gobgp_current_prefixes, 15)
            self.assertEqual(await main.shared_lookup_read(("snapshot", "core"), main.gobgp_current_prefixes, 15), {"fresh"})

    async def test_core_restart_during_lookup_requires_another_check(self):
        class Query:
            async def json(self):
                return {"query": "11.1.1.1"}

        snapshot = ([(ipaddress.IPv4Network("11.1.1.0/24"), [])], None, None, None)
        with (patch.object(main, "lookup_generation", side_effect=[("same", "a"), ("same", "b")]),
              patch.object(main, "route_lookup_snapshot", return_value=snapshot),
              patch.object(main, "gobgp_current_prefixes", return_value={"11.1.1.0/24"}),
              patch.object(main, "read_publication_control", return_value={"mode": "publishing"}),
              patch.object(main, "read_route_exclusions_state", return_value={"active": [], "pending": None})):
            with self.assertRaises(HTTPException) as error:
                await main.api_route_lookup(Query())
            self.assertEqual(error.exception.status_code, 409)
