#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Production baseline and inert permanent package staging. Never activates
# services, changes permissions on existing data, creates keys, downloads a
# document, modifies Caddy, or enables sending.
set -Eeuo pipefail
umask 077
export LC_ALL=C SYSTEMD_PAGER=cat
test "$#" = 2
MODE="$1"; REF="$2"
[[ "$MODE" = --check-only || "$MODE" = --stage ]]
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
test "$(id -u)" = 0
test "${SUDO_USER:-}" = ubuntu
test "$(hostname -s)" = kairoseth-devops-01
REPO="$(pwd -P)"
GIT=(runuser -u ubuntu -- git -C "$REPO")
test "$("${GIT[@]}" rev-parse HEAD)" = "$REF"
"${GIT[@]}" diff --quiet
"${GIT[@]}" diff --cached --quiet
GATE=mail-manager-oauth-gateway.service
OWNER=mail-owner-web.service
GBASE=/opt/mail-manager-oauth/current
OBASE=/opt/mail-manager-owner/current
DEST=/opt/mail-manager-pdf-install-candidate
ROOT=/opt/mail-manager-pdf-storage
STATE=/var/lib/mail-manager-pdf-provisioner
RUN=/run/mail-pdf-storage
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
BASELINE=0a8c05fa132e0d203e5eaf61d10bb6d46728b481248dc9f26db0f9e252e6f2e9
WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT
trap 'printf "PERMANENT_PREFLIGHT_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
for p in "$DEST" "$ROOT" "$STATE" "$RUN" /var/lib/mail-manager-pdf-storage /var/lib/mail-manager-pdf-attachments;do
  test ! -e "$p" && test ! -L "$p"
done
if getent passwd mail-pdf-storage >/dev/null || getent group mail-pdf-storage >/dev/null;then
  echo PERMANENT_STORAGE_IDENTITY_ALREADY_EXISTS >&2
  exit 1
fi
for u in "$GATE" "$OWNER" mail-owner-draft.socket mail-owner-approval.socket mail-owner-caddy-bridge.socket mail-manager-caddy-bridge.socket mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket;do
  systemctl is-active --quiet "$u"
done
test "$(systemctl show "$GATE" -p WorkingDirectory --value)" = "$GBASE"
test "$(systemctl show "$OWNER" -p WorkingDirectory --value)" = "$OBASE"
for u in "$GATE" "$OWNER";do
  test "$(systemctl show "$u" -p ProtectSystem --value)" = strict
  test "$(systemctl show "$u" -p NoNewPrivileges --value)" = yes
  for d in /run/systemd/system /etc/systemd/system;do
    for name in zz-commercial-capture-pilot.conf zz-commercial-pdf-pilot.conf 99-commercial-pdf-permanent.conf;do
      test ! -e "$d/$u.d/$name" && test ! -L "$d/$u.d/$name"
    done
  done
done
for u in mail-commercial-capture-pilot-rollback.timer mail-commercial-capture-pilot-rollback.service mail-commercial-pdf-pilot-rollback.timer mail-commercial-pdf-pilot-rollback.service mail-commercial-pdf-job-expiry.timer mail-commercial-pdf-job-expiry.service;do
  test "$(systemctl show "$u" -p LoadState --value)" = not-found
done
test -z "$(systemctl list-units --all --plain --no-legend --no-pager 'mail-commercial-*' | awk 'NF{print $1}')"
test -x /usr/sbin/bpftool
test -f /sys/fs/cgroup/cgroup.controllers
GU="$(id -u mail-manager-oauth)"
OU="$(id -u mail-manager-owner)"
LU="$(id -u mail-manager)"
test "$GU" -gt 0 && test "$OU" -gt 0 && test "$LU" -gt 0
test "$GU" != "$OU" && test "$GU" != "$LU" && test "$OU" != "$LU"
python3 - "$(systemctl show "$GATE" -p MainPID --value)" "$(systemctl show "$OWNER" -p MainPID --value)" <<'PY'
import os,sys
for pid,root,flags in [
(sys.argv[1],"/opt/mail-manager-oauth/current",["MAIL_OAUTH_READS","MAIL_OAUTH_LEDGER_READS","MAIL_OAUTH_PREPARE","MAIL_OAUTH_PDF_REFERENCE","MAIL_OAUTH_PDF_RECEIPTS"]),
(sys.argv[2],"/opt/mail-manager-owner/current",["MAIL_OWNER_APPROVAL_ENABLED","MAIL_OWNER_EDGE_SOURCE_REQUIRED"])]:
    assert pid.isdecimal() and int(pid)>0
    base="/proc/"+pid
    assert os.path.realpath(base+"/cwd")==os.path.realpath(root)
    env=dict(x.split(b"=",1) for x in open(base+"/environ","rb").read().split(b"\0") if b"=" in x)
    assert all(env.get(k.encode())==b"1" for k in flags)
    assert all(env.get(k,b"0")==b"0" for k in (b"MAIL_OAUTH_PDF_PILOT",b"MAIL_OWNER_PDF_PILOT",b"MAIL_OAUTH_COMMERCIAL_CAPTURE",b"MAIL_OWNER_COMMERCIAL_CAPTURE",b"MAIL_OWNER_COMMERCIAL_CAPTURE_BIND",b"MAIL_OAUTH_COMMERCIAL_PDF",b"MAIL_OWNER_COMMERCIAL_PDF",b"MAIL_OWNER_COMMERCIAL_SYNTHETIC",b"MAIL_OWNER_COMMERCIAL_PERMANENT",b"MAIL_OWNER_COMMERCIAL_REUSABLE",b"MAIL_MANAGER_SEND_ENABLED",b"MAIL_MANAGER_REVIEWED_SEND_ENABLED"))
print("PERMANENT_BASELINE_FEATURES_OK")
PY
test -f "$SITE" && test ! -L "$SITE"
test "$(stat -c '%U:%G' "$SITE")" = root:root
test "$(sha256sum "$SITE" | cut -d' ' -f1)" = "$BASELINE"
mkdir "$WORK/release"
"${GIT[@]}" archive "$REF" src ops package.json package-lock.json | tar --no-same-owner --no-same-permissions -xf - -C "$WORK/release"
test -z "$(find "$WORK/release" -type l -print -quit)"
for f in package.json package-lock.json;do cmp "$WORK/release/$f" "$GBASE/$f";cmp "$WORK/release/$f" "$OBASE/$f";done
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
# Preserve the known stable reference capability before generating any candidate.
STABLE=/opt/mail-manager-oauth/reference-inspection-stable
test "$(stat -c '%U:%G:%a' "$STABLE")" = root:root:700
test "$(cat "$STABLE/commit")" = 09eebb9914e9c86f4c09f2d46bc7e994e194b805
"${GIT[@]}" show 09eebb9914e9c86f4c09f2d46bc7e994e194b805:src/pdf-reference-tool.ts > "$WORK/stable.ts"
cmp "$WORK/stable.ts" "$GBASE/src/pdf-reference-tool.ts"
cmp "$WORK/stable.ts" "$WORK/release/src/pdf-reference-tool.ts"
python3 -I -B "$WORK/release/ops/render-commercial-pdf-permanent.py" "$WORK/release/ops" "$WORK/config" "$GU"
python3 -I -B "$WORK/release/ops/owner_edge_commercial_storage.py" "$SITE" "$BASELINE" "$WORK/config/candidate.caddy" --permanent
cp -p "$SITE" "$WORK/config/original.caddy"
for p in "$WORK/config/units/"*;do
  unit="$(basename "$p")"
  while IFS= read -r dir;do
    [ -n "$dir" ] || continue
    test ! -e "$dir/$unit" && test ! -L "$dir/$unit"
    test ! -e "$dir/$unit.d" && test ! -L "$dir/$unit.d"
  done < <(systemd-analyze unit-paths)
done
for f in src/owner-review-worker.ts src/oauth-gateway.ts ops/commercial-pdf-permanent-provisioner.ts ops/commercial-pdf-job-systemd.ts;do
  /usr/bin/node --check "$WORK/release/$f"
done
curl --disable --noproxy '*' -fsS --max-time 3 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager > "$WORK/config/metadata.json"
python3 - "$WORK/config/metadata.json" <<'PY'
import json,sys
v=json.load(open(sys.argv[1]))
assert v["resource"]=="https://mail-mcp.kairoseth.com/mcp/mail-manager" and v["scopes_supported"]==["mail:read","mail:prepare"]
PY
printf '%s\n' "$REF" > "$WORK/commit"
echo PERMANENT_PREFLIGHT_OK
if [ "$MODE" = --stage ];then
  # Only an inert, root-private candidate is published; no service searches it.
  STAGED="$(mktemp -d /opt/.mail-pdf-candidate.XXXXXXXX)"
  trap 'rm -rf -- "$WORK" "$STAGED"' EXIT
  cp -a "$WORK/release" "$WORK/config" "$WORK/commit" "$STAGED/"
  chown -R root:root "$STAGED"
  chmod 0700 "$STAGED"
  mv -T --no-clobber "$STAGED" "$DEST"
  test ! -e "$STAGED"
  echo PERMANENT_PACKAGE_STAGED
fi
echo NO_SERVICE_OR_CADDY_CHANGE
echo NO_KEYS_OR_REAL_PDF_CREATED
echo NO_EMAIL_SENT
