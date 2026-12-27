import os
import subprocess
import unittest
from unittest.mock import patch

os.environ.setdefault("WEB_PASSWORD", "unit-test-password")
import app.main as main


class RibEvidenceTests(unittest.TestCase):
    def setUp(self):
        for name, result in (
            ("publication_status", {"mode": "publishing", "confirmed": True}),
            ("gobgp_ready", True), ("read_lines", ["1.1.1.0/24", "8.8.8.0/24"]),
            ("read_json", {"ok": True}), ("read_route_attributes", {"1.1.1.0/24": ["64500:1:2"], "8.8.8.0/24": []}),
            ("publication_fingerprint", "stable"),
        ):
            self.enterContext(patch.object(main, name, return_value=result))
        self.enterContext(patch.object(main, "MIN_PREFIXES_TO_APPLY", 1))
        self.cmd = self.enterContext(patch.object(main, "run_cmd"))
        self.one = f"*> 1.1.1.0/24 {main.BGP_NEXTHOP} 00:01:00 [{{Communities: {main.BGP_COMMUNITY}}} {{LargeCommunity: [ 64500:1:2]}}]"
        self.two = f"*> 8.8.8.0/24 {main.BGP_NEXTHOP} 00:01:00 [{{Communities: {main.BGP_COMMUNITY}}}]"

    def check(self, *rows):
        self.cmd.reset_mock()
        self.cmd.return_value = subprocess.CompletedProcess([], 0, "\n".join(rows), "")
        result = main.collect_readiness_snapshot()[0]
        self.cmd.assert_called_once()
        return result

    def test_equal_counts_different_routes_and_community(self):
        self.assertTrue(self.check(self.two, self.one)["ready"])
        result = self.check(self.one, self.two.replace("8.8.8", "9.9.9"))
        self.assertFalse(result["ready"])
        self.assertEqual(result["rib_comparison"]["missing"], ["8.8.8.0/24"])
        self.assertEqual(result["rib_comparison"]["extra"], ["9.9.9.0/24"])
        result = self.check(self.one.replace("64500:1:2", "64500:1:3"), self.two)
        self.assertFalse(result["ready"])
        self.assertEqual(result["rib_comparison"]["changed"], ["1.1.1.0/24"])

    def test_no_false_match_during_write_or_pause(self):
        with patch.object(main, "publication_fingerprint", side_effect=["before", "after"]):
            result = self.check(self.one, self.two)
            self.assertFalse(result["ready"])
            self.assertIsNone(result["rib_comparison"])
        with patch.object(main, "publication_status", return_value={"mode": "paused", "confirmed": True}):
            self.assertIsNone(self.check(self.one)["rib_comparison"])

    def test_last_attempt_is_not_proof_of_broken_routes(self):
        with patch.object(main, "read_json", return_value={"ok": False}):
            result = self.check(self.one, self.two)
            self.assertFalse(result["ready"])
            self.assertTrue(result["rib_comparison"]["matches"])
            self.assertFalse(result["status_ok"])
