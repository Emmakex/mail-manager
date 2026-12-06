# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
from pathlib import Path
from owner_edge_candidate import HOST,GATEWAY,LOG
from owner_edge_restricted import restricted
from owner_edge_approve import activate
class ApproveEdgeTest(unittest.TestCase):
    def setUp(self):
        self.fragment=Path(__file__).with_name("mail-owner-routes.caddy.example").read_text()
        self.live=restricted(HOST+" { "+LOG+" "+GATEWAY+" }",self.fragment,"8.8.8.8")
    def test_only_one_route_added(self):
        new=activate(self.live,self.fragment)
        self.assertEqual(new.count("/owner/approve"),1)
        self.assertEqual(new.replace(" /owner/approve",""),self.live)
        self.assertEqual(new.count("remote_ip 8.8.8.8/32"),2)
    def test_drift_rejected(self):
        for v in [self.live.replace("output discard","output stdout"),self.live.replace("remote_ip 8.8.8.8/32","remote_ip 0.0.0.0/0",1),self.live.replace("method POST","method GET"),self.live+"# drift\n"]:
            with self.assertRaises(ValueError):activate(v,self.fragment)
if __name__=="__main__":unittest.main()
