# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Temporary no-egress sandbox probe; never calls the live PDF downloader."""
import errno,importlib.util,os,pwd,socket,stat,sys
from pathlib import Path
if os.getuid()==0 or len(sys.argv)!=1:
    raise SystemExit("UNPRIVILEGED_PROBE_REQUIRED")
root=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("broker",root/"pdf-digest-broker.py")
broker=importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)
if os.environ.get("MAIL_PDF_DIGEST_ENABLED")!="0":
    raise SystemExit("DISABLED_GATE_REQUIRED")
for path in ("/etc/mail-manager","/etc/mail-manager-oauth","/etc/mail-manager-owner","/etc/mail-crm","/var/lib/mail-manager","/var/lib/mail-manager-owner","/opt/mail-manager-owner","/opt/mail-manager-oauth","/opt/mail-manager","/opt/mail-crm"):
    try:
        if os.listdir(path):raise SystemExit("PRODUCTION_PATH_VISIBLE")
    except PermissionError:
        pass
usr_flags=os.statvfs("/usr").f_flag
lab_flags=os.statvfs(root).f_flag
usr_readonly=bool(usr_flags & os.ST_RDONLY)
lab_readonly=bool(lab_flags & os.ST_RDONLY)
print(f"PDF_LAB_USR_READONLY={int(usr_readonly)} FLAGS={usr_flags:#x}",flush=True)
print(f"PDF_LAB_ROOT_READONLY={int(lab_readonly)} FLAGS={lab_flags:#x}",flush=True)
if not usr_readonly or not lab_readonly:
    raise SystemExit("READONLY_SYSTEM_REQUIRED")
credential=os.environ.get("CREDENTIALS_DIRECTORY","")
if not credential.startswith("/run/credentials/mail-pdf-digest-lab@") or not credential.endswith(".service"):
    raise SystemExit("LAB_CREDENTIAL_DIRECTORY_REQUIRED")
p=Path(credential)/"permit.json"
s=p.stat()
if not stat.S_ISREG(s.st_mode) or s.st_mode&0o022 or p.read_bytes()!=b'{"host":"files.example.invalid","expiresAt":0}':
    raise SystemExit("INVALID_SYNTHETIC_CREDENTIAL")
# Known active local owner web endpoint. Do not send any request or bytes.
with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as s:
    s.settimeout(2)
    try:s.connect(("127.0.0.1",18084))
    except OSError as e:
        if e.errno not in (errno.EPERM,errno.EACCES):raise SystemExit("EGRESS_DENIAL_UNCONFIRMED") from None
    else:raise SystemExit("EGRESS_POLICY_NOT_ENFORCED")
print("PDF_LAB_MOUNTS_CREDENTIAL_AND_IP_DENIAL_OK",flush=True)
def disabled(raw):
    try:broker.run_live(raw)
    except ValueError as exc:
        if str(exc)!="disabled":raise
        print("PDF_LAB_DISABLED_GATE_OK",flush=True)
        raise
    raise SystemExit("UNEXPECTED_DOWNLOAD")
with socket.socket(fileno=os.dup(0)) as conn:
    broker.handle(conn,pwd.getpwnam("mail-manager-oauth").pw_uid,disabled)
