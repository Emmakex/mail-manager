#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# 45-minute HTTPS transport canary. Static response only; no owner/mail upstream.
set -Eeuo pipefail
umask 077
export LC_ALL=C
P=/run/mail-wireguard-https-pilot
OLD=/run/mail-wireguard-owner-pilot
D=/var/lib/mail-manager-wireguard-stage
IF=wg-mail-owner
T=mail_wg_https_pilot
UNIT=mail-wg-https-pilot
EDGE=kairoseth-edge-caddy
SITES=/srv/kairoseth/edge/sites
SITE=$SITES/zz-mail-wireguard-owner.caddy
test "$(id -u)" = 0
test "$(hostname -s)" = kairoseth-devops-01
exec 9>/run/lock/mail-wireguard-owner.lock
flock -w 10 9
load_rules(){
  read -r WAN WANIP BR EDGEIP < "$P/network"
  UDP=(-i "$WAN" -d "$WANIP/32" -p udp --dport 51820 -m comment --comment mail-wg-https-pilot-udp -j ACCEPT)
  NAT=(-i "$IF" -s 10.77.18.2/32 -d 10.77.18.1/32 -p tcp --dport 443 -m comment --comment mail-wg-https-pilot-nat -j DNAT --to-destination "$EDGEIP:18443")
  FWD=(-i "$IF" -o "$BR" -s 10.77.18.2/32 -d "$EDGEIP/32" -p tcp --dport 18443 -m conntrack --ctstate NEW,ESTABLISHED --ctorigdst 10.77.18.1 --ctorigdstport 443 -m comment --comment mail-wg-https-pilot-fwd -j ACCEPT)
  BACK=(-i "$BR" -o "$IF" -s "$EDGEIP/32" -d 10.77.18.2/32 -p tcp --sport 18443 -m conntrack --ctstate ESTABLISHED --ctorigdst 10.77.18.1 --ctorigdstport 443 -m comment --comment mail-wg-https-pilot-back -j ACCEPT)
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
case "${1:---launch}" in
--launch)
  test ! -e "$P" && test ! -L "$P"
  test -f "$OLD/closed"
  test "$(cat "$D/state")" = STAGED
  test "$(stat -c '%U:%G:%a' "$D")" = root:root:700
  for f in server.key server.pub mac.pub state; do
    test -f "$D/$f" && test ! -L "$D/$f"
    test "$(stat -c '%U:%G:%a' "$D/$f")" = root:root:600
  done
  test "$(wg pubkey < "$D/server.key")" = "$(cat "$D/server.pub")"
  test ! -e "$SITE" && test ! -L "$SITE"
  test "$(sysctl -n net.ipv4.ip_forward)" = 1
  test "$(systemctl is-active ufw.service)" = active
  iptables -S FORWARD | grep -Fx -- '-P FORWARD DROP'
  if ip link show "$IF" >/dev/null 2>&1; then exit 1; fi
  if nft list table inet "$T" >/dev/null 2>&1; then exit 1; fi
  test -z "$(ss -H -lun 'sport = :51820')"
  test -z "$(iptables-save | grep mail-wg-https-pilot || true)"
  NET="$(python3 -I -B - "$OLD/wan" <<'PY'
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
  printf 'Start 45-minute HTTPS transport-only canary (no mail routes)? Type START WG HTTPS PILOT: '
  read -r answer </dev/tty
  test "$answer" = 'START WG HTTPS PILOT'
  mkdir -m 0700 "$P"
  install -m 0700 "$0" "$P/operator.sh"
  printf '%s\n' "$NET" > "$P/network"
  bash "$(dirname "$0")/ovh-wireguard-private-tls-preflight.sh" --transport-only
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
  sha256sum "$P/candidate" > "$P/candidate.sha"
  flock -u 9
  systemd-run --unit="$UNIT" --property=Type=exec \
    --property=RuntimeMaxSec=45min --property=TimeoutStopSec=120s \
    --property="ExecStopPost=/bin/bash $P/operator.sh --cleanup" \
    /bin/bash "$P/operator.sh" --run
  for i in {1..100}; do
    if test -f "$P/ready" && systemctl is-active --quiet "$UNIT.service"; then
      echo WG_HTTPS_TRANSPORT_PILOT_ACTIVE
      echo NO_MAIL_UPSTREAM
      echo ROLLBACK_AUTOMATIC_45_MIN
      echo NO_EMAIL_SENT
      exit 0
    fi
    if systemctl is-failed --quiet "$UNIT.service"; then break; fi
    sleep 1
  done
  echo PILOT_NOT_CONFIRMED_INSPECT_SYSTEMD
  exit 1
  ;;
--run)
  test "$(stat -c '%U:%G:%a' "$P")" = root:root:700
  test -f "$OLD/closed"
  test "$(cat "$D/state")" = STAGED
  sha256sum --check --status "$P/site.sha"
  sha256sum --check --status "$P/candidate.sha"
  test ! -e "$SITE" && test ! -L "$SITE"
  if ip link show "$IF" >/dev/null 2>&1; then exit 1; fi
  if nft list table inet "$T" >/dev/null 2>&1; then exit 1; fi
  test -z "$(ss -H -lun 'sport = :51820')"
  test -z "$(iptables-save | grep mail-wg-https-pilot || true)"
  load_rules
  timeout 20 docker exec "$EDGE" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$P/recheck.json" 2> "$P/recheck.err"
  timeout 10 docker exec "$EDGE" wget -qO- http://127.0.0.1:2019/config/ > "$P/recheck-runtime.json"
  python3 -I -B - "$P" <<'PY'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1])
a,b,c=[json.loads((p/f).read_text()) for f in ("baseline.json","recheck.json","recheck-runtime.json")]
assert a==b==c,"CADDY_BASELINE_CHANGED"
PY
  # Firewall first. The canary itself is static and requires the exact peer.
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
  # Atomic no-overwrite publication, only the new site file.
  tmp="$(mktemp "$SITES/.mail-wg-canary.XXXXXXXX")"
  install -m 0644 "$P/candidate" "$tmp"
  if ! ln "$tmp" "$SITE"; then rm -f "$tmp"; exit 1; fi
  touch "$P/owns-site"
  rm -f "$tmp"
  reload_edge
  sha256sum --check --status "$P/site.sha"
  touch "$P/owns-nat"
  iptables -w 5 -t nat -I PREROUTING 1 "${NAT[@]}"
  touch "$P/owns-udp"
  iptables -w 5 -I INPUT 1 "${UDP[@]}"
  test "$(wg show "$IF" peers)" = "$(cat "$D/mac.pub")"
  nft list table inet "$T" >/dev/null
  iptables -w 5 -C INPUT "${UDP[@]}"
  iptables -w 5 -t nat -C PREROUTING "${NAT[@]}"
  iptables -w 5 -C FORWARD "${FWD[@]}"
  iptables -w 5 -C FORWARD "${BACK[@]}"
  touch "$P/ready"
  flock -u 9
  exec sleep infinity
  ;;
--cleanup)
  test "$(stat -c '%U:%G:%a' "$P")" = root:root:700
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
    if test -f "$SITE" && test ! -L "$SITE" && cmp -s "$SITE" "$P/candidate"; then
      rm -- "$SITE" || rc=1
      reload_edge || rc=1
    else
      rc=1
    fi
  fi
  if test "$rc" = 0 && test -f "$P/owns-guard"; then
    if ip link show "$IF" >/dev/null 2>&1 || test -e "$SITE"; then rc=1
    elif nft list table inet "$T" >/dev/null 2>&1; then nft delete table inet "$T" || rc=1; fi
  fi
  if test "$rc" = 0; then
    echo WG_HTTPS_PILOT_ROLLBACK_COMPLETE
    touch "$P/closed"
  else echo WG_HTTPS_PILOT_RECONCILE_REQUIRED >&2; fi
  exit "$rc"
  ;;
*) exit 2;;
esac
