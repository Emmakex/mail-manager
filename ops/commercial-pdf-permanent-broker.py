# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Fixed root-side private broker. Disabled until reviewed systemd installation.
One exact owner peer, bounded frame, existing cross-process lock. No arbitrary
commands, paths, shell, SMTP or public endpoint. Recovery is root-only."""
import fcntl
import json
import os
import pwd
import signal
import socket
import stat
import struct
import subprocess
import sys
from pathlib import Path

ROOT=Path("/opt/mail-manager-pdf-storage/current")
LOCK="/run/lock/mail-commercial-pdf-pilot.lock"
LIMIT=4096

def read_frame(conn):
    def exact(n):
        out=bytearray()
        while len(out)<n:
            part=conn.recv(n-len(out))
            if not part:raise ValueError("incomplete")
            out.extend(part)
        return bytes(out)
    n=struct.unpack("!I",exact(4))[0]
    if not 0<n<=LIMIT:raise ValueError("size")
    data=exact(n)
    if conn.recv(1)!=b"":raise ValueError("trailing")
    return data

def reply(conn,value):
    raw=json.dumps(value,separators=(",",":"),ensure_ascii=True).encode("ascii")
    if not 0<len(raw)<=LIMIT:raise ValueError("size")
    conn.sendall(struct.pack("!I",len(raw))+raw)

def handle(conn,expected_uid,provision,preview=None,close=None):
    conn.settimeout(4)
    try:
        if conn.family!=socket.AF_UNIX:raise ValueError("peer")
        _,uid,_=struct.unpack("3i",conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        if expected_uid<=0 or uid!=expected_uid:raise ValueError("peer")
        raw=read_frame(conn)
        if preview is not None:
            request=json.loads(raw)
            if not isinstance(request,dict):raise ValueError("request")
            if set(request)=={"reviewId"}:
                result=preview(raw)
                if not isinstance(result,dict) or set(result)!={"reviewId","snapshot","address","expiresAt"} or result["reviewId"]!=request["reviewId"]:raise ValueError("preview")
                reply(conn,{"ok":True,"result":result})
                return
            if set(request)=={"reviewId","close"} and request["close"] is True and close is not None:
                result=close(raw)
                if not isinstance(result,dict) or set(result)!={"reviewId","closed","outcome","approvalCreated","sent"} or result["reviewId"]!=request["reviewId"] or result["closed"] is not True or result["outcome"] not in ("stored","not-stored","uncertain") or result["approvalCreated"] is not False or result["sent"] is not False:raise ValueError("close receipt")
                reply(conn,{"ok":True,"result":result})
                return
            if set(request)!={"reviewId","envelope"}:raise ValueError("request")
        result=provision(raw)
        if not isinstance(result,dict) or set(result)!={"reviewId","expiresAt","workerReady","attachmentStored","approvalCreated","sent"} or result["workerReady"] is not True or any(result[k] is not False for k in ("attachmentStored","approvalCreated","sent")):raise ValueError("receipt")
        reply(conn,{"ok":True,"result":result})
    except Exception:
        try:reply(conn,{"ok":False,"error":"Provisioning not confirmed; reconcile before retry."})
        except Exception:pass

def secure_dir(path):
    s=os.lstat(path)
    if not stat.S_ISDIR(s.st_mode) or s.st_uid!=0 or s.st_mode&0o022:raise ValueError("directory")

def run(action,data):
    if action not in ("preview","provision","close","recover"):raise ValueError("action")
    dynamic=os.environ.get("MAIL_COMMERCIAL_DYNAMIC_POLICY","0")
    if dynamic not in ("0","1"):raise ValueError("mode")
    for path in ("/opt",ROOT.parent,ROOT,ROOT/"ops"):secure_dir(path)
    executable=ROOT/"ops/commercial-pdf-permanent-provisioner.ts"
    s=os.lstat(executable)
    if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_mode&0o022 or s.st_nlink!=1:raise ValueError("entrypoint")
    fd=os.open(LOCK,os.O_CREAT|os.O_NOFOLLOW|os.O_RDWR,0o600)
    try:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_nlink!=1 or stat.S_IMODE(s.st_mode)!=0o600:raise ValueError("lock")
        # No waiting caller queue. Root recovery can be requested again if
        # busy, but never retry provisioning or a storage operation.
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        result=subprocess.run(["/usr/bin/node",str(executable),action],input=data,
            stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,cwd=ROOT,
            env={"PATH":"/usr/sbin:/usr/bin:/sbin:/bin","LANG":"C","MAIL_COMMERCIAL_JOB_OPERATOR":"1",
                 "MAIL_COMMERCIAL_PERMANENT_PROVISIONER":"1","MAIL_COMMERCIAL_LOCK_HELD":"1",
                 "MAIL_COMMERCIAL_DYNAMIC_POLICY":dynamic},
            timeout=75,check=True)
        if not 0<len(result.stdout)<=LIMIT:raise ValueError("response")
        return json.loads(result.stdout)
    finally:os.close(fd)

def main():
    if os.getuid()!=0 or os.environ.get("MAIL_COMMERCIAL_PERMANENT_BROKER_ENABLED")!="1" or Path(__file__).resolve().parent!=ROOT/"ops":raise ValueError("disabled")
    os.umask(0o077)
    if sys.argv[1:]==["--recover"]:
        # Root-only fixed maintenance invocation, never socket-driven.
        if stat.S_ISSOCK(os.fstat(0).st_mode):raise ValueError("private recovery")
        print(json.dumps(run("recover",b""),separators=(",",":")))
        return
    if len(sys.argv)!=1 or not stat.S_ISSOCK(os.fstat(0).st_mode):raise ValueError("socket required")
    signal.alarm(85)
    try:
        with socket.socket(fileno=os.dup(0)) as conn:
            handle(conn,pwd.getpwnam("mail-manager-owner").pw_uid,lambda data:run("provision",data),lambda data:run("preview",data),lambda data:run("close",data))
    finally:signal.alarm(0)

if __name__=="__main__":
    try:main()
    except Exception:raise SystemExit("COMMERCIAL_PDF_PERMANENT_RECONCILIATION_REQUIRED") from None
