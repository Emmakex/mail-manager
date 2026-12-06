# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Test-only OS isolation assertions and actual broker/worker execution."""
import errno,os,socket,subprocess,sys,tempfile
from pathlib import Path
root=Path(__file__).resolve().parents[1]
if os.getuid()==0 or not str(root).startswith("/run/mail-pdf-epoch-ci."):
    raise SystemExit("UNPRIVILEGED_CI_SANDBOX_REQUIRED")
status=dict(line.split(":",1) for line in Path("/proc/self/status").read_text().splitlines() if ":" in line)
if status.get("NoNewPrivs","").strip()!="1" or int(status.get("CapEff","1").strip(),16)!=0:
    raise SystemExit("PRIVILEGE_BOUNDARY_FAILED")
for path in (root,Path("/usr")):
    if not os.statvfs(path).f_flag & os.ST_RDONLY:
        raise SystemExit("READONLY_MOUNT_REQUIRED")
for family in (socket.AF_INET,socket.AF_INET6):
    for kind in (socket.SOCK_STREAM,socket.SOCK_DGRAM):
        try:
            with socket.socket(family,kind):
                raise SystemExit("IP_SOCKET_UNEXPECTEDLY_AVAILABLE")
        except OSError as e:
            if e.errno not in (errno.EAFNOSUPPORT,errno.EPERM,errno.EACCES):
                raise SystemExit("IP_SOCKET_DENIAL_UNCONFIRMED") from None
a,b=socket.socketpair()
with a,b:
    a.sendall(b"fixture");assert b.recv(7)==b"fixture"
with tempfile.TemporaryDirectory() as d:
    p=Path(d)/"fixture";p.write_bytes(b"synthetic");assert p.read_bytes()==b"synthetic"
print("PDF_EPOCH_CI_PRIVILEGE_MOUNTS_IP_DENIAL_OK",flush=True)
# Public, empty-input startup control: no reference, key, nonce or document is passed.
empty=subprocess.run(["node",str(root/"test/fixtures/pdf-epoch-worker.ts")],input=b"",stdout=subprocess.PIPE,stderr=subprocess.PIPE,cwd=root,timeout=10)
if empty.returncode!=1 or empty.stdout!=b'{"error":"PDF synthetic worker rejected."}':
    print("PDF_EPOCH_EMPTY_STARTUP_FAILED",flush=True)
    # Empty-input diagnostic only; bounded runtime stderr, no secret-bearing request.
    print(repr(empty.stderr[:2000]),flush=True)
    raise SystemExit("EMPTY_WORKER_STARTUP_CONTROL_FAILED")
print("PDF_EPOCH_EMPTY_STARTUP_CONTROL_OK",flush=True)
subprocess.run([sys.executable,"-I","-B",str(root/"ops/test_pdf_epoch_synthetic_broker.py"),"-v"],cwd=root,check=True,timeout=40)
subprocess.run(["node","--test",str(root/"test/pdf-epoch-worker.test.ts")],cwd=root,check=True,timeout=40)
print("PDF_EPOCH_CI_SYNTHETIC_WORKER_OK",flush=True)
