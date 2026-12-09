#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Stable read-only PDF reference tool, minimal patch of the installed receipt-only gateway.
# No storage, download worker, Caddy, owner or OAuth permission changes.
set -Eeuo pipefail
umask 077
export LC_ALL=C SYSTEMD_PAGER=cat
test "$(id -u)" = 0
test "${SUDO_USER:-}" = ubuntu
test "$(hostname -s)" = kairoseth-devops-01
test "$#" = 2 && test "$1" = --install-reference-inspection
REF="$2"; [[ "$REF" =~ ^[a-f0-9]{40}$ ]]
BASELINE=ec7e98f75ea6f8ae4754e8f999f8eb29c4e0730f
REPO="$(pwd -P)"
GIT=(runuser -u ubuntu -- git -C "$REPO")
test "$("${GIT[@]}" rev-parse HEAD)" = "$REF"
"${GIT[@]}" diff --quiet
"${GIT[@]}" diff --cached --quiet
UNIT=mail-manager-oauth-gateway.service
BASE=/opt/mail-manager-oauth/current
SOURCE=$BASE/src/pdf-reference-tool.ts
STATE=/opt/mail-manager-oauth/reference-inspection-stable
DROP=/etc/systemd/system/$UNIT.d/95-pdf-reference-inspection.conf
ROLL=mail-reference-inspection-install-rollback
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
WORK="$(mktemp -d)"
CREATED=0;ARMED=0;SUCCESS=0
exec 9>/run/lock/mail-commercial-pdf-pilot.lock
flock -n 9
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  flock -u 9 || true
  if [ "$SUCCESS" != 1 ];then
    if [ "$ARMED" = 1 ];then
      if systemctl start "$ROLL.service";then systemctl stop "$ROLL.timer" || rc=1;else echo REFERENCE_STABLE_ROLLBACK_REQUIRES_OPERATOR >&2;rc=1;fi
    elif [ "$CREATED" = 1 ];then rm -rf -- "$STATE" || rc=1;fi
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "REFERENCE_STABLE_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
for p in "$STATE" "$DROP" "/run/systemd/system/$UNIT.d/95-pdf-reference-inspection.conf" /run/mail-pdf-storage /opt/mail-manager-pdf-storage /var/lib/mail-manager-pdf-storage /var/lib/mail-manager-pdf-attachments /opt/mail-manager-oauth/commercial-reference-inspection;do
  test ! -e "$p" && test ! -L "$p"
done
! id mail-pdf-storage >/dev/null 2>&1
for u in mail-commercial-pdf-pilot-rollback.timer mail-commercial-pdf-pilot-rollback.service mail-commercial-reference-inspection-rollback.timer mail-commercial-reference-inspection-rollback.service "$ROLL.timer" "$ROLL.service";do
  if systemctl is-active --quiet "$u";then echo ACTIVE_PILOT_OR_ROLLBACK >&2;exit 1;fi
done
test "$(sha256sum "$SITE" | cut -d' ' -f1)" = 0a8c05fa132e0d203e5eaf61d10bb6d46728b481248dc9f26db0f9e252e6f2e9
SERVICES=("$UNIT" mail-owner-web.service mail-owner-draft.socket mail-owner-approval.socket mail-manager-ledger-wal.service mail-crm-prepare.socket)
for u in "${SERVICES[@]}";do systemctl is-active --quiet "$u";done
test "$(systemctl show "$UNIT" -p WorkingDirectory --value)" = "$BASE"
test "$(systemctl show mail-owner-web.service -p WorkingDirectory --value)" = /opt/mail-manager-owner/current
test "$(systemctl show "$UNIT" -p User --value)" = mail-manager-oauth
test "$(systemctl show "$UNIT" -p ProtectSystem --value)" = strict
test "$(systemctl show "$UNIT" -p NoNewPrivileges --value)" = yes
test -n "$(systemctl show "$UNIT" -p IPAddressDeny --value)"
OWNER_PID="$(systemctl show mail-owner-web.service -p MainPID --value)"
runtime_check(){
  python3 - "$(systemctl show "$UNIT" -p MainPID --value)" "$1" <<'PY'
import os,sys
pid,feature=sys.argv[1:]
base="/proc/"+pid
root="/opt/mail-manager-oauth/current"
assert open(base+"/cmdline","rb").read().split(b"\0")==[b"/usr/bin/node",(root+"/src/oauth-gateway.ts").encode(),b"/etc/mail-manager-oauth/private",b"/etc/mail-manager-oauth/issuer-ca.crt",b""]
assert os.path.realpath(base+"/cwd")==os.path.realpath(root)
env=dict(x.split(b"=",1) for x in open(base+"/environ","rb").read().split(b"\0") if b"=" in x)
assert all(env.get(k)==b"1" for k in (b"MAIL_OAUTH_READS",b"MAIL_OAUTH_LEDGER_READS",b"MAIL_OAUTH_PREPARE",b"MAIL_OAUTH_PDF_RECEIPTS"))
assert env.get(b"MAIL_OAUTH_PDF_REFERENCE",b"0")==feature.encode()
assert all(env.get(k,b"0")==b"0" for k in (b"MAIL_OAUTH_COMMERCIAL_PDF",b"MAIL_OAUTH_PDF_PILOT",b"MAIL_MANAGER_SEND_ENABLED",b"MAIL_MANAGER_REVIEWED_SEND_ENABLED"))
print("REFERENCE_STABLE_RUNTIME_FLAGS_OK")
PY
}
runtime_check 0
# Verify installed source and existing dependencies against the certified receipt baseline.
for f in oauth-gateway.ts oauth-status-lab.ts pdf-reference-tool.ts chatgpt-pdf-download.ts pdf-digest-protocol.ts;do
  test -f "$BASE/src/$f" && test ! -L "$BASE/src/$f"
  "${GIT[@]}" show "$BASELINE:src/$f" > "$WORK/old"
  cmp "$WORK/old" "$BASE/src/$f"
done
test "$(stat -c '%U:%G:%a' "$SOURCE")" = root:root:644
for f in package.json package-lock.json;do
  "${GIT[@]}" show "$REF:$f" > "$WORK/expected"
  cmp "$WORK/expected" "$BASE/$f"
done
"${GIT[@]}" show "$REF:src/pdf-reference-tool.ts" > "$WORK/candidate.ts"
# Ensure the only delta is the certified reference inspection registration/helper.
python3 - "$SOURCE" "$WORK/candidate.ts" <<'PY'
from pathlib import Path
import sys
a,b=[Path(p).read_text() for p in sys.argv[1:]]
anchor="export function registerPdfReference(mcp:McpServer){"
assert a.count(anchor)==1
prefix=a.replace(anchor,anchor+"\n  registerCommercialPdfReferenceInspection(mcp);")
assert b.startswith(prefix+"\n// Explicit, read-only inspection;")
assert b.count("mcp.registerTool('mail_inspect_commercial_pdf_reference'")==1
assert b.count("mcp.registerTool(")==a.count("mcp.registerTool(")+1
print("REFERENCE_STABLE_MINIMAL_DELTA_OK")
PY
metadata(){ curl --disable --noproxy '*' -fsS --max-time 3 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager; }
metadata > "$WORK/before.json"
python3 - "$WORK/before.json" <<'PY'
import json,sys
v=json.load(open(sys.argv[1]))
assert v["resource"]=="https://mail-mcp.kairoseth.com/mcp/mail-manager" and v["scopes_supported"]==["mail:read","mail:prepare"]
PY
printf 'Type INSTALL STABLE REFERENCE INSPECTION ONLY to install the read-only tool permanently: '
read -r confirm </dev/tty
test "$confirm" = 'INSTALL STABLE REFERENCE INSPECTION ONLY'
install -d -o root -g root -m 0700 "$STATE"
CREATED=1
install -m 0600 "$SOURCE" "$STATE/original.ts"
install -m 0600 "$WORK/candidate.ts" "$STATE/candidate.ts"
install -m 0600 "$WORK/before.json" "$STATE/metadata.json"
printf '%s\n' "$REF" > "$STATE/commit"
cat > "$STATE/expected.conf" <<'CONF'
[Service]
Environment=MAIL_OAUTH_PDF_REFERENCE=1
CONF
cat > "$STATE/rollback.sh" <<'ROLLBACK'
#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
export SYSTEMD_PAGER=cat
test "$(id -u)" = 0
exec 9>/run/lock/mail-commercial-pdf-pilot.lock
flock -w 45 9
UNIT=mail-manager-oauth-gateway.service
BASE=/opt/mail-manager-oauth/current
SOURCE=$BASE/src/pdf-reference-tool.ts
STATE=/opt/mail-manager-oauth/reference-inspection-stable
DROP=/etc/systemd/system/$UNIT.d/95-pdf-reference-inspection.conf
test "$(systemctl show "$UNIT" -p WorkingDirectory --value)" = "$BASE"
test ! -e /run/mail-pdf-storage
test -f "$SOURCE" && test ! -L "$SOURCE"
if ! cmp -s "$SOURCE" "$STATE/original.ts";then cmp "$SOURCE" "$STATE/candidate.ts";fi
if [ -e "$DROP" ] || [ -L "$DROP" ];then test ! -L "$DROP";cmp "$DROP" "$STATE/expected.conf";rm -- "$DROP";fi
tmp="$(mktemp "$BASE/src/.pdf-reference-rollback.XXXXXXXX")"
install -o root -g root -m 0644 "$STATE/original.ts" "$tmp"
mv -T "$tmp" "$SOURCE"
systemctl daemon-reload
systemctl restart "$UNIT"
READY=0
for i in {1..30};do
  if systemctl is-active --quiet "$UNIT" && curl --disable --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager > "$STATE/after.json";then READY=1;break;fi
  sleep 1
done
test "$READY" = 1
cmp "$STATE/metadata.json" "$STATE/after.json"
cmp "$STATE/original.ts" "$SOURCE"
for u in "$UNIT" mail-owner-web.service mail-owner-draft.socket mail-owner-approval.socket mail-manager-ledger-wal.service mail-crm-prepare.socket;do systemctl is-active --quiet "$u";done
rm -rf -- "$STATE"
echo ORIGINAL_GATEWAY_RESTORED
ROLLBACK
chmod 0700 "$STATE/rollback.sh"
bash -n "$STATE/rollback.sh"
# A watchdog protects the transition. Cancel only after all post-install checks.
systemd-run --unit="$ROLL" --on-active=5min --timer-property=AccuracySec=1s /bin/bash "$STATE/rollback.sh"
ARMED=1
systemctl is-active --quiet "$ROLL.timer"
cmp "$STATE/original.ts" "$SOURCE"
tmp="$(mktemp "$BASE/src/.pdf-reference-install.XXXXXXXX")"
install -o root -g root -m 0644 "$STATE/candidate.ts" "$tmp"
mv -T "$tmp" "$SOURCE"
install -d -m 0755 "$(dirname "$DROP")"
install -m 0644 "$STATE/expected.conf" "$DROP"
systemctl daemon-reload
systemctl restart "$UNIT"
READY=0
for i in {1..30};do
  if systemctl is-active --quiet "$UNIT" && metadata > "$WORK/after.json";then READY=1;break;fi
  sleep 1
done
test "$READY" = 1
cmp "$WORK/before.json" "$WORK/after.json"
runtime_check 1
test "$(systemctl show mail-owner-web.service -p MainPID --value)" = "$OWNER_PID"
test ! -e /run/mail-pdf-storage
# Exercise the exact installed parser as the gateway UID, with synthetic metadata only.
(cd "$BASE" && runuser -u mail-manager-oauth -- /usr/bin/node --input-type=module -e '
import {inspectCommercialPdfReference as inspect} from "./src/pdf-reference-tool.ts";
const result=inspect({pdf:{download_url:"https://example.com/fixture.pdf?synthetic=1",file_id:"fixture",mime_type:"application/pdf",file_name:"fixture.pdf"},expectedFilename:"fixture.pdf"});
if(result.referenceHost!=="example.com"||result.mimeStatus!=="pdf"||result.filenameStatus!=="matches"||result.bytesRetrieved!==false||result.attachmentStored!==false||result.approvalCreated!==false||result.sent!==false)throw Error("Reference inspection failed");
console.log("REFERENCE_STABLE_SYNTHETIC_PARSER_OK");
')
for u in "${SERVICES[@]}";do systemctl is-active --quiet "$u";done
cmp "$STATE/candidate.ts" "$SOURCE"
test "$(sha256sum "$SITE" | cut -d' ' -f1)" = 0a8c05fa132e0d203e5eaf61d10bb6d46728b481248dc9f26db0f9e252e6f2e9
systemctl stop "$ROLL.timer"
SUCCESS=1
echo COMMERCIAL_REFERENCE_INSPECTION_STABLE
echo OWNER_UNCHANGED
echo NO_DOWNLOAD_NO_STORAGE_NO_EMAIL
echo "Manual rollback: sudo bash $STATE/rollback.sh"
