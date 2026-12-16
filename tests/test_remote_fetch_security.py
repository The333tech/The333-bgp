import os
import time
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx2 as httpx
from fastapi import HTTPException


os.environ.setdefault("WEB_PASSWORD", "unit-test-password")

import app.main as main  # noqa: E402


class FakeNetworkStream:
    def __init__(self, address: str) -> None:
        self.address = address

    def get_extra_info(self, name: str) -> tuple[str, int] | None:
        if name == "server_addr":
            return self.address, 443
        return None


def response_with_peer(
    status_code: int,
    *,
    content: bytes = b"",
    headers: dict[str, str] | None = None,
    peer: str = "93.184.216.34",
) -> httpx.Response:
    return httpx.Response(
        status_code,
        content=content,
        headers=headers,
        extensions={"network_stream": FakeNetworkStream(peer)},
    )


class RemoteUrlValidationTests(unittest.TestCase):
    def test_only_https_without_credentials_is_allowed(self) -> None:
        for unsafe in (
            "http://example.com/list.txt",
            "https://user:password@example.com/list.txt",
            "https://localhost/list.txt",
            "https://127.0.0.1/list.txt",
            "https://169.254.169.254/latest/meta-data",
        ):
            with self.subTest(url=unsafe), self.assertRaises(ValueError):
                main.validate_remote_url(unsafe)

    def test_hostname_resolving_to_private_address_is_rejected(self) -> None:
        with patch.object(
            main.socket,
            "getaddrinfo",
            return_value=[(2, 1, 6, "", ("192.168.1.10", 443))],
        ):
            with self.assertRaisesRegex(ValueError, "non-public"):
                main.validate_remote_url("https://source.example/list.txt")

    def test_public_ip_is_allowed(self) -> None:
        hostname, port, addresses = main.validate_remote_url("https://8.8.8.8/list.txt")

        self.assertEqual(hostname, "8.8.8.8")
        self.assertEqual(port, 443)
        self.assertEqual(addresses, {"8.8.8.8"})

    def test_connected_private_peer_is_rejected(self) -> None:
        response = response_with_peer(200, peer="10.0.0.1")

        with self.assertRaisesRegex(RuntimeError, "non-public"):
            main.validate_remote_response_peer(response)

    def test_remote_geoip_lines_use_common_route_policy(self) -> None:
        self.assertIsNone(main.normalize_geoip_prefix_line("0.0.0.0/0"))
        self.assertIsNone(main.normalize_geoip_prefix_line("192.168.1.0/24"))
        self.assertEqual(
            str(main.normalize_geoip_prefix_line("IP-CIDR,8.8.8.0/24")),
            "8.8.8.0/24",
        )

    def test_source_configuration_rejects_plain_http(self) -> None:
        with self.assertRaises(HTTPException) as raised:
            main.validate_sources_config(
                [
                    {
                        "name": "unsafe-source",
                        "type": "url",
                        "enabled": False,
                        "url": "http://example.com/list.txt",
                    }
                ]
            )

        self.assertEqual(raised.exception.status_code, 400)


class RemoteFetchTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.cache_dir = Path(self.temp_dir.name)
        self.real_client = httpx.Client

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def client_factory(self, handler: object):
        transport = httpx.MockTransport(handler)

        def factory(**kwargs: object) -> httpx.Client:
            return self.real_client(transport=transport, follow_redirects=False, trust_env=False)

        return factory

    def public_dns(self, *args: object, **kwargs: object) -> list[tuple[object, ...]]:
        return [(2, 1, 6, "", ("93.184.216.34", 443))]

    def test_response_size_limit_is_enforced(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            return response_with_peer(200, content=b"x" * 32)

        with (
            patch.object(main, "REMOTE_FETCH_CACHE_DIR", self.cache_dir),
            patch.object(main.socket, "getaddrinfo", side_effect=self.public_dns),
            patch.object(main.httpx, "Client", side_effect=self.client_factory(handler)),
        ):
            with self.assertRaisesRegex(RuntimeError, "size limit"):
                main.fetch_remote_text(
                    "https://source.example/list.txt",
                    max_bytes=16,
                    use_cache=False,
                )

    def test_redirect_to_private_address_is_rejected_before_second_request(self) -> None:
        requests: list[str] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(str(request.url))
            return response_with_peer(
                302,
                headers={"location": "https://127.0.0.1/internal"},
            )

        with (
            patch.object(main, "REMOTE_FETCH_CACHE_DIR", self.cache_dir),
            patch.object(main.socket, "getaddrinfo", side_effect=self.public_dns),
            patch.object(main.httpx, "Client", side_effect=self.client_factory(handler)),
        ):
            with self.assertRaises(ValueError):
                main.fetch_remote_text("https://source.example/list.txt", use_cache=False)

        self.assertEqual(requests, ["https://source.example/list.txt"])

    def test_verified_cache_is_used_after_transient_failure(self) -> None:
        payload = b"1.1.1.0/24\n"

        def success(request: httpx.Request) -> httpx.Response:
            return response_with_peer(200, content=payload, headers={"content-type": "text/plain"})

        def failure(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("simulated outage", request=request)

        common_patches = (
            patch.object(main, "REMOTE_FETCH_CACHE_DIR", self.cache_dir),
            patch.object(main.socket, "getaddrinfo", side_effect=self.public_dns),
        )

        with common_patches[0], common_patches[1], patch.object(
            main.httpx,
            "Client",
            side_effect=self.client_factory(success),
        ):
            text_value, fresh_meta = main.fetch_remote_text("https://source.example/list.txt")

        with (
            patch.object(main, "REMOTE_FETCH_CACHE_DIR", self.cache_dir),
            patch.object(main.socket, "getaddrinfo", side_effect=self.public_dns),
            patch.object(main.httpx, "Client", side_effect=self.client_factory(failure)),
        ):
            cached_text, cached_meta = main.fetch_remote_text("https://source.example/list.txt")

        self.assertEqual(text_value, payload.decode())
        self.assertEqual(cached_text, text_value)
        self.assertFalse(fresh_meta["cache_hit"])
        self.assertTrue(cached_meta["cache_hit"])
        self.assertTrue(cached_meta["stale"])

    def serve(self, *bodies):
        responses = iter(bodies)

        def handler(request):
            body = next(responses)
            if body is None:
                raise httpx.ConnectError("offline", request=request)
            return response_with_peer(200, content=body, headers={"content-type": "text/plain"})

        self.enterContext(patch.object(main, "REMOTE_FETCH_CACHE_DIR", self.cache_dir))
        self.enterContext(patch.object(main.socket, "getaddrinfo", side_effect=self.public_dns))
        self.enterContext(patch.object(main.httpx, "Client", side_effect=self.client_factory(handler)))
        return {"name": "feed", "enabled": True, "type": "url", "url": "https://source.example/list"}

    def test_freshness_changes_only_with_successful_content_changes(self):
        source = self.serve(b"1.1.1.1", b"1.1.1.1", None, b"8.8.8.8")
        url = source["url"]
        self.assertIsNone(main.source_freshness(url))
        with patch.object(main, "now_iso", return_value="2026-12-01T10:00:00+00:00"):
            main.collect_one_source(source)
        first = main.source_freshness(url)
        with patch.object(main, "now_iso", return_value="2026-12-02T10:00:00+00:00"):
            main.collect_one_source(source)
        second = main.source_freshness(url)
        self.assertEqual(second["unchanged_since"], first["fetched_at"])
        self.assertNotEqual(second["fetched_at"], first["fetched_at"])
        main.collect_one_source(source)
        self.assertEqual(main.source_freshness(url), second)
        with patch.object(main, "now_iso", return_value="2026-12-03T10:00:00+00:00"):
            main.collect_one_source(source)
        third = main.source_freshness(url)
        self.assertNotEqual(third["unchanged_since"], first["fetched_at"])
        self.assertEqual(third["unchanged_since"], third["fetched_at"])
        self.assertEqual(set(third), {"fetched_at", "unchanged_since", "last_modified"})

    def test_invalid_list_preserves_validated_cache_without_refreshing_it(self):
        invalid = [b"", b"# no routes", b"10.0.0.0/8", b"<html>8.8.8.8</html>",
                   b"<!DOCTYPE html>\n8.8.8.8\n", b"Error: client IP 8.8.8.8", None]
        source = self.serve(b"# header\n1.1.1.0/24 # comment\nIP-CIDR,9.9.9.9/32,no-resolve\n",
                            *invalid, b"8.8.4.4")
        original, initial = main.collect_one_source(source)
        self.assertEqual(set(map(str, original)), {"1.1.1.0/24", "9.9.9.9/32"})
        paths = main.remote_fetch_cache_paths(source["url"])
        before = [p.read_bytes() for p in paths]
        for body in invalid:
            with self.subTest(body=body):
                result, stat = main.collect_one_source(source)
                self.assertEqual(result, original)
                self.assertTrue(stat["cache_hit"] and stat["stale"])
                self.assertEqual(stat["provenance"]["fetched_at"], initial["provenance"]["fetched_at"])
                self.assertEqual([p.read_bytes() for p in paths], before)
        result, stat = main.collect_one_source(source)
        self.assertFalse(stat["cache_hit"])
        self.assertEqual(list(map(str, result)), ["8.8.4.4/32"])

    def test_unusable_list_no_cache_or_expired_cache_blocks_collection(self):
        html = b"<div>8.8.4.4</div>"
        source = self.serve(html, b"8.8.8.8", html)
        for expired in (False, True):
            if expired:
                main.collect_one_source(source)
            seconds = main.REMOTE_FETCH_CACHE_GRACE_SECONDS + 1 if expired else 0
            with patch.object(main.time, "time", return_value=time.time() + seconds):
                prefixes, meta = main.collect_static_prefixes_from_sources([source])
            self.assertFalse(prefixes)
            self.assertTrue(meta["source_stats"][0]["error"])
            with self.assertRaisesRegex(main.RoutePolicyReviewRequired, "IPv4"):
                main.validate_route_collection_health(meta, {})

    def test_legacy_html_cache_with_matching_hash_is_not_a_route_list(self):
        source = self.serve(None)
        body = b"<p>8.8.8.8</p>"
        main.write_remote_fetch_cache(source["url"], body, {
            "requested_url": source["url"], "sha256": main.hashlib.sha256(body).hexdigest(),
            "fetched_at": main.now_iso(), "bytes": len(body),
        })
        prefixes, stat = main.collect_one_source(source)
        self.assertFalse(prefixes)
        self.assertTrue(stat["error"])

    def test_preview_does_not_replace_cache_and_reports_fallback(self):
        source = self.serve(b"1.1.1.1", b"8.8.8.8", b"<b>9.9.9.9</b>", None)
        main.collect_one_source(source)
        with patch.object(main, "read_sources_config", return_value=[source]), patch.object(main, "read_lines", return_value=[]):
            preview = main.preview_source_by_name("feed")
            self.assertEqual(preview["summary"]["first_20"], ["8.8.8.8/32"])
            fallback = main.preview_source_by_name("feed")
            self.assertTrue(fallback["stat"]["cache_hit"])
            self.assertTrue(fallback["safety"]["warnings"])
        routes, _ = main.collect_one_source(source)
        self.assertEqual(list(map(str, routes)), ["1.1.1.1/32"])

    def test_invalid_module_data_cannot_replace_valid_records(self):
        source = self.serve(b"include:child", b"<body>\nwrong.example\n</body>",
                            b"8.8.8.0/24", b"<div>\n1.1.1.1\n</div>",
                            b'{"prefixes":[{"ipv4Prefix":"9.9.9.9/32"}]}', b'{"prefixes":[]}')
        for read in (main.read_geosite_plain_text, main.read_geoip_plain_text):
            original, meta = read(source)
            self.assertFalse(meta["error"])
            restored, status = read(source)
            self.assertTrue(status["provenance"]["stale"])
            self.assertEqual(restored, original)
        original, _ = main.collect_ipranges_json_provider(source)
        restored, stat = main.collect_ipranges_json_provider(source)
        self.assertTrue(original)
        self.assertEqual(restored, original)
        self.assertTrue(stat["source"]["provenance"]["stale"])

    def test_json_is_decoded_before_cache_replacement(self):
        source = self.serve(b'{"ok":true}', b'{"ok":', None)
        for stale in (False, True, True):
            data, metadata = main.fetch_remote_json(source["url"])
            self.assertEqual(data, {"ok": True})
            self.assertEqual(metadata["stale"], stale)

    def test_corrupted_cache_is_not_used(self) -> None:
        url = "https://source.example/list.txt"
        body_path, metadata_path = main.remote_fetch_cache_paths(url)

        with patch.object(main, "REMOTE_FETCH_CACHE_DIR", self.cache_dir):
            body_path, metadata_path = main.remote_fetch_cache_paths(url)
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            body_path.write_bytes(b"tampered")
            metadata_path.write_text(
                '{"requested_url":"https://source.example/list.txt",'
                '"sha256":"invalid","fetched_at":"2026-07-03T00:00:00+00:00"}',
                encoding="utf-8",
            )
            cached = main.read_remote_fetch_cache(url, 1024)

        self.assertIsNone(cached)


if __name__ == "__main__":
    unittest.main()
