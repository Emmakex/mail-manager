# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import json
import unittest
from crm_contact import gmail_contact,contact_result
from crm_status import HEADERS,process_queue,call_readonly
from test_crm_outbox import fixture,IDENT

def gmail_fixture():
    outreach,leads=fixture()
    outreach[1][3]="Emmake"
    outreach[1][7]="clientes@emmake.com"
    outreach[1][17]="1234567890abcdef"
    leads[1][5]="Emmake"
    return outreach,leads
REF=json.dumps({"outreach":IDENT})
class TestContact(unittest.TestCase):
    def test_exact_gmail_route(self):
        outreach,leads=gmail_fixture()
        args,context=gmail_contact(REF,lambda:(outreach,leads))
        self.assertEqual(args,{"to":"test@example.invalid","leadId":"LEAD-0099"})
        self.assertEqual(len(context["snapshot"]),64)
        result=json.loads(contact_result({"blocked":True,"reserved":False},context))
        self.assertTrue(result["bloqueado"])
        self.assertFalse(result["envio_autorizado"])
        self.assertNotIn(args["to"],json.dumps(result))
        with self.assertRaises(ValueError):
            contact_result({"blocked":0,"reserved":False},context)
    def test_invalid_states_and_duplicates(self):
        for index,value in [(5,"Formulario"),(7,"wrong@example.invalid"),(10,"Pendiente"),(11,"Rechazado"),(12,"Enviado"),(14,"=IMPORTDATA(\"x\")"),(16,"sent")]:
            outreach,leads=gmail_fixture()
            outreach[1][index]=value
            with self.assertRaises(ValueError):
                gmail_contact(REF,lambda:(outreach,leads))
        outreach,leads=gmail_fixture()
        leads[1][11]="No contactar"
        with self.assertRaises(ValueError):
            gmail_contact(REF,lambda:(outreach,leads))
        outreach,leads=gmail_fixture()
        duplicate=outreach[1].copy()
        duplicate[0:4]=["OUT-0100","LEAD-0100","Other","Kairoseth"]
        duplicate[6]="TEST@example.invalid"
        outreach.append(duplicate)
        with self.assertRaises(ValueError):
            gmail_contact(REF,lambda:(outreach,leads))
    def test_queue_and_changed_snapshot(self):
        outreach,leads=gmail_fixture()
        job=["MM-20261203-0099","mail_check_contact","emmake","Pendiente",REF,""]
        writes,calls=[],[]
        def check(args):
            calls.append(args)
            return {"blocked":False,"reserved":False}
        process_queue(lambda r:[HEADERS,job] if r=="A1:F200" else [job],lambda r,v:writes.append(v),lambda:None,
                      commercial_read=lambda:(outreach,leads),contact_check=check)
        self.assertEqual(len(calls),1)
        self.assertEqual(writes[0][0],"Completado")
        self.assertFalse(json.loads(writes[0][1])["envio_autorizado"])
        writes.clear()
        def changing(args):
            outreach[1][14]="Changed"
            return {"blocked":False,"reserved":False}
        process_queue(lambda r:[HEADERS,job] if r=="A1:F200" else [job],lambda r,v:writes.append(v),lambda:None,
                      commercial_read=lambda:(outreach,leads),contact_check=changing)
        self.assertEqual(writes[0][0],"Error")
    def test_no_send_or_unbounded_lookup(self):
        for args in ({},{"to":"a@example.invalid,b@example.invalid","leadId":"LEAD-0099"},{"to":"a@example.invalid","leadId":"LEAD-0099","send":True}):
            with self.assertRaisesRegex(ValueError,"Operation not allowed"):
                call_readonly("invalid","mail_check_contact",args)
        with self.assertRaisesRegex(ValueError,"Operation not allowed"):
            call_readonly("invalid","mail_send_approved",{})
if __name__=="__main__":
    unittest.main()
