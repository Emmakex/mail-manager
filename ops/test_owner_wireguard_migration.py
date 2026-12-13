# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Offline regression checks for the reviewed Phase 18 source. No network or root."""
import hashlib
import pathlib
import subprocess
import tempfile
import unittest

import owner_edge_candidate as edge
import owner_edge_restricted as restricted
import owner_edge_commercial_storage as storage
import owner_wireguard_private_tls as private
import owner_wireguard_migration_profiles as migration
import owner_private_hostname as hostname

OPS=pathlib.Path(__file__).resolve().parent

class WireGuardProfiles(unittest.TestCase):
    def setUp(self):
        base=edge.HOST+" {\n"+edge.GATEWAY+"\n"+edge.LOG+"\n}\n"
        fragment=(OPS/"mail-owner-routes.caddy.example").read_text()
        initial=restricted.restricted(base,fragment,"8.8.8.8")
        digest=hashlib.sha256(initial.encode()).hexdigest()
        self.approval=storage.candidate(initial,digest,True,True,False)
        self.dispatch=storage.candidate(initial,digest,True,True,True)
        self.original=(OPS.parent/"release/ovh-commercial-dispatch.sh").read_bytes()
    def test_exact_private_profiles(self):
        for profile in (self.approval,self.dispatch):
            out=private.candidate(profile)
            self.assertTrue(out.startswith("https://mail-mcp.kairoseth.com:18443 {"))
            self.assertEqual(out.count("remote_ip 10.77.18.2/32"),2)
            self.assertNotIn(".mail-manager-gateway.sock",out)
            self.assertNotIn("8.8.8.8",out)
            self.assertEqual(out.count("reverse_proxy unix//etc/caddy/sites/.mail-owner-web.sock"),2)
        self.assertNotIn("/owner/dispatch",private.candidate(self.approval))
        self.assertIn("/owner/dispatch-review",private.candidate(self.dispatch))
    def test_closed_public_profiles(self):
        out=migration.public_closed(self.dispatch)
        self.assertEqual(out,migration.public_closed(self.approval))
        self.assertIn("@owner_namespace path /owner /owner/*",out)
        self.assertIn("respond 404",out)
        self.assertNotIn(".mail-owner-web.sock",out)
        self.assertEqual(out.count(".mail-manager-gateway.sock"),1)
    def test_reject_wrong_peers_and_fallback(self):
        for bad in (
            self.dispatch.replace("8.8.8.8/32","10.0.0.0/8"),
            self.dispatch.replace("8.8.8.8/32","1.1.1.1/32",1),
            self.dispatch.replace(".mail-manager-gateway.sock",".unrelated.sock"),
            self.dispatch.replace("output discard","output stdout"),
        ):
            with self.assertRaises(ValueError):
                private.candidate(bad)
    def test_hostname_only_migration(self):
        for profile in (self.approval,self.dispatch):
            installed=private.candidate(profile)
            result=hostname.migrate(profile,installed)
            self.assertTrue(result.startswith("https://mail-private.kairoseth.com:18443 {"))
            self.assertEqual(result.count("header_up Host mail-private.kairoseth.com"),2)
            self.assertEqual(result.replace(hostname.NEW,hostname.OLD),installed)
            self.assertNotIn(".mail-manager-gateway.sock",result)
            self.assertEqual(result.count("remote_ip 10.77.18.2/32"),2)
        self.assertNotIn("reverse_proxy",hostname.public_deny())
        self.assertEqual(hostname.public_deny().count("respond 404"),1)
    def test_hostname_migration_rejects_drift(self):
        installed=private.candidate(self.dispatch)
        for bad in (installed.replace("10.77.18.2/32","0.0.0.0/0"),
                    installed.replace("respond 404","respond 200"),
                    installed.replace("header_up Host "+hostname.OLD,"header_up Host evil.invalid",1),
                    installed+"\n"):
            with self.assertRaises(ValueError):hostname.migrate(self.dispatch,bad)
    def test_exact_disable_hook(self):
        patched=migration.patched_operator(self.original)
        subprocess.run(["bash","-n"],input=patched,text=True,check=True)
        disable=patched.split("\n--disable)\n",1)[1]
        self.assertLess(disable.index("BLOCKED >"),disable.index("systemctl disable --now mail-wg-owner-private.service"))
        self.assertLess(disable.index("systemctl disable --now"),disable.index("edge_reload"))
        self.assertLess(disable.index("absent /srv/kairoseth/edge/sites/zz-mail-wireguard-owner.caddy"),disable.index('systemctl stop "$O"'))
        with self.assertRaises(ValueError):
            migration.patched_operator(self.original+b"\n")
    def test_build_rejects_dispatch_in_approval(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=pathlib.Path(tmp)
            (p/"d").write_text(self.dispatch)
            (p/"a").write_text(self.dispatch)
            (p/"o").write_bytes(self.original)
            (p/"out").mkdir()
            with self.assertRaises(ValueError):
                migration.build(p/"d",p/"a",p/"o",p/"out")
            self.assertFalse(list((p/"out").iterdir()))

if __name__=="__main__":
    unittest.main()
