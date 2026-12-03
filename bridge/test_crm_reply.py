# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
import json
from crm_status import HEADERS, process_queue, summarize_inbox, call_readonly
from crm_outbox import snapshot
from crm_reply import expected_reply, match_reply
from test_crm_outbox import fixture, IDENT, BRAND, UID

ORIGINAL=UID+"@kairoseth.com"
SENDER="test@example.invalid"
def inbox(sender=SENDER,parent=ORIGINAL):
    return {"group":BRAND,"data":{"folder":"INBOX","uidValidity":"42","untrustedContent":True,"messages":[
      {"uid":12,"received":"2026-12-03T11:00:00Z","from":[sender],"subject":"Untrusted subject","messageId":"<reply@example.invalid>","inReplyTo":"<"+parent+">"}]}}

def commercial_fixture():
    outreach,leads=fixture()
    args,digest=snapshot(outreach,leads,BRAND,IDENT)
    saved={"outreach":IDENT,"snapshot":digest,"leadId":args["leadId"],"marca":BRAND,"draft_id":UID,"digest":"a"*64,"estado":"prepared","envio_autorizado":False}
    rows=[HEADERS,["MM-20261203-0099","mail_prepare_draft",BRAND,"Completado",json.dumps(saved),""]]
    outreach[1][11:13]=["Aprobado","Enviado"]
    outreach[1][16:18]=[46359,"<"+ORIGINAL+">"]
    leads[1][11]="Contactado"
    receipt={"id":UID,"brand":BRAND,"leadId":args["leadId"],"status":"accepted","messageId":"<"+ORIGINAL+">","deliveryConfirmed":False}
    return rows,outreach,leads,receipt

class TestReply(unittest.TestCase):
    def test_internal_scope(self):
        ref=json.dumps({"internal_message_id":"<"+ORIGINAL+">"})
        expected=expected_reply(ref,[HEADERS],BRAND,None,None)
        self.assertEqual(expected[:2],(ORIGINAL,"clientes@emmake.com"))
        result=json.loads(match_reply(inbox("clientes@emmake.com"),BRAND,expected,summarize_inbox))
        self.assertEqual(result["coincidencias"],[12])
        self.assertEqual(result["tipo"],"prueba_interna")
        self.assertNotIn("leadId",result)
        self.assertNotIn(ORIGINAL,json.dumps(result))
        with self.assertRaises(ValueError):
            expected_reply(ref,[HEADERS],"fliparas",None,None)

    def test_commercial_binding(self):
        rows,outreach,leads,receipt=commercial_fixture()
        expected=expected_reply(json.dumps({"preparation":rows[1][0]}),rows,BRAND,lambda:(outreach,leads),lambda _:receipt)
        result=json.loads(match_reply(inbox(),BRAND,expected,summarize_inbox))
        self.assertEqual(result["leadId"],"LEAD-0099")
        self.assertEqual(result["coincidencias"],[12])
        self.assertTrue(result["requiere_revision"])
        self.assertNotIn(SENDER,json.dumps(result))

    def test_wrong_sender_parent_and_duplicate(self):
        expected=(ORIGINAL,SENDER,{"tipo":"prueba_interna"})
        for payload in [inbox("wrong@example.invalid"),inbox(parent="other@example.invalid")]:
            self.assertEqual(json.loads(match_reply(payload,BRAND,expected,summarize_inbox))["coincidencias"],[])
        payload=inbox()
        payload["data"]["messages"].append(dict(payload["data"]["messages"][0],uid=13))
        self.assertEqual(len(json.loads(match_reply(payload,BRAND,expected,summarize_inbox))["coincidencias"]),1)
        payload=inbox()
        payload["data"]["messages"][0]["from"].append("other@example.invalid")
        self.assertEqual(json.loads(match_reply(payload,BRAND,expected,summarize_inbox))["coincidencias"],[])

    def test_receipt_and_snapshot_fail_closed(self):
        rows,outreach,leads,receipt=commercial_fixture()
        ref=json.dumps({"preparation":rows[1][0]})
        for altered in [dict(receipt,status="prepared"),dict(receipt,messageId="<other@example.invalid>")]:
            with self.assertRaises(ValueError):
                expected_reply(ref,rows,BRAND,lambda:(outreach,leads),lambda _:altered)
        outreach[1][14]="Changed body after submission"
        with self.assertRaises(ValueError):
            expected_reply(ref,rows,BRAND,lambda:(outreach,leads),lambda _:receipt)

    def test_queue_no_export_and_no_direct_rpc(self):
        job=["MM-20261203-0098","mail_match_reply",BRAND,"Pendiente",json.dumps({"internal_message_id":"<"+ORIGINAL+">"}),""]
        writes=[]
        process_queue(lambda r:[HEADERS,job] if r=="A1:F200" else [job],lambda r,v:writes.append(v),lambda:None,
                      inbox_check=lambda b:inbox("clientes@emmake.com"),commercial_read=lambda:None,receipt_check=lambda _:None)
        self.assertEqual(writes[0][0],"Completado")
        self.assertEqual(json.loads(writes[0][1])["coincidencias"],[12])
        self.assertNotIn("Untrusted subject",writes[0][1])
        with self.assertRaisesRegex(ValueError,"Operation not allowed"):
            call_readonly("invalid","mail_match_reply",{})

if __name__=="__main__":
    unittest.main()
