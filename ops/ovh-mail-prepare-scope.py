#!/usr/bin/env python3
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""OVH operator only: private TLS and additive scope migration, never a service restart."""
import getpass
import hashlib
import json
import os
import pathlib
import re
import ssl
import stat
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.error
import urllib.request
from mail_prepare_scope import plan_prepare_scope,apply_prepare_scope,require

BASE="https://localhost:18445"
ORIGIN="https://mail-mcp.kairoseth.com"
PG="smm-private-staging-postgres-1"
KC="smm-private-staging-keycloak-1"

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None

def command(args,timeout=20):
    return subprocess.check_output(args,stderr=subprocess.DEVNULL,timeout=timeout,text=True).strip()

def preflight():
    require(os.getuid()!=0 and sys.stdin.isatty(),"operator terminal required")
    for name,service in ((PG,"postgres"),(KC,"keycloak")):
        result=command(["docker","inspect","--format",'{{.State.Running}} {{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}}',name])
        require(result=="true smm-private-staging "+service,"unexpected identity container")
    require(command(["docker","port",KC,"8443/tcp"])=="127.0.0.1:18445","unexpected issuer binding")
    require(command(["docker","port",PG])=="","database port exposed")
    inventory=command(["docker","exec",PG,"psql","-X","-U","smmidentity","-d","smmidentity","-v","ON_ERROR_STOP=1","-Atqc",
        "SELECT count(*) FILTER (WHERE name='smm'), count(*) FILTER (WHERE name='smm-lab'), count(*) FILTER (WHERE name='mail-manager') FROM realm;"])
    require(inventory=="1|1|1","unexpected realm inventory")
    for unit in ("mail-manager-oauth-gateway.service","mail-crm-prepare.socket","mail-crm-status.timer","mail-manager-remote.service"):
        require(command(["systemctl","is-active",unit])=="active","existing service inactive")
    print("IDENTITY_AND_SERVICES_OK",flush=True)

def private_json(root,name):
    fd=os.open(root/name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,"rb") as f:
        s=os.fstat(f.fileno())
        require(stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and not s.st_mode & 0o077 and s.st_size<=16384,"unsafe local policy file")
        return json.loads(f.read(16385))

def backup():
    root=pathlib.Path(tempfile.mkdtemp(prefix=".mail-manager-prepare-backup.",dir=pathlib.Path.home()))
    require(stat.S_IMODE(root.stat().st_mode)==0o700,"unsafe backup directory")
    dump=root/"identity.dump"
    with dump.open("xb") as f:
        subprocess.run(["docker","exec",PG,"pg_dump","-U","smmidentity","-d","smmidentity","-Fc"],
                       stdout=f,stderr=subprocess.DEVNULL,timeout=180,check=True)
    require(dump.stat().st_size>0 and stat.S_IMODE(dump.stat().st_mode)==0o600,"invalid backup file")
    with dump.open("rb") as f:
        subprocess.run(["docker","exec","-i",PG,"pg_restore","-l"],stdin=f,stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL,timeout=60,check=True)
    with dump.open("rb") as f: digest=hashlib.file_digest(f,"sha256").hexdigest()
    (root/"SHA256SUMS").write_text(digest+"  identity.dump\n")
    print("IDENTITY_BACKUP_ARCHIVE_OK",flush=True)
    print("PRIVATE_BACKUP_DIRECTORY="+str(root),flush=True)

STAGE="START"

def main():
    global STAGE
    require(len(sys.argv)==4 and sys.argv[1] in ("check","apply") and sys.argv[2]=="--ca-file","use check or apply --ca-file PATH")
    os.umask(0o077)
    STAGE="PREFLIGHT"
    preflight()
    STAGE="PRIVATE_IDENTITY_FILES"
    root=pathlib.Path.home()/".mail-manager-oauth-candidate"
    st=root.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid==os.getuid() and not st.st_mode & 0o077 and root.resolve()==root,"unsafe candidate directory")
    plan=private_json(root,"plan.json")
    policy=private_json(root,"resource-policy.json")
    require(plan.get("realm")=="mail-manager" and plan.get("scope")=="mail:read"
        and plan.get("issuer")==policy.get("issuer")==ORIGIN+"/realms/mail-manager"
        and plan.get("resource")==policy.get("resource")==ORIGIN+"/mcp/mail-manager"
        and plan.get("clientId")==policy.get("clientId")=="mail-manager-chatgpt","unexpected private identity binding")
    callback=plan.get("redirectUri")
    require(isinstance(callback,str) and re.fullmatch(r"https://chatgpt\.com/connector/oauth/[A-Za-z0-9_-]{1,256}",callback),"invalid callback")
    print("PRIVATE_IDENTITY_FILES_OK",flush=True)
    STAGE="TRUSTED_ISSUER_CA"
    ca=pathlib.Path(sys.argv[3])
    fd=os.open(ca,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,"rb") as f:
        st=os.fstat(f.fileno())
        require(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and not st.st_mode & 0o077 and 0<st.st_size<=65536,"unsafe CA copy")
        pem=f.read(65537).decode("ascii")
    require("PRIVATE KEY" not in pem,"CA must contain certificates only")
    context=ssl.create_default_context(cadata=pem)
    print("TRUSTED_ISSUER_CA_OK",flush=True)
    STAGE="ADMIN_AUTHENTICATION"
    op=urllib.request.build_opener(urllib.request.ProxyHandler({}),urllib.request.HTTPSHandler(context=context),NoRedirect())
    user=input("Existing Keycloak administrator username: ").strip()
    password=getpass.getpass("Existing Keycloak administrator password (local only): ")
    require(bool(user) and bool(password),"missing administrator credentials")
    data=urllib.parse.urlencode(dict(grant_type="password",client_id="admin-cli",username=user,password=password)).encode()
    req=urllib.request.Request(BASE+"/realms/master/protocol/openid-connect/token",data=data)
    try:
        with op.open(req,timeout=15) as result:
            body=result.read(65537)
            require(len(body)<=65536 and result.status==200,"admin authentication unavailable")
            token=json.loads(body)["access_token"]
    except urllib.error.HTTPError as exc:
        # Fixed allowlist only. Never print raw provider responses or credentials.
        with exc:
            raw=exc.read(16385)
            try:
                payload=json.loads(raw) if len(raw)<=16384 else {}
                if not isinstance(payload,dict): payload={}
            except (ValueError,UnicodeError):
                payload={}
            code=payload.get("error")
            known=("invalid_grant","invalid_client","unauthorized_client","invalid_request",
                   "invalid_target","invalid_scope","access_denied","server_error","temporarily_unavailable")
            code=code if isinstance(code,str) and code in known else "UNCLASSIFIED"
            desc=payload.get("error_description")
            desc=desc.lower().strip() if isinstance(desc,str) else ""
            reasons={"invalid user credentials":"INVALID_USER_CREDENTIALS",
                     "account is not fully set up":"ACCOUNT_SETUP_REQUIRED",
                     "account disabled":"ACCOUNT_DISABLED",
                     "account temporarily disabled":"ACCOUNT_TEMPORARILY_DISABLED",
                     "client not allowed for direct access grants":"DIRECT_GRANT_DISABLED",
                     "invalid client or invalid client credentials":"INVALID_CLIENT_CREDENTIALS",
                     "invalid client credentials":"INVALID_CLIENT_CREDENTIALS",
                     "client not enabled":"CLIENT_DISABLED",
                     "ssl required":"SSL_REQUIRED",
                     "invalid resource":"INVALID_RESOURCE"}
            print("ADMIN_AUTH_HTTP="+str(exc.code),flush=True)
            print("ADMIN_AUTH_OAUTH_ERROR="+code,flush=True)
            print("ADMIN_AUTH_REASON="+reasons.get(desc,"UNCLASSIFIED"),flush=True)
        raise
    del password,data,req,body
    def admin(method,path,data=None):
        require(path.startswith("/admin/realms/mail-manager/"),"admin path denied")
        require(method in ("GET","POST","PUT"),"admin method denied")
        req=urllib.request.Request(BASE+path,method=method,
            headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"},
            data=json.dumps(data).encode() if data is not None else None)
        with op.open(req,timeout=15) as result:
            body=result.read(262145)
            require(len(body)<=262144,"admin response limit")
            return result.status,json.loads(body) if body else None
    STAGE="SCOPE_PLAN"
    ident=plan_prepare_scope(admin,callback,policy)
    print("MAIL_PREPARE_SCOPE_PLAN_OK",flush=True)
    if sys.argv[1]=="check":
        print("NO_REALM_CHANGE")
        return
    require(input("Type ADD MAIL PREPARE to authorize only the optional scope: ")=="ADD MAIL PREPARE","migration cancelled")
    STAGE="IDENTITY_BACKUP"
    backup()
    # Obtain a fresh short-lived admin token if backup took too long by failing closed;
    # no retries or blind restoration of the shared identity database.
    STAGE="SCOPE_MUTATION"
    print("MAIL_PREPARE_SCOPE_MUTATION_START",flush=True)
    apply_prepare_scope(admin,callback,policy,ident)
    print("MAIL_PREPARE_OPTIONAL_SCOPE_OK",flush=True)
    print("NO_GATEWAY_ACTIVATION")
    print("NO_SERVICE_RESTART")
    print("NO_EMAIL_SENT")

if __name__=="__main__":
    try: main()
    except Exception as exc:
        # Never output provider response, raw exception message, token or password.
        print("MAIL_PREPARE_SCOPE_STOPPED",STAGE,type(exc).__name__,file=sys.stderr)
        if STAGE=="SCOPE_MUTATION":
            print("Inspect scope association before retry; do not restore shared DB automatically.",file=sys.stderr)
        else:
            print("NO_SCOPE_MUTATION_ATTEMPTED",file=sys.stderr)
        sys.exit(1)
