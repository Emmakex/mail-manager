# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Offline exact restricted owner-route extension; never reloads Caddy."""
import hashlib,ipaddress,re,sys
from pathlib import Path
GET="path /owner/review /owner/logout"
POST="path /owner/login /owner/begin /owner/reject /owner/logout"
def candidate(live,expected_hash,permanent=False,mail_approval=False,dispatch=False):
    if dispatch and not mail_approval:raise ValueError('MAIL_APPROVAL_REQUIRED')
    if mail_approval and not permanent:raise ValueError('PERMANENT_MODE_REQUIRED')
    if not re.fullmatch(r"[a-f0-9]{64}",expected_hash) or hashlib.sha256(live.encode()).hexdigest()!=expected_hash:
        raise ValueError("BASELINE_HASH_MISMATCH")
    ips=re.findall(r"^[ \t]*remote_ip ([0-9.]+)/32$",live,re.M)
    if len(ips)!=2 or ips[0]!=ips[1] or not ipaddress.IPv4Address(ips[0]).is_global:
        raise ValueError("RESTRICTED_PEER_REQUIRED")
    lines=live.splitlines(keepends=True)
    for name,method,allowed,addition in (
        ("@owner_review_get {","GET",(GET,), " /owner/pdf-storage-start /owner/pdf-storage-review"),
        ("@owner_review_post {","POST",(POST,POST+" /owner/approve")," /owner/pdf-storage-login /owner/pdf-storage-start /owner/pdf-storage-approve /owner/pdf-storage-reject")):
        starts=[i for i,line in enumerate(lines) if line.rstrip("\n").lstrip(" \t")==name]
        if len(starts)!=1:raise ValueError("MATCHER_SHAPE")
        i=starts[0];opening=lines[i].rstrip("\n")
        indent=opening[:len(opening)-len(opening.lstrip(" \t"))]
        # Exactly three direct matcher directives; no nested blocks or extras.
        j=i+4
        if j>=len(lines) or lines[j].rstrip("\n")!=indent+"}":raise ValueError("MATCHER_SHAPE")
        body=[v.rstrip("\n") for v in lines[i+1:j]]
        child=body[0][:len(body[0])-len(body[0].lstrip(" \t"))]
        if not child.startswith(indent) or child==indent or any(not v.startswith(child) or v[len(child):].startswith((" ","\t")) for v in body):
            raise ValueError("MATCHER_INDENTATION")
        block=[v[len(child):] for v in body]
        expected={"remote_ip "+ips[0]+"/32","method "+method}
        matches=[k for k,v in enumerate(block) if v in allowed]
        if len(matches)!=1 or set(block)!=expected|{block[matches[0]]}:raise ValueError("MATCHER_SHAPE")
        k=i+1+matches[0]
        if not lines[k].endswith("\n"):raise ValueError("MATCHER_SHAPE")
        if permanent and method=="POST":addition+=" /owner/pdf-destination-approve"
        if mail_approval:addition+=" /owner/pdf-mail-review" if method=="GET" else " /owner/pdf-mail-approve /owner/pdf-mail-reject"
        if dispatch:addition+=" /owner/dispatch-review" if method=="GET" else " /owner/dispatch"
        lines[k]=lines[k][:-1]+addition+"\n"
    return "".join(lines)
if __name__=="__main__":
    if len(sys.argv) not in (4,5) or len(sys.argv)==5 and sys.argv[4] not in ("--permanent","--permanent-mail-approval","--permanent-mail-dispatch"):raise SystemExit("INVALID_ARGUMENTS")
    try:
        live=Path(sys.argv[1]).read_bytes().decode("utf-8")
        out=candidate(live,sys.argv[2],len(sys.argv)==5,len(sys.argv)==5 and sys.argv[4] in ("--permanent-mail-approval","--permanent-mail-dispatch"),len(sys.argv)==5 and sys.argv[4]=="--permanent-mail-dispatch")
        with open(sys.argv[3],"x") as f:f.write(out)
    except ValueError as exc:raise SystemExit(str(exc)) from None
    print("RESTRICTED_STORAGE_ROUTE_CANDIDATE_ONLY")
