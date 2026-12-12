#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Stage one exact peer. No network interface, firewall, Caddy, SMTP or activation.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" = 0
test "$(hostname -s)" = kairoseth-devops-01
D=/var/lib/mail-manager-wireguard-stage
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
test ! -e "$D" && test ! -L "$D"
test ! -e /etc/wireguard/wg-mail-owner.conf
test ! -L /etc/wireguard/wg-mail-owner.conf
if ip link show wg-mail-owner >/dev/null 2>&1; then exit 1; fi
test -z "$(ss -H -lun 'sport = :51820')"
test "$(cat /opt/mail-manager-commercial-dispatch-release/state)" = ACTIVE
cmp -s "$SITE" /opt/mail-manager-owner-dispatch-candidate/config/dispatch.caddy
for u in mail-owner-web.service mail-owner-draft.socket mail-owner-caddy-bridge.socket mail-owner-dispatch.socket mail-manager-oauth-gateway.service; do
  systemctl is-active --quiet "$u"
done
BEFORE="$(sha256sum "$SITE")"
printf 'Paste ONLY the Mac WireGuard PUBLIC key: '
read -r peer </dev/tty
printf '%s' "$peer" | python3 -I -B -c 'import sys,base64; s=sys.stdin.read(); k=base64.b64decode(s,validate=True); assert len(k)==32 and any(k) and base64.b64encode(k).decode()==s'
printf 'Stage one peer without activating it? Type STAGE MAC PEER: '
read -r answer </dev/tty
test "$answer" = 'STAGE MAC PEER'
exec 9>/run/lock/mail-wireguard-owner.lock
flock -n 9
test ! -e "$D" && test ! -L "$D"
mkdir -m 0700 "$D"
# Fail closed on partial staging; do not overwrite or regenerate an existing key.
printf '%s\n' STAGING > "$D/state"
wg genkey > "$D/server.key"
wg pubkey < "$D/server.key" > "$D/server.pub"
test "$(cat "$D/server.pub")" != "$peer"
printf '%s\n' "$peer" > "$D/mac.pub"
{
  printf '[Interface]\nPrivateKey = '
  cat "$D/server.key"
  printf 'Address = 10.77.18.1/30\nListenPort = 51820\n\n[Peer]\nPublicKey = %s\nAllowedIPs = 10.77.18.2/32\n' "$peer"
} > "$D/wg-mail-owner.conf"
test "$(stat -c '%U:%G:%a' "$D")" = root:root:700
for p in server.key server.pub mac.pub wg-mail-owner.conf state; do
  test "$(stat -c '%U:%G:%a' "$D/$p")" = root:root:600
done
test "$(sha256sum "$SITE")" = "$BEFORE"
test -z "$(ss -H -lun 'sport = :51820')"
if ip link show wg-mail-owner >/dev/null 2>&1; then exit 1; fi
printf '%s\n' STAGED > "$D/state"
echo SERVER_PUBLIC_KEY
cat "$D/server.pub"
echo MAC_PEER_STAGED
echo NO_TUNNEL_CREATED
echo NO_FIREWALL_OR_CADDY_CHANGE
echo NO_EMAIL_SENT
