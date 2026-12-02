#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Read-only host check; no secrets, installations, firewall changes or network calls.
set -euo pipefail
export LC_ALL=C
port=18765
fail=0
check() {
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then printf 'PASS %s\n' "$name"
  else printf 'FAIL %s\n' "$name"; fail=1; fi
}
check "Linux host" test "$(uname -s)" = Linux
check "Node.js 24 LTS" bash -c 'node -e "process.exit(/^24\\./.test(process.versions.node)?0:1)"'
check "npm available" command -v npm
check "systemd available" command -v systemctl
check "dedicated account exists" getent passwd mail-manager
check "ss available" command -v ss
check "loopback staging port free" bash -c 'command -v ss >/dev/null && listeners=$(ss -H -ltn "sport = :18765") && test -z "$listeners"'
check "no existing staging service" bash -c 'command -v systemctl >/dev/null && state=$(systemctl show -p LoadState --value mail-manager-staging.service 2>/dev/null) && test "$state" = not-found'
printf 'Staging port: %s\n' "$port"
printf 'No changes applied.\n'
exit "$fail"
