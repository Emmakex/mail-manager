# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
import json
from crm_prepare_request import prepare_reference
from crm_outbox import snapshot
from crm_status import HEADERS
from test_crm_outbox import fixture,IDENT,BRAND,UID

class TargetedPreparation(unittest.TestCase):
    def setUp(self):
        self.outreach,self.leads=fixture()
        self.args,digest=snapshot(self.outreach,self.leads,BRAND,IDENT)
        self.ref={"brand":BRAND,"outreach":IDENT,"snapshot":digest}
        self.job=["MM-20261205-0099","mail_prepare_draft",BRAND,"Pendiente",json.dumps({"outreach":IDENT,"snapshot":digest}),""]
        self.other=["MM-20261205-0098","mail_list_groups","todas","Pendiente","",""]
        self.rows=[HEADERS,self.other,self.job]
        self.calls=[]
        self.receipt_status="prepared"
    def read(self,cells):
        if cells=="A1:F200":return [r.copy() for r in self.rows]
        return [self.rows[int(cells.split(":")[0][1:])-1].copy()]
    def write(self,cells,values):
        self.rows[int(cells.split(":")[0][1:])-1][3:]=values
    def prepare(self,args):
        self.calls.append(args)
        return {"id":UID,"digest":"a"*64,"brand":BRAND,"leadId":"LEAD-0099","status":"prepared"}
    def receipt(self,ident):
        return {"id":ident,"brand":BRAND,"leadId":"LEAD-0099","status":self.receipt_status,"messageId":None,"deliveryConfirmed":False}
    def run_ref(self,ref=None,contact=None):
        return prepare_reference(self.ref if ref is None else ref,self.read,self.write,lambda:(self.outreach,self.leads),self.prepare,
                                 contact or (lambda _:{"blocked":False,"reserved":False}),self.receipt)
    def test_exact_target_and_completed_readback(self):
        result=self.run_ref()
        self.assertEqual(self.calls,[self.args])
        self.assertEqual(self.other[3],"Pendiente")
        self.assertEqual(self.job[3],"Completado")
        self.assertFalse(result["envio_autorizado"])
        self.assertEqual(self.run_ref(),result)
        self.assertEqual(len(self.calls),1)
        self.receipt_status="accepted"
        with self.assertRaises(ValueError):self.run_ref()
        self.assertEqual(len(self.calls),1)
    def test_no_matching_or_duplicate_or_raw_payload(self):
        for ref in (dict(self.ref,outreach="OUT-1234"),dict(self.ref,snapshot="b"*64),dict(self.ref,to="fixture@example.invalid")):
            with self.assertRaises(ValueError):self.run_ref(ref)
        duplicate=self.job.copy();duplicate[0]="MM-20261205-0100";self.rows.append(duplicate)
        with self.assertRaises(ValueError):self.run_ref()
        self.assertEqual(self.calls,[])
    def test_blocked_and_ambiguous_never_retry(self):
        self.job[3]="Error"
        self.job[4]=json.dumps({"outreach":IDENT,"snapshot":self.ref["snapshot"],"estado":"reservation_started","no_reintentar":True})
        with self.assertRaises(ValueError):self.run_ref()
        self.assertEqual(self.calls,[])
    def test_changed_crm_or_reserved_fails_closed(self):
        self.outreach[1][14]="Changed"
        with self.assertRaises(ValueError):self.run_ref()
        self.assertEqual(self.calls,[])
    def test_rejects_reserved_ledger(self):
        with self.assertRaises(ValueError):self.run_ref(contact=lambda _:{"blocked":False,"reserved":True})
        self.assertEqual(self.calls,[])
    def test_pending_row_changed_before_dispatch(self):
        reads=0
        def read(cells):
            nonlocal reads
            if cells=="A1:F200":
                reads+=1
                if reads==2:self.job[0]="MM-20261205-0101"
            return self.read(cells)
        with self.assertRaises(ValueError):
            prepare_reference(self.ref,read,self.write,lambda:(self.outreach,self.leads),self.prepare,
                              lambda _:{"blocked":False,"reserved":False},self.receipt)
        self.assertEqual(self.calls,[])
