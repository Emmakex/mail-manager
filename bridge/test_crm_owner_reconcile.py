# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
import json
from datetime import datetime,timezone
from crm_owner_dispatch import dispatch_id
from crm_owner_reconcile import plan, reconcile_one, FOLLOW_HEADERS
from crm_reviewed_send import verified_submission
from test_crm_reviewed_send import state, receipt, PREP

class OwnerReconcileTests(unittest.TestCase):
    def fixture(self):
        o,l,rows,saved=state()
        # Real CRM stores prior notes; they must survive.
        l[1][16]="Original qualification"
        actual=receipt("accepted")
        result=verified_submission(actual,saved,PREP)
        now=actual["updatedAt"]
        stage={"state":"staged","draftId":saved["draft_id"],"draftDigest":saved["digest"],
               "expiresAt":now+300000,"attachment":None}
        rows[2]=[dispatch_id(saved,stage),"mail_send_approved","kairoseth","Completado",json.dumps(result),""]
        return o,l,rows,saved,stage,actual,[FOLLOW_HEADERS[:]]

    def test_exact_verified_receipt_updates_narrow_ranges(self):
        o,l,rows,saved,stage,actual,follow=self.fixture()
        updates=plan(rows,o,l,follow,lambda _:stage,lambda _:actual)
        self.assertEqual(len(updates),5)
        self.assertEqual(updates[0]["values"],[["Contactado"]])
        self.assertIn("Original qualification",updates[1]["values"][0][2])
        self.assertEqual(updates[2]["values"],[["Enviado"]])
        self.assertEqual(updates[3]["values"][0][1],actual["messageId"])
        self.assertIn("entrega y lectura no confirmadas",updates[4]["values"][0][6])
        self.assertEqual(updates[4]["values"][0][0],"SEG-0001")
        self.assertFalse(any("!P" in x["range"] for x in updates))

    def test_uncertain_wrong_receipt_and_human_changes_stop(self):
        o,l,rows,saved,stage,actual,follow=self.fixture()
        for bad in [dict(actual,status="uncertain"),dict(actual,messageId="<wrong@example.invalid>")]:
            self.assertIsNone(plan(rows,o,l,follow,lambda _:stage,lambda _:bad))
        self.assertIsNone(plan(rows,o,l,follow,lambda _:None,lambda _:actual))
        for index,value in [(11,"Rechazado"),(14,"Changed"),(12,"Enviado"),(18,"Already replied")]:
            old=o[1][index];o[1][index]=value
            self.assertIsNone(plan(rows,o,l,follow,lambda _:stage,lambda _:actual))
            o[1][index]=old
        l[1][11]="No contactar"
        self.assertIsNone(plan(rows,o,l,follow,lambda _:stage,lambda _:actual))

    def test_single_batch_and_no_repeat(self):
        import re
        o,l,rows,saved,stage,actual,follow=self.fixture()
        tables={"Clientes potenciales":l,"Outreach Center":o,"Seguimiento":follow}
        writes=[]
        def batch(changes):
            writes.append(changes)
            for change in changes:
                tab,cell=change["range"].split("!")
                m=re.match(r"([A-Z]+)([0-9]+)",cell)
                col=0
                for c in m[1]:col=col*26+ord(c)-64
                index=int(m[2])-1
                table=tables[tab.strip("'")]
                while len(table)<=index:table.append([])
                row=table[index]
                values=change["values"][0]
                while len(row)<col-1+len(values):row.append("")
                row[col-1:col-1+len(values)]=values
        args=(lambda _:rows,lambda:(o,l),lambda:follow,batch,lambda _:actual,lambda _:stage)
        self.assertTrue(reconcile_one(*args))
        self.assertFalse(reconcile_one(*args))
        self.assertEqual(len(writes),1)

    def test_prior_followup_or_manual_dispatch_does_not_duplicate(self):
        o,l,rows,saved,stage,actual,follow=self.fixture()
        follow.append(["SEG-0011",saved["leadId"],"Company","","","",actual["messageId"]])
        self.assertIsNone(plan(rows,o,l,follow,lambda _:stage,lambda _:actual))
        follow.pop()
        rows[2][0]="MM-20261203-0123"
        self.assertIsNone(plan(rows,o,l,follow,lambda _:stage,lambda _:actual))
