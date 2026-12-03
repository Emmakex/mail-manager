# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import json
import tempfile
import unittest
from pathlib import Path
from drive_pdf_preflight import (parse_preflight, validate_credential, bounded_json,
                                 token_request, TOKEN_URI, DRIVE_SCOPE)

CONFIG = {"folder_id":"folder_test_1234", "file_id":"document_test_1234",
          "filename":"profile.pdf", "sha256":"a"*64, "size":100}
CREDENTIAL = {"type":"service_account", "token_uri":TOKEN_URI,
              "client_email":"test-drive-reader@example-project.iam.gserviceaccount.com"}

class DrivePreflightTests(unittest.TestCase):
    def test_exact_configuration(self):
        folder, ref = parse_preflight(CONFIG)
        self.assertEqual(folder, CONFIG["folder_id"])
        self.assertEqual(ref.file_id, CONFIG["file_id"])
        self.assertEqual(ref.size, 100)

    def test_untrusted_config_fields_denied(self):
        for config in ({**CONFIG, "url":"https://example.invalid"}, 
                       {**CONFIG, "path":"/etc/passwd"}, {**CONFIG, "size":True},
                       {**CONFIG, "folder_id":CONFIG["file_id"]},
                       {k:v for k,v in CONFIG.items() if k != "sha256"}):
            with self.subTest(config=config), self.assertRaises(ValueError):
                parse_preflight(config)

    def test_credential_boundary(self):
        validate_credential(CREDENTIAL)
        self.assertEqual(DRIVE_SCOPE, "https://www.googleapis.com/auth/drive.readonly")
        for patch in ({"type":"authorized_user"}, {"token_uri":"https://example.invalid/token"},
                      {"universe_domain":"example.invalid"}, {"subject":"owner@example.invalid"},
                      {"client_email":"owner@example.invalid"}):
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                validate_credential({**CREDENTIAL, **patch})

    def test_oauth_only_fixed_post_no_redirect(self):
        calls = []
        def request(**kwargs):
            calls.append(kwargs)
            return "response"
        call = token_request(request)
        self.assertEqual(call(TOKEN_URI, method="POST", allow_redirects=True), "response")
        self.assertFalse(calls[0]["allow_redirects"])
        self.assertEqual(calls[0]["timeout"], 15)
        for url, method in ((TOKEN_URI, "GET"), ("https://example.invalid/token", "POST")):
            with self.assertRaises(ValueError):
                call(url, method=method)
        self.assertEqual(len(calls), 1)

    def test_bounded_config_read(self):
        with tempfile.TemporaryDirectory() as directory:
            p = Path(directory) / "config.json"
            p.write_text(json.dumps(CONFIG))
            self.assertEqual(bounded_json(p, 4096), CONFIG)
            with self.assertRaises(ValueError):
                bounded_json(p, 5)
            p.write_text("[]")
            with self.assertRaises(ValueError):
                bounded_json(p, 4096)

if __name__ == "__main__":
    unittest.main()
