# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
import json
from crm_status import HEADERS, process_queue, call_readonly, call_mcp
from crm_outbox import OUT_HEADERS, LEAD_HEADERS, snapshot, prepare_result, receipt_reference, receipt_result, check_draft_contact

IDENT = "OUT-0099"
BRAND = "kairoseth"
UID = "12345678-1234-4234-8234-123456789abc"
def fixture():
    outreach = [IDENT,"LEAD-0099","Example","Kairoseth","Alta","Email","test@example.invalid","clientes@kairoseth.com","https://example.invalid/invitation","Synthetic specific invitation","Verificado","Pendiente","Borrador","Example subject","Example body","","","","","",""]
    lead = ["LEAD-0099","Example","https://example.invalid","Testing","","Kairoseth","","","","","Alta","Cualificado","test@example.invalid","Synthetic invitation","","",""]
    return [OUT_HEADERS,outreach],[LEAD_HEADERS,lead]

class TestOutboxBridge(unittest.TestCase):
    def test_exact_snapshot_and_no_send(self):
        outreach,leads=fixture()
        args,digest=snapshot(outreach,leads,BRAND,IDENT)
        self.assertEqual(args["to"],"test@example.invalid")
        self.assertEqual(len(digest),64)
        outreach[1][14]="Modified body"
        self.assertNotEqual(snapshot(outreach,leads,BRAND,IDENT)[1],digest)
        for op in ("mail_send_approved","mail_prepare_draft"):
            with self.assertRaisesRegex(ValueError,"Operation not allowed"):
                call_readonly("invalid",op,args)
        with self.assertRaisesRegex(ValueError,"Operation not allowed"):
            call_mcp("invalid","mail_send_approved",args,allow_prepare=True)

    def test_reject_unsafe_states(self):
        for index,value in [(5,"Formulario"),(7,"wrong@example.invalid"),(10,"Pendiente"),(11,"Rechazado"),(12,"Enviado"),(14,"=IMPORTDATA(\"x\")"),(17,"existing-message")]:
            outreach,leads=fixture()
            outreach[1][index]=value
            with self.assertRaises(ValueError):
                snapshot(outreach,leads,BRAND,IDENT)
        outreach,leads=fixture()
        leads[1][11]="No contactar"
        with self.assertRaises(ValueError):
            snapshot(outreach,leads,BRAND,IDENT)

    def test_cross_brand_duplicate(self):
        outreach,leads=fixture()
        duplicate=outreach[1].copy()
        duplicate[0:4]=["OUT-0100","LEAD-0100","Other","Emmake"]
        duplicate[6]="TEST@example.invalid"
        outreach.append(duplicate)
        with self.assertRaises(ValueError):
            snapshot(outreach,leads,BRAND,IDENT)

    def test_queue_and_receipt(self):
        outreach,leads=fixture()
        args,digest=snapshot(outreach,leads,BRAND,IDENT)
        ref={"outreach":IDENT,"snapshot":digest}
        job=["MM-20261203-0099","mail_prepare_draft",BRAND,"Pendiente",json.dumps(ref),""]
        response={"id":UID,"digest":"a"*64,"brand":BRAND,"leadId":"LEAD-0099","status":"prepared"}
        writes,calls=[],[]
        state=list(job)
        def read(r):
            return [HEADERS,state] if r=="A1:F200" else [state]
        def write(r,v):
            writes.append(v)
            state[3:]=v
        process_queue(read,write,lambda:None,commercial_read=lambda:(outreach,leads),
                      contact_check=lambda _:{"blocked":False,"reserved":False},prepare_check=lambda a:calls.append(a) or response)
        self.assertEqual(calls,[args])
        self.assertEqual(writes[0][0],"Error")
        self.assertEqual(json.loads(writes[0][1])["estado"],"reservation_started")
        self.assertEqual(writes[-1][0],"Completado")
        result=json.loads(writes[-1][1])
        self.assertFalse(result["envio_autorizado"])
        self.assertNotIn("Example body",writes[-1][1])
        completed=job[:3]+writes[-1]
        receipt=["MM-20261203-0100","mail_get_receipt",BRAND,"Pendiente",json.dumps({"preparation":job[0]}),""]
        writes.clear()
        process_queue(lambda r:[HEADERS,completed,receipt] if r=="A1:F200" else [receipt],lambda r,v:writes.append(v),lambda:None,
                      receipt_check=lambda id:{"id":id,"brand":BRAND,"leadId":"LEAD-0099","status":"prepared","deliveryConfirmed":False})
        self.assertEqual(writes[0][0],"Completado")
        self.assertFalse(json.loads(writes[0][1])["entrega_confirmada"])

    def test_stale_snapshot_no_reservation(self):
        outreach,leads=fixture()
        job=["MM-20261203-0099","mail_prepare_draft",BRAND,"Pendiente",json.dumps({"outreach":IDENT,"snapshot":"a"*64}),""]
        writes=[]
        process_queue(lambda r:[HEADERS,job] if r=="A1:F200" else [job],lambda r,v:writes.append(v),lambda:None,
                      commercial_read=lambda:(outreach,leads),contact_check=lambda _:self.fail("Stale draft must not check contact"),prepare_check=lambda _:self.fail("Stale draft must not be reserved"))
        self.assertEqual(writes[0][0],"Error")

    def test_duplicate_lead_and_invalid_ledger_flags(self):
        outreach,leads=fixture()
        other=leads[1].copy(); other[0]="LEAD-0100"
        other[12]="TEST@example.invalid"; leads.append(other)
        with self.assertRaises(ValueError):
            snapshot(outreach,leads,BRAND,IDENT)
        for data in ({"blocked":True,"reserved":False},{"blocked":False,"reserved":True},
                     {"blocked":0,"reserved":False},{"blocked":False,"reserved":False,"other":1},None):
            with self.assertRaises(ValueError):
                check_draft_contact(data)

    def test_fail_closed_and_no_automatic_repeat_after_marker(self):
        for mode in ("blocked","reserved","changed_before","lost_response","changed_after"):
            with self.subTest(mode=mode):
                outreach,leads=fixture()
                args,digest=snapshot(outreach,leads,BRAND,IDENT)
                job=["MM-20261203-0099","mail_prepare_draft",BRAND,"Pendiente",json.dumps({"outreach":IDENT,"snapshot":digest}),""]
                writes,calls,checks=[],[],[]
                def read(r):
                    return [HEADERS,job] if r=="A1:F200" else [job]
                def write(r,v):
                    writes.append(v);job[3:]=v
                def check(a):
                    checks.append(a)
                    if mode=="changed_before":
                        outreach[1][14]="Changed"
                    return {"blocked":mode=="blocked","reserved":mode=="reserved"}
                def prepare(a):
                    calls.append(a)
                    if mode=="lost_response":
                        raise RuntimeError("transport lost")
                    if mode=="changed_after":
                        outreach[1][14]="Changed after reservation"
                    return {"id":UID,"digest":"a"*64,"brand":BRAND,"leadId":"LEAD-0099","status":"prepared"}
                run=lambda:process_queue(read,write,lambda:None,commercial_read=lambda:(outreach,leads),
                                          contact_check=check,prepare_check=prepare)
                run()
                self.assertEqual(job[3],"Error")
                self.assertEqual(len(calls),1 if mode in ("lost_response","changed_after") else 0)
                if mode=="lost_response":
                    self.assertEqual(json.loads(job[4])["estado"],"reservation_started")
                if mode=="changed_after":
                    result=json.loads(job[4])
                    self.assertTrue(result["crm_snapshot_changed"])
                    self.assertEqual(result["draft_id"],UID)
                    self.assertFalse(result["envio_autorizado"])
                before=len(calls)
                run()
                self.assertEqual(len(calls),before)

    def test_receipt_identity_and_not_delivered(self):
        ref={"draft_id":UID,"marca":BRAND,"leadId":"LEAD-0099","outreach":IDENT}
        data={"id":UID,"brand":BRAND,"leadId":"LEAD-0099","status":"accepted","deliveryConfirmed":False}
        self.assertFalse(receipt_result(data,ref,"MM-20261203-0099")["entrega_confirmada"])
        with self.assertRaises(ValueError):
            receipt_result(dict(data,deliveryConfirmed=True),ref,"MM-20261203-0099")
        with self.assertRaises(ValueError):
            receipt_result(dict(data,brand="fliparas"),ref,"MM-20261203-0099")

if __name__=="__main__":
    unittest.main()
