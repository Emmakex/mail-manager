# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""One-shot Google Sheets bridge. No email contents, approvals or sending."""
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

def row6(row):
    return (list(row) + [""] * 6)[:6]

def pending_jobs(rows):
    if not rows or rows[0] != HEADERS:
        raise ValueError("Unexpected queue schema")
    counts = Counter(row[0] for row in rows[1:] if row and isinstance(row[0], str))
    for number, raw in enumerate(rows[1:200], 2):
        job = row6(raw)
        ident, op, brand, status = job[:4]
        if (isinstance(ident, str) and re.fullmatch(r"MM-[0-9]{8}-[0-9]{4,8}", ident)
            and counts[ident] == 1 and op == "mail_list_groups" and brand == "todas"
            and status == "Pendiente"):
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

def process_queue(read, write, status_check):
    jobs = list(pending_jobs(read("A1:F200")))[:5]
    count = 0
    for number, job in jobs:
        try:
            result = summarize_groups(status_check())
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

def call_groups(token):
    import requests
    if not re.fullmatch(r"[a-f0-9]{64}", token):
        raise ValueError("Invalid remote credential")
    headers = {"Authorization": "Bearer " + token, "Accept": "application/json, text/event-stream"}
    def rpc(method, params, ident):
        with requests.post(MCP_URL, headers=headers,
                           json={"jsonrpc": "2.0", "id": ident, "method": method, "params": params},
                           timeout=(5, 20), allow_redirects=False, stream=True) as response:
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
    result = rpc("tools/call", {"name": "mail_list_groups", "arguments": {}}, 2)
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
        print("CRM status requests processed:", process_queue(read, write, lambda: call_groups(token)))

if __name__ == "__main__":
    try:
        main()
    except Exception:
        raise SystemExit("CRM status bridge failed; verify authorization and configuration") from None
