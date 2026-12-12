#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Offline Caddy mirror only. No live config, firewall, TLS or runtime change.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" = 0
test "$(hostname -s)" = kairoseth-devops-01
ROOT="$(cd "$(dirname "$0")" && pwd)"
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
assert len(up)==2
assert all(x.get("upstreams")==[{"dial":"unix//etc/caddy/sites/.mail-owner-web.sock"}] for x in up),"PRIVATE_UPSTREAM_MISMATCH"
remote=[x["remote_ip"] for x in nodes if "remote_ip" in x]
assert remote==[{"ranges":["10.77.18.2/32"]}]*2,"PRIVATE_PEER_MISMATCH"
assert not any("dial" in x and x["dial"]!="unix//etc/caddy/sites/.mail-owner-web.sock" for x in nodes)
# Compare all original configuration, with server names normalized only by
# exact listen addresses and generated route groups renamed bijectively.
del s[new[0]]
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
assert normalize(a)==normalize(b),"UNRELATED_CADDY_CHANGE_DENIED"
print("EXACT_PRIVATE_TLS_LISTENER_ADAPTS")
print("PRIVATE_OWNER_PEER_AND_UPSTREAM_OK")
print("EXISTING_CADDY_CONFIG_PRESERVED")
PY
cmp -s "$SITE" "$W/live"
echo PRIVATE_TLS_OFFLINE_PREFLIGHT_COMPLETE
echo NO_CADDY_RELOAD
echo NO_FIREWALL_CHANGE
echo NO_EMAIL_SENT
