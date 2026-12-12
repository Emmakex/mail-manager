#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Offline Caddy mirror only. No live config, firewall, TLS or runtime change.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" = 0
test "$(hostname -s)" = kairoseth-devops-01
ROOT="$(cd "$(dirname "$0")" && pwd)"
MODE="${1:---owner}"
case "$MODE" in --owner|--transport-only) ;; *) exit 2;; esac
export MODE
STAGE=/run/mail-wireguard-https-pilot
P=/run/mail-wireguard-owner-pilot
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
C=/opt/mail-manager-owner-dispatch-candidate/config
EDGE=kairoseth-edge-caddy
W="$(mktemp -d)"
trap 'rm -rf -- "$W"' EXIT
test -f "$P/closed"
sha256sum --check --status "$P/site.sha"
test "$(cat /opt/mail-manager-commercial-dispatch-release/state)" = ACTIVE
cmp -s "$SITE" "$C/dispatch.caddy"
if ip link show wg-mail-owner >/dev/null 2>&1; then exit 1; fi
if nft list table inet mail_wg_owner_pilot >/dev/null 2>&1; then exit 1; fi
test -z "$(iptables -S INPUT | grep mail-wg-owner-pilot || true)"
test -z "$(ss -H -lun 'sport = :51820')"
for u in mail-owner-web.service mail-owner-draft.socket mail-owner-caddy-bridge.socket mail-owner-dispatch.socket mail-manager-oauth-gateway.service; do
  systemctl is-active --quiet "$u"
done
cp "$SITE" "$W/live"
python3 -I -B "$ROOT/owner_wireguard_private_tls.py" "$W/live" "$W/private"
if [[ "$MODE" = --transport-only ]]; then
  cat > "$W/private" <<'CADDY'
https://mail-mcp.kairoseth.com:18443 {
    log {
        output discard
    }
    @probe {
        remote_ip 10.77.18.2/32
        method GET
        path /__mail_wireguard_probe
    }
    route {
        respond @probe "MAIL_WG_TLS_PEER_OK" 200
        respond 404
    }
}
CADDY
fi
timeout 20 docker exec "$EDGE" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$W/disk.json" 2> "$W/adapt.err"
timeout 10 docker exec "$EDGE" wget -qO- http://127.0.0.1:2019/config/ > "$W/live.json"
timeout 15 docker inspect "$EDGE" > "$W/edge.json"
python3 -I -B - "$W" <<'PY'
import json,sys,pathlib
p=pathlib.Path(sys.argv[1])
read=lambda n:json.loads((p/n).read_text())
assert read("disk.json")==read("live.json"),"RUNTIME_DISK_MISMATCH"
edge=read("edge.json")[0]
assert edge["State"]["Running"]
ports=edge["NetworkSettings"]["Ports"]
assert not any(k.split("/")[0]=="18443" and v for k,v in ports.items()),"PRIVATE_PORT_ALREADY_PUBLISHED"
nets=edge["NetworkSettings"]["Networks"]
assert "kairoseth-public-edge" in nets
assert nets["kairoseth-public-edge"]["IPAddress"]
print("RUNNING_CONFIG_MATCHES_DISK")
print("PRIVATE_CONTAINER_PORT_NOT_PUBLISHED")
print("EDGE_NETWORK_PRESENT")
PY
# Identical import layout, private scratch space; nothing in /etc/caddy is edited.
timeout 60 docker exec -i "$EDGE" sh -eu -c '
  umask 077
  tmp="$(mktemp -d /tmp/mail-wg-mirror.XXXXXXXX)"
  trap '"'"'rm -rf -- "$tmp"'"'"' EXIT
  mkdir "$tmp/sites"
  test "$(grep -Ec "^[[:space:]]*import[[:space:]]+/etc/caddy/sites/\*\.caddy[[:space:]]*$" /etc/caddy/Caddyfile)" = 1
  sed "s@/etc/caddy/sites/\*\.caddy@$tmp/sites/*.caddy@" /etc/caddy/Caddyfile > "$tmp/Caddyfile"
  for f in /etc/caddy/sites/*.caddy;do test -f "$f";cp "$f" "$tmp/sites/";done
  caddy adapt --config "$tmp/Caddyfile" --adapter caddyfile > "$tmp/before.json"
  test ! -e "$tmp/sites/zz-mail-wireguard-owner.caddy"
  cat > "$tmp/sites/zz-mail-wireguard-owner.caddy"
  caddy adapt --config "$tmp/Caddyfile" --adapter caddyfile > "$tmp/after.json"
  printf "["
  cat "$tmp/before.json"
  printf ","
  cat "$tmp/after.json"
  printf "]\n"
' < "$W/private" > "$W/mirror.json" 2> "$W/mirror.err"
python3 -I -B - "$W" <<'PY'
import copy,json,pathlib,re,sys
p=pathlib.Path(sys.argv[1])
a,b=json.loads((p/"mirror.json").read_text())
assert a==json.loads((p/"disk.json").read_text()),"MIRROR_BASELINE_MISMATCH"
def servers(c):
    return c["apps"]["http"]["servers"]
s=servers(b)
new=[k for k,v in s.items() if v.get("listen")==[":18443"]]
assert len(new)==1,"EXACT_NEW_LISTENER_REQUIRED"
private=s[new[0]]
assert len(private.get("routes",[]))==1,"PRIVATE_LISTENER_ROUTE_COUNT"
route=private["routes"][0]
assert route.get("match")==[{"host":["mail-mcp.kairoseth.com"]}],"PRIVATE_HOST_MISMATCH"
def walk(v):
    if isinstance(v,dict):
        yield v
        for x in v.values(): yield from walk(x)
    elif isinstance(v,list):
        for x in v: yield from walk(x)
nodes=list(walk(route))
up=[x for x in nodes if x.get("handler")=="reverse_proxy"]
remote=[x["remote_ip"] for x in nodes if "remote_ip" in x]
import os
if os.environ["MODE"]=="--transport-only":
    assert not up and not any("dial" in x for x in nodes),"CANARY_MUST_NOT_HAVE_UPSTREAM"
    assert remote==[{"ranges":["10.77.18.2/32"]}],"CANARY_PEER_MISMATCH"
    probes=[x for x in nodes if x.get("match")==[{"method":["GET"],"path":["/__mail_wireguard_probe"],"remote_ip":{"ranges":["10.77.18.2/32"]}}]]
    assert len(probes)==1,"CANARY_MATCH_MISMATCH"
    assert probes[0].get("handle")==[{"handler":"static_response","body":"MAIL_WG_TLS_PEER_OK","status_code":200}] or probes[0].get("handle")==[{"handler":"static_response","body":"MAIL_WG_TLS_PEER_OK","status_code":"200"}],"CANARY_RESPONSE_MISMATCH"
    responses=[x for x in nodes if x.get("handler")=="static_response"]
    assert len(responses)==2 and any(str(x.get("status_code"))=="404" and "body" not in x for x in responses),"CANARY_DEFAULT_DENY_MISMATCH"
    assert all(x.get("handler") in ("subroute","static_response") for x in nodes if "handler" in x),"CANARY_HANDLER_MISMATCH"
else:
    assert len(up)==2
    assert all(x.get("upstreams")==[{"dial":"unix//etc/caddy/sites/.mail-owner-web.sock"}] for x in up),"PRIVATE_UPSTREAM_MISMATCH"
    assert remote==[{"ranges":["10.77.18.2/32"]}]*2,"PRIVATE_PEER_MISMATCH"
    assert not any("dial" in x and x["dial"]!="unix//etc/caddy/sites/.mail-owner-web.sock" for x in nodes)
# Compare all original configuration, with server names normalized only by
# exact listen addresses and generated route groups renamed bijectively.
del s[new[0]]
# Caddy generates a dedicated access logger for each site log directive.
# Permit exactly the new listener's discard logger and its corresponding
# default exclusion. Compare everything else without masking logging.
def strip_private_discard_logger(before,after,listener):
    host="mail-mcp.kairoseth.com"
    names=listener.get("logs",{}).get("logger_names",{})
    assert set(names)=={host},"PRIVATE_LOG_HOST_MISMATCH"
    name=names[host]
    if isinstance(name,list):
        assert len(name)==1,"PRIVATE_LOG_NAME_COUNT"
        name=name[0]
    assert isinstance(name,str) and re.fullmatch(r"log[0-9]+",name),"PRIVATE_LOG_NAME_INVALID"
    namespace="http.log.access."+name
    old=before["logging"]["logs"]
    new=after["logging"]["logs"]
    assert name not in old and set(new)==set(old)|{name},"PRIVATE_LOG_NOT_EXACT_ADDITION"
    # Exact output, scope and no extra writers, encoders or filters.
    assert new[name]=={"writer":{"output":"discard"},"include":[namespace]},"PRIVATE_LOG_NOT_EXACT_DISCARD"
    # Never let a generated name capture an existing logger or reference.
    def references(x):
        if isinstance(x,str):return x in (name,namespace) or x.startswith(namespace+".")
        if isinstance(x,dict):return any(references(k) or references(v) for k,v in x.items())
        if isinstance(x,list):return any(references(v) for v in x)
        return False
    assert not references(before),"PRIVATE_LOG_NAME_ALREADY_REFERENCED"
    # The private server has already been removed from after; no other
    # HTTP server may reference this new logger.
    assert not references(after["apps"]["http"]),"PRIVATE_LOG_REFERENCED_BY_OTHER_HTTP_SERVER"
    old_ex=old["default"]["exclude"]
    new_ex=new["default"]["exclude"]
    assert isinstance(old_ex,list) and isinstance(new_ex,list)
    assert namespace not in old_ex and new_ex.count(namespace)==1,"PRIVATE_LOG_EXCLUSION_MISMATCH"
    assert [v for v in new_ex if v!=namespace]==old_ex,"EXISTING_LOG_EXCLUSIONS_CHANGED"
    out=copy.deepcopy(after)
    del out["logging"]["logs"][name]
    out["logging"]["logs"]["default"]["exclude"]=copy.deepcopy(old_ex)
    # Check every remaining logging field, not just logger names.
    assert out["logging"]==before["logging"],"EXISTING_LOGGING_CHANGED"
    return out

# Synthetic positive and negative checks run before processing the real delta.
def test_logger_guard():
    base={"logging":{"logs":{"default":{"exclude":["http.log.access.log0"]},"log0":{"writer":{"output":"discard"},"include":["http.log.access.log0"]}}},"apps":{"http":{"servers":{}}}}
    updated=copy.deepcopy(base)
    updated["logging"]["logs"]["default"]["exclude"].append("http.log.access.log2")
    updated["logging"]["logs"]["log2"]={"writer":{"output":"discard"},"include":["http.log.access.log2"]}
    listener={"logs":{"logger_names":{"mail-mcp.kairoseth.com":["log2"]}}}
    assert strip_private_discard_logger(base,updated,listener)==base
    mutations=[
        lambda x:x["logging"]["logs"]["log2"]["writer"].update(output="stdout"),
        lambda x:x["logging"]["logs"]["log2"]["include"].append("http.log.access.log0"),
        lambda x:x["logging"]["logs"]["default"]["exclude"].remove("http.log.access.log0"),
        lambda x:x["logging"]["logs"]["log0"]["writer"].update(output="stdout"),
        lambda x:x["logging"]["logs"].update(log3={"writer":{"output":"discard"}}),
        lambda x:x["apps"]["http"]["servers"].update(other={"logs":{"logger_names":{"other.invalid":"log2"}}}),
    ]
    for mutate in mutations:
        bad=copy.deepcopy(updated)
        mutate(bad)
        try:
            strip_private_discard_logger(base,bad,listener)
        except AssertionError:
            continue
        raise AssertionError("LOGGER_NEGATIVE_TEST_FAILED")
test_logger_guard()
print("PRIVATE_DISCARD_LOG_GUARD_SELF_TEST_OK")
b=strip_private_discard_logger(a,b,private)
print("EXACT_PRIVATE_DISCARD_LOG_DELTA_OK")
def normalize(c):
    c=copy.deepcopy(c)
    srv=servers(c)
    pairs=[(tuple(v.get("listen",[])),v) for v in srv.values()]
    assert len({k for k,v in pairs})==len(pairs)
    c["apps"]["http"]["servers"]={str(k):v for k,v in sorted(pairs)}
    groups={}
    def rec(x,path=()):
        if isinstance(x,dict):
            for k in sorted(x):
                if k=="group" and len(path)>=2 and path[-2]=="routes" and isinstance(path[-1],int) and isinstance(x[k],str) and re.fullmatch(r"group[0-9]+",x[k]):
                    x[k]=groups.setdefault(x[k],"group"+str(len(groups)))
                else: rec(x[k],path+(k,))
        elif isinstance(x,list):
            for i,v in enumerate(x):rec(v,path+(i,))
    rec(c)
    return c
# Report structure only: never print live JSON, addresses, hostnames,
# certificate paths, headers or configuration values. The equality gate
# remains mandatory. Unknown keys are represented by their sorted position.
left,right=normalize(a),normalize(b)
if left!=right:
    safe_keys=set("apps http servers tls automation policies subjects issuer issuers module logging logs default logger_names skip_hosts skip_log_names hostnames include exclude writer output level encoder routes handle handler match host listen group automatic_https disable_redirects disable certificates load_files load_folders tls_connection_policies sni connection_policies protocols trusted_proxies strict_sni_host metrics admin config storage dynamic upstreams dial headers request response set delete transport protocol terminal errors logs logger_names default_logger_name".split())
    changes=[]
    def label(k,idx):
        if k in safe_keys: return k
        if re.fullmatch(r"(srv|log|group)[0-9]+",k): return k
        if k in ("(':443',)", "(':80',)", "(':18443',)"): return k
        if k=="mail-mcp.kairoseth.com": return "mail-owner-host"
        return "<key#"+str(idx)+">"
    def diff(x,y,path="$"):
        if type(x)!=type(y):
            changes.append((path,"TYPE_CHANGED"));return
        if isinstance(x,dict):
            keys=sorted(set(x)|set(y))
            for idx,k in enumerate(keys):
                p=path+"/"+label(k,idx)
                if k not in x: changes.append((p,"ADDED_"+type(y[k]).__name__))
                elif k not in y: changes.append((p,"REMOVED_"+type(x[k]).__name__))
                else: diff(x[k],y[k],p)
        elif isinstance(x,list):
            if len(x)!=len(y): changes.append((path,"LIST_LENGTH_"+str(len(x))+"_TO_"+str(len(y))))
            for i,(u,v) in enumerate(zip(x,y)):diff(u,v,path+"/"+str(i))
        elif x!=y:
            kind="VALUE_CHANGED_"+type(x).__name__
            if isinstance(x,str) and re.fullmatch(r"(srv|log|group)[0-9]+",x) and re.fullmatch(r"(srv|log|group)[0-9]+",y):
                kind="GENERATED_IDENTIFIER_CHANGED"
            changes.append((path,kind))
    diff(left,right)
    print("PRIVATE_LISTENER_ROUTE_CHECKS_OK")
    print("UNRELATED_DELTA_COUNT="+str(len(changes)))
    for path,kind in changes[:80]:
        print("DELTA",path,kind)
    if len(changes)>80: print("DELTA_OUTPUT_TRUNCATED")
    print("NO_CADDY_RELOAD")
    print("NO_FIREWALL_CHANGE")
    print("NO_EMAIL_SENT")
    raise SystemExit("UNRELATED_CADDY_CHANGE_DENIED")
print("EXACT_PRIVATE_TLS_LISTENER_ADAPTS")
print("PRIVATE_TRANSPORT_CANARY_NO_UPSTREAM_OK" if os.environ["MODE"]=="--transport-only" else "PRIVATE_OWNER_PEER_AND_UPSTREAM_OK")
print("EXISTING_CADDY_CONFIG_PRESERVED")
PY
cmp -s "$SITE" "$W/live"
if [[ "$MODE" = --transport-only ]]; then
  test "$(stat -c '%U:%G:%a' "$STAGE")" = root:root:700
  test ! -e "$STAGE/candidate" && test ! -L "$STAGE/candidate"
  install -m 0600 "$W/private" "$STAGE/candidate"
  install -m 0600 "$W/disk.json" "$STAGE/baseline.json"
  sha256sum "$SITE" > "$STAGE/site.sha"
  echo TRANSPORT_CANARY_STAGED
fi
echo PRIVATE_TLS_OFFLINE_PREFLIGHT_COMPLETE
echo NO_CADDY_RELOAD
echo NO_FIREWALL_CHANGE
echo NO_EMAIL_SENT
