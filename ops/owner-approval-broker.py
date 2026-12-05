# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Private systemd socket: authenticate exact Unix peer, then invoke fixed publisher."""
import json
import os
import pwd
import signal
import socket
import stat
import struct
import subprocess

LIMIT=4096
ROOT="/opt/mail-manager-owner/current"
OWNER="mail-manager-owner"
LEDGER="mail-manager"

def read_frame(conn):
    def exact(n):
        data=bytearray()
        while len(data)<n:
            part=conn.recv(n-len(data))
            if not part:raise ValueError("incomplete frame")
            data.extend(part)
        return bytes(data)
    n=struct.unpack("!I",exact(4))[0]
    if not 0<n<=LIMIT:raise ValueError("frame size")
    data=exact(n)
    if conn.recv(1)!=b"":raise ValueError("trailing data")
    return data

def reply(conn,value):
    raw=json.dumps(value,separators=(",",":"),ensure_ascii=True).encode("ascii")
    if not 0<len(raw)<=LIMIT:raise ValueError("response size")
    conn.sendall(struct.pack("!I",len(raw))+raw)

def handle(conn,expected_uid,publish):
    conn.settimeout(3)
    try:
        if conn.family!=socket.AF_UNIX:raise ValueError("Unix socket required")
        _,uid,_=struct.unpack("3i",conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        if expected_uid==0 or uid!=expected_uid:raise ValueError("peer denied")
        result=publish(read_frame(conn))
        reply(conn,{"ok":True,"result":result})
    except Exception:
        try:reply(conn,{"ok":False,"error":"Approval not confirmed; reconcile exact record before retry"})
        except Exception:pass

def secure_dir(path,owners):
    info=os.lstat(path)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid not in owners or info.st_mode&0o022:
        raise ValueError("unsafe directory")

def secure_db(path,owner):
    secure_dir("/var", {0})
    secure_dir("/var/lib", {0})
    secure_dir(os.path.dirname(path),{0,owner})
    for suffix in ("","-wal","-shm","-journal"):
        try:info=os.lstat(path+suffix)
        except FileNotFoundError:
            if suffix:continue
            raise
        if not stat.S_ISREG(info.st_mode) or info.st_uid!=owner or info.st_mode&0o022 or info.st_nlink!=1:
            raise ValueError("unsafe database")

def publish_live(data):
    # Both application DB owners are trusted services. They are read-only to
    # this worker; no caller-supplied path, SQL, expiry, command or environment.
    secure_db("/var/lib/mail-manager-owner/review.sqlite",pwd.getpwnam(OWNER).pw_uid)
    secure_db("/var/lib/mail-manager/outbox.sqlite",pwd.getpwnam(LEDGER).pw_uid)
    for path in ("/opt","/opt/mail-manager-owner",ROOT,ROOT+"/ops"):
        secure_dir(path,{0})
    path=ROOT+"/ops/publish-owner-approval.ts"
    info=os.lstat(path)
    if not stat.S_ISREG(info.st_mode) or info.st_uid!=0 or info.st_mode&0o022:raise ValueError("unsafe publisher")
    result=subprocess.run(["/usr/bin/node",path],input=data,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                          cwd=ROOT,env={"PATH":"/usr/bin:/bin","LANG":"C.UTF-8"},timeout=8,check=True)
    if not 0<len(result.stdout)<=LIMIT:raise ValueError("response size")
    value=json.loads(result.stdout)
    if not isinstance(value,dict) or set(value)!={"id","digest","expiresAt","approved","sent"} or value["approved"] is not True or value["sent"] is not False:
        raise ValueError("unexpected result")
    return value

def main():
    if os.getuid()!=0 or not stat.S_ISSOCK(os.fstat(0).st_mode):raise ValueError("private socket required")
    signal.alarm(12)
    try:
        with socket.socket(fileno=os.dup(0)) as conn:
            handle(conn,pwd.getpwnam(OWNER).pw_uid,publish_live)
    finally:signal.alarm(0)

if __name__=="__main__":
    try:main()
    except Exception:raise SystemExit("Owner approval broker failed") from None
