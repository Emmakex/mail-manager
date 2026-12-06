# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Report structural differences without exposing configuration values."""
import json,re,sys
from owner_edge_restricted import without_owner

SAFE_KEYS=set("apps http servers routes match handle handler group terminal logs logger_names logging logs writer output encoders encoder tls automation policies subjects automatic_https listen protocols errors metrics trusted_proxies client_ip_headers upstreams dial headers request response set delete remote_ip path method host max_size routes".split())

def label(key):
    if isinstance(key,int):return str(key)
    if key in SAFE_KEYS or re.fullmatch(r"(srv|log|group)\d+",key):return key
    return "<key>"

def diffs(a,b,path=()):
    if type(a) is not type(b):
        yield path,"TYPE_CHANGED"
    elif isinstance(a,dict):
        for k in sorted(a.keys()|b.keys()):
            if k not in a or k not in b:yield path+(k,),"KEY_ADDED_OR_REMOVED"
            else:yield from diffs(a[k],b[k],path+(k,))
    elif isinstance(a,list):
        if len(a)!=len(b):yield path,"LIST_LENGTH_CHANGED"
        for i,(x,y) in enumerate(zip(a,b)):yield from diffs(x,y,path+(i,))
    elif a!=b:
        reason="VALUE_CHANGED"
        if path and path[-1]=="group" and isinstance(a,str) and re.fullmatch(r"group\d+",a) and isinstance(b,str) and re.fullmatch(r"group\d+",b):
            reason="GENERATED_GROUP_RENUMBERED"
        yield path,reason

if __name__=="__main__":
    if len(sys.argv)!=3:raise SystemExit("INVALID_ARGUMENTS")
    before=json.load(open(sys.argv[1]))
    mirror,after=json.load(open(sys.argv[2]))
    if before!=mirror:raise SystemExit("MIRROR_BASELINE_DIFFERS_STOP")
    print("READONLY_MIRROR_BASELINE_IDENTICAL")
    changes=list(diffs(without_owner(before),without_owner(after)))
    print("NON_OWNER_DIFFERENCES="+str(len(changes)))
    for path,reason in changes[:80]:
        print("DELTA /"+"/".join(map(label,path))+" "+reason)
    if len(changes)>80:print("ADDITIONAL_DIFFERENCES_OMITTED")
    print("ONLY_GENERATED_GROUP_VALUES_CHANGED="+("yes" if changes and all(r=="GENERATED_GROUP_RENUMBERED" for _,r in changes) else "no"))
