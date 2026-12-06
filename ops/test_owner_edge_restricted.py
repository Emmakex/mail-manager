# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
from pathlib import Path
from owner_edge_candidate import HOST,GATEWAY,LOG
from owner_edge_restricted import restricted,without_owner
class RestrictedEdgeTest(unittest.TestCase):
    def test_exact_peer_on_both_routes(self):
        fragment=Path(__file__).with_name("mail-owner-routes.caddy.example").read_text()
        live=HOST+" { "+LOG+" "+GATEWAY+" }"
        out=restricted(live,fragment,"8.8.8.8")
        self.assertEqual(out.count("remote_ip 8.8.8.8/32"),2)
        self.assertIn("@owner_review_get {\n        remote_ip 8.8.8.8/32",out)
        self.assertIn("@owner_review_post {\n        remote_ip 8.8.8.8/32",out)
        self.assertNotIn("handle @owner_review_get {\n        remote_ip",out)
        self.assertNotIn("handle @owner_review_post {\n        remote_ip",out)
        with self.assertRaises(ValueError):
            restricted(live,fragment+"\n@owner_review_get {\n}\n","8.8.8.8")
        with self.assertRaises(ValueError):
            restricted(live,fragment.replace("\n@owner_review_get {","\n@unexpected {"),"8.8.8.8")
        self.assertNotIn("/owner/approve",out)
        for ip in ["127.0.0.1","192.168.1.1","8.8.8.8/24","::1","8.8.8.8\nrespond 200"]:
            with self.assertRaises(ValueError):restricted(live,fragment,ip)
    def test_only_exact_host_is_removed(self):
        r={"match":[{"host":[HOST]}],"handle":[]}
        other={"match":[{"host":["other.invalid"]}],"handle":[]}
        cfg={"apps":{"http":{"servers":{"srv0":{"routes":[r,other]}}}}}
        self.assertEqual(without_owner(cfg)["apps"]["http"]["servers"]["srv0"]["routes"],[other])
        with self.assertRaises(ValueError):without_owner(cfg)
if __name__=="__main__":unittest.main()
