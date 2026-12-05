# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Offline cross-language socket fixture. No live CRM or network credentials."""
import os
import socket
import sys
from contextlib import contextmanager
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"bridge"))
from crm_prepare_broker import handle
from crm_execution_lock import execution_lock
from crm_prepare_request import prepare_reference
from test_crm_outbox import fixture,IDENT,BRAND,UID
from crm_outbox import snapshot
from crm_status import HEADERS
import json

if len(sys.argv)!=3:raise SystemExit(1)
root=Path(sys.argv[1])
path=str(root/"socket")
lockpath=str(root/"queue.lock")
mode=sys.argv[2]
if mode=="hold":
    with execution_lock(lockpath):
        print("LOCKED",flush=True)
        sys.stdin.read(1)
    raise SystemExit(0)
if mode not in ("serve","gateway"):raise SystemExit(1)
outreach,leads=fixture()
args,digest=snapshot(outreach,leads,BRAND,IDENT)
job=["MM-20261205-0099","mail_prepare_draft",BRAND,"Pendiente",json.dumps({"outreach":IDENT,"snapshot":digest}),""]
other=["MM-20261205-0098","mail_list_groups","todas","Pendiente","",""]
rows=[HEADERS,other,job]
count=0
def read(cells):
    if cells=="A1:F200":return [r.copy() for r in rows]
    return [rows[int(cells.split(":")[0][1:])-1].copy()]
def write(cells,values):
    rows[int(cells.split(":")[0][1:])-1][3:]=values
def reserve(value):
    global count
    assert value==args
    count+=1
    assert count==1
    return {"id":UID,"digest":"a"*64,"brand":BRAND,"leadId":"LEAD-0099","status":"prepared"}
def prepare(value):
    return prepare_reference(value,read,write,lambda:(outreach,leads),reserve,
        lambda _:{"blocked":False,"reserved":False},
        lambda ident:{"id":ident,"brand":BRAND,"leadId":"LEAD-0099","status":"prepared","messageId":None,"deliveryConfirmed":False})
with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as server:
    server.bind(path)
    server.listen(1)
    server.settimeout(30)
    print(json.dumps({"snapshot":digest}),flush=True)
    for i in range(3 if mode=="serve" else 2):
        conn,_=server.accept()
        with conn:handle(conn,prepare,os.getuid(),lock=lambda:execution_lock(lockpath))
assert count==1 and other[3]=="Pendiente"
print("CRM_CROSS_LANGUAGE_OK",flush=True)
