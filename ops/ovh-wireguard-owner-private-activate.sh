#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Install reviewed permanent private ingress. No mail/approval/ledger mutation.
set -Eeuo pipefail
umask 077
export LC_ALL=C
ROOT="$(cd "$(dirname "$0")" && pwd)"
R=/opt/mail-manager-wireguard-release
P=/run/mail-wireguard-https-pilot
OLD=/run/mail-wireguard-owner-pilot
C=/opt/mail-manager-commercial-dispatch-release
CFG=/opt/mail-manager-owner-dispatch-candidate/config
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
PRIVATE=/srv/kairoseth/edge/sites/zz-mail-wireguard-owner.caddy
UNIT=mail-wg-owner-private.service
UNITFILE=/etc/systemd/system/$UNIT
EDGE=kairoseth-edge-caddy
test "$(id -u)" = 0
test "$(hostname -s)" = kairoseth-devops-01
exec 8>/run/lock/mail-commercial-pdf-pilot.lock
flock -n 8
test "$(stat -c '%U:%G:%a' "$R")" = root:root:700
(cd "$R"; sha256sum --check --status manifest.sha256)
absent(){ test ! -e "$1" && test ! -L "$1"; }
atomic(){
  local src="$1" dst="$2" mode="$3" temp
  temp="$(mktemp "$(dirname "$dst")/.mail-wg-migration.XXXXXXXX")"
  install -o root -g root -m "$mode" "$src" "$temp"
  mv -T "$temp" "$dst"
}
state(){
  local tmp
  tmp="$(mktemp "$R/.access-state.XXXXXXXX")"
  printf '%s\n' "$1" > "$tmp"
  mv -T "$tmp" "$R/access-state"
}
idle(){
  for p in /run/mail-pdf-storage/{worker.sock,jobs/active.json,worker-gate.json,draft-binding.json}; do absent "$p" || return 1; done
  test -z "$(systemctl list-units --state=active,activating,deactivating --plain --no-legend --no-pager 'mail-owner-dispatch@*.service' 'mail-owner-attachment-approval@*.service' 'mail-commercial-pdf-intake@*.service' 'mail-commercial-pdf-storage@*.service' 'mail-commercial-pdf-provision@*.service')"
  python3 -I -B - <<'PY'
import sqlite3,time
now=int(time.time()*1000)
checks=[
("/var/lib/mail-manager-pdf-provisioner/provision.sqlite","SELECT 1 FROM pdf_provision_journal WHERE state<>'closed'",()),
("/var/lib/mail-manager-owner/review.sqlite","SELECT 1 FROM commercial_pdf_reusable_capture WHERE finished=0 AND expires_at>?",(now,)),
("/var/lib/mail-manager-owner/review.sqlite","SELECT 1 FROM owner_attachment_approvals WHERE state='pending' AND expires_at>?",(now,)),
("/var/lib/mail-manager-owner/review.sqlite","SELECT 1 FROM owner_review_plans WHERE state='pending' AND expires_at>?",(now,))]
for p,q,args in checks:
    with sqlite3.connect("file:"+p+"?mode=ro",uri=True,timeout=1) as db:
        db.execute("PRAGMA query_only=ON")
        assert not db.execute(q,args).fetchone(),"ACTIVE_REVIEW_RECONCILE_FIRST"
print("COMMERCIAL_IDLE_OK")
PY
}
edge_reload(){
  timeout 40 docker exec "$EDGE" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1
  timeout 40 docker exec "$EDGE" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1
}
verify_closed(){
  if systemctl is-active --quiet "$UNIT"; then return 1; fi
  if ip link show wg-mail-owner >/dev/null 2>&1; then return 1; fi
  if nft list table inet mail_wg_owner_private >/dev/null 2>&1; then return 1; fi
  absent "$PRIVATE"
  test -z "$(iptables-save | grep mail-wg-owner-private || true)"
  test -z "$(ss -H -lun 'sport = :51820')"
}
verify_runtime(){
  local w
  w="$(mktemp -d)"
  if ! timeout 20 docker exec "$EDGE" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$w/disk" 2> "$w/err" ||
     ! timeout 10 docker exec "$EDGE" wget -qO- http://127.0.0.1:2019/config/ > "$w/live" ||
     ! python3 -I -B -c 'import json,sys;assert json.load(open(sys.argv[1]))==json.load(open(sys.argv[2]))' "$w/disk" "$w/live"; then
    rm -rf -- "$w"; return 1
  fi
  rm -rf -- "$w"
  echo CADDY_RUNTIME_MATCHES_DISK
}
case "${1:-}" in
--activate)
  test "$(cat "$R/access-state")" = STAGED
  test "$(cat "$C/state")" = ACTIVE
  test -f "$P/closed" && test -f "$OLD/closed"
  cmp -s "$SITE" "$R/original.dispatch.caddy"
  cmp -s "$CFG/dispatch.caddy" "$R/original.dispatch.caddy"
  cmp -s "$CFG/approval.caddy" "$R/original.approval.caddy"
  cmp -s "$C/operator.sh" "$R/original.operator.sh"
  test "$(git hash-object "$C/operator.sh")" = ab9420140b5d6d829925c570c08c510db3757010
  absent "$UNITFILE"
  test "$(systemctl show "$UNIT" -p LoadState --value)" = not-found
  verify_closed
  idle
  timeout 10 docker exec "$EDGE" wget -qO- http://127.0.0.1:2019/config/ |
    python3 -I -B -c 'import json,sys;assert json.load(sys.stdin)==json.load(open(sys.argv[1]))' "$P/baseline.json"
  verify_runtime
  for u in mail-owner-web.service mail-owner-draft.socket mail-owner-caddy-bridge.socket mail-owner-dispatch.socket mail-manager-oauth-gateway.service; do
    systemctl is-active --quiet "$u"
  done
  bash -n "$ROOT/ovh-wireguard-owner-private-service.sh"
  absent "$R/service.sh"; absent "$R/wan"; absent "$R/service.sha256"
  printf 'Activate private-only Mail Manager access? Type ACTIVATE PRIVATE MAIL ACCESS: '
  read -r answer </dev/tty
  test "$answer" = 'ACTIVATE PRIVATE MAIL ACCESS'
  idle
  # Persist the access state before mutations. Failed activation never silently
  # reopens the old public-IP owner routes.
  state BLOCKED
  failed(){
    local rc=$?
    trap - EXIT
    if test "$rc" != 0; then
      state BLOCKED || true
      systemctl disable --now "$UNIT" >/dev/null 2>&1 || true
      echo PRIVATE_ACTIVATION_NOT_CONFIRMED_ACCESS_BLOCKED >&2
      echo DO_NOT_RETRY_USE_REVIEWED_ROLLBACK >&2
    fi
    exit "$rc"
  }
  trap failed EXIT
  install -m 0700 "$ROOT/ovh-wireguard-owner-private-service.sh" "$R/service.sh"
  install -m 0600 "$OLD/wan" "$R/wan"
  (cd "$R"; sha256sum service.sh wan > service.sha256)
  cat > "$R/unit.candidate" <<'UNIT'
[Unit]
Description=Mail Manager WireGuard private owner ingress
Wants=network-online.target
After=network-online.target docker.service ufw.service mail-owner-web.service mail-owner-dispatch.socket
BindsTo=docker.service mail-owner-web.service mail-owner-dispatch.socket
ConditionPathExists=/opt/mail-manager-wireguard-release/access-state

[Service]
Type=notify
NotifyAccess=all
ExecStart=/bin/bash /opt/mail-manager-wireguard-release/service.sh --run
ExecStopPost=/bin/bash /opt/mail-manager-wireguard-release/service.sh --cleanup
RuntimeDirectory=mail-wg-owner-private
RuntimeDirectoryMode=0700
RuntimeDirectoryPreserve=yes
TimeoutStartSec=120
TimeoutStopSec=120
Restart=no

[Install]
WantedBy=multi-user.target
UNIT
  atomic "$R/unit.candidate" "$UNITFILE" 0644
  systemd-analyze verify "$UNITFILE"
  systemctl daemon-reload
  # Close public owner namespace first. Keep exact closed public profiles for
  # the existing commercial disable operator's byte-for-byte checks.
  atomic "$R/public.closed.caddy" "$SITE" 0644
  edge_reload
  verify_runtime
  atomic "$R/public.closed.caddy" "$CFG/dispatch.caddy" 0600
  atomic "$R/public.closed.caddy" "$CFG/approval.caddy" 0600
  atomic "$R/operator.private.sh" "$C/operator.sh" 0700
  idle
  state ACTIVE
  systemctl start "$UNIT"
  systemctl is-active --quiet "$UNIT"
  test -f /run/mail-wg-owner-private/ready
  verify_runtime
  # Boot enable only after service reports ready.
  systemctl enable "$UNIT"
  systemctl is-enabled --quiet "$UNIT"
  trap - EXIT
  echo PRIVATE_OWNER_ACCESS_ACTIVE
  echo PUBLIC_OWNER_NAMESPACE_CLOSED
  echo PRIVATE_ACCESS_BOOT_ENABLED
  echo NO_EMAIL_SENT
  ;;
--rollback)
  test "$(cat "$C/state")" = ACTIVE
  case "$(cat "$R/access-state")" in ACTIVE|BLOCKED) ;; *) exit 1;; esac
  # Only known exact profiles may be replaced; no overwrite of unrelated edits.
  for pair in "$SITE:original.dispatch.caddy" "$CFG/dispatch.caddy:original.dispatch.caddy" "$CFG/approval.caddy:original.approval.caddy"; do
    dst="${pair%%:*}"; orig="${pair#*:}"
    test -f "$dst" && test ! -L "$dst"
    if ! cmp -s "$dst" "$R/$orig"; then cmp -s "$dst" "$R/public.closed.caddy"; fi
  done
  if ! cmp -s "$C/operator.sh" "$R/original.operator.sh"; then cmp -s "$C/operator.sh" "$R/operator.private.sh"; fi
  idle
  printf 'Restore former restricted public IP profile? Type RESTORE PREVIOUS RESTRICTED PROFILE: '
  read -r answer </dev/tty
  test "$answer" = 'RESTORE PREVIOUS RESTRICTED PROFILE'
  state BLOCKED
  if ! absent "$UNITFILE"; then
    cmp -s "$UNITFILE" "$R/unit.candidate"
    systemctl disable --now "$UNIT"
  fi
  verify_closed
  idle
  atomic "$R/original.approval.caddy" "$CFG/approval.caddy" 0600
  atomic "$R/original.dispatch.caddy" "$CFG/dispatch.caddy" 0600
  atomic "$R/original.operator.sh" "$C/operator.sh" 0700
  atomic "$R/original.dispatch.caddy" "$SITE" 0644
  edge_reload
  verify_runtime
  if ! absent "$UNITFILE"; then rm -- "$UNITFILE"; systemctl daemon-reload; fi
  state ROLLED_BACK
  echo PREVIOUS_RESTRICTED_PROFILE_RESTORED
  echo NO_EMAIL_SENT
  ;;
*) exit 2;;
esac
