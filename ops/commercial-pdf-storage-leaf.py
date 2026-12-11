# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Single, unprivileged socket-activated leaf. No request is read until
the existing root operator certifies this exact invocation's cgroup.
No privileged helper, capabilities, or new public entry point.
"""
import hashlib
import importlib.util
import json
import os
import re
import signal
import socket
import stat
import sys
import time
from pathlib import Path

ROOT = Path("/opt/mail-manager-pdf-storage/current")
GATE = "/run/mail-pdf-storage/worker-gate.json"
CREDS = "/run/credentials/mail-commercial-pdf-storage@job.service"


def validate_gate(raw, pid, invocation, permit_bytes, now):
    if type(raw) is not dict or set(raw) != {"pid", "invocation", "reviewId", "expiresAt", "permitSha256"}:
        raise ValueError("gate")
    permit = json.loads(permit_bytes)
    if (type(raw["pid"]) is not int or raw["pid"] != pid or
            not re.fullmatch(r"[a-f0-9]{32}", invocation) or raw["invocation"] != invocation or
            not re.fullmatch(r"[a-f0-9]{64}", raw["reviewId"]) or raw["reviewId"] != permit["binding"]["reviewId"] or
            type(raw["expiresAt"]) is not int or raw["expiresAt"] != permit["expiresAt"] or
            not now < raw["expiresAt"] <= now + 900000 or
            raw["permitSha256"] != hashlib.sha256(permit_bytes).hexdigest()):
        raise ValueError("gate")
    return raw["expiresAt"]


def read_gate():
    fd = os.open(GATE, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        s = os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid != 0 or s.st_gid != os.getgid() or stat.S_IMODE(s.st_mode) != 0o640 or s.st_nlink != 1 or not 0 < s.st_size <= 4096:
            raise ValueError("gate file")
        with os.fdopen(os.dup(fd), "rb") as file:
            data = file.read(4097)
        after = os.fstat(fd)
        if len(data) != s.st_size or after.st_mtime_ns != s.st_mtime_ns or after.st_ctime_ns != s.st_ctime_ns or after.st_nlink != 1:
            raise ValueError("gate changed")
        return json.loads(data)
    finally:
        os.close(fd)


def main():
    if Path(__file__).resolve().parent != ROOT / "ops" or len(sys.argv) != 2:
        raise ValueError("fixed runtime")
    uid = int(sys.argv[1])
    pid = os.getpid()
    invocation = os.environ.get("INVOCATION_ID", "")
    if (uid <= 0 or os.getuid() in (0, uid) or not re.fullmatch(r"[a-f0-9]{32}", invocation) or
            os.environ.get("MAIL_COMMERCIAL_STORAGE_ENABLED") != "1" or os.environ.get("CREDENTIALS_DIRECTORY") != CREDS or
            os.environ.get("LISTEN_PID") != str(pid) or os.environ.get("LISTEN_FDS") != "1"):
        raise ValueError("disabled")
    with socket.socket(fileno=3) as listener:
        if listener.family != socket.AF_UNIX or listener.getsockname() != "/run/mail-pdf-storage/worker.sock" or not listener.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN):
            raise ValueError("listener")
        # No accept, request read, network or worker before root attestation.
        deadline = time.monotonic() + 30
        while True:
            try:
                gate = read_gate()
                break
            except FileNotFoundError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.05)
        with open(CREDS + "/permit.json", "rb") as file:
            permit = file.read(4097)
        if not 0 < len(permit) <= 4096:
            raise ValueError("permit")
        expires = validate_gate(gate, pid, invocation, permit, int(time.time() * 1000))
        listener.settimeout(max(0.001, (expires - int(time.time() * 1000)) / 1000))
        conn, _ = listener.accept()
        listener.close()
        with conn:
            # One connection, no retry and no inherited authorization on restart.
            if read_gate() != gate:
                raise ValueError("revoked")
            validate_gate(gate, pid, invocation, permit, int(time.time() * 1000))
            conn.setblocking(True)
            def load(name, filename):
                spec = importlib.util.spec_from_file_location(name, ROOT / "ops" / filename)
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
                return module
            broker = load("broker", "commercial-pdf-storage-broker.py")
            lock = load("lock", "commercial-pdf-storage-lock.py")
            signal.alarm(16)
            try:
                with lock.storage_lock("/var/lib/mail-manager-pdf-storage"):
                    broker.handle(conn, uid, ["/usr/bin/node", str(ROOT / "ops/commercial-pdf-storage-worker.ts")], ROOT,
                                  {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "CREDENTIALS_DIRECTORY": CREDS, "MAIL_COMMERCIAL_STORAGE_ENABLED": "1"})
            finally:
                signal.alarm(0)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("COMMERCIAL_PDF_STORAGE_LEAF_REJECTED")
