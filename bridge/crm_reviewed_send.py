# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Exact approved CRM dispatch references. No credentials or network access here."""
import re
from datetime import datetime, timezone, timedelta
from zoneinfo import ZoneInfo
from crm_outbox import BRANDS, OUT_HEADERS, LEAD_HEADERS, HASH, matches, lookup, padded, snapshot, receipt_reference, receipt_result

def reviewed_reference(raw, rows, brand, commercial_read):
    saved, preparation = receipt_reference(raw, rows, brand)
    if not matches(HASH, saved.get("digest")) or not matches(HASH, saved.get("snapshot")):
        raise ValueError("Invalid reviewed draft reference")
    outreach, leads = commercial_read()
    row = lookup(outreach, OUT_HEADERS, saved["outreach"])
    lead = lookup(leads, LEAD_HEADERS, saved["leadId"])
    if row[1] != saved["leadId"] or row[10:13] != ["Verificado", "Aprobado", "Borrador"] or any(row[16:19]):
        raise ValueError("CRM approval or draft state missing")
    if any(r[0] != lead[0] and isinstance(r[12], str) and r[12].strip().lower() == row[6].strip().lower()
           for item in leads[1:] for r in [padded(item, 17)]):
        raise ValueError("Duplicate CRM lead")
    # The original reservation was created while human approval was Pending.
    # Only normalize that one field; changing body, recipient, sender or basis fails.
    original = list(row)
    original[11] = "Pendiente"
    original_outreach = [outreach[0]] + [original if item and item[0] == row[0] else item for item in outreach[1:]]
    _, fingerprint = snapshot(original_outreach, leads, brand, row[0])
    if fingerprint != saved["snapshot"]:
        raise ValueError("Reviewed CRM snapshot changed")
    return saved, preparation

def verified_submission(data, ref, preparation):
    result = receipt_result(data, ref, preparation)
    expected = "<" + ref["draft_id"] + "@" + BRANDS[ref["marca"]][1].split("@")[1] + ">"
    if result["estado"] in ("accepted", "sending", "uncertain"):
        if data.get("messageId") != expected:
            raise ValueError("Unexpected submission Message-ID")
        updated = data.get("updatedAt")
        now = int(datetime.now(timezone.utc).timestamp() * 1000)
        if type(updated) is not int or not 1 <= updated <= now + 60000:
            raise ValueError("Invalid receipt timestamp")
        result["message_id"] = expected
        result["fecha_recibo_utc"] = datetime.fromtimestamp(updated / 1000, timezone.utc).isoformat(timespec="seconds")
    elif data.get("messageId") is not None:
        raise ValueError("Prepared draft has unexpected Message-ID")
    if result["estado"] == "accepted":
        local_date = datetime.fromtimestamp(updated / 1000, ZoneInfo("Europe/Madrid")).date()
        result["proxima_accion"] = "Conciliar envío en CRM y revisar respuesta; no repetir primer contacto."
        result["fecha_proxima_accion"] = (local_date + timedelta(days=7)).isoformat()
    result["requiere_revision"] = result["estado"] != "accepted"
    return result
