# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import json
import unittest
from crm_reply_prepare import REPLY_HEADERS, reply_snapshot, prepare_reply_reference
from crm_outbox import OUT_HEADERS, LEAD_HEADERS
from crm_status import HEADERS, pending_jobs, call_mcp
from unittest.mock import patch

BRAND="kairoseth"
ORIGINAL="11111111-1111-4111-8111-111111111111"
DRAFT="22222222-2222-4222-8222-222222222222"
MESSAGE="<"+ORIGINAL+"@kairoseth.com>"
INCOMING="<fixture+partner@example.invalid>"
class ReplyPreparationTest(unittest.TestCase):
    def setUp(self):
        self.out=[OUT_HEADERS,["OUT-9999","LEAD-9999","Fixture","Kairoseth","Alta","Email","team@example.invalid","clientes@kairoseth.com","https://example.invalid/partners","Explicit invitation","Verificado","Aprobado","Respondido","Partner proposal","First contact","","2026-12-01",MESSAGE,"Human reply","",""]]
        self.leads=[LEAD_HEADERS,["LEAD-9999","Fixture","https://example.invalid","Tech","Spain","Kairoseth","API","Invitation","https://example.invalid/partners","2026-12-01","Alta","Contactado","team@example.invalid","Authorized","","",""]]
        self.replies=[REPLY_HEADERS,["REP-9999","OUT-9999","Kairoseth",7,"1234",INCOMING,"person@example.invalid","Re: Partner proposal","Synthetic reply","Explicit preparation requested by owner","Autorizada","Borrador"]]
        self.args,digest,_=reply_snapshot(self.replies,self.out,self.leads,BRAND,"REP-9999")
        self.ref={"brand":BRAND,"reply":"REP-9999","snapshot":digest}
        self.job=["MM-20261215-9999","mail_prepare_reply",BRAND,"Pendiente",json.dumps({"reply":self.ref["reply"],"snapshot":digest}),""]
        self.other=["MM-20261215-9998","mail_list_groups","todas","Pendiente","",""]
        self.rows=[HEADERS,self.other,self.job]
        self.calls=[]
        self.receipt_status="prepared"
        self.fail=False
    def read(self,cells):
        if cells!="A1:F200":raise ValueError("unexpected read")
        return [r.copy() for r in self.rows]
    def write(self,cells,values):
        if cells!="D3:F3":raise ValueError("unexpected write")
        self.job[3:]=values
    def prepare(self,args):
        self.calls.append(args)
        self.assertEqual(self.job[3],"Error")
        self.assertEqual(json.loads(self.job[4])["estado"],"reservation_started")
        if self.fail:raise ValueError("synthetic transport loss")
        return {"id":DRAFT,"digest":"b"*64,"brand":BRAND,"leadId":"LEAD-9999","replyId":"REP-9999","status":"prepared"}
    def receipt(self,ident):
        if ident==ORIGINAL:return {"id":ident,"brand":BRAND,"leadId":"LEAD-9999","status":"accepted","messageId":MESSAGE,"deliveryConfirmed":False}
        return {"id":ident,"brand":BRAND,"leadId":"LEAD-9999","status":self.receipt_status,"messageId":None,"deliveryConfirmed":False}
    def run_ref(self,ref=None):
        return prepare_reply_reference(self.ref if ref is None else ref,self.read,self.write,lambda:(self.out,self.leads),lambda:self.replies,self.prepare,self.receipt)
    def test_exact_target_no_timer_and_no_second_reservation(self):
        self.assertEqual([j[0] for _,j in pending_jobs(self.rows)], [self.other[0]])
        result=self.run_ref()
        self.assertEqual(self.job[3],"Completado")
        self.assertFalse(result["envio_autorizado"])
        self.assertEqual(self.run_ref(),result)
        self.assertEqual(self.calls,[self.args])
        self.assertEqual(self.other[3],"Pendiente")
    def test_unknown_result_never_retry(self):
        self.fail=True
        with self.assertRaises(ValueError):self.run_ref()
        with self.assertRaises(ValueError):self.run_ref()
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.job[3],"Error")
    def test_bad_snapshot_raw_fields_and_unapproved_reply(self):
        for ref in (dict(self.ref,body="unsafe"),dict(self.ref,snapshot="b"*64)):
            with self.assertRaises(ValueError):self.run_ref(ref)
        self.replies[1][10]="Pendiente"
        with self.assertRaises(ValueError):self.run_ref()
        self.assertEqual(self.calls,[])
    def test_duplicate_incoming_and_queue_denied(self):
        dup=self.replies[1].copy();dup[0]="REP-9998";self.replies.append(dup)
        with self.assertRaises(ValueError):self.run_ref()
        self.replies.pop()
        dup=self.job.copy();dup[0]="MM-20261215-9997";self.rows.append(dup)
        with self.assertRaises(ValueError):self.run_ref()
        self.assertEqual(self.calls,[])
    def test_changed_body_and_wrong_recipient_denied(self):
        self.replies[1][8]="Changed"
        with self.assertRaises(ValueError):self.run_ref()
        self.replies[1][6]="person@other.invalid"
        with self.assertRaises(ValueError):reply_snapshot(self.replies,self.out,self.leads,BRAND,"REP-9999")
        self.assertEqual(self.calls,[])
    def test_transport_allowlist_is_separate(self):
        with patch("crm_status._call_transport",return_value={"fixture":True}) as mock:
            with self.assertRaises(ValueError):call_mcp("fixture","mail_prepare_reply",self.args)
            with self.assertRaises(ValueError):call_mcp("fixture","mail_prepare_reply",self.args,allow_prepare=True)
            self.assertEqual(mock.call_count,0)
            self.assertEqual(call_mcp("fixture","mail_prepare_reply",self.args,allow_reply=True),{"fixture":True})
            self.assertEqual(mock.call_count,1)
