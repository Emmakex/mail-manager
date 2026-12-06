#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Transient read-only certification. No approval worker or socket is activated.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
REF="$1"
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
WORK="$(mktemp -d)"
LAB=""
UNIT="mail-owner-live-readonly-$(date +%s)-$$"
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ -n "$LAB" ]; then
    sudo systemctl stop "$UNIT.service" >/dev/null 2>&1 || true
    if systemctl is-active --quiet "$UNIT.service"; then echo READONLY_PROBE_CLEANUP_REQUIRED;rc=1
    else
      if [[ "$LAB" =~ ^/run/mail-owner-live-readonly\.[A-Za-z0-9]+$ ]]; then sudo rm -rf -- "$LAB";fi
    fi
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "OWNER_READONLY_PROBE_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
sudo -v
for s in mail-owner-web.service mail-owner-draft.socket mail-manager-oauth-gateway.service mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket; do systemctl is-active --quiet "$s"; done
sudo test ! -e /run/mail-owner-approval.sock
test "$(systemctl show mail-owner-approval.socket -p LoadState --value)" = not-found
for f in owner-live-readonly-probe.ts owner-live-readonly-guard.py; do git show "$REF:ops/$f" > "$WORK/$f"; done
LAB="$(sudo mktemp -d /run/mail-owner-live-readonly.XXXXXXXX)"
for f in owner-live-readonly-probe.ts owner-live-readonly-guard.py; do sudo install -o root -g root -m 0600 "$WORK/$f" "$LAB/$f";done
# Explicitly bind the real reviewed directory READ ONLY, unlike the eventual
# publisher. Keep the two DB directories and entire system read only.
sudo systemd-run --unit="$UNIT" --wait --pipe --collect --quiet \
  -p Type=exec -p User=root -p Group=root \
  -p NoNewPrivileges=yes -p ProtectSystem=strict -p ProtectHome=yes \
  -p PrivateTmp=yes -p PrivateDevices=yes -p PrivateNetwork=yes \
  -p ProtectKernelTunables=yes -p ProtectKernelModules=yes -p ProtectControlGroups=yes \
  -p RestrictSUIDSGID=yes -p RestrictAddressFamilies=AF_UNIX \
  -p 'CapabilityBoundingSet=CAP_DAC_READ_SEARCH CAP_CHOWN' \
  -p 'TemporaryFileSystem=/etc/mail-manager:ro' \
  -p 'BindReadOnlyPaths=/etc/mail-manager/reviewed' \
  -p 'ReadOnlyPaths=/var/lib/mail-manager /var/lib/mail-manager-owner' \
  -p 'InaccessiblePaths=/etc/mail-manager-oauth /etc/mail-crm /etc/mail-manager-owner' \
  -p MemoryMax=128M -p TasksMax=16 -p RuntimeMaxSec=15s \
  /usr/bin/python3 -I -B "$LAB/owner-live-readonly-guard.py" "$LAB/owner-live-readonly-probe.ts"
sudo test ! -e /run/mail-owner-approval.sock
for s in mail-owner-web.service mail-owner-draft.socket mail-manager-oauth-gateway.service mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket; do systemctl is-active --quiet "$s"; done
echo EXISTING_SERVICES_PRESERVED
echo APPROVAL_DISABLED
echo NO_PRODUCTION_APPROVAL
echo NO_EMAIL_SENT
