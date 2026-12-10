# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Render permanent deployment candidates only; never install or start units."""
import re
import sys
from pathlib import Path

def replace_once(text,old,new):
    if text.count(old)!=1:raise ValueError("template mismatch")
    return text.replace(old,new)

def render(ops,out,gateway_uid):
    if not re.fullmatch(r"[1-9][0-9]{0,9}",gateway_uid) or int(gateway_uid)>=4294967295:raise ValueError("gateway identity")
    out.mkdir(mode=0o700,parents=False,exist_ok=False)
    units=out/"units";units.mkdir(mode=0o700)
    def write(path,text):
        with path.open("x",encoding="utf-8") as f:f.write(text)
    def template(name):return (ops/(name+".example")).read_text(encoding="utf-8")
    def unit(name,changes=()):
        text=template(name)
        for old,new in changes:text=replace_once(text,old,new)
        write(units/name,text)
    for name in ("mail-commercial-pdf-intake.socket","mail-commercial-pdf-draft.socket",
                 "mail-commercial-pdf-provision.socket","mail-commercial-pdf-provision-recover.timer",
                 "mail-commercial-pdf-cleanup.timer"):
        unit(name)
    unit("mail-commercial-pdf-intake@.service",[
        ("commercial-pdf-intake-peer.py @GATEWAY_UID@\n","commercial-pdf-intake-peer.py "+gateway_uid+"\n"),
        ("MAIL_COMMERCIAL_INTAKE_ENABLED=0","MAIL_COMMERCIAL_INTAKE_ENABLED=1")])
    unit("mail-commercial-pdf-draft.service",[
        ("Environment=MAIL_COMMERCIAL_DRAFT_READ_ENABLED=0","Environment=MAIL_COMMERCIAL_DRAFT_READ_ENABLED=1\nEnvironment=MAIL_COMMERCIAL_DRAFT_DYNAMIC=1"),
        ("LoadCredential=draft.json:/run/mail-pdf-storage/draft.json\n","")])
    for name in ("mail-commercial-pdf-provision@.service","mail-commercial-pdf-provision-recover.service"):
        unit(name,[("Environment=MAIL_COMMERCIAL_PERMANENT_BROKER_ENABLED=0",
                    "Environment=MAIL_COMMERCIAL_PERMANENT_BROKER_ENABLED=1\nEnvironment=MAIL_COMMERCIAL_DYNAMIC_POLICY=1")])
    unit("mail-commercial-pdf-cleanup.service",[("MAIL_COMMERCIAL_CLEANUP_ENABLED=0","MAIL_COMMERCIAL_CLEANUP_ENABLED=1")])
    write(out/"gateway.conf",'''[Unit]
Requires=mail-commercial-pdf-intake.socket
After=mail-commercial-pdf-intake.socket
[Service]
WorkingDirectory=/opt/mail-manager-pdf-storage/current
ExecStart=
ExecStart=/usr/bin/node /opt/mail-manager-pdf-storage/current/src/oauth-gateway.ts /etc/mail-manager-oauth/private /etc/mail-manager-oauth/issuer-ca.crt
Environment=MAIL_OAUTH_COMMERCIAL_CAPTURE=1
Environment=MAIL_OAUTH_PDF_REFERENCE=1
InaccessiblePaths=/run/mail-pdf-storage/owner /var/lib/mail-manager-pdf-storage /var/lib/mail-manager-pdf-attachments /var/lib/mail-manager-pdf-provisioner
''')
    write(out/"owner.conf.in",'''[Unit]
Requires=mail-commercial-pdf-provision.socket mail-commercial-pdf-draft.socket
After=mail-commercial-pdf-provision.socket mail-commercial-pdf-draft.socket
[Service]
WorkingDirectory=/opt/mail-manager-pdf-storage/current
ExecStart=
ExecStart=/usr/bin/node /opt/mail-manager-pdf-storage/current/src/owner-review-worker.ts
Environment=MAIL_OWNER_COMMERCIAL_PDF=1
Environment=MAIL_OWNER_COMMERCIAL_SYNTHETIC=0
Environment=MAIL_OWNER_COMMERCIAL_CAPTURE=1
Environment=MAIL_OWNER_COMMERCIAL_CAPTURE_BIND=1
Environment=MAIL_OWNER_COMMERCIAL_PERMANENT=1
Environment=MAIL_OWNER_COMMERCIAL_REUSABLE=1
Environment=MAIL_OWNER_COMMERCIAL_STORAGE_UID=@STORAGE_UID@
LoadCredential=storage-worker.key:/var/lib/mail-manager-pdf-provisioner/worker.key
LoadCredential=destination.key:/var/lib/mail-manager-pdf-provisioner/destination.key
ReadWritePaths=/run/mail-pdf-storage/owner
InaccessiblePaths=/var/lib/mail-manager-pdf-storage /var/lib/mail-manager-pdf-attachments /var/lib/mail-manager-pdf-provisioner
''')
    write(out/"mail-commercial-pdf.conf",'''# Volatile runtime only; no signed URLs or persistent keys.
d /run/mail-pdf-storage 0755 root root -
d /run/mail-pdf-storage/jobs 0755 root root -
d /run/mail-pdf-storage/jobs/claims 0700 root root -
d /run/mail-pdf-storage/owner 0700 mail-manager-owner mail-manager-owner -
''')
    write(out/"INSTALLATION-REQUIRED.txt","Candidates only. Do not copy or start manually. Storage identity, persistent keys, SQLite journal, owner UID substitution, exact host allowlist, rollback and health checks must be provisioned by reviewed activation.\n")

if __name__=="__main__":
    if len(sys.argv)!=4:raise SystemExit("USAGE: render OPS OUTPUT GATEWAY_UID")
    render(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3])
    print("PERMANENT_UNIT_CANDIDATES_RENDERED")
