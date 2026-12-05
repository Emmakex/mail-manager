#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Exact runtime candidate; no reservation, approval or email sending in smoke.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
CHECK_ONLY=0
NODE_BINARY=/usr/bin/node
if [ "$1" = "--check-only" ]; then
  CHECK_ONLY=1
  NODE_BINARY="$(command -v node)"
else
  SMOKE="$(realpath "$1")"
  test -f "$SMOKE"
fi
REPO="$(git rev-parse --show-toplevel)"
OLD=3945949298e8bd64464366b5f93646a7ef028345
NEW=22dd5fbaf23f33c09c0af362a40be6be92ceac75
DEST=/opt/mail-manager-oauth/current/src
UNIT=mail-manager-oauth-gateway.service
DROP="/etc/systemd/system/$UNIT.d"
FEATURE="$DROP/93-crm-prepare.conf"
FILES=(oauth-authorization-entry.ts oauth-gateway-routing.ts oauth-gateway.ts oauth-resource.ts oauth-status-lab.ts)
ADDED=(oauth-scopes.ts crm-prepare-client.ts crm-prepare-tool.ts)
WORK="$(mktemp -d)"
BACKUP=""
CHANGED=0
STOPPED=0
COMMITTED=0
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$COMMITTED" = 0 ] && [ "$CHANGED" = 1 ]; then
    sudo systemctl stop "$UNIT" || { echo GATEWAY_ROLLBACK_REQUIRES_REVIEW; exit 1; }
    for f in "${FILES[@]}"; do sudo cp -a "$BACKUP/$f" "$DEST/$f" || { echo GATEWAY_ROLLBACK_REQUIRES_REVIEW; exit 1; }; done
    for f in "${ADDED[@]}"; do sudo rm -f -- "$DEST/$f"; done
    for f in "${FILES[@]}" "${ADDED[@]}"; do sudo rm -f -- "$DEST/$f.next"; done
    sudo rm -f -- "$FEATURE"
    sudo systemctl daemon-reload || rc=1
    STOPPED=1
    echo ORIGINAL_GATEWAY_FILES_RESTORED
  fi
  if [ "$COMMITTED" = 0 ] && [ "$STOPPED" = 1 ]; then
    if sudo systemctl start "$UNIT" && systemctl is-active --quiet "$UNIT"; then echo ORIGINAL_GATEWAY_RESTARTED; else echo GATEWAY_ROLLBACK_REQUIRES_REVIEW; rc=1; fi
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Detached .ts files must not be checked as plain JavaScript.
# Strip erasable TypeScript with Node's own parser, then check the resulting
# ESM without importing or executing candidate modules.
mkdir "$WORK/old" "$WORK/new"
for f in "${FILES[@]}" "${ADDED[@]}"; do
  git -C "$REPO" show "$NEW:src/$f" > "$WORK/new/$f"
  "$NODE_BINARY" --input-type=module -e '
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
process.stdout.write(stripTypeScriptTypes(readFileSync(process.argv[1],"utf8"),{mode:"strip"}));
' "$WORK/new/$f" | "$NODE_BINARY" --input-type=module --check
done
echo STAGED_TYPESCRIPT_SYNTAX_OK
if [ "$CHECK_ONLY" = 1 ]; then
  echo NO_SERVICE_CHANGE
  exit 0
fi
for service in "$UNIT" mail-crm-prepare.socket mail-crm-status.timer mail-manager-remote.service mail-manager-ledger-wal.service; do
  systemctl is-active --quiet "$service"
done
test "$(systemctl show "$UNIT" -p User --value)" = mail-manager-oauth
test "$(systemctl show "$UNIT" -p Group --value)" = mail-manager-oauth
test "$(systemctl show "$UNIT" -p WorkingDirectory --value)" = /opt/mail-manager-oauth/current
test "$(sudo stat -c '%F:%a:%U:%G' /run/mail-crm-prepare.sock)" = "socket:660:root:mail-manager-oauth"
sudo test ! -e "$FEATURE" && sudo test ! -L "$FEATURE"
for f in "${FILES[@]}"; do
  git -C "$REPO" show "$OLD:src/$f" > "$WORK/old/$f"
  sudo test ! -L "$DEST/$f"
  sudo cmp "$WORK/old/$f" "$DEST/$f"
done
for f in "${ADDED[@]}"; do sudo test ! -e "$DEST/$f"; sudo test ! -L "$DEST/$f"; done
for f in "${FILES[@]}" "${ADDED[@]}"; do
  sudo test ! -e "$DEST/$f.next"
  sudo test ! -L "$DEST/$f.next"
done
echo EXACT_EXISTING_GATEWAY_AND_SOCKET_OK
python3 - "$UNIT" <<'PY'
import os,subprocess,sys
pid=int(subprocess.check_output(["systemctl","show",sys.argv[1],"-p","MainPID","--value"]))
# Read just the named flags as root; never emit the environment.
script="import sys;d=dict(x.split(b'=',1) for x in open('/proc/'+sys.argv[1]+'/environ','rb').read().split(b'\\0') if b'=' in x);assert d.get(b'MAIL_OAUTH_READS')==b'1' and d.get(b'MAIL_OAUTH_LEDGER_READS')==b'1' and d.get(b'MAIL_OAUTH_PREPARE')!=b'1'"
# Runtime names are checked in the source; see exact environment below.
subprocess.run(["sudo","python3","-c",script,str(pid)],check=True)
print("EXISTING_READ_FLAGS_OK")
PY
BACKUP="$(sudo mktemp -d /opt/mail-manager-oauth/rollback-prepare.XXXXXXXX)"
for f in "${FILES[@]}"; do sudo cp -a "$DEST/$f" "$BACKUP/$f"; done
echo "PRIVATE_ROLLBACK_DIRECTORY=$BACKUP"
printf 'Type ACTIVATE MAIL PREPARE to enable only CRM preparation: '
read -r CONFIRM
test "$CONFIRM" = 'ACTIVATE MAIL PREPARE'
sudo systemctl stop "$UNIT"
STOPPED=1
CHANGED=1
for f in "${FILES[@]}" "${ADDED[@]}"; do
  sudo install -o root -g root -m 0644 "$WORK/new/$f" "$DEST/$f.next"
  sudo mv -T "$DEST/$f.next" "$DEST/$f"
  sudo cmp "$WORK/new/$f" "$DEST/$f"
done
sudo install -d -o root -g root -m 0755 "$DROP"
printf '[Service]\nEnvironment=MAIL_OAUTH_PREPARE=1\n' > "$WORK/feature.conf"
sudo install -o root -g root -m 0644 "$WORK/feature.conf" "$FEATURE"
sudo systemctl daemon-reload
sudo systemctl start "$UNIT"
for n in $(seq 1 30); do
  if systemctl is-active --quiet "$UNIT" && curl --noproxy '*' -fsS --max-time 3 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager > "$WORK/meta.json"; then break; fi
  sleep 1
done
python3 - "$WORK/meta.json" <<'PY'
import json,sys
v=json.load(open(sys.argv[1]))
assert v["resource"]=="https://mail-mcp.kairoseth.com/mcp/mail-manager"
assert v["scopes_supported"]==["mail:read","mail:prepare"]
print("PREPARE_GATEWAY_METADATA_OK")
PY
# Existing known receipt; no new CRM queue, draft or reservation.
printf '%s\n' '{"id":"af98cbee-bdaa-459a-9e0c-ea7cf73e2c11"}' | python3 -B "$SMOKE" --private-ledger-smoke
printf '%s\n' '{"id":"af98cbee-bdaa-459a-9e0c-ea7cf73e2c11"}' | python3 -B "$SMOKE" --private-prepare-discovery
for p in /.well-known/oauth-protected-resource/mcp/mail-manager /.well-known/oauth-authorization-server/realms/mail-manager /realms/mail-manager/.well-known/openid-configuration; do
  curl --noproxy '*' --proto '=https' -fsS --max-time 10 "https://mail-mcp.kairoseth.com$p" >/dev/null
done
for service in "$UNIT" mail-crm-prepare.socket mail-crm-status.timer mail-manager-remote.service mail-manager-ledger-wal.service; do systemctl is-active --quiet "$service"; done
COMMITTED=1
echo MAIL_PREPARE_GATEWAY_ACTIVE
echo OLD_READ_GRANT_PRESERVED
echo NO_TEST_DRAFT_CREATED
echo NO_EMAIL_SENT
