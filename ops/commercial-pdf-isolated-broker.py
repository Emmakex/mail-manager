# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Synthetic socket activation, reusing actual commercial broker and lock."""
import importlib.util,os,re,signal,socket,stat,sys
from pathlib import Path
root=Path(__file__).resolve().parents[1]
if not re.fullmatch(r"/run/mail-commercial-ci\.[a-zA-Z0-9]+",str(root)) or len(sys.argv)!=3:raise SystemExit("fixture only")
uid=int(sys.argv[1]);node=sys.argv[2]
if uid<=0 or os.getuid() in (0,uid) or not stat.S_ISSOCK(os.fstat(0).st_mode):raise SystemExit("distinct identity required")
if not os.statvfs(root).f_flag & os.ST_RDONLY:raise SystemExit("read-only runtime required")
try:
    with socket.socket(socket.AF_INET,socket.SOCK_STREAM):raise SystemExit("IP socket available")
except OSError:pass
def module(name,file):
    spec=importlib.util.spec_from_file_location(name,root/"ops"/file)
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
broker=module("broker","commercial-pdf-storage-broker.py")
lock=module("lock","commercial-pdf-storage-lock.py")
signal.alarm(16)
try:
    with lock.storage_lock(root/"private"):
        with socket.socket(fileno=os.dup(0)) as conn:
            broker.handle(conn,uid,[node,str(root/"test/fixtures/commercial-pdf-isolated-worker.ts"),str(root),"worker"],root)
finally:signal.alarm(0)
