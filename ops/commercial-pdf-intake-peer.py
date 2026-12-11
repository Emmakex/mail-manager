# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""One-shot pilot relay: authenticate actual gateway UID before bounded intake."""
import json,os,socket,stat,struct,sys,signal
from pathlib import Path
LIMIT=16384
RECEIPT=4096
root=Path(__file__).resolve().parents[1]
if root!=Path("/opt/mail-manager-pdf-storage/current").resolve() or len(sys.argv)!=2:
    raise SystemExit("PILOT_RELAY_ONLY")
uid=int(sys.argv[1])
if os.environ.get('MAIL_COMMERCIAL_INTAKE_ENABLED')!='1' or uid<=0 or os.getuid() in (0,uid) or not stat.S_ISSOCK(os.fstat(0).st_mode):
    raise SystemExit("DISTINCT_INTAKE_UID_REQUIRED")
def read_frame(conn,limit):
    def exact(n):
        data=bytearray()
        while len(data)<n:
            part=conn.recv(n-len(data))
            if not part:raise ValueError("incomplete")
            data.extend(part)
        return bytes(data)
    header=exact(4);n=struct.unpack("!I",header)[0]
    if not 0<n<=limit:raise ValueError("limit")
    raw=exact(n)
    if conn.recv(1)!=b"":raise ValueError("trailing")
    return header+raw
def deny(conn):
    raw=b'{"ok":false,"error":"Commercial PDF intake unavailable; do not retry."}'
    try:conn.sendall(struct.pack("!I",len(raw))+raw)
    except OSError:pass
def handle(conn):
    conn.settimeout(3)
    stage='PEER'
    try:
        if conn.family!=socket.AF_UNIX:raise ValueError("peer")
        _,actual,_=struct.unpack("3i",conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        if actual!=uid:raise ValueError("peer")
        stage='REQUEST_FRAME'
        raw=read_frame(conn,LIMIT)
        stage='OWNER_SOCKET'
        path=Path("/run/mail-pdf-storage/owner/intake.sock")
        info=path.lstat()
        if not stat.S_ISSOCK(info.st_mode) or info.st_uid!=os.getuid() or stat.S_IMODE(info.st_mode)!=0o600:
            raise ValueError("private socket")
        with socket.socket(socket.AF_UNIX) as upstream:
            upstream.settimeout(3);upstream.connect(str(path));upstream.sendall(raw);upstream.shutdown(socket.SHUT_WR)
            stage='OWNER_RESPONSE'
            result=read_frame(upstream,RECEIPT)
        stage='GATEWAY_RESPONSE'
        conn.sendall(result)
    except Exception:
        print('COMMERCIAL_PDF_RELAY_'+stage+'_REJECTED',file=sys.stderr,flush=True)
        deny(conn)
signal.alarm(9)
try:
    with socket.socket(fileno=os.dup(0)) as conn:handle(conn)
finally:signal.alarm(0)
