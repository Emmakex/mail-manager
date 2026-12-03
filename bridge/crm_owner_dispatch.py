# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Opt-in browser approval discovery. Never sends mail or modifies human approval.
Only root-published, exact, unexpired staging receipts may create a Gateway job.
"""
import hashlib
import json
import os
import stat
from datetime import datetime, timezone
from pathlib import Path
from crm_outbox import BRANDS, UUID, HASH, matches, padded, receipt_reference
from crm_reviewed_send import reviewed_reference

RECEIPTS = Path("/var/lib/mail-manager-owner-dispatch")
PREP_ID = r"MM-[0-9]{8}-[0-9]{4,8}"

def root_receipt(draft_id):
    if not matches(UUID, draft_id):
        raise ValueError("Invalid draft")
    for path in (RECEIPTS.parent, RECEIPTS):
        s = path.lstat()
        if not stat.S_ISDIR(s.st_mode) or s.st_uid != 0 or s.st_mode & 0o022:
            raise ValueError("Unsafe receipt directory")
    try:
        fd = os.open(RECEIPTS / (draft_id + ".json"), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, "rb") as stream:
        s = os.fstat(stream.fileno())
        if not stat.S_ISREG(s.st_mode) or s.st_uid != 0 or s.st_mode & 0o022 or not 1 <= s.st_size <= 4096:
            raise ValueError("Unsafe receipt")
        raw = stream.read(4097)
        if len(raw) != s.st_size:
            raise ValueError("Receipt changed")
    return json.loads(raw)

def valid_stage(data, saved, now):
    if not isinstance(data, dict) or set(data) != {"state","draftId","draftDigest","expiresAt","attachment"}:
        return False
    if data["state"] != "staged" or data["draftId"] != saved["draft_id"] or data["draftDigest"] != saved["digest"]:
        return False
    expiry = data["expiresAt"]
    if type(expiry) is not int or not now < expiry <= now + 3600000:
        return False
    a = data["attachment"]
    return a is None or (
        isinstance(a, dict) and set(a) == {"filename","sha256","size"}
        and matches(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,100}\.pdf", a["filename"])
        and matches(HASH, a["sha256"]) and type(a["size"]) is int and 5 <= a["size"] <= 5242880
    )

def dispatch_id(saved, stage):
    # Deterministic reference: never create a second automatic request for a
    # draft. A collision is a stop, not an instruction to allocate another ID.
    day = datetime.fromtimestamp((stage["expiresAt"] - 3600000) / 1000, timezone.utc).strftime("%Y%m%d")
    number = int(hashlib.sha256(saved["draft_id"].encode("ascii")).hexdigest()[:16], 16) % 100000000
    return f"MM-{day}-{number:08d}"

def prior_dispatch(rows, preparation, brand, ident):
    for raw in rows[1:]:
        r = padded(raw, 6)
        if r[0] == ident:
            return True
        if r[1] != "mail_send_approved" or r[2] != brand:
            continue
        try:
            obj = json.loads(r[4])
            ref = obj.get("preparation", obj.get("preparacion"))
            if not matches(PREP_ID, ref):
                return True  # legacy ambiguous dispatch: fail closed for brand
            if ref == preparation:
                return True
        except (ValueError, TypeError, AttributeError):
            return True
    return False

def candidate(rows, commercial_read, stage_read, now):
    """Return one exact job, or None. No write/send. Do not repair rejected rows."""
    if not rows or rows[0] != ["ID solicitud", "Operación", "Marca", "Estado", "Resultado (sin contenido de correos)", "Fecha UTC"] or len(rows) >= 200:
        return None
    for raw in rows[1:]:
        r = padded(raw, 6)
        if r[1] != "mail_prepare_draft" or r[3] != "Completado" or r[2] not in BRANDS or not matches(PREP_ID, r[0]):
            continue
        try:
            ref = json.dumps({"preparation":r[0]}, separators=(",",":"))
            saved, prep = receipt_reference(ref, rows, r[2])
            if not matches(HASH, saved.get("digest")):
                continue
            stage = stage_read(saved["draft_id"])
            if not valid_stage(stage, saved, now):
                continue
            ident = dispatch_id(saved, stage)
            if prior_dispatch(rows, prep, r[2], ident):
                continue
            # Existing commercial checks: Aprobado, exact snapshot, verified
            # channel, eligible lead, sender, no duplicate, no prior result.
            checked, same_prep = reviewed_reference(ref, rows, r[2], commercial_read)
            if checked != saved or same_prep != prep:
                continue
            return [ident,"mail_send_approved",r[2],"Pendiente",ref]
        except (ValueError, KeyError, TypeError, OSError):
            continue
    return None

def enqueue_one(read, write_new, commercial_read, stage_read=root_receipt, clock=None):
    """Existing serialized CRM worker only; never overwrite a populated row.
    Sheets has no atomic cross-system CAS; reread immediately and use a
    deterministic ID. The existing transport claim remains final authority.
    """
    now = clock or (lambda: int(datetime.now(timezone.utc).timestamp()*1000))
    before = read("A1:F200")
    job = candidate(before, commercial_read, stage_read, now())
    if not job:
        return False
    after = read("A1:F200")
    if before != after or candidate(after, commercial_read, stage_read, now()) != job:
        return False
    n = len(after) + 1
    if n > 200 or any(any(r) for r in read(f"A{n}:F{n}")):
        return False
    write_new(f"A{n}:E{n}", job)
    current = read(f"A{n}:F{n}")
    if len(current) != 1 or padded(current[0],6) != job + [""]:
        raise ValueError("Queue write not confirmed; reconcile without retry")
    return True
