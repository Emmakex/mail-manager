# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Explicit operator smoke: new Mail Manager identity only, through local port 18082.
No external callback, SMTP, credential output or service change.\nExplicit --private-read-smoke checks real INBOX read-only access without printing message data.
Explicit --private-ledger-smoke takes an existing receipt UUID as JSON on stdin; checks ledger and groups without printing commercial data or reading message bodies.
"""
import base64
import hashlib
import http.client
import http.cookiejar
import json
import os
import pathlib
import re
import secrets
import stat
import sys
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser

def require(value, label):
    if not value:
        raise RuntimeError(label)

def private_json(root, name):
    path = root / name
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        s = os.fstat(f.fileno())
        require(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid()
                and s.st_mode & 0o077 == 0 and s.st_size <= 16384, "unsafe private file")
        data = f.read(16385)
        require(len(data) <= 16384, "private file too large")
    return json.loads(data)

class LocalOnly(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(lambda host, **kw: http.client.HTTPConnection("127.0.0.1", 18082, **kw), req)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

class Form(HTMLParser):
    action = None
    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if tag == "form" and d.get("id") == "kc-form-login":
            self.action = d.get("action")

def run(root, origin, reads=False, ledger_id=None, prepare=False, consent_read=False):
    s = root.lstat()
    require(stat.S_ISDIR(s.st_mode) and s.st_uid == os.getuid() and s.st_mode & 0o077 == 0
            and root.resolve() == root, "unsafe private directory")
    plan = private_json(root, "plan.json")
    rp = private_json(root, "chatgpt-client.json")
    owner = private_json(root, "owner-login.json")
    realm = "/realms/mail-manager"
    issuer = origin + realm
    resource = origin + "/mcp/mail-manager"
    host = urllib.parse.urlsplit(origin).netloc
    callback = plan["redirectUri"]
    require(plan["issuer"] == issuer and plan["resource"] == resource and plan["scope"] == "mail:read"
            and plan["mailboxAccess"] is False and plan["sendingEnabled"] is False
            and rp["clientId"] == plan["clientId"] == "mail-manager-chatgpt" and rp["redirectUri"] == callback
            and re.fullmatch(r"https://chatgpt\.com/connector/oauth/[A-Za-z0-9_-]{1,256}", callback)
            and re.fullmatch(r"[a-f0-9]{64}", rp["clientSecret"]), "invalid connector binding")
    endpoint = issuer + "/protocol/openid-connect/"
    basic = "Basic " + base64.b64encode(":".join(urllib.parse.quote_plus(v,safe="") for v in
        (rp["clientId"], rp["clientSecret"])).encode("ascii")).decode("ascii")

    def session():
        return urllib.request.build_opener(urllib.request.ProxyHandler({}), LocalOnly(),
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()), NoRedirect())

    def send(op, url, fields=None, auth=None, browser_origin=None):
        u = urllib.parse.urlsplit(url)
        require(u.scheme == "https" and u.netloc == host and not u.fragment
                and u.path in (realm + "/.well-known/openid-configuration", realm + "/protocol/openid-connect/auth",
                    realm + "/login-actions/authenticate", realm + "/protocol/openid-connect/token",
                    realm + "/protocol/openid-connect/revoke"), "unexpected OAuth route")
        h = {"Host":host}
        if browser_origin is not None: h["Origin"]=browser_origin
        if auth: h["Authorization"] = auth
        req = urllib.request.Request(url, data=urllib.parse.urlencode(fields).encode() if fields is not None else None, headers=h)
        try:
            res=op.open(req, timeout=15)
        except urllib.error.HTTPError as error:
            res=error
        with res:
            data=res.read(262145)
            require(len(data)<=262144,"OAuth response limit")
            return res.status,res.headers,data.decode("utf-8")

    def rpc(method, params, token=None, modern_headers=None):
        connection=http.client.HTTPConnection("127.0.0.1",18082,timeout=65)
        headers={"Host":host,"Content-Type":"application/json","Accept":"application/json, text/event-stream"}
        if token: headers["Authorization"]="Bearer "+token
        if modern_headers: headers.update(modern_headers)
        try:
            connection.request("POST","/mcp/mail-manager",json.dumps(
                dict(jsonrpc="2.0",id=1,method=method,params=params)),headers)
            res=connection.getresponse()
            body=res.read(262145)
            require(len(body)<=262144,"MCP response limit")
            return res.status,res.getheader("WWW-Authenticate") or "",res.getheader("Content-Type") or "",body
        finally:
            connection.close()

    def parse_rpc(response):
        status,_,kind,body=response
        require(status==200,"authenticated MCP HTTP failure")
        if "text/event-stream" in kind:
            messages=[json.loads(line[5:].strip()) for line in body.decode().splitlines() if line.startswith("data:")]
            require(len(messages)==1,"unexpected MCP event count")
            return messages[0]
        return json.loads(body)

    status,challenge,_,_=rpc("tools/list",{})
    require(status==401 and ("resource_metadata=\""+origin+"/.well-known/oauth-protected-resource/mcp/mail-manager\"") in challenge,
            "anonymous MCP challenge invalid")
    print("LIVE_ANONYMOUS_DENIED",flush=True)
    status,_,body=send(session(),issuer+"/.well-known/openid-configuration")
    require(status==200,"issuer discovery unavailable")
    meta=json.loads(body)
    require(meta["issuer"]==issuer and meta["authorization_endpoint"]==endpoint+"auth"
            and meta["token_endpoint"]==endpoint+"token" and meta["revocation_endpoint"]==endpoint+"revoke"
            and "S256" in meta["code_challenge_methods_supported"],"issuer mismatch")
    print("LIVE_ISSUER_DISCOVERY_OK",flush=True)

    browser=session()
    verifier=secrets.token_urlsafe(48)
    challenge=base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    state=secrets.token_hex(24)
    query=urllib.parse.urlencode(dict(client_id=rp["clientId"],response_type="code",redirect_uri=callback,
        scope="mail:read mail:prepare" if prepare else "mail:read",state=state,response_mode="query",code_challenge=challenge,code_challenge_method="S256",
        resource=resource,ui_locales="es-ES"))
    status,login_headers,body=send(browser,endpoint+"auth?"+query)
    require(status==200,"login page unavailable")
    form=Form();form.feed(body)
    require(bool(form.action),"login form unavailable")
    require(login_headers.get_all("Referrer-Policy")==["same-origin"],"browser login referrer policy mismatch")
    for bad_origin in ("null","https://foreign.example.invalid"):
        denied,_,denied_body=send(browser,urllib.parse.urljoin(issuer+"/",form.action),
            {"username":"fixture-denied","password":""},browser_origin=bad_origin)
        require(denied==403 and json.loads(denied_body)=={"error":"forbidden"},"foreign or opaque origin accepted")
    print("LIVE_BROWSER_ORIGIN_POLICY_OK",flush=True)
    status,h,_=send(browser,urllib.parse.urljoin(issuer+"/",form.action),
                   dict(username=owner["username"],password=owner["password"],credentialId=""),browser_origin=origin)
    require(status in (301,302,303,307,308),"owner authentication failed")
    loc=urllib.parse.urlsplit(h["Location"]); cb=urllib.parse.urlsplit(callback)
    require((loc.scheme,loc.netloc,loc.path)==(cb.scheme,cb.netloc,cb.path) and not loc.fragment,"callback mismatch")
    params=urllib.parse.parse_qs(loc.query)
    require(params.get("state")==[state] and len(params.get("code",[]))==1,"callback state/code mismatch")
    status,_,body=send(session(),endpoint+"token",dict(grant_type="authorization_code",client_id=rp["clientId"],
        code=params["code"][0],code_verifier=verifier,redirect_uri=callback,resource=resource),basic)
    require(status==200,"token exchange failed")
    tokens=json.loads(body)
    refresh=tokens["refresh_token"]
    expected_scope={"mail:read","mail:prepare"} if prepare else {"mail:read"}
    expected_tools={"mail_get_status"} | ({"mail_list_groups","mail_list_messages","mail_read_message"} if reads else set())
    if ledger_id is not None:
        require(reads and re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}",ledger_id),"invalid receipt reference")
        expected_tools |= {"mail_check_contact","mail_get_receipt"}
    if prepare or consent_read:
        require(reads and ledger_id is not None,"prepare smoke requires existing reads")
        expected_tools.add("mail_prepare_draft")
    def check_status(token, live=False):
        result=parse_rpc(rpc("initialize",dict(protocolVersion="2025-03-26",capabilities={},
            clientInfo=dict(name="mail-private-smoke",version="1")),token))
        require("result" in result,"MCP initialize failed")
        result=parse_rpc(rpc("tools/list",{},token))
        require({t["name"] for t in result["result"]["tools"]}==expected_tools,"unexpected tools exposed")
        result=parse_rpc(rpc("tools/call",dict(name="mail_get_status",arguments={}),token))
        payload=json.loads(result["result"]["content"][0]["text"])
        require(payload==dict(service="mail-manager",mode="connection-check",mailboxAccess=reads,sendingEnabled=False),
                "unexpected status payload")
        def modern(method,params=None,overrides=None):
            args=dict(params or {})
            version="2026-07-28"
            args["_meta"]={"io.modelcontextprotocol/protocolVersion":version,
                          "io.modelcontextprotocol/clientCapabilities":{},
                          "io.modelcontextprotocol/clientInfo":{"name":"mail-private-modern-smoke","version":"1"}}
            headers={"MCP-Protocol-Version":version,"Mcp-Method":method}
            if method=="tools/call": headers["Mcp-Name"]=args["name"]
            if overrides: headers.update(overrides)
            return rpc(method,args,token,headers)
        def result(response):
            value=parse_rpc(response)["result"]
            require(value["resultType"]=="complete","unexpected modern result")
            return value
        discovered=result(modern("server/discover"))
        require("2026-07-28" in discovered["supportedVersions"] and "tools" in discovered["capabilities"],"modern discovery mismatch")
        listed=result(modern("tools/list"))
        require({t["name"] for t in listed["tools"]}==expected_tools,"modern tool list mismatch")
        called=result(modern("tools/call",{"name":"mail_get_status","arguments":{}}))
        require(json.loads(called["content"][0]["text"])==payload,"modern tool result mismatch")
        require(modern("server/discover",overrides={"Mcp-Method":"tools/list"})[0]==400,"method mismatch accepted")
        require(modern("tools/call",{"name":"mail_get_status","arguments":{}},{"Mcp-Name":"mail_send_approved"})[0]==400,"name mismatch accepted")
        if prepare or consent_read:
            descriptor=next(t for t in listed["tools"] if t["name"]=="mail_prepare_draft")
            require(descriptor.get("_meta",{}).get("securitySchemes")==[{"type":"oauth2","scopes":["mail:read","mail:prepare"]}],"prepare tool grant mismatch")
            schema=descriptor.get("inputSchema",{})
            require(set(schema.get("properties",{}))=={"brand","outreach","snapshot"} and schema.get("additionalProperties") is False,"prepare input contract mismatch")
            print("LIVE_PREPARE_DISCOVERY_ONLY_OK",flush=True)
        if consent_read:
            require(not prepare,"read challenge cannot use prepare grant")
            # Deliberately nonexistent synthetic reference; the read handler must
            # respond before calling any broker. Never run this with a write grant.
            denied=result(modern("tools/call",{"name":"mail_prepare_draft","arguments":{
                "brand":"kairoseth","outreach":"OUT-999999999999","snapshot":"a"*64}}))
            challenges=denied.get("_meta",{}).get("mcp/www_authenticate",[])
            require(denied.get("isError") is True and challenges==[
                'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp/mail-manager", error="insufficient_scope", error_description="Authorize CRM draft preparation", scope="mail:read mail:prepare"'
            ],"read-only prepare consent challenge mismatch")
            print("LIVE_READ_PREPARE_CONSENT_CHALLENGE_OK",flush=True)
        print("LIVE_MODERN_MCP_DISCOVERY_LIST_CALL_OK",flush=True)
        if reads:
            def call(name, arguments):
                v=result(modern("tools/call",{"name":name,"arguments":arguments}))
                require(not v.get("isError"),"read tool returned error")
                return json.loads(v["content"][0]["text"])
            groups=call("mail_list_groups",{})
            require(isinstance(groups,list) and len(groups)==4
                    and {g["group"] for g in groups}=={"emmake","fliparas","iaempleado","kairoseth"},"group mismatch")
            require(all(g["configured"] and g["credentialAvailable"] for g in groups if g["group"]!="emmake"),"dedicated mailbox not ready")
            print("LIVE_AUTHENTICATED_GROUPS_OK",flush=True)
            if ledger_id is not None:
                contact=call("mail_check_contact",{"to":"fixture@example.invalid","leadId":"LEAD-999999999999"})
                require(isinstance(contact,dict) and set(contact)=={"blocked","reserved"} and all(type(v) is bool for v in contact.values()),"ledger contact response mismatch")
                print("LIVE_LEDGER_CONTACT_OK",flush=True)
                receipt=call("mail_get_receipt",{"id":ledger_id})
                require(isinstance(receipt,dict) and set(receipt)=={"id","brand","leadId","status","messageId","updatedAt","deliveryConfirmed"} and receipt["id"]==ledger_id and receipt["brand"] in ("fliparas","iaempleado","kairoseth") and receipt["status"] in ("prepared","sending","accepted","uncertain") and receipt["deliveryConfirmed"] is False,"ledger receipt mismatch")
                print("LIVE_LEDGER_RECEIPT_OK",flush=True)
            if live:
                selected=None
                for brand in ("fliparas","iaempleado","kairoseth"):
                    envelope=call("mail_list_messages",{"brand":brand,"limit":1})
                    require(envelope["group"]==brand,"mailbox group mismatch")
                    data=envelope["data"]
                    require(data["folder"]=="INBOX" and data["untrustedContent"] is True
                            and re.fullmatch(r"[1-9][0-9]{0,9}",data["uidValidity"])
                            and isinstance(data["messages"],list) and len(data["messages"])<=1,"mailbox listing invalid")
                    if data["messages"] and selected is None:
                        selected=(brand,data["messages"][0]["uid"],data["uidValidity"])
                    print("LIVE_IMAP_LIST_OK",brand,flush=True)
                if selected:
                    brand,uid,validity=selected
                    message=call("mail_read_message",{"brand":brand,"uid":uid,"uidValidity":validity})
                    require(message["group"]==brand,"read group mismatch")
                    data=message["data"]
                    require(data["found"] is True and data["uid"]==uid and data["uidValidity"]==validity
                            and data["untrustedContent"] is True and data["folder"]=="INBOX","read identity mismatch")
                    print("LIVE_IMAP_MESSAGE_IDENTITY_OK",brand,flush=True)
                else:
                    print("LIVE_IMAP_MESSAGE_READ_SKIPPED_EMPTY_INBOXES",flush=True)
    def revoke(token):
        return send(session(),endpoint+"revoke",dict(token=token,token_type_hint="refresh_token"),basic)
    try:
        require(set(tokens.get("scope","").split(" "))==expected_scope,"issued scope mismatch")
        check_status(tokens["access_token"],live=reads and ledger_id is None)
        print("LIVE_OWNER_PKCE_READS_OK" if reads else "LIVE_OWNER_PKCE_STATUS_ONLY_OK",flush=True)
        status,_,body=send(session(),endpoint+"token",dict(grant_type="refresh_token",client_id=rp["clientId"],
            refresh_token=refresh,resource=resource),basic)
        require(status==200,"refresh failed")
        renewed=json.loads(body)
        refresh=renewed["refresh_token"]
        require(set(renewed.get("scope","").split(" "))==expected_scope,"refresh scope mismatch")
        check_status(renewed["access_token"])
        print("LIVE_REFRESH_OK",flush=True)
        status,_,_=revoke(refresh)
        require(status==200,"revocation failed")
        status,_,body=send(session(),endpoint+"token",dict(grant_type="refresh_token",client_id=rp["clientId"],
            refresh_token=refresh,resource=resource),basic)
        require(status==400 and json.loads(body).get("error")=="invalid_grant","revoked refresh accepted")
        refresh=None
        print("LIVE_REFRESH_REVOKED_OK",flush=True)
    finally:
        if refresh:
            try: revoke(refresh)
            except Exception: pass
    print("MAIL_PRIVATE_OAUTH_LEDGER_CERTIFIED" if ledger_id is not None else "MAIL_PRIVATE_OAUTH_READS_CERTIFIED" if reads else "MAIL_PRIVATE_OAUTH_CERTIFIED",flush=True)
    if prepare: print("MAIL_PRIVATE_OAUTH_PREPARE_DISCOVERY_CERTIFIED_NO_RESERVATION",flush=True)
    if consent_read: print("MAIL_PRIVATE_OAUTH_READ_GRANT_CONSENT_DISCOVERY_CERTIFIED",flush=True)
    print("NO_CALLBACK_CONTACTED_NO_EMAIL_SENT",flush=True)

if __name__=="__main__":
    try:
        require(os.getuid()!=0,"run as unprivileged operator")
        if sys.argv[1:]==["--private-smoke"]:
            run(pathlib.Path.home()/".mail-manager-oauth-candidate","https://mail-mcp.kairoseth.com")
        elif sys.argv[1:]==["--private-read-smoke"]:
            run(pathlib.Path.home()/".mail-manager-oauth-candidate","https://mail-mcp.kairoseth.com",reads=True)
        elif sys.argv[1:] in (["--private-ledger-smoke"],["--private-prepare-discovery"],["--private-prepare-consent-read"]):
            raw=sys.stdin.read(256)
            require(len(raw)<256,"receipt input limit")
            value=json.loads(raw)
            require(isinstance(value,dict) and set(value)=={"id"} and isinstance(value["id"],str),"receipt input invalid")
            run(pathlib.Path.home()/".mail-manager-oauth-candidate","https://mail-mcp.kairoseth.com",reads=True,ledger_id=value["id"],prepare=sys.argv[1]=="--private-prepare-discovery",consent_read=sys.argv[1]=="--private-prepare-consent-read")
        elif sys.argv[1:]==["--ci-fixture"] and os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted":
            run(pathlib.Path(os.environ["LAB_DIR"])/"fixture","https://mail.example.invalid")
        else:
            raise RuntimeError("explicit smoke mode required")
    except Exception as exc:
        # Never print provider responses, URLs, credentials, tokens or stack traces.
        safe=str(exc) if type(exc) is RuntimeError else type(exc).__name__
        print("MAIL_PRIVATE_OAUTH_FAILED:",safe,file=sys.stderr)
        sys.exit(1)
