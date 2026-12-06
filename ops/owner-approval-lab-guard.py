# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Lab only: refuse to exec the real broker unless every mount is synthetic."""
import os
import re
import stat
import sys
import socket
if os.getuid()!=0 or len(sys.argv)!=2 or not re.fullmatch(r"/run/mail-owner-approval-lab\.[A-Za-z0-9]+",sys.argv[1]):
    raise SystemExit("LAB_GUARD_DENIED")
root=sys.argv[1]
def same(path,source,readonly):
    a=os.stat(path);b=os.stat(source)
    if (a.st_dev,a.st_ino)!=(b.st_dev,b.st_ino) or not stat.S_ISDIR(a.st_mode):
        raise SystemExit("LAB_MOUNT_MISMATCH")
    if bool(os.statvfs(path).f_flag & os.ST_RDONLY)!=readonly:
        raise SystemExit("LAB_MOUNT_MODE_MISMATCH")
same("/opt/mail-manager-owner/current",root+"/release",True)
same("/var/lib/mail-manager",root+"/ledger",True)
same("/var/lib/mail-manager-owner",root+"/state",True)
same("/etc/mail-manager/reviewed",root+"/reviewed",False)
if sorted(os.listdir("/etc/mail-manager"))!=["reviewed"]:
    raise SystemExit("LAB_CREDENTIAL_ISOLATION_FAILED")
if not stat.S_ISSOCK(os.fstat(0).st_mode):
    raise SystemExit("LAB_SOCKET_REQUIRED")
# All checks and the broker run in the same mount namespace.
print("LAB_SYNTHETIC_MOUNTS_CERTIFIED",file=sys.stderr,flush=True)
os.execv("/usr/bin/python3",["/usr/bin/python3","-B","/opt/mail-manager-owner/current/ops/owner-approval-broker.py"])
