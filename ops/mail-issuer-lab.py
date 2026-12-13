# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Disposable real issuer lab. Network requests connect only to local TLS."""
import base64
import hashlib
import http.client
import http.cookiejar
import importlib.util
import json
import os
import pathlib
import secrets
import socket
import ssl
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser

ORIGIN = "https://mail.example.invalid"
CALLBACK = "https://chatgpt.com/connector/oauth/mail-ci-fixture"
ROOT = pathlib.Path(os.environ["LAB_DIR"])
FIXTURE = ROOT / "fixture"
assert os.environ.get("GITHUB_ACTIONS") == "true"
assert os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
spec = importlib.util.spec_from_file_location("mail_realm", pathlib.Path(__file__).with_name("prepare-mail-realm.py"))
realm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(realm)

class LocalTLS(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(lambda host, **kw: http.client.HTTPSConnection("localhost",18445,**kw),
                            req, context=self._context)

class LocalGateway(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(lambda host, **kw: http.client.HTTPConnection("127.0.0.1",18082,**kw),req)

class EdgeConnection(http.client.HTTPSConnection):
    """Connect only to fixture loopback, with the synthetic public hostname verified by TLS."""
    def connect(self):
        raw=socket.create_connection(("127.0.0.1",18447),self.timeout)
        try:
            self.sock=self._context.wrap_socket(raw,server_hostname="mail.example.invalid")
        except Exception:
            raw.close()
            raise

class EdgeTLS(urllib.request.HTTPSHandler):
    def https_open(self,req):
        return self.do_open(lambda host,**kw: EdgeConnection("mail.example.invalid",18447,**kw),
                            req,context=self._context)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None

class Form(HTMLParser):
    def __init__(self):
        super().__init__()
        self.action=None
        self.assets=[]
    def handle_starttag(self,tag,attrs):
        d=dict(attrs)
        if tag=="form" and d.get("id")=="kc-form-login":
            self.action=d.get("action")
        if tag=="link" and d.get("rel")=="stylesheet" and d.get("href"):
            self.assets.append(d["href"])
        if tag=="script" and d.get("src"):
            self.assets.append(d["src"])

def add_prepare_scope_in_lab():
    # Disposable runner only: no production endpoint, credentials or admin routes.
    context=ssl.create_default_context(cafile=str(ROOT/"tls.crt"))
    op=urllib.request.build_opener(urllib.request.ProxyHandler({}),LocalTLS(context=context),NoRedirect())
    base="https://localhost:18445"
    env=dict(line.split("=",1) for line in (ROOT/"keycloak.env").read_text().splitlines())
    form=dict(grant_type="password",client_id="admin-cli",username=env["KC_BOOTSTRAP_ADMIN_USERNAME"],
              password=env["KC_BOOTSTRAP_ADMIN_PASSWORD"])
    req=urllib.request.Request(base+"/realms/master/protocol/openid-connect/token",data=urllib.parse.urlencode(form).encode())
    with op.open(req,timeout=15) as result:
        token=json.loads(result.read(65536))["access_token"]
    def admin(method,path,data=None):
        assert path.startswith("/admin/realms/mail-manager/"),"invalid lab admin route"
        req=urllib.request.Request(base+path,method=method,
            headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"},
            data=json.dumps(data).encode() if data is not None else None)
        with op.open(req,timeout=15) as result:
            body=result.read(262145)
            assert len(body)<=262144,"admin response limit"
            return result.status,json.loads(body) if body else None
    from mail_prepare_scope import plan_prepare_scope,apply_prepare_scope
    policy=json.loads((FIXTURE/"resource-policy.json").read_text())
    ident=plan_prepare_scope(admin,CALLBACK,policy)
    apply_prepare_scope(admin,CALLBACK,policy,ident)
    print("PASS: optional prepare scope added to existing disposable realm",flush=True)

def session_lab_admin():
    """Scaled session lifetime experiment. Disposable CI realm only."""
    context=ssl.create_default_context(cafile=str(ROOT/"tls.crt"))
    op=urllib.request.build_opener(urllib.request.ProxyHandler({}),LocalTLS(context=context),NoRedirect())
    base="https://localhost:18445"
    env=dict(line.split("=",1) for line in (ROOT/"keycloak.env").read_text().splitlines())
    form=dict(grant_type="password",client_id="admin-cli",username=env["KC_BOOTSTRAP_ADMIN_USERNAME"],
              password=env["KC_BOOTSTRAP_ADMIN_PASSWORD"])
    req=urllib.request.Request(base+"/realms/master/protocol/openid-connect/token",data=urllib.parse.urlencode(form).encode())
    try:
        with op.open(req,timeout=15) as result:
            token=json.loads(result.read(65536))["access_token"]
    except urllib.error.HTTPError as error:
        status=error.code
        error.close()
        raise AssertionError("session admin authentication HTTP "+str(status)) from None
    prefix="/admin/realms/mail-manager"
    def admin(method,path,data=None):
        assert path==prefix or path.startswith(prefix+"/"),"invalid session lab route"
        req=urllib.request.Request(base+path,method=method,
            headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"},
            data=json.dumps(data).encode() if data is not None else None)
        # Emit only fixed endpoint classes and HTTP status, never provider body,
        # path values, client identifiers, credentials or headers.
        suffix=path[len(prefix):]
        endpoint=("realm" if not suffix else "user" if suffix.startswith("/users/") else
                  "optional-scopes" if suffix.endswith("/optional-client-scopes") else
                  "default-scopes" if suffix.endswith("/default-client-scopes") else
                  "client-list" if suffix.startswith("/clients?") or suffix=="/clients" else
                  "client-detail" if suffix.startswith("/clients/") else "other")
        try:
            with op.open(req,timeout=15) as result:
                body=result.read(1048577)
                assert len(body)<=1048576,"session lab admin response limit"
                return result.status,json.loads(body) if body else None
        except urllib.error.HTTPError as error:
            status=error.code
            error.close()
            raise AssertionError("session admin "+method+" "+endpoint+" HTTP "+str(status)) from None
    return admin

def configure_session_policy_lab(long_client):
    admin=session_lab_admin()
    prefix="/admin/realms/mail-manager"
    status,settings=admin("GET",prefix)
    assert status==200 and settings["realm"]=="mail-manager"
    # Accelerated equivalents of the proposed SSO ceiling, old default client
    # cap and longer ChatGPT-only client cap. No production timeout values.
    limits=dict(ssoSessionIdleTimeout=120,ssoSessionMaxLifespan=120,
                clientSessionIdleTimeout=30,clientSessionMaxLifespan=30,
                accessTokenLifespan=10)
    assert admin("PUT",prefix,limits)[0]==204,"realm lab settings rejected"
    status,settings=admin("GET",prefix)
    assert status==200 and all(settings.get(k)==v for k,v in limits.items()),"realm lab settings mismatch"
    status,clients=admin("GET",prefix+"/clients")
    assert status==200
    targets=[x for x in clients if x.get("clientId")=="mail-manager-chatgpt"]
    assert len(targets)==1,"session lab client missing"
    client=targets[0]
    assert client["publicClient"] is False and client["standardFlowEnabled"] is True
    assert client["attributes"]["pkce.code.challenge.method"]=="S256"
    path=prefix+"/clients/"+client["id"]
    status,client=admin("GET",path)
    assert status==200
    status,scopes=admin("GET",path+"/optional-client-scopes")
    assert status==200 and {s["name"] for s in scopes}=={"mail:read","mail:prepare"},"unexpected lab scope inventory"
    attrs=dict(client.get("attributes",{}))
    keys=("client.session.idle.timeout","client.session.max.lifespan")
    assert all(not attrs.get(k) or attrs[k]=="0" for k in keys),"unexpected preexisting lab override"
    if long_client:
        for k in keys: attrs[k]="120"
        client["attributes"]=attrs
        assert admin("PUT",path,client)[0]==204,"client lab override rejected"
        status,updated=admin("GET",path)
        assert status==200 and all(updated["attributes"].get(k)=="120" for k in keys),"client lab override mismatch"
        assert updated["attributes"]["pkce.code.challenge.method"]=="S256"
        assert updated["publicClient"] is False and updated["standardFlowEnabled"] is True
    status,scopes=admin("GET",path+"/optional-client-scopes")
    assert status==200 and {s["name"] for s in scopes}=={"mail:read","mail:prepare"},"session policy changed scopes"
    print("PASS: disposable realm session settings and exact optional scopes verified",flush=True)

def verify_session_policy_operator():
    from mail_session_policy import plan,apply_reviewed,rollback_reviewed
    admin=session_lab_admin()
    policy=json.loads((FIXTURE/"resource-policy.json").read_text())
    reviewed=plan(admin,CALLBACK,policy)
    try:
        assert apply_reviewed(admin,CALLBACK,policy,reviewed),"policy apply failed"
        print("PASS: reviewed session policy applied by actual Admin API",flush=True)
        verify()
    finally:
        assert rollback_reviewed(admin,CALLBACK,policy,reviewed),"policy rollback failed"
    assert plan(admin,CALLBACK,policy)==reviewed,"original policy not restored"
    print("PASS: exact ordinary session policy rollback by actual Admin API",flush=True)
    verify()
    verify(existing=True)

def verify(gateway=False, existing=False, edge=False, migration=False, session_policy=None):
    fixture=ROOT/"existing" if existing else FIXTURE
    origin="https://existing.example.invalid" if existing else ORIGIN
    callback="https://chatgpt.com/connector/oauth/existing-ci-fixture" if existing else CALLBACK
    realm_name="existing-fixture" if existing else "mail-manager"
    scope="existing:read" if existing else "mail:read"
    def read(name):
        return json.loads((fixture/name).read_text())
    owner=read("owner-login.json")
    rp=read("chatgpt-client.json")
    policy=read("resource-policy.json")
    rs=read("introspection.json")
    issuer,resource=policy["issuer"],policy["resource"]
    context=ssl.create_default_context(cafile=str(ROOT/"tls.crt"))
    edge_context=ssl.create_default_context(cafile=str(ROOT/"edge"/"edge.crt")) if edge else None
    def session():
        transport=EdgeTLS(context=edge_context) if edge else LocalGateway() if gateway else LocalTLS(context=context)
        return urllib.request.build_opener(urllib.request.ProxyHandler({}),transport,
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),NoRedirect())
    def send(op,url,fields=None,credentials=None,browser_origin=None):
        parsed=urllib.parse.urlsplit(url)
        assert parsed.scheme=="https" and parsed.netloc==urllib.parse.urlsplit(origin).netloc and parsed.path.startswith("/realms/"+realm_name+"/"),"unexpected upstream URL"
        headers={"Host":"mail.example.invalid" if gateway else "localhost:18445"}
        if browser_origin is not None: headers["Origin"]=browser_origin
        if credentials:
            encoded=":".join(urllib.parse.quote_plus(v,safe="") for v in credentials)
            headers["Authorization"]="Basic "+base64.b64encode(encoded.encode("ascii")).decode()
        request=urllib.request.Request(url,data=urllib.parse.urlencode(fields).encode() if fields is not None else None,headers=headers)
        try:
            with op.open(request,timeout=15) as res:
                return res.status,res.headers,res.read(262144).decode()
        except urllib.error.HTTPError as res:
            with res:
                return res.code,res.headers,res.read(262144).decode()
    def rpc_path(path,method="GET",message=None,token=None,modern_headers=None):
        c=EdgeConnection("mail.example.invalid",18447,timeout=15,context=edge_context) if edge else http.client.HTTPConnection("127.0.0.1",18082,timeout=15)
        headers={"Host":"mail.example.invalid","Content-Type":"application/json","Accept":"application/json, text/event-stream"}
        if token: headers["Authorization"]="Bearer "+token
        if modern_headers: headers.update(modern_headers)
        try:
            c.request(method,path,body=json.dumps(message) if message is not None else None,headers=headers)
            r=c.getresponse()
            return r.status,r.read(262144).decode(),r.getheader("WWW-Authenticate")
        finally: c.close()
    if gateway:
        for path in ("/admin","/realms/smm/.well-known/openid-configuration","/realms/mail-manager/protocol/openid-connect/token/introspect"):
            assert rpc_path(path)[0]==404,"forbidden gateway route"
        status,body,_=rpc_path("/.well-known/oauth-protected-resource/mcp/mail-manager")
        assert status==200 and json.loads(body)["resource"]==resource,"resource metadata mismatch"
        status,body,_=rpc_path("/.well-known/oauth-authorization-server/realms/mail-manager")
        assert status==200 and json.loads(body)["issuer"]==issuer,"AS metadata mismatch"
        invalid=dict(client_id=rp["clientId"],response_type="code",redirect_uri=CALLBACK,scope="mail:read",state="fixture",
                     code_challenge="a"*43,code_challenge_method="S256",resource="https://other.example.invalid/mcp")
        assert rpc_path("/realms/mail-manager/protocol/openid-connect/auth?"+urllib.parse.urlencode(invalid))[0]==404,"unknown authorization resource accepted"
        print("PASS: public-shaped metadata and early authorization rejection; private routes blocked",flush=True)
    op=session()
    status,_,body=send(op,issuer+"/.well-known/openid-configuration")
    assert status==200,"issuer discovery unavailable"
    meta=json.loads(body)
    assert meta["issuer"]==issuer,"issuer mismatch"
    assert "S256" in meta["code_challenge_methods_supported"],"S256 unavailable"
    for field,suffix in (("authorization_endpoint","auth"),("token_endpoint","token"),
                         ("introspection_endpoint","token/introspect"),("revocation_endpoint","revoke")):
        assert meta[field]==issuer+"/protocol/openid-connect/"+suffix,"issuer endpoint mismatch"
    print("PASS: exact public issuer and endpoint metadata",flush=True)
    def authorize():
        browser=session()
        verifier=secrets.token_urlsafe(48)
        challenge=base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
        state=secrets.token_hex(24)
        params=dict(client_id=rp["clientId"],response_type="code",redirect_uri=callback,scope=scope,
                    state=state,response_mode="query",code_challenge=challenge,code_challenge_method="S256",resource=resource,ui_locales="es-ES")
        status,login_headers,body=send(browser,meta["authorization_endpoint"]+"?"+urllib.parse.urlencode(params))
        assert status==200,"login form unavailable"
        form=Form();form.feed(body)
        assert form.action,"login form missing"
        if gateway:
            assert login_headers.get_all("Referrer-Policy")==["same-origin"],"browser login referrer policy mismatch"
            action=urllib.parse.urljoin(issuer+"/",form.action)
            for bad_origin in ("null","https://foreign.example.invalid"):
                denied,_,denied_body=send(browser,action,{"username":"fixture-denied","password":""},browser_origin=bad_origin)
                assert denied==403 and json.loads(denied_body)=={"error":"forbidden"},"foreign or opaque origin accepted"
            print("PASS: browser referrer policy and strict origin rejection",flush=True)
        if edge:
            assert 0<len(form.assets)<=32,"unexpected login asset inventory"
            css=0
            for asset in dict.fromkeys(form.assets):
                url=urllib.parse.urljoin(origin+"/",asset)
                parsed=urllib.parse.urlsplit(url)
                assert parsed.scheme=="https" and parsed.netloc=="mail.example.invalid" and parsed.path.startswith("/resources/"),"unexpected login asset origin"
                request=urllib.request.Request(url,headers={"Host":"mail.example.invalid"})
                with browser.open(request,timeout=15) as result:
                    assert result.status==200,"login asset unavailable"
                    payload=result.read(4*1024*1024+1)
                    assert 0<len(payload)<=4*1024*1024,"login asset size invalid"
                    if parsed.path.endswith(".css"):
                        assert result.headers.get_content_type()=="text/css","invalid stylesheet response"
                        css+=1
            assert css>0,"no stylesheets verified"
            print("PASS: login page linked assets over verified Caddy TLS",flush=True)
        status,headers,_=send(browser,urllib.parse.urljoin(issuer+"/",form.action),
                             dict(username=owner["username"],password=owner["password"],credentialId=""),browser_origin=origin if gateway else None)
        assert status in (301,302,303,307,308),"login did not redirect"
        loc=urllib.parse.urlsplit(headers["Location"])
        cb=urllib.parse.urlsplit(callback)
        assert (loc.scheme,loc.netloc,loc.path)==(cb.scheme,cb.netloc,cb.path),"callback mismatch"
        q=urllib.parse.parse_qs(loc.query)
        assert q.get("state")==[state] and len(q.get("code",[]))==1,"callback state/code mismatch"
        return q["code"][0],verifier
    credentials=(rp["clientId"],rp["clientSecret"])
    def exchange(code,verifier,requested_resource=resource,auth=credentials):
        return send(session(),meta["token_endpoint"],dict(grant_type="authorization_code",
            client_id=rp["clientId"],code=code,code_verifier=verifier,redirect_uri=callback,resource=requested_resource),auth)
    if session_policy is not None:
        assert not (gateway or existing or edge or migration)
        configure_session_policy_lab(session_policy=="long")
    code,verifier=authorize()
    status,_,body=exchange(code,verifier)
    assert status==200,"confidential token exchange failed"
    tokens=json.loads(body)
    print("PASS: exact callback and S256 confidential authorization code exchange",flush=True)
    def check_mcp(token):
        if existing:
            status,_,body=send(session(),meta["introspection_endpoint"],{"token":token},
                              (rs["clientId"],rs["clientSecret"]))
            assert status==200,"existing fixture introspection unavailable"
            claims=json.loads(body)
            assert claims.get("active") is True and claims.get("iss")==issuer and claims.get("sub")==policy["subject"],"existing identity changed"
            assert claims.get("client_id")==rp["clientId"] and claims.get("aud") in (resource,[resource]) and claims.get("scope")==scope,"existing binding changed"
            print("PASS: existing realm identity, credentials and audience preserved",flush=True)
            return
        if gateway:
            path="/mcp/mail-manager"
            def rpc(method,params,id=1,auth=token):
                return rpc_path(path,"POST",dict(jsonrpc="2.0",id=id,method=method,params=params),auth)
            denied=rpc("tools/list",{},auth=None)
            assert denied[0]==401 and "resource_metadata=" in (denied[2] or ""),"anonymous gateway MCP accepted"
            assert rpc("initialize",dict(protocolVersion="2025-03-26",capabilities={},clientInfo=dict(name="gateway-fixture",version="1")))[0]==200,"gateway MCP initialize failed"
            status,body,_=rpc("tools/list",{},2)
            assert status==200 and "mail_get_status" in body and "mail_send_approved" not in body and "mail_list_messages" not in body,"gateway tool list mismatch"
            status,body,_=rpc("tools/call",dict(name="mail_get_status",arguments={}),3)
            assert status==200 and "connection-check" in body,"gateway status failed"
            status,body,_=rpc("tools/call",dict(name="mail_send_approved",arguments={}),4)
            assert "error" in body.lower(),"gateway SMTP tool accepted"
            def modern(method,params=None,headers=None):
                version="2026-07-28"
                args=dict(params or {})
                args["_meta"]={"io.modelcontextprotocol/protocolVersion":version,
                    "io.modelcontextprotocol/clientCapabilities":{},
                    "io.modelcontextprotocol/clientInfo":{"name":"modern-gateway-fixture","version":"1"}}
                mirrored={"MCP-Protocol-Version":version,"Mcp-Method":method}
                if method=="tools/call": mirrored["Mcp-Name"]=args["name"]
                if headers: mirrored.update(headers)
                return rpc_path(path,"POST",dict(jsonrpc="2.0",id=10,method=method,params=args),token,mirrored)
            def modern_result(response):
                status,body,_=response
                assert status==200,"modern MCP request failed"
                result=json.loads(body)["result"]
                assert result["resultType"]=="complete","unexpected modern result"
                return result
            discovered=modern_result(modern("server/discover"))
            assert "2026-07-28" in discovered["supportedVersions"] and "tools" in discovered["capabilities"],"modern discovery mismatch"
            listed=modern_result(modern("tools/list"))
            assert [t["name"] for t in listed["tools"]]==["mail_get_status"],"modern tool list mismatch"
            called=modern_result(modern("tools/call",{"name":"mail_get_status","arguments":{}}))
            assert "connection-check" in called["content"][0]["text"],"modern call mismatch"
            assert modern("server/discover",headers={"Mcp-Method":"tools/list"})[0]==400,"mismatched method accepted"
            assert modern("tools/call",{"name":"mail_get_status","arguments":{}},{"Mcp-Name":"mail_send_approved"})[0]==400,"mismatched tool name accepted"
            print("PASS: MCP 2026-07-28 discovery, list, call and mirrored header rejection",flush=True)
            print("PASS: real token through gateway; status only, anonymous and SMTP denied",flush=True)
            return
        # The trusted TLS endpoint stays local. The expected issuer and audience stay public-shaped.
        fixture=dict(policy=policy,introspection=dict(rs,endpoint="https://localhost:18445/realms/mail-manager/protocol/openid-connect/token/introspect"),token=token)
        result=subprocess.run(["node","ops/mail-issuer-policy-check.ts"],input=json.dumps(fixture),text=True,timeout=30)
        assert result.returncode==0,"real MCP resource policy or status test failed"
    if session_policy is not None:
        import time
        # The maximum, unlike idle, is not extended by refreshing. Wait past
        # the 30-second default client max; access token is already expired.
        time.sleep(35)
        def refresh_session(token):
            return send(session(),meta["token_endpoint"],dict(grant_type="refresh_token",
                client_id=rp["clientId"],refresh_token=token,resource=resource),credentials)
        status,_,body=refresh_session(tokens["refresh_token"])
        if session_policy=="short":
            assert status==400 and json.loads(body).get("error")=="invalid_grant","default client maximum not enforced"
            print("PASS: default client refresh expired despite longer realm SSO ceiling",flush=True)
        else:
            assert status==200,"explicit client override did not survive default maximum"
            fresh=json.loads(body)
            check_mcp(fresh["access_token"])
            status,_,_=send(session(),meta["revocation_endpoint"],
                dict(token=fresh["refresh_token"],token_type_hint="refresh_token"),credentials)
            assert status==200,"session experiment revocation failed"
            status,_,body=refresh_session(fresh["refresh_token"])
            assert status==400 and json.loads(body).get("error")=="invalid_grant","revoked long session refreshed"
            print("PASS: explicit client override survives default cap; resource policy and revocation preserved",flush=True)
        return
    if migration:
        assert not gateway and not existing and not edge,"migration must use private lab issuer"
        add_prepare_scope_in_lab()
        def refresh_scoped(token,requested=None):
            fields=dict(grant_type="refresh_token",client_id=rp["clientId"],refresh_token=token,resource=resource)
            if requested is not None: fields["scope"]=requested
            status,_,body=send(session(),meta["token_endpoint"],fields,credentials)
            assert status==200,"scope refresh failed"
            return json.loads(body)
        def verify_claim(token,expected):
            status,_,body=send(session(),meta["introspection_endpoint"],{"token":token},
                              (rs["clientId"],rs["clientSecret"]))
            assert status==200,"scope introspection failed"
            claims=json.loads(body)
            assert claims.get("active") is True and claims.get("iss")==issuer and claims.get("sub")==policy["subject"],"scope identity mismatch"
            assert claims.get("client_id")==rp["clientId"] and claims.get("aud") in (resource,[resource]),"scope audience mismatch"
            assert set(claims.get("scope","").split(" "))==expected,"scope unexpectedly changed"
        verify_claim(tokens["access_token"],{"mail:read"})
        old=refresh_scoped(tokens["refresh_token"])
        verify_claim(old["access_token"],{"mail:read"})
        old=refresh_scoped(old["refresh_token"],"mail:read")
        verify_claim(old["access_token"],{"mail:read"})
        scope="mail:read mail:prepare"
        code,verifier=authorize()
        status,_,body=exchange(code,verifier)
        assert status==200,"new draft authorization failed"
        new=json.loads(body)
        verify_claim(new["access_token"],{"mail:read","mail:prepare"})
        fresh=refresh_scoped(new["refresh_token"])
        verify_claim(fresh["access_token"],{"mail:read","mail:prepare"})
        fixture=dict(policy=policy,introspection=dict(rs,endpoint="https://localhost:18445/realms/mail-manager/protocol/openid-connect/token/introspect"),
                     readToken=old["access_token"],prepareToken=fresh["access_token"],readRefresh=old["refresh_token"],prepareRefresh=fresh["refresh_token"],clientId=rp["clientId"],clientSecret=rp["clientSecret"],fixtureDir=str(FIXTURE),caPath=str(ROOT/"tls.crt"))
        result=subprocess.run(["node","ops/mail-issuer-prepare-check.ts"],input=json.dumps(fixture),text=True,timeout=75)
        assert result.returncode==0,"real prepare MCP scope test failed"
        for token in (old["refresh_token"],fresh["refresh_token"]):
            status,_,_=send(session(),meta["revocation_endpoint"],dict(token=token,token_type_hint="refresh_token"),credentials)
            assert status==200,"migration refresh revocation failed"
        print("PASS: old read token remains read-only after optional scope migration and refresh; fresh grant prepares only",flush=True)
        return
    check_mcp(tokens["access_token"])
    for kind in (() if existing else ("wrong-verifier","wrong-resource","wrong-secret")):
        code,verifier=authorize()
        status,_,_=exchange(code, secrets.token_urlsafe(48) if kind=="wrong-verifier" else verifier,
            "https://other.example.invalid/mcp" if kind=="wrong-resource" else resource,
            (rp["clientId"],secrets.token_hex(32)) if kind=="wrong-secret" else credentials)
        assert status in (400,401),"invalid exchange was not rejected"
        print("PASS: rejected "+kind,flush=True)
    def refresh(token):
        return send(session(),meta["token_endpoint"],dict(grant_type="refresh_token",
            client_id=rp["clientId"],refresh_token=token,resource=resource),credentials)
    status,_,body=refresh(tokens["refresh_token"])
    assert status==200,"refresh failed"
    refreshed=json.loads(body)
    check_mcp(refreshed["access_token"])
    status,_,_=send(session(),meta["revocation_endpoint"],dict(token=refreshed["refresh_token"],
                           token_type_hint="refresh_token"),credentials)
    assert status==200,"revocation failed"
    status,_,body=refresh(refreshed["refresh_token"])
    assert status==400 and json.loads(body).get("error")=="invalid_grant","revoked refresh accepted"
    print("PASS: real refresh and revocation",flush=True)

if __name__=="__main__":
    try:
        if sys.argv[1]=="prepare":
            realm.write_private_package(FIXTURE,ORIGIN,CALLBACK)
        elif sys.argv[1]=="prepare-existing":
            # Separate synthetic realm, client, scope, user and credentials. Never uses SMM data.
            realm.REALM="existing-fixture"
            realm.CLIENT="existing-fixture-chatgpt"
            realm.SCOPE="existing:read"
            realm.write_private_package(ROOT/"existing","https://existing.example.invalid","https://chatgpt.com/connector/oauth/existing-ci-fixture")
        elif sys.argv[1]=="verify-session-operator":
            verify_session_policy_operator()
        elif sys.argv[1] in ("verify-session-short","verify-session-long"):
            verify(session_policy=sys.argv[1].removeprefix("verify-session-"))
        elif sys.argv[1]=="verify-prepare-migration":
            verify(migration=True)
        elif sys.argv[1] in ("verify","gateway","verify-existing","edge"):
            verify(sys.argv[1] in ("gateway","edge"),sys.argv[1]=="verify-existing",sys.argv[1]=="edge")
        else:
            raise ValueError()
    except Exception as exc:
        # Avoid dumping tokens, cookies, HTML or provider errors.
        print("MAIL_ISSUER_LAB_FAILED:",type(exc).__name__,str(exc) if isinstance(exc,AssertionError) else "",file=sys.stderr)
        sys.exit(1)
