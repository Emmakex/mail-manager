# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""CI-only socket-activated separated synthetic worker. No live adapter."""
import importlib.util, json, os, signal, socket, stat, struct, sys, re
from pathlib import Path
root=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("synthetic_broker",root/"ops/pdf-epoch-synthetic-broker.py")
broker=importlib.util.module_from_spec(spec);spec.loader.exec_module(broker)
spec2=importlib.util.spec_from_file_location("cancel_channel",root/"ops/pdf-channel-cancel-lab.py")
channel=importlib.util.module_from_spec(spec2);spec2.loader.exec_module(channel)
if not str(root).startswith(("/run/mail-pdf-channel-ci.","/run/mail-pdf-channel-ovh.")) or len(sys.argv)!=2:
    raise SystemExit("CI_CHANNEL_ONLY")
uid=int(sys.argv[1])
if uid<=0 or os.getuid() in (0,uid) or not stat.S_ISSOCK(os.fstat(0).st_mode):
    raise SystemExit("DISTINCT_SOCKET_IDENTITY_REQUIRED")
if str(root).startswith("/run/mail-pdf-channel-ovh."):
    import errno
    status=dict(line.split(":",1) for line in Path("/proc/self/status").read_text().splitlines() if ":" in line)
    if status.get("NoNewPrivs","").strip()!="1" or int(status.get("CapEff","1").strip(),16)!=0:
        raise SystemExit("PRIVILEGE_BOUNDARY_FAILED")
    if not os.statvfs(root).f_flag & os.ST_RDONLY or not os.statvfs("/usr").f_flag & os.ST_RDONLY:
        raise SystemExit("READONLY_MOUNT_REQUIRED")
    try:
        (root/"issuer/private").read_bytes()
        raise SystemExit("ISSUER_READ_UNEXPECTEDLY_ALLOWED")
    except PermissionError:pass
    try:
        fd=os.open(root/"issuer/private",os.O_WRONLY)
        os.close(fd)
        raise SystemExit("ISSUER_WRITE_UNEXPECTEDLY_ALLOWED")
    except OSError as e:
        if e.errno not in (errno.EACCES,errno.EPERM,errno.EROFS):raise
    for family in (socket.AF_INET,socket.AF_INET6):
        for kind in (socket.SOCK_STREAM,socket.SOCK_DGRAM):
            try:
                with socket.socket(family,kind):raise SystemExit("IP_SOCKET_UNEXPECTEDLY_AVAILABLE")
            except OSError as e:
                if e.errno not in (errno.EAFNOSUPPORT,errno.EPERM,errno.EACCES):raise
    print("PDF_OVH_WORKER_UID_DAC_MOUNTS_NETWORK_OK",flush=True)
loader="import {pathToFileURL} from 'node:url';await import(pathToFileURL(process.argv[1]).href);"
def handle(conn):
    conn.settimeout(3)
    try:
        if conn.family!=socket.AF_UNIX:raise ValueError("peer")
        _,actual,_=struct.unpack("3i",conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        if actual!=uid:raise ValueError("peer")
        raw=channel.read_request(conn)
        result=json.loads(channel.run_child(conn,raw,["node","--input-type=module","-e",loader,str(root/"test/fixtures/pdf-separated-worker.ts")],root))
        if (type(result) is not dict or set(result)!=set(broker._FALSE)|{"syntheticIntegrityVerified","size","sha256","mime"}
            or result["syntheticIntegrityVerified"] is not True
            or type(result["size"]) is not int or not 5<=result["size"]<=5*1024*1024
            or not isinstance(result["sha256"],str) or not re.fullmatch(r"[a-f0-9]{64}",result["sha256"])
            or result["mime"]!="application/pdf" or any(result[k] is not False for k in broker._FALSE)):
            raise ValueError("receipt")
        broker._broker.send(conn,{"ok":True,"result":result})
    except Exception:
        try:broker._broker.send(conn,{"ok":False,"error":"PDF synthetic broker rejected."})
        except Exception:pass
signal.alarm(16)
try:
    with socket.socket(fileno=os.dup(0)) as conn:handle(conn)
finally:signal.alarm(0)
