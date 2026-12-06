#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Recover only the known partial private owner installation. Never reset a key.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
REF="$1"
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
OLD=ae8a4baddf72a96559a9b4c6c9ddf124f5abc0e9
REPO="$(git rev-parse --show-toplevel)"
DEST=/opt/mail-manager-owner
CONF=/etc/mail-manager-owner
STATE=/var/lib/mail-manager-owner
SYSTEM=/etc/systemd/system
UNIT=mail-owner-web.service
SOCKET=mail-owner-draft.socket
READER=mail-owner-draft.service
WORK="$(mktemp -d)"
MUTATING=0
COMMITTED=0
BACKUP=""
UNITS=()
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$MUTATING" = 1 ] && [ "$COMMITTED" = 0 ]; then
    sudo journalctl -u "$UNIT" -n 40 --no-pager -o cat | grep -E '^MAIL_OWNER_WEB_(FAILED_STAGE|CREDENTIAL_OK|PRIVATE_READ_READY)' || true
    sudo systemctl stop "$UNIT" "$SOCKET" "$READER"
    for u in "${UNITS[@]}"; do sudo rm -f -- "$SYSTEM/$u"; done
    sudo cp -a "$BACKUP/owner-review-worker.ts" "$DEST/current/src/owner-review-worker.ts"
    sudo rm -f "$DEST/current/src/owner-credential.ts"
    sudo systemctl daemon-reload
    echo PRIVATE_RECOVERY_ROLLED_BACK_STATE_AND_KEY_RETAINED
    rc=1
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "OWNER_RECOVERY_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
sudo -v
for s in mail-manager-oauth-gateway.service mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket; do systemctl is-active --quiet "$s"; done
for u in "$UNIT" "$SOCKET" "$READER" mail-owner-approval.socket; do
  test "$(systemctl show "$u" -p LoadState --value)" = not-found
  sudo test ! -e "$SYSTEM/$u"; sudo test ! -L "$SYSTEM/$u"
  sudo test ! -e "$SYSTEM/$u.d"; sudo test ! -L "$SYSTEM/$u.d"
done
test -z "$(systemctl list-unit-files --no-legend --no-pager | awk '$1 ~ /^mail-owner-approval@.*\.service$/ {print $1}')"
for p in /run/mail-owner-draft.sock /run/mail-owner-approval.sock "$DEST/current/src/owner-credential.ts"; do sudo test ! -e "$p"; sudo test ! -L "$p"; done
test -z "$(sudo ss -H -ltn 'sport = :18084')"
test "$(id -Gn mail-manager-owner)" = mail-manager-owner
test "$(sudo stat -c '%F:%a:%U:%G' "$CONF")" = 'directory:700:root:root'
test "$(sudo stat -c '%F:%a:%U:%G' "$CONF/owner-verifier.json")" = 'regular file:600:root:root'
test "$(sudo stat -c '%F:%a:%U:%G' "$STATE")" = 'directory:700:mail-manager-owner:mail-manager-owner'
sudo test ! -L "$CONF/owner-verifier.json"
KEY_HASH="$(sudo sha256sum "$CONF/owner-verifier.json")"
sudo python3 - <<'PY'
import json,re
with open("/etc/mail-manager-owner/owner-verifier.json") as f:v=json.load(f)
assert set(v)=={"salt","digest"} and re.fullmatch("[a-f0-9]{64}",v["salt"]) and re.fullmatch("[a-f0-9]{128}",v["digest"])
print("EXISTING_VERIFIER_FORMAT_OK")
PY
test -z "$(sudo find "$DEST/current" \( -type l -o ! -user root -o -perm /022 \) -print -quit)"
SRC=(owner-review-worker.ts owner-review-session.ts owner-login-budget.ts owner-review-plans.ts owner-review-http.ts owner-review-ui.ts owner-draft-reader.ts owner-draft-worker.ts owner-approval-client.ts owner-approval-publisher.ts outbox.ts reviewed-send.ts)
for f in "${SRC[@]}"; do git show "$OLD:src/$f" > "$WORK/old"; sudo cmp "$WORK/old" "$DEST/current/src/$f"; done
for f in package.json package-lock.json; do git show "$OLD:$f" > "$WORK/old"; sudo cmp "$WORK/old" "$DEST/current/$f"; done
for f in owner-review-worker.ts owner-credential.ts; do
  git show "$REF:src/$f" > "$WORK/$f"
  /usr/bin/node --input-type=module -e 'import {readFileSync} from "node:fs";import {stripTypeScriptTypes} from "node:module";process.stdout.write(stripTypeScriptTypes(readFileSync(process.argv[1],"utf8"),{mode:"strip"}));' "$WORK/$f" | /usr/bin/node --input-type=module --check
done
mkdir "$WORK/release" "$WORK/release/ops"
for u in "$UNIT" "$SOCKET" "$READER"; do
  git show "$OLD:ops/$u.example" > "$WORK/release/ops/$u.example"
done
grep -qx 'Environment=MAIL_OWNER_APPROVAL_ENABLED=0' "$WORK/release/ops/$UNIT.example"
URL=https://mail-mcp.kairoseth.com
META=/.well-known/oauth-protected-resource/mcp/mail-manager
check_no_public_owner(){
  local code
  code="$(curl --noproxy '*' --proto '=https' -sS --max-time 10 -o /dev/null -w '%{http_code}' "$URL/owner/review?draftId=12345678-1234-4234-8234-123456789abc")"
  case "$code" in 403|404) ;; *) return 1;; esac
}
check_no_public_owner
curl --noproxy '*' --proto '=https' -fsS --max-time 10 "$URL$META" > "$WORK/before.json"
echo EXACT_PARTIAL_INSTALLATION_VERIFIED
BACKUP="$(sudo mktemp -d "$DEST/rollback-owner-worker.XXXXXXXX")"
sudo cp -a "$DEST/current/src/owner-review-worker.ts" "$BACKUP/"
MUTATING=1
sudo install -o root -g root -m 0644 "$WORK/owner-review-worker.ts" "$DEST/current/src/owner-review-worker.ts"
sudo install -o root -g root -m 0644 "$WORK/owner-credential.ts" "$DEST/current/src/owner-credential.ts"
for u in "$UNIT" "$SOCKET" "$READER"; do
  UNITS+=("$u")
  sudo install -o root -g root -m 0644 "$WORK/release/ops/$u.example" "$SYSTEM/$u"
done
sudo systemctl daemon-reload
sudo systemd-analyze verify "$SYSTEM/$UNIT" "$SYSTEM/$SOCKET" "$SYSTEM/$READER"
sudo systemctl start "$SOCKET"
test "$(sudo stat -c '%F:%a:%U:%G' /run/mail-owner-draft.sock)" = 'socket:660:root:mail-manager-owner'
sudo systemctl start "$UNIT"
FIXTURE=12345678-1234-4234-8234-123456789abc
for n in $(seq 1 20); do
  if curl --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' -D "$WORK/headers" "http://127.0.0.1:18084/owner/review?draftId=$FIXTURE" > "$WORK/login.html"; then break; fi
  sleep 1
done
grep -q 'Acceder a la revisión' "$WORK/login.html"
grep -qi '^cache-control: no-store' "$WORK/headers"
grep -qi '^content-security-policy:' "$WORK/headers"
grep -qi '^set-cookie: __Host-mail-prelogin=.*Secure; HttpOnly; SameSite=Strict' "$WORK/headers"
systemctl is-active --quiet "$UNIT"
test "$(sudo ss -H -ltn 'sport = :18084' | awk '{print $4}')" = 127.0.0.1:18084
# Verify no direct ledger access as the new UID; no permission change.
sudo -u mail-manager-owner test ! -r /var/lib/mail-manager/outbox.sqlite
sudo -u mail-manager-owner test ! -r /etc/mail-manager
# Reject a known terminal receipt through the private read-only channel.
# This is a read, not a reservation. The known receipt must remain terminal.
code="$(sudo -u mail-manager-owner curl --noproxy '*' --unix-socket /run/mail-owner-draft.sock -sS --max-time 8 -o /dev/null -w '%{http_code}' -H 'Host: owner-draft.local' -H 'Content-Type: application/json' --data '{"id":"af98cbee-bdaa-459a-9e0c-ea7cf73e2c11"}' http://owner-draft.local/draft)"
test "$code" = 404
systemctl is-active --quiet "$READER"
sudo -u mail-manager-oauth python3 - <<'PY'
import socket,errno
with socket.socket(socket.AF_UNIX) as s:
    try:s.connect("/run/mail-owner-draft.sock")
    except PermissionError as e:
        assert e.errno==errno.EACCES
    else:raise SystemExit("Unexpected OAuth access")
print("OAUTH_OWNER_SOCKET_DENIED")
PY
sudo test ! -e /run/mail-owner-approval.sock
test "$(systemctl show mail-owner-approval.socket -p LoadState --value)" = not-found
check_no_public_owner
curl --noproxy '*' --proto '=https' -fsS --max-time 10 "$URL$META" > "$WORK/after.json"
cmp "$WORK/before.json" "$WORK/after.json"
for s in mail-manager-oauth-gateway.service mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket; do systemctl is-active --quiet "$s"; done

test "$(sudo sha256sum "$CONF/owner-verifier.json")" = "$KEY_HASH"
COMMITTED=1
echo PRIVATE_OWNER_WEB_READY
echo OWNER_READ_ONLY_SOCKET_OK
echo EXISTING_OWNER_KEY_PRESERVED
echo EXISTING_SERVICES_PRESERVED
echo APPROVAL_DISABLED
echo NO_PUBLIC_ROUTE
echo NO_TEST_DRAFT_CREATED
echo NO_EMAIL_SENT
