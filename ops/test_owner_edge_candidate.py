# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
from pathlib import Path
from owner_edge_candidate import candidate, HOST, GATEWAY, LOG

class EdgeCandidateTest(unittest.TestCase):
    def setUp(self):
        self.fragment=Path(__file__).with_name("mail-owner-routes.caddy.example").read_text()
    def test_exact_vhost_with_discard_log_in_either_order(self):
        for body in [LOG+" "+GATEWAY, GATEWAY+" "+LOG]:
            out=candidate("# prior comment\n"+HOST+" { "+body+" }",self.fragment)
            self.assertEqual(out.count(".mail-manager-gateway.sock"),1)
            self.assertEqual(out.count(".mail-owner-web.sock"),2)
            self.assertIn("output discard",out)
            self.assertIn("path /owner/login /owner/begin /owner/reject /owner/logout",out)
            self.assertNotIn("/owner/approve",out)
            self.assertIn("handle @owner_namespace",out)
            self.assertIn("respond 404",out)
            self.assertIn("handle {",out)
    def test_unknown_shape_fails_closed(self):
        for body in [GATEWAY, GATEWAY+" log", LOG+" "+GATEWAY+" tls internal",LOG+" "+GATEWAY.replace("18082","18084").replace(".mail-manager-gateway.sock",".foreign.sock")]:
            with self.assertRaises(ValueError):
                candidate(HOST+" { "+body+" }",self.fragment)
if __name__=="__main__":unittest.main()
