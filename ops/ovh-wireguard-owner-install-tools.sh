#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Package-only gate. No peer, interface, firewall or Caddy configuration.
set -Eeuo pipefail
export LC_ALL=C
test "$(id -u)" = 0
test "$(hostname -s)" = kairoseth-devops-01
test ! -e /etc/wireguard/wg-mail-owner.conf
test ! -L /etc/wireguard/wg-mail-owner.conf
if ip link show wg-mail-owner >/dev/null 2>&1; then exit 1; fi
test -z "$(ss -H -lun 'sport = :51820')"
for u in mail-owner-web.service mail-owner-draft.socket mail-owner-caddy-bridge.socket mail-owner-dispatch.socket mail-manager-oauth-gateway.service; do
  systemctl is-active --quiet "$u"
done
test "$(cat /opt/mail-manager-commercial-dispatch-release/state)" = ACTIVE
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
BEFORE="$(sha256sum "$SITE")"
echo '=== PACKAGE PLAN ==='
apt-get -s --no-install-recommends install wireguard-tools
printf 'Install WireGuard tools only, without enabling a tunnel? Type INSTALL WG TOOLS: '
read -r answer </dev/tty
test "$answer" = 'INSTALL WG TOOLS'
apt-get --no-install-recommends install wireguard-tools
command -v wg
command -v wg-quick
wg --version
modinfo wireguard >/dev/null
test ! -e /etc/wireguard/wg-mail-owner.conf
if ip link show wg-mail-owner >/dev/null 2>&1; then exit 1; fi
test -z "$(ss -H -lun 'sport = :51820')"
test "$(sha256sum "$SITE")" = "$BEFORE"
for u in mail-owner-web.service mail-owner-draft.socket mail-owner-caddy-bridge.socket mail-owner-dispatch.socket mail-manager-oauth-gateway.service; do
  systemctl is-active --quiet "$u"
done
echo WIREGUARD_TOOLS_READY
echo NO_TUNNEL_CREATED
echo NO_FIREWALL_OR_CADDY_CHANGE_BY_OPERATOR
echo NO_EMAIL_SENT
