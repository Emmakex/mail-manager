# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
import json
from datetime import datetime, timezone
from unittest.mock import patch
from crm_status import HEADERS, pending_jobs, process_queue, call_mcp, call_local_send, LOCAL_SEND_URL
from crm_outbox import snapshot, prepare_result
from crm_reviewed_send import reviewed_reference, verified_submission
from test_crm_outbox import fixture, IDENT, BRAND, UID

PREP = "MM-20261203-0099"
JOB = "MM-20261203-0100"
def state():
    outreach, leads = fixture()
    args, fingerprint = snapshot(outreach, leads, BRAND, IDENT)
    saved = prepare_result({"id":UID,"digest":"a"*64,"brand":BRAND,"leadId":"LEAD-0099","status":"prepared"},
                           args, {"outreach":IDENT,"snapshot":fingerprint})
    rows = [HEADERS, [PREP,"mail_prepare_draft",BRAND,"Completado",json.dumps(saved),""],
            [JOB,"mail_send_approved",BRAND,"Pendiente",json.dumps({"preparation":PREP}),""]]
    outreach[1][11] = "Aprobado"
    return outreach,leads,rows,saved
def receipt(status):
    return {"id":UID,"brand":BRAND,"leadId":"LEAD-0099","status":status,"deliveryConfirmed":False,
            "messageId":None if status=="prepared" else "<"+UID+"@kairoseth.com>",
            "updatedAt":int(datetime.now(timezone.utc).timestamp()*1000)}

class TestReviewedDispatch(unittest.TestCase):
    def test_explicit_opt_in_and_fixed_transport(self):
        outreach,leads,rows,saved=state()
        self.assertEqual(list(pending_jobs(rows)),[])
        self.assertEqual(list(pending_jobs(rows,allow_reviewed=True)),[(3,rows[2])])
        args={"id":UID,"digest":"a"*64,"mode":"reviewed-v1"}
        with patch("crm_status._call_transport") as transport:
            with self.assertRaises(ValueError):call_local_send("a"*64,args)
            with self.assertRaises(ValueError):call_local_send("a"*64,dict(args,mode="legacy"),enabled=True)
            with self.assertRaises(ValueError):call_mcp("a"*64,"mail_send_approved",args,allow_prepare=True)
            transport.assert_not_called()
            call_local_send("a"*64,args,enabled=True)
            transport.assert_called_once_with(LOCAL_SEND_URL,"a"*64,"mail_send_approved",args)

    def test_approval_and_snapshot_changes_fail_closed(self):
        for index,value in [(11,"Pendiente"),(11,"Rechazado"),(14,"Changed"),(12,"Enviado"),(6,"other@example.invalid"),(17,"existing")]:
            outreach,leads,rows,_=state()
            outreach[1][index]=value
            with self.assertRaises(ValueError):
                reviewed_reference(rows[2][4],rows,BRAND,lambda:(outreach,leads))
        outreach,leads,rows,_=state()
        leads[1][11]="No contactar"
        with self.assertRaises(ValueError):
            reviewed_reference(rows[2][4],rows,BRAND,lambda:(outreach,leads))

    def test_dispatch_marker_and_receipt(self):
        outreach,leads,rows,saved=state()
        writes=[]; calls=[]
        def read(r):
            return rows if r=="A1:F200" else [rows[2]]
        def write(r,v):
            self.assertEqual(r,"D3:F3")
            writes.append(v);rows[2]=rows[2][:3]+v
        def send(args):
            self.assertEqual(rows[2][3],"Error")
            self.assertTrue(json.loads(rows[2][4])["no_reintentar"])
            calls.append(args)
            return receipt("accepted")
        n=process_queue(read,write,lambda:None,commercial_read=lambda:(outreach,leads),
                        receipt_check=lambda _:receipt("prepared"),send_check=send)
        self.assertEqual(n,1)
        self.assertEqual(calls,[{"id":UID,"digest":"a"*64,"mode":"reviewed-v1"}])
        self.assertEqual(len(writes),2)
        self.assertEqual(rows[2][3],"Completado")
        result=json.loads(rows[2][4])
        self.assertEqual(result["estado"],"accepted")
        self.assertEqual(result["message_id"],"<"+UID+"@kairoseth.com>")
        self.assertFalse(result["entrega_confirmada"])
        self.assertEqual(process_queue(read,write,lambda:None,commercial_read=lambda:(outreach,leads),
                         receipt_check=lambda _:receipt("accepted"),send_check=lambda _:self.fail("Duplicate dispatch")),0)

    def test_uncertain_or_existing_acceptance_never_resends(self):
        for status in ("accepted","sending","uncertain"):
            outreach,leads,rows,_=state()
            def write(r,v):rows[2]=rows[2][:3]+v
            process_queue(lambda r:rows if r=="A1:F200" else [rows[2]],write,lambda:None,
                          commercial_read=lambda:(outreach,leads),receipt_check=lambda _:receipt(status),
                          send_check=lambda _:self.fail("Previously claimed"))
            self.assertEqual(rows[2][3],"Completado" if status=="accepted" else "Error")
        outreach,leads,rows,_=state()
        def write(r,v):rows[2]=rows[2][:3]+v
        def fail(_):raise TimeoutError("private secret")
        process_queue(lambda r:rows if r=="A1:F200" else [rows[2]],write,lambda:None,
                      commercial_read=lambda:(outreach,leads),receipt_check=lambda _:receipt("prepared"),send_check=fail)
        self.assertEqual(rows[2][3],"Error")
        self.assertNotIn("private secret",rows[2][4])
        self.assertIn("Nunca repetir",rows[2][4])

    def test_bad_receipt_fails_closed(self):
        _,_,_,saved=state()
        with self.assertRaises(ValueError):
            verified_submission(dict(receipt("accepted"),messageId="<wrong@example.invalid>"),saved,PREP)
        with self.assertRaises(ValueError):
            verified_submission(dict(receipt("accepted"),updatedAt=True),saved,PREP)
        with self.assertRaises(ValueError):
            verified_submission(dict(receipt("accepted"),deliveryConfirmed=True),saved,PREP)

if __name__=="__main__":unittest.main()
