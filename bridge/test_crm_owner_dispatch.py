# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
import json
from datetime import datetime, timezone
from crm_owner_dispatch import candidate, enqueue_one, dispatch_id
from test_crm_reviewed_send import state, receipt, PREP
from crm_status import process_queue

class OwnerDispatchTests(unittest.TestCase):
    def fixture(self):
        outreach, leads, rows, saved = state()
        rows.pop() # only prepared source
        now = int(datetime.now(timezone.utc).timestamp()*1000)
        stage = {"state":"staged","draftId":saved["draft_id"],"draftDigest":saved["digest"],"expiresAt":now+300000,"attachment":None}
        return outreach,leads,rows,saved,stage,now

    def test_exact_approval_queues_once_and_reuses_transport(self):
        o,l,rows,saved,stage,now=self.fixture()
        def read(r):
            if r=="A1:F200":return [list(x) for x in rows]
            n=int(r.split(":")[0][1:])
            return [rows[n-1]] if n<=len(rows) else []
        def write_new(r,v):
            self.assertEqual(r,"A3:E3")
            rows.append(v+[""])
        commercial=lambda:(o,l)
        self.assertTrue(enqueue_one(read,write_new,commercial,lambda _:stage,lambda:now))
        self.assertFalse(enqueue_one(read,write_new,commercial,lambda _:stage,lambda:now))
        def write(r,v):rows[2]=rows[2][:3]+v
        calls=[]
        def send(args):calls.append(args);return receipt("accepted")
        process_queue(read,write,lambda:None,commercial_read=commercial,receipt_check=lambda _:receipt("prepared"),send_check=send)
        self.assertEqual(len(calls),1)
        self.assertEqual(json.loads(rows[2][4])["estado"],"accepted")
        self.assertFalse(enqueue_one(read,write_new,commercial,lambda _:stage,lambda:now))

    def test_rejects_missing_expired_mismatch_or_unapproved(self):
        o,l,rows,saved,stage,now=self.fixture()
        for bad in [None,dict(stage,expiresAt=now),dict(stage,draftDigest="0"*64),dict(stage,state="prepared"),
                    dict(stage,attachment={"filename":"../bad.pdf","sha256":"a"*64,"size":20})]:
            self.assertIsNone(candidate(rows,lambda:(o,l),lambda _:bad,now))
        for field,value in [(11,"Pendiente"),(11,"Rechazado"),(14,"Changed"),(12,"Enviado")]:
            old=o[1][field];o[1][field]=value
            self.assertIsNone(candidate(rows,lambda:(o,l),lambda _:stage,now))
            o[1][field]=old
        l[1][11]="No contactar"
        self.assertIsNone(candidate(rows,lambda:(o,l),lambda _:stage,now))

    def test_existing_manual_dispatch_and_uncertain_error_block(self):
        o,l,rows,saved,stage,now=self.fixture()
        for status,data in [("Pendiente",json.dumps({"preparation":PREP})),
                            ("Error",json.dumps({"preparacion":PREP,"no_reintentar":True})),
                            ("Error","Uncertain legacy result")]:
            rows.append(["MM-20261203-0123","mail_send_approved","kairoseth",status,data,""])
            self.assertIsNone(candidate(rows,lambda:(o,l),lambda _:stage,now))
            rows.pop()
        rows.append([dispatch_id(saved,stage),"mail_list_groups","todas","Completado","",""])
        self.assertIsNone(candidate(rows,lambda:(o,l),lambda _:stage,now))

    def test_changed_queue_and_nonempty_target_do_not_write(self):
        o,l,rows,saved,stage,now=self.fixture()
        calls=[]
        def read(r):
            if r=="A1:F200":
                calls.append(r)
                return rows if len(calls)==1 else rows+[["other"]]
            return []
        self.assertFalse(enqueue_one(read,lambda *_:self.fail("Unexpected write"),lambda:(o,l),lambda _:stage,lambda:now))
        self.assertFalse(enqueue_one(lambda r:rows if r=="A1:F200" else [["occupied"]],
                         lambda *_:self.fail("Unexpected write"),lambda:(o,l),lambda _:stage,lambda:now))
