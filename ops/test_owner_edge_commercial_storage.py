# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import hashlib,unittest
from owner_edge_commercial_storage import candidate
GET="    path /owner/review /owner/logout"
POST="    path /owner/login /owner/begin /owner/reject /owner/logout"
def fixture():
    return "@owner_review_get {\n    remote_ip 8.8.8.8/32\n    method GET\n"+GET+"\n}\n@owner_review_post {\n    remote_ip 8.8.8.8/32\n    method POST\n"+POST+"\n}\n"
def digest(x):return hashlib.sha256(x.encode()).hexdigest()
class EdgeTests(unittest.TestCase):
    def test_exact_delta(self):
        src=fixture();out=candidate(src,digest(src))
        self.assertIn("/owner/pdf-storage-start /owner/pdf-storage-review",out)
        self.assertIn("/owner/pdf-storage-login",out)
        self.assertEqual(out.count("remote_ip 8.8.8.8/32"),2)
        self.assertNotIn(" /owner/approve",out)
    def test_reject_drift(self):
        src=fixture()
        with self.assertRaises(ValueError):candidate(src,"0"*64)
        for bad in (src.replace("8.8.8.8","127.0.0.1"),src.replace(GET,GET+" /other"),src.replace("    method GET\n","")):
            with self.assertRaises(ValueError):candidate(bad,digest(bad))
