"""Run only in an isolated, network-less QA container with an empty tmpfs at /data."""
import asyncio
import json
import os
import socket
import subprocess
import sys
import time
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch


def wait(check, timeout=30):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if check():
            return
        time.sleep(.2)
    raise RuntimeError("GoBGP readiness timeout")


def start(stack, binary, number):
    other = 3 - number
    cfg = Path(f"/tmp/offline-{number}.toml")
    cfg.write_text(f"""[global.config]
as = {64510 + number}
router-id = "192.0.2.{number}"
port = {1179 if number == 1 else -1}
[[neighbors]]
[neighbors.config]
neighbor-address = "127.0.0.{other}"
peer-as = {64510 + other}
admin-down = {str(number == 1).lower()}
[neighbors.transport.config]
local-address = "127.0.0.{number}"
remote-port = 1179
passive-mode = {str(number == 1).lower()}
[neighbors.timers.config]
connect-retry = 1
""")
    proc = stack.enter_context(subprocess.Popen(
        [binary, "--api-hosts", f"127.0.0.1:5005{number}", "-f", str(cfg), "-l", "error"]))
    stack.callback(proc.terminate)


def exercise(case, binary):
    if (case not in {"empty", "paused", "dns", "http"} or not __debug__
            or {name for _, name in socket.if_nameindex()} != {"lo"}
            or not any(line.split()[1:3] == ["/data", "tmpfs"] for line in Path("/proc/mounts").read_text().splitlines())
            or any(Path("/data").iterdir())):
        raise RuntimeError("Requires --network none and an empty disposable tmpfs at /data")
    os.environ.update(WEB_PASSWORD="offline-fixture", PEER_ADDRESS="127.0.0.2",
                      GOBGP_API_HOST="127.0.0.1", GOBGP_API_PORT="50051", BGP_NEXTHOP="192.0.2.1",
                      SERVICE_ROUTES_ENABLED="false", SERVICE_DNS_RESOLVE_RETRIES="1")
    import app.main as m

    feed = [f"11.1.{i}.0/24" for i in range(0, 20, 2)]
    old = feed + ["11.2.0.1/32"]
    m.write_json_atomic(m.SOURCES_FILE, [
        {"type": "url", "url": "https://feed.invalid/list", "name": "http", "enabled": True},
        {"type": "static", "manual_entries": ["entry.invalid"], "name": "dns", "enabled": True},
    ])
    if case != "empty":
        m.write_last_good_snapshot(old, {})
        snapshot = m.read_json(m.LAST_GOOD_SNAPSHOT_FILE, {})
        snapshot["updated_at"] = "2021-01-01T00:00:00+00:00"
        m.write_json_atomic(m.LAST_GOOD_SNAPSHOT_FILE, snapshot)
    if case == "paused":
        m.write_publication_control("paused", True, [m.PEER_ADDRESS])

    available = set()

    def fetch(url, parse, **kwargs):
        if "http" not in available:
            raise TimeoutError("fixture offline")
        body = "\n".join(feed)
        return parse(body), {"cache_hit": False, "stale": False, "bytes": len(body)}

    def resolve(*args):
        if "dns" not in available:
            raise TimeoutError("fixture offline")
        return {"11.2.0.2"}

    def cycle():
        # One real scheduler iteration, without waiting the retry interval.
        with patch.object(m.asyncio, "sleep", side_effect=asyncio.CancelledError):
            try:
                asyncio.run(m.auto_update_loop())
            except asyncio.CancelledError:
                pass

    route = {"enabled": True, "interval_minutes": 60}
    with ExitStack() as stack:
        stack.enter_context(patch.object(m, "read_runtime_settings", return_value={"route_auto_update": route}))
        stack.enter_context(patch.object(m, "refresh_auto_service_sources"))
        stack.enter_context(patch.object(m, "_fetch_remote", side_effect=fetch))
        stack.enter_context(patch.object(m.dns_resolver, "resolve_ipv4", side_effect=resolve))
        started = time.monotonic()
        start(stack, binary, 1)
        start(stack, binary, 2)
        wait(m.gobgp_ready)
        asyncio.run(m.startup_update_once())
        status = m.read_json(m.STATUS_FILE, {})
        if case in {"empty", "paused"}:
            cycle()
            assert not m.gobgp_current_prefixes() and m.gobgp_peer_inventory()[m.PEER_ADDRESS] == 2
            if case == "paused":
                assert m.read_publication_control()["mode"] == "paused"
                assert m.route_schedule_status(route)["schedule_state"] == "paused"
            else:
                assert status["mode"] == "startup_unconfigured" and not status["startup_restore"]
                assert status["startup_restore_ok"] is None
                assert not m.LAST_GOOD_SNAPSHOT_FILE.exists()
        else:
            assert status["startup_restore_ok"] and status["startup_restore"]
            wait(lambda: m.gobgp_session_summary()["established"] == 1)
            saved = m.LAST_GOOD_SNAPSHOT_FILE.read_bytes()
            for phase in ("offline", case):
                available.add(phase)
                cycle()
                retry = m.route_schedule_status(route)
                assert retry["schedule_state"] == "retry" and retry["next_run_at"], retry
                assert m.LAST_GOOD_SNAPSHOT_FILE.read_bytes() == saved and m.gobgp_current_prefixes() == set(old)
                assert m.gobgp_session_summary()["established"] == 1
                m.ROUTE_SCHEDULE.retry = 0  # advance the simulated retry window
            available.update({"dns", "http"})
            cycle()
            assert m.route_schedule_status(route)["schedule_state"] == "scheduled"
            assert m.gobgp_current_prefixes() == set(feed + ["11.2.0.2/32"])
            assert json.loads(m.api_get_sources().body)["trends"]["http"]["accepted"] == len(feed)
            assert m.route_lookup_evidence(m.route_lookup_snapshot(history=True), None, [],
                                           ["11.2.0.1"], None)[0][0]["comparison"]["coverage"] == "lost"
            wait(lambda: "11.2.0.2/32" in subprocess.check_output(
                ["gobgp", "-p", "50052", "global", "rib", "-a", "ipv4"], text=True, timeout=5))
        print(json.dumps({"case": case, "seconds": round(time.monotonic() - started, 2),
                          "routes": len(m.gobgp_current_prefixes()), "peers": m.gobgp_session_summary()["established"]}))


if __name__ == "__main__":
    exercise(*sys.argv[1:])
