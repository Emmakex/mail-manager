# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Enable only POST /owner/approve in the exact existing restricted vhost."""
import ipaddress,re,sys
from pathlib import Path
from owner_edge_restricted import restricted
from owner_edge_candidate import HOST,GATEWAY,LOG
OLD="    path /owner/login /owner/begin /owner/reject /owner/logout"
NEW=OLD+" /owner/approve"

def activate(live,fragment):
    ips=re.findall(r"^\s*remote_ip ([0-9.]+)/32$",live,re.M)
    if len(ips)!=2 or ips[0]!=ips[1]:
        raise ValueError("EXACT_RESTRICTED_IP_REQUIRED")
    ip=ipaddress.ip_address(ips[0])
    if not ip.is_global or ip.version!=4:
        raise ValueError("GLOBAL_IPV4_REQUIRED")
    baseline=restricted(HOST+" { "+LOG+" "+GATEWAY+" }",fragment,str(ip))
    if live!=baseline:raise ValueError("EXACT_INSTALLED_RESTRICTED_SITE_REQUIRED")
    line="    "+OLD
    if live.splitlines().count(line)!=1:raise ValueError("EXACT_POST_MATCHER_REQUIRED")
    return live.replace(line+"\n","    "+NEW+"\n",1)

if __name__=="__main__":
    if len(sys.argv)!=4:raise SystemExit("INVALID_ARGUMENTS")
    try:
        result=activate(Path(sys.argv[1]).read_text(),Path(sys.argv[2]).read_text())
        with open(sys.argv[3],"x") as f:f.write(result)
    except ValueError as exc:raise SystemExit(str(exc)) from None
    print("EXACT_RESTRICTED_POST_APPROVAL_ONLY_CANDIDATE_OK")
