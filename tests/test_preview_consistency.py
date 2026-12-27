import ipaddress
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

os.environ.setdefault("WEB_PASSWORD", "unit-test-password")
import app.main as main  # noqa: E402


class IsolatedRoutes(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for name in (
            "SERVICE_CANDIDATES_FILE", "SERVICE_CANDIDATES_SEED_FILE", "ADVERTISED_FILE",
            "LAST_GOOD_SNAPSHOT_FILE", "LAST_GOOD_FILE", "ADVERTISED_ROUTE_ATTRIBUTES_FILE",
            "SERVICE_STATE_FILE", "SERVICE_USER_CATALOG_FILE", "SERVICE_REMOVED_CATALOG_FILE",
            "COMMUNITY_PROFILES_FILE", "PUBLICATION_CONTROL_FILE", "ROUTE_EXCLUSIONS_FILE",
            "SERVICE_CACHE_FILE", "SERVICE_ROUTES_FILE", "SERVICE_LAST_GOOD_ROUTES_FILE",
            "SOURCES_FILE", "SERVICE_DNS_CACHE_FILE", "STATUS_FILE",
        ):
            self.enterContext(patch.object(main, name, root / name))
        self.enterContext(patch.object(main, "prepared_preview", None))

    def stub(self, name, **kwargs):
        return self.enterContext(patch.object(main, name, **kwargs))


class PreviewTests(IsolatedRoutes):
    def setUp(self):
        super().setUp()
        self.base = "1.1.1.0/24"
        self.live = {self.base}
        main.write_prefixes_file(main.ADVERTISED_FILE, [self.base])
        main.write_last_good_snapshot([self.base], {})
        for key, value in (("MIN_PREFIXES_TO_APPLY", 1), ("MIN_EXPECTED_PREFIXES", 0),
                           ("MAX_DELTA_PERCENT", 0), ("SERVICE_ROUTES_ENABLED", True)):
            self.enterContext(patch.object(main, key, value))
        self.stub("read_community_profiles", return_value={"profiles": []})
        self.stub("read_sources_config", return_value=[{
            "name": "base", "enabled": True, "type": "static", "prefixes": [self.base],
        }])
        self.stub("read_service_catalog", return_value=[{"id": "test", "providers": [{"type": "dns_domains"}]}])
        self.stub("read_service_state", return_value={"services": {"test": {"enabled": True}}})
        self.stub("gobgp_ready", return_value=True)
        self.stub("ensure_gobgp_neighbor_enabled")
        self.stub("gobgp_current_prefixes", side_effect=lambda: set(self.live))
        self.stub("append_update_history")
        self.stub("save_status")
        self.add = self.stub("gobgp_add", side_effect=lambda prefix, _: (not self.live.add(prefix), ""))
        self.delete = self.stub("gobgp_del", side_effect=lambda prefix: (not self.live.remove(prefix), ""))
        self.collect = self.stub("collect_service_provider", side_effect=self.provider)

    def provider(self, _):
        cache = main.read_service_dns_cache()
        answers = {"8.8.8.8"} if self.collect.call_count == 1 else {"9.9.9.9"}
        nets, stats = main.apply_service_dns_lookup(cache, answers, {
            "domain": "example.org", "resolve_status": "resolved", "checked_at": main.now_iso(),
            "error": None, "warning": None, "ignored": 0, "current_ips": list(answers),
        })
        main.write_service_dns_cache(cache)
        return nets, {"accepted": len(nets), "domain_stats": [stats]}

    def test_preview_freezes_answers_and_caches_until_verified(self):
        result = main.build_service_apply_preview()
        self.assertEqual(result["diff_vs_current_advertised"]["add_count"], 1)
        self.assertEqual(result["dns"]["fresh"], 1)
        for path in (main.SERVICE_CACHE_FILE, main.SERVICE_DNS_CACHE_FILE,
                     main.SERVICE_ROUTES_FILE, main.SERVICE_LAST_GOOD_ROUTES_FILE):
            self.assertFalse(path.exists(), path)
        applied = main.update_now(preview_id=result["preview_id"])
        self.assertEqual(applied["apply"]["added"], 1)
        self.assertEqual(self.collect.call_count, 1)
        self.assertEqual(self.live, {self.base, "8.8.8.8/32"})
        self.assertTrue(main.SERVICE_CACHE_FILE.exists())
        self.assertIn("example.org", main.read_service_dns_cache()["domains"])
        self.assertTrue(json.loads(main.LAST_GOOD_SNAPSHOT_FILE.read_text())["origins"])
        with self.assertRaises(main.RoutePolicyReviewRequired):
            main.update_now(preview_id=result["preview_id"])
        again = main.build_service_apply_preview()
        self.assertEqual(again["dns"]["retained"], 1)
        self.assertEqual(again["diff_vs_current_advertised"]["add_first_50"], ["9.9.9.9/32"])
        self.assertNotIn("9.9.9.9", main.SERVICE_DNS_CACHE_FILE.read_text())

    def test_coverage_review_is_exact_single_use_and_never_waives_ceiling(self):
        proposed = {"8.0.0.0/8": []}
        self.stub("collect_publication_plan", return_value=(proposed, {}, list(proposed)))
        self.enterContext(patch.object(main, "MAX_DELTA_PERCENT", 35))
        backup = self.stub("create_system_backup", return_value={})
        preview = main.build_service_apply_preview()
        self.assertIn("coverage_added", preview["change"]["reasons"])
        self.assertEqual(preview["change"]["coverage_added_addresses"], 2**24)
        with self.assertRaises(main.RoutePolicyReviewRequired):
            main.update_now(preview_id=preview["preview_id"])
        preview = main.build_service_apply_preview()
        with self.assertRaises(main.RoutePolicyReviewRequired):
            main.apply_reviewed_routes(preview["preview_id"], "f" * 64)
        with patch.object(main, "MAX_PREFIXES", 0):
            preview = main.build_service_apply_preview()
            self.assertTrue(preview["blocked_reason"])
            with self.assertRaises(main.RoutePolicyReviewRequired):
                main.apply_reviewed_routes(preview["preview_id"], preview["change"]["candidate_sha256"])
        self.add.assert_not_called()
        self.delete.assert_not_called()
        preview = main.build_service_apply_preview()
        digest = preview["change"]["candidate_sha256"]
        main.apply_reviewed_routes(preview["preview_id"], digest)
        self.assertEqual(self.live, set(proposed))
        backup.assert_called_once()
        with self.assertRaises(main.RoutePolicyReviewRequired):
            main.apply_reviewed_routes(preview["preview_id"], digest)

    def test_source_preview_is_bound_to_toggle_and_never_persists_until_confirmed(self):
        config = main.read_sources_config.return_value
        main.read_sources_config.side_effect = lambda: main.read_json(main.SOURCES_FILE, config)
        main.write_json_atomic(main.SOURCES_FILE, config)
        self.stub("backup_sources_file", return_value=None)
        preview = main.build_service_apply_preview(("base", False))
        self.assertTrue(main.read_sources_config()[0]["enabled"])
        self.assertEqual(preview["diff_vs_current_advertised"]["delete_count"], 1)
        with self.assertRaises(main.RoutePolicyReviewRequired):
            main.apply_reviewed_routes(preview["preview_id"], None)
        preview = main.build_service_apply_preview(("base", False))
        result, code = main.set_source_enabled_and_update("base", False, preview["preview_id"])
        self.assertEqual(code, 200, result)
        self.assertFalse(main.read_sources_config()[0]["enabled"])
        self.assertNotIn(self.base, self.live)
        self.assertEqual(self.collect.call_count, 2)

    def test_downloads_only_commit_after_success_and_skip_newer_data(self):
        plan = main.RoutePreview({}, "baseline", main.RouteOrigins())
        url = "https://example.org/list"
        plan.downloads[url] = (b"payload", {"fetched_at": "2026-01-02T00:00:00+00:00"})
        write = self.stub("write_remote_fetch_cache")
        with patch.object(main, "read_json", return_value={"fetched_at": "2026-01-03T00:00:00+00:00"}):
            main.commit_preview_caches(plan)
        write.assert_not_called()
        with patch.object(main, "read_json", return_value={}):
            main.commit_preview_caches(plan)
        write.assert_called_once_with(url, *plan.downloads[url])

    def test_individual_preview_does_not_seed_the_following_collection(self):
        main.resolve_service_by_id("test")
        self.assertFalse(main.SERVICE_DNS_CACHE_FILE.exists())
        result = main.build_service_apply_preview()
        self.assertEqual(result["diff_vs_current_advertised"]["add_first_50"], ["9.9.9.9/32"])

    def test_changed_settings_base_or_rib_expired_and_superseded_never_publish(self):
        for reason in ("settings", "base", "expired", "superseded", "rib"):
            with self.subTest(reason=reason):
                result = main.build_service_apply_preview()
                if reason == "settings":
                    main.write_json_atomic(main.SERVICE_STATE_FILE, {"services": {}})
                elif reason == "base":
                    main.write_last_good_snapshot(["1.1.1.0/25"], {})
                elif reason == "expired":
                    main.prepared_preview.deadline = 0
                elif reason == "superseded":
                    main.build_service_apply_preview()
                else:
                    self.live.add("4.4.4.4/32")
                with self.assertRaises(main.RoutePolicyReviewRequired):
                    main.update_now(preview_id=result["preview_id"])
                self.add.assert_not_called()
                self.delete.assert_not_called()
                self.assertFalse(main.SERVICE_CACHE_FILE.exists())

    def test_coverage_is_not_a_literal_cidr_difference(self):
        exact = [f"11.{i // 256}.{i % 256}.0/24" for i in range(641)]
        covered = [f"12.{i // 256}.{i % 256}.0/24" for i in range(295)]
        main.write_prefixes_file(main.ADVERTISED_FILE, exact + ["12.0.0.0/8"])
        self.assertEqual(main.source_coverage(exact + covered),
                         {"exact": 641, "covered": 295, "partial": 0, "outside": 0})
        index = main.coverage_index(["8.8.8.0/25", "8.8.8.128/25"])
        for prefix, status in [("8.8.8.0/24", "covered"), ("8.8.8.0/23", "partial"), ("9.9.9.9/32", "outside")]:
            self.assertEqual(main.network_coverage(ipaddress.ip_network(prefix), index), status)

    def test_exclusions_and_community_are_included_in_the_same_plan(self):
        main.write_json_atomic(main.ROUTE_EXCLUSIONS_FILE, {"version": 1, "active": ["8.8.8.8/32"]})
        self.stub("build_community_route_plan", return_value={
            "profiles": [], "prefixes": [self.base, "8.8.8.8/32"],
            "route_communities": {self.base: ["64500:1:1"], "8.8.8.8/32": []},
        })
        plan = main.build_service_apply_preview()
        self.assertEqual(plan["diff_vs_current_advertised"]["attribute_count"], 1)
        self.assertEqual(plan["diff_vs_current_advertised"]["add_count"], 0)
        applied = main.update_now(preview_id=plan["preview_id"])
        self.assertEqual(applied["apply"]["attribute_reannounced"], 1)
        self.assertEqual(self.live, {self.base})

    def test_paused_or_incomplete_cannot_be_applied(self):
        result = main.build_service_apply_preview()
        with patch.object(main, "publication_is_paused", return_value=True):
            with self.assertRaises(main.PublicationPaused):
                main.update_now(preview_id=result["preview_id"])
        self.collect.side_effect = lambda _: (set(), {"error": "failed"})
        with self.assertRaises(RuntimeError):
            main.build_service_apply_preview()
        self.add.assert_not_called()
        self.delete.assert_not_called()


class DiscoveryTests(IsolatedRoutes):
    def setUp(self):
        super().setUp()
        self.stub("read_service_catalog", return_value=[])
        self.fetch = self.stub("fetch_v2fly_service_candidate_entries")
        self.entries = [{"code": c, "source_url": "https://example.org/" + c}
                        for c in ("category-ai-cn", "category-ai-!cn")]
        self.fetch.return_value = (self.entries, {"ok": True})

    def test_independent_schedule_and_non_destructive_failure(self):
        initial = main.refresh_service_candidates_if_due()
        self.assertEqual(len({item["id"] for item in initial["candidates"]}), 2)
        self.assertEqual(main.candidate_summary(initial)["new_count"], 0)
        self.assertIsNone(main.refresh_service_candidates_if_due())
        self.fetch.return_value = ([], {"ok": False})
        failed = main.refresh_service_candidates("manual")
        self.assertFalse(failed["ok"])
        self.assertEqual(failed["last_refresh"], initial["last_refresh"])
        self.assertEqual(failed["candidates"], initial["candidates"])
        self.assertAlmostEqual(main.candidate_next_check(failed), main.parse_iso_ts(failed["last_attempt"]) + 900)
        self.fetch.return_value = (self.entries + [{"code": "new", "source_url": "https://example.org/new"}], {"ok": True})
        updated = main.refresh_service_candidates("manual")
        self.assertEqual(main.candidate_summary(updated)["new_count"], 1)
        self.assertFalse(main.SERVICE_STATE_FILE.exists())
        self.assertFalse(main.SERVICE_USER_CATALOG_FILE.exists())

    def test_off_and_empty_never_trigger_remote_request_on_read(self):
        main.write_service_candidates_cache({"auto": False, "candidates": []})
        self.assertIsNone(main.refresh_service_candidates_if_due())
        self.assertFalse(main.service_candidates_response()["auto"])
        self.fetch.assert_not_called()

    def test_legacy_negated_id_does_not_replace_positive_entry(self):
        main.write_service_candidates_cache({"candidates": [
            {"id": "category-ai-cn", "source_kind": "geosite", "source_code": item["code"]}
            for item in self.entries
        ]})
        ids = [row["id"] for row in main.service_candidates_response()["candidates"]]
        self.assertEqual(ids, ["category-ai-cn", "category-ai-not-cn"])
