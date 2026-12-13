# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Exact Mail Manager ordinary session policy plan. No network or credentials."""
from mail_prepare_scope import require,verify_identity,verify_client,scope_inventory,uuid
from copy import deepcopy

REALM="/admin/realms/mail-manager"
BUILTINS={"account","account-console","broker","realm-management","security-admin-console"}
TARGET="mail-manager-chatgpt"
KEYS=("client.session.idle.timeout","client.session.max.lifespan")
FIELDS=("ssoSessionIdleTimeout","ssoSessionMaxLifespan","clientSessionIdleTimeout","clientSessionMaxLifespan")

def read_policy(admin,callback,identity):
    verify_identity(admin,identity)
    ident=verify_client(admin,callback)
    scope_inventory(admin,ident,{"mail:read","mail:prepare"})
    status,realm=admin("GET",REALM)
    require(status==200 and realm.get("realm")=="mail-manager","realm mismatch")
    require(realm.get("accessTokenLifespan")==300,"access token lifetime changed")
    status,clients=admin("GET",REALM+"/clients?max=100")
    require(status==200 and isinstance(clients,list) and len(clients)<100,"client inventory incomplete")
    browser=[c for c in clients if c.get("standardFlowEnabled") is True]
    require(len(browser)==6 and {c.get("clientId") for c in browser}==BUILTINS|{TARGET},"browser client inventory changed")
    require(all(c.get("enabled") is True and uuid(c.get("id")) for c in browser),"unexpected browser client")
    status,client=admin("GET",REALM+"/clients/"+ident)
    require(status==200 and client.get("id")==ident and client.get("clientId")==TARGET,"client mismatch")
    require(client.get("attributes",{}).get("pkce.code.challenge.method")=="S256","PKCE changed")
    return realm,client

def plan(admin,callback,identity):
    realm,client=read_policy(admin,callback,identity)
    require((realm.get(FIELDS[0]),realm.get(FIELDS[1]))==(1800,36000),"unexpected existing SSO policy")
    require(realm.get(FIELDS[2]) in (None,0,1800) and realm.get(FIELDS[3]) in (None,0,36000),"unexpected default client policy")
    attrs=client.get("attributes",{})
    require(all(k not in attrs for k in KEYS),"unexpected client override")
    return {
        "clientId":client["id"],
        "beforeRealm":{k:realm.get(k,0) for k in FIELDS},
        "afterRealm":dict(zip(FIELDS,(86400,604800,1800,36000))),
        "beforeClient":{k:None for k in KEYS},
        "afterClient":dict(zip(KEYS,("86400","604800"))),
        "accessTokenLifespan":300,
        "scopes":["mail:read","mail:prepare"],
        "parentSsoExtended":True,
    }

def apply_reviewed(admin,callback,identity,reviewed):
    # Caller must provide explicit owner approval, private snapshot, and
    # supported admin transport. No retries on uncertain write results.
    require(plan(admin,callback,identity)==reviewed,"policy changed since review")
    path=REALM+"/clients/"+reviewed["clientId"]
    _,client=read_policy(admin,callback,identity)
    payload=deepcopy(client)
    payload["attributes"].update(reviewed["afterClient"])
    # Set target override first: original parent cap still protects it.
    require(admin("PUT",path,payload)[0]==204,"client update unconfirmed; reconcile")
    realm,actual=read_policy(admin,callback,identity)
    require(all(actual["attributes"].get(k)==v for k,v in reviewed["afterClient"].items()),"client update mismatch")
    require(all(realm.get(k,0)==v for k,v in reviewed["beforeRealm"].items()),"realm changed during migration")
    require(admin("PUT",REALM,reviewed["afterRealm"])[0]==204,"realm update unconfirmed; reconcile")
    realm,actual=read_policy(admin,callback,identity)
    require(all(realm.get(k)==v for k,v in reviewed["afterRealm"].items()),"realm update mismatch")
    require(all(actual["attributes"].get(k)==v for k,v in reviewed["afterClient"].items()),"client update mismatch")
    return True
