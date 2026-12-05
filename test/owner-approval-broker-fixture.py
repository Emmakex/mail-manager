# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Test-only broker using the production peer/framing handler and real Node publisher core."""
import importlib.util
import json
import os
import pathlib
import socket
import subprocess
import sys
import signal
root=pathlib.Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("broker",root/"ops"/"owner-approval-broker.py")
broker=importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)
folder=pathlib.Path(sys.argv[1]).resolve()
if not folder.name.startswith("mail-owner-cross-") or os.getuid()==0:
    raise SystemExit("test fixture requires non-root disposable directory")
mode=sys.argv[2]
if mode not in ("allow","deny"):raise SystemExit("invalid test mode")
def publish(raw):
    result=subprocess.run([sys.argv[3],str(root/"test"/"owner-approval-publisher-fixture.ts"),str(folder)],input=raw,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=8,check=True)
    return json.loads(result.stdout)
signal.alarm(20)
with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as listener:
    listener.bind(str(folder/"broker.sock"))
    listener.listen(1)
    print("READY",flush=True)
    with listener.accept()[0] as conn:
        broker.handle(conn,os.getuid() if mode=="allow" else os.getuid()+1,publish)
