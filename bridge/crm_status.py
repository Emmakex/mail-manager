# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Read-only CRM bridge. Selected plain text analyzed locally; never exported."""
import json
import os
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote


TAB = "'Gateway correo'"
HEADERS = ["ID solicitud", "Operación", "Marca", "Estado",
           "Resultado (sin contenido de correos)", "Fecha UTC"]
MCP_URL = "https://mcp.kairoseth.com/mcp/mail-manager"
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

def pending_jobs(rows):
    if not rows or rows[0] != HEADERS:
        raise ValueError("Unexpected queue schema")
    counts = Counter(row[0] for row in rows[1:] if row and isinstance(row[0], str))
    for number, raw in enumerate(rows[1:200], 2):
        job = row6(raw)
        ident, op, brand, status = job[:4]
        if (isinstance(ident, str) and re.fullmatch(r"MM-[0-9]{8}-[0-9]{4,8}", ident)
            and counts[ident] == 1 and status == "Pendiente"
            and ((op == "mail_list_groups" and brand == "todas")
                 or (op in ("mail_list_messages", "mail_read_message") and isinstance(brand, str) and brand in DEDICATED))):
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

def process_queue(read, write, status_check, inbox_check=None, selected_check=None):
    # One request per invocation bounds IMAP work and preserves timer fairness.
    rows = read("A1:F200")
    jobs = list(pending_jobs(rows))[:1]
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
            else:
                raise ValueError("Unsupported operation")
            status = "Completado"
        except Exception:
            status = "Error"
            result = "Consulta MCP fallida; revisar servicio y credenciales en OVH"
        # Do not overwrite an altered/moved row. Sheets has no atomic CAS.
        current = read(f"A{number}:F{number}")
        if len(current) != 1 or row6(current[0]) != job:
            continue
        write(f"D{number}:F{number}", [status, result, datetime.now(timezone.utc).isoformat(timespec="seconds")])
        count += 1
    return count

def call_readonly(token, operation, args):
    if not ((operation == "mail_list_groups" and args == {}) or
            (operation == "mail_list_messages" and isinstance(args, dict)
             and set(args) == {"brand", "limit"} and isinstance(args["brand"], str)
             and args["brand"] in DEDICATED and type(args["limit"]) is int and args["limit"] == INBOX_LIMIT)
            or (operation == "mail_read_message" and isinstance(args, dict)
                and set(args) == {"brand", "uid", "uidValidity"} and isinstance(args["brand"], str)
                and args["brand"] in DEDICATED and valid_uid(args["uid"])
                and isinstance(args["uidValidity"], str) and re.fullmatch(r"[1-9][0-9]{0,9}", args["uidValidity"]))):
        raise ValueError("Operation not allowed")
    import requests
    if not re.fullmatch(r"[a-f0-9]{64}", token):
        raise ValueError("Invalid remote credential")
    headers = {"Authorization": "Bearer " + token, "Accept": "application/json, text/event-stream"}
    def rpc(method, params, ident):
        with requests.post(MCP_URL, headers=headers,
                           json={"jsonrpc": "2.0", "id": ident, "method": method, "params": params},
                           timeout=(5, 50), allow_redirects=False, stream=True) as response:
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

def main():
    from google.oauth2 import service_account
    from google.auth.transport.requests import AuthorizedSession
    credential = Path(os.environ["CREDENTIALS_DIRECTORY"]) / "google.json"
    info = json.loads(credential.read_text())
    if info.get("type") != "service_account" or info.get("token_uri") != GOOGLE_TOKEN_URI:
        raise ValueError("Unexpected Google credential")
    creds = service_account.Credentials.from_service_account_info(info, scopes=[SCOPE])
    token = os.environ["MAIL_MANAGER_REMOTE_TOKEN"]
    sheet_id = os.environ["MAIL_CRM_SPREADSHEET_ID"]
    if not re.fullmatch(r"[A-Za-z0-9_-]{20,128}", sheet_id):
        raise ValueError("Invalid spreadsheet identifier")
    with AuthorizedSession(creds) as session:
        def request(method, cells, **kwargs):
            endpoint = "https://sheets.googleapis.com/v4/spreadsheets/" + sheet_id + "/values/" + quote(TAB + "!" + cells, safe="")
            response = session.request(method, endpoint, timeout=(5, 20), allow_redirects=False, **kwargs)
            if response.status_code != 200:
                raise ValueError("Sheets API rejected request")
            return response.json()
        def read(cells):
            return request("GET", cells, params={"valueRenderOption":"FORMULA"}).get("values", [])
        def write(cells, values):
            request("PUT", cells, params={"valueInputOption":"RAW"}, json={"values":[values]})
        print("CRM status requests processed:", process_queue(read, write, lambda: call_readonly(token, "mail_list_groups", {}),
              lambda brand: call_readonly(token, "mail_list_messages", {"brand": brand, "limit": INBOX_LIMIT}),
              lambda brand, uid, validity: call_readonly(token, "mail_read_message", {"brand": brand, "uid": uid, "uidValidity": validity})))

if __name__ == "__main__":
    try:
        main()
    except Exception:
        raise SystemExit("CRM status bridge failed; verify authorization and configuration") from None
