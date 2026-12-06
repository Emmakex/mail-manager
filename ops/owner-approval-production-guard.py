# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Verify the actual production mount boundary before any broker invocation."""
import os,stat,sys

def require_boundary():
    if os.getuid()!=0 or len(sys.argv)!=1:
        raise ValueError("private broker required")
    for path in ("/var/lib/mail-manager","/var/lib/mail-manager-owner","/etc/mail-manager"):
        if not os.statvfs(path).f_flag & os.ST_RDONLY:
            raise ValueError("read only mount required")
    if sorted(os.listdir("/etc/mail-manager"))!=["reviewed"]:
        raise ValueError("credential isolation failed")
    if os.statvfs("/etc/mail-manager/reviewed").f_flag & os.ST_RDONLY:
        raise ValueError("reviewed mount unavailable")
    if not stat.S_ISSOCK(os.fstat(0).st_mode):
        raise ValueError("socket required")
    # The inactive staging unit cannot publish even if started accidentally.
    if os.environ.get("MAIL_OWNER_BROKER_ENABLED")!="1":
        raise ValueError("broker disabled")

if __name__=="__main__":
    try:
        require_boundary()
        os.execve("/usr/bin/python3",["/usr/bin/python3","-I","-B","/opt/mail-manager-owner/current/ops/owner-approval-broker.py"],{"PATH":"/usr/bin:/bin","LANG":"C.UTF-8"})
    except Exception:
        raise SystemExit("OWNER_APPROVAL_BOUNDARY_OR_GATE_DENIED") from None
