#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Exact installed unit sandbox with a non-publishing temporary probe.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
REF="$1"
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
BASE=16067e92f6274387e9142d94d8a16c3314eea0d2
NEW=df22cf65c68e80960e868c149b3eae480b61ff6d
DEST=/opt/mail-manager-owner/current
SYSTEM=/run/systemd/system
SOCKET=mail-owner-approval-boundary.socket
TEMPLATE=mail-owner-approval-boundary@.service
SOCK=/run/mail-owner-approval-boundary.sock
WORK="$(mktemp -d)"
LAB=""
CREATED=0
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$CREATED" = 1 ];then
    sudo systemctl stop "$SOCKET" 'mail-owner-approval-boundary@*.service' >/dev/null 2>&1 || true
    if systemctl is-active --quiet "$SOCKET" || sudo test -e "$SOCK";then
      echo BOUNDARY_PROBE_CLEANUP_REQUIRED
      rc=1
    else
      sudo rm -f "$SYSTEM/$SOCKET" "$SYSTEM/$TEMPLATE" || rc=1
      sudo systemctl daemon-reload || rc=1
    fi
  fi
  if [[ "$LAB" =~ ^/run/mail-owner-boundary\.[A-Za-z0-9]+$ ]];then sudo rm -rf -- "$LAB";fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "BROKER_BOUNDARY_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
sudo -v
services=(mail-owner-web.service mail-owner-draft.socket mail-owner-caddy-bridge.socket mail-manager-oauth-gateway.service mail-manager-caddy-bridge.socket mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket)
for s in "${services[@]}";do systemctl is-active --quiet "$s";done
test "$(systemctl show mail-owner-web.service -p Environment --value)" = 'NODE_ENV=production MAIL_OWNER_APPROVAL_ENABLED=0 MAIL_OWNER_EDGE_SOURCE_REQUIRED=1'
test "$(systemctl show mail-owner-approval.socket -p ActiveState --value)" = inactive
test "$(systemctl is-enabled mail-owner-approval.socket || true)" = disabled
sudo test ! -e /run/mail-owner-approval.sock
test "$(systemctl show "$SOCKET" -p LoadState --value)" = not-found
systemctl list-unit-files --no-legend --no-pager > "$WORK/unit-files"
test -z "$(awk '$1 ~ /^mail-owner-approval-boundary@.*\.service$/ {print $1}' "$WORK/unit-files")"
for p in "$SYSTEM/$SOCKET" "$SYSTEM/$TEMPLATE" "$SOCK";do sudo test ! -e "$p";sudo test ! -L "$p";done
test -z "$(sudo find "$DEST" \( -type l -o ! -user root -o -perm /022 \) -print -quit)"
git show "$BASE:ops/mail-owner-approval-production.service.example" > "$WORK/service"
sudo cmp "$WORK/service" /etc/systemd/system/mail-owner-approval@.service
git show "$NEW:ops/mail-owner-approval.socket.example" > "$WORK/socket"
sudo cmp "$WORK/socket" /etc/systemd/system/mail-owner-approval.socket
for f in owner-approval-broker.py publish-owner-approval.ts reconcile-owner-approval.ts;do git show "$NEW:ops/$f" > "$WORK/exact";sudo cmp "$WORK/exact" "$DEST/ops/$f";done
git show "$BASE:ops/owner-approval-production-guard.py" > "$WORK/exact"
sudo cmp "$WORK/exact" "$DEST/ops/owner-approval-production-guard.py"
for f in owner-approval-publisher.ts owner-approval-reconciliation.ts;do git show "$NEW:src/$f" > "$WORK/exact";sudo cmp "$WORK/exact" "$DEST/src/$f";done
echo EXACT_INACTIVE_BROKER_VERIFIED
git show "$REF:ops/owner-approval-boundary-probe.py" > "$WORK/probe.py"
LAB="$(sudo mktemp -d /run/mail-owner-boundary.XXXXXXXX)"
sudo install -o root -g root -m 0600 "$WORK/probe.py" "$LAB/probe.py"
sed "s@/run/mail-owner-approval.sock@$SOCK@" "$WORK/socket" > "$WORK/$SOCKET"
python3 - "$WORK/service" "$WORK/$TEMPLATE" "$LAB" <<'PY'
import sys
s=open(sys.argv[1]).read()
old="ExecStart=/usr/bin/python3 -I -B /opt/mail-manager-owner/current/ops/owner-approval-production-guard.py"
assert s.count(old)==1
assert s.count("Environment=MAIL_OWNER_BROKER_ENABLED=0")==1
with open(sys.argv[2],"x") as f:f.write(s.replace(old,"ExecStart=/usr/bin/python3 -I -B "+sys.argv[3]+"/probe.py"))
PY
CREATED=1
sudo install -o root -g root -m 0644 "$WORK/$SOCKET" "$SYSTEM/$SOCKET"
sudo install -o root -g root -m 0644 "$WORK/$TEMPLATE" "$SYSTEM/$TEMPLATE"
sudo systemctl daemon-reload
sudo systemd-analyze verify "$SYSTEM/$SOCKET" "$SYSTEM/$TEMPLATE"
sudo systemctl start "$SOCKET"
test "$(sudo stat -c '%F:%a:%U:%G' "$SOCK")" = socket:660:root:mail-manager-owner
sudo -u mail-manager-oauth python3 - "$SOCK" <<'PY'
import socket,errno,sys
with socket.socket(socket.AF_UNIX) as s:
    try:s.connect(sys.argv[1])
    except PermissionError as e:assert e.errno==errno.EACCES
    else:raise SystemExit("OAUTH_ACCESS_UNEXPECTED")
print("BOUNDARY_OAUTH_DAC_DENIED")
PY
sudo -u mail-manager-owner python3 - "$SOCK" <<'PY'
import socket,sys
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(12)
    s.connect(sys.argv[1])
    data=b""
    while len(data)<64:
        part=s.recv(64-len(data))
        if not part:break
        data+=part
    assert data==b"BOUNDARY_OK\n"
print("PRODUCTION_MOUNT_BOUNDARY_AND_DISABLED_GATE_OK")
PY
sudo systemctl stop "$SOCKET" 'mail-owner-approval-boundary@*.service'
sudo test ! -e "$SOCK"
sudo test ! -e /run/mail-owner-approval.sock
test "$(systemctl show mail-owner-approval.socket -p ActiveState --value)" = inactive
for s in "${services[@]}";do systemctl is-active --quiet "$s";done
test "$(curl --noproxy '*' --proto '=https' -sS --max-time 10 -o /dev/null -w '%{http_code}' -H 'Origin: https://mail-mcp.kairoseth.com' --data 'csrf=invalid' https://mail-mcp.kairoseth.com/owner/approve)" = 404
echo EXISTING_SERVICES_PRESERVED
echo APPROVAL_ROUTE_BLOCKED
echo NO_PRODUCTION_APPROVAL
echo NO_EMAIL_SENT
