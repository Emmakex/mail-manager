# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Offline cross-language fixture. Never invokes the live downloader."""
import importlib.util,json,os,socket,subprocess,sys
from pathlib import Path
ROOT=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("broker",ROOT/"pdf-digest-broker.py")
broker=importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)
if os.getuid()==0 or len(sys.argv)!=3 or sys.argv[2] not in ("allow","deny"):
    raise SystemExit("NONROOT_LAB_REQUIRED")
def fixture(raw):
    result=subprocess.run(["node",str(ROOT/"pdf-digest-lab.ts")],input=raw,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=5,check=True)
    if not 0<len(result.stdout)<=4096:raise ValueError("fixture response")
    return json.loads(result.stdout)
with socket.socket(socket.AF_UNIX) as server:
    server.settimeout(8)
    server.bind(sys.argv[1])
    server.listen(1)
    print("READY",flush=True)
    conn,_=server.accept()
    with conn:
        broker.handle(conn,os.getuid() if sys.argv[2]=="allow" else os.getuid()+1,fixture)
