# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Conservative reply candidates; no email body, raw header or automatic CRM mutation."""
import hashlib
import json
import re
from crm_outbox import BRANDS, UUID, matches, lookup, snapshot, receipt_reference, receipt_result, OUT_HEADERS, LEAD_HEADERS

def message_id(raw):
    if not isinstance(raw,str) or len(raw)>500:
        return None
    if raw.startswith("<") and raw.endswith(">"):
        raw=raw[1:-1]
    return raw if re.fullmatch(r"[^\s<>@]+@[^\s<>@]+",raw) else None

def expected_reply(raw, rows, brand, commercial_read, receipt_check):
    ref=json.loads(raw)
    if not isinstance(ref,dict):
        raise ValueError("Invalid reply reference")
    domain=BRANDS[brand][1].split("@")[1]
    if set(ref)=={"internal_message_id"}:
        original=message_id(ref["internal_message_id"])
        if not original or not matches(UUID+"@"+re.escape(domain),original):
            raise ValueError("Invalid internal reference")
        # Explicit owner-supplied reference from independently verified SMTP test.
        return original,"clientes@emmake.com",{"tipo":"prueba_interna","referencia_sha256":hashlib.sha256(original.encode()).hexdigest()}
    if set(ref)!={"preparation"}:
        raise ValueError("Invalid commercial reference")
    saved,preparation=receipt_reference(raw,rows,brand)
    receipt=receipt_check(saved["draft_id"])
    verified=receipt_result(receipt,saved,preparation)
    original=message_id(receipt.get("messageId"))
    if verified["estado"]!="accepted" or original!=saved["draft_id"]+"@"+domain:
        raise ValueError("No accepted original submission")
    outreach,leads=commercial_read()
    row=lookup(outreach,OUT_HEADERS,saved["outreach"])
    lead=lookup(leads,LEAD_HEADERS,saved["leadId"])
    if row[1]!=saved["leadId"] or row[10:12]!=["Verificado","Aprobado"] or row[12] not in ("Enviado","Respondido") or not row[16] or message_id(row[17])!=original:
        raise ValueError("CRM submission not reconciled")
    # Recover original draft snapshot using the current immutable commercial fields.
    # A changed contact/basis/body fails closed; other post-send fields can change.
    original_row=list(row)
    original_row[11:13]=["Pendiente","Borrador"]
    original_row[16:19]=["","",""]
    original_lead=list(lead)
    original_lead[11]="Cualificado"
    original_outreach=[outreach[0]]+[original_row if r and r[0]==row[0] else r for r in outreach[1:]]
    original_leads=[leads[0]]+[original_lead if r and r[0]==lead[0] else r for r in leads[1:]]
    args,digest=snapshot(original_outreach,original_leads,brand,row[0])
    if digest!=saved.get("snapshot"):
        raise ValueError("Original CRM snapshot changed")
    return original,args["to"],{"tipo":"comercial","preparacion":preparation,"outreach":row[0],"leadId":row[1],"draft_id":saved["draft_id"]}

def match_reply(payload,brand,expected,summarize_inbox):
    # Reuse the full inbox schema validation; nothing from arbitrary headers is exported.
    safe=json.loads(summarize_inbox(payload,brand))
    original,sender,context=expected
    hits=[]
    seen=set()
    for msg in payload["data"]["messages"]:
        from_list=msg["from"]
        incoming=message_id(msg.get("messageId"))
        if message_id(msg["inReplyTo"])!=original or len(from_list)!=1 or from_list[0].lower()!=sender.lower() or not incoming or incoming==original:
            continue
        if incoming in seen:
            continue
        seen.add(incoming)
        hits.append(msg["uid"])
    return json.dumps({"marca":brand,"carpeta":"INBOX","uidValidity":safe["uidValidity"],"consultados":safe["consultados"],"coincidencias":hits,"requiere_revision":True,"datos_no_confiables":True,**context},separators=(",",":"),ensure_ascii=False)
