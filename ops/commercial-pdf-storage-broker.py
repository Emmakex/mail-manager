# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Private commercial storage channel core. No production entry point.
The caller must supply a fixed trusted child executable and isolated runtime.
Never take the child command, UID or working directory from request data.
"""
import importlib.util,json,socket,struct
from pathlib import Path
spec=importlib.util.spec_from_file_location("channel",Path(__file__).with_name("pdf-channel-cancel-lab.py"))
channel=importlib.util.module_from_spec(spec);spec.loader.exec_module(channel)

def send(conn,value):
    raw=json.dumps(value,separators=(",",":")).encode()
    if not 0<len(raw)<=4096:raise ValueError("receipt size")
    conn.sendall(struct.pack("!I",len(raw))+raw)

def handle(conn,owner_uid,argv,cwd,child_env=None):
    try:
        if conn.family!=socket.AF_UNIX or type(owner_uid) is not int or owner_uid<=0:
            raise ValueError("peer")
        _,uid,_=struct.unpack("3i",conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        if uid!=owner_uid:raise ValueError("peer")
        raw=channel.read_request(conn)
        result=json.loads(channel.run_child(conn,raw,argv,cwd,child_env=child_env))
        # The owner-side TypeScript contract independently validates the exact
        # receipt. Only the storage outcome may cross this channel.
        if (type(result) is not dict or set(result)!={"reviewId","draftId","draftDigest","attachment","expiresAt","attachmentStored","approvalCreated","sent"} or
            result["attachmentStored"] is not True or result["approvalCreated"] is not False or result["sent"] is not False):
            raise ValueError("receipt")
        send(conn,{"ok":True,"result":result})
    except Exception:
        try:send(conn,{"ok":False,"error":"Commercial PDF storage unavailable; reconcile before retry."})
        except Exception:pass


# Fixed systemd entry point, disabled unless explicitly activated by the operator.
# The same exclusive lock must be held by the retention cleanup process.
def main():
    import fcntl,os,re,signal,stat,sys
    root=Path(__file__).resolve().parents[1]
    if root!=Path("/opt/mail-manager-pdf-storage/current").resolve() or len(sys.argv)!=2:
        raise ValueError("fixed runtime")
    uid=int(sys.argv[1])
    creds=os.environ.get("CREDENTIALS_DIRECTORY","")
    if (uid<=0 or os.getuid() in (0,uid) or not stat.S_ISSOCK(os.fstat(0).st_mode) or
        os.environ.get("MAIL_COMMERCIAL_STORAGE_ENABLED")!="1" or
        not re.fullmatch(r"/run/credentials/mail-commercial-pdf-storage@[^/]+\.service",creds)):
        raise ValueError("disabled")
    lock_spec=importlib.util.spec_from_file_location("storage_lock",root/"ops/commercial-pdf-storage-lock.py")
    lock=importlib.util.module_from_spec(lock_spec);lock_spec.loader.exec_module(lock)
    with lock.storage_lock("/var/lib/mail-manager-pdf-storage"):
        signal.alarm(16)
        try:
            with socket.socket(fileno=os.dup(0)) as conn:
                handle(conn,uid,["/usr/bin/node",str(root/"ops/commercial-pdf-storage-worker.ts")],root,
                    {"PATH":"/usr/bin:/bin","LANG":"C.UTF-8","CREDENTIALS_DIRECTORY":creds,"MAIL_COMMERCIAL_STORAGE_ENABLED":"1"})
        finally:signal.alarm(0)

if __name__=="__main__":
    try:main()
    except Exception:raise SystemExit("COMMERCIAL_PDF_STORAGE_BROKER_REJECTED")
