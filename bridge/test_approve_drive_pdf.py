# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
import hashlib
from pathlib import Path
from drive_reviewed_pdf import PdfReference
from approve_drive_pdf import approve_from_drive

PDF=b"%PDF-1.4\nreviewed test\n%%EOF"
REF=PdfReference("document_test_1234","profile.pdf",hashlib.sha256(PDF).hexdigest(),len(PDF))
FOLDER="folder_test_1234"
DRAFT="01234567-89ab-cdef-0123-456789abcdef"
DIGEST="a"*64

class ApprovalTests(unittest.TestCase):
    def run_approval(self,*,preview=None,confirm=None,fetch=None,publish=None):
        return approve_from_drive(DRAFT,DIGEST,FOLDER,REF,
            preview=preview or (lambda i:{"id":i,"digest":DIGEST}),
            confirm=confirm or (lambda d,r:True),fetch=fetch or (lambda r:PDF),
            publish=publish or (lambda *a:self.fail("unexpected approval")))

    def test_exact_pdf_and_temporary_cleanup(self):
        paths=[]
        def publish(i,h,path,sha,name):
            self.assertEqual((i,h,sha,name),(DRAFT,DIGEST,REF.sha256,REF.filename))
            self.assertEqual(Path(path).read_bytes(),PDF)
            paths.append(path)
        self.assertTrue(self.run_approval(publish=publish))
        self.assertEqual(len(paths),1)
        self.assertFalse(paths[0].exists())

    def test_no_fetch_or_publish_without_confirmation(self):
        self.assertFalse(self.run_approval(confirm=lambda d,r:False,
            fetch=lambda r:self.fail("unexpected download")))

    def test_wrong_draft_or_attachment_never_publishes(self):
        with self.assertRaises(ValueError):
            self.run_approval(preview=lambda i:{"id":i,"digest":"b"*64})
        with self.assertRaises(ValueError):
            self.run_approval(fetch=lambda r:PDF[:-1]+b"x")

    def test_publication_error_not_retried(self):
        paths=[]
        def publish(i,h,path,sha,name):
            paths.append(path)
            raise RuntimeError("uncertain")
        with self.assertRaises(RuntimeError):
            self.run_approval(publish=publish)
        self.assertEqual(len(paths),1)
        self.assertFalse(paths[0].exists())

if __name__=="__main__":
    unittest.main()
