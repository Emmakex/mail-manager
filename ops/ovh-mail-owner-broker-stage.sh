#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Install inactive production broker; never start its socket or enable approval.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
REF="$1"
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
BASE=16946c7e38bb626992313db65ce46a57221712b3
EDGE=a6c7a54ee578929d3ce9730cee4a223669bf05be
NEW=df22cf65c68e80960e868c149b3eae480b61ff6d
DEST=/opt/mail-manager-owner
SYSTEM=/etc/systemd/system
SOCKET=mail-owner-approval.socket
TEMPLATE=mail-owner-approval@.service
WORK="$(mktemp -d)"
BACKUP=""
MUTATING=0
COMMITTED=0
URL=https://mail-mcp.kairoseth.com
META=/.well-known/oauth-protected-resource/mcp/mail-manager
services=(mail-owner-web.service mail-owner-draft.socket mail-owner-caddy-bridge.socket mail-manager-oauth-gateway.service mail-manager-caddy-bridge.socket mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket)
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$MUTATING" = 1 ] && [ "$COMMITTED" = 0 ]; then
    local ok=1
    sudo systemctl stop "$SOCKET" 'mail-owner-approval@*.service' >/dev/null 2>&1 || true
    if systemctl is-active --quiet "$SOCKET" || sudo test -e /run/mail-owner-approval.sock; then
      ok=0
    else
      sudo rm -f "$SYSTEM/$SOCKET" "$SYSTEM/$TEMPLATE" "$DEST/current/src/owner-approval-reconciliation.ts" || ok=0
      sudo rm -f "$DEST/current/ops/owner-approval-broker.py" "$DEST/current/ops/publish-owner-approval.ts" "$DEST/current/ops/reconcile-owner-approval.ts" "$DEST/current/ops/owner-approval-production-guard.py" || ok=0
      sudo rmdir "$DEST/current/ops" || ok=0
      sudo install -o root -g root -m 0644 "$BACKUP/owner-approval-publisher.ts" "$DEST/current/src/owner-approval-publisher.ts" || ok=0
      sudo systemctl daemon-reload || ok=0
    fi
    if [ "$ok" = 1 ];then echo INACTIVE_BROKER_STAGE_ROLLBACK_OK;else echo INACTIVE_BROKER_STAGE_ROLLBACK_REQUIRES_OPERATOR;fi
    rc=1
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "INACTIVE_BROKER_STAGE_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
sudo -v
for s in "${services[@]}";do systemctl is-active --quiet "$s";done
test "$(systemctl show mail-owner-web.service -p Environment --value)" = 'NODE_ENV=production MAIL_OWNER_APPROVAL_ENABLED=0 MAIL_OWNER_EDGE_SOURCE_REQUIRED=1'
test "$(systemctl show mail-owner-web.service -p DropInPaths --value)" = "$SYSTEM/mail-owner-web.service.d/92-edge-source.conf"
printf '[Service]\nEnvironment=MAIL_OWNER_EDGE_SOURCE_REQUIRED=1\n' > "$WORK/expected"
sudo cmp "$WORK/expected" "$SYSTEM/mail-owner-web.service.d/92-edge-source.conf"
test "$(id -Gn mail-manager-owner)" = mail-manager-owner
test "$(getent group mail-manager-owner | cut -d: -f4)" = ''
test -z "$(sudo find "$DEST/current" \( -type l -o ! -user root -o -perm /022 \) -print -quit)"
# systemctl show requires a concrete instance, not a template name.
test "$(systemctl show "$SOCKET" -p LoadState --value)" = not-found
systemctl list-unit-files --no-legend --no-pager > "$WORK/unit-files"
test -z "$(awk '$1 ~ /^mail-owner-approval@.*\.service$/ {print $1}' "$WORK/unit-files")"
systemctl list-units --all --no-legend --no-pager 'mail-owner-approval@*.service' > "$WORK/instances"
test ! -s "$WORK/instances" || test -z "$(awk '$1 ~ /^mail-owner-approval@.*\.service$/ || $2 ~ /^mail-owner-approval@.*\.service$/ {print}' "$WORK/instances")"
echo NO_EXISTING_APPROVAL_TEMPLATE_OR_INSTANCE_OK
for p in "$SYSTEM/$SOCKET" "$SYSTEM/$TEMPLATE" "$SYSTEM/$SOCKET.d" "$SYSTEM/$TEMPLATE.d" /run/mail-owner-approval.sock "$DEST/current/ops" "$DEST/current/src/owner-approval-reconciliation.ts";do sudo test ! -e "$p";sudo test ! -L "$p";done
test "$(sudo stat -c '%F:%a:%U:%G' /etc/mail-manager/reviewed)" = directory:750:root:mail-manager
for f in owner-credential.ts owner-review-session.ts owner-review-ui.ts owner-review-plans.ts owner-draft-reader.ts owner-draft-worker.ts owner-login-budget.ts owner-approval-client.ts owner-approval-publisher.ts outbox.ts reviewed-send.ts;do
  git show "$BASE:src/$f" > "$WORK/exact"
  sudo cmp "$WORK/exact" "$DEST/current/src/$f"
done
for f in owner-review-http.ts owner-review-worker.ts owner-ingress.ts;do
  git show "$EDGE:src/$f" > "$WORK/exact"
  sudo cmp "$WORK/exact" "$DEST/current/src/$f"
done
git show "$BASE:ops/mail-owner-web.service.example" > "$WORK/exact"
sudo cmp "$WORK/exact" "$SYSTEM/mail-owner-web.service"
for f in package.json package-lock.json;do git show "$BASE:$f" > "$WORK/exact";sudo cmp "$WORK/exact" "$DEST/current/$f";done
echo EXACT_EXISTING_RESTRICTED_WEB_AND_BROKER_BASE_OK
for f in owner-approval-publisher.ts owner-approval-reconciliation.ts;do git show "$NEW:src/$f" > "$WORK/$f";done
for f in owner-approval-broker.py publish-owner-approval.ts reconcile-owner-approval.ts;do git show "$NEW:ops/$f" > "$WORK/$f";done
git show "$REF:ops/owner-approval-production-guard.py" > "$WORK/owner-approval-production-guard.py"
git show "$NEW:ops/mail-owner-approval.socket.example" > "$WORK/$SOCKET"
git show "$REF:ops/mail-owner-approval-production.service.example" > "$WORK/$TEMPLATE"
for f in "$WORK/"*.ts;do
  /usr/bin/node --input-type=module -e 'import {readFileSync} from "node:fs";import {stripTypeScriptTypes} from "node:module";process.stdout.write(stripTypeScriptTypes(readFileSync(process.argv[1],"utf8"),{mode:"strip"}));' "$f" | /usr/bin/node --input-type=module --check
done
python3 -m py_compile "$WORK/"*.py
grep -Fxq 'Environment=MAIL_OWNER_BROKER_ENABLED=0' "$WORK/$TEMPLATE"
KEY_HASH="$(sudo sha256sum /etc/mail-manager-owner/owner-verifier.json)"
WEB_PID="$(systemctl show mail-owner-web.service -p MainPID --value)"
curl --noproxy '*' --proto '=https' -fsS --max-time 10 "$URL$META" > "$WORK/before-meta"
echo STAGED_BROKER_SOURCE_OK
printf 'Type STAGE INACTIVE MAIL APPROVAL BROKER: '
read -r CONFIRM
test "$CONFIRM" = 'STAGE INACTIVE MAIL APPROVAL BROKER'
BACKUP="$(sudo mktemp -d "$DEST/rollback-inactive-broker.XXXXXXXX")"
sudo cp -a "$DEST/current/src/owner-approval-publisher.ts" "$BACKUP/"
printf 'INACTIVE_BROKER_BACKUP=%s\n' "$BACKUP"
MUTATING=1
sudo install -d -o root -g root -m 0755 "$DEST/current/ops"
for f in owner-approval-publisher.ts owner-approval-reconciliation.ts;do sudo install -o root -g root -m 0644 "$WORK/$f" "$DEST/current/src/$f";done
for f in owner-approval-broker.py publish-owner-approval.ts reconcile-owner-approval.ts owner-approval-production-guard.py;do sudo install -o root -g root -m 0644 "$WORK/$f" "$DEST/current/ops/$f";done
for u in "$SOCKET" "$TEMPLATE";do sudo install -o root -g root -m 0644 "$WORK/$u" "$SYSTEM/$u";done
sudo systemctl daemon-reload
sudo systemd-analyze verify "$SYSTEM/$SOCKET" "$SYSTEM/$TEMPLATE"
test "$(systemctl show "$SOCKET" -p ActiveState --value)" = inactive
test "$(systemctl is-enabled "$SOCKET" || true)" = disabled
sudo test ! -e /run/mail-owner-approval.sock
test "$(systemctl show mail-owner-web.service -p MainPID --value)" = "$WEB_PID"
test "$(sudo sha256sum /etc/mail-manager-owner/owner-verifier.json)" = "$KEY_HASH"
test "$(curl --noproxy '*' --proto '=https' -sS --max-time 10 -o /dev/null -w '%{http_code}' -H 'Origin: https://mail-mcp.kairoseth.com' --data 'csrf=invalid' "$URL/owner/approve")" = 404
curl --noproxy '*' --proto '=https' -fsS --max-time 10 "$URL$META" > "$WORK/after-meta"
cmp "$WORK/before-meta" "$WORK/after-meta"
for s in "${services[@]}";do systemctl is-active --quiet "$s";done
COMMITTED=1
echo INACTIVE_APPROVAL_BROKER_STAGED
echo BROKER_PUBLICATION_GATE_DISABLED
echo APPROVAL_SOCKET_NOT_LISTENING
echo EXISTING_WEB_PROCESS_PRESERVED
echo EXISTING_MCP_METADATA_PRESERVED
echo APPROVAL_ROUTE_BLOCKED
echo NO_PRODUCTION_APPROVAL
echo NO_EMAIL_SENT
