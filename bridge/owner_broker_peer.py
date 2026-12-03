# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Linux socket-activation peer gate; no caller-selected command or path."""
import os
import pwd
import shutil
import socket
import stat
import struct
import sys
from pathlib import Path

PORTAL_USER = "mail-owner-review"
INSTALL = "/opt/mail-manager"
ENTRY = "/opt/mail-manager/ops/owner-review-broker.ts"
TRUSTED_PATH = "/usr/local/bin:/usr/bin:/bin"

def verify_peer(sock, expected_uid):
    if sock.family != socket.AF_UNIX or type(expected_uid) is not int or expected_uid <= 0:
        raise ValueError("Invalid private peer configuration")
    _, uid, _ = struct.unpack("3i", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i")))
    if uid != expected_uid:
        raise ValueError("Unauthorized local peer")

def trusted_path(path):
    resolved = Path(path).resolve(strict=True)
    for p in (resolved, *resolved.parents):
        s = p.stat()
        if s.st_uid != 0 or s.st_mode & 0o022:
            raise ValueError("Untrusted runtime path")
    if not stat.S_ISREG(resolved.stat().st_mode):
        raise ValueError("Runtime must be a regular file")
    return str(resolved)

def main():
    if os.geteuid() != 0 or len(sys.argv) != 1:
        raise ValueError("Socket-activated root broker only")
    # systemd StandardInput=socket attaches the accepted Unix connection to fd0.
    with socket.fromfd(0, socket.AF_UNIX, socket.SOCK_STREAM) as peer:
        verify_peer(peer, pwd.getpwnam(PORTAL_USER).pw_uid)
    node = shutil.which("node", path=TRUSTED_PATH)
    if not node:
        raise ValueError("Trusted Node runtime unavailable")
    node = trusted_path(node)
    trusted_path(ENTRY)
    os.chdir(INSTALL)
    os.umask(0o077)
    # No inherited service secrets, NODE_OPTIONS or request-selected executable.
    os.execve(node, [node, ENTRY], {"PATH": TRUSTED_PATH, "LANG": "C.UTF-8"})

if __name__ == "__main__":
    try:
        main()
    except Exception:
        raise SystemExit("Private broker peer rejected; no approval confirmed.") from None
