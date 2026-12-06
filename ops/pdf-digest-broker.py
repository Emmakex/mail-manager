# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Private digest-only socket broker. No URL/ID/bytes in logs or response."""
import os,pwd,socket,struct,subprocess,json,signal,stat,re
LIMIT=16384
ROOT="/opt/mail-pdf-digest/current"
def frame(conn):
    def exact(n):
        data=bytearray()
        while len(data)<n:
            part=conn.recv(n-len(data))
            if not part:raise ValueError("incomplete")
            data.extend(part)
        return bytes(data)
    n=struct.unpack("!I",exact(4))[0]
    if not 0<n<=LIMIT:raise ValueError("limit")
    data=exact(n)
    if conn.recv(1)!=b"":raise ValueError("trailing")
    return data
def send(conn,value):
    raw=json.dumps(value,separators=(",",":"),ensure_ascii=True).encode("ascii")
    conn.sendall(struct.pack("!I",len(raw))+raw)
def handle(conn,uid,run):
    conn.settimeout(3)
    try:
        if conn.family!=socket.AF_UNIX or uid==0:raise ValueError("peer")
        _,actual,_=struct.unpack("3i",conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        if actual!=uid:raise ValueError("peer")
        result=run(frame(conn))
        if set(result)!={"size","sha256","mime","bytesRetrieved","attachmentStored","approvalCreated","sent"} or type(result["size"]) is not int or not 5<=result["size"]<=5*1024*1024 or not isinstance(result["sha256"],str) or not re.fullmatch(r"[a-f0-9]{64}",result["sha256"]) or result["mime"]!="application/pdf" or result["bytesRetrieved"] is not True or any(result[k] is not False for k in ("attachmentStored","approvalCreated","sent")):
            raise ValueError("response")
        send(conn,{"ok":True,"result":result})
    except Exception:
        try:send(conn,{"ok":False,"error":"PDF digest unavailable"})
        except Exception:pass
def run_live(data):
    if os.environ.get("MAIL_PDF_DIGEST_ENABLED")!="1":raise ValueError("disabled")
    credential=os.environ.get("CREDENTIALS_DIRECTORY","")
    if not re.fullmatch(r"/run/credentials/mail-pdf-digest@[^/]+\.service",credential):raise ValueError("credential")
    result=subprocess.run(["/usr/bin/node",ROOT+"/ops/pdf-digest-worker.ts"],input=data,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=14,check=True,cwd=ROOT,env={"PATH":"/usr/bin:/bin","LANG":"C.UTF-8","CREDENTIALS_DIRECTORY":credential})
    if not 0<len(result.stdout)<=4096:raise ValueError("response")
    return json.loads(result.stdout)
def main():
    if os.getuid()!=pwd.getpwnam("mail-pdf-digest").pw_uid or os.getuid()==0 or not stat.S_ISSOCK(os.fstat(0).st_mode):raise ValueError("private socket")
    signal.alarm(17)
    try:
        with socket.socket(fileno=os.dup(0)) as conn:handle(conn,pwd.getpwnam("mail-manager-oauth").pw_uid,run_live)
    finally:signal.alarm(0)
if __name__=="__main__":
    try:main()
    except Exception:raise SystemExit("PDF_DIGEST_BROKER_FAILED") from None
