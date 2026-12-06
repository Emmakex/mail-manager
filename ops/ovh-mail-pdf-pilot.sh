#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# One temporary pilot; no changes to permanent units, Caddy, DNS or mail sending.
# Run as root only via sudo from the verified checkout by ubuntu.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" = 0
test "${SUDO_USER:-}" = ubuntu
test "$(hostname -s)" = kairoseth-devops-01
test "$#" = 3
test "$1" = --one-pdf-digest-pilot
REF="$2"
HASH="$3"
[[ "$REF" =~ ^[a-f0-9]{40}$ && "$HASH" =~ ^[a-f0-9]{64}$ ]]
REPO="$(pwd -P)"
GIT=(runuser -u ubuntu -- git -C "$REPO")
test "$("${GIT[@]}" rev-parse HEAD)" = "$REF"
"${GIT[@]}" diff --quiet
"${GIT[@]}" diff --cached --quiet
runuser -u ubuntu -- bash "$REPO/ops/ovh-mail-pdf-channel-preflight.sh"
GATE=mail-manager-oauth-gateway.service
OWNER=mail-owner-web.service
GBASE=/opt/mail-manager-oauth/current
OBASE=/opt/mail-manager-owner/current
ROOT=/opt/mail-manager-pdf-pilot
REL="$ROOT/current"
RUN=/run/mail-pdf-pilot
STATE=/run/mail-pdf-pilot-state
RECEIPTS=/var/lib/mail-manager-pdf-receipts
SYS=/run/systemd/system
GD="$SYS/$GATE.d/zz-pdf-pilot.conf"
OD="$SYS/$OWNER.d/zz-pdf-pilot.conf"
TIMER=mail-pdf-pilot-rollback
CADDY=kairoseth-edge-caddy
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
WORK="$(mktemp -d)"
CREATED=0
ARMED=0
SUCCESS=0
exec 9>/run/lock/mail-pdf-pilot.lock
flock -n 9
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  flock -u 9 || true
  if [ "$SUCCESS" != 1 ];then
    if [ "$ARMED" = 1 ];then
      if systemctl start "$TIMER.service";then systemctl stop "$TIMER.timer" || rc=1
      else echo PDF_PILOT_ROLLBACK_REQUIRES_OPERATOR >&2;rc=1;fi
    elif [ "$CREATED" = 1 ];then
      rm -rf -- "$ROOT" "$RUN" "$STATE" || rc=1
    fi
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "PDF_PILOT_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
services=("$GATE" "$OWNER" mail-owner-draft.socket mail-owner-approval.socket mail-owner-caddy-bridge.socket mail-manager-caddy-bridge.socket mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket)
for s in "${services[@]}";do
  systemctl is-active --quiet "$s" || { printf "PDF_PILOT_REQUIRED_SERVICE_INACTIVE=%s\n" "$s" >&2;exit 1; }
done
for p in "$ROOT" "$RUN" "$STATE" "$GD" "$OD" "/etc/systemd/system/$GATE.d/zz-pdf-pilot.conf" "/etc/systemd/system/$OWNER.d/zz-pdf-pilot.conf";do
  if [ -e "$p" ] || [ -L "$p" ];then printf "PDF_PILOT_PATH_COLLISION=%s\n" "$p" >&2;exit 1;fi
done
# A bare @.service template is not a valid instantiated unit for systemctl show.
# Check installed unit files (including templates), then any loaded instances.
# Query the complete inventories: systemd can return a nonzero status
# when a supplied glob matches nothing, which is the desired clean baseline.
# Keep genuine enumeration errors fatal; filter names only after success.
UNIT_FILES="$(systemctl list-unit-files --full --no-legend --no-pager)"
LOADED_UNITS="$(systemctl list-units --all --plain --full --no-legend --no-pager)"
COLLISIONS="$(printf '%s\n%s\n' "$UNIT_FILES" "$LOADED_UNITS" | awk '$1 ~ /^mail-pdf-pilot/ {print $1}' | sort -u)"
if [ -n "$COLLISIONS" ];then
  printf 'PDF_PILOT_UNIT_COLLISION:\n%s\n' "$COLLISIONS" >&2
  exit 1
fi
for u in mail-pdf-pilot.socket mail-pdf-pilot-intake.socket "$TIMER.timer" "$TIMER.service";do
  test "$(systemctl show "$u" -p LoadState --value)" = not-found
done
echo PDF_PILOT_UNIT_NAMES_AVAILABLE
test "$(systemctl show "$GATE" -p WorkingDirectory --value)" = "$GBASE"
test "$(systemctl show "$OWNER" -p WorkingDirectory --value)" = "$OBASE"
for s in "$GATE" "$OWNER";do
  test "$(systemctl show "$s" -p ProtectSystem --value)" = strict
  test "$(systemctl show "$s" -p NoNewPrivileges --value)" = yes
  test -n "$(systemctl show "$s" -p IPAddressDeny --value)"
done
test "$(systemctl show "$GATE" -p User --value)" = mail-manager-oauth
test "$(systemctl show "$OWNER" -p User --value)" = mail-manager-owner
# Reuse the previously dedicated PDF identity; never create an account here.
GU="$(id -u mail-manager-oauth)"
OU="$(id -u mail-manager-owner)"
WU="$(id -u mail-pdf-digest)" || { echo PDF_PILOT_DEDICATED_UID_MISSING >&2;exit 1; }
test "$GU" -gt 0
test "$OU" -gt 0
test "$WU" -gt 0
test "$GU" != "$OU"
test "$GU" != "$WU"
test "$OU" != "$WU"
test "$(id -gn mail-pdf-digest)" = mail-pdf-digest
test "$(id -Gn mail-pdf-digest)" = mail-pdf-digest
test -z "$(ps -u "$WU" -o pid= || true)"
echo PDF_PILOT_DEDICATED_IDENTITIES_OK
# Exact installed runtime and feature flags, no credential output.
python3 - "$(systemctl show "$GATE" -p MainPID --value)" "$(systemctl show "$OWNER" -p MainPID --value)" <<'PY'
import os,sys
for pid,root,args,flags in [
(sys.argv[1],"/opt/mail-manager-oauth/current",["src/oauth-gateway.ts","/etc/mail-manager-oauth/private","/etc/mail-manager-oauth/issuer-ca.crt"],["MAIL_OAUTH_READS","MAIL_OAUTH_LEDGER_READS","MAIL_OAUTH_PREPARE"]),
(sys.argv[2],"/opt/mail-manager-owner/current",["src/owner-review-worker.ts"],["MAIL_OWNER_APPROVAL_ENABLED","MAIL_OWNER_EDGE_SOURCE_REQUIRED"])]:
    assert pid.isdecimal() and int(pid)>0
    base="/proc/"+pid
    expected=[b"/usr/bin/node",(root+"/"+args[0]).encode(),*[a.encode() for a in args[1:]],b""]
    assert open(base+"/cmdline","rb").read().split(b"\0")==expected, "INSTALLED_ENTRYPOINT_MISMATCH: "+root
    assert os.path.realpath(base+"/cwd")==os.path.realpath(root), "INSTALLED_WORKDIR_MISMATCH: "+root
    env=dict(x.split(b"=",1) for x in open(base+"/environ","rb").read().split(b"\0") if b"=" in x)
    assert all(env.get(k.encode())==b"1" for k in flags), "REQUIRED_FEATURE_DISABLED: "+root
    assert all(env.get(k,b"0")==b"0" for k in (b"MAIL_OAUTH_PDF_PILOT",b"MAIL_OWNER_PDF_PILOT",b"MAIL_OAUTH_PDF_REFERENCE",b"MAIL_MANAGER_SEND_ENABLED",b"MAIL_MANAGER_REVIEWED_SEND_ENABLED"))
print("PDF_PILOT_ORIGINAL_RUNTIME_OK")
PY
mkdir "$WORK/stage"
"${GIT[@]}" archive "$REF" src package.json package-lock.json ops/pdf-pilot-worker.ts ops/pdf-pilot-broker.py ops/pdf-pilot-intake-peer.py ops/pdf-channel-cancel-lab.py ops/mail-pdf-pilot.socket.example ops/mail-pdf-pilot@.service.example ops/mail-pdf-pilot-intake.socket.example ops/mail-pdf-pilot-intake@.service.example ops/owner_edge_approve.py ops/owner_edge_restricted.py ops/owner_edge_candidate.py ops/mail-owner-routes.caddy.example | tar --no-same-owner --no-same-permissions -xf - -C "$WORK/stage"
test -z "$(find "$WORK/stage" -type l -print -quit)"
cmp "$WORK/stage/package-lock.json" "$GBASE/package-lock.json"
cmp "$WORK/stage/package-lock.json" "$OBASE/package-lock.json"
cmp "$WORK/stage/package.json" "$GBASE/package.json"
cmp "$WORK/stage/package.json" "$OBASE/package.json"
test -d "$GBASE/node_modules" && test ! -L "$GBASE/node_modules"
test -z "$(find "$GBASE/node_modules" ! -type l \( ! -user root -o -perm /022 -o \( ! -type f ! -type d \) \) -print -quit)"
python3 - "$GBASE/node_modules" <<'PY'
import os,sys
from pathlib import Path
base=Path(sys.argv[1]).resolve(strict=True)
for parent,dirs,files in os.walk(base,followlinks=False):
    for name in dirs+files:
        p=Path(parent)/name
        if p.is_symlink():assert p.resolve(strict=True).is_relative_to(base)
print("PDF_PILOT_LOCKED_DEPENDENCIES_OK")
PY
old(){
  "${GIT[@]}" show "$1:src/$2" > "$WORK/exact"
  cmp "$WORK/exact" "$3/src/$2"
}
# Accept the exact receipt-only permanent baseline or the original baseline.
RECEIPT_BASELINE=ec7e98f75ea6f8ae4754e8f999f8eb29c4e0730f
RECEIPT_FEATURE=/etc/systemd/system/$GATE.d/94-pdf-receipts.conf
if [ -e "$RECEIPT_FEATURE" ] || [ -L "$RECEIPT_FEATURE" ];then
  test ! -L "$RECEIPT_FEATURE"
  test "$(stat -c '%U:%G:%a' "$RECEIPT_FEATURE")" = root:root:644
  printf '[Service]\nEnvironment=MAIL_OAUTH_PDF_RECEIPTS=1\n' > "$WORK/feature.conf"
  cmp "$WORK/feature.conf" "$RECEIPT_FEATURE"
  for f in oauth-gateway.ts oauth-status-lab.ts;do old "$RECEIPT_BASELINE" "$f" "$GBASE";done
  for f in owner-review-worker.ts owner-review-http.ts owner-review-session.ts owner-review-ui.ts;do old "$RECEIPT_BASELINE" "$f" "$OBASE";done
  echo PDF_PILOT_PERMANENT_RECEIPT_BASELINE_OK
else
  old 761c76f38eaf32faa8e648cada8f1d4b87cadce7 oauth-gateway.ts "$GBASE"
  old 249c1e47b7d1b8065a99aeb7a451fe4aae6a9e2e oauth-status-lab.ts "$GBASE"
  for f in owner-review-worker.ts owner-review-http.ts;do old a6c7a54ee578929d3ce9730cee4a223669bf05be "$f" "$OBASE";done
  for f in owner-review-session.ts owner-review-ui.ts;do old 16946c7e38bb626992313db65ce46a57221712b3 "$f" "$OBASE";done
fi
# Verify the existing dependency closure, stage only the new entrypoints' closure.
python3 - "$WORK/stage" "$GBASE" "$OBASE" > "$WORK/imports" <<'PY'
import re,sys
from pathlib import Path
stage,g,o=map(Path,sys.argv[1:])
changed={"oauth-gateway.ts","oauth-status-lab.ts","owner-review-worker.ts","owner-review-http.ts","owner-review-session.ts","owner-review-ui.ts"}
pattern=r"(?:from\s*|import\s*\(\s*|import\s*)['\"](\.{1,2}/[^'\"]+\.ts)['\"]"
def closure(root,entry):
    seen=set()
    def visit(path):
        path=path.resolve(strict=True)
        name=str(path.relative_to(root.resolve()))
        if name in seen:return
        assert re.fullmatch(r"(?:src|ops)/[a-z0-9-]+\.ts",name)
        seen.add(name)
        for target in re.findall(pattern,path.read_text()):visit(path.parent/target)
    visit(root/entry)
    return seen
for root,entry in [(g,"src/oauth-gateway.ts"),(o,"src/owner-review-worker.ts")]:
    for name in closure(root,entry):
        if Path(name).name not in changed:
            assert (stage/name).read_bytes()==(root/name).read_bytes(), "INSTALLED_SOURCE_CHANGED: "+name
seen=set()
for entry in ["src/oauth-gateway.ts","src/owner-review-worker.ts","ops/pdf-pilot-worker.ts"]:seen|=closure(stage,entry)
for name in sorted(seen):print(name)
PY
# Validate existing restricted HTTPS routes without modifying Caddy.
test -f "$SITE" && test ! -L "$SITE"
PYTHONPATH="$WORK/stage/ops" python3 -B - "$SITE" "$WORK/stage/ops/mail-owner-routes.caddy.example" <<'PY'
import re,sys
from pathlib import Path
from owner_edge_restricted import restricted
from owner_edge_approve import activate
from owner_edge_candidate import HOST,GATEWAY,LOG
live,fragment=[Path(p).read_text() for p in sys.argv[1:]]
ips=re.findall(r"^\s*remote_ip ([0-9.]+)/32$",live,re.M)
assert len(ips)==2 and ips[0]==ips[1]
baseline=restricted(HOST+" { "+LOG+" "+GATEWAY+" }",fragment,ips[0])
assert activate(baseline,fragment)==live
print("PDF_PILOT_EXISTING_RESTRICTED_EDGE_OK")
PY
timeout 20 docker exec "$CADDY" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$WORK/disk.json" 2> "$WORK/adapt.stderr"
timeout 10 docker exec "$CADDY" wget -qO- http://127.0.0.1:2019/config/ > "$WORK/live.json"
python3 - "$WORK/disk.json" "$WORK/live.json" <<'PY'
import json,sys
assert json.load(open(sys.argv[1]))==json.load(open(sys.argv[2]))
print("PDF_PILOT_RUNNING_EDGE_MATCHES_DISK")
PY
metadata(){ curl --disable --noproxy '*' -fsS --max-time 3 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager; }
metadata > "$WORK/metadata.json"
python3 - "$WORK/metadata.json" <<'PY'
import json,sys
v=json.load(open(sys.argv[1]))
assert v["resource"]=="https://mail-mcp.kairoseth.com/mcp/mail-manager" and v["scopes_supported"]==["mail:read","mail:prepare"]
PY
printf 'PDF expected SHA-256: %s\nType ENABLE ONE PDF DIGEST PILOT to activate temporary intake: ' "$HASH"
read -r confirm </dev/tty
test "$confirm" = 'ENABLE ONE PDF DIGEST PILOT'
# Persistent redacted receipts survive rollback. Gateway can traverse and
# read exact receipt IDs only; it cannot enumerate or write. No deletion here.
if [ ! -e "$RECEIPTS" ] && [ ! -L "$RECEIPTS" ];then
  install -d -o mail-manager-owner -g mail-manager-oauth -m 2710 "$RECEIPTS"
fi
test -d "$RECEIPTS" && test ! -L "$RECEIPTS"
test "$(stat -c '%U:%G:%a' "$RECEIPTS")" = mail-manager-owner:mail-manager-oauth:2710
install -d -o root -g root -m 0755 "$ROOT" "$REL" "$REL/src" "$REL/ops" "$RUN"
CREATED=1
install -d -o mail-manager-owner -g mail-manager-owner -m 0700 "$RUN/owner"
install -d -o mail-pdf-digest -g mail-pdf-digest -m 0700 "$STATE"
while IFS= read -r f;do install -o root -g root -m 0644 "$WORK/stage/$f" "$REL/$f";cmp "$WORK/stage/$f" "$REL/$f";done < "$WORK/imports"
for f in package.json package-lock.json;do install -o root -g root -m 0644 "$WORK/stage/$f" "$REL/$f";done
for f in pdf-pilot-broker.py pdf-pilot-intake-peer.py pdf-channel-cancel-lab.py;do install -o root -g root -m 0644 "$WORK/stage/ops/$f" "$REL/ops/$f";done
ln -s "$GBASE/node_modules" "$REL/node_modules"
install -d -o root -g root -m 0700 "$REL/expected"
install -m 0600 "$WORK/metadata.json" "$REL/expected/metadata.json"
python3 - "$RUN/offer.json" "$HASH" <<'PY'
import json,secrets,time,sys
with open(sys.argv[1],"x") as f:json.dump(dict(pilotId=secrets.token_hex(32),expectedSha256=sys.argv[2],expiresAt=int(time.time()*1000)+840000),f,separators=(",",":"))
PY
chmod 0600 "$RUN/offer.json"
cat > "$REL/expected/gateway.conf" <<'CONF'
[Service]
WorkingDirectory=/opt/mail-manager-pdf-pilot/current
ExecStart=
ExecStart=/usr/bin/node /opt/mail-manager-pdf-pilot/current/src/oauth-gateway.ts /etc/mail-manager-oauth/private /etc/mail-manager-oauth/issuer-ca.crt
Environment=MAIL_OAUTH_PDF_PILOT=1
Restart=no
CONF
cat > "$REL/expected/owner.conf" <<'CONF'
[Service]
WorkingDirectory=/opt/mail-manager-pdf-pilot/current
ExecStart=
ExecStart=/usr/bin/node /opt/mail-manager-pdf-pilot/current/src/owner-review-worker.ts
Environment=MAIL_OWNER_PDF_PILOT=1
LoadCredential=pdf-pilot.json:/run/mail-pdf-pilot/offer.json
ReadWritePaths=/run/mail-pdf-pilot/owner /var/lib/mail-manager-pdf-receipts
Restart=no
CONF
cat > "$REL/rollback.sh" <<'ROLLBACK'
#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
exec 9>/run/lock/mail-pdf-pilot.lock
flock -w 45 9
ROOT=/opt/mail-manager-pdf-pilot
REL="$ROOT/current"
SYS=/run/systemd/system
GATE=mail-manager-oauth-gateway.service
OWNER=mail-owner-web.service
for u in mail-pdf-pilot.socket mail-pdf-pilot-intake.socket;do systemctl stop "$u" >/dev/null 2>&1 || true;done
systemctl stop 'mail-pdf-pilot@*.service' 'mail-pdf-pilot-intake@*.service' >/dev/null 2>&1 || true
for u in mail-pdf-pilot.socket mail-pdf-pilot-intake.socket;do
  if systemctl is-active --quiet "$u";then echo PDF_PILOT_SOCKET_STILL_ACTIVE >&2;exit 1;fi
done
test -z "$(systemctl list-units --state=active,activating,deactivating --no-legend --no-pager 'mail-pdf-pilot@*.service' 'mail-pdf-pilot-intake@*.service' | awk 'NF{print $1}')"
for pair in "$GATE:gateway" "$OWNER:owner";do
  u="${pair%:*}";name="${pair#*:}";path="$SYS/$u.d/zz-pdf-pilot.conf"
  if [ -e "$path" ] || [ -L "$path" ];then
    test ! -L "$path";cmp "$path" "$REL/expected/$name.conf"
  fi
done
# Close the two candidate runtimes before removing any credentials or code.
systemctl stop "$GATE" "$OWNER"
for pair in "$GATE:gateway" "$OWNER:owner";do
  u="${pair%:*}";name="${pair#*:}";path="$SYS/$u.d/zz-pdf-pilot.conf"
  if [ -e "$path" ];then rm -- "$path";fi
done
for u in mail-pdf-pilot.socket mail-pdf-pilot@.service mail-pdf-pilot-intake.socket mail-pdf-pilot-intake@.service;do
  if [ -e "$SYS/$u" ] || [ -L "$SYS/$u" ];then
    test ! -L "$SYS/$u";cmp "$SYS/$u" "$REL/expected/$u";rm -- "$SYS/$u"
  fi
done
systemctl daemon-reload
test "$(systemctl show "$GATE" -p WorkingDirectory --value)" = /opt/mail-manager-oauth/current
test "$(systemctl show "$OWNER" -p WorkingDirectory --value)" = /opt/mail-manager-owner/current
systemctl start "$OWNER" "$GATE"
RESTORED=0
for i in {1..30};do
  if systemctl is-active --quiet "$GATE" && systemctl is-active --quiet "$OWNER" &&
    curl --disable --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager > "$REL/expected/after.json" &&
    curl --disable --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' -H 'X-Mail-Owner-Client-IP: 192.0.2.1' 'http://127.0.0.1:18084/owner/review?draftId=12345678-1234-4234-8234-123456789abc' >/dev/null;then RESTORED=1;break;fi
  sleep 1
done
test "$RESTORED" = 1
cmp "$REL/expected/metadata.json" "$REL/expected/after.json"
for u in "$GATE" "$OWNER" mail-owner-draft.socket mail-owner-approval.socket mail-owner-caddy-bridge.socket mail-manager-caddy-bridge.socket mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket;do systemctl is-active --quiet "$u";done
rm -rf -- /run/mail-pdf-pilot /run/mail-pdf-pilot-state "$ROOT"
echo PDF_PILOT_ORIGINAL_SERVICES_RESTORED
ROLLBACK
chmod 0700 "$REL/rollback.sh"
bash -n "$REL/rollback.sh"
systemd-run --unit="$TIMER" --on-active=15min --timer-property=AccuracySec=1s /bin/bash "$REL/rollback.sh"
ARMED=1
systemctl is-active --quiet "$TIMER.timer"
echo PDF_PILOT_ROLLBACK_ARMED
install -d -m 0755 "$SYS/$GATE.d" "$SYS/$OWNER.d"
install -m 0644 "$REL/expected/gateway.conf" "$GD"
install -m 0644 "$REL/expected/owner.conf" "$OD"
cp "$WORK/stage/ops/mail-pdf-pilot-intake.socket.example" "$REL/expected/mail-pdf-pilot-intake.socket"
sed "s/@GATEWAY_UID@/$GU/g" "$WORK/stage/ops/mail-pdf-pilot-intake@.service.example" > "$REL/expected/mail-pdf-pilot-intake@.service"
for u in mail-pdf-pilot-intake.socket mail-pdf-pilot-intake@.service;do install -m 0644 "$REL/expected/$u" "$SYS/$u";done
systemctl daemon-reload
systemd-analyze verify "$SYS/mail-pdf-pilot-intake.socket" "$SYS/mail-pdf-pilot-intake@.service"
systemctl start mail-pdf-pilot-intake.socket
systemctl restart "$OWNER" "$GATE"
READY=0
for i in {1..30};do
  if systemctl is-active --quiet "$OWNER" && systemctl is-active --quiet "$GATE" && test -S "$RUN/owner/intake.sock" && metadata > "$WORK/after.json";then READY=1;break;fi
  sleep 1
done
test "$READY" = 1
cmp "$WORK/metadata.json" "$WORK/after.json"
test "$(stat -c '%F:%u:%a' "$RUN/owner/intake.sock")" = "socket:$OU:600"
test ! -S "$RUN/worker.sock"
flock -u 9
echo PDF_PILOT_INTAKE_READY_NO_DOWNLOAD
echo 'Select the agreed PDF once through ChatGPT mail_prepare_pdf_review. Keep this terminal open.'
# Wait for exactly one redacted observed host, not a signed URL.
HOST=""
for i in {1..300};do
  systemctl is-active --quiet "$TIMER.timer"
  if [ -f "$RUN/owner/observed-host" ];then
    HOST="$(python3 - "$RUN/owner/observed-host" "$OU" <<'PY'
import os,re,stat,sys
fd=os.open(sys.argv[1],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
try:
    s=os.fstat(fd)
    assert stat.S_ISREG(s.st_mode) and s.st_uid==int(sys.argv[2]) and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1 and 1<s.st_size<=254
    value=os.read(fd,255).decode("ascii").strip()
    assert re.fullmatch(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}",value)
    print(value)
finally:os.close(fd)
PY
)"
    break
  fi
  sleep 1
done
test -n "$HOST"
printf 'Observed hostname (not provenance): %s\nReview this exact destination. Type it to permit DNS lookup, or Ctrl-C to roll back: ' "$HOST"
read -r confirm </dev/tty
test "$confirm" = "$HOST"
# Operator-side DNS only, no PDF HTTP request. Reject every mixed/private answer.
timeout 8 python3 - "$HOST" > "$WORK/addresses" <<'PY'
import socket,ipaddress,sys
values=sorted(set(x[4][0] for x in socket.getaddrinfo(sys.argv[1],443,socket.AF_INET,socket.SOCK_STREAM)))
assert 1<=len(values)<=32 and all(ipaddress.IPv4Address(x).is_global and not ipaddress.IPv4Address(x).is_multicast for x in values)
print(*values,sep="\n")
PY
cat "$WORK/addresses"
printf 'Type one reviewed IPv4 from the list: '
read -r ADDRESS </dev/tty
grep -Fx -- "$ADDRESS" "$WORK/addresses" >/dev/null
flock -n 9
systemctl is-active --quiet "$TIMER.timer"
test -d "$RUN" && test -d "$REL"
test ! -e "$RUN/permit.json" && test ! -L "$RUN/permit.json"
test ! -S "$RUN/worker.sock"
python3 - "$RUN/offer.json" "$WORK/permit.json" "$HOST" "$ADDRESS" <<'PY'
import json,sys,time
offer=json.load(open(sys.argv[1]))
assert offer["expiresAt"]>int(time.time()*1000)+45000
offer.update(host=sys.argv[3],address=sys.argv[4])
with open(sys.argv[2],"x") as f:json.dump(offer,f,separators=(",",":"))
PY
/usr/bin/node --input-type=module -e 'import {readFileSync} from "node:fs";import {parsePilotPermit} from "file:///opt/mail-manager-pdf-pilot/current/src/pdf-pilot-protocol.ts";parsePilotPermit(JSON.parse(readFileSync(process.argv[1],"utf8")));' "$WORK/permit.json"
# One actual kernel egress enforcement check with identical IP rules; loopback
# UDP positive control first, no external packets or PDF traffic.
runuser -u mail-pdf-digest -- /usr/bin/python3 -c 'import socket; s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM);assert s.sendto(b"probe",("127.0.0.1",9))==5'
systemd-run --wait --pipe --collect --unit=mail-pdf-pilot-egress-probe \
  --property=User=mail-pdf-digest --property=Group=mail-pdf-digest \
  --property=IPAddressDeny=any --property="IPAddressAllow=$ADDRESS/32" \
  --property="RestrictAddressFamilies=AF_UNIX AF_INET" --property=NoNewPrivileges=yes \
  --property=RuntimeMaxSec=10s /usr/bin/python3 -c 'import errno,socket
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
try:s.sendto(b"probe",("127.0.0.1",9))
except OSError as e:assert e.errno in (errno.EPERM,errno.EACCES)
else:raise SystemExit("PDF_PILOT_EGRESS_FILTER_NOT_ENFORCED")
print("PDF_PILOT_KERNEL_EGRESS_DENY_OK")'
systemctl is-active --quiet "$TIMER.timer"
install -o root -g mail-manager-owner -m 0640 "$WORK/permit.json" "$RUN/permit.json"
cp "$WORK/stage/ops/mail-pdf-pilot.socket.example" "$REL/expected/mail-pdf-pilot.socket"
sed -e "s/@OWNER_UID@/$OU/g" -e "s/@REVIEWED_IPV4@/$ADDRESS/g" -e 's/MAIL_PDF_PILOT_ENABLED=0/MAIL_PDF_PILOT_ENABLED=1/' "$WORK/stage/ops/mail-pdf-pilot@.service.example" > "$REL/expected/mail-pdf-pilot@.service"
for u in mail-pdf-pilot.socket mail-pdf-pilot@.service;do test ! -e "$SYS/$u";install -m 0644 "$REL/expected/$u" "$SYS/$u";done
systemctl daemon-reload
systemd-analyze verify "$SYS/mail-pdf-pilot.socket" "$SYS/mail-pdf-pilot@.service"
systemctl start mail-pdf-pilot.socket
test "$(stat -c '%F:%u:%a' "$RUN/worker.sock")" = socket:0:660
systemctl is-active --quiet "$TIMER.timer"
SUCCESS=1
echo PDF_PILOT_EXACT_DESTINATION_READY
echo OWNER_BROWSER_APPROVAL_REQUIRED
echo NO_EMAIL_SENT
echo 'Open the exact reviewPath returned by MCP on https://mail-mcp.kairoseth.com. Approve only the agreed SHA-256.'
