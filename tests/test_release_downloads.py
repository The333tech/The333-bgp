import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from app.update_failures import public_failure


ROOT = Path(__file__).resolve().parents[1]
BASH = shutil.which("bash") if os.name == "posix" else shutil.which(r"C:\Program Files\Git\bin\bash.exe")


@unittest.skipUnless(BASH, "Bash required")
class DownloadChecks(unittest.TestCase):
    def run_script(self, script, checks):
        source = (ROOT / script).read_text(encoding="utf-8")
        self.assertTrue(source.rstrip().endswith('main "$@"'))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "harness.sh"
            path.write_text(source.rstrip().removesuffix('main "$@"') + checks, encoding="utf-8", newline="\n")
            result = subprocess.run([BASH, "harness.sh"], cwd=directory, text=True, timeout=20,
                                    capture_output=True, env={**os.environ, "PRODUCT_UPDATE_MANIFEST_URL": ""})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("private-token", result.stdout + result.stderr)
        return result.stdout.splitlines()

    def test_limit_requires_evidence_and_never_uses_redirect_headers(self):
        for script in ("install.sh", "scripts/the333bgp.sh"):
            output = self.run_script(script, r"""
curl() {
  [[ " $* " == *' --connect-timeout 10 --max-time 45 '* ]] || exit 11
  while [[ "$1" != --dump-header ]]; do shift; done
  printf 'HTTP/2 302\r\nRetry-After: 80\r\nLocation: https://example.com/private-token\r\n\r\nHTTP/2 %s\r\n%s\r\n' "$code" "$header" > "$2"
  return 22
}
for row in "403:" "403:X-RateLimit-Remaining: 0" "403:retry-after: 10" "429:" "503:"; do
  code=${row%%:*}
  header=${row#*:}
  if download_manifest_file https://example.com/private-token index; then exit 10; fi
  echo "$DOWNLOAD_FAILURE"
done
""")
            self.assertEqual(output, ["release_forbidden", "release_rate_limit", "release_rate_limit",
                                      "release_rate_limit", "release_index"])

    def test_only_explicit_official_version_falls_back(self):
        output = self.run_script("install.sh", r"""
download_manifest_file() {
  if [[ "$1" == "$RELEASE_INDEX_URL" ]]; then return 1; fi
  echo "$1"
}
for INSTALL_VERSION in "" latest main; do
  if fetch_install_index index; then exit 11; fi
done
INSTALL_VERSION=1.2.3b
fetch_install_index index
RELEASE_INDEX_URL=https://example.com/custom
if fetch_install_index index; then exit 12; fi
""")
        self.assertEqual(output, ["https://github.com/The333tech/The333-bgp/releases/download/v1.2.3b/update-manifest.json"])

    def test_image_failures_do_not_forward_registry_output(self):
        output = self.run_script("scripts/the333bgp.sh", r"""
docker_cli() { echo "error: $reason private-token" >&2; return 1; }
for reason in "manifest unknown" "/blobs/example" "No space left on device" "unknown"; do
  if pull_release_image example; then exit 13; fi
  echo "$IMAGE_FAILURE"
done
docker_cli() { return 0; }
pull_release_image example
""")
        self.assertEqual(output, ["image_manifest", "image_layer", "disk_space", "image_prepare"])
        for code in output + ["release_archive", "release_forbidden", "release_rate_limit", "release_index"]:
            self.assertTrue(public_failure({"status": "failed", "failure": {"code": code}})["action"])
