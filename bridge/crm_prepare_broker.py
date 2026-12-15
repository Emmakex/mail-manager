# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""One systemd-activated Unix connection; strict framed JSON, no HTTP/network listener."""
import json
import os
import signal
import socket
import struct
import stat
from crm_execution_lock import execution_lock
from crm_prepare_request import prepare_reference, _ref

LIMIT=4096
DEADLINE=45

def unique_object(pairs):
    data={}
    for key,value in pairs:
        if key in data: raise ValueError("Duplicate JSON key")
        data[key]=value
    return data

def receive(conn):
    def exact(n):
        parts=bytearray()
        while len(parts)<n:
            piece=conn.recv(n-len(parts))
            if not piece: raise ValueError("Incomplete frame")
            parts.extend(piece)
        return bytes(parts)
    n=struct.unpack("!I",exact(4))[0]
    if not 0<n<=LIMIT:raise ValueError("Frame limit")
    value=json.loads(exact(n).decode("utf-8"),object_pairs_hook=unique_object)
    if conn.recv(1)!=b"":raise ValueError("Unexpected trailing frame")
    return value

def reply(conn,data):
    payload=json.dumps(data,ensure_ascii=False,separators=(",",":")).encode()
    if not 0<len(payload)<=LIMIT:raise ValueError("Response limit")
    conn.sendall(struct.pack("!I",len(payload))+payload)

def handle(conn,prepare,expected_uid,lock=execution_lock,allow_reply=False):
    conn.settimeout(3)
    try:
        _,uid,_=struct.unpack("3i",conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        if uid!=expected_uid:raise ValueError("Peer denied")
        value=receive(conn)
        if isinstance(value,dict) and 'reply' in value:
            if allow_reply is not True:raise ValueError('Reply disabled')
            from crm_reply_prepare import reference as reply_ref
            reply_ref(value)
        else:_ref(value)
        with lock():
            result=prepare(value)
        reply(conn,{"ok":True,"result":result})
    except Exception:
        try:reply(conn,{"ok":False,"error":"Reservation not confirmed; inspect existing record","no_reintentar":True})
        except Exception:pass

def prepare_live(value):
    # No local reviewed-send or Drive credential/scope is loaded.
    from pathlib import Path
    from urllib.parse import quote
    import re
    from google.oauth2 import service_account
    from google.auth.transport.requests import AuthorizedSession
    from crm_status import SCOPE, GOOGLE_TOKEN_URI, TAB, call_mcp, call_readonly
    if any(os.environ.get(k) for k in ("MAIL_MANAGER_LOCAL_TOKEN","MAIL_CRM_REVIEWED_SEND_ENABLED","MAIL_CRM_DRIVE_PDF_ENABLED")):
        raise ValueError("Unexpected credential or capability")
    root=Path(os.environ["CREDENTIALS_DIRECTORY"])
    info=json.loads((root/"google.json").read_text())
    if info.get("type")!="service_account" or info.get("token_uri")!=GOOGLE_TOKEN_URI:
        raise ValueError("Unexpected Google credential")
    token=(root/"remote-token").read_text().strip()
    if not re.fullmatch(r"[a-f0-9]{64}",token):raise ValueError("Invalid remote credential")
    sheet_id=os.environ["MAIL_CRM_SPREADSHEET_ID"]
    if not re.fullmatch(r"[A-Za-z0-9_-]{20,128}",sheet_id):raise ValueError("Invalid CRM")
    creds=service_account.Credentials.from_service_account_info(info,scopes=[SCOPE])
    with AuthorizedSession(creds) as session:
        session.trust_env=False
        def request(method,cells,tab=TAB,**kwargs):
            endpoint="https://sheets.googleapis.com/v4/spreadsheets/"+sheet_id+"/values/"+quote(tab+"!"+cells,safe="")
            res=session.request(method,endpoint,timeout=(4,8),allow_redirects=False,**kwargs)
            if res.status_code!=200:raise ValueError("Sheets unavailable")
            return res.json()
        def read(cells):
            if cells!="A1:F200" and not re.fullmatch(r"A([2-9]|[1-9][0-9]|1[0-9]{2}|200):F\1",cells):
                raise ValueError("Read range denied")
            return request("GET",cells,params={"valueRenderOption":"FORMULA"}).get("values",[])
        def write(cells,values):
            if not re.fullmatch(r"D([2-9]|[1-9][0-9]|1[0-9]{2}|200):F\1",cells) or len(values)!=3:
                raise ValueError("Write range denied")
            request("PUT",cells,params={"valueInputOption":"RAW"},json={"values":[values]})
        def commercial_read():
            return (request("GET","A1:U1000",tab="'Outreach Center'",params={"valueRenderOption":"FORMULA"}).get("values",[]),
                    request("GET","A1:Q1000",tab="'Clientes potenciales'",params={"valueRenderOption":"FORMULA"}).get("values",[]))
        if isinstance(value,dict) and "reply" in value:
            if os.environ.get("MAIL_CRM_REPLY_PREPARE_ENABLED")!="1":
                raise ValueError("Reply disabled")
            from crm_reply_prepare import prepare_reply_reference, REPLY_TAB, REPLY_RANGE
            return prepare_reply_reference(value,read,write,commercial_read,
                lambda:request("GET",REPLY_RANGE,tab=REPLY_TAB,params={"valueRenderOption":"FORMULA"}).get("values",[]),
                lambda args:call_mcp(token,"mail_prepare_reply",args,allow_reply=True),
                lambda ident:call_readonly(token,"mail_get_receipt",{"id":ident}))
        return prepare_reference(value,read,write,commercial_read,
            lambda args:call_mcp(token,"mail_prepare_draft",args,allow_prepare=True),
            lambda args:call_readonly(token,"mail_check_contact",args),
            lambda ident:call_readonly(token,"mail_get_receipt",{"id":ident}))

def main():
    import pwd
    if os.getuid()==0 or os.environ.get("LISTEN_PID") is not None:
        raise ValueError("Expected accepted socket via standard input")
    if not stat.S_ISSOCK(os.fstat(0).st_mode):raise ValueError("Socket required")
    signal.alarm(DEADLINE)
    try:
        with socket.socket(fileno=os.dup(0)) as conn:
            if conn.family!=socket.AF_UNIX:raise ValueError("Unix socket required")
            handle(conn,prepare_live,pwd.getpwnam("mail-manager-oauth").pw_uid,
                   allow_reply=os.environ.get("MAIL_CRM_REPLY_PREPARE_ENABLED")=="1")
    finally:signal.alarm(0)

if __name__=="__main__":
    try:main()
    except Exception:raise SystemExit("CRM prepare broker failed") from None
