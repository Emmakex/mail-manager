# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Inspect the installed guard in its real mount boundary; never invoke publisher."""
import importlib.util,os,pwd,socket,struct
PATH="/opt/mail-manager-owner/current/ops/owner-approval-production-guard.py"
spec=importlib.util.spec_from_file_location("installed_guard",PATH)
guard=importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)
if os.environ.get("MAIL_OWNER_BROKER_ENABLED")!="0":
    raise SystemExit("DISABLED_GATE_REQUIRED")
with socket.socket(fileno=os.dup(0)) as conn:
    _,uid,_=struct.unpack("3i",conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
    if uid!=pwd.getpwnam("mail-manager-owner").pw_uid:
        raise SystemExit("PROBE_PEER_DENIED")
    try:
        guard.require_boundary()
    except ValueError as exc:
        # The exact installed guard checks every mount before the gate.
        if str(exc)!="broker disabled":
            raise SystemExit("PRODUCTION_BOUNDARY_PROBE_FAILED") from None
    else:
        raise SystemExit("DISABLED_GATE_NOT_ENFORCED")
    for path in ("/etc/mail-manager-oauth","/etc/mail-crm","/etc/mail-manager-owner"):
        try:
            if os.listdir(path):raise SystemExit("CREDENTIAL_MASK_NOT_EMPTY")
        except PermissionError:
            pass
    print("PRODUCTION_MOUNT_BOUNDARY_AND_DISABLED_GATE_OK",flush=True)
    conn.sendall(b"BOUNDARY_OK\n")
