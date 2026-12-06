# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Run exact read-only probe only under verified mount restrictions."""
import os,pwd,stat,sys
if os.getuid()!=0 or len(sys.argv)!=2:raise SystemExit("READONLY_PROBE_DENIED")
for path in ("/var/lib/mail-manager","/var/lib/mail-manager-owner","/etc/mail-manager","/etc/mail-manager/reviewed"):
    if not os.statvfs(path).f_flag & os.ST_RDONLY:raise SystemExit("READONLY_MOUNT_REQUIRED")
if sorted(os.listdir("/etc/mail-manager"))!=["reviewed"]:raise SystemExit("CREDENTIAL_ISOLATION_FAILED")
print("LIVE_READONLY_MOUNTS_AND_CREDENTIAL_ISOLATION_OK",flush=True)
os.execv("/usr/bin/node",["/usr/bin/node",sys.argv[1],str(pwd.getpwnam("mail-manager").pw_uid),str(pwd.getpwnam("mail-manager-owner").pw_uid)])
