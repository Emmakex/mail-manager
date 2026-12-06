#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Hosted CI only; root-owned code and separate synthetic owner identity.
set -Eeuo pipefail
umask 077
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(id -u)" != 0
test "$(ps -p 1 -o comm=)" = systemd
test "$(id -u nobody)" != "$(id -u)"
NODE="$(readlink -f "$(command -v node)")"
[[ "$NODE" = /opt/hostedtoolcache/*/bin/node ]]
cd "$(git rev-parse --show-toplevel)"
STAGE="$(sudo mktemp -d /run/mail-pdf-intake-ci.XXXXXXXX)"
[[ "$STAGE" =~ ^/run/mail-pdf-intake-ci\.[a-zA-Z0-9]+$ ]]
NAME="mail-pdf-intake-ci-${STAGE##*.}"
OWNER="$NAME-owner.service"
SOCKET="$NAME.socket"
SERVICE="$NAME@.service"
cleanup(){
  local rc=$?
  trap - EXIT
  sudo systemctl stop "$SOCKET" "$NAME@*.service" "$OWNER" >/dev/null 2>&1 || true
  if sudo systemctl is-active --quiet "$SOCKET" || sudo systemctl is-active --quiet "$OWNER";then echo PDF_INTAKE_CLEANUP_REQUIRED >&2;exit 1;fi
  if systemctl list-units --state=active,activating,deactivating --no-legend --no-pager "$NAME@*.service" | grep -q "$NAME@";then echo PDF_INTAKE_CLEANUP_REQUIRED >&2;exit 1;fi
  sudo rm -f -- "/run/systemd/system/$SOCKET" "/run/systemd/system/$SERVICE" || rc=1
  sudo systemctl daemon-reload || rc=1
  sudo rm -rf -- "$STAGE" || rc=1
  exit "$rc"
}
trap cleanup EXIT
sudo chmod 0755 "$STAGE"
sudo install -d -m 0755 "$STAGE/src" "$STAGE/test" "$STAGE/test/fixtures" "$STAGE/ops" "$STAGE/node_modules"
for f in package.json src/pdf-reference-only.ts src/pdf-reference-intake-lab.ts src/pdf-intake-socket-lab.ts src/pdf-owner-review-lab.ts src/owner-review-session.ts src/pdf-epoch-fenced-lab.ts src/pdf-durable-review-lab.ts src/pdf-synthetic-integration-lab.ts src/pdf-synthetic-transport-lab.ts src/pdf-separated-worker-lab.ts src/pdf-separated-worker-protocol.ts src/pdf-reply-collector.ts src/reviewed-send.ts src/outbox.ts test/fixtures/pdf-intake-owner-ci.ts ops/pdf-intake-peer-ci.py;do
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
sudo install -d -o nobody -g "$(id -gn nobody)" -m 0700 "$STAGE/private"
sudo systemd-run --collect --unit="$OWNER" --property=User=nobody --property="Group=$(id -gn nobody)" \
  --property="WorkingDirectory=$STAGE" --property=ProtectSystem=strict --property="ReadWritePaths=$STAGE/private" \
  --property=NoNewPrivileges=yes --property=ProtectHome=yes --property=PrivateTmp=yes --property=PrivateDevices=yes \
  --property=PrivateNetwork=yes --property=RestrictAddressFamilies=AF_UNIX --property=IPAddressDeny=any \
  --property=CapabilityBoundingSet= --property=RuntimeMaxSec=90s --property=UMask=0077 \
  "$NODE" --input-type=module -e "import {pathToFileURL} from 'node:url'; process.argv.splice(1,0,'fixture'); await import(pathToFileURL('$STAGE/test/fixtures/pdf-intake-owner-ci.ts').href);" "$STAGE/private" "$(id -u)"
for i in {1..100};do
  if sudo test -S "$STAGE/private/owner.sock";then break;fi
  systemctl is-active --quiet "$OWNER" || { sudo journalctl -u "$OWNER" -n 15 --no-pager;exit 1; }
  sleep .1
done
sudo test -S "$STAGE/private/owner.sock"
# The gateway cannot connect to the owner's internal socket or read its state.
python3 - "$STAGE/private/owner.sock" <<'PY'
import socket,sys
with socket.socket(socket.AF_UNIX) as s:
    try:s.connect(sys.argv[1])
    except PermissionError:pass
    else:raise SystemExit("OWNER_PRIVATE_SOCKET_EXPOSED")
print("PDF_INTAKE_PRIVATE_OWNER_DAC_OK")
PY
test ! -e "/run/systemd/system/$SOCKET"
test ! -e "/run/systemd/system/$SERVICE"
sudo tee "/run/systemd/system/$SOCKET" >/dev/null <<EOF
[Socket]
ListenStream=$STAGE/gateway.sock
Accept=yes
SocketUser=root
SocketGroup=$(id -g)
SocketMode=0660
RemoveOnStop=yes
MaxConnections=4
EOF
sudo tee "/run/systemd/system/$SERVICE" >/dev/null <<EOF
[Service]
Type=exec
User=nobody
Group=$(id -gn nobody)
WorkingDirectory=$STAGE
ExecStart=/usr/bin/python3 -I -B $STAGE/ops/pdf-intake-peer-ci.py $(id -u)
StandardInput=socket
StandardOutput=journal
StandardError=journal
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
PrivateNetwork=yes
RestrictAddressFamilies=AF_UNIX
IPAddressDeny=any
CapabilityBoundingSet=
UMask=0077
RuntimeMaxSec=12s
EOF
sudo systemctl daemon-reload
sudo systemctl start "$SOCKET"
test "$(stat -c '%u:%g:%a' "$STAGE/gateway.sock")" = "0:$(id -g):660"
sudo /usr/bin/python3 - "$STAGE/gateway.sock" <<'PY'
import socket,struct,json,sys
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(5);s.connect(sys.argv[1])
    data=b""
    while True:
        p=s.recv(4101-len(data))
        if not p:break
        data+=p
        assert len(data)<=4100
    assert len(data)>=5 and struct.unpack("!I",data[:4])[0]==len(data)-4
    assert json.loads(data[4:])=={"ok":False,"error":"PDF laboratory intake unavailable."}
print("PDF_INTAKE_WRONG_UID_DENIED")
PY
node test/fixtures/pdf-intake-gateway-ci.ts "$STAGE/gateway.sock" "$(id -g)"
sudo journalctl -u "$OWNER" --no-pager -o cat | grep -Fx PDF_INTAKE_OWNER_REVIEW_ONLY_OK >/dev/null
echo PDF_INTAKE_OWNER_REVIEW_ONLY_OK
echo PDF_INTAKE_CROSS_UID_CI_OK
