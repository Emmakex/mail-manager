# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Offline Keycloak realm candidate. Never imports, deploys or contacts a server."""
import argparse
import json
import os
import pathlib
import re
import secrets
import sys
import uuid
from urllib.parse import urlsplit

REALM = "mail-manager"
CLIENT = "mail-manager-chatgpt"
SCOPE = "mail:read"

def public_plan(origin, callback):
    p = urlsplit(origin)
    if (p.scheme != "https" or not p.hostname or p.netloc != p.hostname
            or not re.fullmatch(r"[a-z0-9]+(?:[.-][a-z0-9]+)+", p.hostname)
            or origin != "https://" + p.hostname):
        raise ValueError("canonical HTTPS origin required")
    if not re.fullmatch(r"https://chatgpt\.com/connector/oauth/[A-Za-z0-9_-]{1,256}", callback):
        raise ValueError("exact connector-specific callback required")
    issuer = origin + "/realms/" + REALM
    resource = origin + "/mcp/mail-manager"
    return dict(realm=REALM, issuer=issuer, resource=resource, clientId=CLIENT,
                redirectUri=callback, scope=SCOPE, pkce="S256",
                tokenAuthentication="client_secret_basic",
                authorizationUrl=issuer+"/protocol/openid-connect/auth",
                tokenUrl=issuer+"/protocol/openid-connect/token",
                metadataUrl=origin+"/.well-known/oauth-protected-resource/mcp/mail-manager",
                mailboxAccess=False, sendingEnabled=False)

def make_package(origin, callback):
    plan = public_plan(origin, callback)
    resource, issuer = plan["resource"], plan["issuer"]
    subject = str(uuid.uuid4())
    password = secrets.token_urlsafe(48)
    rp_secret, rs_secret = secrets.token_hex(32), secrets.token_hex(32)
    common = dict(enabled=True, protocol="openid-connect", publicClient=False,
                  clientAuthenticatorType="client-secret", directAccessGrantsEnabled=False,
                  implicitFlowEnabled=False, serviceAccountsEnabled=False,
                  defaultClientScopes=[])
    rp = dict(common, clientId=CLIENT, secret=rp_secret, standardFlowEnabled=True,
              redirectUris=[callback], webOrigins=[], optionalClientScopes=[SCOPE],
              attributes={"pkce.code.challenge.method":"S256"},
              protocolMappers=[{"name":"subject-identity","protocol":"openid-connect",
                "protocolMapper":"oidc-sub-mapper","config":{"access.token.claim":"true",
                "introspection.token.claim":"true","lightweight.claim":"false"}}])
    rs = dict(common, clientId=resource, secret=rs_secret, standardFlowEnabled=False,
              redirectUris=[], webOrigins=[], optionalClientScopes=[],
              attributes={"resource_url":resource})
    realm = dict(realm=REALM, enabled=True, displayName="Kairoseth Mail Manager",
                 sslRequired="all", registrationAllowed=False, resetPasswordAllowed=False,
                 loginWithEmailAllowed=False, verifyEmail=False, bruteForceProtected=True,
                 permanentLockout=False, failureFactor=5, accessTokenLifespan=300,
                 ssoSessionIdleTimeout=1800, ssoSessionMaxLifespan=36000,
                 attributes={"frontendUrl":origin},
                 users=[dict(id=subject, username="mail-manager-owner", enabled=True,
                             firstName="Mail Manager", lastName="Owner",
                             email="mail-manager-owner@example.invalid", emailVerified=False,
                             requiredActions=[], credentials=[dict(type="password",value=password,temporary=False)])],
                 clientScopes=[{"name":SCOPE,"protocol":"openid-connect",
                  "attributes":{"include.in.token.scope":"true"},
                  "protocolMappers":[{"name":"resource-audience","protocol":"openid-connect",
                  "protocolMapper":"oidc-audience-mapper","config":{
                  "included.client.audience":resource,"access.token.claim":"true",
                  "id.token.claim":"false","introspection.token.claim":"true"}}]}],
                 clients=[rp,rs])
    return {"mail-manager-realm.json":realm,
            "chatgpt-client.json":dict(clientId=CLIENT,clientSecret=rp_secret,redirectUri=callback),
            "owner-login.json":dict(username="mail-manager-owner",password=password),
            "resource-policy.json":dict(resource=resource,issuer=issuer,subject=subject,clientId=CLIENT),
            "introspection.json":dict(endpoint=issuer+"/protocol/openid-connect/token/introspect",
                                      clientId=resource,clientSecret=rs_secret),
            "plan.json":plan}

def write_private_package(root, origin, callback):
    package = make_package(origin, callback)
    root = pathlib.Path(root)
    root.mkdir(mode=0o700, exist_ok=False)
    for name,value in package.items():
        fd=os.open(root/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        with os.fdopen(fd,"w",encoding="utf-8") as file:
            json.dump(value,file,indent=2)
            file.write("\n")
    return root

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode",choices=["plan","prepare"])
    parser.add_argument("--origin",required=True)
    args=parser.parse_args()
    # Read callback privately from stdin, not command line or history.
    import getpass
    if not sys.stdin.isatty():
        raise ValueError("interactive terminal required")
    callback=getpass.getpass("Exact Mail Manager callback: ")
    plan=public_plan(args.origin,callback)
    if args.mode=="plan":
        print(json.dumps({k:v for k,v in plan.items() if k!="redirectUri"},indent=2))
        print("MAIL_REALM_PLAN_OK")
        return
    if os.getuid()==0:
        raise ValueError("run as unprivileged operator")
    os.umask(0o077)
    write_private_package(pathlib.Path.home()/".mail-manager-oauth-candidate",args.origin,callback)
    print("MAIL_REALM_PREPARED: private files created; no realm imported")

if __name__=="__main__":
    try:
        main()
    except Exception as exc:
        print("MAIL_REALM_PREPARATION_FAILED:",type(exc).__name__,file=sys.stderr)
        sys.exit(1)
