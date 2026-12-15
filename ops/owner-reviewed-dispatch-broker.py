# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Private non-root dispatch broker. Exact owner peer and bounded frame.
No user-selected executable, paths, credentials, recipient or SMTP settings."""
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
def reply_dispatch_flag(env):
    # Forward only a validated operator-controlled bit; never client input.
    flag=env.get("MAIL_OWNER_REPLY_DISPATCH_ENABLED","0")
    if flag not in ("0","1") or (flag=="1" and env.get("MAIL_OWNER_DISPATCH_PROFILE")!="commercial-reviewed"):
        raise ValueError("invalid reply dispatch profile")
    return flag
def main():
    owner=pwd.getpwnam("mail-manager-owner").pw_uid
    mail=pwd.getpwnam("mail-manager").pw_uid
    if not owner or not mail or owner==mail or os.getuid()!=mail or os.environ.get("MAIL_OWNER_DISPATCH_ENABLED")!="1" or not stat.S_ISSOCK(os.fstat(0).st_mode):raise ValueError("disabled")
    for p in ("/opt",ROOT.parent,ROOT,ROOT/"ops",ROOT/"src"):
        s=os.lstat(p)
        if not stat.S_ISDIR(s.st_mode) or s.st_uid!=0 or s.st_mode&0o022:raise ValueError("runtime")
    if Path(__file__).resolve().parent!=ROOT/"ops":raise ValueError("runtime")
    for p in (ROOT/"ops/owner-approval-broker.py",ROOT/"ops/owner-reviewed-dispatch-worker.ts"):
        s=os.lstat(p)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_mode&0o022 or s.st_nlink!=1:raise ValueError("entrypoint")
    spec=importlib.util.spec_from_file_location("owner_broker",ROOT/"ops/owner-approval-broker.py")
    broker=importlib.util.module_from_spec(spec);spec.loader.exec_module(broker)
    reply_flag=reply_dispatch_flag(os.environ)
    def dispatch(data):
        env={k:v for k,v in os.environ.items() if k.startswith("MAIL_MANAGER_") and k.endswith("_PASSWORD")}
        env.update({"PATH":"/usr/bin:/bin","LANG":"C.UTF-8","MAIL_OWNER_DISPATCH_ENABLED":"1","MAIL_MANAGER_CONFIG":"/etc/mail-manager/mailboxes.json","MAIL_MANAGER_OUTBOX":"/var/lib/mail-manager/outbox.sqlite","CREDENTIALS_DIRECTORY":os.environ["CREDENTIALS_DIRECTORY"]})
        for k in ("MAIL_OWNER_DISPATCH_PROFILE","MAIL_OWNER_DISPATCH_COMMERCIAL_BRANDS","MAIL_OWNER_DISPATCH_PILOT_ID","MAIL_OWNER_DISPATCH_PILOT_DIGEST"):
            if k in os.environ:env[k]=os.environ[k]
        env["MAIL_OWNER_REPLY_DISPATCH_ENABLED"]=reply_flag
        result=subprocess.run(["/usr/bin/node",str(ROOT/"ops/owner-reviewed-dispatch-worker.ts")],input=data,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
          cwd=ROOT,env=env,timeout=53,check=True)
        if not 0<len(result.stdout)<=4096:raise ValueError("receipt")
        value=json.loads(result.stdout)
        if not isinstance(value,dict) or set(value)!={"id","brand","leadId","status","messageId","updatedAt","deliveryConfirmed"} or value["status"] not in ("accepted","uncertain") or value["deliveryConfirmed"] is not False:raise ValueError("receipt")
        return value
    signal.alarm(58)
    try:
        with socket.socket(fileno=os.dup(0)) as conn:broker.handle(conn,owner,dispatch)
    finally:signal.alarm(0)
if __name__=="__main__":
    try:main()
    except Exception:raise SystemExit("OWNER_DISPATCH_BOUNDARY_DENIED") from None
