#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Temporary ping-only WireGuard pilot. No persistent firewall or Caddy edits.
set -Eeuo pipefail
umask 077
export LC_ALL=C
D=/var/lib/mail-manager-wireguard-stage
P=/run/mail-wireguard-owner-pilot
IF=wg-mail-owner
T=mail_wg_owner_pilot
UNIT=mail-wg-owner-pilot
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
test "$(id -u)" = 0
test "$(hostname -s)" = kairoseth-devops-01
exec 9>/run/lock/mail-wireguard-owner.lock
flock -w 10 9
load_rules(){
  read -r WAN WANIP < "$P/wan"
  OUTER=(-i "$WAN" -d "$WANIP/32" -p udp --dport 51820 -m comment --comment mail-wg-owner-pilot-udp -j ACCEPT)
  PING=(-i "$IF" -s 10.77.18.2/32 -d 10.77.18.1/32 -p icmp --icmp-type echo-request -m comment --comment mail-wg-owner-pilot-ping -j ACCEPT)
}
remove_rule(){
  if iptables -w 5 -C INPUT "$@" >/dev/null 2>&1; then
    iptables -w 5 -D INPUT "$@" || return 1
  fi
}
case "${1:---launch}" in
--launch)
  test ! -e "$P" && test ! -L "$P"
  test "$(cat "$D/state")" = STAGED
  test "$(stat -c '%U:%G:%a' "$D")" = root:root:700
  for f in server.key server.pub mac.pub state; do
    test -f "$D/$f" && test ! -L "$D/$f"
    test "$(stat -c '%U:%G:%a' "$D/$f")" = root:root:600
  done
  test "$(wg pubkey < "$D/server.key")" = "$(cat "$D/server.pub")"
  test "$(cat "$D/server.pub")" != "$(cat "$D/mac.pub")"
  test "$(cat /opt/mail-manager-commercial-dispatch-release/state)" = ACTIVE
  cmp -s "$SITE" /opt/mail-manager-owner-dispatch-candidate/config/dispatch.caddy
  test "$(systemctl is-active ufw.service)" = active
  iptables -S FORWARD | grep -Fx -- '-P FORWARD DROP'
  iptables -S DOCKER-USER >/dev/null
  if ip link show "$IF" >/dev/null 2>&1; then exit 1; fi
  if nft list table inet "$T" >/dev/null 2>&1; then exit 1; fi
  test -z "$(ss -H -lun 'sport = :51820')"
  for u in mail-owner-web.service mail-owner-draft.socket mail-owner-caddy-bridge.socket mail-owner-dispatch.socket mail-manager-oauth-gateway.service; do
    systemctl is-active --quiet "$u"
  done
  # Route lookup is local; no connection to the reference address.
  WAN_INFO="$(python3 -I -B - <<'PY'
import ipaddress,json,re,subprocess
def ip(*a):
    return json.loads(subprocess.check_output(["ip","-j","-4",*a],text=True))
n=ipaddress.ip_network("10.77.18.0/30")
for r in ip("route","show","table","all"):
    d=r.get("dst","default")
    if d not in ("default","0.0.0.0/0"):
        assert not ipaddress.ip_network(d,strict=False).overlaps(n),"ROUTE_OVERLAP"
r=ip("route","get","1.1.1.1")[0]
dev=r["dev"]; addr=ipaddress.IPv4Address(r["prefsrc"])
assert addr.is_global and re.fullmatch(r"[a-zA-Z0-9_.-]{1,15}",dev)
assert any(x.get("local")==str(addr) for i in ip("addr","show","dev",dev) for x in i.get("addr_info",[]))
print(dev,str(addr))
PY
)"
  printf 'Start isolated 45-minute ping-only WireGuard pilot? Type START WG PILOT: '
  read -r answer </dev/tty
  test "$answer" = 'START WG PILOT'
  mkdir -m 0700 "$P"
  install -m 0700 "$0" "$P/operator.sh"
  printf '%s\n' "$WAN_INFO" > "$P/wan"
  sha256sum "$SITE" > "$P/site.sha"
  cat > "$P/guard.nft" <<'NFT'
table inet mail_wg_owner_pilot {
  chain wg_input {
    type filter hook input priority -10; policy accept;
    iifname "wg-mail-owner" ip saddr 10.77.18.2 ip daddr 10.77.18.1 icmp type echo-request accept
    iifname "wg-mail-owner" drop
  }
  chain wg_forward {
    type filter hook forward priority -10; policy accept;
    iifname "wg-mail-owner" drop
    oifname "wg-mail-owner" drop
  }
  chain wg_output {
    type filter hook output priority -10; policy accept;
    oifname "wg-mail-owner" ip saddr 10.77.18.1 ip daddr 10.77.18.2 icmp type echo-reply accept
    oifname "wg-mail-owner" drop
  }
}
NFT
  nft --check -f "$P/guard.nft"
  load_rules
  if iptables -w 5 -C INPUT "${OUTER[@]}" >/dev/null 2>&1; then exit 1; fi
  if iptables -w 5 -C INPUT "${PING[@]}" >/dev/null 2>&1; then exit 1; fi
  # systemd owns runtime and cleanup; releasing the lock allows the worker in.
  flock -u 9
  systemd-run --unit="$UNIT" --property=Type=exec \
    --property=RuntimeMaxSec=45min --property=TimeoutStopSec=20s \
    --property="ExecStopPost=/bin/bash $P/operator.sh --cleanup" \
    /bin/bash "$P/operator.sh" --run
  for i in {1..15}; do
    if test -f "$P/ready" && systemctl is-active --quiet "$UNIT.service"; then
      echo WG_PING_ONLY_PILOT_ACTIVE
      echo ROLLBACK_AUTOMATIC_45_MIN
      echo NO_CADDY_CHANGE
      echo NO_EMAIL_SENT
      exit 0
    fi
    sleep 1
  done
  echo PILOT_NOT_CONFIRMED_INSPECT_SYSTEMD
  exit 1
  ;;
--run)
  test "$(stat -c '%U:%G:%a' "$P")" = root:root:700
  test "$(cat "$D/state")" = STAGED
  if ip link show "$IF" >/dev/null 2>&1; then exit 1; fi
  if nft list table inet "$T" >/dev/null 2>&1; then exit 1; fi
  test -z "$(ss -H -lun 'sport = :51820')"
  load_rules
  if iptables -w 5 -C INPUT "${OUTER[@]}" >/dev/null 2>&1; then exit 1; fi
  if iptables -w 5 -C INPUT "${PING[@]}" >/dev/null 2>&1; then exit 1; fi
  # Mark only the resources reserved for this exact pilot, before creation.
  touch "$P/owns-guard"
  nft -f "$P/guard.nft"
  touch "$P/owns-ping"
  iptables -w 5 -I INPUT 1 "${PING[@]}"
  touch "$P/owns-link"
  ip link add dev "$IF" type wireguard
  wg set "$IF" private-key "$D/server.key" listen-port 51820 peer "$(cat "$D/mac.pub")" allowed-ips 10.77.18.2/32
  ip address add 10.77.18.1/30 dev "$IF"
  ip link set "$IF" up
  touch "$P/owns-udp"
  iptables -w 5 -I INPUT 1 "${OUTER[@]}"
  test "$(wg show "$IF" peers)" = "$(cat "$D/mac.pub")"
  test "$(wg show "$IF" listen-port)" = 51820
  nft list table inet "$T" >/dev/null
  iptables -w 5 -C INPUT "${OUTER[@]}"
  iptables -w 5 -C INPUT "${PING[@]}"
  sha256sum --check --status "$P/site.sha"
  touch "$P/ready"
  echo WG_PING_ONLY_READY
  flock -u 9
  exec sleep infinity
  ;;
--cleanup)
  test "$(stat -c '%U:%G:%a' "$P")" = root:root:700
  load_rules
  rm -f "$P/ready"
  rc=0
  if test -f "$P/owns-udp"; then remove_rule "${OUTER[@]}" || rc=1; fi
  if test -f "$P/owns-link" && ip link show "$IF" >/dev/null 2>&1; then
    ip link del dev "$IF" || rc=1
  fi
  if test -f "$P/owns-ping"; then remove_rule "${PING[@]}" || rc=1; fi
  # Leave the guard in place if interface deletion failed.
  if test -f "$P/owns-guard" && nft list table inet "$T" >/dev/null 2>&1; then
    if ip link show "$IF" >/dev/null 2>&1; then rc=1
    else nft delete table inet "$T" || rc=1; fi
  fi
  if test "$rc" = 0; then echo WG_PILOT_ROLLBACK_COMPLETE; touch "$P/closed"
  else echo WG_PILOT_RECONCILE_REQUIRED >&2; fi
  exit "$rc"
  ;;
*) exit 2;;
esac
