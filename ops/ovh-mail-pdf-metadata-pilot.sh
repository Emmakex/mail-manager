#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# 11G.3 metadata-only pilot candidate. Original runtime is never overwritten.
# Requires separate owner authorization and CI review before activation.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
test "$1" = --activate-metadata-only
META=695d2dce151cd77515859fde9436b7232c44c0b8
CERT=0a5219fa11fd64c43d6a64aca274b97da5cb3f1e
BASE=249c1e47b7d1b8065a99aeb7a451fe4aae6a9e2e
OLD=761c76f38eaf32faa8e648cada8f1d4b87cadce7
UNIT=mail-manager-oauth-gateway.service
DEST=/opt/mail-manager-oauth/current
PILOT=/opt/mail-manager-oauth/pdf-metadata-pilot-695d2dc
DROP=/run/systemd/system/mail-manager-oauth-gateway.service.d
OVERRIDE="$DROP/zz-mail-pdf-metadata-pilot.conf"
ROLL=mail-pdf-metadata-rollback
WORK="$(mktemp -d)"
CREATED=0
ARMED=0
SUCCESS=0
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$SUCCESS" != 1 ];then
    if [ "$ARMED" = 1 ];then
      if sudo systemctl start "$ROLL.service";then
        sudo systemctl stop "$ROLL.timer"
      else
        echo PDF_REFERENCE_ROLLBACK_REQUIRES_REVIEW >&2
        rc=1
      fi
    elif [ "$CREATED" = 1 ];then
      sudo rm -rf -- "$PILOT" || rc=1
    fi
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
sudo -v
# Do not overlap an earlier temporary pilot.
for p in /opt/mail-manager-oauth/pdf-reference-pilot-0a5219f /run/systemd/system/mail-manager-oauth-gateway.service.d/zz-mail-pdf-reference-pilot.conf /etc/systemd/system/mail-manager-oauth-gateway.service.d/zz-mail-pdf-reference-pilot.conf;do
  sudo test ! -e "$p"
  sudo test ! -L "$p"
done
for u in mail-pdf-reference-rollback.timer mail-pdf-reference-rollback.service;do
  test "$(systemctl show "$u" -p ActiveState --value)" = inactive
done
services=("$UNIT" mail-owner-web.service mail-owner-approval.socket mail-crm-status.timer mail-crm-prepare.socket mail-manager-remote.service mail-manager-ledger-wal.service)
for unit in "${services[@]}";do systemctl is-active --quiet "$unit";done
test "$(systemctl show "$UNIT" -p User --value)" = mail-manager-oauth
test "$(systemctl show "$UNIT" -p Group --value)" = mail-manager-oauth
test "$(systemctl show "$UNIT" -p WorkingDirectory --value)" = "$DEST"
test "$(systemctl show "$UNIT" -p ProtectSystem --value)" = strict
test "$(systemctl show "$UNIT" -p NoNewPrivileges --value)" = yes
test "$(systemctl show "$UNIT" -p IPAddressDeny --value)" != ""
for p in "$PILOT" "$OVERRIDE" "/etc/systemd/system/$UNIT.d/zz-mail-pdf-metadata-pilot.conf" /run/mail-pdf-digest.sock /run/mail-pdf-digest-lab.sock;do
  sudo test ! -e "$p"
  sudo test ! -L "$p"
done
for unit in "$ROLL.service" "$ROLL.timer" mail-pdf-digest.socket mail-pdf-digest-lab.socket;do
  test "$(systemctl show "$unit" -p LoadState --value)" = not-found
done
PID="$(systemctl show "$UNIT" -p MainPID --value)"
[[ "$PID" =~ ^[1-9][0-9]*$ ]]
runtime_check(){
  sudo python3 - "$1" "$2" "$3" <<'PY'
import os,sys
pid,root,feature=sys.argv[1:]
base="/proc/"+pid
args=open(base+"/cmdline","rb").read().split(b"\0")
assert args==[b"/usr/bin/node",(root+"/src/oauth-gateway.ts").encode(),b"/etc/mail-manager-oauth/private",b"/etc/mail-manager-oauth/issuer-ca.crt",b""]
assert os.path.realpath(base+"/cwd")==os.path.realpath(root)
env=dict(x.split(b"=",1) for x in open(base+"/environ","rb").read().split(b"\0") if b"=" in x)
for key in (b"MAIL_OAUTH_READS",b"MAIL_OAUTH_LEDGER_READS",b"MAIL_OAUTH_PREPARE"):
    assert env.get(key)==b"1"
assert env.get(b"MAIL_OAUTH_PDF_REFERENCE",b"0")==feature.encode()
for key in (b"MAIL_MANAGER_SEND_ENABLED",b"MAIL_MANAGER_REVIEWED_SEND_ENABLED"):
    assert env.get(key)!=b"1"
print("GATEWAY_RUNTIME_FLAGS_OK")
PY
}
runtime_check "$PID" "$DEST" 0
metadata(){
  curl --disable --noproxy '*' -fsS --max-time 3 \
    -H 'Host: mail-mcp.kairoseth.com' \
    http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager
}
metadata > "$WORK/before.json"
python3 - "$WORK/before.json" <<'PY'
import json,sys
v=json.load(open(sys.argv[1]))
assert v["resource"]=="https://mail-mcp.kairoseth.com/mcp/mail-manager"
assert v["scopes_supported"]==["mail:read","mail:prepare"]
PY
git show "$BASE:src/oauth-status-lab.ts" > "$WORK/old-status.ts"
git show "$OLD:src/oauth-gateway.ts" > "$WORK/old-gateway.ts"
sudo cmp "$WORK/old-status.ts" "$DEST/src/oauth-status-lab.ts"
sudo cmp "$WORK/old-gateway.ts" "$DEST/src/oauth-gateway.ts"
mkdir "$WORK/stage"
git archive "$CERT" src package.json | tar -xf - -C "$WORK/stage"
python3 - "$WORK/old-status.ts" "$WORK/stage/src/oauth-status-lab.ts" <<'PY'
import sys
from pathlib import Path
s=Path(sys.argv[1]).read_text()
def replace(a,b):
    global s
    assert s.count(a)==1
    s=s.replace(a,b)
replace("export function makeStatusLab(", "import {registerPdfReference} from './pdf-reference-only.ts';\n\nexport function makeStatusLab(")
replace("prepare?:CrmPrepare){","prepare?:CrmPrepare,pdfReference=false){")
replace("    if(reads)registerMailboxReads", "    if(pdfReference)registerPdfReference(mcp);\n    if(reads)registerMailboxReads")
Path(sys.argv[2]).write_text(s)
PY
(cd "$WORK/stage" && sha256sum -c <<'HASH'
4aaefefccfadd901b7eea2d06102fc4dc5f474eea1a8bf5b377f420cbbc73fbd  src/oauth-gateway.ts
63da5befdedec0ef74a432d376a4785ab576aa4ead67823d858065f14cca920d  src/oauth-status-lab.ts
c9b5400568867ec804521ad29813a764e4807f74f70733f3f8f52274c48c4493  src/pdf-reference-only.ts
HASH
)
# Preserve the certified reference-only baseline before adding the CI-tested module.
git show "$META:src/pdf-reference-metadata-lab.ts" > "$WORK/stage/src/pdf-reference-metadata-lab.ts"
test "$(git hash-object "$WORK/stage/src/pdf-reference-metadata-lab.ts")" = "$(git rev-parse "$META:src/pdf-reference-metadata-lab.ts")"
python3 - "$WORK/stage/src/oauth-status-lab.ts" <<'PYMETA'
from pathlib import Path
import sys
p=Path(sys.argv[1])
s=p.read_text()
a="import {registerPdfReference} from './pdf-reference-only.ts';"
b="    if(pdfReference)registerPdfReference(mcp);"
assert s.count(a)==s.count(b)==1
s=s.replace(a,a+"\nimport {registerPdfReferenceMetadata} from './pdf-reference-metadata-lab.ts';")
s=s.replace(b,b+"\n    if(pdfReference)registerPdfReferenceMetadata(mcp);")
p.write_text(s)
PYMETA
python3 - "$WORK/stage/src" > "$WORK/imports" <<'PY'
import re,sys
from pathlib import Path
root=Path(sys.argv[1]).resolve()
seen=set()
def visit(name):
    if name in seen:return
    seen.add(name)
    p=root/name
    text=p.read_text()
    for target in re.findall(r"(?:from\s*|import\s*\(\s*|import\s*)['\"](\./[^'\"]+\.ts)['\"]",text):
        resolved=(p.parent/target).resolve()
        visit(str(resolved.relative_to(root)))
visit("oauth-gateway.ts")
assert not seen.intersection({"pdf-reference-tool.ts","pdf-digest-protocol.ts","chatgpt-pdf-download.ts","pdf-digest-client.ts"})
for name in sorted(seen):
    assert re.fullmatch(r"[a-z0-9-]+\.ts",name)
    print(name)
PY
while IFS= read -r f;do
  case "$f" in oauth-gateway.ts|oauth-status-lab.ts|pdf-reference-only.ts|pdf-reference-metadata-lab.ts) continue;; esac
  sudo cmp "$WORK/stage/src/$f" "$DEST/src/$f"
done < "$WORK/imports"
sudo cmp "$WORK/stage/package.json" "$DEST/package.json"
sudo test -d "$DEST/node_modules"
sudo -u mail-manager-oauth test ! -w "$DEST/node_modules"
echo CERTIFIED_SOURCE_AND_RUNTIME_MATCH
sudo install -d -o root -g root -m 0755 "$PILOT"
CREATED=1
sudo install -d -o root -g root -m 0755 "$PILOT/src"
while IFS= read -r f;do
  sudo install -o root -g root -m 0644 "$WORK/stage/src/$f" "$PILOT/src/$f"
  sudo cmp "$WORK/stage/src/$f" "$PILOT/src/$f"
done < "$WORK/imports"
sudo install -o root -g root -m 0644 "$WORK/stage/package.json" "$PILOT/package.json"
sudo ln -s "$DEST/node_modules" "$PILOT/node_modules"
sudo -u mail-manager-oauth test ! -w "$PILOT/src"
cat > "$WORK/override.conf" <<'CONF'
[Service]
WorkingDirectory=/opt/mail-manager-oauth/pdf-metadata-pilot-695d2dc
ExecStart=
ExecStart=/usr/bin/node /opt/mail-manager-oauth/pdf-metadata-pilot-695d2dc/src/oauth-gateway.ts /etc/mail-manager-oauth/private /etc/mail-manager-oauth/issuer-ca.crt
Environment=MAIL_OAUTH_PDF_REFERENCE=1
CONF
sudo install -o root -g root -m 0600 "$WORK/override.conf" "$PILOT/expected.conf"
cat > "$WORK/rollback.sh" <<'ROLLBACK'
#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
UNIT=mail-manager-oauth-gateway.service
DEST=/opt/mail-manager-oauth/current
PILOT=/opt/mail-manager-oauth/pdf-metadata-pilot-695d2dc
OVERRIDE=/run/systemd/system/mail-manager-oauth-gateway.service.d/zz-mail-pdf-metadata-pilot.conf
if [ -e "$OVERRIDE" ] || [ -L "$OVERRIDE" ];then
  test ! -L "$OVERRIDE"
  cmp -s "$PILOT/expected.conf" "$OVERRIDE" || { echo PDF_ROLLBACK_OVERRIDE_CHANGED; exit 1; }
  rm -- "$OVERRIDE"
fi
systemctl daemon-reload
test "$(systemctl show "$UNIT" -p WorkingDirectory --value)" = "$DEST"
systemctl restart "$UNIT"
for n in $(seq 1 30);do
  if systemctl is-active --quiet "$UNIT" && curl --disable --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager >/dev/null;then break;fi
  sleep 1
done
systemctl is-active --quiet "$UNIT"
PID="$(systemctl show "$UNIT" -p MainPID --value)"
python3 - "$PID" <<'PY'
import os,sys
base="/proc/"+sys.argv[1]
assert os.path.realpath(base+"/cwd")==os.path.realpath("/opt/mail-manager-oauth/current")
env=dict(x.split(b"=",1) for x in open(base+"/environ","rb").read().split(b"\0") if b"=" in x)
assert env.get(b"MAIL_OAUTH_PDF_REFERENCE",b"0")==b"0"
assert all(env.get(k)==b"1" for k in (b"MAIL_OAUTH_READS",b"MAIL_OAUTH_LEDGER_READS",b"MAIL_OAUTH_PREPARE"))
PY
curl --disable --noproxy '*' -fsS --max-time 3 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager |
  python3 -c 'import json,sys; v=json.load(sys.stdin); assert v["resource"]=="https://mail-mcp.kairoseth.com/mcp/mail-manager" and v["scopes_supported"]==["mail:read","mail:prepare"]'
rm -rf -- "$PILOT"
echo ORIGINAL_GATEWAY_RESTORED
ROLLBACK
bash -n "$WORK/rollback.sh"
sudo install -o root -g root -m 0700 "$WORK/rollback.sh" "$PILOT/rollback.sh"
test "$(systemctl show "$UNIT" -p MainPID --value)" = "$PID"
sudo systemd-run --unit="$ROLL" --on-active=45min --timer-property=AccuracySec=1s /bin/bash "$PILOT/rollback.sh"
ARMED=1
systemctl is-active --quiet "$ROLL.timer"
echo PDF_METADATA_ROLLBACK_ARMED_45_MIN
sudo install -d -o root -g root -m 0755 "$DROP"
sudo install -o root -g root -m 0644 "$WORK/override.conf" "$OVERRIDE"
sudo systemctl daemon-reload
test "$(systemctl show "$UNIT" -p WorkingDirectory --value)" = "$PILOT"
sudo systemctl restart "$UNIT"
for n in $(seq 1 30);do
  if systemctl is-active --quiet "$UNIT" && metadata > "$WORK/after.json";then break;fi
  sleep 1
done
python3 - "$WORK/before.json" "$WORK/after.json" <<'PY'
import json,sys
assert json.load(open(sys.argv[1]))==json.load(open(sys.argv[2]))
print("OAUTH_RESOURCE_METADATA_UNCHANGED")
PY
NEWPID="$(systemctl show "$UNIT" -p MainPID --value)"
[[ "$NEWPID" =~ ^[1-9][0-9]*$ ]]
test "$NEWPID" != "$PID"
runtime_check "$NEWPID" "$PILOT" 1
for unit in "${services[@]}";do systemctl is-active --quiet "$unit";done
test ! -e /run/mail-pdf-digest.sock
test ! -e /run/mail-pdf-digest-lab.sock
systemctl is-active --quiet "$ROLL.timer"
SUCCESS=1
echo PDF_METADATA_PILOT_ACTIVE
echo NO_DOWNLOAD_SOCKET_NO_EMAIL
systemctl list-timers "$ROLL.timer" --no-pager
