import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

from app.maintenance import LAN_HISTORY, MaintenanceBusy, read_state, recovery_history, write_state

if os.name == "posix":
    import fcntl
    from app import recovery_monitor as monitor


@unittest.skipUnless(os.name == "posix", "Linux host updater")
class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.project = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.directory = self.project / "runtime" / "operations"
        self.directory.mkdir(parents=True)
        for name in ("runner.lock", "writes.lock"):
            (self.directory / name).touch()
        (self.project / "VERSION").write_text("1.0")
        self.state = {"request_id": "a" * 32, "version": "1.1", "previous_version": "1.0",
                      "status": "running", "stage": "backup", "mutated": False,
                      "controller_holds_locks": True, "backup_container": "cid|time"}
        self.enterContext(patch.object(monitor.lan, "address_ready", return_value=True))
        self.images = self.enterContext(patch.object(monitor, "verify_images"))
        self.group = self.enterContext(patch.object(monitor.lan, "check_group", return_value=("ready", [])))

    def check(self):
        return monitor.check(self.project, "192.0.2.10", False, "test")

    def test_idle_repairs_recheck_gate_before_writing(self):
        self.check()
        change = self.group.call_args.kwargs["change"]
        with patch.object(monitor.lan, "docker") as docker:
            write_state(self.directory, self.state)
            with self.assertRaises(MaintenanceBusy):
                change("start", "cid")
            docker.assert_not_called()

    def test_active_update_or_write_is_never_recovered(self):
        write_state(self.directory, self.state)
        for name in ("runner.lock", "writes.lock"):
            with (self.directory / name).open("rb") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                with self.assertRaises(BlockingIOError):
                    self.check()
        self.images.assert_not_called()
        self.group.assert_not_called()

    def test_snapshot_recovery_waits_for_readiness_and_preserves_pause(self):
        write_state(self.directory, self.state)
        self.group.side_effect = [("health", ["backup_start"]), ("paused", [])]
        self.assertEqual(self.check(), ("health", ["backup_start"]))
        self.assertEqual(self.group.call_args.kwargs["backup"], "cid|time")
        self.assertEqual(read_state(self.directory)["status"], "running")
        self.assertEqual(self.check(), ("paused", ["verified"]))
        result = read_state(self.directory)
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["failure"]["code"], "update_interrupted")
        self.assertNotIn("backup_container", result)
        self.assertEqual(self.images.call_count, 3)

    def test_preflight_has_no_permission_to_start_manually_stopped_backend(self):
        write_state(self.directory, {**self.state, "stage": "preflight"})
        self.check()
        self.assertEqual(self.group.call_args.kwargs["backup"], "")

    def test_unverified_images_do_not_unlock_or_mutate(self):
        write_state(self.directory, self.state)
        self.images.side_effect = RuntimeError("mismatch")
        self.assertEqual(self.check(), ("images", []))
        self.group.assert_not_called()
        self.assertEqual(read_state(self.directory)["status"], "running")

    def test_unavailable_runtime_does_not_leave_spinner_forever(self):
        write_state(self.directory, {**self.state, "recovery_since": 1})
        self.group.return_value = ("routes", [])
        self.assertEqual(self.check(), ("manual", []))
        self.assertEqual(read_state(self.directory)["status"], "recovery_required")

    def test_image_changes_during_probe_require_operator(self):
        write_state(self.directory, self.state)
        self.images.side_effect = [None, RuntimeError("changed")]
        self.assertEqual(self.check(), ("manual", []))
        self.assertEqual(read_state(self.directory)["status"], "recovery_required")

    def test_activation_or_bad_metadata_fails_closed(self):
        for changed in ({"mutated": True}, {"stage": "activating"}, {"previous_version": "0.9"},
                        {"request_id": None}, {"stage": "rollback"}):
            write_state(self.directory, {**self.state, **changed})
            self.assertEqual(self.check(), ("manual", []))
            self.assertEqual(read_state(self.directory)["status"], "recovery_required")
        self.group.assert_not_called()

    def test_legacy_or_corrupt_state_requires_operator(self):
        write_state(self.directory, {**self.state, "controller_holds_locks": False})
        self.assertEqual(self.check(), ("manual", []))
        (self.directory / "operation.json").write_text("{")
        self.assertEqual(self.check(), ("manual", []))
        self.group.assert_not_called()

    def test_history_is_bounded_deduplicated_and_never_relays_raw_messages(self):
        self.assertEqual(recovery_history(None), [])
        path = self.directory / LAN_HISTORY
        path.write_text("{")
        self.assertEqual(recovery_history(self.directory), [])
        with redirect_stdout(StringIO()):
            for _ in range(12):
                monitor.record(self.directory, "address", [])
                monitor.record(self.directory, "ready", ["network", "network"])
                monitor.record(self.directory, "ready", [])
        rows = recovery_history(self.directory)
        self.assertEqual(len(rows), 20)
        self.assertEqual(rows[-1]["actions"], ["network"])
        path.write_text(json.dumps({"events": [
            dict(rows[-1], code="untrusted"), dict(rows[-1], private="untrusted", actions=["untrusted"])
        ]}))
        self.assertNotIn("untrusted", json.dumps(recovery_history(self.directory)))
