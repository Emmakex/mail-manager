# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""CI-only socket-activated separated synthetic worker. No live adapter."""
import importlib.util, json, os, signal, socket, stat, subprocess, sys
from pathlib import Path
root=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("synthetic_broker",root/"ops/pdf-epoch-synthetic-broker.py")
broker=importlib.util.module_from_spec(spec);spec.loader.exec_module(broker)
if not str(root).startswith("/run/mail-pdf-channel-ci.") or len(sys.argv)!=2:
    raise SystemExit("CI_CHANNEL_ONLY")
uid=int(sys.argv[1])
if uid<=0 or os.getuid() in (0,uid) or not stat.S_ISSOCK(os.fstat(0).st_mode):
    raise SystemExit("DISTINCT_SOCKET_IDENTITY_REQUIRED")
loader="import {pathToFileURL} from 'node:url';await import(pathToFileURL(process.argv[1]).href);"
def run(raw):
    p=subprocess.run(["node","--input-type=module","-e",loader,str(root/"test/fixtures/pdf-separated-worker.ts")],
        input=raw,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=12,check=True,cwd=root)
    if not 0<len(p.stdout)<=4096:raise ValueError("receipt")
    return json.loads(p.stdout)
signal.alarm(16)
try:
    with socket.socket(fileno=os.dup(0)) as conn:broker.handle_synthetic(conn,uid,run)
finally:signal.alarm(0)
