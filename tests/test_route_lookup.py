import os
import socket
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient


os.environ.setdefault("WEB_PASSWORD", "unit-test-password")

import app.main as main  # noqa: E402


class RouteLookupTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.snapshot = Path(self.temp_dir.name) / "last_good_route_snapshot.json"
        self.snapshot_patch = patch.object(main, "LAST_GOOD_SNAPSHOT_FILE", self.snapshot)
        self.snapshot_patch.start()
        self.addCleanup(self.snapshot_patch.stop)
        self.publication_patch = patch.object(main, "PUBLICATION_CONTROL_FILE", Path(self.temp_dir.name) / "publication_control.json")
        self.publication_patch.start()
        self.addCleanup(self.publication_patch.stop)
        self.rib_patch = patch.object(main, "gobgp_current_prefixes", return_value={"1.1.0.0/16", "1.1.1.0/24"})
        self.mock_rib = self.rib_patch.start()
        self.addCleanup(self.rib_patch.stop)
        self.client = TestClient(main.app)
        self.addCleanup(self.client.close)
        main.app.dependency_overrides[main.require_auth] = lambda: "test"
        self.addCleanup(main.app.dependency_overrides.pop, main.require_auth, None)

    def save_snapshot(self) -> None:
        main.write_json_atomic(self.snapshot, {
            "version": 1,
            "updated_at": "2026-09-29T00:00:00+00:00",
            "prefixes": ["1.1.0.0/16", "1.1.1.0/24", "8.8.8.0/24"],
            "route_communities": {"1.1.1.0/24": ["64500:510:1"]},
        })

    def lookup(self, query: str):
        return self.client.post("/api/routes/lookup", json={"query": query})

    def test_client_dns_rotation_exclusions_and_unknown_resolver(self):
        self.save_snapshot()
        root = self.snapshot.parent
        self.enterContext(patch.object(main, "ROUTE_EXCLUSIONS_FILE", root / "rules.json"))
        self.enterContext(patch.object(main, "SERVICE_DNS_CACHE_FILE", root / "cache.json"))
        main.write_json_atomic(main.ROUTE_EXCLUSIONS_FILE, {"version": 1, "active": ["9.9.9.9/32"]})
        now = main.now_iso()
        main.write_json_atomic(main.SERVICE_DNS_CACHE_FILE, {"domains": {
            "api.example.org": {"ips": {"8.8.8.8": {"last_seen": now, "stale_since": now}}}}})
        query = {"query": "api.example.org", "client_ips": ["1.1.1.1", "8.8.8.8", "9.9.9.9", "8.8.8.8", "::1"]}
        with patch("socket.getaddrinfo", return_value=[(2, 1, 6, "", ("1.1.1.1", 0))]):
            data = self.client.post("/api/routes/lookup", json=query).json()
        self.assertEqual(data["client_ipv6"], ["::1"])
        one, eight, nine = data["addresses"]
        self.assertTrue(one["server_answer"])
        self.assertTrue(one["from_client"])
        self.assertFalse(eight["server_answer"])
        self.assertTrue(eight["in_grace"])
        self.assertFalse(eight["matches"][0]["in_gobgp_rib"])
        self.assertEqual(nine["exclusion"], "9.9.9.9/32")
        main.ROUTE_EXCLUSIONS_FILE.write_text("{")
        with patch("socket.getaddrinfo", side_effect=socket.gaierror()):
            data = self.client.post("/api/routes/lookup", json=query).json()
            self.assertIsNone(data["addresses"][0]["server_answer"])
            self.assertFalse(data["exclusions_known"])
            query["client_ips"] = ["::1"]
            data = self.client.post("/api/routes/lookup", json=query).json()
            self.assertEqual(data["client_ipv6"], ["::1"])
            self.assertFalse(data["addresses"])
        for invalid in (["bad"], ["1.1.1.1"] * 17, "8.8.8.8", [1]):
            query["client_ips"] = invalid
            self.assertEqual(self.client.post("/api/routes/lookup", json=query).status_code, 400)

    def test_adj_out_is_scoped_to_configured_peer_and_snapshot(self):
        self.save_snapshot()
        peers = {"192.0.2.1": 1, "192.0.2.2": 1, "192.0.2.3": 2}
        self.enterContext(patch.object(main, "gobgp_peer_inventory", return_value=peers))
        cmd = self.enterContext(patch.object(main, "run_cmd"))
        def check(peer, prefix="1.1.1.0/24"):
            return self.client.post("/api/routes/peer", json={"peer": peer, "prefix": prefix})
        self.assertEqual(self.client.get("/api/routes/peers").json()["peers"], sorted(peers)[:2])
        for peer in ("192.0.2.3", "192.0.2.4", "--help"):
            self.assertGreaterEqual(check(peer).status_code, 400)
        self.assertEqual(check("192.0.2.1", "0.0.0.0/0").status_code, 409)
        cmd.assert_not_called()
        cmd.return_value = subprocess.CompletedProcess([], 0, '{"1.1.1.0/24":[{}]}', "")
        self.assertTrue(check("192.0.2.1").json()["in_adj_out"])
        self.assertIn("adj-out", cmd.call_args.args[0])
        cmd.return_value.stdout = "{}"
        self.assertFalse(check("192.0.2.2").json()["in_adj_out"])
        cmd.return_value.stdout = "not json"
        self.assertEqual(check("192.0.2.1").status_code, 503)
        with patch.object(main, "publication_is_paused", return_value=True):
            self.assertEqual(check("192.0.2.1").status_code, 409)

    def test_ip_uses_longest_match_and_snapshot_attributes(self) -> None:
        self.save_snapshot()

        response = self.lookup("1.1.1.42")
        payload = response.json()

        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(payload["kind"], "ip")
        self.assertEqual(payload["snapshot_route_count"], 3)
        self.assertEqual(payload["snapshot_updated_at"], "2026-09-29T00:00:00+00:00")
        self.assertEqual(payload["addresses"][0]["matches"], [
            {"prefix": "1.1.1.0/24", "communities": ["64500:510:1"], "in_gobgp_rib": True},
            {"prefix": "1.1.0.0/16", "communities": [], "in_gobgp_rib": True},
        ])
        self.assertTrue(payload["addresses"][0]["probe_allowed"])
        self.assertTrue(payload["rib_checked"])
        self.assertEqual(payload["publication_mode"], "publishing")
        self.assertFalse(payload["origin_available"])

    def test_no_match_is_not_reported_as_router_state(self) -> None:
        self.save_snapshot()

        payload = self.lookup("192.168.1.1").json()

        self.assertEqual(payload["addresses"][0]["matches"], [])
        self.assertEqual(payload["addresses"][0]["match_count"], 0)
        self.mock_rib.assert_not_called()

    def test_origins_are_from_same_saved_snapshot_and_only_for_routed_addresses(self) -> None:
        from app.route_origins import origin_collection, record_origin
        import ipaddress

        with origin_collection(), patch.object(main, "LAST_GOOD_FILE", self.snapshot.parent / "prefixes.txt"):
            record_origin("source", "saved", "Saved list", {ipaddress.IPv4Network("1.1.1.0/24")})
            main.write_last_good_snapshot(["1.1.1.128/25"], {})
        with patch.object(main, "collect_static_prefixes", side_effect=AssertionError("must not refetch")):
            payload = self.lookup("1.1.1.200").json()
        self.assertTrue(payload["origin_available"])
        self.assertEqual(payload["addresses"][0]["origins"], [{"kind": "source", "id": "saved", "title": "Saved list"}])
        self.assertEqual(self.lookup("1.1.1.10").json()["addresses"][0]["origins"], [])

        snapshot = main.read_json(self.snapshot, {})
        snapshot["origins"]["route_plan_sha256"] = "wrong-generation"
        main.write_json_atomic(self.snapshot, snapshot)
        payload = self.lookup("1.1.1.200").json()
        self.assertFalse(payload["origin_available"])
        self.assertEqual(payload["addresses"][0]["match_count"], 1)

    def test_unavailable_rib_never_looks_confirmed(self) -> None:
        self.save_snapshot()
        self.mock_rib.side_effect = RuntimeError("private CLI detail")

        payload = self.lookup("1.1.1.42").json()

        self.assertFalse(payload["rib_checked"])
        self.assertEqual(payload["addresses"][0]["matches"][0]["in_gobgp_rib"], None)
        self.assertNotIn("private CLI detail", payload["rib_error"])

    def test_rib_absence_is_distinct_from_snapshot_match(self) -> None:
        self.save_snapshot()
        self.mock_rib.return_value = set()

        payload = self.lookup("1.1.1.42").json()

        self.assertTrue(payload["rib_checked"])
        self.assertEqual(payload["addresses"][0]["matches"][0]["in_gobgp_rib"], False)

    def test_paused_publication_is_reported_even_when_rib_has_prefix(self) -> None:
        self.save_snapshot()
        main.write_publication_control("paused", True)

        payload = self.lookup("1.1.1.42").json()

        self.assertEqual(payload["publication_mode"], "paused")
        self.assertTrue(payload["addresses"][0]["matches"][0]["in_gobgp_rib"])

    def test_domain_resolves_ipv4_without_http_fetch(self) -> None:
        self.save_snapshot()
        fake_answers = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("1.1.1.42", 0)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 0)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("1.1.1.42", 0)),
        ]

        with patch.object(socket, "getaddrinfo", return_value=fake_answers) as resolver:
            payload = self.lookup("Example.COM").json()

        self.assertEqual(payload["normalized"], "example.com")
        self.assertEqual([item["address"] for item in payload["addresses"]], ["1.1.1.42", "8.8.8.8"])
        self.assertIsNone(payload["dns_error"])
        resolver.assert_called_once()

    def test_dns_failure_is_explicit_not_a_false_negative(self) -> None:
        self.save_snapshot()
        with patch.object(socket, "getaddrinfo", side_effect=socket.gaierror()):
            payload = self.lookup("example.com").json()

        self.assertEqual(payload["addresses"], [])
        self.assertIsNotNone(payload["dns_error"])

    def test_empty_or_large_dns_answer_is_not_silently_complete(self) -> None:
        self.save_snapshot()
        with patch.object(socket, "getaddrinfo", return_value=[]):
            empty = self.lookup("example.com").json()
        self.assertEqual(empty["addresses"], [])
        self.assertIsNotNone(empty["dns_error"])

        answers = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", (f"203.0.113.{index}", 0))
            for index in range(1, 19)
        ]
        with patch.object(socket, "getaddrinfo", return_value=answers):
            large = self.lookup("example.com").json()
        self.assertTrue(large["dns_truncated"])
        self.assertEqual(len(large["addresses"]), 16)

    def test_rejects_invalid_input_and_missing_snapshot(self) -> None:
        self.save_snapshot()
        for query in ("", "localhost", "2001:db8::1", "1.1.1.1/32", "a..example.com"):
            self.assertEqual(self.lookup(query).status_code, 400)
        self.assertEqual(self.client.post("/api/routes/lookup", json={}).status_code, 400)

        self.snapshot.unlink()
        self.assertEqual(self.lookup("1.1.1.1").status_code, 503)

    def test_corrupt_snapshot_does_not_fall_back_to_current_files(self) -> None:
        self.snapshot.write_text("{", encoding="utf-8")

        response = self.lookup("1.1.1.1")

        self.assertEqual(response.status_code, 503)

    def test_requires_authentication(self) -> None:
        main.app.dependency_overrides.pop(main.require_auth, None)

        self.assertEqual(self.lookup("1.1.1.1").status_code, 401)

    def test_session_requires_csrf_for_lookup_post(self) -> None:
        self.save_snapshot()
        main.app.dependency_overrides.pop(main.require_auth, None)
        with (
            patch.object(main, "WEB_PASSWORD", "unit-test-password"),
            patch.object(main, "WEB_PASSWORD_HASH", ""),
            patch.object(main, "SESSION_COOKIE_SECURE", False),
        ):
            login = self.client.post("/auth/login", json={"password": "unit-test-password"})
            self.assertEqual(login.status_code, 200)
            self.assertEqual(self.lookup("1.1.1.1").status_code, 403)
            response = self.client.post(
                "/api/routes/lookup",
                json={"query": "1.1.1.1"},
                headers={"X-CSRF-Token": login.json()["csrf_token"]},
            )
            self.assertEqual(response.status_code, 200)
        with main.AUTH_LOCK:
            main.AUTH_SESSIONS.clear()


if __name__ == "__main__":
    unittest.main()
