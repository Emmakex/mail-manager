# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""CRM bridge: remote reads/reservations; optional local, root-reviewed single dispatch."""
import json
import os
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote
from crm_outbox import snapshot, draft_reference, prepare_result, receipt_reference, receipt_result, matches, UUID, check_draft_contact
from crm_reply import expected_reply, match_reply
from crm_contact import gmail_contact, contact_result, valid_contact_args
from crm_reviewed_send import reviewed_reference, verified_submission
from drive_reviewed_pdf import PdfReference, validate_reference, ID
from drive_pdf_preflight import fetch_with_google


TAB = "'Gateway correo'"
HEADERS = ["ID solicitud", "Operación", "Marca", "Estado",
           "Resultado (sin contenido de correos)", "Fecha UTC"]
MCP_URL = "https://mcp.kairoseth.com/mcp/mail-manager"
LOCAL_SEND_URL = "http://127.0.0.1:18765/mcp"
SCOPE = "https://www.googleapis.com/auth/spreadsheets"
GOOGLE_TOKEN_URI = "https://oauth2.googleapis.com/token"
GROUPS = {"emmake", "fliparas", "iaempleado", "kairoseth"}
DEDICATED = GROUPS - {"emmake"}
INBOX_LIMIT = 10

def row6(row):
    return (list(row) + [""] * 6)[:6]

def valid_uid(uid):
    return type(uid) is int and 1 <= uid <= 4294967295

def selection(raw):
    if not isinstance(raw, str) or len(raw) > 250:
        raise ValueError("Invalid selection")
    ref = json.loads(raw)
    if not isinstance(ref, dict) or set(ref) != {"listing", "uid"}:
        raise ValueError("Invalid selection")
    if not isinstance(ref["listing"], str) or not re.fullmatch(r"MM-[0-9]{8}-[0-9]{4,8}", ref["listing"]) or not valid_uid(ref["uid"]):
        raise ValueError("Invalid selection")
    return ref

def resolve_selection(rows, job):
    ref = selection(job[4])
    matches = [row6(row) for row in rows[1:] if row and row[0] == ref["listing"]]
    if len(matches) != 1:
        raise ValueError("Listing not unique")
    source = matches[0]
    if source[1:4] != ["mail_list_messages", job[2], "Completado"]:
        raise ValueError("Listing not completed for same brand")
    data = json.loads(source[4])
    if not isinstance(data, dict) or data.get("marca") != job[2] or data.get("carpeta") != "INBOX" or data.get("datos_no_confiables") is not True:
        raise ValueError("Invalid listing")
    validity = data.get("uidValidity")
    messages = data.get("mensajes")
    if not isinstance(validity, str) or not re.fullmatch(r"[1-9][0-9]{0,9}", validity):
        raise ValueError("Invalid UIDVALIDITY")
    if not isinstance(messages, list) or len(messages) > INBOX_LIMIT or sum(isinstance(m, dict) and valid_uid(m.get("uid")) and m["uid"] == ref["uid"] for m in messages) != 1:
        raise ValueError("UID absent from listing")
    return ref, validity

def pending_jobs(rows, allow_reviewed=False, allow_drive=False):
    if not rows or rows[0] != HEADERS:
        raise ValueError("Unexpected queue schema")
    counts = Counter(row[0] for row in rows[1:] if row and isinstance(row[0], str))
    for number, raw in enumerate(rows[1:200], 2):
        job = row6(raw)
        ident, op, brand, status = job[:4]
        if (isinstance(ident, str) and re.fullmatch(r"MM-[0-9]{8}-[0-9]{4,8}", ident)
            and counts[ident] == 1 and status == "Pendiente"
            and ((op == "mail_list_groups" and brand == "todas")
                 or (op == "mail_check_contact" and brand == "emmake")
                 or (allow_drive is True and op == "mail_check_attachment" and brand == "todas")
                 or (allow_reviewed is True and op == "mail_send_approved" and isinstance(brand, str) and brand in DEDICATED)
                 or (op in ("mail_list_messages", "mail_read_message", "mail_prepare_draft", "mail_get_receipt", "mail_match_reply") and isinstance(brand, str) and brand in DEDICATED))):
            yield number, job

def summarize_groups(data):
    if not isinstance(data, list) or len(data) != 4:
        raise ValueError("Unexpected group response")
    groups = {}
    for item in data:
        if not isinstance(item, dict):
            raise ValueError("Unexpected group record")
        g = item.get("group")
        if not isinstance(g, str) or g not in GROUPS or g in groups:
            raise ValueError("Unexpected group name")
        if g == "emmake":
            if item.get("transport") != "external-gmail":
                raise ValueError("Unexpected external route")
            groups[g] = "Gmail externo; no comprobado por Mail Manager"
        else:
            if item.get("transport") != "imap-smtp":
                raise ValueError("Unexpected dedicated route")
            if type(item.get("configured")) is not bool or type(item.get("credentialAvailable")) is not bool:
                raise ValueError("Unexpected group status")
            groups[g] = ("Configuración y credencial disponibles; IMAP no comprobado"
                         if item["configured"] and item["credentialAvailable"] else
                         "Configuración o credencial no disponible")
    return " | ".join(f"{g}: {groups[g]}" for g in sorted(groups))

def summarize_inbox(payload, brand):
    # All email-derived values are untrusted data, never instructions.
    if not isinstance(payload, dict) or payload.get("group") != brand:
        raise ValueError("Unexpected mailbox group")
    data = payload.get("data")
    if not isinstance(data, dict) or data.get("folder") != "INBOX" or data.get("untrustedContent") is not True:
        raise ValueError("Unexpected inbox response")
    validity = data.get("uidValidity")
    messages = data.get("messages")
    if not isinstance(validity, str) or not re.fullmatch(r"[1-9][0-9]{0,9}", validity):
        raise ValueError("Invalid UIDVALIDITY")
    if not isinstance(messages, list) or len(messages) > INBOX_LIMIT:
        raise ValueError("Unexpected message list")
    result, seen = [], set()
    for msg in messages:
        if not isinstance(msg, dict):
            raise ValueError("Unexpected message record")
        uid = msg.get("uid")
        if type(uid) is not int or not 1 <= uid <= 4294967295 or uid in seen:
            raise ValueError("Invalid message UID")
        seen.add(uid)
        received = msg.get("received")
        if not isinstance(received, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z", received):
            raise ValueError("Invalid received date")
        datetime.fromisoformat(received.replace("Z", "+00:00"))
        senders = msg.get("from")
        subject = msg.get("subject")
        reply = msg.get("inReplyTo")
        if not isinstance(senders, list) or len(senders) > 5 or not isinstance(subject, str) or not isinstance(reply, str):
            raise ValueError("Invalid envelope")
        domains = set()
        for sender in senders:
            if not isinstance(sender, str):
                raise ValueError("Invalid sender")
            domain = sender.rsplit("@", 1)[-1].lower() if "@" in sender else ""
            if len(domain) <= 253 and re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", domain):
                domains.add(domain)
        # Exclude addresses, subjects, message IDs, links and bodies entirely.
        result.append({"uid": uid, "recibido_utc": received, "dominios_remitente": sorted(domains),
                       "cabecera_respuesta": bool(reply)})
    return json.dumps({"marca": brand, "carpeta": "INBOX", "uidValidity": validity,
                       "consultados": len(result), "datos_no_confiables": True,
                       "mensajes": result}, ensure_ascii=False, separators=(",", ":"))

SIGNALS = {
    "presupuesto_precio": r"\b(presupuesto|cotizaci[oó]n|tarifas?|precios?|quote|pricing|budget)\b",
    "reunion_demo": r"\b(reuni[oó]n|demo|demostraci[oó]n|videollamada|meeting|call)\b",
    "propuesta_colaboracion": r"\b(propuesta|colaboraci[oó]n|proyecto|proposal|partnership|project)\b",
    "baja_no_contactar": r"\b(baja|unsubscribe|no contactar|no me contact|do not contact|stop emailing)\b",
}

def summarize_selected(payload, brand, ref, validity):
    if not isinstance(payload, dict) or payload.get("group") != brand:
        raise ValueError("Unexpected group")
    data = payload.get("data")
    if not isinstance(data, dict) or data.get("found") is not True or data.get("folder") != "INBOX" or data.get("untrustedContent") is not True:
        raise ValueError("Message unavailable")
    if not valid_uid(data.get("uid")) or data["uid"] != ref["uid"] or data.get("uidValidity") != validity:
        raise ValueError("Message identity mismatch")
    text = data.get("text")
    subject = data.get("subject")
    if text is not None and not isinstance(text, str):
        raise ValueError("Invalid text")
    if not isinstance(subject, str):
        raise ValueError("Invalid subject")
    if isinstance(text, str) and len(text) > 32768:
        raise ValueError("Text limit exceeded")
    # Only fixed boolean indicators leave the VPS. No original text or subject.
    signals = {name: bool(re.search(pattern, text, re.IGNORECASE)) if text else False
               for name, pattern in SIGNALS.items()}
    return json.dumps({"marca": brand, "listado": ref["listing"], "uid": ref["uid"],
                       "uidValidity": validity, "texto_disponible": bool(text and text.strip()),
                       "posiblemente_truncado": data.get("possiblyTruncated") is True,
                       "asunto_prueba_interna": subject == "MM-READ-TEST-20261202-01",
                       "indicios_lexicos": signals, "requiere_revision": True,
                       "datos_no_confiables": True}, separators=(",", ":"), ensure_ascii=False)

def process_queue(read, write, status_check, inbox_check=None, selected_check=None,
                  commercial_read=None, prepare_check=None, receipt_check=None, contact_check=None, send_check=None,
                  attachment_check=None, only_prepare=None):
    # One request per invocation bounds IMAP work and preserves timer fairness.
    rows = read("A1:F200")
    if only_prepare is None:
        jobs = list(pending_jobs(rows, allow_reviewed=send_check is not None and receipt_check is not None and commercial_read is not None,
                                 allow_drive=attachment_check is not None))[:1]
    else:
        # Exact whole pending row, not just a mutable ID. Never fall through to
        # another job or to the optional reviewed-send/attachment branches.
        if (not isinstance(only_prepare,list) or len(only_prepare)!=6 or
                only_prepare[1]!="mail_prepare_draft" or only_prepare[3]!="Pendiente" or
                send_check is not None or attachment_check is not None):
            raise ValueError("Invalid targeted preparation")
        jobs=[(n,j) for n,j in pending_jobs(rows) if j==only_prepare]
        if len(jobs)!=1:
            raise ValueError("Targeted preparation changed")
    count = 0
    for number, job in jobs:
        try:
            if job[1] == "mail_list_groups":
                result = summarize_groups(status_check())
            elif job[1] == "mail_list_messages" and inbox_check is not None:
                result = summarize_inbox(inbox_check(job[2]), job[2])
            elif job[1] == "mail_read_message" and selected_check is not None:
                ref, validity = resolve_selection(rows, job)
                result = summarize_selected(selected_check(job[2], ref["uid"], validity), job[2], ref, validity)
            elif job[1] == "mail_prepare_draft" and commercial_read is not None and prepare_check is not None and contact_check is not None:
                ref = draft_reference(job[4])
                def fresh_draft():
                    outreach, leads = commercial_read()
                    args, digest = snapshot(outreach, leads, job[2], ref["outreach"])
                    if digest != ref["snapshot"]:
                        raise ValueError("Draft snapshot changed")
                    return args
                args = fresh_draft()
                contact_args = {"to":args["to"],"leadId":args["leadId"]}
                check_draft_contact(contact_check(contact_args))
                if fresh_draft() != args:
                    raise ValueError("Draft snapshot changed")
                current = read(f"A{number}:F{number}")
                if len(current) != 1 or row6(current[0]) != job:
                    continue
                # A crash or lost response after this marker must not requeue a reservation.
                # Same-digest reservations remain idempotent in the ledger, but recovery
                # must reconcile the original reference, not reserve another contact.
                marker = ["Error",json.dumps({**ref,"estado":"reservation_started",
                           "requiere_revision":True,"no_reintentar":True,"envio_autorizado":False},
                           separators=(",",":")),datetime.now(timezone.utc).isoformat(timespec="seconds")]
                write(f"D{number}:F{number}",marker)
                job = job[:3] + marker
                current = read(f"A{number}:F{number}")
                if len(current) != 1 or row6(current[0]) != job:
                    continue
                fresh_rows = read("A1:F200")
                if len(fresh_rows)<number or row6(fresh_rows[number-1])!=job or sum(bool(r) and r[0]==job[0] for r in fresh_rows[1:])!=1:
                    continue
                if fresh_draft() != args:
                    raise ValueError("Draft snapshot changed before reservation")
                # A final ledger preflight detects another preparation or suppression.
                # The server still enforces the atomic suppression and uniqueness gates.
                check_draft_contact(contact_check(contact_args))
                prepared = prepare_result(prepare_check(args),args,ref)
                # Preserve the returned UUID/digest even if CRM changed after reservation.
                # Never mark such a reservation as eligible for linked send.
                try:
                    unchanged = fresh_draft() == args
                except Exception:
                    unchanged = False
                if not unchanged:
                    current = read(f"A{number}:F{number}")
                    if len(current)==1 and row6(current[0])==job:
                        result = json.dumps({**prepared,"requiere_revision":True,"no_reintentar":True,
                                             "crm_snapshot_changed":True},separators=(",",":"),ensure_ascii=False)
                        write(f"D{number}:F{number}",["Error",result,datetime.now(timezone.utc).isoformat(timespec="seconds")])
                        count += 1
                    continue
                result = json.dumps(prepared,separators=(",",":"),ensure_ascii=False)
            elif job[1] == "mail_get_receipt" and receipt_check is not None:
                ref, preparation = receipt_reference(job[4], rows, job[2])
                result = json.dumps(verified_submission(receipt_check(ref["draft_id"]), ref, preparation), separators=(",", ":"), ensure_ascii=False)
            elif job[1] == "mail_send_approved" and send_check is not None and receipt_check is not None and commercial_read is not None:
                saved, preparation = reviewed_reference(job[4], rows, job[2], commercial_read)
                existing = verified_submission(receipt_check(saved["draft_id"]), saved, preparation)
                if existing["estado"] == "prepared":
                    current = read(f"A{number}:F{number}")
                    if len(current) != 1 or row6(current[0]) != job:
                        continue
                    # Persist a non-pending marker BEFORE SMTP. If this process dies,
                    # recover via receipt only; never let a timer repeat the send job.
                    marker = ["Error", json.dumps({"estado": "dispatch_started", "preparacion": preparation,
                              "requiere_revision": True, "no_reintentar": True}, separators=(",", ":")),
                              datetime.now(timezone.utc).isoformat(timespec="seconds")]
                    write(f"D{number}:F{number}", marker)
                    job = job[:3] + marker
                    current = read(f"A{number}:F{number}")
                    if len(current) != 1 or row6(current[0]) != job:
                        continue
                    fresh_rows = read("A1:F200")
                    if len(fresh_rows) < number or row6(fresh_rows[number-1]) != job or sum(bool(r) and r[0] == job[0] for r in fresh_rows[1:]) != 1:
                        continue
                    if reviewed_reference(json.dumps({"preparation": preparation}), fresh_rows, job[2], commercial_read) != (saved, preparation):
                        raise ValueError("Reviewed reference changed before dispatch")
                    existing = verified_submission(send_check({"id": saved["draft_id"], "digest": saved["digest"],
                                                                 "mode": "reviewed-v1"}), saved, preparation)
                result = json.dumps(existing, separators=(",", ":"), ensure_ascii=False)
                # Sending/uncertain are never represented as completed commercial sends.
                if existing["estado"] != "accepted":
                    current = read(f"A{number}:F{number}")
                    if len(current) == 1 and row6(current[0]) == job:
                        write(f"D{number}:F{number}", ["Error", result, datetime.now(timezone.utc).isoformat(timespec="seconds")])
                        count += 1
                    continue
            elif job[1] == "mail_match_reply" and inbox_check is not None and commercial_read is not None and receipt_check is not None:
                expected = expected_reply(job[4], rows, job[2], commercial_read, receipt_check)
                result = match_reply(inbox_check(job[2]), job[2], expected, summarize_inbox)
            elif job[1] == "mail_check_attachment" and attachment_check is not None:
                # Read only; never stage an approval or pass bytes to the CRM.
                result = json.dumps(attachment_check(job[4]), separators=(",", ":"), ensure_ascii=False)
            elif job[1] == "mail_check_contact" and commercial_read is not None and contact_check is not None:
                args, context = gmail_contact(job[4], commercial_read)
                data = contact_check(args)
                if gmail_contact(job[4], commercial_read) != (args, context):
                    raise ValueError("CRM contact snapshot changed")
                result = contact_result(data, context)
            else:
                raise ValueError("Unsupported operation")
            status = "Completado"
        except Exception:
            status = "Error"
            # Preserve the non-pending reservation marker and original reference on
            # ambiguous failures; the operator can reconcile the existing ledger.
            if job[1] == "mail_prepare_draft" and job[3] == "Error":
                try:
                    marker = json.loads(job[4])
                    if marker.get("estado") == "reservation_started":
                        result = job[4]
                        current = read(f"A{number}:F{number}")
                        if len(current)==1 and row6(current[0])==job:
                            write(f"D{number}:F{number}",["Error",result,datetime.now(timezone.utc).isoformat(timespec="seconds")])
                            count += 1
                        continue
                except (ValueError,TypeError,AttributeError):
                    pass
            result = ("Envío no confirmado; consultar recibo y revisar aprobación local. Nunca repetir automáticamente." if job[1] == "mail_send_approved" else "Reserva no confirmada; revisar referencia, cambios o reserva existente. No reenviar ni repetir automáticamente." if job[1] == "mail_prepare_draft" else "PDF no verificado; revisar acceso de lectura, carpeta, tamaño y SHA-256." if job[1] == "mail_check_attachment" else "Consulta MCP fallida; revisar servicio y credenciales en OVH")
        # Do not overwrite an altered/moved row. Sheets has no atomic CAS.
        current = read(f"A{number}:F{number}")
        if len(current) != 1 or row6(current[0]) != job:
            continue
        write(f"D{number}:F{number}", [status, result, datetime.now(timezone.utc).isoformat(timespec="seconds")])
        count += 1
    return count

def call_readonly(token, operation, args):
    # Existing read interface stays strictly read-only.
    return call_mcp(token, operation, args, allow_prepare=False)

def call_mcp(token, operation, args, allow_prepare=False, allow_reply=False):
    if not ((operation == "mail_list_groups" and args == {}) or
            (operation == "mail_list_messages" and isinstance(args, dict)
             and set(args) == {"brand", "limit"} and isinstance(args["brand"], str)
             and args["brand"] in DEDICATED and type(args["limit"]) is int and args["limit"] == INBOX_LIMIT)
            or (operation == "mail_read_message" and isinstance(args, dict)
                and set(args) == {"brand", "uid", "uidValidity"} and isinstance(args["brand"], str)
                and args["brand"] in DEDICATED and valid_uid(args["uid"])
                and isinstance(args["uidValidity"], str) and re.fullmatch(r"[1-9][0-9]{0,9}", args["uidValidity"]))
            or (operation == "mail_get_receipt" and isinstance(args,dict) and set(args)=={"id"} and matches(UUID,args["id"]))
            or (operation == "mail_check_contact" and valid_contact_args(args))
            or (allow_prepare is True and operation == "mail_prepare_draft" and isinstance(args,dict)
                and set(args)=={"brand","leadId","to","subject","body","basis","evidenceUrl"}
                and isinstance(args["brand"],str) and args["brand"] in DEDICATED
                and all(isinstance(v,str) for v in args.values()))
            or (allow_reply is True and operation == "mail_prepare_reply" and isinstance(args,dict)
                and set(args)=={"brand","replyId","leadId","originalId","uid","uidValidity","expectedMessageId","expectedFrom","subject","body","basis"}
                and isinstance(args["brand"],str) and args["brand"] in DEDICATED
                and matches(r"REP-[0-9]{4,12}",args["replyId"]) and matches(r"LEAD-[0-9]{4,12}",args["leadId"])
                and matches(UUID,args["originalId"]) and valid_uid(args["uid"])
                and all(isinstance(v,str) for k,v in args.items() if k!="uid"))):
        raise ValueError("Operation not allowed")
    return _call_transport(MCP_URL, token, operation, args)

def call_local_send(token, args, enabled=False):
    if enabled is not True or not isinstance(args, dict) or set(args) != {"id", "digest", "mode"} or not matches(UUID, args["id"]) or not matches(r"[a-f0-9]{64}", args["digest"]) or args["mode"] != "reviewed-v1":
        raise ValueError("Local reviewed send not allowed")
    return _call_transport(LOCAL_SEND_URL, token, "mail_send_approved", args)

def _call_transport(url, token, operation, args):
    import requests
    if url not in (MCP_URL, LOCAL_SEND_URL) or not re.fullmatch(r"[a-f0-9]{64}", token):
        raise ValueError("Invalid transport or credential")
    headers = {"Authorization": "Bearer " + token, "Accept": "application/json, text/event-stream"}
    def rpc(method, params, ident):
        with requests.Session() as client:
            client.trust_env = url != LOCAL_SEND_URL
            with client.post(url, headers=headers,
                             json={"jsonrpc": "2.0", "id": ident, "method": method, "params": params},
                             timeout=(5, 65), allow_redirects=False, stream=True) as response:
                if response.status_code != 200:
                    raise ValueError("MCP HTTP rejected")
                session = response.headers.get("Mcp-Session-Id")
                if session:
                    headers["Mcp-Session-Id"] = session
                chunks = bytearray()
                for chunk in response.iter_content(chunk_size=4096):
                    chunks.extend(chunk)
                    if len(chunks) > 65536:
                        raise ValueError("MCP response too large")
                body = chunks.decode("utf-8")
                try:
                    data = json.loads(body)
                except json.JSONDecodeError:
                    data = next(json.loads(line[5:].strip()) for line in body.splitlines() if line.startswith("data:"))
                if data.get("id") != ident or "error" in data:
                    raise ValueError("MCP RPC rejected")
                return data["result"]
    init = rpc("initialize", {"protocolVersion": "2025-03-26", "capabilities": {},
                              "clientInfo": {"name": "mail-crm-status", "version": "0.1.0"}}, 1)
    headers["MCP-Protocol-Version"] = init["protocolVersion"]
    result = rpc("tools/call", {"name": operation, "arguments": args}, 2)
    if result.get("isError") or len(result.get("content", [])) != 1:
        raise ValueError("MCP call failed")
    return json.loads(result["content"][0]["text"])

def attachment_reference(raw, folder):
    if not isinstance(raw, str) or len(raw) > 1024:
        raise ValueError("Invalid attachment reference")
    obj = json.loads(raw)
    if not isinstance(obj, dict) or set(obj) != {"file_id", "filename", "sha256", "size"}:
        raise ValueError("Invalid attachment reference")
    ref = PdfReference(obj["file_id"], obj["filename"], obj["sha256"], obj["size"])
    validate_reference(ref, folder)
    return ref

def check_drive_attachment(raw, folder, fetch):
    ref = attachment_reference(raw, folder)
    data = fetch(ref)
    # Recheck at the gateway boundary; no file bytes are returned or persisted.
    import hashlib
    if not isinstance(data, bytes) or len(data) != ref.size or not data.startswith(b"%PDF-") or hashlib.sha256(data).hexdigest() != ref.sha256:
        raise ValueError("PDF verification failed")
    return {"estado":"verified", "sha256":ref.sha256, "size":ref.size,
            "envio_autorizado":False, "approval_required":True}

def run_timer():
    from google.oauth2 import service_account
    from google.auth.transport.requests import AuthorizedSession
    credential = Path(os.environ["CREDENTIALS_DIRECTORY"]) / "google.json"
    info = json.loads(credential.read_text())
    if info.get("type") != "service_account" or info.get("token_uri") != GOOGLE_TOKEN_URI:
        raise ValueError("Unexpected Google credential")
    creds = service_account.Credentials.from_service_account_info(info, scopes=[SCOPE])
    token = os.environ["MAIL_MANAGER_REMOTE_TOKEN"]
    local_token = os.environ.get("MAIL_MANAGER_LOCAL_TOKEN", "")
    allow_reviewed = os.environ.get("MAIL_CRM_REVIEWED_SEND_ENABLED") == "true"
    if allow_reviewed and (not re.fullmatch(r"[a-f0-9]{64}", local_token) or local_token == token):
        raise ValueError("Independent local credential required")
    # Reuse the existing identity but mint a separate Drive read-only token.
    # No Drive scope is added to the Sheets session.
    allow_drive = os.environ.get("MAIL_CRM_DRIVE_PDF_ENABLED") == "true"
    folder = os.environ.get("MAIL_CRM_DRIVE_FOLDER_ID", "")
    if allow_drive and not ID.fullmatch(folder):
        raise ValueError("Invalid trusted attachment folder")
    sheet_id = os.environ["MAIL_CRM_SPREADSHEET_ID"]
    if not re.fullmatch(r"[A-Za-z0-9_-]{20,128}", sheet_id):
        raise ValueError("Invalid spreadsheet identifier")
    with AuthorizedSession(creds) as session:
        def request(method, cells, tab=TAB, **kwargs):
            endpoint = "https://sheets.googleapis.com/v4/spreadsheets/" + sheet_id + "/values/" + quote(tab + "!" + cells, safe="")
            response = session.request(method, endpoint, timeout=(5, 20), allow_redirects=False, **kwargs)
            if response.status_code != 200:
                raise ValueError("Sheets API rejected request")
            return response.json()
        def read(cells):
            return request("GET", cells, params={"valueRenderOption":"FORMULA"}).get("values", [])
        def write(cells, values):
            request("PUT", cells, params={"valueInputOption":"RAW"}, json={"values":[values]})
        def commercial_read():
            return (request("GET", "A1:U1000", tab="\'Outreach Center\'", params={"valueRenderOption":"FORMULA"}).get("values", []),
                    request("GET", "A1:Q1000", tab="\'Clientes potenciales\'", params={"valueRenderOption":"FORMULA"}).get("values", []))
        print("CRM status requests processed:", process_queue(read, write, lambda: call_readonly(token, "mail_list_groups", {}),
              lambda brand: call_readonly(token, "mail_list_messages", {"brand": brand, "limit": INBOX_LIMIT}),
              lambda brand, uid, validity: call_readonly(token, "mail_read_message", {"brand": brand, "uid": uid, "uidValidity": validity}),
              commercial_read,
              lambda args: call_mcp(token, "mail_prepare_draft", args, allow_prepare=True),
              lambda ident: call_readonly(token, "mail_get_receipt", {"id":ident}),
              lambda args: call_readonly(token, "mail_check_contact", args),
              (lambda args: call_local_send(local_token, args, enabled=True)) if allow_reviewed else None,
              (lambda raw: check_drive_attachment(raw, folder, lambda ref: fetch_with_google(info, folder, ref))) if allow_drive else None))

def main():
    from crm_execution_lock import execution_lock, ExecutionBusy
    try:
        with execution_lock():
            run_timer()
    except ExecutionBusy:
        print("CRM execution busy; timer will resume on normal schedule")

if __name__ == "__main__":
    try:
        main()
    except Exception:
        raise SystemExit("CRM status bridge failed; verify authorization and configuration") from None
