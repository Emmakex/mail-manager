#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# One explicitly authorized synthetic external PDF; never sends or uses real CRM data.
set -Eeuo pipefail
umask 077
export LC_ALL=C SYSTEMD_PAGER=cat
test "$(id -u)" = 0
test "${SUDO_USER:-}" = ubuntu
test "$(hostname -s)" = kairoseth-devops-01
test "$#" = 5
test "$1" = --one-captured-synthetic-pdf
REF="$2"; FILENAME="$3"; SIZE="$4"; HASH="$5"
[[ "$REF" =~ ^[a-f0-9]{40}$ && "$HASH" =~ ^[a-f0-9]{64}$ && "$SIZE" =~ ^[0-9]+$ ]]
REPO="$(pwd -P)"
GIT=(runuser -u ubuntu -- git -C "$REPO")
test "$("${GIT[@]}" rev-parse HEAD)" = "$REF"
"${GIT[@]}" diff --quiet
"${GIT[@]}" diff --cached --quiet
GATE=mail-manager-oauth-gateway.service
OWNER=mail-owner-web.service
GBASE=/opt/mail-manager-oauth/current
OBASE=/opt/mail-manager-owner/current
ROOT=/opt/mail-manager-pdf-storage
REL=$ROOT/current
RUN=/run/mail-pdf-storage
STATE=/var/lib/mail-manager-pdf-storage
PACKAGES=/var/lib/mail-manager-pdf-attachments
SYS=/run/systemd/system
GD="$SYS/$GATE.d/zz-commercial-capture-pilot.conf"
OD="$SYS/$OWNER.d/zz-commercial-capture-pilot.conf"
TIMER=mail-commercial-capture-pilot-rollback
CADDY=kairoseth-edge-caddy
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
BASELINE=0a8c05fa132e0d203e5eaf61d10bb6d46728b481248dc9f26db0f9e252e6f2e9
UNITS=(mail-commercial-pdf-intake.socket mail-commercial-pdf-intake@.service mail-commercial-pdf-draft.socket mail-commercial-pdf-draft.service)
SERVICES=("$GATE" "$OWNER" mail-owner-draft.socket mail-owner-approval.socket mail-owner-caddy-bridge.socket mail-manager-caddy-bridge.socket mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket)
WORK="$(mktemp -d)"
ARMED=0; CREATED=0; SUCCESS=0
exec 9>/run/lock/mail-commercial-pdf-pilot.lock
flock -n 9
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  flock -u 9 || true
  if [ "$SUCCESS" != 1 ];then
    if [ "$ARMED" = 1 ];then
      if systemctl start "$TIMER.service";then systemctl stop "$TIMER.timer" || rc=1;else echo COMMERCIAL_PDF_ROLLBACK_REQUIRES_OPERATOR >&2;rc=1;fi
    elif [ "$CREATED" = 1 ];then
      rm -rf -- "$ROOT" "$RUN" "$STATE" "$PACKAGES" || rc=1
      if id mail-pdf-storage >/dev/null 2>&1;then userdel mail-pdf-storage || rc=1;fi
      if getent group mail-pdf-storage >/dev/null;then groupdel mail-pdf-storage || rc=1;fi
    fi
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "COMMERCIAL_PDF_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
for s in "${SERVICES[@]}";do systemctl is-active --quiet "$s";done
for p in "$ROOT" "$RUN" "$STATE" "$PACKAGES" "$GD" "$OD" "/etc/systemd/system/$GATE.d/zz-commercial-capture-pilot.conf" "/etc/systemd/system/$OWNER.d/zz-commercial-capture-pilot.conf";do test ! -e "$p" && test ! -L "$p";done
! getent passwd mail-pdf-storage >/dev/null
! getent group mail-pdf-storage >/dev/null
for u in "${UNITS[@]}" mail-commercial-pdf-storage.socket mail-commercial-pdf-storage@.service mailpdfjob.slice;do
  for d in /etc/systemd/system /run/systemd/system /usr/lib/systemd/system /lib/systemd/system;do test ! -e "$d/$u" && test ! -L "$d/$u";done
done
test "$(systemctl show "$TIMER.timer" -p LoadState --value)" = not-found
test "$(systemctl show "$TIMER.service" -p LoadState --value)" = not-found
for u in mail-commercial-pdf-pilot-rollback.timer mail-commercial-pdf-pilot-rollback.service mail-commercial-pdf-job-expiry.timer mail-commercial-pdf-job-expiry.service;do test "$(systemctl show "$u" -p LoadState --value)" = not-found;done
test "$(systemctl show "$GATE" -p WorkingDirectory --value)" = "$GBASE"
test "$(systemctl show "$OWNER" -p WorkingDirectory --value)" = "$OBASE"
# Preserve the explicitly installed stable reference-only capability.
STABLE=/opt/mail-manager-oauth/reference-inspection-stable
STABLE_DROP=/etc/systemd/system/$GATE.d/95-pdf-reference-inspection.conf
test -d "$STABLE" && test ! -L "$STABLE"
test "$(stat -c '%U:%G:%a' "$STABLE")" = root:root:700
test -f "$STABLE_DROP" && test ! -L "$STABLE_DROP"
printf '[Service]\nEnvironment=MAIL_OAUTH_PDF_REFERENCE=1\n' > "$WORK/stable.conf"
cmp "$WORK/stable.conf" "$STABLE_DROP"
cmp "$WORK/stable.conf" "$STABLE/expected.conf"
test "$(cat "$STABLE/commit")" = 09eebb9914e9c86f4c09f2d46bc7e994e194b805
"${GIT[@]}" show 09eebb9914e9c86f4c09f2d46bc7e994e194b805:src/pdf-reference-tool.ts > "$WORK/stable.ts"
cmp "$WORK/stable.ts" "$GBASE/src/pdf-reference-tool.ts"
cmp "$WORK/stable.ts" "$STABLE/candidate.ts"
echo COMMERCIAL_STABLE_REFERENCE_BASELINE_OK
for s in "$GATE" "$OWNER";do
  test "$(systemctl show "$s" -p ProtectSystem --value)" = strict
  test "$(systemctl show "$s" -p NoNewPrivileges --value)" = yes
done
GU="$(id -u mail-manager-oauth)";OU="$(id -u mail-manager-owner)"
test "$GU" != "$OU";test "$GU" -gt 0;test "$OU" -gt 0
python3 - "$(systemctl show "$GATE" -p MainPID --value)" "$(systemctl show "$OWNER" -p MainPID --value)" <<'PY'
import os,sys
for pid,root,args,flags in [
(sys.argv[1],"/opt/mail-manager-oauth/current",["src/oauth-gateway.ts","/etc/mail-manager-oauth/private","/etc/mail-manager-oauth/issuer-ca.crt"],["MAIL_OAUTH_READS","MAIL_OAUTH_LEDGER_READS","MAIL_OAUTH_PREPARE","MAIL_OAUTH_PDF_REFERENCE","MAIL_OAUTH_PDF_RECEIPTS"]),
(sys.argv[2],"/opt/mail-manager-owner/current",["src/owner-review-worker.ts"],["MAIL_OWNER_APPROVAL_ENABLED","MAIL_OWNER_EDGE_SOURCE_REQUIRED"])]:
    assert pid.isdecimal() and int(pid)>0
    base="/proc/"+pid
    expected=[b"/usr/bin/node",(root+"/"+args[0]).encode(),*[a.encode() for a in args[1:]],b""]
    assert open(base+"/cmdline","rb").read().split(b"\0")==expected
    assert os.path.realpath(base+"/cwd")==os.path.realpath(root)
    env=dict(x.split(b"=",1) for x in open(base+"/environ","rb").read().split(b"\0") if b"=" in x)
    assert all(env.get(k.encode())==b"1" for k in flags)
    assert all(env.get(k,b"0")==b"0" for k in (b"MAIL_OAUTH_PDF_PILOT",b"MAIL_OWNER_PDF_PILOT",b"MAIL_OAUTH_COMMERCIAL_CAPTURE",b"MAIL_OWNER_COMMERCIAL_CAPTURE",b"MAIL_OWNER_COMMERCIAL_CAPTURE_BIND",b"MAIL_OAUTH_COMMERCIAL_PDF",b"MAIL_OWNER_COMMERCIAL_PDF",b"MAIL_OWNER_COMMERCIAL_SYNTHETIC",b"MAIL_MANAGER_SEND_ENABLED",b"MAIL_MANAGER_REVIEWED_SEND_ENABLED"))
print("COMMERCIAL_ORIGINAL_RUNTIME_OK")
PY
test -f "$SITE" && test ! -L "$SITE"
test "$(sha256sum "$SITE" | cut -d' ' -f1)" = "$BASELINE"
test "$(stat -c '%U:%G' "$SITE")" = root:root
SITE_MODE="$(stat -c %a "$SITE")"
[[ "$SITE_MODE" =~ ^[0-7][0145][0145]$ ]]
mkdir "$WORK/stage"
"${GIT[@]}" archive "$REF" src ops package.json package-lock.json | tar --no-same-owner --no-same-permissions -xf - -C "$WORK/stage"
test -z "$(find "$WORK/stage" -type l -print -quit)"
for f in package.json package-lock.json;do cmp "$WORK/stage/$f" "$GBASE/$f";cmp "$WORK/stage/$f" "$OBASE/$f";done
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
PY
test -x /usr/sbin/bpftool
test -f /sys/fs/cgroup/cgroup.controllers
# Capture first. No DNS resolution or storage socket at installation.
python3 -B "$WORK/stage/ops/owner_edge_commercial_storage.py" "$SITE" "$BASELINE" "$WORK/candidate.caddy"
adapt(){ timeout 20 docker exec "$CADDY" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$1" 2>"$WORK/adapt.stderr"; }
adapt "$WORK/before.json"
timeout 10 docker exec "$CADDY" wget -qO- http://127.0.0.1:2019/config/ > "$WORK/live.json"
python3 - "$WORK/before.json" "$WORK/live.json" <<'PY'
import json,sys
assert json.load(open(sys.argv[1]))==json.load(open(sys.argv[2]))
PY
metadata(){ curl --disable --noproxy '*' -fsS --max-time 3 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager; }
metadata > "$WORK/metadata.json"
python3 - "$WORK/metadata.json" <<'PY'
import json,sys
v=json.load(open(sys.argv[1]))
assert v["resource"]=="https://mail-mcp.kairoseth.com/mcp/mail-manager" and v["scopes_supported"]==["mail:read","mail:prepare"]
PY
printf 'One synthetic PDF: %s (%s bytes)\nSHA256: %s\nNo destination or download enabled.\nType ENABLE ONE SYNTHETIC CAPTURE to activate: ' "$FILENAME" "$SIZE" "$HASH"
read -r confirm </dev/tty
test "$confirm" = 'ENABLE ONE SYNTHETIC CAPTURE'
CREATED=1
useradd --system --user-group --no-create-home --shell /usr/sbin/nologin mail-pdf-storage
WU="$(id -u mail-pdf-storage)"
test "$WU" -gt 0 && test "$WU" != "$OU" && test "$WU" != "$GU"
install -d -o root -g root -m 0755 "$ROOT" "$REL" "$RUN" "$RUN/jobs"
install -d -o root -g root -m 0700 "$RUN/jobs/claims"
install -d -o mail-manager-owner -g mail-manager-owner -m 0700 "$RUN/owner"
install -d -o mail-pdf-storage -g mail-pdf-storage -m 0700 "$STATE" "$PACKAGES"
cp -a "$WORK/stage/src" "$WORK/stage/ops" "$WORK/stage/package.json" "$WORK/stage/package-lock.json" "$REL/"
chown -R root:root "$REL"
find "$REL" -type d -exec chmod 0755 {} +
find "$REL" -type f -exec chmod 0644 {} +
ln -s "$GBASE/node_modules" "$REL/node_modules"
install -d -m 0700 "$REL/expected"
cp -p "$SITE" "$REL/expected/original.caddy"
cp "$WORK/candidate.caddy" "$REL/expected/candidate.caddy"
cp "$WORK/metadata.json" "$REL/expected/metadata.json"
cp "$WORK/stable.conf" "$REL/expected/stable.conf"
cp "$WORK/stable.ts" "$REL/expected/stable.ts"
# The generator uses only independently established metadata, no provider reference.
 /usr/bin/node "$REL/ops/commercial-pdf-capture-policy.ts" "$FILENAME" "$SIZE" "$HASH" > "$WORK/policy.json"
python3 - "$WORK/policy.json" "$RUN" <<'PY'
import json,secrets,sys,os
from pathlib import Path
p=json.load(open(sys.argv[1]));root=Path(sys.argv[2])
for name,value in [("capture-policy.json",p["policy"]),("draft.json",p["draft"])]:
    with open(root/name,"x") as f:json.dump(value,f,separators=(",",":"))
with open(root/"worker.key","xb") as f:f.write(secrets.token_bytes(32))
os.chmod(root/"worker.key",0o600)
PY
cat > "$REL/expected/gateway.conf" <<'CONF'
[Service]
WorkingDirectory=/opt/mail-manager-pdf-storage/current
ExecStart=
ExecStart=/usr/bin/node /opt/mail-manager-pdf-storage/current/src/oauth-gateway.ts /etc/mail-manager-oauth/private /etc/mail-manager-oauth/issuer-ca.crt
Environment=MAIL_OAUTH_COMMERCIAL_CAPTURE=1
Environment=MAIL_OAUTH_PDF_REFERENCE=1
InaccessiblePaths=/run/mail-pdf-storage/owner /var/lib/mail-manager-pdf-storage /var/lib/mail-manager-pdf-attachments
Restart=no
CONF
cat > "$REL/expected/owner.conf" <<'CONF'
[Service]
WorkingDirectory=/opt/mail-manager-pdf-storage/current
ExecStart=
ExecStart=/usr/bin/node /opt/mail-manager-pdf-storage/current/src/owner-review-worker.ts
Environment=MAIL_OWNER_COMMERCIAL_PDF=1
Environment=MAIL_OWNER_COMMERCIAL_SYNTHETIC=1
Environment=MAIL_OWNER_COMMERCIAL_CAPTURE=1
Environment=MAIL_OWNER_COMMERCIAL_CAPTURE_BIND=1
LoadCredential=storage-permit.json:/run/mail-pdf-storage/capture-policy.json
LoadCredential=storage-worker.key:/run/mail-pdf-storage/worker.key
ReadWritePaths=/run/mail-pdf-storage/owner
InaccessiblePaths=/var/lib/mail-manager-pdf-storage /var/lib/mail-manager-pdf-attachments
Restart=no
CONF
printf 'Environment=MAIL_OWNER_COMMERCIAL_STORAGE_UID=%s\n' "$WU" >> "$REL/expected/owner.conf"
for u in mail-commercial-pdf-intake.socket mail-commercial-pdf-draft.socket;do cp "$REL/ops/$u.example" "$REL/expected/$u";done
sed -e "s/@GATEWAY_UID@/$GU/g" -e 's/MAIL_COMMERCIAL_INTAKE_ENABLED=0/MAIL_COMMERCIAL_INTAKE_ENABLED=1/' "$REL/ops/mail-commercial-pdf-intake@.service.example" > "$REL/expected/mail-commercial-pdf-intake@.service"
sed 's/MAIL_COMMERCIAL_DRAFT_READ_ENABLED=0/MAIL_COMMERCIAL_DRAFT_READ_ENABLED=1/' "$REL/ops/mail-commercial-pdf-draft.synthetic.service.example" > "$REL/expected/mail-commercial-pdf-draft.service"
cat > "$REL/rollback.sh" <<'ROLLBACK'
#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
export SYSTEMD_PAGER=cat
exec 9>/run/lock/mail-commercial-pdf-pilot.lock
flock -w 45 9
ROOT=/opt/mail-manager-pdf-storage
REL=$ROOT/current
SYS=/run/systemd/system
GATE=mail-manager-oauth-gateway.service
OWNER=mail-owner-web.service
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
CADDY=kairoseth-edge-caddy
UNITS=(mail-commercial-pdf-intake.socket mail-commercial-pdf-intake@.service mail-commercial-pdf-draft.socket mail-commercial-pdf-draft.service)
# Outer rollback holds the common lock; use the fixed adapter directly.
if [ -e /run/mail-pdf-storage/jobs/active.json ];then
  RID="$(python3 -c 'import json,re;v=json.load(open("/run/mail-pdf-storage/jobs/active.json"))["reviewId"];assert re.fullmatch("[a-f0-9]{64}",v);print(v)')"
  (cd "$REL"; MAIL_COMMERCIAL_JOB_OPERATOR=1 /usr/bin/node "$REL/ops/commercial-pdf-job-systemd.ts" close "$RID")
fi
for u in mail-commercial-pdf-job-expiry.timer mail-commercial-pdf-job-expiry.service;do
  if [ "$(systemctl show "$u" -p LoadState --value)" != not-found ];then systemctl stop "$u";fi
done
test ! -e /run/mail-pdf-storage/jobs/active.json
 test ! -e /run/mail-pdf-storage/worker-gate.json
for u in mail-commercial-pdf-storage.socket mail-commercial-pdf-storage@.service mailpdfjob.slice;do test ! -e "$SYS/$u" && test ! -L "$SYS/$u";done
# Stop intake and worker before touching credentials or files.
systemctl stop mail-commercial-pdf-intake.socket mail-commercial-pdf-storage.socket mail-commercial-pdf-draft.socket >/dev/null 2>&1 || true
systemctl stop 'mail-commercial-pdf-intake@*.service' 'mail-commercial-pdf-storage@*.service' mail-commercial-pdf-draft.service >/dev/null 2>&1 || true
test -z "$(systemctl list-units --state=active,activating,deactivating --no-legend --no-pager 'mail-commercial-pdf-intake*' 'mail-commercial-pdf-storage*' 'mail-commercial-pdf-draft*' | awk 'NF{print $1}')"
# Restore only our exact candidate. Never overwrite an unrelated edge change.
if ! cmp -s "$SITE" "$REL/expected/original.caddy";then
  cmp "$SITE" "$REL/expected/candidate.caddy"
  tmp="$(mktemp "$(dirname "$SITE")/.mail-commercial-restore.XXXXXXXX")"
  cp -p "$REL/expected/original.caddy" "$tmp";mv -T "$tmp" "$SITE"
fi
# Always reload the restored disk configuration, even if a prior reload failed.
timeout 40 docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
systemctl stop "$GATE" "$OWNER"
for pair in "$GATE:gateway" "$OWNER:owner";do
  u="${pair%:*}";n="${pair#*:}";p="$SYS/$u.d/zz-commercial-capture-pilot.conf"
  if [ -e "$p" ] || [ -L "$p" ];then test ! -L "$p";cmp "$p" "$REL/expected/$n.conf";rm -- "$p";fi
done
for u in "${UNITS[@]}";do
  p="$SYS/$u"
  if [ -e "$p" ] || [ -L "$p" ];then test ! -L "$p";cmp "$p" "$REL/expected/$u";rm -- "$p";fi
done
systemctl daemon-reload
test "$(systemctl show "$GATE" -p WorkingDirectory --value)" = /opt/mail-manager-oauth/current
test "$(systemctl show "$OWNER" -p WorkingDirectory --value)" = /opt/mail-manager-owner/current
systemctl start "$OWNER" "$GATE"
OK=0
for i in {1..30};do
  if systemctl is-active --quiet "$GATE" && systemctl is-active --quiet "$OWNER" && curl --disable --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager > "$REL/expected/after.json" && curl --disable --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' -H 'X-Mail-Owner-Client-IP: 192.0.2.1' 'http://127.0.0.1:18084/owner/review?draftId=12345678-1234-4234-8234-123456789abc' >/dev/null;then OK=1;break;fi
  sleep 1
done
test "$OK" = 1
cmp "$REL/expected/metadata.json" "$REL/expected/after.json"
cmp "$REL/expected/stable.conf" "/etc/systemd/system/$GATE.d/95-pdf-reference-inspection.conf"
cmp "$REL/expected/stable.ts" /opt/mail-manager-oauth/current/src/pdf-reference-tool.ts
python3 - "$(systemctl show "$GATE" -p MainPID --value)" <<'PY'
import os,sys
env=dict(x.split(b"=",1) for x in open("/proc/"+sys.argv[1]+"/environ","rb").read().split(b"\0") if b"=" in x)
assert env.get(b"MAIL_OAUTH_PDF_REFERENCE")==b"1"
assert env.get(b"MAIL_OAUTH_PDF_RECEIPTS")==b"1"
assert all(env.get(k,b"0")==b"0" for k in (b"MAIL_OAUTH_COMMERCIAL_CAPTURE",b"MAIL_OWNER_COMMERCIAL_CAPTURE",b"MAIL_OWNER_COMMERCIAL_CAPTURE_BIND",b"MAIL_OAUTH_COMMERCIAL_PDF",b"MAIL_OAUTH_PDF_PILOT",b"MAIL_MANAGER_SEND_ENABLED",b"MAIL_MANAGER_REVIEWED_SEND_ENABLED"))
print("COMMERCIAL_STABLE_REFERENCE_RESTORED")
PY
cmp "$SITE" "$REL/expected/original.caddy"
for u in "$GATE" "$OWNER" mail-owner-draft.socket mail-owner-approval.socket mail-owner-caddy-bridge.socket mail-manager-caddy-bridge.socket mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket;do systemctl is-active --quiet "$u";done
# Synthetic packages and credential state are intentionally destroyed.
rm -rf -- /run/mail-pdf-storage /var/lib/mail-manager-pdf-storage /var/lib/mail-manager-pdf-attachments
userdel mail-pdf-storage
if getent group mail-pdf-storage >/dev/null;then groupdel mail-pdf-storage;fi
rm -rf -- "$ROOT"
echo COMMERCIAL_PDF_ORIGINAL_SERVICES_RESTORED
echo COMMERCIAL_PDF_SYNTHETIC_STATE_REMOVED
ROLLBACK
chmod 0700 "$REL/rollback.sh"
bash -n "$REL/rollback.sh"
systemd-run --unit="$TIMER" --on-active=13min --timer-property=AccuracySec=1s /bin/bash "$REL/rollback.sh"
ARMED=1
systemctl is-active --quiet "$TIMER.timer"
echo COMMERCIAL_PDF_ROLLBACK_ARMED
install -d -m 0755 "$SYS/$GATE.d" "$SYS/$OWNER.d"
install -m 0644 "$REL/expected/gateway.conf" "$GD"
install -m 0644 "$REL/expected/owner.conf" "$OD"
for u in "${UNITS[@]}";do install -m 0644 "$REL/expected/$u" "$SYS/$u";done
systemctl daemon-reload
systemd-analyze verify "${UNITS[@]/#/$SYS/}"
systemctl start mail-commercial-pdf-draft.socket mail-commercial-pdf-intake.socket
test ! -e "$RUN/worker.sock"
systemctl restart "$OWNER" "$GATE"
READY=0
for i in {1..30};do
  if systemctl is-active --quiet "$OWNER" && systemctl is-active --quiet "$GATE" && test -S "$RUN/owner/intake.sock" && metadata > "$WORK/after.json";then READY=1;break;fi
  sleep 1
done
test "$READY" = 1
cmp "$WORK/metadata.json" "$WORK/after.json"
test "$(stat -c '%F:%u:%a' "$RUN/owner/intake.sock")" = "socket:$OU:600"
test "$(systemctl show "$OWNER" -p WorkingDirectory --value)" = "$REL"
test "$(systemctl show "$GATE" -p WorkingDirectory --value)" = "$REL"
cmp "$SITE" "$REL/expected/original.caddy"
tmp="$(mktemp "$(dirname "$SITE")/.mail-commercial-candidate.XXXXXXXX")"
install -o root -g root -m "$SITE_MODE" "$REL/expected/candidate.caddy" "$tmp"
mv -T "$tmp" "$SITE"
adapt "$WORK/after-edge.json"
python3 -B "$REL/ops/owner_edge_restricted.py" compare "$WORK/before.json" "$WORK/after-edge.json"
timeout 40 docker exec "$CADDY" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
timeout 40 docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
metadata > "$WORK/after.json";cmp "$WORK/metadata.json" "$WORK/after.json"
python3 - "$RUN/capture-policy.json" <<'PY'
import json,sys
p=json.load(open(sys.argv[1]));b=p["binding"]
print("SYNTHETIC_DRAFT_ID="+b["draftId"])
print("SYNTHETIC_DRAFT_DIGEST="+b["draftDigest"])
print("STORAGE_REVIEW_ID="+b["reviewId"])
PY
SUCCESS=1
echo COMMERCIAL_PDF_CAPTURE_PILOT_READY
echo WORKER_SOCKET_ABSENT
echo REFERENCE_INSPECTION_PRESERVED
echo OWNER_BROWSER_APPROVAL_REQUIRED
echo NO_PDF_TRANSFER_YET
echo NO_EMAIL_SENT
