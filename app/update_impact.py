"""Read-only checks on the host. A matching Core revision alone does not ensure continuity."""
import os
import re
import subprocess
from pathlib import Path

CORE_VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+-r[0-9]+")
COMPOSE_VERSION = re.compile(r"v?([0-9]+\.[0-9]+\.[0-9]+(?:[-+][\w.-]+)?)")
UNIT = "the333-bgp-updater.service"


def query(*command: str) -> str:
    try:
        # Use the local daemon only. No shell, user-supplied flags or project credentials.
        result = subprocess.run(command, capture_output=True, text=True, timeout=2, check=True,
                                env={"PATH": os.defpath + ":/usr/local/bin", "LC_ALL": "C"})
        return result.stdout.strip()
    except (OSError, UnicodeError, subprocess.SubprocessError):
        return ""


def service_state(project: Path) -> str:
    raw = query("systemctl", "show", UNIT, "-p", "PartOf,NeedDaemonReload,UnitFileState,FragmentPath,DropInPaths")
    fields = dict(line.split("=", 1) for line in raw.splitlines() if "=" in line)
    if not fields.get("UnitFileState") or "PartOf" not in fields:
        return "unknown"
    if fields["UnitFileState"] == "enabled" and fields.get("NeedDaemonReload") == "no" and "docker.service" in fields["PartOf"].split():
        return "ready"
    path = Path("/etc/systemd/system") / UNIT
    if (fields["UnitFileState"] not in {"enabled", "disabled"} or fields.get("DropInPaths")
            or fields.get("FragmentPath") != str(path) or path.is_symlink()):
        return "custom"
    try:
        template = (project / "deploy/systemd" / (UNIT + ".in")).read_text(encoding="utf-8")
        rendered = template.replace("@PROJECT_DIR@", str(project)).replace("@PROJECT_GID@", os.getenv("PGID", ""))
        if path.read_text(encoding="utf-8") not in {rendered, rendered.replace("PartOf=docker.service\n", "")}:
            return "custom"
    except (OSError, UnicodeError):
        return "unknown"
    if fields["UnitFileState"] == "disabled":
        return "disabled"
    if fields.get("NeedDaemonReload") == "yes" or "docker.service" not in fields["PartOf"].split():
        return "refresh"
    return "unknown"


def inspect_host(project: Path) -> dict:
    docker = ("docker", "--host=unix:///var/run/docker.sock")
    created = query(*docker, "container", "inspect", "--format",
                    '{{index .Config.Labels "com.docker.compose.version"}}', "the333-gobgp-core")
    installed = query(*docker, "compose", "version", "--short")
    previous, current = COMPOSE_VERSION.fullmatch(created), COMPOSE_VERSION.fullmatch(installed)
    core = os.getenv("GOBGP_CORE_IMAGE_VERSION", "")
    return {
        "service": service_state(project),
        "compose_created": previous[1] if previous else None,
        "compose_installed": current[1] if current else None,
        "core_version": core if CORE_VERSION.fullmatch(core) else None,
        "standard_path": project == Path("/opt/the333-bgp"),
    }


if __name__ == "__main__":
    import sys

    project = Path(os.getenv("THE333_PROJECT_DIR", "/opt/the333-bgp"))
    if len(sys.argv) == 1 and service_state(project) in {"disabled", "refresh"}:
        print("[the333bgp] Проверьте автозапуск обновлятора после перезапуска Docker. "
              "Из каталога установки: bash ./scripts/the333bgp.sh install-updater-service")
    if len(sys.argv) == 2:
        result = inspect_host(project)
        if result["core_version"] != sys.argv[1] or not result["core_version"]:
            print("[the333bgp] Ревизия Core меняется или неизвестна. Возможен перерыв BGP.")
        if not result["compose_created"] or not result["compose_installed"]:
            print("[the333bgp] Версии Compose не подтверждены. Возможен перерыв BGP.")
        elif result["compose_created"] != result["compose_installed"]:
            print("[the333bgp] Изменилась версия Docker Compose. Возможна замена Core и перерыв BGP.")
