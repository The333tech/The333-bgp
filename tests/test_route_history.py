import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

os.environ.setdefault("WEB_PASSWORD", "unit-test-password")
import app.main as main


class RouteHistoryTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for key in ("SOURCES_FILE", "SERVICE_STATE_FILE", "SERVICE_USER_CATALOG_FILE",
                    "SERVICE_REMOVED_CATALOG_FILE", "COMMUNITY_PROFILES_FILE",
                    "PUBLICATION_CONTROL_FILE", "ROUTE_EXCLUSIONS_FILE", "UPDATE_HISTORY_FILE"):
            self.enterContext(patch.object(main, key, root / key))
        self.apply = self.enterContext(patch.object(main, "_update_now_locked", return_value={
            "ok": True, "meta": {"safety": {"route_change": {"coverage_added_addresses": 7,
                                                            "coverage_removed_addresses": 1}}}}))

    def test_failed_attempt_does_not_consume_changes_or_leak_data(self):
        main.update_now()
        main.write_json_atomic(main.SOURCES_FILE, [{"url": "https://example.com/private-token"}])
        main.write_json_atomic(main.SERVICE_STATE_FILE, {"services": {"example": {"enabled": False}}})
        main.write_json_atomic(main.PUBLICATION_CONTROL_FILE, {"mode": "publishing", "updated_at": main.now_iso()})
        self.apply.side_effect = RuntimeError("private-token")
        with self.assertRaises(RuntimeError):
            main.update_now()
        main.append_update_history({"ok": True}, "apply_last_good")
        self.apply.side_effect = None
        token = main.ROUTE_JOB_ID.set("0123456789abcdef")
        try:
            main.update_now()
        finally:
            main.ROUTE_JOB_ID.reset(token)
        main.update_now()
        first, failure, restored, success, same = main.read_update_history()
        self.assertFalse(failure["ok"])
        self.assertNotIn("settings_revision", restored)
        for row in (failure, success):
            self.assertEqual(row["settings_changed"], ["modules", "publication", "sources"])
            self.assertEqual(row["compared_to"], first["operation_id"])
        self.assertEqual(success["operation_id"], "0123456789abcdef")
        self.assertEqual(success["coverage_added_addresses"], 7)
        self.assertEqual(same["settings_changed"], [])
        self.assertNotIn("private-token", main.UPDATE_HISTORY_FILE.read_text(encoding="utf-8"))

    def test_unreadable_history_does_not_expose_raw_data_or_block_later_rows(self):
        main.UPDATE_HISTORY_FILE.write_text('broken private-token\nnull\n{"ok":true}\n', encoding="utf-8")
        rows = main.read_update_history()
        self.assertEqual([r["ok"] for r in rows], [False, False, True])
        self.assertNotIn("private-token", str(rows))

    def test_concurrent_edit_not_attributed_to_in_progress_apply(self):
        main.update_now()
        def edit(*args):
            main.write_json_atomic(main.SOURCES_FILE, [{"enabled": True}])
            return {"ok": True}
        self.apply.side_effect = edit
        main.update_now()
        self.assertNotIn("sources", main.read_update_history()[-1]["settings_revision"])
