#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Initial HTTPS trial: one explicit operator IPv4, no approval, no sending.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
REF="$1"
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
BASE=16946c7e38bb626992313db65ce46a57221712b3
NEW=a6c7a54ee578929d3ce9730cee4a223669bf05be
EDGE=kairoseth-edge-caddy
SITES=/srv/kairoseth/edge/sites
LIVE="$SITES/mail-mcp.kairoseth.com.caddy"
DEST=/opt/mail-manager-owner
UNIT=mail-owner-web.service
SOCKET=mail-owner-caddy-bridge.socket
BRIDGE=mail-owner-caddy-bridge.service
SYSTEM=/etc/systemd/system
DROP="$SYSTEM/$UNIT.d"
OVERRIDE="$DROP/92-edge-source.conf"
URL=https://mail-mcp.kairoseth.com
META=/.well-known/oauth-protected-resource/mcp/mail-manager
FIXTURE=12345678-1234-4234-8234-123456789abc
WORK="$(mktemp -d)"
BACKUP=""
MUTATING=0
EDGE_CHANGED=0
EDGE_RELOAD_ATTEMPTED=0
COMMITTED=0
FILES=(owner-review-http.ts owner-review-worker.ts)
units=()
services=("$UNIT" mail-owner-draft.socket mail-manager-oauth-gateway.service mail-manager-caddy-bridge.socket mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket)
adapt(){
  sudo timeout 20 docker exec "$EDGE" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$1" 2> "$WORK/adapt.stderr"
}
replace_site(){
  # Temporary file is in the mounted directory but does not match *.caddy.
  local tmp
  tmp="$(sudo mktemp "$SITES/.mail-owner-site.XXXXXXXX")"
  sudo install -o root -g root -m "$SITE_MODE" "$1" "$tmp"
  sudo mv -T -- "$tmp" "$LIVE"
}
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$MUTATING" = 1 ] && [ "$COMMITTED" = 0 ]; then
    local ok=1
    if [ "$EDGE_CHANGED" = 1 ]; then
      if ! replace_site "$BACKUP/site.caddy"; then ok=0
      elif [ "$EDGE_RELOAD_ATTEMPTED" = 1 ]; then
        sudo timeout 40 docker exec "$EDGE" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile > /dev/null 2>&1 || ok=0
      fi
    fi
    # Close the owner bridge even if a failed reload still serves the route.
    sudo systemctl stop "$SOCKET" "$BRIDGE" >/dev/null 2>&1 || true
    sudo systemctl stop "$UNIT" || ok=0
    if systemctl is-active --quiet "$UNIT"; then ok=0
    else
      for f in "${FILES[@]}"; do sudo install -o root -g root -m 0644 "$BACKUP/$f" "$DEST/current/src/$f" || ok=0; done
      sudo rm -f "$DEST/current/src/owner-ingress.ts" "$OVERRIDE" || ok=0
      sudo rmdir "$DROP" 2>/dev/null || true
      for u in "${units[@]}"; do sudo rm -f "$SYSTEM/$u" || ok=0; done
      sudo systemctl daemon-reload || ok=0
      sudo systemctl start "$UNIT" || ok=0
    fi
    if [ "$ok" = 1 ]; then
      sudo cmp "$BACKUP/site.caddy" "$LIVE" || ok=0
      sudo test ! -e "$SITES/.mail-owner-web.sock" || ok=0
      sudo test ! -e /run/mail-owner-approval.sock || ok=0
      for s in "${services[@]}"; do systemctl is-active --quiet "$s" || ok=0; done
    fi
    if [ "$ok" = 1 ]; then echo RESTRICTED_EDGE_ROLLBACK_COMPLETED; else echo RESTRICTED_EDGE_ROLLBACK_REQUIRES_OPERATOR; fi
    rc=1
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "OWNER_EDGE_TRIAL_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
sudo -v
for s in "${services[@]}"; do systemctl is-active --quiet "$s"; done
test "$(systemctl show "$UNIT" -p Environment --value)" = 'NODE_ENV=production MAIL_OWNER_APPROVAL_ENABLED=0'
test -z "$(systemctl show "$UNIT" -p DropInPaths --value)"
for u in "$SOCKET" "$BRIDGE" mail-owner-approval.socket; do
  test "$(systemctl show "$u" -p LoadState --value)" = not-found
done
for p in "$DROP" "$SYSTEM/$SOCKET" "$SYSTEM/$BRIDGE" "$SYSTEM/$SOCKET.d" "$SYSTEM/$BRIDGE.d" /run/mail-owner-approval.sock "$SITES/.mail-owner-web.sock" "$DEST/current/src/owner-ingress.ts"; do
  sudo test ! -e "$p"; sudo test ! -L "$p"
done
test "$(sudo timeout 10 docker inspect --format '{{.State.Running}}' "$EDGE")" = true
test "$(sudo timeout 10 docker exec "$EDGE" id -u)" = 0
test "$(sudo timeout 10 docker inspect --format '{{.HostConfig.NetworkMode}}' "$EDGE")" = kairoseth-public-edge
sudo timeout 10 docker inspect --format '{{range .Mounts}}{{println .Source .Destination}}{{end}}' "$EDGE" | grep -Fx "$SITES /etc/caddy/sites"
sudo test ! -L "$LIVE"
test "$(sudo stat -c '%F:%U:%G' "$LIVE")" = regular\ file:root:root
SITE_MODE="$(sudo stat -c %a "$LIVE")"
[[ "$SITE_MODE" =~ ^[0-7][0145][0145]$ ]]
sudo cat "$LIVE" > "$WORK/live"
test "$(sha256sum "$WORK/live" | cut -d' ' -f1)" = 3bca3e6e064b07ed59668c95b5dba2dfbcadcd050e71c7ae310d2d34f952c026
sudo timeout 10 docker exec "$EDGE" cat /etc/caddy/sites/mail-mcp.kairoseth.com.caddy > "$WORK/container"
cmp "$WORK/live" "$WORK/container"
test -z "$(sudo find "$DEST/current" \( -type l -o ! -user root -o -perm /022 \) -print -quit)"
for f in owner-review-worker.ts owner-credential.ts owner-review-session.ts owner-review-http.ts owner-review-ui.ts owner-review-plans.ts owner-draft-reader.ts owner-draft-worker.ts owner-login-budget.ts owner-approval-client.ts owner-approval-publisher.ts outbox.ts reviewed-send.ts; do
  git show "$BASE:src/$f" > "$WORK/old"
  sudo cmp "$WORK/old" "$DEST/current/src/$f"
done
git show "$BASE:ops/mail-owner-web.service.example" > "$WORK/unit"
sudo cmp "$WORK/unit" "$SYSTEM/$UNIT"
KEY_HASH="$(sudo sha256sum /etc/mail-manager-owner/owner-verifier.json)"
for f in "${FILES[@]}" owner-ingress.ts; do
  git show "$NEW:src/$f" > "$WORK/$f"
  /usr/bin/node --input-type=module -e 'import {readFileSync} from "node:fs";import {stripTypeScriptTypes} from "node:module";process.stdout.write(stripTypeScriptTypes(readFileSync(process.argv[1],"utf8"),{mode:"strip"}));' "$WORK/$f" | /usr/bin/node --input-type=module --check
done
for u in "$SOCKET" "$BRIDGE"; do git show "$NEW:ops/$u.example" > "$WORK/$u"; done
for f in owner_edge_candidate.py owner_edge_restricted.py mail-owner-routes.caddy.example; do git show "$REF:ops/$f" > "$WORK/$f"; done
printf 'Public IPv4 of your browser network (not your server): '
read -r IP
python3 -B "$WORK/owner_edge_restricted.py" generate "$WORK/live" "$WORK/mail-owner-routes.caddy.example" "$IP" "$WORK/site"
adapt "$WORK/before.json"
# Require a running config matching disk; never reload unseen runtime changes.
sudo timeout 10 docker exec "$EDGE" wget -qO- http://127.0.0.1:2019/config/ > "$WORK/runtime.json"
python3 - "$WORK/before.json" "$WORK/runtime.json" <<'PY'
import json,sys
assert json.load(open(sys.argv[1]))==json.load(open(sys.argv[2])), "RUNNING_CONFIG_DIFFERS_FROM_DISK"
print("RUNNING_CADDY_CONFIG_MATCHES_DISK")
PY
curl --noproxy '*' --proto '=https' -fsS --max-time 10 "$URL$META" > "$WORK/before-meta"
printf 'Type ENABLE RESTRICTED MAIL REVIEW to install the IP-restricted trial: '
read -r CONFIRM
test "$CONFIRM" = 'ENABLE RESTRICTED MAIL REVIEW'
BACKUP="$(sudo mktemp -d "$DEST/rollback-restricted-edge.XXXXXXXX")"
sudo cp -a "$LIVE" "$BACKUP/site.caddy"
for f in "${FILES[@]}"; do sudo cp -a "$DEST/current/src/$f" "$BACKUP/"; done
printf 'RESTRICTED_EDGE_BACKUP=%s\n' "$BACKUP"
MUTATING=1
sudo systemctl stop "$UNIT"
for f in "${FILES[@]}" owner-ingress.ts; do sudo install -o root -g root -m 0644 "$WORK/$f" "$DEST/current/src/$f"; done
sudo install -d -o root -g root -m 0755 "$DROP"
printf '[Service]\nEnvironment=MAIL_OWNER_EDGE_SOURCE_REQUIRED=1\n' > "$WORK/override"
sudo install -o root -g root -m 0644 "$WORK/override" "$OVERRIDE"
for u in "$SOCKET" "$BRIDGE"; do
  units+=("$u")
  sudo install -o root -g root -m 0644 "$WORK/$u" "$SYSTEM/$u"
done
sudo systemctl daemon-reload
sudo systemd-analyze verify "$SYSTEM/$UNIT" "$SYSTEM/$SOCKET" "$SYSTEM/$BRIDGE"
sudo systemctl start "$UNIT"
sudo systemctl start "$SOCKET"
test "$(sudo stat -c '%F:%a:%U:%G' "$SITES/.mail-owner-web.sock")" = socket:600:root:root
for n in $(seq 1 20); do
  if curl --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' -H 'X-Mail-Owner-Client-IP: 192.0.2.1' -D "$WORK/headers" "http://127.0.0.1:18084/owner/review?draftId=$FIXTURE" > "$WORK/login" 2>/dev/null; then break; fi
  sleep 1
done
grep -q 'Acceder a la revisión' "$WORK/login"
grep -qi '^referrer-policy: same-origin' "$WORK/headers"
test "$(curl --noproxy '*' -sS --max-time 3 -o /dev/null -w '%{http_code}' -H 'Host: mail-mcp.kairoseth.com' "http://127.0.0.1:18084/owner/review?draftId=$FIXTURE")" = 403
echo PRIVATE_INGRESS_SOURCE_REQUIRED_OK
# Stage only the exact target vhost; validate full config before reload.
sudo cmp "$WORK/live" "$LIVE"
EDGE_CHANGED=1
replace_site "$WORK/site"
adapt "$WORK/after.json"
python3 -B "$WORK/owner_edge_restricted.py" compare "$WORK/before.json" "$WORK/after.json"
sudo timeout 40 docker exec "$EDGE" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile > "$WORK/validate.log" 2>&1
EDGE_RELOAD_ATTEMPTED=1
sudo timeout 40 docker exec "$EDGE" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile > "$WORK/reload.log" 2>&1
curl --noproxy '*' --proto '=https' -fsS --max-time 10 "$URL$META" > "$WORK/after-meta"
cmp "$WORK/before-meta" "$WORK/after-meta"
test "$(curl --noproxy '*' --proto '=https' -sS --max-time 10 -o /dev/null -w '%{http_code}' -H 'Origin: https://mail-mcp.kairoseth.com' --data 'csrf=invalid' "$URL/owner/approve")" = 404
test "$(curl --noproxy '*' --proto '=https' -sS --max-time 10 -o /dev/null -w '%{http_code}' -H "X-Mail-Owner-Client-IP: $IP" -H "X-Forwarded-For: $IP" "$URL/owner/review?draftId=$FIXTURE")" = 404
test "$(sudo sha256sum /etc/mail-manager-owner/owner-verifier.json)" = "$KEY_HASH"
sudo test ! -e /run/mail-owner-approval.sock
for s in "${services[@]}" "$SOCKET"; do systemctl is-active --quiet "$s"; done
COMMITTED=1
echo RESTRICTED_HTTPS_TRIAL_INSTALLED
echo SERVER_SIDE_FORGED_IP_DENIED
echo EXISTING_MCP_METADATA_PRESERVED
echo EXISTING_OWNER_KEY_PRESERVED
echo EXTERNAL_BROWSER_TEST_REQUIRED
echo APPROVAL_DISABLED
echo NO_EMAIL_SENT
