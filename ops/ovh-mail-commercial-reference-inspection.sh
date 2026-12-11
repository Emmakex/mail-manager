#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Temporary read-only reference inspection. No download/storage worker or edge changes.
set -Eeuo pipefail
umask 077
export LC_ALL=C SYSTEMD_PAGER=cat
test "$(id -u)" = 0
test "${SUDO_USER:-}" = ubuntu
test "$(hostname -s)" = kairoseth-devops-01
test "$#" = 2 && test "$1" = --reference-inspection-only
REF="$2"; [[ "$REF" =~ ^[a-f0-9]{40}$ ]]
REPO="$(pwd -P)"
GIT=(runuser -u ubuntu -- git -C "$REPO")
test "$("${GIT[@]}" rev-parse HEAD)" = "$REF"
"${GIT[@]}" diff --quiet
"${GIT[@]}" diff --cached --quiet
UNIT=mail-manager-oauth-gateway.service
BASE=/opt/mail-manager-oauth/current
ROOT=/opt/mail-manager-oauth/commercial-reference-inspection
DROP=/run/systemd/system/$UNIT.d/zz-commercial-reference-inspection.conf
ROLL=mail-commercial-reference-inspection-rollback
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
      if systemctl start "$ROLL.service";then systemctl stop "$ROLL.timer" || rc=1;else echo REFERENCE_INSPECTION_ROLLBACK_REQUIRES_OPERATOR >&2;rc=1;fi
    elif [ "$CREATED" = 1 ];then rm -rf -- "$ROOT" || rc=1;fi
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "REFERENCE_INSPECTION_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
# Prior pilot must be fully restored. No attempt to clear or reuse it.
for p in /run/mail-pdf-storage /opt/mail-manager-pdf-storage /var/lib/mail-manager-pdf-storage /var/lib/mail-manager-pdf-attachments "$ROOT" "$DROP" "/etc/systemd/system/$UNIT.d/zz-commercial-reference-inspection.conf";do test ! -e "$p" && test ! -L "$p";done
! id mail-pdf-storage >/dev/null 2>&1
for u in mail-commercial-pdf-pilot-rollback.timer mail-commercial-pdf-pilot-rollback.service "$ROLL.timer" "$ROLL.service";do
  if systemctl is-active --quiet "$u";then echo ACTIVE_PILOT_OR_ROLLBACK >&2;exit 1;fi
done
test "$(sha256sum "$SITE" | cut -d' ' -f1)" = 0a8c05fa132e0d203e5eaf61d10bb6d46728b481248dc9f26db0f9e252e6f2e9
for u in "$UNIT" mail-owner-web.service mail-owner-draft.socket mail-owner-approval.socket mail-manager-ledger-wal.service mail-crm-prepare.socket;do systemctl is-active --quiet "$u";done
test "$(systemctl show "$UNIT" -p WorkingDirectory --value)" = "$BASE"
test "$(systemctl show mail-owner-web.service -p WorkingDirectory --value)" = /opt/mail-manager-owner/current
test "$(systemctl show "$UNIT" -p User --value)" = mail-manager-oauth
test "$(systemctl show "$UNIT" -p ProtectSystem --value)" = strict
test "$(systemctl show "$UNIT" -p NoNewPrivileges --value)" = yes
test -n "$(systemctl show "$UNIT" -p IPAddressDeny --value)"
OWNER_PID="$(systemctl show mail-owner-web.service -p MainPID --value)"
runtime_check(){
  python3 - "$(systemctl show "$UNIT" -p MainPID --value)" "$1" "$2" <<'PY'
import os,sys
pid,root,feature=sys.argv[1:]
base="/proc/"+pid
assert open(base+"/cmdline","rb").read().split(b"\0")==[b"/usr/bin/node",(root+"/src/oauth-gateway.ts").encode(),b"/etc/mail-manager-oauth/private",b"/etc/mail-manager-oauth/issuer-ca.crt",b""]
assert os.path.realpath(base+"/cwd")==os.path.realpath(root)
env=dict(x.split(b"=",1) for x in open(base+"/environ","rb").read().split(b"\0") if b"=" in x)
assert all(env.get(k)==b"1" for k in (b"MAIL_OAUTH_READS",b"MAIL_OAUTH_LEDGER_READS",b"MAIL_OAUTH_PREPARE"))
assert env.get(b"MAIL_OAUTH_PDF_REFERENCE",b"0")==feature.encode()
assert all(env.get(k,b"0")==b"0" for k in (b"MAIL_OAUTH_COMMERCIAL_PDF",b"MAIL_OAUTH_PDF_PILOT",b"MAIL_MANAGER_SEND_ENABLED",b"MAIL_MANAGER_REVIEWED_SEND_ENABLED"))
print("REFERENCE_RUNTIME_FLAGS_OK")
PY
}
runtime_check "$BASE" 0
# Known receipt-only permanent baseline; fail closed if drifted.
for f in oauth-gateway.ts oauth-status-lab.ts;do
  "${GIT[@]}" show "ec7e98f75ea6f8ae4754e8f999f8eb29c4e0730f:src/$f" > "$WORK/old"
  cmp "$WORK/old" "$BASE/src/$f"
done
mkdir "$WORK/stage"
"${GIT[@]}" archive "$REF" src package.json package-lock.json | tar --no-same-owner --no-same-permissions -xf - -C "$WORK/stage"
test -z "$(find "$WORK/stage" -type l -print -quit)"
for f in package.json package-lock.json;do cmp "$WORK/stage/$f" "$BASE/$f";done
test -d "$BASE/node_modules" && test ! -L "$BASE/node_modules"
test -z "$(find "$BASE/node_modules" ! -type l \( ! -user root -o -perm /022 -o \( ! -type f ! -type d \) \) -print -quit)"
python3 - "$BASE/node_modules" <<'PY'
import os,sys
from pathlib import Path
base=Path(sys.argv[1]).resolve(strict=True)
for parent,dirs,files in os.walk(base,followlinks=False):
    for name in dirs+files:
        p=Path(parent)/name
        if p.is_symlink():assert p.resolve(strict=True).is_relative_to(base)
PY
metadata(){ curl --disable --noproxy '*' -fsS --max-time 3 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager; }
metadata > "$WORK/before.json"
python3 - "$WORK/before.json" <<'PY'
import json,sys
v=json.load(open(sys.argv[1]))
assert v["resource"]=="https://mail-mcp.kairoseth.com/mcp/mail-manager" and v["scopes_supported"]==["mail:read","mail:prepare"]
PY
echo PREVIOUS_PILOT_RESTORED
echo NO_STORAGE_WORKER_ENABLED
printf 'Type ENABLE REFERENCE INSPECTION ONLY to enable the temporary read-only tool: '
read -r confirm </dev/tty
test "$confirm" = 'ENABLE REFERENCE INSPECTION ONLY'
install -d -o root -g root -m 0755 "$ROOT"
CREATED=1
cp -a "$WORK/stage/src" "$WORK/stage/package.json" "$WORK/stage/package-lock.json" "$ROOT/"
chown -R root:root "$ROOT"
find "$ROOT" -type d -exec chmod 0755 {} +
find "$ROOT" -type f -exec chmod 0644 {} +
ln -s "$BASE/node_modules" "$ROOT/node_modules"
install -d -m 0700 "$ROOT/expected"
cp "$WORK/before.json" "$ROOT/expected/metadata.json"
cat > "$ROOT/expected/override.conf" <<'CONF'
[Service]
WorkingDirectory=/opt/mail-manager-oauth/commercial-reference-inspection
ExecStart=
ExecStart=/usr/bin/node /opt/mail-manager-oauth/commercial-reference-inspection/src/oauth-gateway.ts /etc/mail-manager-oauth/private /etc/mail-manager-oauth/issuer-ca.crt
Environment=MAIL_OAUTH_PDF_REFERENCE=1
Environment=MAIL_OAUTH_COMMERCIAL_PDF=0
Environment=MAIL_OAUTH_PDF_PILOT=0
Restart=no
CONF
cat > "$ROOT/rollback.sh" <<'ROLLBACK'
#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
exec 9>/run/lock/mail-commercial-pdf-pilot.lock
flock -w 45 9
UNIT=mail-manager-oauth-gateway.service
ROOT=/opt/mail-manager-oauth/commercial-reference-inspection
DROP=/run/systemd/system/$UNIT.d/zz-commercial-reference-inspection.conf
if [ -e "$DROP" ] || [ -L "$DROP" ];then
  test ! -L "$DROP";cmp "$DROP" "$ROOT/expected/override.conf";rm -- "$DROP"
fi
systemctl daemon-reload
test "$(systemctl show "$UNIT" -p WorkingDirectory --value)" = /opt/mail-manager-oauth/current
systemctl restart "$UNIT"
READY=0
for i in {1..30};do
  if systemctl is-active --quiet "$UNIT" && curl --disable --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager > "$ROOT/expected/after.json";then READY=1;break;fi
  sleep 1
done
test "$READY" = 1
cmp "$ROOT/expected/metadata.json" "$ROOT/expected/after.json"
for u in "$UNIT" mail-owner-web.service mail-owner-draft.socket mail-owner-approval.socket mail-manager-ledger-wal.service mail-crm-prepare.socket;do systemctl is-active --quiet "$u";done
rm -rf -- "$ROOT"
echo ORIGINAL_GATEWAY_RESTORED
ROLLBACK
chmod 0700 "$ROOT/rollback.sh"
bash -n "$ROOT/rollback.sh"
systemd-run --unit="$ROLL" --on-active=20min --timer-property=AccuracySec=1s /bin/bash "$ROOT/rollback.sh"
ARMED=1
systemctl is-active --quiet "$ROLL.timer"
install -d -m 0755 "$(dirname "$DROP")"
install -m 0644 "$ROOT/expected/override.conf" "$DROP"
systemctl daemon-reload
systemctl restart "$UNIT"
READY=0
for i in {1..30};do
  if systemctl is-active --quiet "$UNIT" && metadata > "$WORK/after.json";then READY=1;break;fi
  sleep 1
done
test "$READY" = 1
cmp "$WORK/before.json" "$WORK/after.json"
runtime_check "$ROOT" 1
test "$(systemctl show mail-owner-web.service -p MainPID --value)" = "$OWNER_PID"
test ! -e /run/mail-pdf-storage
SUCCESS=1
echo COMMERCIAL_REFERENCE_INSPECTION_READY
echo OWNER_UNCHANGED
echo NO_DOWNLOAD_NO_STORAGE_NO_EMAIL
systemctl list-timers "$ROLL.timer" --no-pager
