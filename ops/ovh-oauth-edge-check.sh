#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Read-only candidate topology checks. No creation, restart, reload or credentials.
set -Eeuo pipefail
export LC_ALL=C
test "$#" -eq 0
for c in docker timeout systemctl ss getent stat; do command -v "$c" >/dev/null || { echo "BLOCK: missing $c"; exit 1; }; done
EDGE=kairoseth-edge-caddy
SITES=/srv/kairoseth/edge/sites
test "$(timeout 10 docker inspect --format '{{.State.Running}}' "$EDGE")" = true
test "$(timeout 10 docker exec "$EDGE" id -u)" = 0 || { echo 'BLOCK: edge is not UID 0; review socket access'; exit 1; }
mounts="$(timeout 10 docker inspect --format '{{range .Mounts}}{{println .Source .Destination}}{{end}}' "$EDGE")"
grep -Fxq "$SITES /etc/caddy/sites" <<< "$mounts" || { echo 'BLOCK: expected sites mount not confirmed'; exit 1; }
test -d "$SITES"
echo 'EDGE_SOCKET_MOUNT_OK'
test -x /usr/lib/systemd/systemd-socket-proxyd || { echo 'BLOCK: expected socket-proxyd path missing'; exit 1; }
echo 'SOCKET_PROXY_BINARY_OK'
for p in "$SITES/.mail-manager-gateway.sock" "$SITES/mail-mcp.kairoseth.com.caddy" /opt/mail-manager-oauth /etc/mail-manager-oauth; do
  if [ -e "$p" ] || [ -L "$p" ]; then echo "BLOCK: existing candidate path $p"; exit 1; fi
done
for unit in mail-manager-oauth-gateway.service mail-manager-caddy-bridge.service mail-manager-caddy-bridge.socket; do
  load="$(timeout 5 systemctl show "$unit" -p LoadState --value 2>/dev/null || true)"
  test "$load" = not-found || { echo "BLOCK: candidate unit already exists or unknown: $unit"; exit 1; }
done
if getent passwd mail-manager-oauth >/dev/null; then echo 'BLOCK: candidate account already exists'; exit 1; fi
listeners="$(ss -H -ltn)"
if awk '$4 ~ /:18082$/{f=1} END{exit !f}' <<< "$listeners"; then echo 'BLOCK: port 18082 occupied'; exit 1; fi
echo 'NEW_SERVICE_BOUNDARY_OK'
# Confirm the exact original base and existing override exist without reading their content.
for p in "$HOME/smm-private-release/deploy/private/compose.yml" "$HOME/.smm-public-connection/realm-import.yml" "$HOME/.smm-private-staging/tls.crt"; do
  test -f "$p" || { echo 'BLOCK: historical issuer path changed; inspect separately'; exit 1; }
done
echo 'HISTORICAL_ISSUER_PATHS_PRESENT'
resolve4(){ timeout 10 getent ahostsv4 "$1" 2>/dev/null | awk '{print $1}' | sort -u; }
mail="$(resolve4 mail-mcp.kairoseth.com || true)"
social="$(resolve4 social.kairoseth.com || true)"
if [ -z "$mail" ]; then echo 'MAIL_DNS=unresolved_or_unavailable'
elif [ -n "$social" ] && [ "$mail" = "$social" ]; then echo 'MAIL_DNS=same_ipv4_set_as_social'
else echo 'MAIL_DNS=resolved_but_target_not_confirmed'; fi
echo 'MAIL_EDGE_CHECK_OK: inventory only; no deployment'
