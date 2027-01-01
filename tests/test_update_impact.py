import os
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

from app import update_impact as impact

ROOT = Path(__file__).resolve().parents[1]
UNIT_PATH = Path("/etc/systemd/system") / impact.UNIT


class ImpactTests(unittest.TestCase):
    def test_exact_systemd_state_only(self):
        template = (ROOT / "deploy/systemd" / (impact.UNIT + ".in")).read_text(encoding="utf-8")
        current = template.replace("@PROJECT_DIR@", str(ROOT)).replace("@PROJECT_GID@", "1050")
        previous = current.replace("PartOf=docker.service\n", "")
        self.assertNotEqual(current, previous)
        for part, enabled, reload, extra, text, expected in (
            ("other.service docker.service", "enabled", "no", "", current, "ready"),
            ("", "enabled", "no", "", previous, "refresh"),
            ("docker.service", "enabled", "yes", "", current, "refresh"),
            ("docker.service", "disabled", "no", "", current, "disabled"),
            ("", "enabled", "no", "override.conf", previous, "custom"),
            ("", "enabled", "no", "", previous + "#custom\n", "custom"),
            ("", "masked", "no", "", current, "custom"),
        ):
            status = (f"PartOf={part}\nUnitFileState={enabled}\nNeedDaemonReload={reload}\n"
                      f"FragmentPath={UNIT_PATH}\nDropInPaths={extra}")
            with (self.subTest(expected=expected), patch.object(impact, "query", return_value=status),
                  patch.dict(os.environ, {"PGID": "1050"}), patch.object(Path, "is_symlink", return_value=False),
                  patch.object(Path, "read_text", side_effect=[template, text])):
                self.assertEqual(impact.service_state(ROOT), expected)

    def test_compose_mismatch_survives_even_when_revision_matches(self):
        with (patch.dict(os.environ, {"GOBGP_CORE_IMAGE_VERSION": "4.9.0-r5"}),
              patch.object(impact, "query", side_effect=["5.1.4", "v5.8.1", ""])):
            self.assertEqual(impact.inspect_host(ROOT), {
                "compose_created": "5.1.4", "compose_installed": "5.8.1",
                "service": "unknown", "core_version": "4.9.0-r5", "standard_path": False,
            })

    def test_unknown_does_not_expose_raw_values(self):
        with (patch.dict(os.environ, {"GOBGP_CORE_IMAGE_VERSION": "private-value"}),
              patch.object(impact, "query", return_value="private-value")):
            data = impact.inspect_host(ROOT)
            self.assertNotIn("private", str(data))
            self.assertEqual(data["service"], "unknown")
            self.assertIsNone(data["compose_created"])
            self.assertIsNone(data["compose_installed"])
            self.assertIsNone(data["core_version"])

    def test_query_is_bounded_and_does_not_pass_credentials(self):
        with (patch.dict(os.environ, {"HOST_UPDATER_TOKEN": "fixture"}),
              patch.object(subprocess, "run", side_effect=subprocess.TimeoutExpired("docker", 2)) as command):
            self.assertEqual(impact.query("docker", "compose", "version"), "")
            self.assertNotIn("HOST_UPDATER_TOKEN", command.call_args.kwargs["env"])
            self.assertEqual(command.call_args.kwargs["timeout"], 2)
