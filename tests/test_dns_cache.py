import os
import socket
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

os.environ.setdefault("WEB_PASSWORD", "unit-test-password")

import app.main as main


class DnsCacheTests(unittest.TestCase):
    def setUp(self):
        self.cache = {"domains": {}}
        self.epoch = 1_700_000_000

    def resolve(self, seconds, answers=None, error=None):
        now = self.epoch + seconds
        with (
            patch.object(main.time, "time", return_value=now),
            patch.object(main, "now_iso", return_value=datetime.fromtimestamp(now, timezone.utc).isoformat()),
            patch.object(main, "SERVICE_DNS_CACHE_GRACE_SECONDS", 60),
            patch.object(main, "SERVICE_DNS_RESOLVE_RETRIES", 1),
            patch.object(main.dns_resolver, "resolve_ipv4", return_value=answers or [], side_effect=error),
        ):
            networks, stat = main.dns_resolve_ipv4("example.com", self.cache)
        return {str(net) for net in networks}, stat

    def test_grace_accepts_only_sub_microsecond_clock_rounding(self):
        for lag, retained in ((0.00000024, True), (1.0, False)):
            with self.subTest(lag=lag):
                self.cache = {"domains": {}}
                self.resolve(0, ["8.8.8.8"])
                with patch.object(main.time, "time", return_value=self.epoch + 1 - lag):
                    _, stats = main.apply_service_dns_lookup(self.cache, {"9.9.9.9"}, {
                        "domain": "example.com", "resolve_status": "resolved",
                        "checked_at": datetime.fromtimestamp(self.epoch + 1, timezone.utc).isoformat(),
                        "error": None, "warning": None, "ignored": 0, "current_ips": ["9.9.9.9"],
                    })
                self.assertEqual("8.8.8.8" in stats["stale_ips"], retained)

    def test_temporary_failure_keeps_fresh_answer_without_extending_lease(self):
        self.resolve(0, ["8.8.8.8"])
        error = socket.gaierror(socket.EAI_AGAIN, "temporary failure")
        for age in (1, 30, 60):
            routes, stat = self.resolve(age, error=error)
            self.assertEqual(routes, {"8.8.8.8/32"})
            self.assertTrue(stat["cache_hit"])
            self.assertEqual(stat["resolve_status"], "temporary_failure")
            self.assertEqual(stat["stale_ips"], ["8.8.8.8"])
            original = datetime.fromtimestamp(self.epoch, timezone.utc).isoformat()
            self.assertEqual(stat["last_success_at"], original)
            self.assertEqual(stat["cache_oldest_at"], original)
            self.assertNotEqual(stat["checked_at"], original)
        self.assertEqual(self.resolve(61, error=error)[0], set())

    def test_nxdomain_has_distinct_status_and_bounded_grace(self):
        self.resolve(0, ["8.8.8.8"])
        error = socket.gaierror(socket.EAI_NONAME, "not found")
        routes, stat = self.resolve(2, error=error)
        self.assertEqual(routes, {"8.8.8.8/32"})
        self.assertEqual(stat["resolve_status"], "not_found")
        self.assertEqual(self.resolve(61, error=error)[0], set())

    @patch.object(socket, "EAI_NODATA", -505, create=True)
    def test_no_ipv4_preserves_only_bounded_grace_without_renewing_success(self):
        self.resolve(0, ["8.8.8.8"])
        error = socket.gaierror(socket.EAI_NODATA, "no address")
        routes, stat = self.resolve(30, error=error)
        self.assertEqual(routes, {"8.8.8.8/32"})
        self.assertEqual(stat["resolve_status"], "no_ipv4")
        self.assertEqual(stat["last_success_at"], datetime.fromtimestamp(self.epoch, timezone.utc).isoformat())
        self.assertEqual(self.resolve(61, error=error)[0], set())

    def test_failure_without_cache_does_not_invent_routes(self):
        routes, stat = self.resolve(0, error=socket.gaierror(socket.EAI_AGAIN, "temporary"))
        self.assertFalse(routes)
        self.assertFalse(stat["cache_hit"])

    def test_changed_answer_keeps_old_address_for_bounded_grace(self):
        self.resolve(0, ["8.8.8.8"])
        routes, stat = self.resolve(10, ["1.1.1.1"])
        self.assertEqual(routes, {"8.8.8.8/32", "1.1.1.1/32"})
        self.assertEqual(stat["last_success_at"], datetime.fromtimestamp(self.epoch + 10, timezone.utc).isoformat())
        self.assertEqual(stat["cache_oldest_at"], datetime.fromtimestamp(self.epoch, timezone.utc).isoformat())
        routes, stat = self.resolve(71, ["1.1.1.1"])
        self.assertEqual(routes, {"1.1.1.1/32"})
        self.assertIsNone(stat["cache_oldest_at"])

    def test_recovered_answer_clears_previous_stale_timestamp(self):
        self.resolve(0, ["8.8.8.8"])
        self.resolve(10, ["1.1.1.1"])
        self.resolve(50, ["8.8.8.8"])
        self.assertNotIn("stale_since", self.cache["domains"]["example.com"]["ips"]["8.8.8.8"])
        routes, _ = self.resolve(80, error=socket.gaierror(socket.EAI_AGAIN, "temporary"))
        self.assertIn("8.8.8.8/32", routes)
        self.assertEqual(self.resolve(111, error=socket.gaierror(socket.EAI_AGAIN, "temporary"))[0], set())

    def test_bad_cache_metadata_is_not_trusted(self):
        self.cache["domains"]["example.com"] = {"ips": {"8.8.8.8": {"last_seen": "invalid"}, "1.1.1.1": None}}
        routes, stat = self.resolve(0, error=socket.gaierror(socket.EAI_AGAIN, "temporary"))
        self.assertEqual(routes, set())
        self.assertIsNone(stat["last_success_at"])
        self.assertIsNone(stat["cache_oldest_at"])

    def test_legacy_cache_reports_known_time_without_renewing_it(self):
        self.resolve(0, ["8.8.8.8"])
        self.cache["domains"]["example.com"].pop("last_success_at")
        _, stat = self.resolve(20, error=socket.gaierror(socket.EAI_AGAIN, "temporary"))
        self.assertEqual(stat["last_success_at"], datetime.fromtimestamp(self.epoch, timezone.utc).isoformat())

    def test_long_outage_is_not_extended_by_first_failed_check(self):
        self.resolve(0, ["8.8.8.8"])
        self.assertEqual(self.resolve(120, error=socket.gaierror(socket.EAI_AGAIN, "temporary"))[0], set())

    def test_private_answers_not_used_as_routes(self):
        routes, stat = self.resolve(0, ["192.168.1.1", "8.8.8.8"])
        self.assertEqual(routes, {"8.8.8.8/32"})
        self.assertEqual(stat["ignored"], 1)

    def test_timeout_uses_cache_without_renewing_lease(self):
        self.resolve(0, ["8.8.8.8"])
        routes, stat = self.resolve(30, error=TimeoutError())
        self.assertEqual(routes, {"8.8.8.8/32"})
        self.assertEqual(stat["resolve_status"], "timeout")
        self.assertEqual(stat["last_success_at"], datetime.fromtimestamp(self.epoch, timezone.utc).isoformat())
        self.assertEqual(self.resolve(61, error=TimeoutError())[0], set())


if __name__ == "__main__":
    unittest.main()
