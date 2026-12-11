#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Read-only edge inventory and candidate adaptation; NO service changes.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
REF="$1"
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT
trap 'printf "OWNER_EDGE_PREFLIGHT_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
EDGE=kairoseth-edge-caddy
SITES=/srv/kairoseth/edge/sites
LIVE="$SITES/mail-mcp.kairoseth.com.caddy"
URL=https://mail-mcp.kairoseth.com
sudo -v
for s in mail-owner-web.service mail-owner-draft.socket mail-manager-oauth-gateway.service mail-manager-caddy-bridge.socket mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket; do
  systemctl is-active --quiet "$s"
done
test "$(systemctl show mail-owner-web.service -p Environment --value)" = 'NODE_ENV=production MAIL_OWNER_APPROVAL_ENABLED=0'
test "$(sudo ss -H -ltn 'sport = :18084' | awk '{print $4}')" = 127.0.0.1:18084
for u in mail-owner-approval.socket mail-owner-caddy-bridge.socket mail-owner-caddy-bridge.service; do
  test "$(systemctl show "$u" -p LoadState --value)" = not-found
done
for p in /run/mail-owner-approval.sock "$SITES/.mail-owner-web.sock"; do sudo test ! -e "$p"; sudo test ! -L "$p"; done
echo EXISTING_PRIVATE_SERVICES_AND_DISABLED_APPROVAL_OK
test "$(sudo timeout 10 docker inspect --format '{{.State.Running}}' "$EDGE")" = true
test "$(sudo timeout 10 docker exec "$EDGE" id -u)" = 0
mounts="$(sudo timeout 10 docker inspect --format '{{range .Mounts}}{{println .Source .Destination}}{{end}}' "$EDGE")"
grep -Fxq "$SITES /etc/caddy/sites" <<< "$mounts"
test -x /usr/lib/systemd/systemd-socket-proxyd
sudo test ! -L "$LIVE"
test "$(sudo stat -c '%F:%U' "$LIVE")" = 'regular file:root'
test "$(sudo stat -c '%F:%a:%U:%G' "$SITES/.mail-manager-gateway.sock")" = 'socket:600:root:root'
echo EDGE_ROOT_UID_AND_SOCKET_MOUNT_OK
printf 'EDGE_NETWORK_MODE='
sudo timeout 10 docker inspect --format '{{.HostConfig.NetworkMode}}' "$EDGE"
printf 'EDGE_HTTPS_BINDINGS='
sudo timeout 10 docker inspect --format '{{json (index .NetworkSettings.Ports "443/tcp")}}' "$EDGE"
printf 'CADDY_VERSION='
sudo timeout 10 docker exec "$EDGE" caddy version
sudo cat "$LIVE" > "$WORK/live"
sudo timeout 10 docker exec "$EDGE" cat /etc/caddy/sites/mail-mcp.kairoseth.com.caddy > "$WORK/container"
cmp "$WORK/live" "$WORK/container"
printf 'LIVE_VHOST_SHA256=%s\n' "$(sha256sum "$WORK/live" | cut -d' ' -f1)"
for f in owner_edge_candidate.py mail-owner-routes.caddy.example; do git show "$REF:ops/$f" > "$WORK/$f"; done
python3 -I -B "$WORK/owner_edge_candidate.py" "$WORK/live" "$WORK/mail-owner-routes.caddy.example" "$WORK/candidate"
# Adapt only an isolated candidate vhost. Do not reload or provision TLS.
if ! sudo timeout 15 docker exec -i "$EDGE" caddy adapt --config /dev/stdin --adapter caddyfile < "$WORK/candidate" > "$WORK/candidate.json" 2> "$WORK/adapt.stderr"; then
  echo CANDIDATE_CADDY_ADAPT_FAILED
  # Candidate contains only known public host and private sockets, no credentials.
  sed -n '1,12p' "$WORK/adapt.stderr"
  exit 1
fi
python3 - "$WORK/candidate.json" <<'PY'
import json,sys
v=json.load(open(sys.argv[1]))
s=json.dumps(v)
assert s.count(".mail-manager-gateway.sock")==1
assert s.count(".mail-owner-web.sock")==2
assert "X-Mail-Owner-Client-Ip".lower() in s.lower()
assert "{http.request.remote.host}" in s
assert '"discard"' in s
assert "/owner/approve" not in s
print("CANDIDATE_CADDY_ADAPT_OK")
PY
code="$(curl --noproxy '*' --proto '=https' -sS --max-time 10 -o /dev/null -w '%{http_code}' "$URL/owner/review?draftId=12345678-1234-4234-8234-123456789abc")"
case "$code" in 403|404) ;; *) echo UNEXPECTED_PUBLIC_OWNER_ROUTE;exit 1;; esac
curl --noproxy '*' --proto '=https' -fsS --max-time 10 "$URL/.well-known/oauth-protected-resource/mcp/mail-manager" > "$WORK/metadata"
echo EXISTING_PUBLIC_MCP_METADATA_OK
echo OWNER_EDGE_PREFLIGHT_COMPLETE
echo DIRECT_EXTERNAL_PEER_STILL_REQUIRES_VERIFICATION
echo NO_SERVICE_CHANGE
echo NO_PUBLIC_ROUTE
echo NO_EMAIL_SENT
