#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Hosted CI only, temporary service and synthetic data; no live egress.
set -Eeuo pipefail
umask 077
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(id -u)" != 0
test "$(ps -p 1 -o comm=)" = systemd
NODE="$(readlink -f "$(command -v node)")"
[[ "$NODE" = /opt/hostedtoolcache/*/bin/node ]]
cd "$(git rev-parse --show-toplevel)"
STAGE="$(sudo mktemp -d /run/mail-pdf-separated-ci.XXXXXXXX)"
[[ "$STAGE" =~ ^/run/mail-pdf-separated-ci\.[a-zA-Z0-9]+$ ]]
UNIT="mail-pdf-separated-ci-${STAGE##*.}.service"
cleanup(){
  local rc=$?
  trap - EXIT
  sudo systemctl stop "$UNIT" >/dev/null 2>&1 || true
  if sudo systemctl is-active --quiet "$UNIT";then echo PDF_SEPARATED_CLEANUP_REQUIRED >&2;exit 1;fi
  sudo rm -rf -- "$STAGE" || rc=1
  exit "$rc"
}
trap cleanup EXIT
sudo chmod 0755 "$STAGE"
sudo install -d -m 0755 "$STAGE/src" "$STAGE/test" "$STAGE/test/fixtures" "$STAGE/ops" "$STAGE/node_modules"
for f in package.json src/pdf-separated-worker-protocol.ts src/pdf-reference-only.ts src/chatgpt-pdf-download.ts src/pdf-reply-collector.ts src/reviewed-send.ts src/outbox.ts test/fixtures/pdf-separated-worker.ts ops/pdf-separated-isolation-ci.py;do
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
# Positive owner control: fixture owned and readable by runner, not root or worker.
sudo install -d -o "$(id -u)" -g "$(id -g)" -m 0700 "$STAGE/issuer"
printf 'synthetic-owner-only\n' > "$STAGE/issuer/private"
test "$(cat "$STAGE/issuer/private")" = synthetic-owner-only
# Separate transient service UID; no reusable account or permissions installed.
sudo systemd-run --wait --pipe --collect --unit="$UNIT" \
  --property=DynamicUser=yes \
  --property="WorkingDirectory=$STAGE" \
  --property=NoNewPrivileges=yes --property=ProtectSystem=strict \
  --property=ProtectHome=yes --property=PrivateTmp=yes --property=PrivateDevices=yes \
  --property=PrivateNetwork=yes --property=RestrictAddressFamilies=AF_UNIX \
  --property=IPAddressDeny=any --property=CapabilityBoundingSet= \
  --property=ProtectKernelTunables=yes --property=ProtectKernelModules=yes \
  --property=ProtectControlGroups=yes --property=RestrictSUIDSGID=yes \
  --property="ReadOnlyPaths=$STAGE" --property=UMask=0077 \
  --property=MemoryMax=256M --property=TasksMax=32 --property=RuntimeMaxSec=45s \
  --setenv="PATH=$(dirname "$NODE"):/usr/bin:/bin" --setenv=LANG=C.UTF-8 \
  /usr/bin/python3 -I -B "$STAGE/ops/pdf-separated-isolation-ci.py" "$(id -u)"
test "$(cat "$STAGE/issuer/private")" = synthetic-owner-only
echo PDF_SEPARATED_CI_IDENTITY_OK
