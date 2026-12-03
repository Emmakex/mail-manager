# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from drive_pdf_preflight import (parse_preflight, validate_credential, bounded_json,
                                 token_request, TOKEN_URI, DRIVE_SCOPE, fetch_scoped_pdf)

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

    def test_legacy_google_auth_transport_without_optional_keywords(self):
        calls = []
        sessions = []
        class LegacyCredentials:
            token = None
            @classmethod
            def from_service_account_info(cls, info, *, scopes):
                calls.append(("credentials", scopes))
                return cls()
            def refresh(self, request):
                request(TOKEN_URI, method="POST", body=b"synthetic assertion")
                self.token = "synthetic-token"
        class Session:
            def __init__(self):
                self.trust_env = True
                self.headers = {}
                sessions.append(self)
            def __enter__(self):
                return self
            def __exit__(self, *args):
                pass
        def request_factory(*, session):
            def request(**kwargs):
                calls.append(("refresh", kwargs))
                return object()
            return request
        folder, ref = parse_preflight(CONFIG)
        with patch("drive_pdf_preflight.fetch_reviewed_pdf", return_value=b"synthetic") as fetch:
            result = fetch_scoped_pdf(CREDENTIAL, folder, ref, LegacyCredentials, Session, request_factory)
        self.assertEqual(result, b"synthetic")
        self.assertEqual(calls[0], ("credentials", [DRIVE_SCOPE]))
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[1][1]["url"], TOKEN_URI)
        self.assertFalse(calls[1][1]["allow_redirects"])
        self.assertEqual(len(sessions), 2)
        self.assertTrue(all(not s.trust_env for s in sessions))
        self.assertNotIn("Authorization", sessions[0].headers)
        self.assertEqual(sessions[1].headers["Authorization"], "Bearer synthetic-token")
        fetch.assert_called_once_with(sessions[1], folder, ref)

    def test_invalid_token_never_downloads(self):
        class Credentials:
            token = "invalid\nheader"
            @classmethod
            def from_service_account_info(cls, info, *, scopes):
                return cls()
            def refresh(self, request):
                pass
        from unittest.mock import MagicMock
        folder, ref = parse_preflight(CONFIG)
        with patch("drive_pdf_preflight.fetch_reviewed_pdf") as fetch:
            with self.assertRaisesRegex(ValueError, "Invalid OAuth access token"):
                fetch_scoped_pdf(CREDENTIAL, folder, ref, Credentials, MagicMock, MagicMock)
            fetch.assert_not_called()

if __name__ == "__main__":
    unittest.main()
