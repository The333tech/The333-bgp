import copy
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

from app import lan_recovery as lan


class LanTests(unittest.TestCase):
    def setUp(self):
        self.ip = "192.0.2.20"
        self.spec = lan.endpoints(Path("/opt/service"), False)[1]
        self.ready = self.enterContext(patch.object(lan, "address_ready", return_value=True))
        self.docker = self.enterContext(patch.object(lan, "docker", side_effect=self.act))
        self.enterContext(patch.object(lan, "inspect", side_effect=self.inspect))
        self.networks = {name: {"Id": name, "Name": name, "Internal": internal, "Driver": "bridge",
                                "Labels": {"com.docker.compose.project": "custom",
                                           "com.docker.compose.network": key}}
                         for name, key, internal in self.spec.networks}
        self.binding = {"8088/tcp": [{"HostIp": self.ip, "HostPort": "8088"}]}
        self.c = {
            "Id": "cid", "Name": "/" + self.spec.name, "Config": {"Labels": {
                "com.docker.compose.project": "custom", "com.docker.compose.service": self.spec.service,
                "com.docker.compose.project.working_dir": str(self.spec.directory)}},
            "HostConfig": {"RestartPolicy": {"Name": "unless-stopped"}, "PortBindings": self.binding},
            "State": {"Status": "running", "Health": {"Status": "healthy"}},
            "NetworkSettings": {"Networks": {}, "Ports": {}},
        }
        for name in self.networks:
            self.connect(name)

    def connect(self, name):
        self.c["NetworkSettings"]["Networks"][name] = {"IPAddress": "192.0.2.13", "NetworkID": name}
        if not self.networks[name]["Internal"]:
            self.c["NetworkSettings"]["Ports"] = self.binding

    def inspect(self, kind, name):
        return copy.deepcopy(self.networks[name] if kind == "network" else self.c)

    def act(self, *args):
        if args == ("start", "cid"):
            self.c["State"]["Status"] = "running"
        elif args[:4] == ("network", "connect", "--alias", self.spec.service):
            self.connect(args[4])
        else:
            self.fail(str(args))

    def fail_bind(self):
        self.c["State"].update(Status="exited", ExitCode=255,
                               Error=f"failed to bind host port {self.ip}:8088/tcp: cannot assign requested address")
        self.c["NetworkSettings"] = {"Networks": {}, "Ports": {}}

    def check(self):
        return lan.check_group([self.spec], self.ip, lambda: "ready")

    def test_dhcp_not_ready_then_recovers_once(self):
        self.fail_bind()
        self.ready.return_value = False
        self.assertEqual(self.check(), ("address", []))
        self.docker.assert_not_called()
        self.ready.return_value = True
        self.assertEqual(self.check(), ("ready", ["start", "network", "network"]))
        self.assertEqual(self.check(), ("ready", []))

    def test_missing_control_despite_bound_port(self):
        del self.c["NetworkSettings"]["Networks"]["the333-control"]
        self.assertEqual(self.check(), ("ready", ["network"]))

    def test_different_network_owner_prevents_start(self):
        self.fail_bind()
        self.networks["the333-frontend"]["Labels"]["com.docker.compose.project"] = "other"
        self.assertEqual(self.check(), ("configuration", []))
        self.docker.assert_not_called()

    def test_unknown_or_missing_network(self):
        self.fail_bind()
        del self.networks["the333-control"]
        self.assertEqual(self.check(), ("inspect", []))
        self.docker.assert_not_called()

    def test_manual_stop_or_port_collision(self):
        self.fail_bind()
        for error in ("", "address already in use", "cannot assign requested address"):
            self.c["State"]["Error"] = error
            self.assertEqual(self.check(), ("stopped", []))
        self.docker.assert_not_called()

    def test_only_exact_backup_stop_can_be_resumed(self):
        self.c["State"].update(Status="exited", StartedAt="first", ExitCode=0)
        for marker in ("", "other|first", "cid|second"):
            result = lan.check_group([self.spec], self.ip, lambda: "ready", backup=marker)
            self.assertEqual(result, ("stopped", []))
        self.docker.assert_not_called()
        self.assertEqual(lan.check_group([self.spec], self.ip, lambda: "ready", backup="cid|first"),
                         ("ready", ["backup_start"]))
        self.docker.assert_called_once_with("start", "cid")

    def test_changed_directory(self):
        self.fail_bind()
        self.c["Config"]["Labels"]["com.docker.compose.project.working_dir"] = "/other"
        self.assertEqual(self.check(), ("configuration", []))
        self.docker.assert_not_called()

    def test_health_and_port(self):
        self.c["State"]["Health"]["Status"] = "unhealthy"
        self.assertEqual(self.check(), ("health", []))
        self.c["NetworkSettings"]["Ports"] = {}
        self.assertEqual(self.check(), ("port", []))

    def test_restarting(self):
        self.c["State"]["Status"] = "restarting"
        self.assertEqual(self.check(), ("transition", []))

    def test_timeout(self):
        self.fail_bind()
        self.docker.side_effect = subprocess.TimeoutExpired("docker", 5)
        self.assertEqual(self.check(), ("inspect", []))

    def test_tls_and_paused_no_resume(self):
        self.assertEqual(lan.endpoints(Path("/opt/service"), True)[2].target, 8443)
        with patch.object(lan, "fetch", side_effect=[b"html", b'{"ok":true,"gobgp_ready":true}',
            b'{"ready":true,"gobgp_ready":true,"publication":{"mode":"paused"}}']) as fetch:
            self.assertEqual(lan.check_bgp(self.ip, True, "token"), "paused")
            self.assertTrue(fetch.call_args_list[1].kwargs["tls"])
            self.assertNotIn("headers", fetch.call_args_list[1].kwargs)
        self.docker.assert_not_called()

    def test_broken_proxy_and_peer(self):
        with patch.object(lan, "fetch", side_effect=[b"html", None]):
            self.assertEqual(lan.check_bgp(self.ip, False, "token"), "proxy")
        with patch.object(lan, "fetch", side_effect=[b"html", b'{"ok":true,"gobgp_ready":true}',
                                                    b'{"ready":true,"gobgp_ready":true}']):
            self.docker.side_effect = None
            self.docker.return_value = '[{"state":{"admin_state":1,"session_state":1}}]'
            self.assertEqual(lan.check_bgp(self.ip, False, "token"), "peer")
            self.assertEqual(self.docker.call_args.args[-1], "neighbor")


class AddressTests(unittest.TestCase):
    def test_nonlocal_bind_does_not_prove_ownership(self):
        with patch.object(lan.socket, "socket") as socket:
            route = socket.return_value.__enter__.return_value
            route.getsockname.return_value = ("192.0.2.11", 3456)
            self.assertFalse(lan.address_ready("192.0.2.10"))
            self.assertTrue(lan.address_ready("192.0.2.11"))
            route.send.assert_not_called()

    def test_reject_unspecified_broadcast_and_multicast(self):
        for value in ("0.0.0.0", "255.255.255.255", "224.0.0.1", "invalid"):
            self.assertFalse(lan.address_ready(value))
