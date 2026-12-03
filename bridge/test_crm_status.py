# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
import json
from crm_status import HEADERS, pending_jobs, process_queue, summarize_groups, summarize_inbox, call_readonly, resolve_selection, summarize_selected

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

    def test_inbox_allowlist(self):
        def job(n, op, brand):
            return [f"MM-20261203-{n:04d}", op, brand, "Pendiente", "", ""]
        valid = [job(3, "mail_list_messages", "fliparas"), job(4, "mail_list_messages", "iaempleado"), job(5, "mail_list_messages", "kairoseth")]
        invalid = [job(6, "mail_list_messages", "emmake"), job(7, "mail_read_message", "emmake"),
                   job(8, "mail_prepare_draft", "kairoseth"), job(9, "mail_list_groups", "fliparas")]
        self.assertEqual(list(pending_jobs([HEADERS] + valid + invalid)), list(enumerate(valid, 2)))

    def fixture_inbox(self):
        return {"group": "fliparas", "data": {"folder": "INBOX", "uidValidity": "42", "untrustedContent": True,
                "messages": [{"uid": 123, "received": "2026-12-03T11:00:00.000Z",
                              "from": ["private-person@example.com"], "subject": "=IMPORTDATA(SECRET)",
                              "messageId": "<private-message-id>", "inReplyTo": "<private-parent-id>",
                              "text": "PRIVATE BODY"}]}}

    def test_metadata_minimization(self):
        result = summarize_inbox(self.fixture_inbox(), "fliparas")
        parsed = json.loads(result)
        self.assertTrue(parsed["datos_no_confiables"])
        self.assertEqual(parsed["consultados"], 1)
        self.assertEqual(parsed["mensajes"], [{"uid": 123, "recibido_utc": "2026-12-03T11:00:00.000Z",
                                               "dominios_remitente": ["example.com"], "cabecera_respuesta": True}])
        for secret in ("private-person", "IMPORTDATA", "SECRET", "private-message-id", "private-parent-id", "PRIVATE BODY"):
            self.assertNotIn(secret, result)

    def test_inbox_validation(self):
        with self.assertRaises(ValueError):
            summarize_inbox(self.fixture_inbox(), "kairoseth")
        for field, value in [("uid", True), ("uid", 0), ("received", "not-a-date"), ("from", "not-list")]:
            payload = self.fixture_inbox()
            payload["data"]["messages"][0][field] = value
            with self.assertRaises(ValueError):
                summarize_inbox(payload, "fliparas")
        payload = self.fixture_inbox()
        payload["data"]["messages"] *= 2
        with self.assertRaises(ValueError):
            summarize_inbox(payload, "fliparas")
        payload = self.fixture_inbox()
        payload["data"]["messages"] = []
        self.assertEqual(json.loads(summarize_inbox(payload, "fliparas"))["consultados"], 0)

    def test_one_inbox_job_and_no_send(self):
        first = ["MM-20261203-0003", "mail_list_messages", "fliparas", "Pendiente", "", ""]
        second = ["MM-20261203-0004", "mail_list_messages", "iaempleado", "Pendiente", "", ""]
        writes, calls = [], []
        self.assertEqual(process_queue(lambda r: [HEADERS, first, second] if r == "A1:F200" else [first],
                                       lambda r,v: writes.append((r,v)), lambda: self.fail("Unexpected status call"),
                                       lambda brand: calls.append(brand) or self.fixture_inbox()), 1)
        self.assertEqual(calls, ["fliparas"])
        self.assertEqual(writes[0][0], "D2:F2")
        self.assertEqual(writes[0][1][0], "Completado")
        with self.assertRaisesRegex(ValueError, "Operation not allowed"):
            call_readonly("not-a-real-token", "mail_send_approved", {})
        with self.assertRaisesRegex(ValueError, "Operation not allowed"):
            call_readonly("not-a-real-token", "mail_list_messages", {"brand": "emmake", "limit": 10})

    def selected_fixture(self):
        listing = ["MM-20261203-0003", "mail_list_messages", "fliparas", "Completado", summarize_inbox(self.fixture_inbox(), "fliparas"), "2026-12-03T11:00:00Z"]
        job = ["MM-20261203-0006", "mail_read_message", "fliparas", "Pendiente", json.dumps({"listing": listing[0], "uid": 123}), ""]
        payload = {"group": "fliparas", "data": {"found": True, "folder": "INBOX", "uidValidity": "42", "uid": 123,
                   "untrustedContent": True, "subject": "MM-READ-TEST-20261202-01",
                   "text": "PRIVATE BODY. Solicito presupuesto y reunión. No contactar."}}
        return listing, job, payload

    def test_selected_identity(self):
        listing, job, payload = self.selected_fixture()
        ref, validity = resolve_selection([HEADERS, listing, job], job)
        self.assertEqual(validity, "42")
        self.assertEqual(ref["uid"], 123)
        for field, value in [(2, "kairoseth"), (3, "Pendiente")]:
            altered = listing.copy()
            altered[field] = value
            with self.assertRaises(ValueError):
                resolve_selection([HEADERS, altered, job], job)
        with self.assertRaises(ValueError):
            resolve_selection([HEADERS, listing, listing, job], job)
        for field, value in [("uid", 124), ("uidValidity", "43"), ("found", False)]:
            altered = {"group": payload["group"], "data": dict(payload["data"], **{field:value})}
            with self.assertRaises(ValueError):
                summarize_selected(altered, "fliparas", ref, validity)

    def test_selected_signals_no_body(self):
        listing, job, payload = self.selected_fixture()
        ref, validity = resolve_selection([HEADERS, listing, job], job)
        result = summarize_selected(payload, "fliparas", ref, validity)
        parsed = json.loads(result)
        self.assertTrue(parsed["texto_disponible"])
        self.assertTrue(parsed["asunto_prueba_interna"])
        self.assertTrue(parsed["indicios_lexicos"]["presupuesto_precio"])
        self.assertTrue(parsed["indicios_lexicos"]["reunion_demo"])
        self.assertTrue(parsed["indicios_lexicos"]["baja_no_contactar"])
        self.assertTrue(parsed["requiere_revision"])
        self.assertNotIn("PRIVATE BODY", result)
        self.assertNotIn("Solicito", result)
        payload["data"]["text"] = None
        self.assertFalse(json.loads(summarize_selected(payload, "fliparas", ref, validity))["texto_disponible"])

    def test_selected_queue(self):
        listing, job, payload = self.selected_fixture()
        calls, writes = [], []
        count = process_queue(lambda r: [HEADERS, listing, job] if r == "A1:F200" else [job],
                              lambda r,v: writes.append((r,v)), lambda: self.fail("Unexpected status call"),
                              selected_check=lambda brand, uid, validity: calls.append((brand, uid, validity)) or payload)
        self.assertEqual(count, 1)
        self.assertEqual(calls, [("fliparas", 123, "42")])
        self.assertEqual(writes[0][0], "D3:F3")
        self.assertEqual(writes[0][1][0], "Completado")
        job[4] = '{"listing":"MM-20261203-0003","uid":999}'
        writes.clear()
        process_queue(lambda r: [HEADERS, listing, job] if r == "A1:F200" else [job],
                      lambda r,v: writes.append((r,v)), lambda: self.fail("Unexpected status call"),
                      selected_check=lambda *_: self.fail("Invalid UID must not be read"))
        self.assertEqual(writes[0][1][0], "Error")
        with self.assertRaisesRegex(ValueError, "Operation not allowed"):
            call_readonly("not-a-real-token", "mail_read_message", {"brand":"emmake","uid":123,"uidValidity":"42"})

if __name__ == "__main__":
    unittest.main()
