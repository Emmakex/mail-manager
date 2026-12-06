# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Narrow additive optional-scope change. Transport and credentials supplied by caller."""
import re
from urllib.parse import quote

PREFIX="/admin/realms/mail-manager/"
NAME="mail:prepare"
CLIENT="mail-manager-chatgpt"

def require(ok,label):
    if not ok: raise ValueError(label)

def uuid(value):
    return isinstance(value,str) and re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}",value) is not None

def exact_names(scopes):
    require(isinstance(scopes,list) and all(isinstance(s,dict) and isinstance(s.get("name"),str) for s in scopes),"invalid scope inventory")
    names=[s["name"] for s in scopes]
    require(len(names)==len(set(names)),"duplicate scope name")
    return set(names)

def verify_client(admin,callback):
    status,clients=admin("GET",PREFIX+"clients?clientId="+CLIENT)
    require(status==200 and isinstance(clients,list) and len(clients)==1,"client lookup failed")
    c=clients[0]
    require(c.get("clientId")==CLIENT and uuid(c.get("id")) and c.get("enabled") is True
        and c.get("publicClient") is False and c.get("standardFlowEnabled") is True
        and all(c.get(k) is False for k in ("directAccessGrantsEnabled","implicitFlowEnabled","serviceAccountsEnabled"))
        and c.get("redirectUris")==[callback] and c.get("attributes",{}).get("pkce.code.challenge.method")=="S256"
        and c.get("clientAuthenticatorType")=="client-secret","unexpected client binding")
    return c["id"]

def verify_identity(admin,policy):
    require(policy.get("clientId")==CLIENT and uuid(policy.get("subject"))
        and isinstance(policy.get("resource"),str),"invalid policy binding")
    status,users=admin("GET",PREFIX+"users/"+policy["subject"])
    require(status==200 and users.get("id")==policy["subject"] and users.get("username")=="mail-manager-owner"
        and users.get("enabled") is True,"unexpected owner binding")
    status,clients=admin("GET",PREFIX+"clients?clientId="+quote(policy["resource"],safe=""))
    require(status==200 and isinstance(clients,list) and len(clients)==1 and clients[0].get("clientId")==policy["resource"]
        and clients[0].get("enabled") is True and clients[0].get("publicClient") is False
        and clients[0].get("standardFlowEnabled") is False,"unexpected resource binding")

def scope_inventory(admin,ident,expected):
    path=PREFIX+"clients/"+ident
    status,scopes=admin("GET",path+"/optional-client-scopes")
    require(status==200 and exact_names(scopes)==expected,"unexpected optional scope set")
    status,defaults=admin("GET",path+"/default-client-scopes")
    require(status==200 and defaults==[],"unexpected default scope set")
    return path+"/optional-client-scopes"

def plan_prepare_scope(admin,callback,policy):
    verify_identity(admin,policy)
    ident=verify_client(admin,callback)
    scope_inventory(admin,ident,{"mail:read"})
    status,scopes=admin("GET",PREFIX+"client-scopes")
    require(status==200 and NAME not in exact_names(scopes),"prepare scope already exists; reconcile manually")
    return ident

def apply_prepare_scope(admin,callback,policy,expected_client):
    # Revalidate immediately before mutation; never overwrite existing scope or client.
    ident=plan_prepare_scope(admin,callback,policy)
    require(ident==expected_client,"client changed")
    status,_=admin("POST",PREFIX+"client-scopes",{"name":NAME,"protocol":"openid-connect",
        "attributes":{"include.in.token.scope":"true","display.on.consent.screen":"true"}})
    require(status==201,"scope creation rejected")
    status,scopes=admin("GET",PREFIX+"client-scopes")
    found=[s for s in scopes if s.get("name")==NAME]
    require(status==200 and len(found)==1 and uuid(found[0].get("id")) and found[0].get("protocol")=="openid-connect"
        and found[0].get("attributes",{}).get("include.in.token.scope")=="true"
        and not found[0].get("protocolMappers"),"scope identity mismatch")
    path=scope_inventory(admin,ident,{"mail:read"})
    status,_=admin("PUT",path+"/"+found[0]["id"])
    require(status==204,"optional scope association rejected")
    verify_identity(admin,policy)
    require(verify_client(admin,callback)==ident,"client identity changed")
    scope_inventory(admin,ident,{"mail:read",NAME})
    return found[0]["id"]
