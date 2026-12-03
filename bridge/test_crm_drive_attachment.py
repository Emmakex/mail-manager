# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Offline Gateway tests: an attachment check can never approve or send."""
import hashlib
import json
import unittest
from crm_status import HEADERS, check_drive_attachment, pending_jobs, process_queue

PDF=b"%PDF-1.4\nsynthetic attachment\n%%EOF"
FOLDER="folder_test_1234"
REF={"file_id":"document_test_1234","filename":"profile.pdf",
     "sha256":hashlib.sha256(PDF).hexdigest(),"size":len(PDF)}
RAW=json.dumps(REF)
JOB=["MM-20261203-9999","mail_check_attachment","todas","Pendiente",RAW,""]

class GatewayDriveTests(unittest.TestCase):
    def test_flag_and_brand(self):
        self.assertEqual(list(pending_jobs([HEADERS,JOB])),[])
        self.assertEqual(len(list(pending_jobs([HEADERS,JOB],allow_drive=True))),1)
        self.assertEqual(list(pending_jobs([HEADERS,[*JOB[:2],"kairoseth",*JOB[3:]]],allow_drive=True)),[])

    def test_strict_reference_and_exact_content(self):
        calls=[]
        result=check_drive_attachment(RAW,FOLDER,lambda ref:(calls.append(ref),PDF)[1])
        self.assertEqual(len(calls),1)
        self.assertEqual(result,{"estado":"verified","sha256":REF["sha256"],
                                "size":len(PDF),"envio_autorizado":False,"approval_required":True})
        for patch in ({"url":"https://example.invalid"}, {"folder_id":"other"},
                      {"filename":"../profile.pdf"},{"size":True},{"sha256":"bad"}):
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                check_drive_attachment(json.dumps({**REF,**patch}),FOLDER,lambda ref:self.fail("unexpected fetch"))
        with self.assertRaises(ValueError):
            check_drive_attachment(RAW,FOLDER,lambda ref:PDF[:-1]+b"X")

    def test_gateway_only_records_verification(self):
        rows=[HEADERS,list(JOB)]
        def read(cells):
            return rows if cells=="A1:F200" else [rows[1]]
        writes=[]
        def write(cells,values):
            writes.append((cells,values))
            rows[1][3:6]=values
        def forbidden(*args):
            self.fail("unexpected mail operation")
        self.assertEqual(process_queue(read,write,forbidden,send_check=forbidden),0)
        self.assertEqual(writes,[])
        count=process_queue(read,write,forbidden,send_check=forbidden,
            attachment_check=lambda raw:check_drive_attachment(raw,FOLDER,lambda ref:PDF))
        self.assertEqual(count,1)
        self.assertEqual(writes[0][0],"D2:F2")
        self.assertEqual(rows[1][3],"Completado")
        result=json.loads(rows[1][4])
        self.assertFalse(result["envio_autorizado"])
        self.assertTrue(result["approval_required"])
        self.assertNotIn("file_id",result)
        self.assertNotIn("filename",result)

    def test_failure_does_not_disclose_details(self):
        rows=[HEADERS,list(JOB)]
        def read(cells):
            return rows if cells=="A1:F200" else [rows[1]]
        def write(cells,values):
            rows[1][3:6]=values
        def failed(raw):
            raise ValueError("synthetic private data")
        self.assertEqual(process_queue(read,write,lambda:None,attachment_check=failed),1)
        self.assertEqual(rows[1][3],"Error")
        self.assertNotIn("synthetic private data",rows[1][4])

if __name__=="__main__":
    unittest.main()
