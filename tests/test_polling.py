import asyncio
import io
import json
import os
import subprocess
import threading
import unittest
import zipfile
from types import SimpleNamespace
from unittest.mock import patch, mock_open

os.environ.setdefault("WEB_PASSWORD", "unit-test-password")
import app.main as main


class PollingTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.object(main, "read_lines", return_value=["1.1.1.1/32"]))
        self.enterContext(patch.object(main, "MIN_PREFIXES_TO_APPLY", 1))
        self.enterContext(patch.object(main, "read_json", return_value={"ok": True}))
        self.enterContext(patch.object(main, "read_runtime_settings", return_value=main.normalize_runtime_settings({})))
        self.enterContext(patch.object(main, "publication_is_paused", return_value=False))
        self.publication = self.enterContext(patch.object(main, "publication_status",
            return_value={"mode": "publishing", "confirmed": False, "peer_admin_state": "up"}))
        self.enterContext(patch.object(main, "gobgp_session_summary", return_value={}))
        self.enterContext(patch.object(main, "list_jobs", return_value=[]))
        self.enterContext(patch.object(main, "read_update_history", return_value=[]))
        self.command = self.enterContext(patch.object(main, "run_cmd",
            return_value=subprocess.CompletedProcess([], 0, "ok", "")))
        self.rib = self.enterContext(patch.object(main, "gobgp_rib_count", return_value=1))

    async def test_zip_and_api_use_same_decision_and_one_rib_read_per_snapshot(self):
        for mode, confirmed, count, expected in [
            ("publishing", False, 1, True), ("publishing", False, 0, False),
            ("paused", False, 1, False), ("paused", True, 0, True),
        ]:
            with self.subTest(mode=mode, confirmed=confirmed, count=count):
                self.publication.return_value.update(mode=mode, confirmed=confirmed)
                self.rib.return_value = count
                api = await main.ready()
                self.assertEqual(api.status_code, 200 if expected else 503)
                self.rib.reset_mock()
                response = main.api_diagnostics_bundle()
                content = b"".join([part async for part in response.body_iterator])
                with zipfile.ZipFile(io.BytesIO(content)) as archive:
                    check = json.loads(archive.read("ready.json"))
                    self.assertEqual(check.pop("gobgp_rib_count"), count)
                    self.assertEqual(check, json.loads(archive.read("diagnostics.json"))["readiness"])
                    self.assertEqual(check["ready"], expected)
                    self.assertEqual(check["errors"], json.loads(api.body)["errors"])
                self.rib.assert_called_once()

    async def test_unconfigured_and_timeout(self):
        with patch.object(main, "read_lines", return_value=[]), patch.object(
            main, "read_json", return_value={"mode": "startup_unconfigured"}
        ):
            self.rib.return_value = 0
            check = main.build_diagnostics_payload()["readiness"]
            self.assertTrue(check["unconfigured"] and check["ready"])
        self.command.side_effect = subprocess.TimeoutExpired("gobgp", 5)
        check = main.build_diagnostics_payload()["readiness"]
        self.assertFalse(check["ready"])
        self.assertIsNone(check["rib_count"])

    async def test_slow_rib_is_shared_without_blocking_or_caching(self):
        started, release = threading.Event(), threading.Event()

        def slow(**_):
            started.set()
            if not release.wait(3):
                raise TimeoutError
            return 1

        self.rib.side_effect = slow
        first = asyncio.create_task(main.ready())
        self.assertTrue(await asyncio.to_thread(started.wait, 1))
        request = SimpleNamespace(headers={"x-the333-diagnostics": "compact"})
        tabs = [asyncio.create_task(main.api_diagnostics(request)) for _ in range(2)]
        try:
            await asyncio.sleep(0.03)
            jobs = await asyncio.wait_for(asyncio.to_thread(main.api_jobs), timeout=1)
            self.assertEqual(json.loads(jobs.body)["jobs"], [])
            self.assertFalse(first.done())
            first.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await first
        finally:
            release.set()
        a, b = await asyncio.gather(*tabs)
        self.assertEqual(a.body, b.body)
        self.assertTrue(json.loads(a.body)["readiness"]["ready"])
        self.rib.assert_called_once()
        self.command.assert_called_once()
        await main.ready()
        self.assertEqual(self.rib.call_count, 2)

    def test_reserved_space_does_not_hide_disk_pressure(self):
        unit = 1024**3
        usage = SimpleNamespace(used=853*unit, free=94*unit, total=1000*unit)
        with patch("shutil.disk_usage", return_value=usage), patch("builtins.open", mock_open(read_data="")), \
                patch.object(main, "read_host_runtime_status", return_value={}):
            disk = main.read_server_resources()["disk"]
            self.assertEqual((disk["used_percent"], disk["pressure"]), (90.1, "warning"))
            self.assertEqual(disk["reserved_bytes"], 53*unit)
            usage.free += 53*unit
            self.assertEqual(main.read_server_resources()["disk"]["pressure"], "normal")
