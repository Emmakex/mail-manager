#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Read-only production readiness inventory. No secrets, network, install or sends.
set -u
export LC_ALL=C
export PATH=/usr/local/bin:/usr/bin:/bin
if [ "$(id -u)" != 0 ]; then
  printf 'Run as root for accurate read-only checks.\n'; exit 2
fi
report() {
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then printf 'OK      %s\n' "$name"
  else printf 'PENDING %s\n' "$name"; fi
}
protected_dir() {
  [ -d "$1" ] && [ ! -L "$1" ] &&
  [ "$(stat -c %u "$1")" = 0 ] &&
  [ $((8#$(stat -c %a "$1") & 0022)) -eq 0 ]
}
private_file() {
  [ -f "$1" ] && [ ! -L "$1" ] &&
  [ "$(stat -c %u "$1")" = 0 ] &&
  [ $((8#$(stat -c %a "$1") & 0077)) -eq 0 ] &&
  [ -s "$1" ]
}
free_port() {
  local output
  output=$(ss -H -ltn 'sport = :18866') || return 1
  [ -z "$output" ]
}
node_ok() {
  node_trusted "$1" && [ -x "$1" ] &&
  env -i PATH=/usr/local/bin:/usr/bin:/bin LC_ALL=C "$1" -e 'const {DatabaseSync}=require("node:sqlite"); const d=new DatabaseSync(":memory:");d.close();process.exit(process.versions.node.split(".")[0]==="24"?0:1)'
}
node_trusted() {
  local p
  p=$(realpath -e "$1") || return 1
  [ -f "$p" ] && [ "$(stat -c %u "$p")" = 0 ] &&
  [ $((8#$(stat -c %a "$p") & 0022)) -eq 0 ] || return 1
  p=$(dirname "$p")
  while :; do
    protected_dir "$p" || return 1
    [ "$p" = / ] && break
    p=$(dirname "$p")
  done
}
read_only_sqlite() {
  local node="$1"
  # Do not open the production database here: even read-only WAL connections
  # can need shared-memory files. Check identities and path modes only.
  [ -x "$node" ] && [ -f /var/lib/mail-manager/outbox.sqlite ] &&
  [ ! -L /var/lib/mail-manager/outbox.sqlite ] &&
  protected_dir /etc/mail-manager/reviewed
}
unit_active() { systemctl is-active --quiet "$1"; }
unit_available() {
  local v
  v=$(systemctl show -p LoadState --value "$1" 2>/dev/null) || return 1
  [ "$v" = loaded ]
}
reader_identity() {
  # Compare service account identities locally, never print either email or key.
  private_file /etc/mail-crm/google.json && private_file /etc/mail-manager-owner-portal/drive.json || return 1
  protected_dir /etc/mail-manager-owner-portal || return 1
  /usr/bin/python3 -I -B - <<'PY'
import json
from pathlib import Path
a=Path("/etc/mail-crm/google.json")
b=Path("/etc/mail-manager-owner-portal/drive.json")
try:
    x,y=[json.loads(p.read_bytes()) for p in (a,b)]
    assert x["type"]==y["type"]=="service_account"
    assert x["client_email"] and y["client_email"] and x["client_email"]!=y["client_email"]
except Exception:
    raise SystemExit(1)
PY
}
printf '=== Mail Manager owner portal | read-only preflight ===\n'
report "Linux" test "$(uname -s)" = Linux
report "systemd" command -v systemctl
report "Node 24 + SQLite at /usr/bin/node" node_ok /usr/bin/node
report "Node 24 + SQLite at /usr/local/bin/node" node_ok /usr/local/bin/node
report "Trusted /usr/bin/node ownership" node_trusted /usr/bin/node
report "Trusted /usr/local/bin/node ownership" node_trusted /usr/local/bin/node
report "Python Google auth and requests" /usr/bin/python3 -I -B -c 'import requests,google.oauth2.id_token,google.oauth2.service_account,google.auth.transport.requests'
report "Production mail service active" unit_active mail-manager-staging.service
report "Remote mail service active" unit_active mail-manager-remote.service
report "CRM timer active" unit_active mail-crm-status.timer
report "Existing outbox and protected review path" read_only_sqlite "$(command -v node || true)"
report "Portal loopback port 18866 free" free_port
report "Protected /opt/mail-manager directory" protected_dir /opt/mail-manager
report "Protected /opt/mail-crm directory" protected_dir /opt/mail-crm
report "Portal service account exists" getent passwd mail-owner-review
report "Portal service group exists" getent group mail-owner-review
report "Existing CRM service account exists" getent passwd mail-crm
report "Private broker state directory" protected_dir /var/lib/mail-manager-owner
report "Root-protected dispatch receipt directory" protected_dir /var/lib/mail-manager-owner-dispatch
report "Portal OAuth credential present (not displayed)" private_file /etc/mail-manager-owner-portal/oauth.json
report "Portal signing credential present (not displayed)" private_file /etc/mail-manager-owner-portal/signing.pem
report "Portal document catalog present" private_file /etc/mail-manager-owner-portal/catalog.json
report "Portal Drive folder config present" private_file /etc/mail-manager-owner-portal/drive-folder.json
report "Portal Drive credential present (not displayed)" private_file /etc/mail-manager-owner-portal/drive.json
report "Drive identity distinct from CRM writer (local comparison only)" reader_identity
report "Broker verification config present" private_file /etc/mail-manager/owner-review.json
report "Portal unit installed" unit_available mail-manager-owner-portal.service
report "Broker socket unit installed" unit_available mail-manager-owner-broker.socket
printf 'Installed Mail Manager and CRM unit names (no configuration):\n'
systemctl list-unit-files 'mail-manager*' 'mail-crm*' --no-legend --no-pager 2>/dev/null | awk '{print $1, $2}' || true
printf 'Proxy types (binary presence only):\n'
for proxy in nginx caddy apache2; do report "$proxy" command -v "$proxy"; done
printf 'PENDING live identity/ACL/WAL/proxy and internal SMTP certification; no assumptions.\n'
printf 'Read-only inventory finished. No changes applied, no mail sent.\n'
