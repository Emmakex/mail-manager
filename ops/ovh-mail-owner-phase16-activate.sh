#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Install only approval capability atop the existing permanent PDF runtime.
# Never enable SMTP or create a review, authorization, draft or transfer.
set -Eeuo pipefail
umask 077
export LC_ALL=C SYSTEMD_PAGER=cat
C=/opt/mail-manager-owner-dispatch-candidate
BASE=/opt/mail-manager-pdf-install-candidate
ROOT=/opt/mail-manager-pdf-storage
REL=$ROOT/current
OLD=$ROOT/phase15-preserved
NEW=$ROOT/phase16-candidate
CFG=$C/config
SYS=/etc/systemd/system
G=mail-manager-oauth-gateway.service
O=mail-owner-web.service
A=mail-owner-attachment-approval.socket
AS=mail-owner-attachment-approval@.service
DROP=$SYS/$O.d/99-owner-phase16-approval.conf
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
CADDY=kairoseth-edge-caddy
RUN=/run/mail-pdf-storage
T=(mail-commercial-pdf-provision-recover.timer mail-commercial-pdf-cleanup.timer)
S=(mail-commercial-pdf-intake.socket mail-commercial-pdf-provision.socket mail-commercial-pdf-draft.socket)
test "$(id -u)" = 0
test "$(hostname -s)" = kairoseth-devops-01
test "$(stat -c '%U:%G:%a' "$C")" = root:root:700
test "$(readlink -f "$0")" = "$C/release/ops/ovh-mail-owner-phase16-activate.sh"
test -z "$(find "$C" \( -type l -o ! -user root -o -perm /022 -o \( ! -type d ! -type f \) \) -print -quit)"
test "$#" = 2
MODE="$1"; REF="$2"
[[ "$MODE" = --activate-approval || "$MODE" = --rollback-approval ]]
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
test "$(cat "$C/commit")" = "$REF"
test "$(cat "$C/base-commit")" = "$(cat "$BASE/commit")"
test "$(cat "$BASE/activation-state")" = ACTIVE
absent(){ test ! -e "$1" && test ! -L "$1"; }
exec 9>/run/lock/mail-commercial-pdf-pilot.lock
flock -n 9
idle(){
  for p in "$RUN/worker.sock" "$RUN/jobs/active.json" "$RUN/worker-gate.json" "$RUN/draft-binding.json";do absent "$p";done
  test -z "$(systemctl list-units --state=active,activating,deactivating --plain --no-legend --no-pager 'mail-commercial-pdf-intake@*.service' 'mail-commercial-pdf-provision@*.service' 'mail-commercial-pdf-storage@*.service' 'mail-owner-attachment-approval@*.service' 'mail-owner-dispatch@*.service' | awk 'NF{print $1}')"
  python3 -I -B - <<'PY'
import sqlite3,time
for path,table,where,args in [
("/var/lib/mail-manager-pdf-provisioner/provision.sqlite","pdf_provision_journal","state<>'closed'",()),
("/var/lib/mail-manager-owner/review.sqlite","commercial_pdf_reusable_capture","finished=0 AND expires_at>?",(int(time.time()*1000),))]:
    with sqlite3.connect("file:"+path+"?mode=ro",uri=True,timeout=1) as db:
        db.execute("PRAGMA query_only=ON")
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",(table,)).fetchone():
            assert not db.execute("SELECT 1 FROM "+table+" WHERE "+where+" LIMIT 1",args).fetchone(),"Active review: finish or reconcile before upgrading"
PY
}
health(){
  local i
  for i in {1..20};do
    if systemctl is-active --quiet "$G" && systemctl is-active --quiet "$O" &&
       curl --disable --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager > "$C/health.json" &&
       cmp -s "$BASE/config/metadata.json" "$C/health.json" &&
       curl --disable --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' -H 'X-Mail-Owner-Client-IP: 192.0.2.1' 'http://127.0.0.1:18084/owner/review?draftId=12345678-1234-4234-8234-123456789abc' >/dev/null &&
       test -S "$RUN/owner/intake.sock";then return 0;fi
    sleep 1
  done
  return 1
}
edge_reload(){
  timeout 40 docker exec "$CADDY" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
  timeout 40 docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
}
edge_replace(){
  local before="$1" after="$2" temp
  test -f "$SITE" && test ! -L "$SITE"
  cmp "$SITE" "$before"
  temp="$(mktemp "$(dirname "$SITE")/.owner-phase16.XXXXXXXX")"
  cp -p "$after" "$temp";mv -T "$temp" "$SITE"
}
stop_runtime(){
  systemctl stop "${T[@]}"
  systemctl stop mail-commercial-pdf-provision-recover.service mail-commercial-pdf-cleanup.service
  systemctl stop "$G" "$O"
  systemctl stop "${S[@]}"
  systemctl stop mail-commercial-pdf-draft.service
}
start_runtime(){
  systemctl start "${S[@]}"
  systemctl start "$O" "$G"
  health
  systemctl start "${T[@]}"
}
remove_exact(){ if ! absent "$1";then test -f "$1" && test ! -L "$1";cmp "$1" "$2";rm -- "$1";fi; }
rollback(){
  # Refuse to change an active job or a changed configuration. Preserve
  # all SQLite data, keys, reviewed manifests, stages and root backup.
  idle
  if ! cmp -s "$SITE" "$CFG/baseline.caddy";then
    edge_replace "$CFG/approval.caddy" "$CFG/baseline.caddy"
  fi
  edge_reload
  stop_runtime
  if [ "$(systemctl show "$A" -p LoadState --value)" != not-found ];then systemctl stop "$A";fi
  idle
  remove_exact "$DROP" "$CFG/owner-approval.conf"
  remove_exact "$SYS/$AS" "$CFG/$AS"
  remove_exact "$SYS/$A" "$CFG/$A"
  if [ -d "$OLD" ];then
    test ! -L "$OLD"
    if [ -d "$REL" ];then
      absent "$ROOT/phase16-rollback-preserved"
      mv -T "$REL" "$ROOT/phase16-rollback-preserved"
    fi
    mv -T "$OLD" "$REL"
  fi
  systemctl daemon-reload
  start_runtime
  echo ROLLED_BACK > "$C/activation-state"
  echo OWNER_PHASE15_RESTORED_DATA_PRESERVED
}
if [ "$MODE" = --rollback-approval ];then
  test -f "$C/activation-state"
  rollback
  exit
fi
for p in "$OLD" "$NEW" "$DROP" "$SYS/$A" "$SYS/$AS" "$C/activation-state" "$SYS/mail-owner-dispatch.socket" "$SYS/mail-owner-dispatch@.service";do absent "$p";done
cmp "$SITE" "$CFG/baseline.caddy"
for p in src ops;do diff -qr "$BASE/release/$p" "$REL/$p";done
test "$(readlink "$REL/node_modules")" = /opt/mail-manager-oauth/current/node_modules
test "$(systemctl show "$G" -p WorkingDirectory --value)" = "$REL"
test "$(systemctl show "$O" -p WorkingDirectory --value)" = "$REL"
health;idle
timeout 20 docker exec "$CADDY" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$C/edge-before.json"
timeout 10 docker exec "$CADDY" wget -qO- http://127.0.0.1:2019/config/ > "$C/edge-live.json"
python3 -I -B - "$C/edge-before.json" "$C/edge-live.json" <<'PY'
import json,sys
assert json.load(open(sys.argv[1]))==json.load(open(sys.argv[2]))
PY
printf 'Activate owner approval only, commit %s. SMTP stays disabled.\nType ACTIVATE OWNER APPROVAL: ' "$REF"
read -r confirm </dev/tty
test "$confirm" = 'ACTIVATE OWNER APPROVAL'
mkdir -m 0755 "$NEW"
cp -a "$C/release/src" "$C/release/ops" "$C/release/package.json" "$C/release/package-lock.json" "$NEW/"
find "$NEW" -type d -exec chmod 0755 {} +
find "$NEW" -type f -exec chmod 0644 {} +
ln -s /opt/mail-manager-oauth/current/node_modules "$NEW/node_modules"
echo STARTED > "$C/activation-state"
failure(){
  local rc=$?
  trap - EXIT INT TERM
  if [ "$rc" != 0 ];then
    set +e
    (set -Eeuo pipefail
      if absent "$OLD" && absent "$DROP" && absent "$SYS/$A" && absent "$SYS/$AS";then
        # The old runtime was never replaced. Recover availability without
        # discarding a review that may have arrived just before shutdown.
        cmp "$SITE" "$CFG/baseline.caddy"
        start_runtime
        echo ROLLED_BACK > "$C/activation-state"
        echo OWNER_PHASE15_RESTORED_DATA_PRESERVED
      else
        rollback
      fi
    )
    local restored=$?
    if [ "$restored" != 0 ];then echo OWNER_PHASE16_ROLLBACK_REQUIRES_OPERATOR >&2;fi
  fi
  exit "$rc"
}
trap failure EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
idle
stop_runtime
idle
mv -T "$REL" "$OLD"
mv -T "$NEW" "$REL"
install -m 0644 "$CFG/$A" "$SYS/$A"
install -m 0644 "$CFG/$AS" "$SYS/$AS"
install -m 0644 "$CFG/owner-approval.conf" "$DROP"
systemctl daemon-reload
systemd-analyze verify "$G" "$O" "$A"
systemctl start "$A"
start_runtime
test "$(stat -c '%F:%U:%G:%a' /run/mail-owner-attachment-approval.sock)" = socket:root:mail-manager-owner:660
absent /run/mail-owner-dispatch.sock
edge_replace "$CFG/baseline.caddy" "$CFG/approval.caddy"
timeout 20 docker exec "$CADDY" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$C/edge-after.json"
python3 -I -B "$REL/ops/owner_edge_restricted.py" compare "$C/edge-before.json" "$C/edge-after.json"
edge_reload
health
echo APPROVAL_ACTIVE > "$C/activation-state"
trap - EXIT INT TERM
echo OWNER_PHASE16_APPROVAL_ACTIVE
echo DISPATCH_DISABLED
echo NO_EMAIL_SENT
