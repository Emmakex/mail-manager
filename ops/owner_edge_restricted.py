# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Restricted first-browser candidate and full-config delta guard."""
import ipaddress,json,sys
from pathlib import Path
from owner_edge_candidate import candidate, HOST

def restricted(live,fragment,address):
    ip=ipaddress.ip_address(address)
    if ip.version!=4 or not ip.is_global:
        raise ValueError("GLOBAL_IPV4_REQUIRED")
    # Match the immediate TCP peer, not the untrusted forwarded header.
    for name in ("@owner_review_get {","@owner_review_post {"):
        # Match only an entire top-level declaration, not "handle @... {".
        lines=fragment.splitlines()
        matches=[i for i,line in enumerate(lines) if line==name]
        if len(matches)!=1:raise ValueError("ROUTE_SHAPE_CHANGED")
        i=matches[0]
        lines.insert(i+1,"    remote_ip "+str(ip)+"/32")
        fragment="\n".join(lines)+"\n"
    return candidate(live,fragment)

def without_owner(cfg):
    # The site is an exact single-host route in the full HTTP config.
    # Preserve all other config, including logs, TLS, and every other vhost.
    count=0
    for server in cfg["apps"]["http"]["servers"].values():
        routes=server.get("routes",[])
        keep=[]
        for r in routes:
            matches=r.get("match",[])
            if matches==[{"host":[HOST]}]:
                count+=1
                continue
            if any(HOST in m.get("host",[]) for m in matches):
                raise ValueError("AMBIGUOUS_HOST_MATCH")
            keep.append(r)
        if "routes" in server:server["routes"]=keep
    if count!=1:raise ValueError("EXACT_SINGLE_HOST_ROUTE_REQUIRED")
    return cfg

if __name__=="__main__":
    if len(sys.argv)==6 and sys.argv[1]=="generate":
        out=restricted(Path(sys.argv[2]).read_text(),Path(sys.argv[3]).read_text(),sys.argv[4])
        with open(sys.argv[5],"x") as f:f.write(out)
        print("EXACT_RESTRICTED_OWNER_CANDIDATE_OK")
    elif len(sys.argv)==4 and sys.argv[1]=="compare":
        a,b=[json.loads(Path(p).read_text()) for p in sys.argv[2:]]
        if without_owner(a)!=without_owner(b):raise SystemExit("UNRELATED_CADDY_CONFIG_CHANGE_DENIED")
        print("ONLY_MAIL_HOST_ROUTE_CHANGED")
    else:raise SystemExit("INVALID_ARGUMENTS")
