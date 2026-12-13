#!/usr/bin/env python3
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Local reviewed maintenance only; never bootstraps or removes an administrator."""
import argparse
import getpass
import json
import os
import pathlib
import re
import runpy
import ssl
import stat
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from mail_prepare_scope import require,uuid
from mail_admin_identity import decode_part,verify_admin_identity
from mail_session_policy import REALM,plan,apply_reviewed,rollback_reviewed

BASE="https://localhost:18445"
ORIGIN="https://mail-mcp.kairoseth.com"
ADMIN="mail-manager-recovery"
MASTER="/admin/realms/master/users/"
STAGE="START"

def allowed_route(method,path,target=None):
    if method=="GET":
        return path==REALM or path.startswith(REALM+"/")
    if method=="PUT":
        return path==REALM or (uuid(target) and path==REALM+"/clients/"+target)
    return False

def verify_no_owner_roles(admin,subject):
    require(uuid(subject),"invalid owner")
    path=REALM+"/users/"+subject
    status,groups=admin("GET",path+"/groups?first=0&max=1")
    require(status==200 and groups==[],"owner group membership changed")
    status,mappings=admin("GET",path+"/role-mappings")
    require(status==200 and isinstance(mappings,dict) and
            set(mappings)<= {"realmMappings","clientMappings"} and
            not mappings.get("realmMappings") and not mappings.get("clientMappings"),"owner role mapping changed")

def main():
    global STAGE
    os.umask(0o077)
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode",choices=("check","apply","rollback"))
    parser.add_argument("--ca-file",type=pathlib.Path,required=True)
    parser.add_argument("--review-dir",type=pathlib.Path)
    args=parser.parse_args()
    require((args.mode=="rollback")==bool(args.review_dir),"review directory required only for rollback")
    shared=runpy.run_path(str(pathlib.Path(__file__).with_name("ovh-mail-prepare-scope.py")))
    STAGE="PREFLIGHT"
    shared["preflight"]()
    root=pathlib.Path.home()/".mail-manager-oauth-candidate"
    st=root.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid==os.getuid() and not st.st_mode&0o077 and root.resolve()==root,"unsafe policy directory")
    local=shared["private_json"](root,"plan.json")
    identity=shared["private_json"](root,"resource-policy.json")
    require(local.get("realm")=="mail-manager" and local.get("scope")=="mail:read" and
            local.get("issuer")==identity.get("issuer")==ORIGIN+"/realms/mail-manager" and
            local.get("resource")==identity.get("resource")==ORIGIN+"/mcp/mail-manager" and
            local.get("clientId")==identity.get("clientId")=="mail-manager-chatgpt","local policy mismatch")
    callback=local.get("redirectUri")
    require(isinstance(callback,str) and re.fullmatch(r"https://chatgpt\.com/connector/oauth/[A-Za-z0-9_-]{1,256}",callback),"invalid callback")
    STAGE="RECOVERY_IDENTITY"
    def sql(query):
        return shared["command"](["docker","exec",shared["PG"],"psql","-X","-U","smmidentity","-d","smmidentity","-v","ON_ERROR_STOP=1","-Atqc",query])
    count_query="SELECT count(*) FROM user_entity u JOIN realm r ON r.id=u.realm_id WHERE r.name='master';"
    target_query="SELECT u.id FROM user_entity u JOIN realm r ON r.id=u.realm_id WHERE r.name='master' AND u.username='mail-manager-recovery' AND u.enabled=true;"
    require(sql(count_query)=="1","master user inventory changed")
    target=sql(target_query)
    require(uuid(target),"exact temporary recovery user missing")
    fd=os.open(args.ca_file,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,"rb") as f:
        s=os.fstat(f.fileno())
        require(stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and not s.st_mode&0o077 and 0<s.st_size<=65536,"unsafe CA")
        pem=f.read(65537).decode("ascii")
    require("PRIVATE KEY" not in pem,"CA only")
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),urllib.request.HTTPSHandler(context=ssl.create_default_context(cadata=pem)),shared["NoRedirect"]())
    def send(path,method="GET",token=None,data=None,form=False):
        headers={"Authorization":"Bearer "+token} if token else {}
        if data is not None:
            headers["Content-Type"]="application/x-www-form-urlencoded" if form else "application/json"
            data=(urllib.parse.urlencode(data) if form else json.dumps(data)).encode()
        req=urllib.request.Request(BASE+path,method=method,headers=headers,data=data)
        try:
            with opener.open(req,timeout=15) as result:
                body=result.read(1048577)
                require(len(body)<=1048576,"response limit")
                return result.status,json.loads(body) if body else None
        except urllib.error.HTTPError as error:
            code=error.code
            error.close()
            print("PRIVATE_ADMIN_HTTP="+str(code),flush=True)
            raise ValueError("private admin request rejected") from None
    STAGE="ADMIN_AUTHENTICATION"
    def authenticate():
        require(sql(count_query)=="1" and sql(target_query)==target,"recovery identity changed")
        password=getpass.getpass("Temporary recovery password (local only): ")
        require(bool(password),"password required")
        code,payload=send("/realms/master/protocol/openid-connect/token","POST",data=dict(grant_type="password",client_id="admin-cli",username=ADMIN,password=password,scope="openid"),form=True)
        del password
        require(code==200 and isinstance(payload,dict),"authentication failed")
        token=payload.get("access_token")
        require(isinstance(token,str) and len(token)<32768 and len(token.split("."))==3,"invalid access token")
        verify_admin_identity(payload,decode_part(token.split(".")[1]),target)
        code,user=send(MASTER+target,token=token)
        require(code==200 and user.get("id")==target and user.get("username")==ADMIN and user.get("enabled") is True and user.get("attributes",{}).get("is_temporary_admin")==["true"],"temporary admin mismatch")
        return token
    token=authenticate()
    write_target=None
    writes=False
    def admin(method,path,data=None):
        require(allowed_route(method,path,write_target) and (method=="GET" or writes),"admin route denied")
        return send(path,method,token,data)
    STAGE="POLICY_REVIEW"
    verify_no_owner_roles(admin,identity["subject"])
    if args.mode=="rollback":
        review_dir=args.review_dir
        st=review_dir.lstat()
        require(review_dir.resolve()==review_dir and review_dir.parent==pathlib.Path.home() and
                review_dir.name.startswith(".mail-session-review.") and stat.S_ISDIR(st.st_mode) and
                st.st_uid==os.getuid() and not st.st_mode&0o077,"unsafe review directory")
        reviewed=shared["private_json"](review_dir,"plan.json")
    else:
        reviewed=plan(admin,callback,identity)
    print("OWNER_ROLE_AND_GROUP_INVENTORY_OK",flush=True)
    print("SESSION_POLICY_REVIEW",json.dumps({k:v for k,v in reviewed.items() if k!="clientId"},sort_keys=True),flush=True)
    if args.mode=="check":
        print("NO_SESSION_POLICY_CHANGED")
        return
    action="EXTEND MAIL SSO 24H 7D" if args.mode=="apply" else "RESTORE MAIL SSO POLICY"
    print("Only the Mail Manager realm is affected. Parent SSO duration changes; existing tokens are not forcibly reauthenticated.")
    require(input("Type "+action+" to authorize: ")==action,"cancelled")
    STAGE="PRIVATE_BACKUP"
    shared["backup"]()
    if args.mode=="apply":
        review_dir=pathlib.Path(tempfile.mkdtemp(prefix=".mail-session-review.",dir=pathlib.Path.home()))
        with (review_dir/"plan.json").open("x") as f:
            json.dump(reviewed,f,sort_keys=True)
            f.flush()
            os.fsync(f.fileno())
    print("PRIVATE_REVIEW_DIRECTORY="+str(review_dir),flush=True)
    STAGE="REVALIDATE"
    token=authenticate()
    shared["preflight"]()
    verify_no_owner_roles(admin,identity["subject"])
    write_target=reviewed["clientId"]
    require(uuid(write_target),"invalid reviewed client")
    writes=True
    STAGE="POLICY_MUTATION"
    operation=apply_reviewed if args.mode=="apply" else rollback_reviewed
    require(operation(admin,callback,identity,reviewed),"policy operation failed")
    writes=False
    STAGE="POSTCHECK"
    shared["preflight"]()
    verify_no_owner_roles(admin,identity["subject"])
    print("MAIL_SESSION_POLICY_APPLIED" if args.mode=="apply" else "MAIL_SESSION_POLICY_RESTORED",flush=True)
    print("NO_OTHER_REALM_WRITES")
    print("NO_SERVICE_RESTART_BY_OPERATOR")
    print("NO_EMAIL_SENT")
    print("TEMPORARY_ADMIN_CLEANUP_REQUIRED")

if __name__=="__main__":
    try: main()
    except Exception as exc:
        print("MAIL_SESSION_MAINTENANCE_STOPPED",STAGE,type(exc).__name__,file=sys.stderr)
        print("DO_NOT_RETRY_BLINDLY_RECONCILE_AND_USE_REVIEWED_ROLLBACK_IF_REQUIRED",file=sys.stderr)
        sys.exit(1)
