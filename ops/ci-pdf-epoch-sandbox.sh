#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# CI runner only; no production installation or live network.
set -Eeuo pipefail
umask 077
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(id -u)" != 0
test "$(ps -p 1 -o comm=)" = systemd
NODE="$(readlink -f "$(command -v node)")"
[[ "$NODE" = /opt/hostedtoolcache/*/bin/node ]]
test -x "$NODE"
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
STAGE="$(sudo mktemp -d /run/mail-pdf-epoch-ci.XXXXXXXX)"
[[ "$STAGE" =~ ^/run/mail-pdf-epoch-ci\.[a-zA-Z0-9]+$ ]]
UNIT="mail-pdf-epoch-ci-${STAGE##*.}.service"
cleanup(){
  local rc=$?
  trap - EXIT
  sudo systemctl stop "$UNIT" >/dev/null 2>&1 || true
  if sudo systemctl is-active --quiet "$UNIT";then
    echo PDF_CI_CLEANUP_REQUIRED >&2;exit 1
  fi
  sudo rm -rf -- "$STAGE" || rc=1
  exit "$rc"
}
trap cleanup EXIT
sudo chmod 0755 "$STAGE"
sudo install -d -m 0755 "$STAGE/src" "$STAGE/test" "$STAGE/test/fixtures" "$STAGE/ops" "$STAGE/node_modules"
# Explicit allowlist of source files only; no checkout metadata, secrets or production configuration.
for f in package.json src/pdf-epoch-fenced-lab.ts src/pdf-durable-review-lab.ts src/pdf-synthetic-integration-lab.ts src/pdf-synthetic-transport-lab.ts src/pdf-reference-only.ts src/pdf-reply-collector.ts src/reviewed-send.ts src/outbox.ts test/fixtures/pdf-epoch-worker.ts test/pdf-epoch-worker.test.ts ops/pdf-digest-broker.py ops/pdf-epoch-synthetic-broker.py ops/test_pdf_epoch_synthetic_broker.py ops/pdf-epoch-sandbox-ci.py;do
  git ls-files --error-unmatch "$f" >/dev/null
  test -f "$f" && test ! -L "$f"
  sudo install -m 0644 "$f" "$STAGE/$f"
done
test -d node_modules/zod && test ! -L node_modules/zod
test -z "$(find node_modules/zod -type l -print -quit)"
sudo cp -a node_modules/zod "$STAGE/node_modules/"
sudo chown -R root:root "$STAGE"
sudo find "$STAGE" -type d -exec chmod 0755 {} +
sudo find "$STAGE" -type f -exec chmod 0644 {} +
# Verify as the actual service identity, not root, before systemd starts.
for f in package.json test/fixtures/pdf-epoch-worker.ts test/pdf-epoch-worker.test.ts src/pdf-epoch-fenced-lab.ts src/pdf-reply-collector.ts node_modules/zod/package.json;do
  test -r "$STAGE/$f" && test -f "$STAGE/$f"
  sudo cmp -- "$f" "$STAGE/$f"
done
echo PDF_EPOCH_STAGE_READABLE_OK
sudo systemd-run --wait --pipe --collect --unit="$UNIT" \
  --property="User=$(id -u)" --property="Group=$(id -g)" \
  --property="WorkingDirectory=$STAGE" \
  --property=NoNewPrivileges=yes --property=ProtectSystem=strict \
  --property=ProtectHome=yes --property=PrivateTmp=yes --property=PrivateDevices=yes \
  --property=PrivateNetwork=yes --property=RestrictAddressFamilies=AF_UNIX \
  --property=IPAddressDeny=any --property=CapabilityBoundingSet= \
  --property=ProtectKernelTunables=yes --property=ProtectKernelModules=yes \
  --property=ProtectControlGroups=yes --property=RestrictSUIDSGID=yes \
  --property="ReadOnlyPaths=$STAGE" --property=UMask=0077 \
  --property=MemoryMax=512M --property=TasksMax=96 --property=RuntimeMaxSec=90s \
  --setenv="PATH=$(dirname "$NODE"):/usr/bin:/bin" --setenv=LANG=C.UTF-8 \
  /usr/bin/python3 -I -B "$STAGE/ops/pdf-epoch-sandbox-ci.py"
echo PDF_EPOCH_CI_SANDBOX_OK
