#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Exact real broker in isolated systemd mount namespace. No production writes.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
REF="$1"
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
BASE=acfddea4fb0f3af011ecc91ffb27237c06d48b28
REPO="$(git rev-parse --show-toplevel)"
UNIT=mail-owner-approval-lab.socket
TEMPLATE=mail-owner-approval-lab@.service
SYSTEM=/run/systemd/system
SOCK=/run/mail-owner-approval-lab.sock
WORK="$(mktemp -d)"
LAB=""
CREATED=0
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$CREATED" = 1 ]; then
    sudo systemctl stop "$UNIT" 'mail-owner-approval-lab@*.service' >/dev/null 2>&1 || rc=1
    sudo rm -f -- "$SYSTEM/$UNIT" "$SYSTEM/$TEMPLATE"
    sudo systemctl daemon-reload || rc=1
  fi
  if [ -n "$LAB" ] && [[ "$LAB" =~ ^/run/mail-owner-approval-lab\.[A-Za-z0-9]+$ ]]; then
    sudo rm -rf -- "$LAB"
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "OWNER_APPROVAL_LAB_FAILED_LINE=%s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
sudo -v
for s in mail-owner-web.service mail-owner-draft.socket mail-manager-oauth-gateway.service mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket; do systemctl is-active --quiet "$s"; done
test "$(systemctl show "$UNIT" -p LoadState --value)" = not-found
test -z "$(systemctl list-unit-files --no-legend --no-pager | awk '$1 ~ /^mail-owner-approval-lab@.*\.service$/ {print $1}')"
for p in "$SYSTEM/$UNIT" "$SYSTEM/$TEMPLATE" "$SOCK" /run/mail-owner-approval.sock; do sudo test ! -e "$p"; sudo test ! -L "$p"; done
test "$(systemctl show mail-owner-approval.socket -p LoadState --value)" = not-found
test "$(id -Gn mail-manager-owner)" = mail-manager-owner
test -z "$(sudo find /opt/mail-manager-owner/current \( -type l -o ! -user root -o -perm /022 \) -print -quit)"
for f in owner-approval-publisher.ts owner-approval-client.ts owner-review-plans.ts outbox.ts reviewed-send.ts; do
  git show "$BASE:src/$f" > "$WORK/exact"
  sudo cmp "$WORK/exact" "/opt/mail-manager-owner/current/src/$f"
done
for f in owner-approval-broker.py publish-owner-approval.ts; do git show "$BASE:ops/$f" > "$WORK/$f"; done
for f in owner-approval-lab-guard.py owner-approval-lab.ts; do git show "$REF:ops/$f" > "$WORK/$f"; done
git show "$BASE:ops/mail-owner-approval.socket.example" > "$WORK/socket"
git show "$BASE:ops/mail-owner-approval@.service.example" > "$WORK/service"
echo EXACT_PRODUCTION_BROKER_SOURCE_OK
LAB="$(sudo mktemp -d /run/mail-owner-approval-lab.XXXXXXXX)"
sudo chmod 0755 "$LAB"
sudo install -d -o root -g root -m 0755 "$LAB/release"
sudo cp -a /opt/mail-manager-owner/current/. "$LAB/release/"
sudo install -d -o root -g root -m 0755 "$LAB/release/ops"
for f in owner-approval-broker.py publish-owner-approval.ts owner-approval-lab-guard.py owner-approval-lab.ts; do sudo install -o root -g root -m 0644 "$WORK/$f" "$LAB/release/ops/$f"; done
sudo install -d -o root -g root -m 0700 "$LAB/ledger" "$LAB/state"
sudo install -d -o root -g mail-manager -m 0750 "$LAB/reviewed"
sudo /usr/bin/node "$LAB/release/ops/owner-approval-lab.ts" seed "$LAB"
sudo chown mail-manager:mail-manager "$LAB/ledger" "$LAB/ledger/outbox.sqlite"
sudo chown mail-manager-owner:mail-manager-owner "$LAB/state" "$LAB/state/review.sqlite"
sudo chmod 0600 "$LAB/ledger/outbox.sqlite" "$LAB/state/review.sqlite"
sudo chmod 0644 "$LAB/request.json"
# Generate from the exact candidate units, but only the lab endpoint exists.
sed 's@/run/mail-owner-approval.sock@/run/mail-owner-approval-lab.sock@' "$WORK/socket" > "$WORK/$UNIT"
python3 - "$WORK/service" "$WORK/$TEMPLATE" "$LAB" <<'PY'
import sys
s=open(sys.argv[1]).read()
lab=sys.argv[3]
def replace(old,new):
    global s
    assert s.count(old)==1
    s=s.replace(old,new)
replace("ExecStart=/usr/bin/python3 -B /opt/mail-manager-owner/current/ops/owner-approval-broker.py",
        "ExecStart=/usr/bin/python3 -B /opt/mail-manager-owner/current/ops/owner-approval-lab-guard.py "+lab)
replace("BindPaths=/etc/mail-manager/reviewed","BindPaths="+lab+"/reviewed:/etc/mail-manager/reviewed\nBindReadOnlyPaths="+lab+"/release:/opt/mail-manager-owner/current "+lab+"/ledger:/var/lib/mail-manager "+lab+"/state:/var/lib/mail-manager-owner")
open(sys.argv[2],"x").write(s)
PY
CREATED=1
sudo install -o root -g root -m 0644 "$WORK/$UNIT" "$SYSTEM/$UNIT"
sudo install -o root -g root -m 0644 "$WORK/$TEMPLATE" "$SYSTEM/$TEMPLATE"
sudo systemctl daemon-reload
sudo systemd-analyze verify "$SYSTEM/$UNIT" "$SYSTEM/$TEMPLATE"
sudo systemctl start "$UNIT"
test "$(sudo stat -c '%F:%a:%U:%G' "$SOCK")" = socket:660:root:mail-manager-owner
sudo -u mail-manager-oauth python3 - <<'PY'
import socket,errno
with socket.socket(socket.AF_UNIX) as s:
    try:s.connect("/run/mail-owner-approval-lab.sock")
    except PermissionError as e:assert e.errno==errno.EACCES
    else:raise SystemExit("Unexpected OAuth socket access")
print("LAB_OAUTH_DAC_DENIED")
PY
# Root can reach the socket but is NOT the authorized peer UID.
sudo /usr/bin/node "$LAB/release/ops/owner-approval-lab.ts" deny "$LAB"
test -z "$(sudo find "$LAB/reviewed" -mindepth 1 -maxdepth 1 -print -quit)"
sudo -u mail-manager-owner /usr/bin/node "$LAB/release/ops/owner-approval-lab.ts" allow "$LAB"
sudo /usr/bin/node "$LAB/release/ops/owner-approval-lab.ts" verify "$LAB"
sudo -u mail-manager-owner /usr/bin/node "$LAB/release/ops/owner-approval-lab.ts" deny "$LAB"
sudo /usr/bin/node "$LAB/release/ops/owner-approval-lab.ts" verify "$LAB"
sudo journalctl -u 'mail-owner-approval-lab@*.service' -n 40 --no-pager -o cat | grep -q '^LAB_SYNTHETIC_MOUNTS_CERTIFIED$'
sudo systemctl stop "$UNIT" 'mail-owner-approval-lab@*.service'
sudo test ! -e /run/mail-owner-approval.sock
for s in mail-owner-web.service mail-owner-draft.socket mail-manager-oauth-gateway.service mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket; do systemctl is-active --quiet "$s"; done
echo LAB_PRIVILEGED_APPROVAL_BOUNDARY_OK
echo NO_PRODUCTION_APPROVAL
echo NO_REAL_DRAFT_CREATED
echo NO_EMAIL_SENT
