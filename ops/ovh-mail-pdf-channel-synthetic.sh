#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# OVH operator only: temporary socket activation, synthetic document, no IP egress.
set -Eeuo pipefail
umask 077
test "$#" = 2
test "$1" = --synthetic-only
PACKAGE="$(realpath -e -- "$2")"
test -f "$PACKAGE"
test "$(hostname -s)" = kairoseth-devops-01
test "$(id -un)" = ubuntu
test "$(id -u)" != 0
test "$(ps -p 1 -o comm=)" = systemd
NODE=/usr/bin/node
test -x "$NODE"
cd "$(git rev-parse --show-toplevel)"
bash ops/ovh-mail-pdf-channel-preflight.sh
sudo -v
services=(mail-manager-oauth-gateway.service mail-owner-web.service mail-owner-approval.socket mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket)
snapshot(){
  for s in "${services[@]}";do
    systemctl is-active --quiet "$s" || return 1
    printf '%s\n' "$s"
    systemctl show "$s" -p ActiveState -p MainPID -p ActiveEnterTimestampMonotonic -p WorkingDirectory || return 1
  done
}
BEFORE="$(snapshot)"
WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT
mkdir -p "$WORK/stage/node_modules/zod"
cp package-lock.json "$WORK/stage/package-lock.json"
VERSION="$(python3 - "$WORK/stage/package-lock.json" <<'PY'
import json,sys,re
p=json.load(open(sys.argv[1]))["packages"]["node_modules/zod"]
assert re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+",p["version"])
assert p["resolved"]=="https://registry.npmjs.org/zod/-/zod-"+p["version"]+".tgz"
print(p["version"])
PY
)"
test "$(stat -c %s -- "$PACKAGE")" -le 10485760
cp -- "$PACKAGE" "$WORK/zod-$VERSION.tgz"
test "$(stat -c %s -- "$WORK/zod-$VERSION.tgz")" -le 10485760
python3 - "$WORK/stage/package-lock.json" "$WORK/zod-$VERSION.tgz" <<'PY'
import base64,hashlib,json,sys
expected=json.load(open(sys.argv[1]))["packages"]["node_modules/zod"]["integrity"]
actual="sha512-"+base64.b64encode(hashlib.sha512(open(sys.argv[2],"rb").read()).digest()).decode()
assert actual==expected
print("PDF_CHANNEL_DEPENDENCY_INTEGRITY_OK")
PY
python3 - "$WORK/zod-$VERSION.tgz" "$WORK/stage/node_modules/zod" <<'PY'
import sys,tarfile
from pathlib import PurePosixPath
with tarfile.open(sys.argv[1],"r:gz") as archive:
    members=archive.getmembers()
    if len(members)>20000 or sum(m.size for m in members)>100*1024*1024:
        raise SystemExit("PDF_CHANNEL_ARCHIVE_LIMIT")
    for m in members:
        path=PurePosixPath(m.name)
        if path.is_absolute() or not path.parts or path.parts[0]!="package" or ".." in path.parts or not (m.isfile() or m.isdir()):
            raise SystemExit("PDF_CHANNEL_ARCHIVE_MEMBER_REJECTED")
    for m in members:
        parts=PurePosixPath(m.name).parts[1:]
        if not parts:
            if not m.isdir():raise SystemExit("PDF_CHANNEL_ARCHIVE_MEMBER_REJECTED")
            continue
        m.name="/".join(parts)
        archive.extract(m,sys.argv[2],filter="data")
print("PDF_CHANNEL_DEPENDENCY_EXTRACTED")
PY

STAGE="$(sudo mktemp -d /run/mail-pdf-channel-ovh.XXXXXXXX)"
[[ "$STAGE" =~ ^/run/mail-pdf-channel-ovh\.[a-zA-Z0-9]+$ ]]
NAME="mail-pdf-channel-ovh-${STAGE##*.}"
SOCKET="$NAME.socket"
SERVICE="$NAME@.service"
ROLLBACK="$NAME-rollback"
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  local cleaned=1
  if sudo test -f "$STAGE/rollback.sh";then
    sudo bash "$STAGE/rollback.sh" || cleaned=0
  else
    sudo rm -rf -- "$STAGE" || cleaned=0
  fi
  if [ "$cleaned" = 1 ];then
    sudo systemctl stop "$ROLLBACK.timer" >/dev/null 2>&1 || true
    sudo systemctl reset-failed "$ROLLBACK.service" "$ROLLBACK.timer" >/dev/null 2>&1 || true
  else
    echo PDF_OVH_CLEANUP_REQUIRED >&2
    rc=1
  fi
  rm -rf -- "$WORK"
  if [ "$rc" = 0 ];then
    local after
    after="$(snapshot)" || rc=1
    test "$after" = "$BEFORE" || rc=1
    test ! -e "$STAGE" || rc=1
    test ! -e "/run/systemd/system/$SOCKET" || rc=1
    test ! -e "/run/systemd/system/$SERVICE" || rc=1
    test "$(systemctl show "$SOCKET" -p ActiveState --value)" = inactive || rc=1
    test "$(systemctl show "$ROLLBACK.timer" -p ActiveState --value)" = inactive || rc=1
    if [ "$rc" = 0 ];then
      echo PDF_OVH_EXISTING_SERVICES_UNCHANGED
      echo PDF_OVH_TEMPORARY_CHANNEL_CLEANED
      echo NO_EXTERNAL_PDF_DOWNLOADED
      echo NO_EMAIL_SENT
    fi
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'printf "PDF_OVH_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
sudo chmod 0755 "$STAGE"
sudo install -d -m 0755 "$STAGE/src" "$STAGE/test" "$STAGE/test/fixtures" "$STAGE/ops" "$STAGE/node_modules"
for f in package.json src/pdf-separated-worker-protocol.ts src/pdf-reference-only.ts src/chatgpt-pdf-download.ts src/pdf-reply-collector.ts src/reviewed-send.ts src/outbox.ts test/fixtures/pdf-separated-worker.ts ops/pdf-digest-broker.py ops/pdf-epoch-synthetic-broker.py ops/pdf-separated-channel-ci.py ops/pdf-channel-cancel-lab.py;do
  git ls-files --error-unmatch "$f" >/dev/null
  test -f "$f" && test ! -L "$f"
  sudo install -m 0644 "$f" "$STAGE/$f"
  sudo cmp -- "$f" "$STAGE/$f"
done
sudo cp -a "$WORK/stage/node_modules/zod" "$STAGE/node_modules/"
sudo chown -R root:root "$STAGE"
sudo find "$STAGE" -type d -exec chmod 0755 {} +
sudo find "$STAGE" -type f -exec chmod 0644 {} +
# Stage only the exact synthetic issuer dependencies; do not use production files.
for f in src/owner-review-session.ts src/pdf-owner-review-lab.ts src/pdf-epoch-fenced-lab.ts src/pdf-durable-review-lab.ts src/pdf-synthetic-integration-lab.ts src/pdf-synthetic-transport-lab.ts src/pdf-separated-worker-lab.ts src/pdf-separated-socket-lab.ts test/fixtures/pdf-channel-issuer.ts;do
  git ls-files --error-unmatch "$f" >/dev/null
  test -f "$f" && test ! -L "$f"
  sudo install -m 0644 "$f" "$STAGE/$f"
  sudo cmp -- "$f" "$STAGE/$f"
done
sudo install -d -o "$(id -u)" -g "$(id -g)" -m 0700 "$STAGE/issuer"
printf 'synthetic-owner-only\n' > "$STAGE/issuer/private"
test "$(cat "$STAGE/issuer/private")" = synthetic-owner-only
test ! -e "/run/systemd/system/$SOCKET"
test ! -e "/run/systemd/system/$SERVICE"
# Root-owned rollback, armed before any unit is created. No production service names.
sudo tee "$STAGE/rollback.sh" >/dev/null <<EOF
#!/bin/bash
set -Eeuo pipefail
systemctl stop '$SOCKET' >/dev/null 2>&1 || true
systemctl stop '$NAME@*.service' >/dev/null 2>&1 || true
if systemctl is-active --quiet '$SOCKET' || test -S '$STAGE/worker.sock';then
  echo PDF_OVH_CLEANUP_REQUIRED >&2;exit 1
fi
if systemctl list-units --state=active,activating,deactivating --no-legend --no-pager '$NAME@*.service' | grep -q '$NAME@';then
  echo PDF_OVH_CLEANUP_REQUIRED >&2;exit 1
fi
rm -f -- '/run/systemd/system/$SOCKET' '/run/systemd/system/$SERVICE'
systemctl daemon-reload
rm -rf -- '$STAGE'
EOF
sudo chmod 0700 "$STAGE/rollback.sh"
sudo systemd-run --collect --unit="$ROLLBACK" --on-active=3min /bin/bash "$STAGE/rollback.sh"
sudo systemctl is-active --quiet "$ROLLBACK.timer"
sudo tee "/run/systemd/system/$SOCKET" >/dev/null <<EOF
[Socket]
ListenStream=$STAGE/worker.sock
Accept=yes
SocketUser=$(id -u)
SocketGroup=$(id -g)
SocketMode=0600
RemoveOnStop=yes
MaxConnections=4
EOF
sudo tee "/run/systemd/system/$SERVICE" >/dev/null <<EOF
[Service]
Type=exec
DynamicUser=yes
WorkingDirectory=$STAGE
ExecStart=/usr/bin/python3 -I -B $STAGE/ops/pdf-separated-channel-ci.py $(id -u)
StandardInput=socket
StandardOutput=journal
StandardError=journal
Environment=PATH=$(dirname "$NODE"):/usr/bin:/bin
Environment=LANG=C.UTF-8
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
PrivateNetwork=yes
RestrictAddressFamilies=AF_UNIX
IPAddressDeny=any
CapabilityBoundingSet=
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
ReadOnlyPaths=$STAGE
MemoryMax=256M
TasksMax=32
RuntimeMaxSec=20s
EOF
sudo systemctl daemon-reload
sudo systemd-analyze verify "/run/systemd/system/$SOCKET" "/run/systemd/system/$SERVICE"
sudo systemctl start "$SOCKET"
test -S "$STAGE/worker.sock"
test "$(stat -c '%u:%a' "$STAGE/worker.sock")" = "$(id -u):600"
# Root can bypass DAC but must be rejected by the actual broker's peer credential gate.
sudo /usr/bin/python3 - "$STAGE/worker.sock" <<'PY'
import socket,struct,json,sys
def exact(s,n):
    data=b""
    while len(data)<n:
        p=s.recv(n-len(data))
        if not p:raise RuntimeError("incomplete")
        data+=p
    return data
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(8);s.connect(sys.argv[1])
    n=struct.unpack("!I",exact(s,4))[0]
    assert 0<n<=4096
    assert json.loads(exact(s,n))=={"ok":False,"error":"PDF synthetic broker rejected."}
print("PDF_CHANNEL_WRONG_UID_DENIED")
PY
for role in mail-manager-owner mail-manager-oauth;do
  sudo -u "$role" /usr/bin/python3 - "$STAGE/worker.sock" <<'PY'
import socket,errno,sys
with socket.socket(socket.AF_UNIX) as s:
    try:s.connect(sys.argv[1])
    except PermissionError as e:assert e.errno==errno.EACCES
    else:raise SystemExit("PRODUCTION_UID_SOCKET_ACCESS_UNEXPECTED")
PY
done
echo PDF_OVH_PRODUCTION_UIDS_DAC_DENIED
/usr/bin/node --input-type=module -e "import {pathToFileURL} from 'node:url'; await import(pathToFileURL(process.argv[1]).href);" "$STAGE/test/fixtures/pdf-channel-issuer.ts" "$STAGE/worker.sock"
test "$(cat "$STAGE/issuer/private")" = synthetic-owner-only
sudo journalctl -u "$NAME@*.service" --no-pager -o cat | grep -Fx PDF_OVH_WORKER_UID_DAC_MOUNTS_NETWORK_OK >/dev/null
echo PDF_OVH_WORKER_UID_DAC_MOUNTS_NETWORK_OK
echo PDF_OVH_SYNTHETIC_CHANNEL_OK
