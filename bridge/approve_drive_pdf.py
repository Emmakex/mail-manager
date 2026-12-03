# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Owner-only direct Drive PDF approval. No upload, remote API or SMTP."""
import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
from drive_reviewed_pdf import PdfReference, validate_reference, HASH
from drive_pdf_preflight import bounded_json, fetch_with_google, MAX_CREDENTIAL

UUID=re.compile(r"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")
CREDENTIAL=Path("/etc/mail-crm/google.json")
INSTALL=Path("/opt/mail-manager")

def approve_from_drive(draft_id,digest,folder,ref,*,preview,confirm,fetch,publish):
    if not isinstance(draft_id,str) or not UUID.fullmatch(draft_id) or not isinstance(digest,str) or not HASH.fullmatch(digest):
        raise ValueError("Invalid reviewed draft reference")
    validate_reference(ref,folder)
    if len(ref.filename)>105:
        raise ValueError("Filename exceeds reviewed manifest limit")
    draft=preview(draft_id)
    if not isinstance(draft,dict) or draft.get("id")!=draft_id or draft.get("digest")!=digest:
        raise ValueError("Draft no longer matches approved reference")
    if confirm(draft,ref) is not True:
        return False
    pdf=fetch(ref)
    if not isinstance(pdf,bytes) or len(pdf)!=ref.size or not pdf.startswith(b"%PDF-") or hashlib.sha256(pdf).hexdigest()!=ref.sha256:
        raise ValueError("Exact PDF verification failed")
    # Local private ephemeral staging only; existing reviewed CLI creates
    # the protected manifest and its own verified copy. No arbitrary path input.
    with tempfile.TemporaryDirectory(prefix="mail-reviewed-drive-") as directory:
        path=Path(directory)/"reviewed.pdf"
        with path.open("xb") as stream:
            stream.write(pdf)
            stream.flush()
            os.fsync(stream.fileno())
        publish(draft_id,digest,path,ref.sha256,ref.filename)
    return True

def main():
    if os.geteuid()!=0 or not sys.stdin.isatty():
        raise ValueError("Interactive root owner required")
    os.umask(0o077)
    parser=argparse.ArgumentParser(description="Review exact draft and retrieve the approved PDF directly from Drive")
    for field in ("draft-id","digest","folder-id","file-id","filename","sha256"):
        parser.add_argument("--"+field,required=True)
    parser.add_argument("--size",type=int,required=True)
    args=parser.parse_args()
    ref=PdfReference(args.file_id,args.filename,args.sha256,args.size)
    s=CREDENTIAL.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_mode&0o077:
        raise ValueError("Unsafe credential file")
    info=bounded_json(CREDENTIAL,MAX_CREDENTIAL)
    node=shutil.which("node",path="/usr/local/bin:/usr/bin:/bin")
    if not node:
        raise ValueError("Trusted Node runtime unavailable")
    def preview(draft_id):
        return json.loads(subprocess.run([node,"ops/approve-draft.ts","preview",draft_id],
            cwd=INSTALL,check=True,capture_output=True,text=True,timeout=30).stdout)
    def confirm(draft,attachment):
        print(json.dumps(draft,ensure_ascii=True,indent=2))
        print(json.dumps({"filename":attachment.filename,"size":attachment.size,
            "sha256":attachment.sha256,"file_id":attachment.file_id},ensure_ascii=True,indent=2))
        return input("After reviewing the exact PDF in Drive and the full draft above, type AUTORIZO: ")=="AUTORIZO"
    def publish(draft_id,digest,path,sha256,filename):
        subprocess.run([node,"ops/approve-reviewed.ts",draft_id,digest,str(path),sha256,filename],
            cwd=INSTALL,check=True,timeout=30)
    if not approve_from_drive(args.draft_id,args.digest,args.folder_id,ref,preview=preview,
            confirm=confirm,fetch=lambda r:fetch_with_google(info,args.folder_id,r),publish=publish):
        print("Cancelled. No approval created.")

if __name__=="__main__":
    try:
        main()
    except Exception:
        raise SystemExit("Drive approval not confirmed. Inspect existing approval/receipt; never repeat blindly.") from None
