import ipaddress
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from app.route_origins import RouteOrigins, captured_origins, lookup_origins, origin_collection, read_origins, record_origin

os.environ.setdefault("WEB_PASSWORD", "unit-test-password")
import app.main as main  # noqa: E402


def networks(*prefixes):
    return {ipaddress.IPv4Network(prefix) for prefix in prefixes}


class RouteOriginTests(unittest.TestCase):
    def test_exclusion_overlap_in_both_directions_and_unknown(self):
        with origin_collection() as collector:
            record_origin("source", "one", "One", networks("1.1.1.0/24"))
            record_origin("service", "two", "Two", networks("1.1.1.5/32", "8.8.8.16/32"))
            for value, expected in (("1.1.1.5", {"One", "Two"}), ("8.8.8.0/24", {"Two"}), ("1.1.2.0/24", set())):
                owners = main.exclusion_owners(collector, main.normalize_exclusions([value]))
                self.assertEqual({row["title"] for row in owners}, expected)
            collector.complete = False
            self.assertIsNone(main.exclusion_owners(collector, main.normalize_exclusions(["1.1.1.5"])))

    def test_aggregation_keeps_owners_of_subranges_and_shared_addresses(self):
        collector = RouteOrigins()
        collector.add("source", "a", "List A", networks("1.1.1.0/25"))
        collector.add("service", "b", "Module B", networks("1.1.1.128/25"))
        collector.add("service", "c", "Shared CDN", networks("1.1.1.16/28"))
        routes = {"1.1.1.0/24": []}
        loaded = read_origins(collector.snapshot(routes), routes)
        self.assertIsNotNone(loaded)
        self.assertEqual({row["id"] for row in lookup_origins(loaded, ipaddress.IPv4Address("1.1.1.17"))}, {"a", "c"})
        self.assertEqual({row["id"] for row in lookup_origins(loaded, ipaddress.IPv4Address("1.1.1.200"))}, {"b"})

    def test_exclusions_and_community_fingerprint(self):
        collector = RouteOrigins()
        collector.add("source", "a", "A", networks("1.1.1.0/24"))
        routes = {"1.1.1.128/25": ["64500:510:1"]}
        saved = collector.snapshot(routes)
        self.assertIsNotNone(read_origins(saved, routes))
        self.assertIsNone(read_origins(saved, {"1.1.1.128/25": []}))
        self.assertIsNone(read_origins(saved, {"1.1.1.0/24": ["64500:510:1"]}))

    def test_missing_coverage_never_claims_complete(self):
        collector = RouteOrigins()
        collector.add("source", "a", "A", networks("1.1.1.0/25"))
        self.assertIsNone(collector.snapshot({"1.1.1.0/24": []}))
        self.assertIsNone(read_origins(None, {"1.1.1.0/24": []}))

    def test_scopes_do_not_mix_preview_failed_or_concurrent_collections(self):
        routes = {"1.1.1.0/24": []}
        with origin_collection():
            record_origin("source", "a", "A", networks(*routes))
            with self.assertRaises(RuntimeError):
                with origin_collection():
                    record_origin("service", "b", "B", networks(*routes))
                    raise RuntimeError("failed preview")
            self.assertEqual([owner["id"] for owner in captured_origins(routes)["owners"]], ["a"])
        self.assertIsNone(captured_origins(routes))
        with origin_collection():
            self.assertIsNone(captured_origins(routes))

    def test_limits_corrupt_and_non_ipv4_metadata_do_not_break_routes(self):
        collector = RouteOrigins()
        routes = {"1.1.1.0/24": []}
        collector.add("source", "a", "A", networks(*routes))
        saved = collector.snapshot(routes)
        for invalid in (None, [], {}, {**saved, "owners": [None]}, {**saved, "owners": saved["owners"] * 2},
                        {**saved, "owners": [{**saved["owners"][0], "prefixes": [1]}]},
                        {**saved, "owners": [{"prefixes": ["::/0"]}]}):
            self.assertIsNone(read_origins(invalid, routes))
        with patch("app.route_origins.MAX_ORIGIN_PREFIXES", 1):
            collector.add("service", "b", "B", networks("8.8.8.0/24"))
        self.assertIsNone(collector.snapshot(routes))

    def test_parallel_collections_do_not_share_origin_state(self):
        def collect(identifier):
            with origin_collection():
                record_origin("source", identifier, identifier, networks("1.1.1.0/24"))
                return captured_origins({"1.1.1.0/24": []})["owners"][0]["id"]
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(list(pool.map(collect, ["a", "b"])), ["a", "b"])
        self.assertIsNone(captured_origins({"1.1.1.0/24": []}))

    def test_actual_source_service_and_profile_collectors_capture_without_refetch(self):
        source = {"name": "List A"}
        service = {"id": "b", "title": "Module B", "providers": [{"type": "static"}]}
        with (
            origin_collection(),
            patch.object(main, "read_sources_config", return_value=[source]),
            patch.object(main, "collect_one_source", return_value=(networks("1.1.1.0/25"), {"accepted": 1, "error": None})) as fetch_source,
            patch.object(main, "read_service_catalog", return_value=[service]),
            patch.object(main, "read_service_state", return_value={"services": {"b": {"enabled": True}}}),
            patch.object(main, "collect_service_provider", return_value=(networks("1.1.1.128/25"), {"accepted": 1})) as fetch_service,
            patch.object(main, "write_json_atomic"),
            patch.object(main, "write_prefixes_file"),
        ):
            base, _ = main.collect_static_prefixes()
            services = main.build_service_routes()["prefixes"]
            self.assertEqual(base, ["1.1.1.0/25"])
            self.assertEqual(services, ["1.1.1.128/25"])
            saved = captured_origins({"1.1.1.0/24": []})
            self.assertEqual({row["id"] for row in saved["owners"]}, {"List A", "b"})
            fetch_source.assert_called_once()
            fetch_service.assert_called_once()
            main.collect_prefixes_for_source_names(["List A"])
            main.collect_prefixes_for_service_ids(["b"])
            self.assertEqual(len(captured_origins({"1.1.1.0/24": []})["owners"]), 2)
