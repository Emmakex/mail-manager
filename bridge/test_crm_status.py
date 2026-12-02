# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
from crm_status import HEADERS, pending_jobs, process_queue, summarize_groups

JOB = ["MM-20261202-0001", "mail_list_groups", "todas", "Pendiente", "", ""]
DATA = [{"group": "emmake", "transport": "external-gmail"}] + [
    {"group": group, "transport": "imap-smtp", "configured": True,
     "credentialAvailable": True, "extra": "never-export-this"}
    for group in ("kairoseth", "fliparas", "iaempleado")]

class TestBridge(unittest.TestCase):
    def test_only_exact_readonly_jobs(self):
        bad = JOB.copy()
        bad[0] = "MM-20261202-0002"
        bad[1] = "mail_send_approved"
        self.assertEqual(list(pending_jobs([HEADERS, JOB, bad])), [(2, JOB)])
        self.assertEqual(list(pending_jobs([HEADERS, JOB, JOB])), [])
        with self.assertRaises(ValueError):
            list(pending_jobs([["unexpected"], JOB]))

    def test_redact_and_no_fake_probe(self):
        result = summarize_groups(DATA)
        self.assertNotIn("never-export-this", result)
        self.assertIn("IMAP no comprobado", result)
        self.assertIn("Gmail externo", result)
        with self.assertRaises(ValueError):
            summarize_groups(DATA[:-1])

    def test_only_write_status_columns(self):
        writes = []
        calls = []
        def read(r):
            return [HEADERS, JOB] if r == "A1:F200" else [JOB]
        self.assertEqual(process_queue(read, lambda r,v: writes.append((r,v)),
                                       lambda: calls.append(1) or DATA), 1)
        self.assertEqual(calls, [1])
        self.assertEqual(writes[0][0], "D2:F2")
        self.assertEqual(writes[0][1][0], "Completado")

    def test_do_not_overwrite_moved_row(self):
        self.assertEqual(process_queue(lambda r: [HEADERS, JOB] if r == "A1:F200" else [],
                                       lambda *_: self.fail("Unexpected write"), lambda: DATA), 0)

    def test_error_no_secret(self):
        writes = []
        def fail():
            raise ValueError("secret-value")
        process_queue(lambda r: [HEADERS, JOB] if r == "A1:F200" else [JOB],
                      lambda r,v: writes.append(v), fail)
        self.assertEqual(writes[0][0], "Error")
        self.assertNotIn("secret-value", str(writes))

if __name__ == "__main__":
    unittest.main()
