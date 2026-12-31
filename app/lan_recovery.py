"""Restore known Compose endpoints after a late LAN address, never restart an app."""
import http.client
import ipaddress
import json
import socket
import ssl
import subprocess
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Endpoint:
    service: str
    name: str
    directory: Path
    port: int
    target: int
    networks: tuple[tuple[str, str, bool], ...]
    project: str = ""


def endpoints(directory: Path, tls: bool) -> tuple[Endpoint, ...]:
    control = ("the333-control", "control", True)
    frontend = ("the333-frontend", "frontend", False)
    edge = ("the333-bgp-edge", "bgp_edge", False)
    return (
        Endpoint("the333-gobgp-core", "the333-gobgp-core", directory, 179, 1179, (control, edge)),
        Endpoint("the333-bgp-backend", "the333-bgp-backend", directory, 8088, 8088, (control, frontend)),
        Endpoint("the333-portal", "the333-portal", directory, 8090, 8443 if tls else 8080, (frontend,)),
    )


def address_ready(address: str) -> bool:
    try:
        ip = ipaddress.IPv4Address(address)
        if ip.is_unspecified or ip.is_multicast or ip == ipaddress.IPv4Address("255.255.255.255"):
            return False
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind((str(ip), 0))
        # A host with ip_nonlocal_bind can bind an absent address. The kernel's
        # route lookup must also select this address, without sending a packet.
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as route:
            route.connect((str(ip), 8090))
            return route.getsockname()[0] == str(ip)
    except (OSError, ValueError):
        return False


def docker(*args: str) -> str:
    return subprocess.check_output(
        ["docker", "--host=unix:///var/run/docker.sock", *args],
        stderr=subprocess.PIPE, text=True, timeout=15,
    ).strip()


def inspect(kind: str, name: str) -> dict:
    return json.loads(docker(kind, "inspect", name))[0]


def owns(c: dict, spec: Endpoint, address: str) -> bool:
    labels = c["Config"]["Labels"]
    project = labels.get("com.docker.compose.project")
    return bool(project and (not spec.project or spec.project == project)
                and labels.get("com.docker.compose.project.working_dir") == str(spec.directory)
                and labels.get("com.docker.compose.service") == spec.service
                and c["Name"] == "/" + spec.name
                and c["HostConfig"]["RestartPolicy"]["Name"] == "unless-stopped"
                and c["HostConfig"]["PortBindings"] == {
                    f"{spec.target}/tcp": [{"HostIp": address, "HostPort": str(spec.port)}]
                })


def recover(spec: Endpoint, address: str, actions: list[str], change, backup: str) -> str:
    c = inspect("container", spec.name)
    if not owns(c, spec, address):
        return "configuration"
    cid = c["Id"]
    state = c["State"]
    stopped = state["Status"] == "exited"
    snapshot = bool(backup and spec.name == "the333-bgp-backend"
                    and backup == f"{cid}|{state.get('StartedAt')}"
                    and not state.get("Error") and not state.get("OOMKilled")
                    and state.get("ExitCode") in (0, 143))
    if stopped:
        # Never interpret a normal stop, a port collision or an app crash as late DHCP.
        error = state.get("Error", "").lower()
        if not snapshot and not (state["ExitCode"] == 255 and "cannot assign requested address" in error
                and f"failed to bind host port {address}:{spec.port}/tcp" in error):
            return "stopped"
    elif state["Status"] != "running":
        return "transition"

    project = c["Config"]["Labels"]["com.docker.compose.project"]
    connected = c["NetworkSettings"]["Networks"] or {}
    if set(connected) - {name for name, _, _ in spec.networks}:
        return "configuration"
    # Check every network before the first write, including the internal control plane.
    expected = {}
    for name, key, internal in spec.networks:
        net = inspect("network", name)
        if (net["Name"] != name or net["Driver"] != "bridge" or net["Internal"] != internal
                or net["Labels"].get("com.docker.compose.project") != project
                or net["Labels"].get("com.docker.compose.network") != key
                or (name in connected and connected[name].get("NetworkID") not in ("", net["Id"]))):
            return "configuration"
        expected[name] = net["Id"]
    if stopped:
        if not address_ready(address) or inspect("container", cid)["State"] != state:
            return "transition"
        change("start", cid)
        actions.append("backup_start" if snapshot else "start")
        c = inspect("container", cid)
    for name, network_id in expected.items():
        if name in (c["NetworkSettings"]["Networks"] or {}):
            continue
        c = inspect("container", cid)
        if not address_ready(address) or c["State"]["Status"] != "running" or not owns(c, spec, address):
            return "transition"
        if name not in (c["NetworkSettings"]["Networks"] or {}):
            change("network", "connect", "--alias", spec.service, network_id, cid)
            actions.append("network")
            c = inspect("container", cid)
    settings = c["NetworkSettings"]
    if c["State"]["Status"] != "running":
        return "transition"
    for name, network_id in expected.items():
        link = (settings["Networks"] or {}).get(name) or {}
        if link.get("NetworkID") != network_id or not link.get("IPAddress"):
            return "network"
    key = f"{spec.target}/tcp"
    if (settings["Ports"] or {}).get(key) != c["HostConfig"]["PortBindings"][key]:
        return "port"
    if c["State"].get("Health", {}).get("Status") != "healthy":
        return "health"
    return "bound"


def fetch(address, port, path, *, tls=False, headers=None):
    if tls:
        # The portal certificate can name a DNS host rather than the LAN IP.
        # Trust only the installed leaf, not unrelated system CA certificates.
        pem = Path("/etc/the333-bgp/tls/portal.crt").read_text(encoding="ascii")
        leaf, end, _ = pem.partition("-----END CERTIFICATE-----")
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_verify_locations(cadata=leaf + end)
        context.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
        context.check_hostname = False
        conn = http.client.HTTPSConnection(address, port, timeout=5, context=context)
    else:
        conn = http.client.HTTPConnection(address, port, timeout=10)
    try:
        conn.request("GET", path, headers=headers or {})
        response = conn.getresponse()
        if response.status != 200:
            return None
        return response.read(65536)
    finally:
        conn.close()


def check_bgp(address: str, tls: bool, token: str) -> str:
    if not fetch(address, 8090, "/", tls=tls):
        return "portal"
    proxy = json.loads(fetch(address, 8090, "/backend/health", tls=tls) or b"{}")
    if proxy.get("ok") is not True or proxy.get("gobgp_ready") is not True:
        return "proxy"
    if not token or not address_ready(address):
        return "configuration"
    data = json.loads(fetch(address, 8088, "/internal/ready",
                            headers={"x-the333-updater-token": token}) or b"{}")
    if data.get("ready") is not True or data.get("gobgp_ready") is not True:
        return "routes"
    if data.get("publication", {}).get("mode") == "paused":
        return "paused"
    peers = json.loads(docker("exec", "the333-gobgp-core", "gobgp", "-j", "neighbor"))
    enabled = [p for p in peers if p["state"].get("admin_state") == 1]
    if not enabled or any(p["state"].get("session_state") != 6 for p in enabled):
        return "peer"
    return "ready"


ERRORS = (OSError, subprocess.SubprocessError, ValueError, KeyError, IndexError, TypeError,
          AttributeError, http.client.HTTPException)


def check_group(specs, address, probe, *, change=None, backup=""):
    if not address_ready(address):
        return "address", []
    actions = []
    issues = []
    for spec in specs:
        try:
            result = recover(spec, address, actions, change or docker, backup)
        except ERRORS:
            result = "inspect"
        if result != "bound":
            issues.append(result)
    if issues:
        return issues[0], actions
    try:
        return probe(), actions
    except ERRORS:
        return "unavailable", actions
