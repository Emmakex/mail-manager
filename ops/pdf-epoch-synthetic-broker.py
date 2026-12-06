# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Offline socket adapter for synthetic epoch worker. No live service entry point."""
import json, socket, struct, re, importlib.util
from pathlib import Path
_spec=importlib.util.spec_from_file_location("pdf_broker",Path(__file__).with_name("pdf-digest-broker.py"))
_broker=importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_broker)
_FALSE=("destinationApproved","provenanceVerified","bytesRetrieved","attachmentStored","approvalCreated","sent")
def handle_synthetic(conn,uid,run):
    conn.settimeout(3)
    try:
        if conn.family!=socket.AF_UNIX or type(uid) is not int or uid<=0:
            raise ValueError("peer")
        _,actual,_=struct.unpack("3i",conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        if actual!=uid:raise ValueError("peer")
        raw=_broker.frame(conn)
        result=run(raw)
        if (type(result) is not dict or set(result)!=set(_FALSE)|{"syntheticIntegrityVerified","size","sha256","mime"}
            or result["syntheticIntegrityVerified"] is not True
            or type(result["size"]) is not int or not 5<=result["size"]<=5*1024*1024
            or not isinstance(result["sha256"],str) or not re.fullmatch(r"[a-f0-9]{64}",result["sha256"])
            or result["mime"]!="application/pdf" or any(result[k] is not False for k in _FALSE)):
            raise ValueError("result")
        _broker.send(conn,{"ok":True,"result":result})
    except Exception:
        try:_broker.send(conn,{"ok":False,"error":"PDF synthetic broker rejected."})
        except Exception:pass
