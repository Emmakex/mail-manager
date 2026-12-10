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

    def test_installed_nested_site_preserves_existing_routes(self):
        src="mail-mcp.kairoseth.com {\n"+ "".join("    "+line+"\n" for line in fixture().splitlines())+"}\n"
        src=src.replace(POST,POST+" /owner/approve")
        out=candidate(src,digest(src))
        expected=src.replace(GET,GET+" /owner/pdf-storage-start /owner/pdf-storage-review").replace(POST+" /owner/approve",POST+" /owner/approve /owner/pdf-storage-login /owner/pdf-storage-start /owner/pdf-storage-approve /owner/pdf-storage-reject")
        self.assertEqual(out,expected)
        self.assertEqual(len(out.splitlines()),len(src.splitlines()))
    def test_tabs_and_invalid_block(self):
        src=fixture().replace("    ","\t")
        out=candidate(src,digest(src))
        self.assertIn("\tpath /owner/review /owner/logout /owner/pdf-storage-start",out)
        for bad in (src.replace("\tmethod GET","\t\tmethod GET"),src.replace("\tmethod GET","\tmethod GET\n\tpath /unexpected"),src.replace("\tmethod GET","\tmethod POST"),src.replace("\tmethod GET","\tremote_ip 8.8.8.8/32")):
            with self.assertRaises(ValueError):candidate(bad,digest(bad))

    def test_permanent_delta_preserves_peer_and_all_other_routes(self):
        src=fixture().replace(POST,POST+" /owner/approve")
        pilot=candidate(src,digest(src))
        permanent=candidate(src,digest(src),True)
        self.assertEqual(permanent,pilot.replace(" /owner/pdf-storage-reject\n"," /owner/pdf-storage-reject /owner/pdf-destination-approve\n"))
        self.assertEqual(permanent.count("remote_ip 8.8.8.8/32"),2)

    def test_attachment_mail_routes_are_opt_in_and_keep_exact_peer(self):
        src=fixture().replace(POST,POST+" /owner/approve")
        permanent=candidate(src,digest(src),True)
        mail=candidate(src,digest(src),True,True)
        self.assertEqual(mail,permanent.replace(" /owner/pdf-storage-review\n"," /owner/pdf-storage-review /owner/pdf-mail-review\n").replace(" /owner/pdf-destination-approve\n"," /owner/pdf-destination-approve /owner/pdf-mail-approve /owner/pdf-mail-reject\n"))
        with self.assertRaises(ValueError):candidate(src,digest(src),False,True)

    def test_dispatch_routes_are_separate_and_keep_exact_peer(self):
        src=fixture().replace(POST,POST+" /owner/approve")
        mail=candidate(src,digest(src),True,True)
        send=candidate(src,digest(src),True,True,True)
        self.assertEqual(send,mail.replace(" /owner/pdf-mail-review\n"," /owner/pdf-mail-review /owner/dispatch-review\n").replace(" /owner/pdf-mail-reject\n"," /owner/pdf-mail-reject /owner/dispatch\n"))
        with self.assertRaises(ValueError):candidate(src,digest(src),True,False,True)
