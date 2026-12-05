#!/usr/bin/env python3
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Remove only the temporary recovery user, via private TLS Admin API."""
import base64
import getpass
import json
import os
import pathlib
import runpy
import ssl
import stat
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from mail_prepare_scope import require,uuid,verify_identity,verify_client,scope_inventory

USERNAME="mail-manager-recovery"
PREFIX="/admin/realms/master/users"
BASE="https://localhost:18445"
PG="smm-private-staging-postgres-1"
STAGE="START"
ATTEMPTED=False

def main():
    global STAGE,ATTEMPTED
    os.umask(0o077)
    require(sys.argv[1:2]==["--ca-file"] and len(sys.argv)==3,"explicit CA required")
    STAGE="PREFLIGHT"
    shared=runpy.run_path(str(pathlib.Path(__file__).with_name("ovh-mail-prepare-scope.py")))
    shared["preflight"]()
    root=pathlib.Path.home()/".mail-manager-oauth-candidate"
    st=root.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid==os.getuid() and not st.st_mode & 0o077 and root.resolve()==root,"unsafe candidate directory")
    policy=shared["private_json"](root,"resource-policy.json")
    plan=shared["private_json"](root,"plan.json")
    def sql(query):
        return shared["command"](["docker","exec",PG,"psql","-X","-U","smmidentity","-d","smmidentity","-v","ON_ERROR_STOP=1","-Atqc",query])
    count_query="SELECT count(*) FROM user_entity u JOIN realm r ON u.realm_id=r.id WHERE r.name='master';"
    target_query="SELECT u.id FROM user_entity u JOIN realm r ON u.realm_id=r.id WHERE r.name='master' AND u.username='mail-manager-recovery' AND u.enabled=true;"
    inventory="SELECT count(*) FILTER (WHERE name='master'),count(*) FILTER (WHERE name='smm'),count(*) FILTER (WHERE name='smm-lab'),count(*) FILTER (WHERE name='mail-manager') FROM realm;"
    require(sql(inventory)=="1|1|1|1" and sql(count_query)=="1","master user inventory changed")
    target=sql(target_query)
    require(uuid(target),"exact recovery user not found")
    STAGE="TRUSTED_ISSUER"
    fd=os.open(sys.argv[2],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,"rb") as f:
        st=os.fstat(f.fileno())
        require(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and not st.st_mode & 0o077 and 0<st.st_size<=65536,"unsafe CA")
        pem=f.read(65537).decode("ascii")
    require("PRIVATE KEY" not in pem,"CA only")
    op=urllib.request.build_opener(urllib.request.ProxyHandler({}),urllib.request.HTTPSHandler(context=ssl.create_default_context(cadata=pem)),shared["NoRedirect"]())
    def send(path,method="GET",token=None,fields=None):
        require(path in ("/realms/master/protocol/openid-connect/token",PREFIX+"/"+target,PREFIX+"?username="+USERNAME+"&exact=true",PREFIX+"/"+target+"/sessions") or (method=="GET" and path.startswith("/admin/realms/mail-manager/")),"unexpected API path")
        require(method in ("GET","POST","DELETE"),"unexpected method")
        if method=="DELETE": require(path==PREFIX+"/"+target,"delete denied")
        if path.endswith("/sessions"): require(method=="GET","sessions read-only")
        headers={"Authorization":"Bearer "+token} if token else {}
        req=urllib.request.Request(BASE+path,method=method,headers=headers,data=urllib.parse.urlencode(fields).encode() if fields is not None else None)
        try: res=op.open(req,timeout=15)
        except urllib.error.HTTPError as error: res=error
        with res:
            body=res.read(262145)
            require(len(body)<=262144,"response limit")
            if res.status in (200,400,401,403) and body:
                try: payload=json.loads(body)
                except (ValueError,UnicodeError): payload=None
            else: payload=None
            return res.status,payload
    STAGE="ADMIN_AUTHENTICATION"
    password=getpass.getpass("Temporary recovery password (local only): ")
    if not password:
        print("ADMIN_PASSWORD_EMPTY",flush=True)
        raise ValueError("password required")
    def login():
        return send("/realms/master/protocol/openid-connect/token","POST",fields={"grant_type":"password","client_id":"admin-cli","username":USERNAME,"password":password})
    def authenticate():
        status,payload=login()
        print("ADMIN_TOKEN_HTTP="+str(status),flush=True)
        if status!=200 or not isinstance(payload,dict):
            code=payload.get("error") if isinstance(payload,dict) else None
            desc=payload.get("error_description") if isinstance(payload,dict) else None
            known=("invalid_grant","invalid_client","unauthorized_client","invalid_request","invalid_scope","invalid_target","access_denied","server_error","temporarily_unavailable")
            reasons={"invalid user credentials":"INVALID_USER_CREDENTIALS",
                     "account is not fully set up":"ACCOUNT_SETUP_REQUIRED",
                     "account disabled":"ACCOUNT_DISABLED",
                     "account temporarily disabled":"ACCOUNT_TEMPORARILY_DISABLED",
                     "client not allowed for direct access grants":"DIRECT_GRANT_DISABLED",
                     "invalid client or invalid client credentials":"INVALID_CLIENT_CREDENTIALS",
                     "ssl required":"SSL_REQUIRED"}
            print("ADMIN_AUTH_OAUTH_ERROR="+(code if isinstance(code,str) and code in known else "UNCLASSIFIED"),flush=True)
            print("ADMIN_AUTH_REASON="+reasons.get(desc.lower().strip() if isinstance(desc,str) else "","UNCLASSIFIED"),flush=True)
            raise ValueError("admin login rejected")
        token=payload.get("access_token")
        valid=isinstance(token,str) and len(token)<32768 and len(token.split("."))==3
        print("ADMIN_TOKEN_FORMAT_"+("OK" if valid else "MISMATCH"),flush=True)
        require(valid,"invalid admin token")
        part=token.split(".")[1]
        claims=json.loads(base64.urlsafe_b64decode(part+"="*(-len(part)%4)))
        require(isinstance(claims,dict),"invalid claims")
        # No raw token, subject, username, response or secret is emitted.
        client_ok=claims.get("azp")=="admin-cli"
        print("ADMIN_TOKEN_CLIENT_"+("OK" if client_ok else "MISMATCH"),flush=True)
        require(client_ok,"unexpected admin client")
        # Keycloak 26 admin-cli uses lightweight access tokens. Missing sub is
        # supported, but a present, different sub is never accepted.
        if "sub" in claims:
            require(claims["sub"]==target,"unexpected admin subject")
            print("ADMIN_TOKEN_SUBJECT_OK",flush=True)
        else:
            print("ADMIN_LIGHTWEIGHT_TOKEN_SUBJECT_OMITTED",flush=True)
        sid=claims.get("sid")
        require(uuid(sid),"missing or invalid admin session")
        require("session_state" not in payload or payload["session_state"]==sid,"token response session mismatch")
        status,sessions=send(PREFIX+"/"+target+"/sessions",token=token)
        require(status==200 and isinstance(sessions,list),"admin session lookup rejected")
        matched=[v for v in sessions if isinstance(v,dict) and v.get("id")==sid]
        require(len(matched)==1,"exact admin session not found")
        session=matched[0]
        require(session.get("userId")==target and session.get("username")==USERNAME and isinstance(session.get("clients"),dict) and "admin-cli" in session["clients"].values(),"admin session identity mismatch")
        print("ADMIN_TOKEN_SESSION_BOUND_TO_EXACT_USER_OK",flush=True)
        # Lookup by exact ID rather than relying on search behavior or pagination.
        status,user=send(PREFIX+"/"+target,token=token)
        print("ADMIN_EXACT_USER_HTTP="+str(status),flush=True)
        identity_ok=status==200 and isinstance(user,dict) and user.get("id")==target and user.get("username")==USERNAME and user.get("enabled") is True
        print("ADMIN_EXACT_USER_"+("OK" if identity_ok else "MISMATCH"),flush=True)
        require(identity_ok,"admin identity mismatch")
        return token
    token=authenticate()
    def verify_mail(token):
        def admin(method,path,data=None):
            require(method=="GET" and data is None,"read-only verification")
            return send(path,token=token)
        verify_identity(admin,policy)
        ident=verify_client(admin,plan["redirectUri"])
        scope_inventory(admin,ident,{"mail:read","mail:prepare"})
    STAGE="MAIL_SCOPE_VERIFICATION"
    verify_mail(token)
    print("EXACT_TEMPORARY_ADMIN_AND_MAIL_SCOPES_OK",flush=True)
    print("This removes the only local master user. Future admin work will require a new controlled recovery unless permanent access is configured first.")
    require(input("Type REMOVE TEMPORARY MAIL ADMIN to proceed: ")=="REMOVE TEMPORARY MAIL ADMIN","cancelled")
    STAGE="BACKUP"
    shared["backup"]()
    STAGE="REVALIDATE"
    require(sql(inventory)=="1|1|1|1" and sql(count_query)=="1" and sql(target_query)==target,"inventory changed")
    token=authenticate()
    verify_mail(token)
    STAGE="DELETE_EXACT_TEMPORARY_ADMIN"
    ATTEMPTED=True
    status,_=send(PREFIX+"/"+target,"DELETE",token=token)
    require(status==204,"delete not confirmed")
    STAGE="VERIFY_REMOVAL"
    require(sql(count_query)=="0" and sql(inventory)=="1|1|1|1","post-delete inventory mismatch")
    print("TEMPORARY_ADMIN_REMOVED",flush=True)
    status,payload=login()
    require(status==400 and isinstance(payload,dict) and payload.get("error")=="invalid_grant","removed credential not rejected as expected")
    del password
    status,_=send(PREFIX+"?username="+USERNAME+"&exact=true",token=token)
    require(status in (401,403),"previous admin token not rejected; inspect expiry and session state")
    print("REMOVED_CREDENTIAL_AND_ADMIN_TOKEN_DENIED",flush=True)
    shared["preflight"]()
    print("EXISTING_REALMS_PRESERVED")
    print("NO_SERVICE_RESTART")
    print("NO_EMAIL_SENT")

if __name__=="__main__":
    try: main()
    except Exception as exc:
        print("TEMPORARY_ADMIN_CLEANUP_STOPPED",STAGE,type(exc).__name__,file=sys.stderr)
        print("CHECK_ACTUAL_REMOVAL_BEFORE_ANY_RETRY" if ATTEMPTED else "NO_DELETE_ATTEMPTED",file=sys.stderr)
        sys.exit(1)
