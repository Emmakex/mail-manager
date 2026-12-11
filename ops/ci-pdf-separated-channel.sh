#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Hosted CI only: temporary socket activation, synthetic document, no IP egress.
set -Eeuo pipefail
umask 077
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(id -u)" != 0
test "$(ps -p 1 -o comm=)" = systemd
NODE="$(readlink -f "$(command -v node)")"
[[ "$NODE" = /opt/hostedtoolcache/*/bin/node ]]
cd "$(git rev-parse --show-toplevel)"
STAGE="$(sudo mktemp -d /run/mail-pdf-channel-ci.XXXXXXXX)"
[[ "$STAGE" =~ ^/run/mail-pdf-channel-ci\.[a-zA-Z0-9]+$ ]]
NAME="mail-pdf-channel-ci-${STAGE##*.}"
SOCKET="$NAME.socket"
SERVICE="$NAME@.service"
cleanup(){
  local rc=$?
  trap - EXIT
  sudo systemctl stop "$SOCKET" >/dev/null 2>&1 || true
  sudo systemctl stop "$NAME@*.service" >/dev/null 2>&1 || true
  if sudo systemctl is-active --quiet "$SOCKET";then echo PDF_CHANNEL_CLEANUP_REQUIRED >&2;exit 1;fi
  sudo rm -f -- "/run/systemd/system/$SOCKET" "/run/systemd/system/$SERVICE" || rc=1
  sudo systemctl daemon-reload || rc=1
  sudo rm -rf -- "$STAGE" || rc=1
  exit "$rc"
}
trap cleanup EXIT
sudo chmod 0755 "$STAGE"
sudo install -d -m 0755 "$STAGE/src" "$STAGE/test" "$STAGE/test/fixtures" "$STAGE/ops" "$STAGE/node_modules"
for f in package.json src/pdf-separated-worker-protocol.ts src/pdf-reference-only.ts src/chatgpt-pdf-download.ts src/pdf-reply-collector.ts src/reviewed-send.ts src/outbox.ts test/fixtures/pdf-separated-worker.ts ops/pdf-digest-broker.py ops/pdf-epoch-synthetic-broker.py ops/pdf-separated-channel-ci.py ops/pdf-channel-cancel-lab.py;do
  git ls-files --error-unmatch "$f" >/dev/null
  test -f "$f" && test ! -L "$f"
  sudo install -m 0644 "$f" "$STAGE/$f"
  sudo cmp -- "$f" "$STAGE/$f"
done
test -d node_modules/zod && test ! -L node_modules/zod
test -z "$(find node_modules/zod -type l -print -quit)"
sudo cp -a node_modules/zod "$STAGE/node_modules/"
sudo chown -R root:root "$STAGE"
sudo find "$STAGE" -type d -exec chmod 0755 {} +
sudo find "$STAGE" -type f -exec chmod 0644 {} +
test ! -e "/run/systemd/system/$SOCKET"
test ! -e "/run/systemd/system/$SERVICE"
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
node test/fixtures/pdf-channel-issuer.ts "$STAGE/worker.sock"
echo PDF_CHANNEL_CI_OK
