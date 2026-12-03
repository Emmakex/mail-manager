# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import hashlib
import json
import unittest
from dataclasses import replace
from drive_reviewed_pdf import (PdfReference, fetch_reviewed_pdf,
                                DRIVE_BASE, MAX_PDF)

PDF = b"%PDF-1.4\nsynthetic test fixture\n%%EOF"
FOLDER = "test_folder_12345"
REF = PdfReference("test_pdf_file_12345", "profile.pdf",
                   hashlib.sha256(PDF).hexdigest(), len(PDF))

def metadata(**changes):
    data = dict(id=REF.file_id, name=REF.filename, mimeType="application/pdf",
                size=str(REF.size), sha256Checksum=REF.sha256,
                parents=[FOLDER], trashed=False)
    data.update(changes)
    return json.dumps(data).encode()

class Response:
    def __init__(self, body, status=200, headers=None):
        self.body, self.status_code = body, status
        self.headers = headers or {}
        self.closed = False
    def __enter__(self):
        return self
    def __exit__(self, *args):
        self.closed = True
    def iter_content(self, chunk_size):
        for i in range(0, len(self.body), chunk_size):
            yield self.body[i:i+chunk_size]

class Session:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls = []
    def get(self, url, **kwargs):
        self.calls.append((url, kwargs))
        return self.responses.pop(0)

class DriveReviewedPdfTests(unittest.TestCase):
    def test_exact_bytes_and_fixed_transport(self):
        a, b = Response(metadata()), Response(PDF)
        s = Session(a, b)
        self.assertEqual(fetch_reviewed_pdf(s, FOLDER, REF), PDF)
        self.assertTrue(a.closed and b.closed)
        self.assertEqual(len(s.calls), 2)
        for url, args in s.calls:
            self.assertEqual(url, DRIVE_BASE + REF.file_id)
            self.assertFalse(args["allow_redirects"])
            self.assertTrue(args["stream"])
            self.assertEqual(args["timeout"], (5, 15))
        self.assertEqual(s.calls[1][1]["params"]["alt"], "media")

    def test_invalid_reference_never_requests(self):
        for ref in (replace(REF, file_id="https://evil.invalid/x"),
                    replace(REF, filename="../profile.pdf"),
                    replace(REF, size=MAX_PDF+1),
                    replace(REF, size=True),
                    replace(REF, sha256="wrong")):
            with self.subTest(ref=ref):
                s = Session()
                with self.assertRaises(ValueError):
                    fetch_reviewed_pdf(s, FOLDER, ref)
                self.assertEqual(s.calls, [])

    def test_metadata_mismatch_never_downloads(self):
        for changes in (dict(parents=["other_folder_1234"]), dict(trashed=True),
                        dict(mimeType="application/vnd.google-apps.shortcut"),
                        dict(name="other.pdf"), dict(size="999"),
                        dict(sha256Checksum=None), dict(id="other_file_12345")):
            with self.subTest(changes=changes):
                s = Session(Response(metadata(**changes)))
                with self.assertRaises(ValueError):
                    fetch_reviewed_pdf(s, FOLDER, REF)
                self.assertEqual(len(s.calls), 1)

    def test_redirect_denied(self):
        s = Session(Response(b"", status=302))
        with self.assertRaises(ValueError):
            fetch_reviewed_pdf(s, FOLDER, REF)
        self.assertEqual(len(s.calls), 1)

    def test_download_redirect_denied(self):
        s = Session(Response(metadata()), Response(b"", status=302))
        with self.assertRaises(ValueError):
            fetch_reviewed_pdf(s, FOLDER, REF)

    def test_changed_bytes_after_metadata(self):
        s = Session(Response(metadata()), Response(PDF[:-1]+b"X"))
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            fetch_reviewed_pdf(s, FOLDER, REF)

    def test_short_or_oversized_download(self):
        for body in (PDF[:-1], PDF+b"X"):
            with self.subTest(size=len(body)):
                s = Session(Response(metadata()), Response(body))
                with self.assertRaises(ValueError):
                    fetch_reviewed_pdf(s, FOLDER, REF)

    def test_invalid_content_length(self):
        for value in ("invalid", "999999999", "-1"):
            with self.subTest(value=value):
                s = Session(Response(metadata()), Response(PDF, headers={"Content-Length":value}))
                with self.assertRaises(ValueError):
                    fetch_reviewed_pdf(s, FOLDER, REF)

    def test_invalid_metadata_body(self):
        for body in (b"[]", b"not-json", b"x"*32769):
            with self.subTest(size=len(body)):
                s = Session(Response(body))
                with self.assertRaises(ValueError):
                    fetch_reviewed_pdf(s, FOLDER, REF)
                self.assertEqual(len(s.calls), 1)

    def test_magic_required_even_if_hash_matches(self):
        body = b"not a PDF"
        ref = replace(REF, size=len(body), sha256=hashlib.sha256(body).hexdigest())
        s = Session(Response(metadata(size=str(ref.size), sha256Checksum=ref.sha256)), Response(body))
        with self.assertRaisesRegex(ValueError, "Invalid PDF bytes"):
            fetch_reviewed_pdf(s, FOLDER, ref)

    def test_api_error_diagnostic_does_not_expose_raw_message(self):
        body = json.dumps({"error":{"status":"PERMISSION_DENIED",
            "message":"private identifier and token",
            "errors":[{"reason":"accessNotConfigured"},{"reason":"private-secret"}],
            "details":[{"reason":"SERVICE_DISABLED","metadata":{"consumer":"private-project"}}]}}).encode()
        response = Response(body, status=403)
        with self.assertRaises(ValueError) as ctx:
            fetch_reviewed_pdf(Session(response), FOLDER, REF)
        self.assertEqual(str(ctx.exception),
            "Drive metadata rejected: HTTP 403; reason=PERMISSION_DENIED,SERVICE_DISABLED,accessNotConfigured")
        self.assertTrue(response.closed)

    def test_non_json_error_is_safe(self):
        with self.assertRaisesRegex(ValueError, "HTTP 404; reason=unknown"):
            fetch_reviewed_pdf(Session(Response(b"private data", status=404)), FOLDER, REF)

    def test_missing_parent_remains_denied_with_specific_diagnostic(self):
        data = json.loads(metadata())
        del data["parents"]
        for body in (json.dumps(data).encode(), metadata(parents=[])):
            s = Session(Response(body))
            with self.assertRaisesRegex(ValueError, "attachment: parents$"):
                fetch_reviewed_pdf(s, FOLDER, REF)
            self.assertEqual(len(s.calls), 1)

    def test_metadata_diagnostic_names_only(self):
        s = Session(Response(metadata(name="private-file.pdf", parents=["private-folder-id"])))
        with self.assertRaises(ValueError) as ctx:
            fetch_reviewed_pdf(s, FOLDER, REF)
        self.assertEqual(str(ctx.exception), "Drive metadata does not match reviewed attachment: name,parents")
        self.assertEqual(len(s.calls), 1)

if __name__ == "__main__":
    unittest.main()
