# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Fixed root-only operator entry point; lock shared by activation and expiry."""
import fcntl,os,re,stat,subprocess,sys
from pathlib import Path
ROOT=Path("/opt/mail-manager-pdf-storage/current")
def main():
    args=sys.argv[1:]
    if os.getuid()!=0 or os.environ.get("MAIL_COMMERCIAL_JOB_OPERATOR")!="1" or Path(__file__).resolve().parent!=ROOT/"ops":
        raise ValueError("operator")
    if args!=["activate"] and not (len(args)==2 and ((args[0] in ("close","expire") and re.fullmatch(r"[a-f0-9]{64}",args[1])) or (args[0]=="review" and re.fullmatch(r"[a-z0-9.-]{1,253}",args[1])))):
        raise ValueError("arguments")
    os.umask(0o077)
    fd=os.open("/run/lock/mail-commercial-pdf-pilot.lock",os.O_CREAT|os.O_NOFOLLOW|os.O_RDWR,0o600)
    try:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_nlink!=1 or stat.S_IMODE(s.st_mode)&0o022:
            raise ValueError("lock")
        # Expiry must wait for an in-flight activation. Timeout is enforced
        # by systemd and the bounded subprocess below, not an endless loop.
        if args[0]=="expire":fcntl.flock(fd,fcntl.LOCK_EX)
        else:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        result=subprocess.run(["/usr/bin/node",str(ROOT/"ops/commercial-pdf-job-systemd.ts"),*args],cwd=ROOT,
            env={"PATH":"/usr/sbin:/usr/bin:/sbin:/bin","LANG":"C","MAIL_COMMERCIAL_JOB_OPERATOR":"1"},timeout=75,check=False)
        return result.returncode
    finally:os.close(fd)
if __name__=="__main__":
    try:sys.exit(main())
    except Exception:sys.exit("COMMERCIAL_JOB_OPERATOR_RECONCILIATION_REQUIRED")
