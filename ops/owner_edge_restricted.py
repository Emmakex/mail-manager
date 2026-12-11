# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Restricted first-browser candidate and full-config delta guard."""
import copy,ipaddress,json,re,sys
from pathlib import Path
# Load only the exact sibling module, including under python -I -B.
# Do not add a directory to sys.path or rely on PYTHONPATH.
from importlib.util import spec_from_file_location, module_from_spec
_spec=spec_from_file_location("_mail_owner_edge_candidate",Path(__file__).resolve().with_name("owner_edge_candidate.py"))
if _spec is None or _spec.loader is None:
    raise ImportError("OWNER_EDGE_CANDIDATE_UNAVAILABLE")
_module=module_from_spec(_spec)
_spec.loader.exec_module(_module)
candidate,HOST=_module.candidate,_module.HOST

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

def owner_envelope(cfg):
    """Retain exact host route position/envelope; mask only its handler list."""
    result=copy.deepcopy(cfg)
    count=0
    inner_groups=set()
    for server in result["apps"]["http"]["servers"].values():
        for route in server.get("routes",[]):
            matches=route.get("match",[])
            if matches==[{"host":[HOST]}]:
                count+=1
                handlers=route.get("handle")
                if not isinstance(handlers,list) or not handlers:
                    raise ValueError("EXACT_OWNER_HANDLER_REQUIRED")
                inner_groups.update(route_groups(handlers))
                route["handle"]=[]
            elif any(HOST in m.get("host",[]) for m in matches):
                raise ValueError("AMBIGUOUS_HOST_MATCH")
    if count!=1:raise ValueError("EXACT_SINGLE_HOST_ROUTE_REQUIRED")
    # Conservative: never permit a newly added owner group to alias a
    # group outside the owner handler subtree, even in a different scope.
    if inner_groups & set(route_groups(result)):
        raise ValueError("OWNER_GROUP_ALIASES_OTHER_ROUTE")
    return result

def route_group_path(path):
    return len(path)>=3 and path[-3]=="routes" and isinstance(path[-2],int) and path[-1]=="group"

def route_groups(value,path=()):
    if isinstance(value,dict):
        for k,v in value.items():
            here=path+(k,)
            if route_group_path(here):
                if not isinstance(v,str):raise ValueError("INVALID_ROUTE_GROUP")
                yield v
            else:yield from route_groups(v,here)
    elif isinstance(value,list):
        for i,v in enumerate(value):yield from route_groups(v,path+(i,))

def equivalent_except_owner(before,after):
    """Exact JSON equality, except a bijective renaming of generated route groups."""
    a,b=owner_envelope(before),owner_envelope(after)
    forward,reverse={},{}
    def compare(x,y,path=()):
        if type(x) is not type(y):return False
        if isinstance(x,dict):
            return x.keys()==y.keys() and all(compare(x[k],y[k],path+(k,)) for k in x)
        if isinstance(x,list):
            return len(x)==len(y) and all(compare(v,w,path+(i,)) for i,(v,w) in enumerate(zip(x,y)))
        if route_group_path(path) and isinstance(x,str) and isinstance(y,str) and re.fullmatch(r"group[0-9]+",x) and re.fullmatch(r"group[0-9]+",y):
            # Preserve the equivalence relation, including unchanged labels.
            # A split or merge is not a rename and must fail closed.
            if (x in forward and forward[x]!=y) or (y in reverse and reverse[y]!=x):return False
            forward[x]=y
            reverse[y]=x
            return True
        return x==y
    return compare(a,b)

if __name__=="__main__":
    if len(sys.argv)==6 and sys.argv[1]=="generate":
        out=restricted(Path(sys.argv[2]).read_text(),Path(sys.argv[3]).read_text(),sys.argv[4])
        with open(sys.argv[5],"x") as f:f.write(out)
        print("EXACT_RESTRICTED_OWNER_CANDIDATE_OK")
    elif len(sys.argv)==4 and sys.argv[1]=="compare":
        a,b=[json.loads(Path(p).read_text()) for p in sys.argv[2:]]
        if not equivalent_except_owner(a,b):raise SystemExit("UNRELATED_CADDY_CONFIG_CHANGE_DENIED")
        print("ONLY_MAIL_HOST_HANDLER_AND_BIJECTIVE_GROUP_RENAMES_CHANGED")
    else:raise SystemExit("INVALID_ARGUMENTS")
