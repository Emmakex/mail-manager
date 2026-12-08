# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Offline exact restricted owner-route extension; never reloads Caddy."""
import hashlib,ipaddress,re,sys
from pathlib import Path
GET="    path /owner/review /owner/logout"
POST="    path /owner/login /owner/begin /owner/reject /owner/logout"
def candidate(live,expected_hash):
    if not re.fullmatch(r"[a-f0-9]{64}",expected_hash) or hashlib.sha256(live.encode()).hexdigest()!=expected_hash:
        raise ValueError("BASELINE_HASH_MISMATCH")
    ips=re.findall(r"^\s*remote_ip ([0-9.]+)/32$",live,re.M)
    if len(ips)!=2 or ips[0]!=ips[1] or not ipaddress.IPv4Address(ips[0]).is_global:
        raise ValueError("RESTRICTED_PEER_REQUIRED")
    lines=live.splitlines(keepends=True)
    for name,method,allowed,addition in (
        ("@owner_review_get {","GET",(GET,), " /owner/pdf-storage-start /owner/pdf-storage-review"),
        ("@owner_review_post {","POST",(POST,POST+" /owner/approve")," /owner/pdf-storage-login /owner/pdf-storage-start /owner/pdf-storage-approve /owner/pdf-storage-reject")):
        starts=[i for i,line in enumerate(lines) if line.rstrip("\n")==name]
        if len(starts)!=1:raise ValueError("MATCHER_SHAPE")
        i=starts[0];j=next((k for k in range(i+1,len(lines)) if lines[k].rstrip("\n")=="}"),None)
        if j is None:raise ValueError("MATCHER_SHAPE")
        block=[v.rstrip("\n") for v in lines[i+1:j]]
        expected={"    remote_ip "+ips[0]+"/32","    method "+method}
        matches=[k for k in range(i+1,j) if lines[k].rstrip("\n") in allowed]
        if len(block)!=3 or len(matches)!=1 or not expected.issubset(block):raise ValueError("MATCHER_SHAPE")
        k=matches[0];lines[k]=lines[k].rstrip("\n")+addition+"\n"
    return "".join(lines)
if __name__=="__main__":
    if len(sys.argv)!=4:raise SystemExit("INVALID_ARGUMENTS")
    try:
        live=Path(sys.argv[1]).read_bytes().decode("utf-8")
        out=candidate(live,sys.argv[2])
        with open(sys.argv[3],"x") as f:f.write(out)
    except ValueError as exc:raise SystemExit(str(exc)) from None
    print("RESTRICTED_STORAGE_ROUTE_CANDIDATE_ONLY")
