import hashlib
import json
import os
import shutil
import subprocess
import tarfile
import tempfile
import textwrap
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(os.name == "posix", "install.sh upgrade-flow harness requires a POSIX shell")
class InstallerUpgradeFlowTests(unittest.TestCase):
    def setUp(self) -> None:
        if shutil.which("bash") is None:
            self.skipTest("bash is not available")

        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.project = self.root / "opt" / "the333-bgp"
        self.source = self.root / "src"
        self.log = self.root / "harness.log"
        self.project.mkdir(parents=True)
        self.source.mkdir()

        self._create_existing_install()
        self._create_release_source()

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def _write(self, path: Path, content: str, mode: int | None = None) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        if mode is not None:
            path.chmod(mode)

    def _copy_text(self, relative: str) -> None:
        self._write(self.source / relative, (ROOT / relative).read_text(encoding="utf-8"))

    def _create_existing_install(self) -> None:
        self._write(
            self.project / ".env",
            textwrap.dedent(
                """
                THE333_BIND_IP=192.168.56.10
                WEB_USER=admin
                WEB_PASSWORD_HASH=pbkdf2_sha256:old
                PRODUCT_VERSION=0.1
                PRODUCT_CHANNEL=stable
                HOST_UPDATER_TOKEN=legacy-token
                """
            ).lstrip(),
            0o600,
        )
        self._write(self.project / "VERSION", "0.1\n")
        self._write(self.project / "docker-compose.yml", "services: {}\n")
        self._write(self.project / "Dockerfile", "old root dockerfile\n")
        self._write(self.project / "entrypoint.sh", "old entrypoint\n")
        self._write(self.project / "app" / "updater.py", "old updater\n")
        self._write(self.project / "config" / "custom.json", '{"user": true}\n')
        self._write(self.project / "config" / "service_catalog.json", '[{"id": "legacy"}]\n')
        self._write(self.project / "data" / "state.json", '{"keep": true}\n')
        self._write(
            self.project / "scripts" / "the333bgp.sh",
            '#!/usr/bin/env bash\nprintf "old-control %s\\n" "$*" >> "${THE333_HARNESS_LOG:?}"\n',
            0o755,
        )

    def _create_release_source(self) -> None:
        version = (ROOT / "VERSION").read_text(encoding="utf-8")
        self._write(self.source / "VERSION", version)
        for relative in (
            "docker-compose.yml",
            "docker-compose.portal.yml",
            "docker-compose.tls.yml",
            "requirements.in",
            "requirements.txt",
            "CHANGELOG.md",
            "LICENSE",
            "SECURITY.md",
            "update-manifest.json",
            "update-manifest.example.json",
            ".env.example",
            ".dockerignore",
            ".gitignore",
            "install.sh",
            "scripts/update-storage.py",
        ):
            self._copy_text(relative)

        self._write(self.source / "app" / "main.py", "# release backend\n")
        self._write(self.source / "portal" / "package.json", '{"name": "portal"}\n')
        self._write(self.source / "docs" / "INSTALL.md", "# install\n")
        self._write(self.source / "deploy" / "systemd" / "the333-bgp-updater.service.in", "[Service]\n")
        self._write(self.source / "docker" / "gobgp-entrypoint.sh", "#!/usr/bin/env bash\n", 0o755)
        self._write(self.source / "docker" / "backend-entrypoint.sh", "#!/usr/bin/env bash\n", 0o755)
        self._write(self.source / "extras" / "docker-awg" / "README.md", "# docker-awg\n")
        self._write(self.source / "extras" / "docker-awg" / "entrypoint.sh", "#!/usr/bin/env bash\n", 0o755)
        self._write(self.source / "scripts" / "host-updater.py", "#!/usr/bin/env python3\n", 0o755)
        self._write(
            self.source / "scripts" / "the333bgp.sh",
            '#!/usr/bin/env bash\nprintf "new-control %s\\n" "$*" >> "${THE333_HARNESS_LOG:?}"\n',
            0o755,
        )
        self._write(self.source / "config" / "default_sources.json", "[]\n")
        self._write(self.source / "config" / "service_catalog.builtin.json", "[]\n")

    def _patched_installer(self) -> Path:
        installer = (ROOT / "install.sh").read_text(encoding="utf-8")
        installer = installer.replace(
            '\nmain "$@"\n',
            '\nif [[ "${THE333_INSTALL_TEST_HARNESS:-false}" != "true" ]]; then\n  main "$@"\nfi\n',
        )
        patched = self.root / "install-patched.sh"
        self._write(patched, installer, 0o755)
        return patched

    def _patched_update_controller(self) -> Path:
        controller = (ROOT / "scripts" / "the333bgp.sh").read_text(encoding="utf-8")
        controller = controller.replace(
            '\nmain "$@"\n',
            '\nif [[ "${THE333_UPDATE_TEST_HARNESS:-false}" != "true" ]]; then\n  main "$@"\nfi\n',
        )
        patched = self.root / "the333bgp-patched.sh"
        self._write(patched, controller, 0o755)
        return patched

    def _environment_with_failing_curl(self) -> dict[str, str]:
        bin_dir = self.root / "bin"
        self._write(
            bin_dir / "curl",
            '#!/usr/bin/env sh\necho "simulated curl failure" >&2\nexit 77\n',
            0o755,
        )
        environment = os.environ.copy()
        environment["PATH"] = f"{bin_dir}{os.pathsep}{environment.get('PATH', '')}"
        return environment

    def _environment_with_recording_curl(self) -> tuple[dict[str, str], Path]:
        bin_dir = self.root / "recording-bin"
        request_log = self.root / "curl-url.log"
        self._write(
            bin_dir / "curl",
            textwrap.dedent(
                """
                #!/usr/bin/env bash
                set -Eeuo pipefail
                output=""
                url=""
                while [[ $# -gt 0 ]]; do
                  case "$1" in
                    --output)
                      output="$2"
                      shift 2
                      ;;
                    https://*)
                      url="$1"
                      shift
                      ;;
                    *)
                      shift
                      ;;
                  esac
                done
                printf '%s\\n' "${url}" > "${THE333_CURL_URL_LOG:?}"
                cat > "${output:?}" <<'JSON'
                {
                  "latest": {"stable": null, "beta": "9.9b"},
                  "versions": [
                    {
                      "version": "9.9b",
                      "channel": "beta",
                      "archive_url": "https://release.example/the333-bgp-v9.9b.tar.gz",
                      "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
                    }
                  ]
                }
                JSON
                """
            ).lstrip(),
            0o755,
        )
        environment = os.environ.copy()
        environment["PATH"] = f"{bin_dir}{os.pathsep}{environment.get('PATH', '')}"
        environment["THE333_CURL_URL_LOG"] = str(request_log)
        return environment, request_log

    def test_existing_install_update_bootstraps_verified_release_controller(self) -> None:
        patched = self._patched_installer()
        harness = self.root / "run-upgrade-flow.sh"
        self._write(
            harness,
            textwrap.dedent(
                f"""
                #!/usr/bin/env bash
                set -Eeuo pipefail
                export THE333_INSTALL_TEST_HARNESS=true
                export THE333_PROJECT_DIR={self.project}
                export THE333_SOURCE_DIR={self.source}
                export THE333_HARNESS_LOG={self.log}
                source {patched}
                INSTALL_ACTION=update

                require_tty() {{ :; }}
                sudo_cmd() {{ "$@"; }}
                ensure_docker() {{ log "fake docker"; }}
                download_repo_if_needed() {{ printf '%s\\n' "${{THE333_SOURCE_DIR}}"; }}
                existing_install_flow
                """
            ).lstrip(),
            0o755,
        )

        result = subprocess.run(
            ["bash", str(harness)],
            cwd=self.root,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertEqual(result.returncode, 0, msg=f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}")

        env = (self.project / ".env").read_text(encoding="utf-8")
        self.assertIn("THE333_BIND_IP=192.168.56.10", env)
        self.assertIn("WEB_PASSWORD_HASH=pbkdf2_sha256:old", env)
        self.assertIn("PRODUCT_VERSION=0.1", env)
        self.assertIn("PRODUCT_CHANNEL=stable", env)
        self.assertIn("HOST_UPDATER_TOKEN=legacy-token", env)

        self.assertTrue((self.project / "config" / "custom.json").exists())
        self.assertTrue((self.project / "config" / "service_catalog.json").exists())
        self.assertTrue((self.project / "data" / "state.json").exists())
        self.assertTrue((self.project / "Dockerfile").exists())
        self.assertTrue((self.project / "entrypoint.sh").exists())
        self.assertTrue((self.project / "app" / "updater.py").exists())

        log = self.log.read_text(encoding="utf-8")
        self.assertIn("old-control status", log)
        self.assertIn("new-control update --manifest", log)
        self.assertIn("--channel beta --non-interactive", log)
        self.assertNotIn("old-control update", log)

    def test_bootstrap_delegates_to_older_verified_release_without_changing_installation(self) -> None:
        (self.source / "scripts" / "update-storage.py").unlink()
        self._write(self.source / "install.sh", '#!/usr/bin/env bash\nprintf "%s|%s|%s\\n" "$THE333_PROJECT_DIR" "$THE333_VERSION" "$*"\n')
        patched = self._patched_installer()
        for action in ("install", "repair"):
            with self.subTest(action=action):
                result = subprocess.run([
                    "bash", "-c", 'export THE333_INSTALL_TEST_HARNESS=true; source "$1"; '
                    'NON_INTERACTIVE=true; DRY_RUN=true; INSTALL_VERSION=0.93.1b; '
                    'delegate_older_release_installer "$2" "$3"; exit 99',
                    "bash", str(patched), str(self.source), action,
                ], env={**os.environ, "THE333_PROJECT_DIR": str(self.project)}, text=True, capture_output=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(f"{self.project}|0.93.1b|--non-interactive --dry-run", result.stdout)
                self.assertEqual("--action repair" in result.stdout, action == "repair")
        self.assertEqual((self.project / "data/state.json").read_text(), '{"keep": true}\n')

    def test_readiness_only_reports_an_explicit_pause_failure_on_the_last_probe(self) -> None:
        script = textwrap.dedent(r"""
            export THE333_UPDATE_TEST_HARNESS=true
            source "$1"
            HOST_UPDATER_TOKEN=test-token
            curl() {
                if [[ "$1" == "-kfsS" || "$1" == "-fsS" ]]; then return 0; fi
                [[ "$2" == "-o" ]] || return 1
                printf '%s' "$body" > "$3"
                printf '%s' "$http"
            }
            http=503
            body='{"ready":false,"failure_code":"bgp_pause_unconfirmed"}'
            if runtime_is_ready; then exit 10; fi
            [[ "$RUNTIME_READINESS_FAILURE" == bgp_pause_unconfirmed ]]
            http=200
            if runtime_is_ready; then exit 11; fi
            [[ "$RUNTIME_READINESS_FAILURE" == runtime_readiness ]]
            http=503
            for body in 'not json' '{"ready":false}' '{"ready":true}' '{"ready":false,"failure_code":"secret"}'; do
                if runtime_is_ready; then exit 12; fi
                [[ "$RUNTIME_READINESS_FAILURE" == runtime_readiness ]]
            done
            http=200
            body='{"ready":true}'
            runtime_is_ready
        """)
        result = subprocess.run(["bash", "-c", script, "bash", str(self._patched_update_controller())],
                                cwd=self.root, text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("secret", result.stdout + result.stderr)

    def test_update_controller_reports_manifest_download_failure_without_python_traceback(self) -> None:
        environment = self._environment_with_failing_curl()
        environment["THE333_PROJECT_DIR"] = str(self.root / "empty-project")
        result = subprocess.run(
            [
                "bash",
                str(ROOT / "scripts" / "the333bgp.sh"),
                "check-update",
                "--manifest",
                "https://release.example/manifest.json",
                "--channel",
                "beta",
                "--version",
                "9.9b",
            ],
            cwd=self.root,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("update manifest download failed", result.stderr)
        self.assertNotIn("JSONDecodeError", result.stderr)
        self.assertNotIn("Traceback", result.stderr)

    def test_explicit_version_falls_back_to_immutable_release_manifest(self) -> None:
        bin_dir = self.root / "fallback-bin"
        request_log = self.root / "fallback-curl-urls.log"
        self._write(
            bin_dir / "curl",
            textwrap.dedent(
                """
                #!/usr/bin/env bash
                set -Eeuo pipefail
                output=""
                url=""
                while [[ $# -gt 0 ]]; do
                  case "$1" in
                    --output)
                      output="$2"
                      shift 2
                      ;;
                    https://*)
                      url="$1"
                      shift
                      ;;
                    *)
                      shift
                      ;;
                  esac
                done
                printf '%s\\n' "${url}" >> "${THE333_CURL_URL_LOG:?}"
                if [[ "${url}" == "https://api.github.com/repos/The333tech/The333-bgp/releases?per_page=20" ]]; then
                  echo "simulated GitHub API rate limit" >&2
                  exit 22
                fi
                cat > "${output:?}" <<'JSON'
                {
                  "latest": {"stable": null, "beta": "9.9b"},
                  "versions": [
                    {
                      "version": "9.9b",
                      "channel": "beta",
                      "archive_url": "https://release.example/the333-bgp-v9.9b.tar.gz",
                      "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
                    }
                  ]
                }
                JSON
                """
            ).lstrip(),
            0o755,
        )
        environment = os.environ.copy()
        environment["PATH"] = f"{bin_dir}{os.pathsep}{environment.get('PATH', '')}"
        environment["THE333_CURL_URL_LOG"] = str(request_log)
        environment["THE333_PROJECT_DIR"] = str(self.root / "empty-project")

        result = subprocess.run(
            [
                "bash",
                str(ROOT / "scripts" / "the333bgp.sh"),
                "check-update",
                "--manifest",
                "https://api.github.com/repos/The333tech/The333-bgp/releases?per_page=20",
                "--channel",
                "beta",
                "--version",
                "9.9b",
            ],
            cwd=self.root,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )

        self.assertEqual(result.returncode, 0, msg=f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}")
        self.assertEqual(json.loads(result.stdout)["version"], "9.9b")
        self.assertEqual(
            request_log.read_text(encoding="utf-8").splitlines(),
            [
                "https://api.github.com/repos/The333tech/The333-bgp/releases?per_page=20",
                "https://github.com/The333tech/The333-bgp/releases/download/v9.9b/update-manifest.json",
            ],
        )
        self.assertIn("retrying the immutable v9.9b release manifest", result.stderr)

    def test_download_release_returns_only_the_extracted_directory(self) -> None:
        archive_root = self.root / "archive-root" / "The333-bgp-v9.9b"
        self._write(archive_root / "app" / "main.py", "# release backend\n")
        archive = self.root / "release.tar.gz"
        with tarfile.open(archive, "w:gz") as handle:
            handle.add(archive_root, arcname="The333-bgp-v9.9b")

        self._copy_text("scripts/extract-release.py")
        archive_sha256 = hashlib.sha256(archive.read_bytes()).hexdigest()
        environment = os.environ.copy()
        environment.update(
            {
                "THE333_PROJECT_DIR": str(self.source),
                "THE333_RELEASE_ARCHIVE": str(archive),
                "THE333_UPDATE_TEST_HARNESS": "true",
            }
        )
        bin_dir = self.root / "archive-bin"
        self._write(
            bin_dir / "curl",
            textwrap.dedent(
                """
                #!/usr/bin/env bash
                set -Eeuo pipefail
                output=""
                while [[ $# -gt 0 ]]; do
                  if [[ "$1" == "--output" ]]; then
                    output="$2"
                    shift 2
                  else
                    shift
                  fi
                done
                cp "${THE333_RELEASE_ARCHIVE:?}" "${output:?}"
                """
            ).lstrip(),
            0o755,
        )
        environment["PATH"] = f"{bin_dir}{os.pathsep}{environment.get('PATH', '')}"
        version_json = (
            '{"archive_url":"https://release.example/the333-bgp-v9.9b.tar.gz",'
            f'"sha256":"{archive_sha256}"}}'
        )
        patched = self._patched_update_controller()

        result = subprocess.run(
            [
                "bash",
                "-c",
                'source "$1"; download_release "$2"',
                "bash",
                str(patched),
                version_json,
            ],
            cwd=self.root,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertEqual(result.returncode, 0, msg=f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}")
        output_lines = [line for line in result.stdout.splitlines() if line]
        self.assertEqual(len(output_lines), 1, msg=result.stdout)
        extracted = Path(output_lines[0])
        self.assertTrue((extracted / "app" / "main.py").is_file())

    def test_update_controller_prefers_current_project_env_over_stale_parent_env(self) -> None:
        environment, request_log = self._environment_with_recording_curl()
        environment.update(
            {
                "THE333_PROJECT_DIR": str(self.project),
                "PRODUCT_UPDATE_MANIFEST_URL": "https://stale.example/manifest.json",
            }
        )
        with (self.project / ".env").open("a", encoding="utf-8") as handle:
            handle.write("PRODUCT_UPDATE_MANIFEST_URL=https://current.example/manifest.json\n")

        result = subprocess.run(
            [
                "bash",
                str(ROOT / "scripts" / "the333bgp.sh"),
                "check-update",
                "--channel",
                "beta",
            ],
            cwd=self.root,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertEqual(result.returncode, 0, msg=f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}")
        self.assertEqual(request_log.read_text(encoding="utf-8").strip(), "https://current.example/manifest.json")

    def test_explicit_manifest_still_overrides_current_project_env(self) -> None:
        environment, request_log = self._environment_with_recording_curl()
        environment["THE333_PROJECT_DIR"] = str(self.project)
        with (self.project / ".env").open("a", encoding="utf-8") as handle:
            handle.write("PRODUCT_UPDATE_MANIFEST_URL=https://current.example/manifest.json\n")

        result = subprocess.run(
            [
                "bash",
                str(ROOT / "scripts" / "the333bgp.sh"),
                "check-update",
                "--manifest",
                "https://explicit.example/manifest.json",
                "--channel",
                "beta",
            ],
            cwd=self.root,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertEqual(result.returncode, 0, msg=f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}")
        self.assertEqual(request_log.read_text(encoding="utf-8").strip(), "https://explicit.example/manifest.json")

    def test_release_config_replacement_is_atomic_for_read_only_builtin_file(self) -> None:
        patched = self._patched_update_controller()
        installed = self.project / "config" / "default_sources.json"
        release = self.source / "config" / "default_sources.json"
        self._write(installed, '[{"old": true}]\n', 0o444)
        self._write(release, '[{"new": true}]\n', 0o644)
        harness = self.root / "replace-release-config.sh"
        self._write(
            harness,
            textwrap.dedent(
                """
                #!/usr/bin/env bash
                set -Eeuo pipefail
                export THE333_UPDATE_TEST_HARNESS=true
                source "$1"
                replace_release_config_file "$2" "$3"
                """
            ).lstrip(),
            0o755,
        )

        result = subprocess.run(
            ["bash", str(harness), str(patched), str(release), str(installed)],
            cwd=self.root,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertEqual(result.returncode, 0, msg=f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}")
        self.assertEqual(installed.read_text(encoding="utf-8"), '[{"new": true}]\n')
        self.assertEqual(list(installed.parent.glob(f".{installed.name}.update.*")), [])

    def test_update_rolls_back_when_activation_fails_before_runtime_build(self) -> None:
        patched = self._patched_update_controller()
        event_log = self.root / "early-update-failure.log"
        backup = self.root / "verified-backup.tar.gz"
        release_dir = self.root / "release-download" / "src"
        release_dir.mkdir(parents=True)
        self._write(release_dir / ".env.example", "GOBGP_CORE_IMAGE_VERSION=4.9.0-r1\n")
        harness = self.root / "run-early-update-failure.sh"
        self._write(
            harness,
            textwrap.dedent(
                """
                #!/usr/bin/env bash
                set -Eeuo pipefail
                export THE333_UPDATE_TEST_HARNESS=true
                export THE333_PROJECT_DIR="$2"
                source "$1"
                event_log="$3"
                backup="$4"
                fixture_release_dir="$5"
                NON_INTERACTIVE=true
                CHANNEL=beta

                fetch_manifest() { printf '%s\n' '{"versions":[]}'; }
                select_version_json() { cat >/dev/null; printf '%s\n' '{"version":"9.9b"}'; }
                version_is_newer() { return 0; }
                check_update_disk_space() { printf 'disk-preflight\n' >> "${event_log}"; }
                make_backup() {
                  printf 'backup\n' >> "${event_log}"
                  printf 'verified fixture\n' > "${backup}"
                  LAST_BACKUP_ARCHIVE="${backup}"
                }
                download_release() { printf '%s\n' "${fixture_release_dir}"; }
                copy_release_files() {
                  printf 'copy\n' >> "${event_log}"
                  printf '9.9b\n' > "${PROJECT_DIR}/VERSION"
                }
                migrate_release_env() {
                  printf 'migrate-failed\n' >> "${event_log}"
                  return 47
                }
                stop_runtime_for_rollback() { printf 'stop\n' >> "${event_log}"; }
                restore_release_files_from_backup() {
                  printf 'restore\n' >> "${event_log}"
                  printf '0.1\n' > "${PROJECT_DIR}/VERSION"
                }
                load_env() { printf 'reload-env\n' >> "${event_log}"; }
                configure_compose_files() { printf 'reload-compose\n' >> "${event_log}"; }
                build_and_restart() {
                  printf 'build:%s\n' "$1" >> "${event_log}"
                  [[ "$1" == "legacy" ]]
                }

                update_project
                """
            ).lstrip(),
            0o755,
        )

        result = subprocess.run(
            [
                "bash",
                str(harness),
                str(patched),
                str(self.project),
                str(event_log),
                str(backup),
                str(release_dir),
            ],
            cwd=self.root,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.project / "VERSION").read_text(encoding="utf-8"), "0.1\n")
        self.assertTrue(
            event_log.exists(),
            msg=f"returncode: {result.returncode}\nstdout:\n{result.stdout}\nstderr:\n{result.stderr}",
        )
        self.assertEqual(
            event_log.read_text(encoding="utf-8").splitlines(),
            [
                "disk-preflight",
                "disk-preflight",
                "backup",
                "disk-preflight",
                "copy",
                "migrate-failed",
                "stop",
                "restore",
                "reload-env",
                "reload-compose",
                "build:legacy",
            ],
        )
        self.assertIn("environment migration", result.stderr)
        self.assertIn("previous version was restored automatically", result.stderr)

    def test_prebuilt_image_failure_does_not_activate_or_stop_runtime(self) -> None:
        patched = self._patched_update_controller()
        event_log = self.root / "prebuilt-prestage-failure.log"
        release_dir = self.root / "release-download" / "src"
        release_dir.mkdir(parents=True)
        self._write(release_dir / ".env.example", "GOBGP_CORE_IMAGE_VERSION=4.9.0-r1\n")
        harness = self.root / "run-prebuilt-prestage-failure.sh"
        self._write(
            harness,
            textwrap.dedent(
                """
                #!/usr/bin/env bash
                set -Eeuo pipefail
                export THE333_UPDATE_TEST_HARNESS=true
                export THE333_PROJECT_DIR="$2"
                source "$1"
                event_log="$3"
                fixture_release_dir="$4"
                NON_INTERACTIVE=true
                CHANNEL=beta

                fetch_manifest() { printf '%s\n' '{"versions":[]}'; }
                select_version_json() { cat >/dev/null; printf '%s\n' '{"version":"9.9b"}'; }
                version_is_newer() { return 0; }
                runtime_image_mode() { printf 'prebuilt\n'; }
                check_update_disk_space() { printf 'disk-preflight\n' >> "${event_log}"; }
                make_backup() { printf 'backup\n' >> "${event_log}"; LAST_BACKUP_ARCHIVE=/tmp/fixture.zip; }
                download_release() { printf '%s\n' "${fixture_release_dir}"; }
                prestage_prebuilt_release_images() { printf 'prestage-failed\n' >> "${event_log}"; return 88; }
                copy_release_files() { printf 'unexpected-copy\n' >> "${event_log}"; }
                stop_runtime_for_rollback() { printf 'unexpected-stop\n' >> "${event_log}"; }

                update_project
                """
            ).lstrip(),
            0o755,
        )

        result = subprocess.run(
            ["bash", str(harness), str(patched), str(self.project), str(event_log), str(release_dir)],
            cwd=self.root, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("prebuilt image preparation failed before release activation", result.stderr)
        self.assertEqual(
            event_log.read_text(encoding="utf-8").splitlines(),
            ["disk-preflight", "disk-preflight", "prestage-failed"],
        )
        self.assertEqual((self.project / "VERSION").read_text(encoding="utf-8"), "0.1\n")

    def test_prebuilt_images_are_pulled_before_activation_without_repulling_core(self) -> None:
        patched = self._patched_update_controller()
        self._write(self.project / "scripts" / "migrate-env.py", (ROOT / "scripts" / "migrate-env.py").read_text(encoding="utf-8"))
        old_core = "ghcr.io/the333tech/the333-bgp-core@sha256:" + "a" * 64
        new_core = "ghcr.io/the333tech/the333-bgp-core@sha256:" + "b" * 64
        backend = "ghcr.io/the333tech/the333-bgp-backend@sha256:" + "b" * 64
        portal = "ghcr.io/the333tech/the333-bgp-portal@sha256:" + "b" * 64
        self._write(self.project / ".env", "\n".join((
            "PRODUCT_VERSION=0.90.2b", "THE333_IMAGE_MODE=prebuilt",
            "GOBGP_CORE_IMAGE_VERSION=4.9.0-r1", f"THE333_GOBGP_IMAGE={old_core}",
            "THE333_BACKEND_IMAGE=", "THE333_PORTAL_IMAGE=", "",
        )))
        before = (self.project / ".env").read_bytes()
        release_dir = self.root / "staged-release"
        release_dir.mkdir()
        self._write(release_dir / "update-manifest.json", json.dumps({
            "versions": [{"version": "1.1", "images": {
                "core": new_core, "backend": backend, "portal": portal,
            }}],
        }))
        event_log = self.root / "prebuilt-pulls.log"
        harness = self.root / "run-prebuilt-pulls.sh"
        self._write(harness, textwrap.dedent("""
            #!/usr/bin/env bash
            set -Eeuo pipefail
            export THE333_UPDATE_TEST_HARNESS=true
            export THE333_PROJECT_DIR="$2"
            source "$1"
            THE333_IMAGE_MODE=prebuilt
            event_log="$3"
            old_core="$5"
            docker_cli() {
              if [[ "$1" == "image" && "$2" == "inspect" ]]; then
                [[ "$3" == "${old_core}" ]]
                return
              fi
              if [[ "$1" == "pull" ]]; then
                printf 'pull:%s\n' "$2" >> "${event_log}"
                return 0
              fi
              return 1
            }
            prestage_prebuilt_release_images "$4" 1.1 4.9.0-r1
        """).lstrip(), 0o755)

        result = subprocess.run(
            ["bash", str(harness), str(patched), str(self.project), str(event_log), str(release_dir), old_core],
            cwd=self.root, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False,
        )
        self.assertEqual(result.returncode, 0, msg=result.stderr)
        self.assertEqual(event_log.read_text(encoding="utf-8").splitlines(), [f"pull:{backend}", f"pull:{portal}"])
        self.assertEqual((self.project / ".env").read_bytes(), before)

    def test_update_rejects_unwritable_release_tree_before_backup(self) -> None:
        if os.geteuid() == 0:
            self.skipTest("permission preflight requires an unprivileged test user")

        patched = self._patched_update_controller()
        event_log = self.root / "permission-preflight.log"
        harness = self.root / "run-permission-preflight.sh"
        self._write(
            harness,
            textwrap.dedent(
                """
                #!/usr/bin/env bash
                set -Eeuo pipefail
                export THE333_UPDATE_TEST_HARNESS=true
                export THE333_PROJECT_DIR="$2"
                source "$1"
                event_log="$3"
                NON_INTERACTIVE=true
                CHANNEL=beta

                fetch_manifest() { printf '%s\n' '{"versions":[]}'; }
                select_version_json() { cat >/dev/null; printf '%s\n' '{"version":"9.9b"}'; }
                version_is_newer() { return 0; }
                check_update_disk_space() { printf 'disk-preflight\n' >> "${event_log}"; }
                make_backup() { printf 'backup\n' >> "${event_log}"; }
                download_release() { printf 'download\n' >> "${event_log}"; }

                update_project
                """
            ).lstrip(),
            0o755,
        )

        app_dir = self.project / "app"
        app_dir.chmod(0o555)
        try:
            result = subprocess.run(
                ["bash", str(harness), str(patched), str(self.project), str(event_log)],
                cwd=self.root,
                text=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                check=False,
            )
        finally:
            app_dir.chmod(0o755)

        self.assertNotEqual(result.returncode, 0)
        self.assertTrue(event_log.exists(), msg=f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}")
        self.assertEqual(event_log.read_text(encoding="utf-8").splitlines(), ["disk-preflight"])
        self.assertIn("release-file preflight failed", result.stderr)
        self.assertIn(str(app_dir), result.stderr)

    def test_privileged_release_copy_restores_project_ownership(self) -> None:
        patched = self._patched_update_controller()
        event_log = self.root / "ownership-normalization.log"
        first_path = self.project / "app"
        second_path = self.project / "scripts"
        harness = self.root / "run-ownership-normalization.sh"
        self._write(
            harness,
            textwrap.dedent(
                """
                #!/usr/bin/env bash
                set -Eeuo pipefail
                export THE333_UPDATE_TEST_HARNESS=true
                export THE333_PROJECT_DIR="$2"
                source "$1"
                event_log="$3"
                running_as_root() { return 0; }
                stat() { printf '1000:1000\\n'; }
                chown() { printf '%s\\n' "$*" > "${event_log}"; }

                normalize_release_file_ownership "$4" "$5"
                """
            ).lstrip(),
            0o755,
        )

        result = subprocess.run(
            [
                "bash",
                str(harness),
                str(patched),
                str(self.project),
                str(event_log),
                str(first_path),
                str(second_path),
            ],
            cwd=self.root,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )

        self.assertEqual(result.returncode, 0, msg=f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}")
        self.assertEqual(
            event_log.read_text(encoding="utf-8").strip(),
            f"-hR -- 1000:1000 {first_path} {second_path}",
        )

    def test_installer_disk_policy_uses_stage_specific_thresholds(self) -> None:
        patched = self._patched_installer()
        harness = self.root / "run-disk-policy.sh"
        self._write(
            harness,
            textwrap.dedent(
                """
                #!/usr/bin/env bash
                set -Eeuo pipefail
                export THE333_INSTALL_TEST_HARNESS=true
                export THE333_PROJECT_DIR="$2"
                source "$1"
                disk_stats_for_path() {
                  printf '/dev/test %s\n' "${TEST_FREE_KB:?}"
                }
                docker_root_dir() {
                  printf '/var/lib/docker\n'
                }
                check_disk_policy "${TEST_DISK_MODE:?}"
                """
            ).lstrip(),
            0o755,
        )

        cases = (
            ("fresh-docker-ready", 4096, True),
            ("fresh-docker-ready", 4095, False),
            ("fresh-docker-install", 5120, True),
            ("fresh-docker-install", 5119, False),
            ("repair", 3072, True),
            ("repair", 3071, False),
        )
        for mode, free_mb, should_pass in cases:
            with self.subTest(mode=mode, free_mb=free_mb):
                environment = os.environ.copy()
                environment["TEST_DISK_MODE"] = mode
                environment["TEST_FREE_KB"] = str(free_mb * 1024)
                result = subprocess.run(
                    ["bash", str(harness), str(patched), str(self.project)],
                    cwd=self.root,
                    env=environment,
                    text=True,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    check=False,
                )
                if should_pass:
                    self.assertEqual(
                        result.returncode,
                        0,
                        msg=f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}",
                    )
                else:
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("not enough free disk space", result.stderr)

    def test_image_mode_switch_checks_target_budget_and_restores_env_on_rejection(self) -> None:
        patched = self._patched_update_controller()
        arguments_file = self.root / "disk-arguments"
        built = self.root / "unexpected-build"
        refs = [f"ghcr.io/the333tech/the333-bgp-{role}@sha256:" + "a" * 64 for role in ("core", "backend", "portal")]
        for requested in ("source", "prebuilt"):
            with self.subTest(mode=requested):
                original = "THE333_IMAGE_MODE=" + ("source" if requested == "prebuilt" else "prebuilt") + "\n"
                (self.project / ".env").write_text(original)
                result = subprocess.run([
                    "bash", "-c", 'source "$1"; load_env; configure_compose_files() { :; }; '
                    'check_update_disk_space() { printf "%s" "$*" > "$THE333_TEST_ARGUMENTS"; return 1; }; '
                    'build_update_images() { touch "$THE333_TEST_BUILD"; }; shift; set_image_mode "$@"',
                    "bash", str(patched), requested, *(refs if requested == "prebuilt" else []),
                ], env={**os.environ, "THE333_UPDATE_TEST_HARNESS": "true", "THE333_PROJECT_DIR": str(self.project),
                        "THE333_TEST_ARGUMENTS": str(arguments_file), "THE333_TEST_BUILD": str(built)}, text=True, capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("image mode preflight failed", result.stderr)
                self.assertEqual((self.project / ".env").read_text(), original)
                self.assertEqual(arguments_file.read_text(), f" mode {self.project}" if requested == "prebuilt" else "")
                self.assertFalse(built.exists())

    def test_installer_dry_run_never_installs_docker(self) -> None:
        patched = self._patched_installer()
        harness = self.root / "run-dry-run-docker-check.sh"
        self._write(
            harness,
            textwrap.dedent(
                """
                #!/usr/bin/env bash
                set -Eeuo pipefail
                export THE333_INSTALL_TEST_HARNESS=true
                source "$1"
                DRY_RUN=true
                NON_INTERACTIVE=false
                docker_stack_available() { return 1; }
                ensure_docker
                """
            ).lstrip(),
            0o755,
        )
        result = subprocess.run(
            ["bash", str(harness), str(patched)],
            cwd=self.root,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertEqual(result.returncode, 0, msg=f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}")
        self.assertIn("Dry-run: Docker installation would be offered", result.stderr)

    def test_update_disk_policy_accounts_for_missing_routing_core(self) -> None:
        patched = self._patched_update_controller()
        harness = self.root / "run-update-disk-policy.sh"
        self._write(
            harness,
            textwrap.dedent(
                """
                #!/usr/bin/env bash
                set -Eeuo pipefail
                export THE333_UPDATE_TEST_HARNESS=true
                source "$1"
                configure_docker_access() { :; }
                docker_cli() {
                  if [[ "$1" == "info" ]]; then
                    printf '/var/lib/docker\n'
                    return 0
                  fi
                  if [[ "$1 $2" == "image inspect" && "${TEST_CORE_PRESENT:?}" == "true" ]]; then
                    return 0
                  fi
                  return 1
                }
                update_disk_stats_for_path() {
                  printf '/dev/test %s\n' "${TEST_FREE_KB:?}"
                }
                if [[ -n "${TEST_CONFIGURED_MIN:-}" ]]; then
                  UPDATE_MIN_FREE_BYTES="${TEST_CONFIGURED_MIN}"
                else
                  unset UPDATE_MIN_FREE_BYTES
                fi
                unset UPDATE_RECOMMENDED_FREE_BYTES
                GOBGP_CORE_IMAGE_VERSION=test
                check_update_disk_space "${TEST_TARGET_CORE:-}"
                """
            ).lstrip(),
            0o755,
        )

        cases = (
            (True, 1024, "", "", True),
            (True, 1023, "", "", False),
            (False, 2048, "", "", True),
            (False, 2047, "", "", False),
            (True, 1024, "2147483648", "", True),
            (True, 1536, "1610612736", "", True),
            (True, 1535, "1610612736", "", False),
            (True, 2047, "", "4.9.0-r1", False),
            (True, 2048, "", "4.9.0-r1", True),
        )
        for core_present, free_mb, configured_min, target_core, should_pass in cases:
            with self.subTest(
                core_present=core_present,
                free_mb=free_mb,
                configured_min=configured_min,
            ):
                environment = os.environ.copy()
                environment["TEST_CORE_PRESENT"] = str(core_present).lower()
                environment["TEST_FREE_KB"] = str(free_mb * 1024)
                environment["TEST_CONFIGURED_MIN"] = configured_min
                environment["TEST_TARGET_CORE"] = target_core
                result = subprocess.run(
                    ["bash", str(harness), str(patched)],
                    cwd=self.root,
                    env=environment,
                    text=True,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    check=False,
                )
                if should_pass:
                    self.assertEqual(
                        result.returncode,
                        0,
                        msg=f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}",
                    )
                    if configured_min == "2147483648":
                        self.assertIn("Legacy update disk threshold detected", result.stderr)
                else:
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("not enough free disk space", result.stderr)

    def test_bootstrap_installer_reports_index_download_failure_without_python_traceback(self) -> None:
        patched = self._patched_installer()
        environment = self._environment_with_failing_curl()
        environment.update(
            {
                "THE333_INSTALL_TEST_HARNESS": "true",
                "PRODUCT_UPDATE_MANIFEST_URL": "https://release.example/index.json",
            }
        )
        result = subprocess.run(
            ["bash", "-c", 'source "$1"; download_repo_if_needed', "bash", str(patched)],
            cwd=self.root,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("release index download failed", result.stderr)
        self.assertNotIn("JSONDecodeError", result.stderr)
        self.assertNotIn("Traceback", result.stderr)

    def _run_update_backup_harness(
        self,
        *,
        archive_failure: bool = False,
        archive_signal: str = "",
    ) -> tuple[subprocess.CompletedProcess[str], list[str]]:
        patched = self._patched_update_controller()
        scenario = archive_signal.lower() if archive_signal else ("failure" if archive_failure else "success")
        event_log = self.root / f"backup-{scenario}.log"
        harness = self.root / f"run-backup-{scenario}.sh"
        self._write(
            harness,
            textwrap.dedent(
                """
                #!/usr/bin/env bash
                set -Eeuo pipefail
                export THE333_UPDATE_TEST_HARNESS=true
                source "$1"
                BACKUP_DIR="$2"
                event_log="$3"

                docker_cli() {
                  case "$1" in
                    container)
                      printf 'container-inspect\n' >> "${event_log}"
                      return 0
                      ;;
                    inspect)
                      if [[ "$3" == *StartedAt* ]]; then
                        printf '%064d|2026-01-01T10:00:00Z\n' 1
                        return 0
                      fi
                      printf 'running-inspect\n' >> "${event_log}"
                      printf 'true\n'
                      return 0
                      ;;
                    stop|start)
                      if [[ "${THE333_ARCHIVE_SIGNAL:-}" == "KILL" && "$1" == "stop" ]]; then
                        grep -q "${4}|2026-01-01T10:00:00Z" "$THE333_UPDATE_OPERATION_FILE" || exit 75
                      fi
                      printf '%s\n' "$1" >> "${event_log}"
                      return 0
                      ;;
                    *)
                      return 0
                      ;;
                  esac
                }
                create_update_backup_archive() {
                  printf 'archive\n' >> "${event_log}"
                  if [[ "${THE333_ARCHIVE_SIGNAL:-}" == "KILL" ]]; then
                    kill -KILL $$
                  fi
                  if [[ "${THE333_ARCHIVE_SIGNAL:-}" == "TERM" ]]; then
                    kill -TERM $$
                  fi
                  if [[ "${THE333_ARCHIVE_FAIL:-false}" == "true" ]]; then
                    return 42
                  fi
                  printf 'verified fixture\n' > "$1"
                }
                wait_backend_after_backup() {
                  printf 'wait\n' >> "${event_log}"
                }
                verify_update_backup_archive() {
                  printf 'verify\n' >> "${event_log}"
                  [[ -s "$1" ]]
                }

                make_backup
                """
            ).lstrip(),
            0o755,
        )
        environment = os.environ.copy()
        environment["THE333_ARCHIVE_FAIL"] = "true" if archive_failure else "false"
        environment["THE333_ARCHIVE_SIGNAL"] = archive_signal
        if archive_signal == "KILL":
            operation = self.root / "operation.json"
            operation.write_text(json.dumps({"status": "running", "stage": "backup", "mutated": False}))
            environment["THE333_UPDATE_OPERATION_FILE"] = str(operation)
        result = subprocess.run(
            ["bash", str(harness), str(patched), str(self.root / "update-backups"), str(event_log)],
            cwd=self.root,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        events = event_log.read_text(encoding="utf-8").splitlines() if event_log.exists() else []
        return result, events

    def test_abrupt_loss_after_stop_records_only_the_original_backend(self) -> None:
        result, events = self._run_update_backup_harness(archive_signal="KILL")
        self.assertEqual(result.returncode, -9, result.stderr)
        self.assertEqual(events[-2:], ["stop", "archive"])
        state = json.loads((self.root / "operation.json").read_text())
        self.assertEqual(state["backup_container"], "0" * 63 + "1|2026-01-01T10:00:00Z")
        self.assertFalse(state["mutated"])
        self.assertEqual(state["stage"], "backup")

    def test_update_backup_pauses_and_restores_running_backend(self) -> None:
        result, events = self._run_update_backup_harness()
        self.assertEqual(result.returncode, 0, msg=f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}")
        self.assertEqual(
            events,
            ["container-inspect", "running-inspect", "stop", "archive", "start", "wait", "verify"],
        )
        archives = list((self.root / "update-backups").glob("*.tar.gz"))
        self.assertEqual(len(archives), 1)
        self.assertEqual(archives[0].stat().st_mode & 0o777, 0o600)

    def test_source_rollback_reuses_local_images_without_build_or_pull(self) -> None:
        patched = self._patched_update_controller()
        harness = self.root / "offline-rollback.sh"
        self._write(harness, textwrap.dedent("""
            #!/usr/bin/env bash
            set -Eeuo pipefail
            export THE333_UPDATE_TEST_HARNESS=true
            source "$1"
            THE333_IMAGE_MODE=source
            compose() {
              if [[ "$*" == "config --images" ]]; then
                printf '%s\n' the333-bgp-core:1.0 the333-bgp-backend:1.0 the333-bgp-portal:1.0
                return 0
              fi
              printf 'unexpected compose call: %s\n' "$*" >&2
              return 99
            }
            docker_cli() { [[ "$1 $2" == "image inspect" ]]; }
            build_update_images legacy
        """).lstrip(), 0o755)
        result = subprocess.run(["bash", str(harness), str(patched)], capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, msg=result.stderr)
        self.assertIn("без загрузки и сборки", result.stderr)

    def test_full_snapshot_restores_user_data_before_offline_image_reuse(self) -> None:
        patched = self._patched_update_controller()
        original_env = (self.project / ".env").read_bytes()
        self._write(self.project / "data" / "settings.json", '{"user_setting": "keep"}\n')
        archive = self.root / "complete-rollback.tar.gz"
        with tarfile.open(archive, "w:gz") as handle:
            for name in (".env", "VERSION", "docker-compose.yml", "config", "data"):
                handle.add(self.project / name, arcname=name)
        self._write(self.project / ".env", "NEW_SETTING=wrong-for-old-version\n")
        self._write(self.project / "VERSION", "9.9b\n")
        self._write(self.project / "data" / "settings.json", '{"user_setting": "changed"}\n')
        self._write(self.project / "data" / "new-format.json", '{}\n')
        harness = self.root / "full-offline-rollback.sh"
        self._write(harness, textwrap.dedent("""
            #!/usr/bin/env bash
            set -Eeuo pipefail
            export THE333_UPDATE_TEST_HARNESS=true THE333_PROJECT_DIR="$2"
            source "$1"
            restore_release_files_from_backup "$3"
            THE333_IMAGE_MODE=source
            compose() {
              [[ "$*" == "config --images" ]] || return 99
              printf '%s\n' the333-bgp-core:1.0 the333-bgp-backend:1.0 the333-bgp-portal:1.0
            }
            docker_cli() { [[ "$1 $2" == "image inspect" ]]; }
            build_update_images legacy
        """).lstrip(), 0o755)
        result = subprocess.run(["bash", str(harness), str(patched), str(self.project), str(archive)],
                                capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, msg=result.stderr)
        self.assertEqual((self.project / ".env").read_bytes(), original_env)
        self.assertEqual((self.project / ".env").stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.project / "VERSION").read_text(), "0.1\n")
        self.assertEqual((self.project / "data" / "settings.json").read_text(), '{"user_setting": "keep"}\n')
        self.assertFalse((self.project / "data" / "new-format.json").exists())

    def test_retention_runs_after_readiness_only_and_cannot_trigger_rollback(self) -> None:
        patched = self._patched_update_controller()
        self._write(self.project / "scripts" / "storage-maintenance.py", "# hook is replaced by harness\n")
        release = self.root / "retention-release" / "src"
        self._write(release / ".env.example", "GOBGP_CORE_IMAGE_VERSION=4.9.0-r2\n")
        harness = self.root / "retention-order.sh"
        self._write(harness, textwrap.dedent("""
            #!/usr/bin/env bash
            set -Eeuo pipefail
            export THE333_UPDATE_TEST_HARNESS=true THE333_PROJECT_DIR="$2"
            source "$1"
            event_log="$3"
            fixture_release_dir="$4"
            scenario="$5"
            NON_INTERACTIVE=true
            fetch_manifest() { printf '{}\n'; }
            select_version_json() { cat >/dev/null; printf '{"version":"9.9b"}\n'; }
            version_is_newer() { return 0; }
            check_update_disk_space() { return 0; }
            check_release_tree_writable() { return 0; }
            make_backup() { LAST_BACKUP_ARCHIVE=/tmp/fixture.tar.gz; }
            storage_maintenance() {
              printf 'storage:%s\n' "$1" >> "${event_log}"
              [[ "${scenario}:$1" != "record-fail:record" && "${scenario}:$1" != "cleanup-fail:complete" ]]
            }
            download_release() { printf '%s\n' "${fixture_release_dir}"; }
            copy_release_files() { printf 'activate\n' >> "${event_log}"; }
            migrate_release_env() { return 0; }
            load_env() { return 0; }
            configure_compose_files() { return 0; }
            build_and_restart() {
              printf 'readiness:%s\n' "$1" >> "${event_log}"
              [[ "${scenario}:$1" != "runtime-fail:strict" && "${scenario}" != "rollback-fail" ]]
            }
            stop_runtime_for_rollback() { printf 'stop\n' >> "${event_log}"; }
            restore_release_files_from_backup() { printf 'restore\n' >> "${event_log}"; }
            update_project
        """).lstrip(), 0o755)
        for scenario in ("success", "record-fail", "runtime-fail", "rollback-fail", "cleanup-fail"):
            self._write(release / ".env.example", "GOBGP_CORE_IMAGE_VERSION=4.9.0-r2\n")
            log = self.root / f"retention-{scenario}.log"
            result = subprocess.run(["bash", str(harness), str(patched), str(self.project), str(log), str(release), scenario],
                                    capture_output=True, text=True, check=False)
            self.assertTrue(log.exists(), msg=f"returncode: {result.returncode}\nstdout:\n{result.stdout}\nstderr:\n{result.stderr}")
            events = log.read_text().splitlines()
            if scenario in {"success", "cleanup-fail"}:
                self.assertEqual(result.returncode, 0, msg=result.stderr)
                self.assertEqual(events, ["storage:record", "activate", "readiness:strict", "storage:complete"])
            elif scenario == "record-fail":
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(events, ["storage:record"])
            else:
                self.assertNotEqual(result.returncode, 0)
                expected = ["storage:record", "activate", "readiness:strict", "stop", "restore", "readiness:legacy"]
                if scenario == "runtime-fail":
                    expected.append("storage:rolled-back")
                self.assertEqual(events, expected)

    def test_update_backup_restores_backend_after_archive_failure(self) -> None:
        result, events = self._run_update_backup_harness(archive_failure=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(
            events,
            ["container-inspect", "running-inspect", "stop", "archive", "start", "wait"],
        )
        self.assertIn("backend was restored and the update was not started", result.stderr)

    def test_update_backup_restores_backend_when_process_is_terminated(self) -> None:
        result, events = self._run_update_backup_harness(archive_signal="TERM")
        self.assertEqual(
            result.returncode,
            143,
            msg=f"events={events}\nstdout:\n{result.stdout}\nstderr:\n{result.stderr}",
        )
        self.assertEqual(
            events,
            ["container-inspect", "running-inspect", "stop", "archive", "start"],
        )
        self.assertIn("Backup interrupted by TERM", result.stderr)


if __name__ == "__main__":
    unittest.main()
