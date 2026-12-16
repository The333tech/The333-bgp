import asyncio
import os
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from app.route_schedule import RouteSchedule

os.environ.setdefault("WEB_PASSWORD", "unit-test-password")
import app.main as main


def stamp(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat()


class RouteScheduleTests(unittest.TestCase):
    def setUp(self):
        self.wall = self.enterContext(patch("app.route_schedule.time.time", return_value=10000))
        self.clock = self.enterContext(patch("app.route_schedule.time.monotonic", return_value=1000))
        self.scheduler = RouteSchedule()

    def check(self, last=8000, minutes=60):
        return self.scheduler.status({"interval_minutes": minutes}, stamp(last) if last else None)

    def test_restart_and_manual_collection(self):
        self.assertEqual(self.check()["next_run_at"], stamp(11600))
        self.scheduler = RouteSchedule()
        self.assertEqual(self.check()["next_run_at"], stamp(11600))
        self.assertEqual(self.check(minutes=30)["schedule_state"], "due")
        self.assertEqual(self.check(last=9900)["next_run_at"], stamp(13500))

    def test_no_snapshot_future_timestamp_and_clock_correction(self):
        self.assertEqual(self.check(None)["next_run_at"], stamp(13600))
        self.wall.return_value = 12000
        self.assertEqual(self.check(None)["next_run_at"], stamp(13600))
        self.assertEqual(self.check(90000)["next_run_at"], stamp(15600))
        self.wall.return_value = 9000
        self.assertEqual(self.check(90000)["next_run_at"], stamp(12600))

    def test_catch_up_waits_and_success_advances_deadline(self):
        for key in ("disabled", "paused", "maintenance", "exclusions"):
            with patch.object(main, "publication_is_paused", return_value=key == "paused"), \
                    patch.object(main, "read_state", return_value={"status": "running" if key == "maintenance" else ""}), \
                    patch.object(main, "product_update_job_pending", return_value=False), \
                    patch.object(main, "read_route_exclusions_state", return_value={"pending": {}}):
                status = main.route_schedule_status({"enabled": key != "disabled"})
                self.assertEqual(status, {"schedule_state": key, "next_run_at": None})
        self.assertEqual(self.check(100)["schedule_state"], "due")
        self.scheduler.begin()
        self.assertEqual(self.check(100)["schedule_state"], "running")
        self.scheduler.finish(3600)
        self.assertEqual(self.check(10000)["next_run_at"], stamp(13600))

    def test_bounded_retries_and_reset_after_new_snapshot(self):
        for delay in (60, 300, 3600, 3600):
            self.assertEqual(self.check(100)["schedule_state"], "due")
            self.scheduler.finish(3600, failed=True)
            self.assertEqual(self.check(100)["next_run_at"], stamp(10000 + delay))
            self.clock.return_value += delay
        self.assertEqual(self.check(9999)["schedule_state"], "scheduled")


class SchedulerIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_one_catch_up_after_restore_then_wait_for_new_deadline(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        snapshot = root / "snapshot.json"
        snapshot.write_text('{"updated_at":"2020-01-01T00:00:00Z","prefixes":["1.1.1.1/32"]}', encoding="utf-8")
        for key, value in {
            "LAST_GOOD_SNAPSHOT_FILE": snapshot, "MAINTENANCE_DIR": None,
            "ROUTE_EXCLUSIONS_FILE": root / "policy.json", "ROUTE_SCHEDULE": RouteSchedule(),
            "PUBLICATION_CONTROL_FILE": root / "publication.json",
        }.items():
            self.enterContext(patch.object(main, key, value))
        events = []
        async def restore():
            events.append("restore")
        def apply(*args):
            events.append("collect")
            main.write_json_atomic(snapshot, {"updated_at": main.now_iso(), "prefixes": ["1.1.1.1/32"]})
            return {"ok": True}
        self.enterContext(patch.object(main, "startup_update_once", restore))
        self.enterContext(patch.object(main, "update_now", apply))
        self.enterContext(patch.object(main, "product_update_job_pending", return_value=False))
        self.enterContext(patch.object(main, "gobgp_ready", return_value=True))
        self.enterContext(patch.object(main, "read_runtime_settings", return_value={
            "route_auto_update": {"enabled": True, "interval_minutes": 60}}))
        for name in ("refresh_service_candidates_if_due", "refresh_auto_service_sources", "save_status"):
            self.enterContext(patch.object(main, name))
        with patch.object(main.asyncio, "sleep", side_effect=[None, None, asyncio.CancelledError]):
            with self.assertRaises(asyncio.CancelledError):
                await main.restore_then_schedule()
        self.assertEqual(events, ["restore", "collect"])
