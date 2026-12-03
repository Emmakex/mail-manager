# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Read-only, exact contact check for the existing external Gmail route."""
import hashlib
import json
from urllib.parse import urlsplit
from crm_outbox import OUT_HEADERS, LEAD_HEADERS, lookup, padded, matches
ROUTES={"Emmake":"clientes@emmake.com","Escenora":"clientes@emmake.com","GSLHub":"clientes@emmake.com","Eduardo Yauri":"eduardoyauri@emmake.com"}
EMAIL=r"[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+"
LEAD=r"LEAD-[0-9]{4,12}"
def valid_contact_args(args):
    return isinstance(args,dict) and set(args)=={"to","leadId"} and matches(LEAD,args["leadId"]) and matches(EMAIL,args["to"]) and len(args["to"])<=254

def gmail_contact(raw,commercial_read):
    if not isinstance(raw,str) or len(raw)>200:
        raise ValueError("Invalid reference")
    ref=json.loads(raw)
    if not isinstance(ref,dict) or set(ref)!={"outreach"} or not matches(r"OUT-[0-9]{4,12}",ref["outreach"]):
        raise ValueError("Invalid outreach reference")
    outreach,leads=commercial_read()
    row=lookup(outreach,OUT_HEADERS,ref["outreach"])
    lead=lookup(leads,LEAD_HEADERS,row[1])
    if row[3] not in ROUTES or row[2:4]!=[lead[1],lead[5]] or row[7]!=ROUTES[row[3]]:
        raise ValueError("Wrong Gmail identity")
    if row[5]!="Email" or row[10]!="Verificado" or row[11] not in ("Pendiente","Aprobado") or row[12] not in ("Borrador","Listo") or row[16] or row[18] or lead[11] not in ("Detectado","Cualificado"):
        raise ValueError("Ineligible contact")
    if row[17] and not matches(r"[a-f0-9]{10,64}",row[17]):
        raise ValueError("Invalid draft thread")
    args={"to":row[6],"leadId":row[1]}
    if not valid_contact_args(args) or not isinstance(lead[12],str) or lead[12].strip().lower()!=args["to"].lower():
        raise ValueError("Recipient mismatch")
    if any(r[0]!=row[0] and (r[1]==row[1] or isinstance(r[6],str) and r[6].strip().lower()==args["to"].lower()) for item in outreach[1:] for r in [padded(item,21)]):
        raise ValueError("Duplicate CRM contact")
    if any(r[0]!=lead[0] and isinstance(r[12],str) and r[12].strip().lower()==args["to"].lower() for item in leads[1:] for r in [padded(item,17)]):
        raise ValueError("Duplicate CRM lead")
    if not all(isinstance(v,str) and v.strip() and not v.startswith("=") for v in [row[8],row[9],row[13],row[14],lead[13]]):
        raise ValueError("Missing or formula evidence")
    url=urlsplit(row[8])
    if url.scheme!="https" or not url.hostname or url.username or url.password or not 10<=len(row[9])<=500 or not 1<=len(row[13])<=200 or not 1<=len(row[14])<=12000:
        raise ValueError("Invalid contact evidence")
    fingerprint=hashlib.sha256(json.dumps({"row":row[:15],"thread":row[17],"lead_basis":lead[13],"lead_state":lead[11]},sort_keys=True,ensure_ascii=False,separators=(",",":")).encode()).hexdigest()
    return args,{"outreach":row[0],"leadId":row[1],"marca":row[3],"snapshot":fingerprint}

def contact_result(data,context):
    if not isinstance(data,dict) or set(data)!={"blocked","reserved"} or any(type(data[k]) is not bool for k in ("blocked","reserved")):
        raise ValueError("Invalid ledger response")
    return json.dumps({**context,"bloqueado":data["blocked"],"reserva_existente":data["reserved"],"requiere_revision":True,"envio_autorizado":False},separators=(",",":"),ensure_ascii=False)
