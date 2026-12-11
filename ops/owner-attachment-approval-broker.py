# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Private attachment approval broker. Reuses exact owner peer framing.
No SMTP, public endpoint, arbitrary executable, filesystem path or retries."""
import importlib.util
import json
import os
import pwd
import signal
import socket
import stat
import subprocess
from pathlib import Path

ROOT=Path("/opt/mail-manager-pdf-storage/current")
STAGE="/var/lib/mail-manager-pdf-attachments"
OWNER="mail-manager-owner"
LEDGER="mail-manager"
STORAGE="mail-pdf-storage"

def main():
    if os.getuid()!=0 or os.environ.get("MAIL_OWNER_ATTACHMENT_BROKER_ENABLED")!="1" or Path(__file__).resolve().parent!=ROOT/"ops" or not stat.S_ISSOCK(os.fstat(0).st_mode):raise ValueError("disabled")
    for p in ("/opt",ROOT.parent,ROOT,ROOT/"ops",ROOT/"src"):
        s=os.lstat(p)
        if not stat.S_ISDIR(s.st_mode) or s.st_uid!=0 or s.st_mode&0o022:raise ValueError("runtime")
    for p in ("/var/lib/mail-manager","/var/lib/mail-manager-owner",STAGE,"/etc/mail-manager"):
        if not os.statvfs(p).f_flag & os.ST_RDONLY:raise ValueError("read only")
    if sorted(os.listdir("/etc/mail-manager"))!=["reviewed"] or os.statvfs("/etc/mail-manager/reviewed").f_flag & os.ST_RDONLY:raise ValueError("review boundary")
    uid=pwd.getpwnam(STORAGE).pw_uid
    s=os.lstat(STAGE)
    if uid<=0 or not stat.S_ISDIR(s.st_mode) or s.st_uid!=uid or stat.S_IMODE(s.st_mode)!=0o700:raise ValueError("storage")
    spec=importlib.util.spec_from_file_location("owner_broker",ROOT/"ops/owner-approval-broker.py")
    broker=importlib.util.module_from_spec(spec);spec.loader.exec_module(broker)
    def publish(data):
        broker.secure_db("/var/lib/mail-manager-owner/review.sqlite",pwd.getpwnam(OWNER).pw_uid)
        broker.secure_db("/var/lib/mail-manager/outbox.sqlite",pwd.getpwnam(LEDGER).pw_uid)
        p=ROOT/"ops/publish-owner-attachment-approval.ts"
        s=os.lstat(p)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_mode&0o022 or s.st_nlink!=1:raise ValueError("publisher")
        result=subprocess.run(["/usr/bin/node",str(p),str(uid)],input=data,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
          cwd=ROOT,env={"PATH":"/usr/bin:/bin","LANG":"C.UTF-8"},timeout=8,check=True)
        if not 0<len(result.stdout)<=4096:raise ValueError("receipt")
        value=json.loads(result.stdout)
        if not isinstance(value,dict) or set(value)!={"id","digest","expiresAt","approved","sent"} or value["approved"] is not True or value["sent"] is not False:raise ValueError("receipt")
        return value
    signal.alarm(12)
    try:
        with socket.socket(fileno=os.dup(0)) as conn:broker.handle(conn,pwd.getpwnam(OWNER).pw_uid,publish)
    finally:signal.alarm(0)
if __name__=="__main__":
    try:main()
    except Exception:raise SystemExit("OWNER_ATTACHMENT_APPROVAL_BOUNDARY_DENIED") from None
