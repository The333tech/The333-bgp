#!/usr/bin/env python3
"""Offline runtime check in a disposable, resource-limited Docker-in-Docker engine.

Not an installer/update test or a complete Linux VM memory measurement.
Requires locally built images and an explicitly selected local DinD image.
"""

import argparse
import json
import secrets
import subprocess
import tempfile
import time
import uuid
from pathlib import Path


LABEL = "org.the333.resource-test"


def run(*args, timeout=300):
    result = subprocess.run(["docker", *map(str, args)], capture_output=True, text=True, timeout=timeout)
    if result.returncode:
        raise RuntimeError(f"Docker operation failed: {args[0]}: {result.stderr[-2000:]}")
    return result.stdout.strip()


def wait_until(check, seconds=120):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            if check():
                return
        except RuntimeError:
            pass
        time.sleep(2)
    raise RuntimeError("Runtime readiness deadline exceeded")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for image in ("core", "backend", "portal", "engine"):
        parser.add_argument(f"--{image}-image", required=True)
    parser.add_argument("--prefixes", type=int, default=1024)
    args = parser.parse_args()
    if not 1 <= args.prefixes <= 30000:
        parser.error("--prefixes must be between 1 and 30000")
    # Resolve local IDs first; this test never pulls images or publishes host ports.
    images = {kind: run("image", "inspect", getattr(args, f"{kind}_image"), "--format", "{{.Id}}")
              for kind in ("core", "backend", "portal", "engine")}
    name = "the333-resource-test-" + uuid.uuid4().hex[:12]
    token = uuid.uuid4().hex
    created = False

    def inner(*command, timeout=300):
        return run("exec", name, "docker", *command, timeout=timeout)

    def backend(code, timeout=300):
        return inner("exec", "the333-bgp-backend", "python", "-c", code, timeout=timeout)

    try:
        run("run", "--pull=never", "-d", "--name", name, "--label", f"{LABEL}={token}",
            "--privileged", "--network", "none", "--cpus", "1", "--memory", "1g", "--memory-swap", "1g",
            "--pids-limit", "1024", "-e", "DOCKER_TLS_CERTDIR=", images["engine"], "--storage-driver=vfs")
        created = True
        wait_until(lambda: bool(inner("info", "--format", "{{.ServerVersion}}")))
        limits = run("exec", name, "sh", "-c", "cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/cpu.max").splitlines()
        if limits != ["1073741824", "100000 100000"]:
            raise RuntimeError(f"Unexpected cgroup v2 limits: {limits}")
        run("exec", name, "mkdir", "-p", "/qa")
        with tempfile.TemporaryDirectory(prefix="the333-resource-") as temporary:
            root = Path(temporary)
            archive = root / "images.tar"
            run("image", "save", "-o", archive, *sorted(set(images[kind] for kind in ("core", "backend", "portal"))))
            run("cp", archive, f"{name}:/qa/images.tar")
            inner("load", "-i", "/qa/images.tar")
            run("exec", name, "rm", "/qa/images.tar")
            archive.unlink()
            data = root / "data"
            config = root / "config"
            data.mkdir()
            config.mkdir()
            prefixes = [f"11.{(index * 2) // 256}.{(index * 2) % 256}.0/24" for index in range(args.prefixes)]
            (data / "sources.json").write_text(json.dumps([
                {"name": "resource-fixture", "type": "static", "enabled": True, "prefixes": prefixes}
            ]), encoding="utf-8")
            run("cp", data, f"{name}:/qa/data")
            run("cp", config, f"{name}:/qa/config")
        run("exec", name, "mkdir", "-p", "/qa/data/gobgp-state", "/qa/sessions")
        run("exec", name, "chown", "-R", "1000:1000", "/qa")
        inner("network", "create", "--internal", "resource-test")
        common = ["run", "--pull=never", "-d", "--network", "resource-test", "--init", "--user", "1000:1000",
                  "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--tmpfs", "/tmp:mode=1777"]
        inner(*common, "--name", "the333-gobgp-core", "--memory", "512m", "-v", "/qa/data/gobgp-state:/state",
              "-e", "ROUTER_ID=127.0.0.1", "-e", "PEER_ADDRESS=192.0.2.1", "-e", "PEER_AS=64513", images["core"])
        inner(*common, "--name", "the333-bgp-backend", "--memory", "768m", "-v", "/qa/data:/data",
              "-v", "/qa/config:/config:ro", "-v", "/qa/sessions:/sessions", "-e", "AUTH_SESSION_FILE=/sessions/sessions.sqlite3",
              "-e", f"WEB_PASSWORD={secrets.token_urlsafe(32)}", "-e", "AUTO_UPDATE=false", "-e", "SYSTEM_BACKUP_AUTO_ENABLED=false",
              "-e", "SERVICE_ROUTES_ENABLED=false", "-e", "PEER_ADDRESS=192.0.2.1", "-e", "PEER_AS=64513",
              "-e", "GOBGP_API_HOST=the333-gobgp-core", "-e", "GOBGP_API_PORT=50051",
              "-e", "GOBGP_GENERATION_FILE=/data/gobgp-state/gobgp_generation", images["backend"])
        inner(*common, "--name", "the333-portal", "--memory", "256m", "--tmpfs", "/var/cache/nginx:uid=1000,gid=1000",
              "--tmpfs", "/var/run:uid=1000,gid=1000", images["portal"])
        wait_until(lambda: backend("import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8088/health', timeout=3).status)") == "200")
        wait_until(lambda: "<!doctype html>" in inner("exec", "the333-portal", "wget", "-qO-", "http://127.0.0.1:8080/").lower())
        started = time.monotonic()
        result = json.loads(backend("import json; import app.main as m; r=m.update_now(); print(json.dumps({'ok': r['ok'], 'count': r['prefix_summary']['count']}))", timeout=900))
        if result != {"ok": True, "count": args.prefixes}:
            raise RuntimeError("Route publication did not produce the expected fixture")
        backup = json.loads(backend("import json; import app.main as m; print(json.dumps(m.create_system_backup(trigger='manual')))"))
        if not backup.get("backup_name"):
            raise RuntimeError("Backup was not created")
        inner("restart", "the333-gobgp-core")
        wait_until(lambda: backend(f"import app.main as m; print(m.gobgp_rib_count() == {args.prefixes})") == "True", seconds=300)
        services = ("the333-portal", "the333-bgp-backend", "the333-gobgp-core")

        def boot_without_wan():
            inner("stop", *services)
            inner("start", *reversed(services))
            wait_until(lambda: backend("import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8088/health', timeout=3).status)") == "200")
            wait_until(lambda: "<!doctype html>" in inner("exec", "the333-portal", "wget", "-qO-", "http://127.0.0.1:8080/").lower())

        boot_without_wan()
        wait_until(lambda: backend(f"import app.main as m; print(len(m.gobgp_current_prefixes()) == {args.prefixes} "
                                   "and m.read_json(m.STATUS_FILE, {}).get('startup_restore_ok') is True)") == "True", seconds=300)
        backend("import app.main as m; assert m.pause_publication()['mode'] == 'paused'")
        boot_without_wan()
        backend("import app.main as m; assert m.publication_is_paused() and not m.gobgp_current_prefixes(); "
                "assert m.gobgp_peer_inventory() == {'192.0.2.1': 2}")
        backend("import json; import zipfile; import app.main as m; "
                "s=m.read_json(m.LAST_GOOD_SNAPSHOT_FILE, {}); assert s.get('origins'); "
                "p=next(m.SYSTEM_BACKUP_DIR.glob('*.zip')); "
                "z=zipfile.ZipFile(p); assert z.testzip() is None; "
                "assert any(n.endswith('last_good_route_snapshot.json') for n in z.namelist())")
        states = [json.loads(inner("inspect", container, "--format", "{{json .State}}"))
                  for container in ("the333-gobgp-core", "the333-bgp-backend", "the333-portal")]
        events = run("exec", name, "cat", "/sys/fs/cgroup/memory.events")
        if any(not state["Running"] or state["OOMKilled"] for state in states) or "oom_kill 0" not in events.splitlines():
            raise RuntimeError("Runtime stopped or an OOM kill occurred")
        current = int(run("exec", name, "cat", "/sys/fs/cgroup/memory.current"))
        peak_text = run("exec", name, "sh", "-c", "cat /sys/fs/cgroup/memory.peak 2>/dev/null || true")
        peak = int(peak_text) if peak_text.isdecimal() else None
        print(json.dumps({"ok": True, "cpu": 1, "memory_limit_bytes": 1024**3, "memory_peak_bytes": peak,
                          "memory_current_bytes": current,
                          "prefixes": args.prefixes, "runtime_seconds": round(time.monotonic() - started, 1),
                          "images": images, "checks": ["health", "portal", "publication", "backup", "core-restart-restore",
                                                      "offline-cold-restore", "offline-cold-pause", "no-oom"],
                          "scope": "containers-and-nested-docker-not-complete-linux-vm"}, indent=2))
    finally:
        if created:
            owner = run("inspect", name, "--format", '{{index .Config.Labels "' + LABEL + '"}}')
            if owner != token:
                raise RuntimeError("Refusing to remove an unowned test container")
            run("rm", "-fv", name)


if __name__ == "__main__":
    main()
