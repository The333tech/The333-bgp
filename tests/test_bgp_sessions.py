import json
import os
import subprocess
import unittest
from unittest.mock import patch

os.environ.setdefault("WEB_PASSWORD", "unit-test-password")
import app.main as main  # noqa: E402


def peer(address, session=6, admin=1):
    return {"state": {"neighbor_address": address, "session_state": session, "admin_state": admin}}


class BgpSessionTests(unittest.TestCase):
    def read_summary(self, peers):
        with patch.object(main, "run_cmd", return_value=subprocess.CompletedProcess([], 0, json.dumps(peers), "")) as command:
            result = main.gobgp_session_summary()
        self.assertEqual(command.call_args.args[0][-2:], ["-j", "neighbor"])
        return result

    def test_all_peers_counted_without_enabling_or_disabling_them(self):
        result = self.read_summary([peer("192.0.2.1"), peer("192.0.2.2", 3), peer("2001:db8::1", 1, 2), peer("192.0.2.3", 0, 0)])
        self.assertTrue(result["available"])
        self.assertEqual({key: result[key] for key in ("configured", "enabled", "established", "disabled", "unknown")},
                         {"configured": 4, "enabled": 2, "established": 1, "disabled": 1, "unknown": 1})

    def test_empty_inventory_is_known_zero_not_established(self):
        result = self.read_summary([])
        self.assertTrue(result["available"])
        self.assertEqual(result["established"], 0)

    def test_corrupt_missing_duplicate_and_unknown_enum_do_not_look_healthy(self):
        for value in ({}, [None], [peer("not-an-ip")], [peer("192.0.2.1", True)],
                      [peer("192.0.2.1", 7)], [peer("192.0.2.1"), peer("192.0.2.1")]):
            with self.subTest(value=value):
                result = self.read_summary(value)
                self.assertFalse(result["available"])
                self.assertIsNone(result["established"])

    def test_timeout_and_command_failure_remain_unknown(self):
        for failure in (subprocess.TimeoutExpired("gobgp", 5), OSError("missing CLI")):
            with patch.object(main, "run_cmd", side_effect=failure):
                self.assertFalse(main.gobgp_session_summary()["available"])
        with patch.object(main, "run_cmd", return_value=subprocess.CompletedProcess([], 1, "", "private details")):
            result = main.gobgp_session_summary()
        self.assertFalse(result["available"])
        self.assertNotIn("private details", str(result))
