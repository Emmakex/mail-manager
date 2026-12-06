# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Hosted CI only: distinct UID, denied owner files and actual synthetic child."""
import errno, hashlib, json, os, socket, subprocess, sys, time
from pathlib import Path
root=Path(__file__).resolve().parents[1]
if not str(root).startswith("/run/mail-pdf-separated-ci.") or os.getuid() in (0,int(sys.argv[1])):
    raise SystemExit("DISTINCT_WORKER_UID_REQUIRED")
status=dict(line.split(":",1) for line in Path("/proc/self/status").read_text().splitlines() if ":" in line)
if status.get("NoNewPrivs","").strip()!="1" or int(status.get("CapEff","1").strip(),16)!=0:
    raise SystemExit("PRIVILEGE_BOUNDARY_FAILED")
for path in (root,Path("/usr")):
    if not os.statvfs(path).f_flag & os.ST_RDONLY:
        raise SystemExit("READONLY_MOUNT_REQUIRED")
private=root/"issuer/private"
try:
    private.read_bytes()
    raise SystemExit("ISSUER_READ_UNEXPECTEDLY_ALLOWED")
except PermissionError:pass
try:
    fd=os.open(private,os.O_WRONLY)
    os.close(fd)
    raise SystemExit("ISSUER_WRITE_UNEXPECTEDLY_ALLOWED")
except OSError as e:
    if e.errno not in (errno.EACCES,errno.EPERM,errno.EROFS):raise
for family in (socket.AF_INET,socket.AF_INET6):
    for kind in (socket.SOCK_STREAM,socket.SOCK_DGRAM):
        try:
            with socket.socket(family,kind):
                raise SystemExit("IP_SOCKET_UNEXPECTEDLY_AVAILABLE")
        except OSError as e:
            if e.errno not in (errno.EAFNOSUPPORT,errno.EPERM,errno.EACCES):raise
a,b=socket.socketpair()
with a,b:
    a.sendall(b"fixture")
    assert b.recv(7)==b"fixture"
print("PDF_SEPARATED_UID_DAC_MOUNTS_NETWORK_OK",flush=True)
entry=root/"test/fixtures/pdf-separated-worker.ts"
assert entry.is_file() and entry.stat().st_uid==0 and not entry.stat().st_mode&0o022
fixture=b"%PDF-1.7\nSynthetic owner fixture\n%%EOF\n"
digest=hashlib.sha256(fixture).hexdigest()
request={"download_url":"https://fixture.example.test/a?sig=synthetic","host":"fixture.example.test","expectedSha256":digest,"expiresAt":int(time.time()*1000)+60000,"mime":"application/pdf"}
loader="import {pathToFileURL} from 'node:url';await import(pathToFileURL(process.argv[1]).href);"
def run(payload):
    p=subprocess.run(["node","--input-type=module","-e",loader,str(entry)],input=json.dumps(payload).encode(),stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=10,cwd=root)
    if len(p.stdout)>4096:raise SystemExit("WORKER_OUTPUT_LIMIT")
    return p.returncode,p.stdout
code,out=run(request)
if code!=0:
    raise SystemExit("SEPARATED_WORKER_POSITIVE_FAILED")
expected={"syntheticIntegrityVerified":True,"size":len(fixture),"sha256":digest,"mime":"application/pdf",**{k:False for k in ("destinationApproved","provenanceVerified","bytesRetrieved","attachmentStored","approvalCreated","sent")}}
assert json.loads(out)==expected
for bad in ({**request,"expectedSha256":"a"*64},{**request,"master":"synthetic"},{**request,"host":"example.com","download_url":"https://example.com/a"}):
    code,out=run(bad)
    assert code==1 and json.loads(out)=={"error":"PDF separated laboratory worker rejected."}
print("PDF_SEPARATED_WORKER_DIGEST_AND_DENIALS_OK",flush=True)
