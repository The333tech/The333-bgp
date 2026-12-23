import io
import json
import os
import shutil
import subprocess
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch


INSTALL = (Path(__file__).resolve().parents[1] / "install.sh").read_text(encoding="utf-8")
BASH = shutil.which("bash") if os.name == "posix" else shutil.which(r"C:\Program Files\Git\bin\bash.exe")


class NetworkHints(unittest.TestCase):
    def candidates(self, addresses, routes):
        source = INSTALL.split("network_candidates() {", 1)[1].split("<<'PY'\n", 1)[1].split("\nPY\n", 1)[0]
        devices = [{"ifname": name, "addr_info": [{"family": "inet", "scope": "global", "local": ip, "prefixlen": 24}]}
                   for name, ip in addresses]
        output = io.StringIO()
        with patch("subprocess.check_output", side_effect=[json.dumps(devices), json.dumps(routes)]), redirect_stdout(output):
            exec(source, {})
        return output.getvalue().splitlines()

    def test_only_local_lan_and_matching_gateway(self):
        addresses = [("docker0", "172.17.0.1"), ("wg0", "10.0.0.2"), ("eth0", "192.168.5.8"), ("eth1", "8.8.8.8")]
        self.assertEqual(self.candidates(addresses, [{"dev": "eth0", "gateway": "192.168.5.1"}]),
                         ["192.168.5.8 192.168.5.1"])

    def test_ambiguous_missing_or_unrelated_gateway(self):
        self.assertEqual(self.candidates([], []), [])
        for gateways in [[], ["192.168.5.1", "192.168.5.2"], ["10.1.1.1"]]:
            self.assertEqual(self.candidates([("lan", "192.168.5.8")],
                                             [{"dev": "lan", "gateway": ip} for ip in gateways]), ["192.168.5.8 -"])


@unittest.skipUnless(BASH, "Bash required")
class InstallerNetwork(unittest.TestCase):
    def run_bash(self, fixture):
        code = INSTALL.rstrip().removesuffix('main "$@"') + """
unset PEER_ADDRESS THE333_BIND_IP BGP_PEER_MODE BGP_COMMUNITY ROUTER_ID BGP_NEXTHOP LOCAL_AS PEER_AS
ip() { echo '2: lan inet 10.1.2.3/24'; }
""" + fixture
        return subprocess.run([BASH], input=code, encoding="utf-8", capture_output=True, timeout=10)

    def test_quick_setup_confirms_gateway_and_reuses_bind_address(self):
        result = self.run_bash("""
network_candidates() { echo '10.1.2.3 10.1.2.1'; }
ask() { echo "$2"; }
confirm() { [[ "$1" == Адрес* ]]; }
choose_network
[[ "$bind_ip" == 10.1.2.3 && "$peer_ip" == 10.1.2.1 && "$router_id" == "$bind_ip" && "$nexthop" == "$bind_ip" ]]
""")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_multiple_addresses_manual_peer(self):
        result = self.run_bash("""
network_candidates() { echo '10.1.2.3 -'; echo '10.2.3.4 -'; }
ask() { [[ -z "$2" ]] || exit 23; if [[ "$1" == "IP этой"* ]]; then echo 10.1.2.3; else echo 10.1.2.9; fi; }
confirm() { [[ "$1" == Адрес* ]]; }
choose_network
[[ "$peer_ip" == 10.1.2.9 ]]
""")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_unattended_requires_explicit_valid_peer(self):
        for peer, valid in [("", False), ("10.0.1.999", False), ("10.0.1.08", False), ("10.0.1.8", True)]:
            result = self.run_bash(f"""
NON_INTERACTIVE=true
THE333_BIND_IP=10.0.1.5
PEER_ADDRESS={peer}
LOCAL_AS=64520
choose_network
[[ "$local_as" == 64520 && "$peer_ip" == "$PEER_ADDRESS" ]]
""")
            self.assertEqual(result.returncode == 0, valid, result.stderr)
