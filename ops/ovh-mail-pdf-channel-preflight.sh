#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# OVH read-only preflight: no staging, service changes, network or secret reads.
set -Eeuo pipefail
export LC_ALL=C
test "$(id -u)" != 0
test "$(hostname -s)" = kairoseth-devops-01
test "$(ps -p 1 -o comm=)" = systemd
test "$(systemctl show mail-manager-oauth-gateway.service -p ActiveState --value)" = active
test "$(systemctl show mail-manager-oauth-gateway.service -p WorkingDirectory --value)" = /opt/mail-manager-oauth/current
test "$(systemctl show mail-owner-web.service -p ActiveState --value)" = active
test "$(systemctl show mail-owner-approval.socket -p ActiveState --value)" = active
test "$(systemctl show mail-pdf-digest.socket -p LoadState --value)" = not-found
test "$(systemctl show mail-pdf-digest-lab.socket -p LoadState --value)" = not-found
test ! -e /run/mail-pdf-digest.sock
test ! -e /run/mail-pdf-digest-lab.sock
test -z "$(systemctl list-units --all --no-legend --no-pager 'mail-pdf-channel-ovh-*' | awk 'NF{print $1}')"
test -z "$(systemctl list-unit-files --no-legend --no-pager 'mail-pdf-channel-ovh-*' | awk 'NF{print $1}')"
test -z "$(find /run -maxdepth 1 -name 'mail-pdf-channel-ovh.*' -print -quit)"
test -z "$(find /run/systemd/system -maxdepth 1 -name 'mail-pdf-channel-ovh-*' -print -quit)"
/usr/bin/node -e 'if(Number(process.versions.node.split(".")[0])<24)process.exit(1); console.log("NODE_MAJOR="+process.versions.node.split(".")[0])'
/usr/bin/python3 -c 'import select,socket,sqlite3,tarfile; assert hasattr(select,"POLLRDHUP") and hasattr(socket,"SO_PEERCRED") and hasattr(tarfile,"data_filter"); print("PYTHON_RUNTIME_OK")'
systemctl --version | head -n 1
for user in mail-manager-owner mail-manager-oauth;do
  uid="$(id -u "$user")"
  test "$uid" -gt 0
done
test "$(id -u mail-manager-owner)" != "$(id -u mail-manager-oauth)"
echo PDF_OVH_PREFLIGHT_OK
echo NO_SERVICE_CHANGES
echo NO_NETWORK
echo NO_PDF_TRANSFER
