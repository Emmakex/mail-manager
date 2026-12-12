#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Persistent service worker, with exact resources and fail-closed start.
set -Eeuo pipefail
umask 077
export LC_ALL=C
R=/opt/mail-manager-wireguard-release
P=/run/mail-wg-owner-private
D=/var/lib/mail-manager-wireguard-stage
C=/opt/mail-manager-commercial-dispatch-release
CFG=/opt/mail-manager-owner-dispatch-candidate/config
IF=wg-mail-owner
T=mail_wg_owner_private
EDGE=kairoseth-edge-caddy
SITES=/srv/kairoseth/edge/sites
PUBLIC=$SITES/mail-mcp.kairoseth.com.caddy
SITE=$SITES/zz-mail-wireguard-owner.caddy
test "$(id -u)" = 0
test "$(hostname -s)" = kairoseth-devops-01
exec 9>/run/lock/mail-wireguard-owner.lock
flock -w 10 9
load_rules(){
  read -r WAN WANIP BR EDGEIP < "$P/network"
  UDP=(-i "$WAN" -d "$WANIP/32" -p udp --dport 51820 -m comment --comment mail-wg-owner-private-udp -j ACCEPT)
  NAT=(-i "$IF" -s 10.77.18.2/32 -d 10.77.18.1/32 -p tcp --dport 443 -m comment --comment mail-wg-owner-private-nat -j DNAT --to-destination "$EDGEIP:18443")
  FWD=(-i "$IF" -o "$BR" -s 10.77.18.2/32 -d "$EDGEIP/32" -p tcp --dport 18443 -m conntrack --ctstate NEW,ESTABLISHED --ctorigdst 10.77.18.1 --ctorigdstport 443 -m comment --comment mail-wg-owner-private-fwd -j ACCEPT)
  BACK=(-i "$BR" -o "$IF" -s "$EDGEIP/32" -d 10.77.18.2/32 -p tcp --sport 18443 -m conntrack --ctstate ESTABLISHED --ctorigdst 10.77.18.1 --ctorigdstport 443 -m comment --comment mail-wg-owner-private-back -j ACCEPT)
}
remove_rule(){
  local table="$1" chain="$2";shift 2
  if iptables -w 5 -t "$table" -C "$chain" "$@" >/dev/null 2>&1; then
    iptables -w 5 -t "$table" -D "$chain" "$@" || return 1
  fi
}
reload_edge(){
  timeout 40 docker exec "$EDGE" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile > "$P/caddy-validate.log" 2>&1 &&
  timeout 40 docker exec "$EDGE" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile > "$P/caddy-reload.log" 2>&1
}
case "${1:-}" in
--run)
  test "$(stat -c '%U:%G:%a' "$R")" = root:root:700
  test "$(cat "$R/access-state")" = ACTIVE
  test "$(cat "$C/state")" = ACTIVE
  (cd "$R"; sha256sum --check --status manifest.sha256; sha256sum --check --status service.sha256)
  cmp -s "$C/operator.sh" "$R/operator.private.sh"
  for f in "$PUBLIC" "$CFG/dispatch.caddy" "$CFG/approval.caddy"; do
    test -f "$f" && test ! -L "$f"
    cmp -s "$f" "$R/public.closed.caddy"
  done
  test "$(stat -c '%U:%G:%a' "$D")" = root:root:700
  for f in server.key server.pub mac.pub state; do
    test -f "$D/$f" && test ! -L "$D/$f"
    test "$(stat -c '%U:%G:%a' "$D/$f")" = root:root:600
  done
  test "$(cat "$D/state")" = STAGED
  test "$(wg pubkey < "$D/server.key")" = "$(cat "$D/server.pub")"
  test "$(sysctl -n net.ipv4.ip_forward)" = 1
  ufw status | grep -Fx 'Status: active'
  iptables -S FORWARD | grep -Fx -- '-P FORWARD DROP'
  for u in mail-owner-web.service mail-owner-draft.socket mail-owner-caddy-bridge.socket mail-owner-dispatch.socket mail-manager-oauth-gateway.service; do
    systemctl is-active --quiet "$u"
  done
  if test -f "$P/closed"; then
    rm -f "$P"/owns-{guard,link,site,forward,nat,udp} "$P/ready" "$P/network" "$P/closed"
  fi
  test ! -e "$P/network"
  if ip link show "$IF" >/dev/null 2>&1; then exit 1; fi
  if nft list table inet "$T" >/dev/null 2>&1; then exit 1; fi
  test -z "$(ss -H -lun 'sport = :51820')"
  test -z "$(iptables-save | grep mail-wg-owner-private || true)"
  if test -e "$SITE" || test -L "$SITE"; then
    test -f "$SITE" && test ! -L "$SITE" && cmp -s "$SITE" "$R/private.dispatch.caddy"
    touch "$P/owns-site"
  fi
  NET="$(python3 -I -B - "$R/wan" <<'PY'
import ipaddress,json,re,subprocess,sys
def ip(*a):
    return json.loads(subprocess.check_output(["ip","-j","-4",*a],text=True))
def docker(*a):
    return json.loads(subprocess.check_output(["docker",*a],text=True))[0]
wan,wanip=open(sys.argv[1]).read().split()
r=ip("route","get","1.1.1.1")[0]
assert (r["dev"],r["prefsrc"])==(wan,wanip)
assert ipaddress.IPv4Address(wanip).is_global
network=ipaddress.ip_network("10.77.18.0/30")
for row in ip("route","show","table","all"):
    dst=row.get("dst","default")
    if dst not in ("default","0.0.0.0/0"):
        assert not ipaddress.ip_network(dst,strict=False).overlaps(network)
edge=docker("inspect","kairoseth-edge-caddy")
net=docker("network","inspect","kairoseth-public-edge")
assert net["Driver"]=="bridge"
assert edge["State"]["Running"]
addr=edge["NetworkSettings"]["Networks"]["kairoseth-public-edge"]["IPAddress"]
ipaddress.IPv4Address(addr)
br=net.get("Options",{}).get("com.docker.network.bridge.name") or "br-"+net["Id"][:12]
assert ip("route","get",addr)[0]["dev"]==br
assert br!=wan and all(re.fullmatch(r"[a-zA-Z0-9_.-]{1,15}",v) for v in (br,wan))
print(wan,wanip,br,addr)
PY
)"
  printf '%s\n' "$NET" > "$P/network"
  load_rules
  cat > "$P/guard.nft" <<NFT
table inet $T {
  chain wg_input {
    type filter hook input priority -10; policy accept;
    iifname "$IF" drop
  }
  chain wg_forward {
    type filter hook forward priority -10; policy accept;
    iifname "$IF" oifname "$BR" ip saddr 10.77.18.2 ip daddr $EDGEIP tcp dport 18443 ct original ip daddr 10.77.18.1 ct original proto-dst 443 ct state { new, established } accept
    iifname "$IF" drop
    iifname "$BR" oifname "$IF" ip saddr $EDGEIP ip daddr 10.77.18.2 tcp sport 18443 ct original ip daddr 10.77.18.1 ct original proto-dst 443 ct state established accept
    oifname "$IF" drop
    ip daddr $EDGEIP tcp dport 18443 drop
  }
  chain wg_output {
    type filter hook output priority -10; policy accept;
    oifname "$IF" drop
    ip daddr $EDGEIP tcp dport 18443 drop
  }
}
NFT
  nft --check -f "$P/guard.nft"
  # Guard before opening the tunnel or publishing private routes.
  touch "$P/owns-guard"
  nft -f "$P/guard.nft"
  touch "$P/owns-link"
  ip link add dev "$IF" type wireguard
  wg set "$IF" private-key "$D/server.key" listen-port 51820 peer "$(cat "$D/mac.pub")" allowed-ips 10.77.18.2/32
  ip address add 10.77.18.1/30 dev "$IF"
  ip link set "$IF" up
  touch "$P/owns-forward"
  iptables -w 5 -I FORWARD 1 "${FWD[@]}"
  iptables -w 5 -I FORWARD 1 "${BACK[@]}"
  if ! test -f "$P/owns-site"; then
    tmp="$(mktemp "$SITES/.mail-wg-private.XXXXXXXX")"
    install -m 0644 "$R/private.dispatch.caddy" "$tmp"
    if ! ln "$tmp" "$SITE"; then rm -f "$tmp"; exit 1; fi
    touch "$P/owns-site"
    rm -f "$tmp"
  fi
  reload_edge
  cmp -s "$PUBLIC" "$R/public.closed.caddy"
  test "$(cat "$R/access-state")" = ACTIVE
  test "$(cat "$C/state")" = ACTIVE
  touch "$P/owns-nat"
  iptables -w 5 -t nat -I PREROUTING 1 "${NAT[@]}"
  touch "$P/owns-udp"
  iptables -w 5 -I INPUT 1 "${UDP[@]}"
  test "$(wg show "$IF" peers)" = "$(cat "$D/mac.pub")"
  test "$(wg show "$IF" listen-port)" = 51820
  nft list table inet "$T" > "$P/guard.active"
  touch "$P/ready"
  systemd-notify --ready --status="Private owner ingress active"
  flock -u 9
  # Stop and clean up rather than silently accepting changed network or rules.
  while sleep 10; do
    test "$(cat "$R/access-state")" = ACTIVE
    test "$(cat "$C/state")" = ACTIVE
    cmp -s "$SITE" "$R/private.dispatch.caddy"
    cmp -s "$PUBLIC" "$R/public.closed.caddy"
    test "$(docker inspect -f '{{(index .NetworkSettings.Networks "kairoseth-public-edge").IPAddress}}' "$EDGE")" = "$EDGEIP"
    test "$(wg show "$IF" peers)" = "$(cat "$D/mac.pub")"
    nft list table inet "$T" | cmp -s - "$P/guard.active"
    iptables -w 5 -C INPUT "${UDP[@]}"
    iptables -w 5 -t nat -C PREROUTING "${NAT[@]}"
    iptables -w 5 -C FORWARD "${FWD[@]}"
    iptables -w 5 -C FORWARD "${BACK[@]}"
  done
  ;;
--cleanup)
  test "$(stat -c '%U:%G:%a' "$P")" = root:root:700
  if ! test -f "$P/network"; then exit 0; fi
  load_rules
  rm -f "$P/ready"
  rc=0
  if test -f "$P/owns-udp"; then remove_rule filter INPUT "${UDP[@]}" || rc=1; fi
  if test -f "$P/owns-nat"; then remove_rule nat PREROUTING "${NAT[@]}" || rc=1; fi
  if test -f "$P/owns-link" && ip link show "$IF" >/dev/null 2>&1; then ip link del dev "$IF" || rc=1; fi
  if test -f "$P/owns-forward"; then
    remove_rule filter FORWARD "${FWD[@]}" || rc=1
    remove_rule filter FORWARD "${BACK[@]}" || rc=1
  fi
  if test -f "$P/owns-site"; then
    if test -f "$SITE" && test ! -L "$SITE" && cmp -s "$SITE" "$R/private.dispatch.caddy"; then
      rm -- "$SITE" || rc=1
      reload_edge || rc=1
    elif test -e "$SITE" || test -L "$SITE"; then
      rc=1
    fi
  fi
  if test "$rc" = 0 && test -f "$P/owns-guard"; then
    if ip link show "$IF" >/dev/null 2>&1 || test -e "$SITE"; then rc=1
    elif nft list table inet "$T" >/dev/null 2>&1; then nft delete table inet "$T" || rc=1; fi
  fi
  if test "$rc" = 0; then
    echo WG_OWNER_PRIVATE_ROLLBACK_COMPLETE
    touch "$P/closed"
  else echo WG_OWNER_PRIVATE_RECONCILE_REQUIRED >&2; fi
  exit "$rc"
  ;;
*) exit 2;;
esac
