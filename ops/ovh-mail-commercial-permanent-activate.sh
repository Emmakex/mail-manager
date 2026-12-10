#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Exact permanent activation candidate. Run only from the root-owned staged
# release, after CI and explicit owner approval. No SMTP or PDF transfer.
set -Eeuo pipefail
umask 077
export LC_ALL=C SYSTEMD_PAGER=cat
C=/opt/mail-manager-pdf-install-candidate
ROOT=/opt/mail-manager-pdf-storage
REL=$ROOT/current
STATE=/var/lib/mail-manager-pdf-provisioner
RUN=/run/mail-pdf-storage
G=mail-manager-oauth-gateway.service
O=mail-owner-web.service
SYS=/etc/systemd/system
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
CADDY=kairoseth-edge-caddy
CFG=$C/config
DROP=99-commercial-pdf-permanent.conf
TMP=/etc/tmpfiles.d/mail-commercial-pdf.conf
T1=mail-commercial-pdf-provision-recover.timer
T2=mail-commercial-pdf-cleanup.timer
SOCKETS=(mail-commercial-pdf-intake.socket mail-commercial-pdf-provision.socket mail-commercial-pdf-draft.socket)
test "$(id -u)" = 0
test "$(hostname -s)" = kairoseth-devops-01
test "$(stat -c '%U:%G:%a' "$C")" = root:root:700
test "$(readlink -f "$0")" = "$C/release/ops/ovh-mail-commercial-permanent-activate.sh"
test -z "$(find "$C" \( -type l -o ! -user root -o -perm /022 -o \( ! -type f ! -type d \) \) -print -quit)"
test "$#" = 3
MODE="$1"; REF="$2"; HOST="$3"
[[ "$MODE" = --activate || "$MODE" = --rollback ]]
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
test "$(cat "$C/commit")" = "$REF"
# Exact provider host, never a URL, suffix wildcard, user credential or IP.
python3 - "$HOST" <<'PY'
import re,sys
h=sys.argv[1]
assert re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.blob\.core\.windows\.net",h)
PY
absent(){ test ! -e "$1" && test ! -L "$1"; }
exec 9>/run/lock/mail-commercial-pdf-pilot.lock
flock -n 9
metadata(){ curl --disable --noproxy '*' -fsS --max-time 3 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager; }
health(){
  local expected_g="$1" expected_o="$2" i
  for i in {1..30};do
    if systemctl is-active --quiet "$G" && systemctl is-active --quiet "$O" &&
       metadata > "$C/health.json" &&
       cmp -s "$CFG/metadata.json" "$C/health.json" &&
       curl --disable --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' -H 'X-Mail-Owner-Client-IP: 192.0.2.1' 'http://127.0.0.1:18084/owner/review?draftId=12345678-1234-4234-8234-123456789abc' >/dev/null;then
       test "$(systemctl show "$G" -p WorkingDirectory --value)" = "$expected_g"
       test "$(systemctl show "$O" -p WorkingDirectory --value)" = "$expected_o"
       return
    fi
    sleep 1
  done
  return 1
}
edge_reload(){
  timeout 40 docker exec "$CADDY" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
  timeout 40 docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
}
edge_replace(){
  local from="$1" to="$2" t
  test -f "$SITE" && test ! -L "$SITE"
  cmp "$SITE" "$from"
  t="$(mktemp "$(dirname "$SITE")/.mail-pdf-edge.XXXXXXXX")"
  cp -p "$to" "$t"
  mv -T "$t" "$SITE"
}
remove_exact(){
  local p="$1" expected="$2"
  if ! absent "$p";then test -f "$p" && test ! -L "$p";cmp "$p" "$expected";rm -- "$p";fi
}
rollback(){
  # Stop capture and approvals at ingress before removing service bindings.
  # Never erase persistent state, keys, receipts, stages or storage identity.
  if ! cmp -s "$SITE" "$CFG/original.caddy";then
    edge_replace "$CFG/candidate.caddy" "$CFG/original.caddy"
  fi
  edge_reload
  systemctl stop "$G" "$O"
  for u in "${SOCKETS[@]}" "$T1" "$T2";do
    if [ "$(systemctl show "$u" -p LoadState --value)" != not-found ];then systemctl stop "$u";fi
  done
  for u in mail-commercial-pdf-draft.service mail-commercial-pdf-provision-recover.service mail-commercial-pdf-cleanup.service;do
    if [ "$(systemctl show "$u" -p LoadState --value)" != not-found ];then systemctl stop "$u";fi
  done
  # An in-flight job must be independently reconciled before changing its
  # runtime. Fail closed, leaving the private code and data intact.
  test -z "$(systemctl list-units --state=active,activating,deactivating --plain --no-legend --no-pager 'mail-commercial-pdf-intake@*.service' 'mail-commercial-pdf-provision@*.service' 'mail-commercial-pdf-storage@*.service' | awk 'NF{print $1}')"
  absent "$RUN/jobs/active.json"
  absent "$RUN/worker.sock"
  absent "$RUN/worker-gate.json"
  for u in "$T1" "$T2";do
    if [ -f "$SYS/$u" ];then systemctl disable "$u";fi
  done
  remove_exact "$SYS/$G.d/$DROP" "$CFG/gateway.conf"
  remove_exact "$SYS/$O.d/$DROP" "$C/owner.conf"
  for p in "$CFG/units/"*;do remove_exact "$SYS/$(basename "$p")" "$p";done
  remove_exact "$TMP" "$CFG/mail-commercial-pdf.conf"
  systemctl daemon-reload
  systemctl start "$O" "$G"
  health /opt/mail-manager-oauth/current /opt/mail-manager-owner/current
  printf '%s\n' ROLLED_BACK > "$C/activation-state"
  echo PERMANENT_BASELINE_RESTORED_DATA_PRESERVED
}
if [ "$MODE" = --rollback ];then
  test -f "$C/activation-state"
  rollback
  exit
fi
# No replacement or second activation over an existing persistent identity.
for p in "$ROOT" "$STATE" "$RUN" /var/lib/mail-manager-pdf-storage /var/lib/mail-manager-pdf-attachments "$TMP" "$C/activation-state" "$SYS/$G.d/$DROP" "$SYS/$O.d/$DROP";do absent "$p";done
if getent passwd mail-pdf-storage >/dev/null || getent group mail-pdf-storage >/dev/null;then
  echo PERMANENT_STORAGE_IDENTITY_ALREADY_EXISTS >&2
  exit 1
fi
for p in "$CFG/units/"*;do
  unit="$(basename "$p")"
  while IFS= read -r dir;do
    [ -n "$dir" ] || continue
    absent "$dir/$unit";absent "$dir/$unit.d"
  done < <(systemd-analyze unit-paths)
done
cmp "$SITE" "$CFG/original.caddy"
health /opt/mail-manager-oauth/current /opt/mail-manager-owner/current
test -x /usr/sbin/bpftool
test -f /sys/fs/cgroup/cgroup.controllers
test -d /opt/mail-manager-oauth/current/node_modules
test ! -L /opt/mail-manager-oauth/current/node_modules
printf 'Activate permanent PDF storage for exact host %s at commit %s. No SMTP.\nType ACTIVATE PERMANENT PDF STORAGE: ' "$HOST" "$REF"
read -r confirm </dev/tty
test "$confirm" = 'ACTIVATE PERMANENT PDF STORAGE'
printf '%s\n' STARTED > "$C/activation-state"
armed=0
failure(){
  local rc=$?
  trap - EXIT INT TERM
  if [ "$rc" != 0 ] && [ "$armed" = 1 ];then
    # Bash disables errexit inside a tested compound command. Run the
    # rollback as a separate untested subshell and inspect its exit status.
    set +e
    (set -Eeuo pipefail;rollback)
    local restored=$?
    if [ "$restored" = 0 ];then echo PERMANENT_ACTIVATION_ROLLED_BACK;else echo PERMANENT_ROLLBACK_REQUIRES_OPERATOR >&2;fi
  fi
  exit "$rc"
}
trap failure EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
useradd --system --user-group --no-create-home --shell /usr/sbin/nologin mail-pdf-storage
WU="$(id -u mail-pdf-storage)"
test "$WU" -gt 0
test "$WU" != "$(id -u mail-manager-owner)"
test "$WU" != "$(id -u mail-manager-oauth)"
test "$WU" != "$(id -u mail-manager)"
install -d -o root -g root -m 0755 "$ROOT" "$REL"
install -d -o root -g root -m 0700 "$STATE"
install -d -o mail-pdf-storage -g mail-pdf-storage -m 0700 /var/lib/mail-manager-pdf-storage /var/lib/mail-manager-pdf-attachments
cp -a "$C/release/src" "$C/release/ops" "$C/release/package.json" "$C/release/package-lock.json" "$REL/"
find "$REL" -type d -exec chmod 0755 {} +
find "$REL" -type f -exec chmod 0644 {} +
ln -s /opt/mail-manager-oauth/current/node_modules "$REL/node_modules"
python3 - "$STATE" "$HOST" <<'PY'
import json,secrets,sqlite3,sys,os
from pathlib import Path
p=Path(sys.argv[1])
for name in ("worker.key","destination.key"):
    with open(p/name,"xb") as f:f.write(secrets.token_bytes(32));f.flush();os.fsync(f.fileno())
with open(p/"allowed-hosts.json","x") as f:json.dump([sys.argv[2]],f);f.flush();os.fsync(f.fileno())
with open(p/"provision.sqlite","xb"):pass
with sqlite3.connect(p/"provision.sqlite") as db:
    db.execute("PRAGMA journal_mode=DELETE")
    db.execute("PRAGMA user_version=1")
fd=os.open(p,os.O_RDONLY|os.O_DIRECTORY);os.fsync(fd);os.close(fd)
PY
sed "s/@STORAGE_UID@/$WU/" "$CFG/owner.conf.in" > "$C/owner.conf"
if grep -q '@STORAGE_UID@' "$C/owner.conf";then exit 1;fi
# Only now install exact unit candidates. Failure before here has not changed
# live gateway/owner; retain staged private state for reviewed maintenance.
armed=1
install -m 0644 "$CFG/mail-commercial-pdf.conf" "$TMP"
systemd-tmpfiles --create "$TMP"
for p in "$CFG/units/"*;do install -m 0644 "$p" "$SYS/$(basename "$p")";done
install -d -m 0755 "$SYS/$G.d" "$SYS/$O.d"
install -m 0644 "$CFG/gateway.conf" "$SYS/$G.d/$DROP"
install -m 0644 "$C/owner.conf" "$SYS/$O.d/$DROP"
systemctl daemon-reload
systemd-analyze verify "$G" "$O" "${SOCKETS[@]}" "$T1" "$T2"
systemctl start "${SOCKETS[@]}"
systemctl restart "$O" "$G"
health "$REL" "$REL"
test "$(stat -c '%F:%u:%a' "$RUN/owner/intake.sock")" = "socket:$(id -u mail-manager-owner):600"
absent "$RUN/worker.sock"
# Only restricted owner route delta; all other sites/config preserved.
timeout 20 docker exec "$CADDY" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$C/edge-before.json"
timeout 10 docker exec "$CADDY" wget -qO- http://127.0.0.1:2019/config/ > "$C/edge-live.json"
python3 - "$C/edge-before.json" "$C/edge-live.json" <<'PY'
import json,sys
assert json.load(open(sys.argv[1]))==json.load(open(sys.argv[2]))
PY
edge_replace "$CFG/original.caddy" "$CFG/candidate.caddy"
timeout 20 docker exec "$CADDY" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$C/edge-after.json"
python3 -B "$REL/ops/owner_edge_restricted.py" compare "$C/edge-before.json" "$C/edge-after.json"
edge_reload
systemctl enable --now "$T1" "$T2"
health "$REL" "$REL"
printf '%s\n' ACTIVE > "$C/activation-state"
armed=0
echo PERMANENT_PDF_STORAGE_ACTIVE
echo NO_PDF_TRANSFER_PERFORMED
echo NO_EMAIL_SENT
