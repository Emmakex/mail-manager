# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""One-shot pilot broker: exact owner UID, bounded full-duplex worker, kill on disconnect."""
import importlib.util,json,os,re,signal,socket,stat,struct,sys
from pathlib import Path
root=Path(__file__).resolve().parents[1]
if root!=Path("/opt/mail-manager-pdf-pilot/current") or len(sys.argv)!=2:
    raise SystemExit("PDF_PILOT_BROKER_ONLY")
uid=int(sys.argv[1])
if uid<=0 or os.getuid() in (0,uid) or not stat.S_ISSOCK(os.fstat(0).st_mode):
    raise SystemExit("PDF_PILOT_UID_REQUIRED")
spec=importlib.util.spec_from_file_location("channel",root/"ops/pdf-channel-cancel-lab.py")
channel=importlib.util.module_from_spec(spec);spec.loader.exec_module(channel)
def send(conn,value):
    raw=json.dumps(value,separators=(",",":")).encode()
    if not 0<len(raw)<=4096:raise ValueError("receipt")
    conn.sendall(struct.pack("!I",len(raw))+raw)
def handle(conn):
    conn.settimeout(3)
    try:
        if conn.family!=socket.AF_UNIX:raise ValueError("peer")
        _,actual,_=struct.unpack("3i",conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        if actual!=uid:raise ValueError("peer")
        creds=os.environ.get("CREDENTIALS_DIRECTORY","")
        if not re.fullmatch(r"/run/credentials/mail-pdf-pilot@[^/]+\.service",creds) or os.environ.get("MAIL_PDF_PILOT_ENABLED")!="1":
            raise ValueError("credential")
        raw=channel.read_request(conn)
        result=json.loads(channel.run_child(conn,raw,["/usr/bin/node",str(root/"ops/pdf-pilot-worker.ts")],root,
            child_env={"PATH":"/usr/bin:/bin","LANG":"C.UTF-8","CREDENTIALS_DIRECTORY":creds,"MAIL_PDF_PILOT_ENABLED":"1"}))
        flags={"provenanceVerified","attachmentStored","approvalCreated","sent"}
        if (type(result) is not dict or set(result)!=flags|{"size","sha256","mime","bytesRetrieved"} or
            result["bytesRetrieved"] is not True or any(result[k] is not False for k in flags) or
            type(result["size"]) is not int or not 5<=result["size"]<=5*1024*1024 or
            not isinstance(result["sha256"],str) or not re.fullmatch("[a-f0-9]{64}",result["sha256"]) or result["mime"]!="application/pdf"):
            raise ValueError("receipt")
        send(conn,{"ok":True,"result":result})
    except Exception:
        try:send(conn,{"ok":False,"error":"PDF pilot unavailable; do not retry."})
        except Exception:pass
signal.alarm(16)
try:
    with socket.socket(fileno=os.dup(0)) as conn:handle(conn)
finally:signal.alarm(0)
