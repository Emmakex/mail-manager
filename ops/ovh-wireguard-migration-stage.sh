#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Stage migration artifacts only. No Caddy reload, operator replacement or writes to mail data.
set -Eeuo pipefail
umask 077
export LC_ALL=C
ROOT="$(cd "$(dirname "$0")" && pwd)"
P=/run/mail-wireguard-https-pilot
SITES=/srv/kairoseth/edge/sites
SITE=$SITES/mail-mcp.kairoseth.com.caddy
C=/opt/mail-manager-owner-dispatch-candidate/config
D=/opt/mail-manager-commercial-dispatch-release
DEST=/opt/mail-manager-wireguard-release
EDGE=kairoseth-edge-caddy
test "$(id -u)" = 0
test "$(hostname -s)" = kairoseth-devops-01
exec 8>/run/lock/mail-commercial-pdf-pilot.lock
flock -n 8
exec 9>/run/lock/mail-wireguard-owner.lock
flock -n 9
test ! -e "$DEST" && test ! -L "$DEST"
test -f "$P/closed"
test "$(cat "$D/state")" = ACTIVE
test "$(git hash-object "$D/operator.sh")" = ab9420140b5d6d829925c570c08c510db3757010
cmp -s "$SITE" "$C/dispatch.caddy"
sha256sum --check --status "$P/site.sha"
test ! -e "$SITES/zz-mail-wireguard-owner.caddy"
if ip link show wg-mail-owner >/dev/null 2>&1; then exit 1; fi
if nft list table inet mail_wg_https_pilot >/dev/null 2>&1; then exit 1; fi
test -z "$(iptables-save | grep -E 'mail-wg-https-pilot|mail-wg-owner-pilot' || true)"
test -z "$(ss -H -lun 'sport = :51820')"
for u in mail-owner-web.service mail-owner-draft.socket mail-owner-caddy-bridge.socket mail-owner-dispatch.socket mail-manager-oauth-gateway.service; do
  systemctl is-active --quiet "$u"
done
W="$(mktemp -d)"
trap 'rm -rf -- "$W"' EXIT
mkdir "$W/candidates"
python3 -I -B "$ROOT/owner_wireguard_migration_profiles.py" "$C/dispatch.caddy" "$C/approval.caddy" "$D/operator.sh" "$W/candidates"
bash -n "$W/candidates/operator.private.sh"
timeout 20 docker exec "$EDGE" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$W/original.json" 2> "$W/adapt.err"
timeout 10 docker exec "$EDGE" wget -qO- http://127.0.0.1:2019/config/ > "$W/runtime.json"
python3 -I -B - "$W" <<'PY'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1])
assert json.loads((p/"original.json").read_text())==json.loads((p/"runtime.json").read_text()),"RUNTIME_DISK_MISMATCH"
print("RUNNING_CONFIG_MATCHES_DISK")
PY
# Generate a complete three-way mirror, isolated from the live import glob.
# Send only the two candidate fragments as a tar stream; no real runtime data leaves OVH.
tar -C "$W/candidates" -cf - public.closed.caddy private.dispatch.caddy |
timeout 60 docker exec -i "$EDGE" sh -eu -c '
  umask 077
  tmp="$(mktemp -d /tmp/mail-wg-migration.XXXXXXXX)"
  trap '"'"'rm -rf -- "$tmp"'"'"' EXIT
  mkdir "$tmp/sites" "$tmp/input"
  tar -xf - -C "$tmp/input"
  test "$(grep -Ec "^[[:space:]]*import[[:space:]]+/etc/caddy/sites/\*\.caddy[[:space:]]*$" /etc/caddy/Caddyfile)" = 1
  sed "s@/etc/caddy/sites/\*\.caddy@$tmp/sites/*.caddy@" /etc/caddy/Caddyfile > "$tmp/Caddyfile"
  for f in /etc/caddy/sites/*.caddy;do test -f "$f";cp "$f" "$tmp/sites/";done
  caddy adapt --config "$tmp/Caddyfile" --adapter caddyfile > "$tmp/original.json"
  cp "$tmp/input/public.closed.caddy" "$tmp/sites/mail-mcp.kairoseth.com.caddy"
  caddy adapt --config "$tmp/Caddyfile" --adapter caddyfile > "$tmp/closed.json"
  cp "$tmp/input/private.dispatch.caddy" "$tmp/sites/zz-mail-wireguard-owner.caddy"
  caddy adapt --config "$tmp/Caddyfile" --adapter caddyfile > "$tmp/combined.json"
  printf "["
  cat "$tmp/original.json"; printf ","
  cat "$tmp/closed.json"; printf ","
  cat "$tmp/combined.json"; printf "]\n"
' > "$W/triple.json" 2> "$W/mirror.err"
python3 -I -B - "$W" <<'PY'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1])
orig,closed,combined=json.loads((p/"triple.json").read_text())
assert orig==json.loads((p/"original.json").read_text()),"MIRROR_BASELINE_MISMATCH"
(p/"closed.json").write_text(json.dumps(closed))
(p/"disk.json").write_text(json.dumps(closed))
(p/"mirror.json").write_text(json.dumps([closed,combined]))
def find_host(c):
    rs=[r for s in c["apps"]["http"]["servers"].values() for r in s.get("routes",[]) if r.get("match")==[{"host":["mail-mcp.kairoseth.com"]}]]
    assert len(rs)==1
    return rs[0]
def walk(x):
    if isinstance(x,dict):
        yield x
        for v in x.values():yield from walk(v)
    elif isinstance(x,list):
        for v in x:yield from walk(v)
a,b=map(find_host,(orig,closed))
old=[x for x in walk(a) if x.get("handler")=="reverse_proxy" and x.get("upstreams")==[{"dial":"unix//etc/caddy/sites/.mail-manager-gateway.sock"}]]
new=[x for x in walk(b) if x.get("handler")=="reverse_proxy"]
assert len(old)==1 and new==old,"PUBLIC_MCP_FALLBACK_CHANGED"
assert not any("remote_ip" in x for x in walk(b))
denies=[x for x in walk(b) if x.get("match")==[{"path":["/owner","/owner/*"]}]]
assert len(denies)==1
assert any(x.get("handler")=="static_response" and str(x.get("status_code"))=="404" for x in walk(denies[0]))
assert all(x.get("handler") in ("subroute","static_response","reverse_proxy") for x in walk(b) if "handler" in x)
print("PUBLIC_OWNER_DENIED_MCP_FALLBACK_IDENTICAL")
PY
python3 -I -B "$ROOT/owner_edge_restricted.py" compare "$W/original.json" "$W/closed.json"
# Apply the same certified private-listener/full-config comparator to the new public-only baseline.
export MODE=--owner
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
# Recheck live files and runtime before publishing root-only candidates.
cmp -s "$SITE" "$C/dispatch.caddy"
sha256sum --check --status "$P/site.sha"
test "$(git hash-object "$D/operator.sh")" = ab9420140b5d6d829925c570c08c510db3757010
test ! -e "$DEST" && test ! -L "$DEST"
mkdir -m 0700 "$DEST"
install -m 0600 "$C/dispatch.caddy" "$DEST/original.dispatch.caddy"
install -m 0600 "$C/approval.caddy" "$DEST/original.approval.caddy"
install -m 0700 "$D/operator.sh" "$DEST/original.operator.sh"
for f in public.closed.caddy private.dispatch.caddy private.approval.caddy; do
  install -m 0600 "$W/candidates/$f" "$DEST/$f"
done
install -m 0700 "$W/candidates/operator.private.sh" "$DEST/operator.private.sh"
(
  cd "$DEST"
  sha256sum original.dispatch.caddy original.approval.caddy original.operator.sh \
    public.closed.caddy private.dispatch.caddy private.approval.caddy operator.private.sh > manifest.sha256
)
printf '%s\n' STAGED > "$DEST/access-state"
echo PRIVATE_MIGRATION_STAGED
echo NO_CADDY_RELOAD
echo NO_FIREWALL_CHANGE
echo NO_OPERATOR_REPLACEMENT
echo NO_EMAIL_SENT
