#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Reproduce Caddy's full-config delta in a private container temp mirror.
# No live config writes, reloads, sockets, services, or actual owner IP.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
REF="$1"
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT
trap 'printf "EDGE_DIAGNOSTIC_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
EDGE=kairoseth-edge-caddy
LIVE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
sudo -v
for s in mail-owner-web.service mail-owner-draft.socket mail-manager-oauth-gateway.service mail-manager-caddy-bridge.socket mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket; do systemctl is-active --quiet "$s";done
test "$(systemctl show mail-owner-web.service -p Environment --value)" = 'NODE_ENV=production MAIL_OWNER_APPROVAL_ENABLED=0'
for u in mail-owner-approval.socket mail-owner-caddy-bridge.socket mail-owner-caddy-bridge.service;do test "$(systemctl show "$u" -p LoadState --value)" = not-found;done
sudo test ! -e /run/mail-owner-approval.sock
sudo test ! -e /srv/kairoseth/edge/sites/.mail-owner-web.sock
sudo cat "$LIVE" > "$WORK/live"
test "$(sha256sum "$WORK/live" | cut -d' ' -f1)" = 3bca3e6e064b07ed59668c95b5dba2dfbcadcd050e71c7ae310d2d34f952c026
echo ROLLBACK_STATE_VERIFIED
for f in owner_edge_candidate.py owner_edge_restricted.py owner_edge_diagnostic.py mail-owner-routes.caddy.example;do git show "$REF:ops/$f" > "$WORK/$f";done
# Synthetic public IPv4 is used only in offline adaptation. No real peer allowed.
python3 -B "$WORK/owner_edge_restricted.py" generate "$WORK/live" "$WORK/mail-owner-routes.caddy.example" 8.8.8.8 "$WORK/candidate"
sudo timeout 20 docker exec "$EDGE" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$WORK/before" 2> "$WORK/adapt.stderr"
sudo timeout 10 docker exec "$EDGE" wget -qO- http://127.0.0.1:2019/config/ > "$WORK/runtime"
python3 - "$WORK/before" "$WORK/runtime" <<'PY'
import json,sys
assert json.load(open(sys.argv[1]))==json.load(open(sys.argv[2]))
print("RUNNING_CADDY_CONFIG_MATCHES_DISK")
PY
# Copy the configuration into a mode-0700 directory INSIDE the edge
# container, outside the live import glob. Rewrite only the known import.
# The resulting mirror must adapt identically before replacing its own site.
if ! sudo timeout 60 docker exec -i "$EDGE" sh -eu -c '
  umask 077
  tmp="$(mktemp -d /tmp/mail-edge-diagnostic.XXXXXXXX)"
  trap '\''rm -rf -- "$tmp"'\'' EXIT
  mkdir "$tmp/sites"
  test "$(grep -Ec "^[[:space:]]*import[[:space:]]+/etc/caddy/sites/\\*\\.caddy[[:space:]]*$" /etc/caddy/Caddyfile)" = 1
  sed "s@/etc/caddy/sites/\\*\\.caddy@$tmp/sites/*.caddy@" /etc/caddy/Caddyfile > "$tmp/Caddyfile"
  for f in /etc/caddy/sites/*.caddy;do test -f "$f";cp "$f" "$tmp/sites/";done
  caddy adapt --config "$tmp/Caddyfile" --adapter caddyfile > "$tmp/before.json"
  cat > "$tmp/sites/mail-mcp.kairoseth.com.caddy"
  caddy adapt --config "$tmp/Caddyfile" --adapter caddyfile > "$tmp/after.json"
  printf "["
  cat "$tmp/before.json"
  printf ","
  cat "$tmp/after.json"
  printf "]\n"
' < "$WORK/candidate" > "$WORK/mirror-pair" 2> "$WORK/mirror.stderr";then
  echo PRIVATE_MIRROR_ADAPT_FAILED
  exit 1
fi
python3 -B "$WORK/owner_edge_diagnostic.py" "$WORK/before" "$WORK/mirror-pair"
sudo cmp "$WORK/live" "$LIVE"
sudo test ! -e /run/mail-owner-approval.sock
code="$(curl --noproxy '*' --proto '=https' -sS --max-time 10 -o /dev/null -w '%{http_code}' 'https://mail-mcp.kairoseth.com/owner/review?draftId=12345678-1234-4234-8234-123456789abc')"
case "$code" in 403|404) ;; *) exit 1;;esac
echo NO_SERVICE_CHANGE
echo NO_CADDY_RELOAD
echo NO_PUBLIC_ROUTE
echo NO_EMAIL_SENT
