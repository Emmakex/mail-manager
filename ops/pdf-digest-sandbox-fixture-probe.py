# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Temporary no-egress sandbox probe; never calls the live PDF downloader."""
import errno,importlib.util,json,os,pwd,socket,stat,subprocess,sys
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
# Synthetic loopback listener only. The host harness requires positive
# TCP/UDP controls on both sides and no sandbox packet at the listener.
port=int(os.environ["MAIL_PDF_LAB_TEST_PORT"])
if not 1024<=port<=65535:
    raise SystemExit("INVALID_LAB_TEST_PORT")
target=("127.0.0.1",port)
with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as s:
    s.settimeout(2)
    try:s.connect(target)
    except TimeoutError:
        print("PDF_LAB_TCP_TIMEOUT_REQUIRES_HOST_CONTROLS",flush=True)
    except OSError as e:
        if e.errno not in (errno.EPERM,errno.EACCES):
            raise SystemExit(f"EGRESS_DENIAL_UNCONFIRMED errno={e.errno}") from None
        print(f"PDF_LAB_TCP_DENIED errno={e.errno}",flush=True)
    else:raise SystemExit("EGRESS_POLICY_NOT_ENFORCED")
with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as s:
    s.settimeout(2)
    try:s.sendto(b"pdf-lab-sandbox",target)
    except OSError as e:
        if e.errno not in (errno.EPERM,errno.EACCES):
            raise SystemExit(f"UDP_PROBE_UNCONFIRMED errno={e.errno}") from None
        print(f"PDF_LAB_UDP_DENIED errno={e.errno}",flush=True)
    else:
        print("PDF_LAB_UDP_ATTEMPT_REQUIRES_HOST_CONTROLS",flush=True)
print("PDF_LAB_MOUNTS_CREDENTIAL_AND_IP_PROBE_OK",flush=True)
def offline_fixture(raw):
    # The real downloader must remain disabled even for the fixture.
    try:broker.run_live(raw)
    except ValueError as exc:
        if str(exc)!="disabled":raise
        print("PDF_LAB_DISABLED_GATE_OK",flush=True)
    else:raise SystemExit("UNEXPECTED_DOWNLOAD")
    if raw!=b'{"download_url":"https://files.example.invalid/fixture?sig=synthetic","mime_type":"application/pdf"}':
        raise ValueError("fixture mismatch")
    result=subprocess.run(["/usr/bin/node",str(root/"ops/pdf-digest-lab.ts")],input=raw,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=5,check=True,cwd=root,env={"PATH":"/usr/bin:/bin","LANG":"C.UTF-8"})
    if not 0<len(result.stdout)<=4096:raise ValueError("fixture response")
    print("PDF_LAB_OFFLINE_COLLECTOR_OK",flush=True)
    return json.loads(result.stdout)
with socket.socket(fileno=os.dup(0)) as conn:
    broker.handle(conn,pwd.getpwnam("mail-manager-oauth").pw_uid,offline_fixture)
