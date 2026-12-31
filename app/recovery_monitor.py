"""Health/recovery loop inside the host updater, independent of the portal."""
import fcntl
import os
import re
import time
from pathlib import Path

from app import lan_recovery as lan
from app.maintenance import (ACTIVE_STATUSES, LAN_HISTORY, MaintenanceBusy, mutation_lease,
                             read_state, recovery_history, write_json, write_state)
from app.update_runner import timestamp, verify_images

STARTUP_WINDOW = 420


def require_manual(directory: Path, state: dict) -> tuple[str, list]:
    now = timestamp()
    state.update(status="recovery_required", ok=False, updated_at=now,
                 finished_at=now, failure={"code": "activation_interrupted"})
    write_state(directory, state)
    return "manual", []


def record(directory: Path, code: str, actions: list[str]) -> None:
    events = recovery_history(directory)
    if events and events[-1]["code"] == code and not actions:
        return
    events.append({"code": code, "actions": list(dict.fromkeys(actions)), "time": timestamp()})
    write_json(directory, LAN_HISTORY, {"events": events[-20:]})
    print("[host-updater] LAN:", code, *actions, flush=True)


def check(project: Path, address: str, tls: bool, token: str):
    directory = project / "runtime" / "operations"
    specs = lan.endpoints(project, tls)

    def probe():
        return lan.check_bgp(address, tls, token)

    def change(*args):
        # Do not delay an update for read-only health probes. Serialize actual repairs.
        with mutation_lease(directory):
            lan.docker(*args)

    if read_state(directory).get("status") not in ACTIVE_STATUSES:
        return lan.check_group(specs, address, probe, change=change)

    with (directory / "runner.lock").open("rb") as owner, (directory / "writes.lock").open("rb") as gate:
        fcntl.flock(owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
        fcntl.flock(gate, fcntl.LOCK_EX | fcntl.LOCK_NB)
        state = read_state(directory)
        if state.get("status") not in ACTIVE_STATUSES:
            return "busy", []
        if state.get("status") != "running" or state.get("controller_holds_locks") is not True:
            return "manual", []
        # Both controller and parent have gone. Do not retry an installation or
        # infer success from VERSION alone if any application files may have changed.
        previous = (project / "VERSION").read_text(encoding="utf-8").strip()
        stage = state.get("stage")
        if (stage not in ("preflight", "download", "preloading", "backup")
                or state.get("mutated") is not False or not previous
                or state.get("previous_version") != previous
                or not re.fullmatch(r"[a-f0-9]{32}", str(state.get("request_id", "")))):
            return require_manual(directory, state)
        if not lan.address_ready(address):
            return "address", []
        if "recovery_since" not in state:
            state["recovery_since"] = int(time.time())
            write_state(directory, state)
        since = state["recovery_since"]
        if type(since) is not int:
            return require_manual(directory, state)
        overdue = time.time() - since >= STARTUP_WINDOW
        try:
            verify_images(project, previous)
        except RuntimeError:
            return require_manual(directory, state) if overdue else ("images", [])
        marker = state.get("backup_container", "") if stage == "backup" else ""
        code, actions = lan.check_group(specs, address, probe, backup=marker)
        if code in {"ready", "paused"}:
            try:
                verify_images(project, previous)
            except RuntimeError:
                return require_manual(directory, state)
            now = timestamp()
            state.pop("backup_container", None)
            state.update(status="failed", stage="verified_recovery", ok=False, updated_at=now,
                         finished_at=now, failure={"code": "update_interrupted"})
            state["history"] = (state.get("history", []) + [{"stage": state["stage"], "time": now}])[-30:]
            write_state(directory, state)
            actions.append("verified")
        elif overdue:
            return require_manual(directory, state)
        return code, actions


def monitor(project: Path) -> None:
    directory = project / "runtime" / "operations"
    address = os.getenv("THE333_BIND_IP") or os.getenv("ROUTER_ID", "")
    token = os.getenv("HOST_UPDATER_TOKEN", "").strip()
    deadline = time.monotonic() + STARTUP_WINDOW
    while True:
        try:
            # HTTPS can be toggled without restarting the updater.
            with (project / ".env").open(encoding="utf-8") as handle:
                tls = next((line.partition("=")[2].strip().lower() for line in handle
                            if line.startswith("PORTAL_TLS_ENABLED=")), "false")
            code, actions = check(project, address, tls in {"true", "1", "on", "yes"}, token)
        except (MaintenanceBusy, BlockingIOError):
            code, actions = "busy", []
        except lan.ERRORS + (RuntimeError,):
            code, actions = "unavailable", []
        if code != "busy":
            try:
                record(directory, code, actions)
            except OSError:
                print("[host-updater] cannot save LAN check", flush=True)
        settled = code in {"ready", "paused", "stopped", "configuration", "manual"}
        time.sleep(300 if settled or time.monotonic() >= deadline else 10)
