import argparse
import hashlib
import io
import json
import os
import ssl
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from delivery_smoke import (
    QuietFiles,
    DeliverySmoke, REPOSITORIES, candidate_archive, extract, fetch, published_baseline, upgrade_images, validate_refs,
    verified_previous, verify_release_assets,
)


class DeliveryCheckTests(unittest.TestCase):
    def test_interrupted_fixture_advertises_full_size_but_closes_after_first_chunk(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "selected.tar.gz").write_bytes(b"x" * 2048)
            handler = object.__new__(QuietFiles)
            handler.server = argparse.Namespace(interrupt_archive=True)
            handler.directory = tmp
            handler.path = "/selected.tar.gz"
            handler.wfile = io.BytesIO()
            handler.request_version = "HTTP/1.1"
            handler.requestline = "GET /selected.tar.gz HTTP/1.1"
            handler.do_GET()
            headers, body = handler.wfile.getvalue().split(b"\r\n\r\n")
            self.assertIn(b"Content-Length: 2048", headers)
            self.assertEqual(len(body), 128)
            self.assertTrue(handler.server.interrupted and handler.close_connection)

    def test_sibling_must_keep_its_identity_start_time_and_marker(self):
        fixture = object.__new__(DeliverySmoke)
        fixture.sibling = ["docker", "compose", "-p", "sibling-test"]
        fixture.sibling_id, fixture.sibling_started, fixture.marker = "id", "started", "marker"
        with patch("delivery_smoke.run", side_effect=["id", "started", "marker"]):
            fixture.check_sibling()
        for result in (["new"], ["id", "later"], ["id", "started", "missing"]):
            with patch("delivery_smoke.run", side_effect=result), self.assertRaises(RuntimeError):
                fixture.check_sibling()

    def test_upgrade_pins_only_the_core_when_revision_is_preserved(self):
        old = {name: repository + "@sha256:" + "a" * 64 for name, repository in REPOSITORIES.items()}
        new = {name: repository + "@sha256:" + "b" * 64 for name, repository in REPOSITORIES.items()}
        expected = upgrade_images(old, new, "4.9.0-r5", "4.9.0-r5")
        self.assertEqual(expected, {"core": old["core"], "backend": new["backend"], "portal": new["portal"]})
        self.assertNotEqual(old["core"], new["core"])
        self.assertEqual(upgrade_images(old, new, "4.9.0-r4", "4.9.0-r5"), new)
        for missing in (None, "", "4.9.0", "latest"):
            with self.subTest(missing=missing), self.assertRaisesRegex(RuntimeError, "invalid core revision"):
                upgrade_images(old, new, missing, missing)

    def test_published_upgrade_baseline_uses_versions_not_api_order(self):
        releases = [{"tag_name": tag} for tag in ("v0.9b", "v0.97.2b", "v0.98b", "v0.97.11b", "v0.99b", "other")]
        releases.append({"tag_name": "v0.97.12b", "draft": True})
        self.assertEqual(published_baseline(releases, "0.98b"), "0.97.11b")
        self.assertEqual(published_baseline(releases[::-1], "0.98b"), "0.97.11b")

    def test_predecessor_metadata_needs_no_anonymous_api_calls(self):
        refs = {role: repo + "@sha256:" + "1" * 64 for role, repo in REPOSITORIES.items()}
        base = "https://github.com/The333tech/The333-bgp/releases/download/v1.0b/"
        name = "the333-bgp-v1.0b.tar.gz"
        files = {name: b"archive", "update-manifest.json": json.dumps({
            "versions": [{"version": "1.0b", "images": refs}]}).encode()}
        release = {"tag_name": "v1.0b", "assets": [
            {"name": file, "browser_download_url": base + file, "digest": "sha256:" + hashlib.sha256(data).hexdigest()}
            for file, data in files.items()]}
        with tempfile.TemporaryDirectory() as tmp, patch("delivery_smoke.fetch") as download:
            for invalid in ([], [dict(release, draft=True)], [release, release]):
                with self.assertRaisesRegex(RuntimeError, "one published predecessor"):
                    verified_previous("1.0b", Path(tmp), invalid)
            download.assert_not_called()
            download.side_effect = lambda url: files[url.removeprefix(base)]
            self.assertEqual(verified_previous("1.0b", Path(tmp), [release]), (Path(tmp) / name, refs))
            self.assertEqual(download.call_count, 2)
            files[name] = b"corrupt"
            with self.assertRaisesRegex(RuntimeError, "checksum mismatch"):
                verified_previous("1.0b", Path(tmp), [release])
            release["assets"][0]["browser_download_url"] = "https://other.invalid/file"
            with self.assertRaisesRegex(RuntimeError, "unexpected published asset URL"):
                verified_previous("1.0b", Path(tmp), [release])

    def test_upgrade_with_only_one_published_release(self):
        releases = [{"tag_name": "v0.97b"}]
        for target in ("0.97.1b", "0.97", "0.98b", "9000.1b"):
            self.assertEqual(published_baseline(releases, target), "0.97b")
        for items in ([], releases):
            with self.assertRaisesRegex(RuntimeError, "no published predecessor"):
                published_baseline(items, "0.97b")

    def test_destructive_test_is_disabled_on_normal_hosts(self):
        for environment in ({}, {"GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "self-hosted"}):
            with self.subTest(environment=environment), patch.dict(os.environ, environment, clear=True):
                with patch("delivery_smoke.run") as command, self.assertRaisesRegex(RuntimeError, "disposable GitHub-hosted"):
                    DeliverySmoke(argparse.Namespace())
                command.assert_not_called()

    def test_only_complete_immutable_project_images_are_allowed(self):
        refs = {name: repository + "@sha256:" + "a" * 64 for name, repository in REPOSITORIES.items()}
        self.assertEqual(validate_refs(refs), refs)
        for wrong in ({}, {**refs, "backend": "untrusted/backend:latest"}, {**refs, "portal": refs["portal"].replace("a" * 64, "a" * 63)}):
            with self.assertRaises(RuntimeError):
                validate_refs(wrong)

    def test_download_helper_refuses_plaintext_without_network_request(self):
        with patch("urllib.request.urlopen") as request, self.assertRaisesRegex(RuntimeError, "HTTPS"):
            fetch("http://localhost/release.tar.gz")
        request.assert_not_called()

    def test_https_fixture_requires_tls_12_without_external_side_effects(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = object.__new__(DeliverySmoke)
            fixture.temp = Path(directory)
            fixture.public = fixture.temp / "public"
            fixture.public.mkdir()
            fixture.ca = fixture.temp / "trusted.crt"
            with patch("delivery_smoke.run"), patch("delivery_smoke.http.server.ThreadingHTTPServer"), \
                    patch("delivery_smoke.threading.Thread"), patch("delivery_smoke.ssl.SSLContext") as contexts:
                fixture.tls_fixture()
            contexts.assert_called_once_with(ssl.PROTOCOL_TLS_SERVER)
            self.assertEqual(contexts.return_value.minimum_version, ssl.TLSVersion.TLSv1_2)
            contexts.return_value.load_cert_chain.assert_called_once_with(fixture.temp / "ca.crt", fixture.temp / "ca.key")

    @unittest.skipUnless(os.name == "posix", "archive helper invokes host python3")
    def test_fixture_changes_are_confined_to_temporary_archives(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            original = root / "base"
            original.mkdir()
            (original / "VERSION").write_text("0.92b\n")
            (original / "keep.txt").write_text("distribution content\n")
            archive = root / "base.tar.gz"
            with tarfile.open(archive, "w:gz") as output:
                output.add(original, arcname="The333")
            refs = {name: repository + "@sha256:" + "a" * 64 for name, repository in REPOSITORIES.items()}
            candidate = candidate_archive(root / "candidate", refs, "9000.2b", broken=True, base_archive=archive)
            result = root / "result"
            extract(candidate, result)
            self.assertEqual((result / "VERSION").read_text(), "9000.2b\n")
            self.assertEqual((original / "VERSION").read_text(), "0.92b\n")
            self.assertEqual((result / "keep.txt").read_text(), "distribution content\n")
            self.assertEqual(json.loads((result / "update-manifest.json").read_text())["versions"][0]["images"], refs)
            self.assertEqual(json.loads((result / "docker-compose.portal.yml").read_text())["services"]["the333-portal"]["entrypoint"], ["/__the333_delivery_missing_entrypoint"])

    @unittest.skipUnless(os.name == "posix", "archive helper invokes host python3")
    def test_release_gate_checks_all_assets_and_uses_the_exact_archive(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "source"
            source.mkdir()
            version = "0.93b"
            refs = {name: repository + "@sha256:" + "a" * 64 for name, repository in REPOSITORIES.items()}
            manifest = json.dumps({"versions": [{"version": version, "images": refs}]})
            (source / "VERSION").write_text(version)
            (source / "update-manifest.json").write_text(manifest)
            assets = root / "assets"
            assets.mkdir()
            archive = assets / f"the333-bgp-v{version}.tar.gz"
            with tarfile.open(archive, "w:gz") as output:
                output.add(source, arcname="release")
            (assets / "update-manifest.json").write_text(manifest)
            (assets / "the333-bgp.spdx.json").write_text("{}")
            sums = assets / "SHA256SUMS"
            sums.write_text("\n".join(f"{hashlib.sha256(item.read_bytes()).hexdigest()}  {item.name}" for item in sorted(assets.iterdir())))
            self.assertEqual(verify_release_assets(assets, refs, version, root / "verified"), archive)
            wrong_refs = {**refs, "core": refs["core"].replace("a" * 64, "b" * 64)}
            with self.assertRaisesRegex(RuntimeError, "images differ"):
                verify_release_assets(assets, wrong_refs, version, root / "wrong-images")
            (assets / "the333-bgp.spdx.json").write_text("corrupt")
            with self.assertRaisesRegex(RuntimeError, "checksum mismatch"):
                verify_release_assets(assets, refs, version, root / "wrong-checksum")
