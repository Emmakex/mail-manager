#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Install only the certified receipt/owner-browser baseline. No PDF transfer.
set -Eeuo pipefail
umask 077
export LC_ALL=C
CERT=ec7e98f75ea6f8ae4754e8f999f8eb29c4e0730f
test "$#" = 1
test "$1" = --activate-receipts
test "$(id -u)" = 0
test "${SUDO_USER:-}" = ubuntu
test "$(hostname -s)" = kairoseth-devops-01
REPO="$(pwd -P)"
GIT=(runuser -u ubuntu -- git -C "$REPO")
"${GIT[@]}" diff --quiet
"${GIT[@]}" diff --cached --quiet
"${GIT[@]}" cat-file -e "$CERT^{commit}"
GATE=mail-manager-oauth-gateway.service
OWNER=mail-owner-web.service
GBASE=/opt/mail-manager-oauth/current
OBASE=/opt/mail-manager-owner/current
RECEIPTS=/var/lib/mail-manager-pdf-receipts
DROP=/etc/systemd/system/$GATE.d
FEATURE="$DROP/94-pdf-receipts.conf"
WORK="$(mktemp -d)"
BACKUP=""
CHANGED=0
COMMITTED=0
exec 9>/run/lock/mail-pdf-pilot.lock
flock -n 9
metadata(){
  curl --disable --noproxy '*' -fsS --max-time 3 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager
}
private_owner(){
  curl --disable --noproxy '*' -sS --max-time 3 -H 'Host: mail-mcp.kairoseth.com' -H 'X-Mail-Owner-Client-IP: 192.0.2.1' "$@"
}
ready(){
  local i
  for i in {1..30};do
    if systemctl is-active --quiet "$GATE" && systemctl is-active --quiet "$OWNER" && metadata > "$WORK/after.json" &&
      private_owner -f 'http://127.0.0.1:18084/owner/review?draftId=12345678-1234-4234-8234-123456789abc' > "$WORK/login.html" &&
      grep -q 'Acceder a la revisión' "$WORK/login.html";then return 0;fi
    sleep 1
  done
  return 1
}
cleanup(){
  local rc=$? ok=1 service name root action
  trap - EXIT INT TERM
  set +e
  if [ "$CHANGED" = 1 ] && [ "$COMMITTED" = 0 ];then
    if systemctl stop "$GATE" "$OWNER";then
      if [ -f "$FEATURE" ];then
        cmp "$BACKUP/feature.conf" "$FEATURE" && rm -- "$FEATURE" || ok=0
      fi
      while IFS=$'\t' read -r service action name;do
        case "$service" in gateway) root="$GBASE";; owner) root="$OBASE";; *) ok=0;continue;;esac
        case "$action" in
          replace) install -o root -g root -m 0644 "$BACKUP/$service/$name" "$root/src/$name.restore" &&
            mv -T "$root/src/$name.restore" "$root/src/$name" || ok=0;;
          add) rm -f -- "$root/src/$name" || ok=0;;
          *) ok=0;;
        esac
        rm -f -- "$root/src/$name.next" || ok=0
      done < "$BACKUP/plan.tsv"
      systemctl daemon-reload || ok=0
      if [ "$ok" = 1 ] && systemctl start "$OWNER" "$GATE" && ready && cmp "$WORK/before.json" "$WORK/after.json";then
        echo PDF_RECEIPTS_ORIGINAL_SERVICES_RESTORED
      else echo PDF_RECEIPTS_ROLLBACK_REQUIRES_OPERATOR >&2;rc=1;fi
    else echo PDF_RECEIPTS_ROLLBACK_REQUIRES_OPERATOR >&2;rc=1;fi
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "PDF_RECEIPTS_INSTALL_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
services=("$GATE" "$OWNER" mail-owner-draft.socket mail-owner-approval.socket mail-owner-caddy-bridge.socket mail-manager-caddy-bridge.socket mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket)
for s in "${services[@]}";do systemctl is-active --quiet "$s";done
for s in "$GATE" "$OWNER";do
  test "$(systemctl show "$s" -p ProtectSystem --value)" = strict
  test "$(systemctl show "$s" -p NoNewPrivileges --value)" = yes
  test -n "$(systemctl show "$s" -p IPAddressDeny --value)"
done
test "$(systemctl show "$GATE" -p User --value)" = mail-manager-oauth
test "$(systemctl show "$GATE" -p Group --value)" = mail-manager-oauth
test "$(systemctl show "$OWNER" -p User --value)" = mail-manager-owner
test "$(systemctl show "$OWNER" -p Group --value)" = mail-manager-owner
test "$(systemctl show "$GATE" -p WorkingDirectory --value)" = "$GBASE"
test "$(systemctl show "$OWNER" -p WorkingDirectory --value)" = "$OBASE"
for p in "$FEATURE" /run/mail-pdf-pilot /run/mail-pdf-pilot-state /opt/mail-manager-pdf-pilot /run/mail-pdf-digest.sock /run/mail-pdf-digest-lab.sock;do
  test ! -e "$p" && test ! -L "$p"
done
for s in mail-pdf-pilot.socket mail-pdf-pilot-intake.socket mail-pdf-pilot-rollback.timer mail-pdf-reference-rollback.timer;do
  if systemctl is-active --quiet "$s";then echo PDF_RECEIPTS_EXISTING_PILOT_ACTIVE >&2;exit 1;fi
done
runtime(){
  python3 - "$(systemctl show "$GATE" -p MainPID --value)" "$(systemctl show "$OWNER" -p MainPID --value)" "$1" <<'PY'
import os,sys
for pid,root,args,flags,expected in [
(sys.argv[1],"/opt/mail-manager-oauth/current",["src/oauth-gateway.ts","/etc/mail-manager-oauth/private","/etc/mail-manager-oauth/issuer-ca.crt"],["MAIL_OAUTH_READS","MAIL_OAUTH_LEDGER_READS","MAIL_OAUTH_PREPARE"],sys.argv[3]),
(sys.argv[2],"/opt/mail-manager-owner/current",["src/owner-review-worker.ts"],["MAIL_OWNER_APPROVAL_ENABLED","MAIL_OWNER_EDGE_SOURCE_REQUIRED"],"0")]:
    assert pid.isdecimal() and int(pid)>0
    base="/proc/"+pid
    assert open(base+"/cmdline","rb").read().split(b"\0")==[b"/usr/bin/node",(root+"/"+args[0]).encode(),*[a.encode() for a in args[1:]],b""]
    assert os.path.realpath(base+"/cwd")==os.path.realpath(root)
    env=dict(x.split(b"=",1) for x in open(base+"/environ","rb").read().split(b"\0") if b"=" in x)
    assert all(env.get(k.encode())==b"1" for k in flags)
    assert env.get(b"MAIL_OAUTH_PDF_RECEIPTS",b"0")==expected.encode()
    assert all(env.get(k,b"0")==b"0" for k in (b"MAIL_OAUTH_PDF_PILOT",b"MAIL_OWNER_PDF_PILOT",b"MAIL_OAUTH_PDF_REFERENCE",b"MAIL_MANAGER_SEND_ENABLED",b"MAIL_MANAGER_REVIEWED_SEND_ENABLED"))
print("PDF_RECEIPTS_RUNTIME_FLAGS_OK")
PY
}
runtime 0
metadata > "$WORK/before.json"
python3 - "$WORK/before.json" <<'PY'
import json,sys
v=json.load(open(sys.argv[1]));assert v["resource"]=="https://mail-mcp.kairoseth.com/mcp/mail-manager" and v["scopes_supported"]==["mail:read","mail:prepare"]
PY
mkdir "$WORK/stage" "$WORK/old"
"${GIT[@]}" archive "$CERT" src package.json package-lock.json | tar --no-same-owner --no-same-permissions -xf - -C "$WORK/stage"
test -z "$(find "$WORK/stage" -type l -print -quit)"
for root in "$GBASE" "$OBASE";do
  cmp "$WORK/stage/package.json" "$root/package.json"
  cmp "$WORK/stage/package-lock.json" "$root/package-lock.json"
  test -d "$root/node_modules"
  test -z "$(find "$root/src" -maxdepth 1 \( ! -type d ! -type f -o ! -user root -o -perm /022 \) -print -quit)"
done
for pair in '761c76f38eaf32faa8e648cada8f1d4b87cadce7:oauth-gateway.ts' '249c1e47b7d1b8065a99aeb7a451fe4aae6a9e2e:oauth-status-lab.ts' 'a6c7a54ee578929d3ce9730cee4a223669bf05be:owner-review-worker.ts' 'a6c7a54ee578929d3ce9730cee4a223669bf05be:owner-review-http.ts' '16946c7e38bb626992313db65ce46a57221712b3:owner-review-session.ts' '16946c7e38bb626992313db65ce46a57221712b3:owner-review-ui.ts';do
  "${GIT[@]}" show "${pair%:*}:src/${pair#*:}" > "$WORK/old/${pair#*:}"
done
python3 - "$WORK" "$GBASE" "$OBASE" > "$WORK/plan.tsv" <<'PY'
import re,sys,stat
from pathlib import Path
w,g,o=map(Path,sys.argv[1:])
stage=w/"stage"/"src"
pat=r"(?:from\s*|import\s*\(\s*|import\s*)['\"](\./[^'\"]+\.ts)['\"]"
def closure(root,entry):
    seen=set()
    def visit(name):
        assert re.fullmatch(r"[a-z0-9-]+\.ts",name)
        if name in seen:return
        seen.add(name)
        p=root/name;s=p.lstat()
        assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022 and s.st_nlink==1
        for target in re.findall(pat,p.read_text()):visit(target[2:])
    visit(entry);return seen
for label,root,entry,changed in [
("gateway",g,"oauth-gateway.ts",{"oauth-gateway.ts","oauth-status-lab.ts"}),
("owner",o,"owner-review-worker.ts",{"owner-review-worker.ts","owner-review-http.ts","owner-review-session.ts","owner-review-ui.ts"})]:
    src=root/"src"
    old=closure(src,entry)
    new=closure(stage,entry)
    assert old<=new
    for name in sorted(new):
        dest=src/name
        if name in old:
            expected=w/"old"/name if name in changed else stage/name
            assert dest.read_bytes()==expected.read_bytes(),"BASELINE_SOURCE_MISMATCH: "+label+"/"+name
        if dest.exists() or dest.is_symlink():
            s=dest.lstat()
            assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022 and s.st_nlink==1
            if dest.read_bytes()==(stage/name).read_bytes():continue
            assert name in old and name in changed,"UNEXPECTED_SOURCE_COLLISION: "+label+"/"+name
            action="replace"
        else:
            assert name not in old
            action="add"
        for suffix in (".next",".restore"):
            p=src/(name+suffix);assert not p.exists() and not p.is_symlink()
        print(label,action,name,sep="\t")
PY
test -s "$WORK/plan.tsv"
echo PDF_RECEIPTS_EXACT_BASELINE_OK
printf 'Type ACTIVATE PDF RECEIPTS to install receipt lookup and browser recovery (no downloads): '
read -r confirm </dev/tty
test "$confirm" = 'ACTIVATE PDF RECEIPTS'
if [ ! -e "$RECEIPTS" ] && [ ! -L "$RECEIPTS" ];then
  install -d -o mail-manager-owner -g mail-manager-oauth -m 2710 "$RECEIPTS"
fi
test -d "$RECEIPTS" && test ! -L "$RECEIPTS"
test "$(stat -c '%U:%G:%a' "$RECEIPTS")" = mail-manager-owner:mail-manager-oauth:2710
runuser -u mail-manager-owner -- test -w "$RECEIPTS"
runuser -u mail-manager-oauth -- test -x "$RECEIPTS"
if runuser -u mail-manager-oauth -- test -r "$RECEIPTS" || runuser -u mail-manager-oauth -- test -w "$RECEIPTS";then exit 1;fi
BACKUP="$(mktemp -d /opt/mail-manager-oauth/rollback-pdf-receipts.XXXXXXXX)"
mkdir "$BACKUP/gateway" "$BACKUP/owner"
cp "$WORK/plan.tsv" "$BACKUP/plan.tsv"
printf '[Service]\nEnvironment=MAIL_OAUTH_PDF_RECEIPTS=1\n' > "$BACKUP/feature.conf"
while IFS=$'\t' read -r service action name;do
  case "$service" in gateway) root="$GBASE";; owner) root="$OBASE";; *) exit 1;;esac
  if [ "$action" = replace ];then cp -a "$root/src/$name" "$BACKUP/$service/$name";fi
done < "$BACKUP/plan.tsv"
echo "PDF_RECEIPTS_PRIVATE_BACKUP=$BACKUP"
CHANGED=1
systemctl stop "$GATE" "$OWNER"
while IFS=$'\t' read -r service action name;do
  case "$service" in gateway) root="$GBASE";; owner) root="$OBASE";; *) exit 1;;esac
  install -o root -g root -m 0644 "$WORK/stage/src/$name" "$root/src/$name.next"
  mv -T "$root/src/$name.next" "$root/src/$name"
  cmp "$WORK/stage/src/$name" "$root/src/$name"
done < "$BACKUP/plan.tsv"
install -d -m 0755 "$DROP"
install -o root -g root -m 0644 "$BACKUP/feature.conf" "$FEATURE"
systemctl daemon-reload
systemctl start "$OWNER" "$GATE"
ready
runtime 1
cmp "$WORK/before.json" "$WORK/after.json"
# Verify canonical browser link normalization without opening a draft.
private_owner -D "$WORK/headers" -o /dev/null 'http://127.0.0.1:18084/owner/review?draftId=12345678-1234-4234-8234-123456789abc&utm_source=chatgpt.com'
grep -q '^HTTP/1.1 303 ' "$WORK/headers"
grep -qi '^Location: /owner/review?draftId=12345678-1234-4234-8234-123456789abc' "$WORK/headers"
private_owner -f 'http://127.0.0.1:18084/owner/review?draftId=12345678-1234-4234-8234-123456789abc&reauth=1' > "$WORK/reauth.html"
grep -q 'Acceder a la revisión' "$WORK/reauth.html"
# Read only the historical receipt ID. No synthetic record or network request.
runuser -u mail-manager-oauth -- /usr/bin/node --input-type=module -e '
import {createPdfReceiptReader} from "file:///opt/mail-manager-oauth/current/src/pdf-pilot-receipts.ts";
const r=createPdfReceiptReader()("39aad9a3f278874f728bb863dedaf699e70f874e729b290c3efda6744c092eef");
console.log("PDF_RECEIPT_HISTORICAL_STATE="+r.state);
'
for s in "${services[@]}";do systemctl is-active --quiet "$s";done
for s in mail-pdf-pilot.socket mail-pdf-pilot-intake.socket;do
  if systemctl is-active --quiet "$s";then exit 1;fi
done
COMMITTED=1
echo PDF_RECEIPTS_PERMANENT_BASELINE_ACTIVE
echo OWNER_BROWSER_RECOVERY_ACTIVE
echo NO_PDF_TRANSFER
echo NO_EMAIL_SENT
