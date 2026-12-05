# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""CRM draft reservation gates. No send capability."""
import hashlib
import json
import re
from urllib.parse import urlsplit

BRANDS = {"kairoseth": ("Kairoseth", "clientes@kairoseth.com"),
          "iaempleado": ("IA Empleado", "clientes@iaempleado.com"),
          "fliparas": ("Fliparas", "clientes@fliparas.com")}
OUT_HEADERS = ["ID contacto comercial","ID lead","Empresa","Marca","Prioridad","Canal","Destino / enlace","Remitente propuesto","Fuente","Evidencia / condiciones","Validación canal","Aprobación humana","Estado","Asunto","Mensaje / borrador","Control previo","Fecha envío","ID mensaje / hilo","Respuesta","Próxima acción","Fecha próxima acción"]
LEAD_HEADERS = ["ID empresa","Empresa","Dominio / web","Sector","Ciudad / país","Marca","Servicio recomendado","Señal / necesidad observada","Fuente URL","Fecha verificación","Prioridad","Estado","Canal corporativo","Permiso / base de contacto","Próxima acción","Fecha próxima acción","Observaciones"]
UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
HASH = r"[0-9a-f]{64}"
def matches(pattern, value):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None

def padded(row, n):
    return (list(row) + [""] * n)[:n]

def lookup(rows, headers, ident):
    if not rows or rows[0] != headers:
        raise ValueError("Unexpected commercial schema")
    found = [padded(r,len(headers)) for r in rows[1:] if r and r[0] == ident]
    if len(found) != 1:
        raise ValueError("Commercial identity not unique")
    return found[0]

def snapshot(outreach, leads, brand, ident):
    label, sender = BRANDS[brand]
    if not matches(r"OUT-[0-9]{4,12}", ident):
        raise ValueError("Invalid outreach ID")
    row = lookup(outreach, OUT_HEADERS, ident)
    lead = lookup(leads, LEAD_HEADERS, row[1])
    if not matches(r"LEAD-[0-9]{4,12}", row[1]) or row[2:4] != [lead[1],label] or lead[5] != label:
        raise ValueError("Lead identity mismatch")
    if lead[11] not in ("Detectado","Cualificado") or row[5] != "Email" or row[7] != sender or row[10:13] != ["Verificado","Pendiente","Borrador"] or any(row[16:19]):
        raise ValueError("Draft not eligible")
    if not all(isinstance(row[i],str) and not row[i].startswith("=") for i in [0,1,2,3,6,7,8,9,13,14]):
        raise ValueError("Formula or malformed draft input")
    dest = row[6]
    if not matches(r"[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+",dest) or len(dest)>254 or lead[12].strip().lower()!=dest.lower():
        raise ValueError("Recipient mismatch")
    if any((r[0] != ident and (r[1] == row[1] or isinstance(r[6],str) and r[6].strip().lower()==dest.lower())) for raw in outreach[1:] for r in [padded(raw,21)]):
        raise ValueError("Duplicate outreach lead or recipient")
    if any(r[0] != lead[0] and isinstance(r[12],str) and r[12].strip().lower()==dest.lower()
           for raw in leads[1:] for r in [padded(raw,17)]):
        raise ValueError("Duplicate CRM lead or recipient")
    if not isinstance(lead[13],str) or not lead[13].strip() or lead[13].startswith("=") or not 10<=len(row[9].strip())<=500:
        raise ValueError("Missing channel evidence")
    url = urlsplit(row[8])
    if url.scheme != "https" or not url.hostname or url.username or url.password:
        raise ValueError("Invalid evidence URL")
    if not 1<=len(row[13])<=200 or not 1<=len(row[14])<=12000 or re.search(r"[\x00-\x1f\x7f]",row[13]) or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]",row[14]):
        raise ValueError("Invalid message")
    args = {"brand":brand,"leadId":row[1],"to":dest,"subject":row[13],"body":row[14],"basis":row[9],"evidenceUrl":row[8]}
    # Local CRM snapshot only; server returns its independently computed draft digest.
    digest = hashlib.sha256(json.dumps({"outreach":ident,"args":args,"lead_basis":lead[13],"sender":sender},ensure_ascii=False,sort_keys=True,separators=(",",":")).encode()).hexdigest()
    return args,digest

def draft_reference(raw):
    obj = json.loads(raw)
    if not isinstance(obj,dict) or set(obj)!={"outreach","snapshot"} or not matches(r"OUT-[0-9]{4,12}",obj["outreach"]) or not matches(HASH,obj["snapshot"]):
        raise ValueError("Invalid draft reference")
    return obj

def prepare_result(data, args, ref):
    if not isinstance(data,dict) or not matches(UUID,data.get("id")) or not matches(HASH,data.get("digest")) or data.get("brand")!=args["brand"] or data.get("leadId")!=args["leadId"] or data.get("status")!="prepared":
        raise ValueError("Draft not prepared; inspect prior reservation")
    return {"outreach":ref["outreach"],"snapshot":ref["snapshot"],"leadId":args["leadId"],"marca":args["brand"],"draft_id":data["id"],"digest":data["digest"],"estado":"prepared","envio_autorizado":False}

def check_draft_contact(data):
    """Fail closed before requesting a new persistent reservation."""
    if not isinstance(data,dict) or set(data)!={"blocked","reserved"} or any(type(v) is not bool for v in data.values()):
        raise ValueError("Invalid contact ledger response")
    if data["blocked"] or data["reserved"]:
        raise ValueError("Contact blocked or already reserved; inspect existing record")

def receipt_reference(raw, rows, brand):
    obj = json.loads(raw)
    if not isinstance(obj,dict) or set(obj)!={"preparation"} or not matches(r"MM-[0-9]{8}-[0-9]{4,8}",obj["preparation"]):
        raise ValueError("Invalid receipt reference")
    found=[padded(r,6) for r in rows[1:] if r and r[0]==obj["preparation"]]
    if len(found)!=1 or found[0][1:4]!=["mail_prepare_draft",brand,"Completado"]:
        raise ValueError("Preparation not found")
    ref=json.loads(found[0][4])
    if not isinstance(ref,dict) or ref.get("marca")!=brand or ref.get("estado")!="prepared" or not matches(UUID,ref.get("draft_id")) or not matches(r"LEAD-[0-9]{4,12}",ref.get("leadId")):
        raise ValueError("Invalid preparation")
    return ref,obj["preparation"]

def receipt_result(data, ref, preparation):
    if not isinstance(data,dict) or data.get("id")!=ref["draft_id"] or data.get("brand")!=ref["marca"] or data.get("leadId")!=ref["leadId"] or data.get("status") not in ("prepared","sending","accepted","uncertain") or data.get("deliveryConfirmed") is not False:
        raise ValueError("Receipt identity mismatch")
    return {"preparacion":preparation,"outreach":ref["outreach"],"leadId":ref["leadId"],"marca":ref["marca"],"draft_id":ref["draft_id"],"estado":data["status"],"entrega_confirmada":False}
