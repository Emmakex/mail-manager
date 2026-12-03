# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Reconcile accepted browser dispatches only, using the existing CRM schema.
No transport or modification of commercial authorization. Never infer delivery.
"""
import json
import re
from datetime import datetime, date
from zoneinfo import ZoneInfo
from crm_outbox import OUT_HEADERS, LEAD_HEADERS, BRANDS, matches, padded, lookup, receipt_reference
from crm_reviewed_send import reviewed_reference, verified_submission
from crm_owner_dispatch import valid_stage, dispatch_id, root_receipt

FOLLOW_HEADERS = ["ID acción","ID empresa","Empresa","Fecha","Canal","Acción","Resultado",
                  "Próxima acción","Fecha próxima acción","Responsable","Fecha/hora reunión",
                  "ID evento Calendar","Enlace Meet / evento","Estado reunión"]
EPOCH = date(1899,12,30)

def unique_row(rows, headers, ident):
    row = lookup(rows, headers, ident)
    number = next(i for i,r in enumerate(rows[1:],2) if r and r[0] == ident)
    return number,row

def plan(rows, outreach, leads, follow, stage_read, receipt_check):
    """One exact verified batch, or no change. Partial/conflicting states stop."""
    if not rows or rows[0] != ["ID solicitud","Operación","Marca","Estado","Resultado (sin contenido de correos)","Fecha UTC"]:
        return None
    if not follow or follow[0] != FOLLOW_HEADERS or len(follow) >= 1000:
        return None
    ids = [r[0] for r in follow[1:] if r and r[0]]
    if len(set(ids)) != len(ids) or any(not matches(r"SEG-[0-9]{4,12}",i) for i in ids):
        return None
    for raw in rows[1:]:
        r = padded(raw,6)
        if r[1] != "mail_send_approved" or r[3] != "Completado" or r[2] not in BRANDS:
            continue
        try:
            result = json.loads(r[4])
            if not isinstance(result,dict) or result.get("estado") != "accepted" or result.get("entrega_confirmada") is not False:
                continue
            prep = result["preparacion"]
            ref = json.dumps({"preparation":prep})
            saved,_ = receipt_reference(ref,rows,r[2])
            stage = stage_read(saved["draft_id"])
            # Check expiry against actual SMTP acceptance rather than wall clock.
            when = datetime.fromisoformat(result["fecha_recibo_utc"])
            if when.tzinfo is None:
                continue
            instant = int(when.timestamp()*1000)
            if not valid_stage(stage,saved,instant) or dispatch_id(saved,stage) != r[0]:
                continue  # only this automated browser dispatch, not historical CLI sends
            if sum(bool(x) and x[0]==r[0] for x in rows[1:]) != 1:
                continue
            on,o = unique_row(outreach,OUT_HEADERS,saved["outreach"])
            ln,l = unique_row(leads,LEAD_HEADERS,saved["leadId"])
            if o[12] in ("Enviado","Respondido") or l[11] not in ("Detectado","Cualificado"):
                continue # do not modify later human work or partially reconciled state
            checked,p = reviewed_reference(ref,rows,r[2],lambda:(outreach,leads))
            if checked != saved or p != prep:
                continue
            actual = verified_submission(receipt_check(saved["draft_id"]),saved,prep)
            if actual != result or actual.get("estado") != "accepted":
                continue
            msg = actual["message_id"]
            if any(row and (msg in str(padded(row,14)[6])) for row in follow[1:]):
                continue
            if any(x and msg == padded(x,21)[17] for x in outreach[1:]):
                continue
            # Ensure no unrelated follow-up is overwritten; append into a fresh row.
            if any(x and not x[0] and any(x) for x in follow[1:]):
                return None
            seq = max([int(i.split("-")[1]) for i in ids]+[0])+1
            if seq > 999999999999:
                return None
            fn = len(follow)+1
            local = when.astimezone(ZoneInfo("Europe/Madrid"))
            next_date = date.fromisoformat(actual["fecha_proxima_accion"])
            day_number = (local.date()-EPOCH).days
            next_number = (next_date-EPOCH).days
            local_time = local.strftime("%d/%m/%Y %H:%M:%S %Z")
            next_action = "Revisar respuesta o rebote el "+next_date.strftime("%d/%m/%Y")+". Si hay interés, consultar Calendar y proponer reunión. No repetir primer contacto."
            a = stage["attachment"]
            attachment = ("Sin adjuntos." if a is None else
                          "PDF revisado: "+a["filename"]+"; "+str(a["size"])+" bytes; SHA-256 "+a["sha256"]+".")
            note = ("Primer contacto aprobado individualmente en panel privado. SMTP accepted "+local_time+
                    "; entrega y lectura no confirmadas. Reserva "+prep+"; despacho "+r[0]+
                    "; Message-ID "+msg+". "+attachment+" No reenviar.")
            # Preserve existing notes rather than replace commercial context.
            old = l[16]
            if not isinstance(old,str) or len(old)+len(note)>45000:
                continue
            evidence = (old+"\n" if old else "")+note
            updates = [
                {"range":f"'Clientes potenciales'!L{ln}","values":[["Contactado"]]},
                {"range":f"'Clientes potenciales'!O{ln}:Q{ln}","values":[[next_action,next_number,evidence]]},
                {"range":f"'Outreach Center'!M{on}","values":[["Enviado"]]},
                {"range":f"'Outreach Center'!Q{on}:U{on}","values":[[local_time,msg,"Pendiente de respuesta",next_action,next_number]]},
                {"range":f"'Seguimiento'!A{fn}:J{fn}","values":[[f"SEG-{seq:04d}",l[0],l[1],day_number,
                    "Email / Mail Manager","Primer contacto autorizado en panel privado",note,next_action,next_number,
                    BRANDS[r[2]][0]+" — revisión comercial supervisada"]]}
            ]
            return updates
        except (ValueError,TypeError,KeyError,OSError,AttributeError,OverflowError):
            continue
    return None

def reconcile_one(read_queue, commercial_read, follow_read, batch_write, receipt_check, stage_read=root_receipt):
    """Read twice before a single values.batchUpdate. No cross-system CAS.
    On an unconfirmed write, inspect the actual CRM; never initiate another send.
    """
    def current():
        o,l= commercial_read()
        return read_queue("A1:F200"),o,l,follow_read()
    before = current()
    changes = plan(*before,stage_read,receipt_check)
    if not changes:
        return False
    after = current()
    if before != after or plan(*after,stage_read,receipt_check) != changes:
        return False
    batch_write(changes)
    # Verify exact ranges via the returned commercial/follow-up data; do not
    # issue another mutation based on an uncertain or changed result.
    _,o,l,f = current()
    tables={"Clientes potenciales":l,"Outreach Center":o,"Seguimiento":f}
    for change in changes:
        tab,cells = change["range"].split("!")
        m = re.fullmatch(r"([A-Z]+)([0-9]+)(?::([A-Z]+)[0-9]+)?",cells)
        def col(c):
            value=0
            for letter in c:
                value=value*26+ord(letter)-64
            return value-1
        table = tables[tab.strip("'")]
        index = int(m[2])-1
        values = change["values"][0]
        if index>=len(table) or table[index][col(m[1]):col(m[1])+len(values)] != values:
            raise ValueError("Reconciliation not confirmed; inspect CRM; never resend")
    return True
