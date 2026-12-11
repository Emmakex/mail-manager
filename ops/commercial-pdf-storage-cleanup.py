# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Disabled retention executor; never run concurrently with storage."""
import importlib.util,os,subprocess,sys
from pathlib import Path
def main():
    root=Path(__file__).resolve().parents[1]
    if root!=Path("/opt/mail-manager-pdf-storage/current").resolve() or len(sys.argv)!=1 or os.getuid()==0 or os.environ.get("MAIL_COMMERCIAL_CLEANUP_ENABLED")!="1":
        raise ValueError("disabled")
    os.umask(0o077)
    spec=importlib.util.spec_from_file_location("storage_lock",root/"ops/commercial-pdf-storage-lock.py")
    lock=importlib.util.module_from_spec(spec);spec.loader.exec_module(lock)
    with lock.storage_lock("/var/lib/mail-manager-pdf-storage"):
        subprocess.run(["/usr/bin/node",str(root/"ops/commercial-pdf-storage-cleanup.ts")],cwd=root,
            env={"PATH":"/usr/bin:/bin","LANG":"C.UTF-8","MAIL_COMMERCIAL_CLEANUP_ENABLED":"1"},check=True,timeout=10)
if __name__=="__main__":
    try:main()
    except BlockingIOError:print("COMMERCIAL_PDF_CLEANUP_DEFERRED_LOCK_BUSY")
    except Exception:raise SystemExit("COMMERCIAL_PDF_CLEANUP_REJECTED")
