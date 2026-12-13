# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Synthetic shell regression tests. No systemd, network, or live filesystem."""
import pathlib
import subprocess
import unittest

SOURCE=pathlib.Path(__file__).with_name("ovh-private-owner-hostname.sh").read_text()
CLOSED=SOURCE.split("closed(){\n",1)[1].split("\n# Full adapted",1)[0]
ROLLBACK=SOURCE.split("rollback_after_failure(){\n",1)[1].split('\ncase "$1" in',1)[0]

class HostCutoverSafety(unittest.TestCase):
    def run_mock(self,body):
        return subprocess.run(["bash","-c","set -Eeuo pipefail\n"+body],capture_output=True,text=True,timeout=10)
    def test_closed_refuses_active_guard(self):
        for command in ("systemctl","ip","nft"):
            p=self.run_mock("WG=mock; SITE=mock\n"
                +"systemctl(){ return "+("0" if command=="systemctl" else "1")+"; }\n"
                +"ip(){ return "+("0" if command=="ip" else "1")+"; }\n"
                +"nft(){ return "+("0" if command=="nft" else "1")+"; }\n"
                +"absent(){ return 0; }; iptables-save(){ :; }; ss(){ :; }\n"
                +"closed(){\n"+CLOSED+"\nclosed\necho UNSAFE_CONTINUATION")
            self.assertNotEqual(p.returncode,0)
            self.assertNotIn("UNSAFE_CONTINUATION",p.stdout)
    def test_rollback_stops_at_first_failed_guard(self):
        for step in ("closed","known_files","set_files","start_services"):
            funcs=[]
            for name in ("closed","known_files","set_files","start_services"):
                funcs.append(name+"(){ echo "+name+"; return "+("1" if name==step else "0")+"; }")
            body="WG=mock; systemctl(){ :; }; state(){ echo STATE_$1; }\n"
            body+="\n".join(funcs)+"\nrollback_after_failure(){\n"+ROLLBACK
            p=self.run_mock(body+"\ntrap rollback_after_failure EXIT\nfalse")
            self.assertNotEqual(p.returncode,0)
            self.assertNotIn("STATE_ROLLED_BACK",p.stdout)
            self.assertIn("PRIVATE_ACCESS_STOPPED_RECONCILE_REQUIRED",p.stderr)
            steps=("closed","known_files","set_files","start_services")
            for later in steps[steps.index(step)+1:]:
                self.assertNotIn(later,p.stdout)
