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
    for entry in browser:
        if entry.get("clientId")==TARGET: continue
        status,builtin=admin("GET",REALM+"/clients/"+entry["id"])
        require(status==200 and builtin.get("clientId")==entry["clientId"],"built-in client mismatch")
        require(all(k not in builtin.get("attributes",{}) for k in KEYS),"unexpected built-in session override")
    status,client=admin("GET",REALM+"/clients/"+ident)
    require(status==200 and client.get("id")==ident and client.get("clientId")==TARGET,"client mismatch")
    require(client.get("attributes",{}).get("pkce.code.challenge.method")=="S256","PKCE changed")
    return realm,client

def plan(admin,callback,identity):
    realm,client=read_policy(admin,callback,identity)
    require((realm.get(FIELDS[0]),realm.get(FIELDS[1]))==(1800,36000),"unexpected existing SSO policy")
    require(realm.get(FIELDS[2]) in (0,1800) and realm.get(FIELDS[3]) in (0,36000),"unexpected default client policy")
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
    # Keycloak validates client overrides against the parent SSO ceiling.
    # Set the ceiling AND original default client caps in one realm update.
    require(admin("PUT",REALM,reviewed["afterRealm"])[0]==204,"realm update unconfirmed; reconcile")
    realm,client=read_policy(admin,callback,identity)
    require(all(realm.get(k)==v for k,v in reviewed["afterRealm"].items()),"realm update mismatch")
    require(client["id"]==reviewed["clientId"] and all(k not in client["attributes"] for k in KEYS),"client changed during migration")
    payload=deepcopy(client)
    payload["attributes"].update(reviewed["afterClient"])
    require(admin("PUT",path,payload)[0]==204,"client update unconfirmed; reconcile")
    realm,actual=read_policy(admin,callback,identity)
    require(all(realm.get(k)==v for k,v in reviewed["afterRealm"].items()),"realm update mismatch")
    require(all(actual["attributes"].get(k)==v for k,v in reviewed["afterClient"].items()),"client update mismatch")
    return True

def rollback_reviewed(admin,callback,identity,reviewed):
    # Recover only exact known states, never overwrite unrelated policy drift.
    # Remove target override before reducing the parent ceiling.
    require(reviewed.get("afterRealm")==dict(zip(FIELDS,(86400,604800,1800,36000))) and
            reviewed.get("afterClient")==dict(zip(KEYS,("86400","604800"))) and
            reviewed.get("beforeClient")==dict.fromkeys(KEYS),"invalid reviewed rollback policy")
    before=reviewed["beforeRealm"]
    require(set(before)==set(FIELDS) and before[FIELDS[0]]==1800 and before[FIELDS[1]]==36000 and
            before[FIELDS[2]] in (0,1800) and before[FIELDS[3]] in (0,36000),"invalid prior policy")
    realm,client=read_policy(admin,callback,identity)
    require(client["id"]==reviewed["clientId"],"rollback client changed")
    current={k:realm.get(k) for k in FIELDS}
    attrs={k:client["attributes"].get(k) for k in KEYS}
    require(current in (before,reviewed["afterRealm"]) and attrs in (reviewed["beforeClient"],reviewed["afterClient"]),"unknown policy state; reconcile manually")
    if current==before:
        require(attrs==reviewed["beforeClient"],"unexpected client override under original ceiling")
    if attrs==reviewed["afterClient"]:
        payload=deepcopy(client)
        # Keycloak 26.8.2 updates attributes by key, not by replacing the map.
        # An explicit empty string deletes a stored attribute in ClientAdapter.
        for k in KEYS: payload["attributes"][k]=""
        require(admin("PUT",REALM+"/clients/"+client["id"],payload)[0]==204,"client rollback unconfirmed")
    realm,client=read_policy(admin,callback,identity)
    require(client["id"]==reviewed["clientId"] and all(k not in client["attributes"] for k in KEYS),"client rollback mismatch")
    require(all(realm.get(k)==v for k,v in current.items()),"realm changed during rollback")
    if current==reviewed["afterRealm"]:
        require(admin("PUT",REALM,before)[0]==204,"realm rollback unconfirmed")
    require(plan(admin,callback,identity)==reviewed,"rollback verification mismatch")
    return True
