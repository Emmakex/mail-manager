# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Targeted CRM reservation adapter. Caller must hold the shared CRM execution lock.
No queue creation, SMTP, approval, credential loading or HTTP listener here."""
import json
from crm_outbox import BRANDS, HASH, UUID, draft_reference, matches, snapshot
from crm_status import HEADERS, row6, process_queue

def _ref(input):
    if not isinstance(input,dict) or set(input)!={"brand","outreach","snapshot"}:
        raise ValueError("Invalid preparation reference")
    if not isinstance(input["brand"],str) or input["brand"] not in BRANDS:
        raise ValueError("Invalid brand")
    return draft_reference(json.dumps({"outreach":input["outreach"],"snapshot":input["snapshot"]}))

def _matching(rows, brand, ref):
    if not rows or rows[0]!=HEADERS or len(rows)>200:
        raise ValueError("Unexpected queue schema")
    matched=[]
    for raw in rows[1:]:
        job=row6(raw)
        if job[1:3]!=["mail_prepare_draft",brand]:
            continue
        try:
            payload=json.loads(job[4])
        except (ValueError,TypeError):
            continue
        if not isinstance(payload,dict) or payload.get("outreach")!=ref["outreach"]:
            continue
        matched.append(job)
    if len(matched)!=1:
        raise ValueError("Unique existing CRM reservation reference required")
    job=matched[0]
    if not matches(r"MM-[0-9]{8}-[0-9]{4,8}",job[0]) or sum(bool(r) and r[0]==job[0] for r in rows[1:])!=1:
        raise ValueError("Queue identity not unique")
    payload=json.loads(job[4])
    if payload.get("snapshot")!=ref["snapshot"]:
        raise ValueError("Queue snapshot mismatch")
    return job

def _prepared(job, brand, ref, commercial_read, receipt_check):
    if job[3]!="Completado":
        raise ValueError("Reservation not confirmed; inspect existing record")
    result=json.loads(job[4])
    if not isinstance(result,dict) or set(result)!={"outreach","snapshot","leadId","marca","draft_id","digest","estado","envio_autorizado"}:
        raise ValueError("Invalid preparation result")
    outreach,leads=commercial_read()
    args,digest=snapshot(outreach,leads,brand,ref["outreach"])
    if (digest!=ref["snapshot"] or result["outreach"]!=ref["outreach"] or
            result["snapshot"]!=ref["snapshot"] or result["marca"]!=brand or
            result["leadId"]!=args["leadId"] or result["estado"]!="prepared" or
            result["envio_autorizado"] is not False or not matches(UUID,result["draft_id"]) or
            not matches(HASH,result["digest"])):
        raise ValueError("Preparation identity mismatch")
    receipt=receipt_check(result["draft_id"])
    if (not isinstance(receipt,dict) or receipt.get("id")!=result["draft_id"] or
            receipt.get("brand")!=brand or receipt.get("leadId")!=result["leadId"] or
            receipt.get("status")!="prepared" or receipt.get("messageId") is not None or
            receipt.get("deliveryConfirmed") is not False):
        raise ValueError("Reservation no longer prepared")
    return result

def prepare_reference(input,read,write,commercial_read,prepare_check,contact_check,receipt_check):
    ref=_ref(input)
    brand=input["brand"]
    job=_matching(read("A1:F200"),brand,ref)
    original_id=job[0]
    if job[3]=="Pendiente":
        if draft_reference(job[4])!=ref:
            raise ValueError("Invalid pending reference")
        # No unrelated operation even if it is first in the existing queue.
        process_queue(read,write,lambda:None,commercial_read=commercial_read,
                      prepare_check=prepare_check,contact_check=contact_check,only_prepare=job)
        job=_matching(read("A1:F200"),brand,ref)
        if job[0]!=original_id:
            raise ValueError("Queue identity changed")
    # Completed timer results can be retrieved, never re-reserved.
    # Error/started markers are never automatically reset.
    return _prepared(job,brand,ref,commercial_read,receipt_check)
