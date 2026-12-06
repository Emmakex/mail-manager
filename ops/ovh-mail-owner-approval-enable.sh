#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Activate text-only human approval. No SMTP changes or real approval requests.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
REF="$1"
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
BASE=16946c7e38bb626992313db65ce46a57221712b3
EDGE=a6c7a54ee578929d3ce9730cee4a223669bf05be
BROKER=16067e92f6274387e9142d94d8a16c3314eea0d2
NEW=df22cf65c68e80960e868c149b3eae480b61ff6d
DEST=/opt/mail-manager-owner
SYSTEM=/etc/systemd/system
WEB=mail-owner-web.service
SOCKET=mail-owner-approval.socket
TEMPLATE=mail-owner-approval@.service
WDROP="$SYSTEM/$WEB.d/93-approval-enabled.conf"
BDIR="$SYSTEM/$TEMPLATE.d"
BDROP="$BDIR/91-publication-enabled.conf"
CADDY=kairoseth-edge-caddy
SITES=/srv/kairoseth/edge/sites
LIVE="$SITES/mail-mcp.kairoseth.com.caddy"
URL=https://mail-mcp.kairoseth.com
META=/.well-known/oauth-protected-resource/mcp/mail-manager
FIXTURE=12345678-1234-4234-8234-123456789abc
WORK="$(mktemp -d)"
BACKUP=""
MUTATING=0
EDGE_CHANGED=0
RELOAD_ATTEMPTED=0
COMMITTED=0
services=("$WEB" mail-owner-draft.socket mail-owner-caddy-bridge.socket mail-manager-oauth-gateway.service mail-manager-caddy-bridge.socket mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket)
adapt(){
  sudo timeout 20 docker exec "$CADDY" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$1" 2> "$WORK/adapt.stderr"
}
replace_site(){
  local tmp
  tmp="$(sudo mktemp "$SITES/.mail-owner-approval-site.XXXXXXXX")"
  sudo install -o root -g root -m "$SITE_MODE" "$1" "$tmp"
  sudo mv -T -- "$tmp" "$LIVE"
}
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$MUTATING" = 1 ] && [ "$COMMITTED" = 0 ];then
    local ok=1
    # Close the publication boundary first. Never remove any real manifest.
    sudo systemctl stop "$SOCKET" 'mail-owner-approval@*.service' >/dev/null 2>&1 || true
    sudo systemctl stop "$WEB" || ok=0
    if systemctl is-active --quiet "$SOCKET" || sudo test -e /run/mail-owner-approval.sock || systemctl is-active --quiet "$WEB";then ok=0;fi
    sudo rm -f "$WDROP" "$BDROP" || ok=0
    sudo rmdir "$BDIR" 2>/dev/null || true
    sudo systemctl daemon-reload || ok=0
    if [ "$EDGE_CHANGED" = 1 ];then
      if ! replace_site "$BACKUP/site.caddy";then ok=0
      elif [ "$RELOAD_ATTEMPTED" = 1 ];then sudo timeout 40 docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || ok=0;fi
    fi
    sudo systemctl start "$WEB" || ok=0
    sudo cmp "$BACKUP/site.caddy" "$LIVE" || ok=0
    for s in "${services[@]}";do systemctl is-active --quiet "$s" || ok=0;done
    if [ "$ok" = 1 ];then echo APPROVAL_ACTIVATION_ROLLBACK_OK;else echo APPROVAL_ACTIVATION_ROLLBACK_REQUIRES_OPERATOR;fi
    rc=1
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "APPROVAL_ACTIVATION_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
sudo -v
for s in "${services[@]}";do systemctl is-active --quiet "$s";done
test "$(systemctl show "$WEB" -p Environment --value)" = 'NODE_ENV=production MAIL_OWNER_APPROVAL_ENABLED=0 MAIL_OWNER_EDGE_SOURCE_REQUIRED=1'
test "$(systemctl show "$WEB" -p DropInPaths --value)" = "$SYSTEM/$WEB.d/92-edge-source.conf"
printf '[Service]\nEnvironment=MAIL_OWNER_EDGE_SOURCE_REQUIRED=1\n' > "$WORK/exact"
sudo cmp "$WORK/exact" "$SYSTEM/$WEB.d/92-edge-source.conf"
test "$(systemctl show "$SOCKET" -p ActiveState --value)" = inactive
test "$(systemctl is-enabled "$SOCKET" || true)" = disabled
test -z "$(systemctl show "$SOCKET" -p DropInPaths --value)"
for p in "$WDROP" "$BDIR" /run/mail-owner-approval.sock;do sudo test ! -e "$p";sudo test ! -L "$p";done
test "$(id -Gn mail-manager-owner)" = mail-manager-owner
test "$(getent group mail-manager-owner | cut -d: -f4)" = ''
test -z "$(sudo find "$DEST/current" \( -type l -o ! -user root -o -perm /022 \) -print -quit)"
for f in owner-review-http.ts owner-review-worker.ts owner-ingress.ts;do git show "$EDGE:src/$f" > "$WORK/exact";sudo cmp "$WORK/exact" "$DEST/current/src/$f";done
for f in owner-review-session.ts owner-review-ui.ts owner-review-plans.ts owner-credential.ts owner-draft-reader.ts owner-draft-worker.ts owner-login-budget.ts owner-approval-client.ts outbox.ts reviewed-send.ts;do git show "$BASE:src/$f" > "$WORK/exact";sudo cmp "$WORK/exact" "$DEST/current/src/$f";done
for f in owner-approval-publisher.ts owner-approval-reconciliation.ts;do git show "$NEW:src/$f" > "$WORK/exact";sudo cmp "$WORK/exact" "$DEST/current/src/$f";done
for f in owner-approval-broker.py publish-owner-approval.ts reconcile-owner-approval.ts;do git show "$NEW:ops/$f" > "$WORK/exact";sudo cmp "$WORK/exact" "$DEST/current/ops/$f";done
git show "$BROKER:ops/owner-approval-production-guard.py" > "$WORK/exact"
sudo cmp "$WORK/exact" "$DEST/current/ops/owner-approval-production-guard.py"
git show "$BROKER:ops/mail-owner-approval-production.service.example" > "$WORK/exact"
sudo cmp "$WORK/exact" "$SYSTEM/$TEMPLATE"
git show "$NEW:ops/mail-owner-approval.socket.example" > "$WORK/exact"
sudo cmp "$WORK/exact" "$SYSTEM/$SOCKET"
git show "$BASE:ops/mail-owner-web.service.example" > "$WORK/exact"
sudo cmp "$WORK/exact" "$SYSTEM/$WEB"
KEY_HASH="$(sudo sha256sum /etc/mail-manager-owner/owner-verifier.json)"
sudo test ! -L "$LIVE"
test "$(sudo stat -c '%F:%U:%G' "$LIVE")" = 'regular file:root:root'
SITE_MODE="$(sudo stat -c %a "$LIVE")"
[[ "$SITE_MODE" =~ ^[0-7][0145][0145]$ ]]
sudo cat "$LIVE" > "$WORK/live"
for f in owner_edge_candidate.py owner_edge_restricted.py owner_edge_approve.py mail-owner-routes.caddy.example;do git show "$REF:ops/$f" > "$WORK/$f";done
python3 -B "$WORK/owner_edge_approve.py" "$WORK/live" "$WORK/mail-owner-routes.caddy.example" "$WORK/candidate"
adapt "$WORK/before.json"
sudo timeout 10 docker exec "$CADDY" wget -qO- http://127.0.0.1:2019/config/ > "$WORK/runtime.json"
python3 - "$WORK/before.json" "$WORK/runtime.json" <<'PY'
import json,sys
assert json.load(open(sys.argv[1]))==json.load(open(sys.argv[2]))
print("RUNNING_CADDY_CONFIG_MATCHES_DISK")
PY
curl --noproxy '*' --proto '=https' -fsS --max-time 10 "$URL$META" > "$WORK/before-meta"
echo EXACT_DISABLED_APPROVAL_BASELINE_OK
printf 'Type ENABLE TEXT APPROVAL ONLY (no send): '
read -r CONFIRM
test "$CONFIRM" = 'ENABLE TEXT APPROVAL ONLY'
BACKUP="$(sudo mktemp -d "$DEST/rollback-enable-approval.XXXXXXXX")"
sudo cp -a "$LIVE" "$BACKUP/site.caddy"
printf 'APPROVAL_ACTIVATION_BACKUP=%s\n' "$BACKUP"
MUTATING=1
sudo install -d -o root -g root -m 0755 "$BDIR"
printf '[Service]\nEnvironment=MAIL_OWNER_BROKER_ENABLED=1\n' > "$WORK/bdrop"
printf '[Service]\nEnvironment=MAIL_OWNER_APPROVAL_ENABLED=1\n' > "$WORK/wdrop"
sudo install -o root -g root -m 0644 "$WORK/bdrop" "$BDROP"
sudo install -o root -g root -m 0644 "$WORK/wdrop" "$WDROP"
sudo systemctl daemon-reload
sudo systemd-analyze verify "$SYSTEM/$WEB" "$SYSTEM/$SOCKET" "$SYSTEM/$TEMPLATE"
sudo systemctl start "$SOCKET"
test "$(sudo stat -c '%F:%a:%U:%G' /run/mail-owner-approval.sock)" = socket:660:root:mail-manager-owner
sudo -u mail-manager-oauth python3 - <<'PY'
import socket,errno
with socket.socket(socket.AF_UNIX) as s:
    try:s.connect("/run/mail-owner-approval.sock")
    except PermissionError as e:assert e.errno==errno.EACCES
    else:raise SystemExit("OAUTH_ACCESS_UNEXPECTED")
print("PRODUCTION_APPROVAL_OAUTH_DAC_DENIED")
PY
# An independently random nonexistent decision must be denied. No real draft,
# no valid plan, no write. Root verifies the random output target is absent.
python3 - "$WORK/fixture" <<'PY'
import uuid,secrets,json,sys
with open(sys.argv[1],"x") as f:json.dump(dict(planId=secrets.token_hex(32),draftId=str(uuid.uuid4()),digest=secrets.token_hex(32)),f,separators=(",",":"))
PY
ID="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["draftId"])' "$WORK/fixture")"
for suffix in json pdf;do sudo test ! -e "/etc/mail-manager/reviewed/$ID.$suffix";sudo test ! -L "/etc/mail-manager/reviewed/$ID.$suffix";done
# Feed the fixture over stdin, not an owner-accessible temp path.
sudo -u mail-manager-owner python3 -c 'import socket,struct,sys,json
raw=sys.stdin.buffer.read(4097)
assert 0<len(raw)<=4096
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(13)
    s.connect("/run/mail-owner-approval.sock")
    s.sendall(struct.pack("!I",len(raw))+raw)
    s.shutdown(socket.SHUT_WR)
    data=b""
    while len(data)<4101:
        part=s.recv(4101-len(data))
        if not part:break
        data+=part
    assert len(data)>=5 and struct.unpack("!I",data[:4])[0]==len(data)-4
    response=json.loads(data[4:])
    assert response.get("ok") is False
print("NONEXISTENT_OWNER_DECISION_DENIED")' < "$WORK/fixture"
for suffix in json pdf;do sudo test ! -e "/etc/mail-manager/reviewed/$ID.$suffix";sudo test ! -L "/etc/mail-manager/reviewed/$ID.$suffix";done
sudo systemctl restart "$WEB"
for n in $(seq 1 20);do
  if curl --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' -H 'X-Mail-Owner-Client-IP: 192.0.2.1' "http://127.0.0.1:18084/owner/review?draftId=$FIXTURE" > "$WORK/login" 2>/dev/null;then break;fi
  sleep 1
done
grep -q 'Acceder a la revisión' "$WORK/login"
for origin in null https://foreign.invalid https://mail-mcp.kairoseth.com;do
  code="$(curl --noproxy '*' -sS --max-time 3 -o /dev/null -w '%{http_code}' -H 'Host: mail-mcp.kairoseth.com' -H 'X-Mail-Owner-Client-IP: 192.0.2.1' -H "Origin: $origin" -H 'Content-Type: application/x-www-form-urlencoded' --data 'csrf=invalid' http://127.0.0.1:18084/owner/approve)"
  if [ "$origin" = https://mail-mcp.kairoseth.com ];then test "$code" = 401;else test "$code" = 403;fi
done
echo PRIVATE_UNAUTHENTICATED_APPROVAL_DENIED
sudo cmp "$WORK/live" "$LIVE"
EDGE_CHANGED=1
replace_site "$WORK/candidate"
adapt "$WORK/after.json"
python3 -B "$WORK/owner_edge_restricted.py" compare "$WORK/before.json" "$WORK/after.json"
sudo timeout 40 docker exec "$CADDY" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile > "$WORK/validate.log" 2>&1
RELOAD_ATTEMPTED=1
sudo timeout 40 docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile > "$WORK/reload.log" 2>&1
curl --noproxy '*' --proto '=https' -fsS --max-time 10 "$URL$META" > "$WORK/after-meta"
cmp "$WORK/before-meta" "$WORK/after-meta"
# OVH is outside the browser's allowed IPv4; even a forged forwarding header
# cannot enter the route. Read the allowed peer locally, never print it.
IP="$(awk '/remote_ip /{sub(/\/32$/,"",$2);print $2;exit}' "$WORK/live")"
test "$(curl --noproxy '*' --proto '=https' -sS --max-time 10 -o /dev/null -w '%{http_code}' -H "X-Mail-Owner-Client-IP: $IP" -H "X-Forwarded-For: $IP" -H 'Origin: https://mail-mcp.kairoseth.com' --data 'csrf=invalid' "$URL/owner/approve")" = 404
test "$(sudo sha256sum /etc/mail-manager-owner/owner-verifier.json)" = "$KEY_HASH"
for s in "${services[@]}" "$SOCKET";do systemctl is-active --quiet "$s";done
COMMITTED=1
echo RESTRICTED_TEXT_APPROVAL_ENABLED
echo EXISTING_MCP_METADATA_PRESERVED
echo EXISTING_OWNER_KEY_PRESERVED
echo FOREIGN_APPROVAL_REQUEST_DENIED
echo HUMAN_APPROVAL_STILL_REQUIRED
echo NO_REAL_APPROVAL_CREATED
echo NO_SEND_CAPABILITY_CHANGE
echo NO_EMAIL_SENT
