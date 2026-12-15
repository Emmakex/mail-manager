# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Targeted reply preparation under the existing CRM execution lock.
No SMTP, approvals, raw OAuth email arguments, or automated queue scanning.
An explicit CRM reply is bound to an already accepted original and exact INBOX
message; the private mailbox service re-reads that envelope independently.
"""
import hashlib
import json
import re
from datetime import datetime, timezone
from crm_outbox import BRANDS, HASH, UUID, OUT_HEADERS, LEAD_HEADERS, lookup, matches
from crm_status import HEADERS, row6, valid_uid

REPLY_TAB = "'Respuestas comerciales'"
REPLY_RANGE = "A1:L1000"
REPLY_HEADERS = ["ID respuesta", "ID contacto comercial", "Marca", "UID INBOX", "UIDVALIDITY",
                 "Message-ID entrante", "Remitente entrante", "Asunto", "Mensaje / borrador",
                 "Evidencia / condiciones", "Autorización de preparación", "Estado"]
REPLY_ID = r"REP-[0-9]{4,12}"
OUT_ID = r"OUT-[0-9]{4,12}"
MESSAGE_ID = r"<[A-Za-z0-9._%+=!#$&'*^~-]{1,250}@[A-Za-z0-9.-]{1,240}>"
ADDRESS = r"[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+"

def reference(value):
    if not isinstance(value, dict) or set(value) != {"brand", "reply", "snapshot"} or \
            not isinstance(value["brand"], str) or value["brand"] not in BRANDS or \
            not matches(REPLY_ID, value["reply"]) or not matches(HASH, value["snapshot"]):
        raise ValueError("Invalid reply preparation reference")
    return value

def clean(value, low, high, pattern=None):
    if not isinstance(value, str) or not low <= len(value) <= high or value.startswith("=") or \
            (pattern and not matches(pattern, value)):
        raise ValueError("Invalid reply field")
    return value

def canonical_number(value):
    if type(value) is int:
        return str(value)
    return clean(value, 1, 10, r"[1-9][0-9]{0,9}")

def domain(address):
    return clean(address, 3, 254, ADDRESS).rsplit("@", 1)[1].lower()

def reply_snapshot(replies, outreach, leads, brand, ident):
    label, sender = BRANDS[brand]
    if not matches(REPLY_ID, ident):
        raise ValueError("Invalid reply identity")
    rr = lookup(replies, REPLY_HEADERS, ident)
    original_out = lookup(outreach, OUT_HEADERS, clean(rr[1], 8, 16, OUT_ID))
    lead = lookup(leads, LEAD_HEADERS, original_out[1])
    if rr[2] != label or rr[10:12] != ["Autorizada", "Borrador"] or \
            original_out[2:4] != [lead[1], label] or lead[5] != label or \
            lead[11] not in ("Contactado", "Reunión", "Propuesta", "Negociación", "Ganado") or \
            original_out[5] != "Email" or original_out[7] != sender or \
            original_out[10:13] != ["Verificado", "Aprobado", "Respondido"] or not original_out[16]:
        raise ValueError("Reply not eligible")
    if not matches(r"LEAD-[0-9]{4,12}", original_out[1]):
        raise ValueError("Invalid lead")
    original_message = clean(original_out[17], 5, 500, MESSAGE_ID)
    original_id = original_message[1:].split("@", 1)[0]
    if not matches(UUID, original_id) or original_message != "<"+original_id+"@"+sender.split("@")[1]+">":
        raise ValueError("Invalid original message reference")
    uid = int(canonical_number(rr[3]))
    validity = canonical_number(rr[4])
    if not valid_uid(uid) or not matches(r"[1-9][0-9]{0,9}", validity):
        raise ValueError("Invalid mailbox identity")
    incoming = clean(rr[5], 5, 500, MESSAGE_ID)
    if incoming.lower() == original_message.lower() or any(
            row and row[0] != ident and len(row)>5 and isinstance(row[5], str) and row[5].lower()==incoming.lower()
            for row in replies[1:]):
        raise ValueError("Duplicate or self-referential incoming message")
    address = clean(rr[6], 3, 254, ADDRESS)
    if domain(address) != domain(original_out[6]) or address.lower() == sender.lower() or \
            not isinstance(lead[12], str) or lead[12].lower() != original_out[6].lower():
        raise ValueError("Reply recipient mismatch")
    subject = clean(rr[7], 1, 200, r"[^\x00-\x1f\x7f]+")
    if subject != "Re: "+clean(original_out[13], 1, 200, r"[^\x00-\x1f\x7f]+"):
        raise ValueError("Reply subject mismatch")
    body = clean(rr[8], 1, 12000, r"[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+")
    basis = clean(rr[9], 10, 500, r"[^\x00-\x1f\x7f]+")
    args = {"brand":brand,"replyId":ident,"leadId":original_out[1],"originalId":original_id,
            "uid":uid,"uidValidity":validity,"expectedMessageId":incoming,"expectedFrom":address,
            "subject":subject,"body":body,"basis":basis}
    snapshot = {"reply":ident,"outreach":original_out[0],"args":args,
                "originalMessageId":original_message,"originalRecipient":original_out[6],"sender":sender}
    digest = hashlib.sha256(json.dumps(snapshot,ensure_ascii=False,sort_keys=True,separators=(",",":")).encode()).hexdigest()
    return args,digest,snapshot

def queue_row(rows, ref):
    if not rows or rows[0] != HEADERS or len(rows)>200:
        raise ValueError("Unexpected queue")
    found=[]
    for number,raw in enumerate(rows[1:],2):
        job=row6(raw)
        if job[1:3]!=["mail_prepare_reply",ref["brand"]]:
            continue
        value=json.loads(job[4])
        if not isinstance(value,dict):
            raise ValueError("Invalid reply queue")
        if value.get("reply")==ref["reply"]:
            found.append((number,job,value))
    if len(found)!=1:
        raise ValueError("Unique reply queue reference required")
    number,job,value=found[0]
    if not matches(r"MM-[0-9]{8}-[0-9]{4,8}",job[0]) or \
            sum(bool(row) and row[0]==job[0] for row in rows[1:])!=1 or value.get("snapshot")!=ref["snapshot"]:
        raise ValueError("Reply queue identity mismatch")
    return number,job,value

def verify_receipt(data, brand, lead, ident, status, message):
    if not isinstance(data,dict) or data.get("id")!=ident or data.get("brand")!=brand or \
            data.get("leadId")!=lead or data.get("status")!=status or data.get("messageId")!=message or \
            data.get("deliveryConfirmed") is not False:
        raise ValueError("Reply receipt mismatch")

def prepare_reply_reference(raw, read, write, commercial_read, reply_read, prepare_check, receipt_check):
    ref=reference(raw)
    def fresh():
        outreach,leads=commercial_read()
        args,digest,snapshot=reply_snapshot(reply_read(),outreach,leads,ref["brand"],ref["reply"])
        if digest!=ref["snapshot"]:
            raise ValueError("Reply snapshot changed")
        verify_receipt(receipt_check(args["originalId"]),ref["brand"],args["leadId"],
                       args["originalId"],"accepted",snapshot["originalMessageId"])
        return args,snapshot
    def validate_result(result,args,snapshot):
        if not isinstance(result,dict) or set(result)!={"reply","snapshot","outreach","leadId","marca","draft_id","digest","estado","envio_autorizado"} or \
                result["reply"]!=ref["reply"] or result["snapshot"]!=ref["snapshot"] or \
                result["outreach"]!=snapshot["outreach"] or result["leadId"]!=args["leadId"] or \
                result["marca"]!=ref["brand"] or result["estado"]!="prepared" or result["envio_autorizado"] is not False or \
                not matches(UUID,result["draft_id"]) or not matches(HASH,result["digest"]):
            raise ValueError("Reply reservation identity mismatch")
        verify_receipt(receipt_check(result["draft_id"]),ref["brand"],args["leadId"],result["draft_id"],"prepared",None)
        return result
    args,snapshot=fresh()
    number,job,value=queue_row(read("A1:F200"),ref)
    if job[3]=="Completado":
        return validate_result(value,args,snapshot)
    if job[3]!="Pendiente" or value!={"reply":ref["reply"],"snapshot":ref["snapshot"]}:
        raise ValueError("Reply reservation not confirmed; inspect existing record")
    def current():
        n,j,v=queue_row(read("A1:F200"),ref)
        if n!=number or j[0]!=job[0]:
            raise ValueError("Reply queue changed")
        return j,v
    cells=f"D{number}:F{number}"
    def persist(status,result):
        now=datetime.now(timezone.utc).isoformat(timespec="seconds")
        write(cells,[status,json.dumps(result,ensure_ascii=False,separators=(",",":")),now])
        j,v=current()
        if j[3]!=status or v!=result or j[5]!=now:
            raise ValueError("Reply queue write not confirmed")
    if current()!=(job,value):
        raise ValueError("Reply queue changed")
    marker={**value,"estado":"reservation_started","no_reintentar":True,"envio_autorizado":False}
    # Burn this reference before invoking the reservation. An uncertain result
    # never returns to Pendiente, including if the bridge crashes.
    persist("Error",marker)
    fresh()
    data=prepare_check(args)
    if not isinstance(data,dict) or data.get("brand")!=ref["brand"] or data.get("leadId")!=args["leadId"] or \
            data.get("replyId")!=ref["reply"] or data.get("status")!="prepared" or \
            not matches(UUID,data.get("id")) or not matches(HASH,data.get("digest")):
        raise ValueError("Reply reservation not confirmed; inspect existing record")
    result={"reply":ref["reply"],"snapshot":ref["snapshot"],"outreach":snapshot["outreach"],"leadId":args["leadId"],
            "marca":ref["brand"],"draft_id":data["id"],"digest":data["digest"],"estado":"prepared","envio_autorizado":False}
    # Preserve the returned ID even if the final receipt/CRM recheck fails.
    persist("Error",{**result,"requiere_revision":True,"no_reintentar":True})
    fresh()
    validate_result(result,args,snapshot)
    persist("Completado",result)
    return result
