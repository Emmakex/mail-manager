#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Synthetic only: GitHub hosted CI or the known OVH operator. No production service changes.
set -Eeuo pipefail
umask 077
test "$#" = 2
test "$1" = --synthetic-only
REF="$2"
[[ "$REF" =~ ^[0-9a-f]{40}$ ]]
test "$(git rev-parse HEAD)" = "$REF"
test -z "$(git status --porcelain --untracked-files=no)"
test "$(id -u)" != 0
test "$(ps -p 1 -o comm=)" = systemd
if [[ "${GITHUB_ACTIONS:-}" = true ]];then
  test "${RUNNER_ENVIRONMENT:-}" = github-hosted
  NODE="$(readlink -f "$(command -v node)")"
  [[ "$NODE" = /opt/hostedtoolcache/*/bin/node ]]
else
  test "$(hostname -s)" = kairoseth-devops-01
  test "$(id -un)" = ubuntu
  NODE=/usr/bin/node
fi
"$NODE" -e 'if(Number(process.versions.node.split(".")[0])<24)process.exit(1)'
test "$(id -u nobody)" != "$(id -u)"
test -d node_modules/zod && test ! -L node_modules/zod
test -z "$(find node_modules/zod -type l -print -quit)"
# Only locked dependencies installed with npm ci --ignore-scripts are expected.
sudo -v
snapshot(){
  for s in mail-manager-oauth-gateway.service mail-owner-web.service mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer;do
    printf '%s\n' "$s"
    systemctl show "$s" -p ActiveState -p MainPID -p ActiveEnterTimestampMonotonic -p WorkingDirectory
  done
}
BEFORE="$(snapshot)"
STAGE="$(sudo mktemp -d /run/mail-commercial-ci.XXXXXXXX)"
[[ "$STAGE" =~ ^/run/mail-commercial-ci\.[a-zA-Z0-9]+$ ]]
NAME="mail-commercial-ci-${STAGE##*.}"
SOCKET="$NAME.socket"
SERVICE="$NAME@.service"
ROLLBACK="$NAME-rollback"
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  if sudo test -f "$STAGE/rollback.sh";then
    sudo bash "$STAGE/rollback.sh" || { echo COMMERCIAL_CLEANUP_REQUIRED >&2;exit 1; }
  else
    sudo rm -rf -- "$STAGE" || exit 1
  fi
  sudo systemctl stop "$ROLLBACK.timer" >/dev/null 2>&1 || true
  test "$(snapshot)" = "$BEFORE" || rc=1
  test ! -e "$STAGE" || rc=1
  test ! -e "/run/systemd/system/$SOCKET" || rc=1
  test ! -e "/run/systemd/system/$SERVICE" || rc=1
  if [ "$rc" = 0 ];then echo COMMERCIAL_ISOLATED_ROLLBACK_OK;echo EXISTING_SERVICES_UNCHANGED;echo NO_EXTERNAL_PDF_DOWNLOADED;echo NO_EMAIL_SENT;fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
sudo chmod 0755 "$STAGE"
# Archive only the pinned committed sources, not working files or credentials.
git archive "$REF" package.json src ops/commercial-pdf-storage-broker.py ops/commercial-pdf-storage-lock.py ops/pdf-channel-cancel-lab.py ops/commercial-pdf-isolated-broker.py test/fixtures/commercial-pdf-isolated-common.ts test/fixtures/commercial-pdf-isolated-worker.ts test/fixtures/commercial-pdf-isolated-issuer.ts | sudo tar -x -C "$STAGE" --no-same-owner --no-same-permissions
sudo install -d -m 0755 "$STAGE/node_modules"
sudo cp -a node_modules/zod "$STAGE/node_modules/"
sudo chown -R root:root "$STAGE"
sudo find "$STAGE" -type d -exec chmod 0755 {} +
sudo find "$STAGE" -type f -exec chmod 0644 {} +
sudo install -d -o nobody -g "$(id -gn nobody)" -m 0700 "$STAGE/private" "$STAGE/private/packages"
test ! -e "/run/systemd/system/$SOCKET"
test ! -e "/run/systemd/system/$SERVICE"
sudo tee "$STAGE/rollback.sh" >/dev/null <<EOF
#!/bin/bash
set -Eeuo pipefail
systemctl stop '$SOCKET' >/dev/null 2>&1 || true
systemctl stop '$NAME@*.service' >/dev/null 2>&1 || true
if systemctl is-active --quiet '$SOCKET';then exit 1;fi
if systemctl list-units --state=active,activating,deactivating --no-legend --no-pager '$NAME@*.service' | grep -q '$NAME@';then exit 1;fi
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
SocketUser=root
SocketGroup=$(id -g)
SocketMode=0660
RemoveOnStop=yes
MaxConnections=1
EOF
sudo tee "/run/systemd/system/$SERVICE" >/dev/null <<EOF
[Service]
Type=exec
User=nobody
Group=$(id -gn nobody)
WorkingDirectory=$STAGE
ExecStart=/usr/bin/python3 -I -B $STAGE/ops/commercial-pdf-isolated-broker.py $(id -u) $NODE
StandardInput=socket
StandardOutput=journal
StandardError=journal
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
ReadWritePaths=$STAGE/private
MemoryMax=160M
TasksMax=24
RuntimeMaxSec=20s
KillMode=control-group
EOF
sudo systemctl daemon-reload
sudo systemd-analyze verify "/run/systemd/system/$SOCKET" "/run/systemd/system/$SERVICE"
sudo systemctl start "$SOCKET"
test "$(stat -c '%u:%a' "$STAGE/worker.sock")" = 0:660
test ! -r "$STAGE/private"
sudo /usr/bin/python3 - "$STAGE/worker.sock" <<'PY'
import socket,struct,json,sys
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(8);s.connect(sys.argv[1])
    raw=b""
    while True:
        part=s.recv(4101-len(raw))
        if not part:break
        raw+=part
        assert len(raw)<=4100
    assert len(raw)>=5 and struct.unpack("!I",raw[:4])[0]==len(raw)-4
    assert json.loads(raw[4:])["ok"] is False
print("COMMERCIAL_ISOLATED_WRONG_UID_DENIED")
PY
"$NODE" "$STAGE/test/fixtures/commercial-pdf-isolated-issuer.ts" "$STAGE/worker.sock"
sudo systemctl stop "$SOCKET"
sudo systemctl stop "$NAME@*.service" >/dev/null 2>&1 || true
sudo -u nobody "$NODE" "$STAGE/test/fixtures/commercial-pdf-isolated-worker.ts" "$STAGE" verify-cleanup
echo COMMERCIAL_ISOLATED_STORAGE_OK
