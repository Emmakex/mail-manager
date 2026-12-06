#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Read-only production readiness. No install, restart, credential export or PDF retrieval.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
REF="$1"
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
BASE=761c76f38eaf32faa8e648cada8f1d4b87cadce7
UNIT=mail-manager-oauth-gateway.service
DEST=/opt/mail-manager-oauth/current
WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT
sudo -v
for unit in "$UNIT" mail-owner-web.service mail-owner-approval.socket mail-crm-status.timer mail-crm-prepare.socket;do
  systemctl is-active --quiet "$unit"
done
test "$(systemctl show "$UNIT" -p User --value)" = mail-manager-oauth
test "$(systemctl show "$UNIT" -p Group --value)" = mail-manager-oauth
test "$(systemctl show "$UNIT" -p WorkingDirectory --value)" = "$DEST"
PID="$(systemctl show "$UNIT" -p MainPID --value)"
[[ "$PID" =~ ^[1-9][0-9]*$ ]]
sudo python3 - "$PID" "$DEST" <<'PY'
import os,sys
pid,root=sys.argv[1:]
base="/proc/"+pid
args=open(base+"/cmdline","rb").read().split(b"\0")
assert args[0]==b"/usr/bin/node" and args[1]==(root+"/src/oauth-gateway.ts").encode()
assert os.path.realpath(base+"/cwd")==os.path.realpath(root)
env=dict(x.split(b"=",1) for x in open(base+"/environ","rb").read().split(b"\0") if b"=" in x)
for key in (b"MAIL_OAUTH_READS",b"MAIL_OAUTH_LEDGER_READS",b"MAIL_OAUTH_PREPARE"):
    assert env.get(key) in (None,b"0",b"1")
    print(key.decode()+"="+("1" if env.get(key)==b"1" else "0"))
assert env.get(b"MAIL_OAUTH_PDF_REFERENCE") in (None,b"0")
assert env.get(b"MAIL_MANAGER_SEND_ENABLED")!=b"1"
assert env.get(b"MAIL_MANAGER_REVIEWED_SEND_ENABLED")!=b"1"
print("GATEWAY_RUNTIME_FLAGS_OK")
PY
test ! -e /run/mail-pdf-digest.sock
test ! -e /run/mail-pdf-digest-lab.sock
test "$(systemctl show mail-pdf-digest.socket -p LoadState --value)" = not-found
test "$(systemctl show mail-pdf-digest-lab.socket -p LoadState --value)" = not-found
echo NO_PDF_SOCKET_ACTIVE
# Compare exact versions without printing installed source or secrets.
for f in oauth-gateway.ts oauth-status-lab.ts oauth-resource.ts oauth-gateway-routing.ts oauth-connection-trace.ts pdf-reference-tool.ts pdf-digest-protocol.ts chatgpt-pdf-download.ts reviewed-send.ts outbox.ts;do
  git show "$BASE:src/$f" > "$WORK/base"
  if ! sudo test -f "$DEST/src/$f";then
    printf 'MISSING %s\n' "$f"
  elif sudo cmp -s "$WORK/base" "$DEST/src/$f";then
    printf 'MATCH %s\n' "$f"
  else
    printf 'DIFFERENT %s\n' "$f"
  fi
done
git show "$REF:src/oauth-gateway.ts" > "$WORK/gateway.ts"
/usr/bin/node --input-type=module -e '
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
process.stdout.write(stripTypeScriptTypes(readFileSync(process.argv[1],"utf8"),{mode:"strip"}));
' "$WORK/gateway.ts" | /usr/bin/node --input-type=module --check
echo CANDIDATE_GATEWAY_SYNTAX_OK
test "$(systemctl show "$UNIT" -p MainPID --value)" = "$PID"
systemctl is-active --quiet "$UNIT"
echo GATEWAY_UNCHANGED
echo NO_DEPLOYMENT_NO_DOWNLOAD_NO_EMAIL
