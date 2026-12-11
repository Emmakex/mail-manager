#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Exact post-pilot commercial overlay; no SMTP invocation by this operator.
set -Eeuo pipefail
umask 077
export LC_ALL=C SYSTEMD_PAGER=cat
R=/opt/mail-manager-pdf-storage/current
C=/opt/mail-manager-owner-dispatch-candidate
CFG=$C/config
D=/opt/mail-manager-commercial-dispatch-release
SYS=/etc/systemd/system
O=mail-owner-web.service
G=mail-manager-oauth-gateway.service
S=mail-owner-dispatch.socket
U=mail-owner-dispatch@.service
DROP=$SYS/$O.d/99-owner-phase17-commercial-dispatch.conf
KEY=/var/lib/mail-manager-pdf-provisioner/commercial-dispatch.key
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
CADDY=kairoseth-edge-caddy
FILES=("ops/owner-reviewed-dispatch-worker.ts" "ops/owner-reviewed-dispatch-broker.py" "src/owner-reviewed-dispatch.ts" "src/owner-dispatch-profile.ts")
OLD=("04418a6c1a4353023c970b1d8cef75cb8eaefc52" "7989536121c9e07a2498ac3f12889fe4b51f2d61" "fad0aeed0a43804bb78dfac2fc6d35e4788879ba" "ABSENT")
NEW=("2df9bd36a52ebb281cf9eaa5bbd091cb26d5805a" "4f311653fbff9a728c0991ad98b99521603c262f" "8d22fea2cc8679e822f05279bd7843c4461ea0a1" "0ab88924d1e8d6690fc7d14c49b6f44c0a508a01")
test "$(id -u)" = 0
test "$(hostname -s)" = kairoseth-devops-01
test "$(stat -c '%U:%G:%a' "$C")" = root:root:700
test "$(cat "$C/self-mailbox-pilot/activation-state")" = PILOT_CLOSED
test "$(cat "$C/activation-state")" = APPROVAL_ACTIVE
absent(){ test ! -e "$1" && test ! -L "$1"; }
hash(){ git hash-object "$1"; }
exec 9>/run/lock/mail-commercial-pdf-pilot.lock
flock -n 9
idle(){
  for p in /run/mail-pdf-storage/{worker.sock,jobs/active.json,worker-gate.json,draft-binding.json};do absent "$p" || return 1;done
  test -z "$(systemctl list-units --state=active,activating,deactivating --plain --no-legend --no-pager 'mail-owner-dispatch@*.service' 'mail-owner-attachment-approval@*.service' 'mail-commercial-pdf-intake@*.service' 'mail-commercial-pdf-storage@*.service' 'mail-commercial-pdf-provision@*.service')" || return 1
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
        assert not db.execute(q,args).fetchone(),"Active review: reconcile before changing runtime"
PY
}
health(){
  local i
  for i in {1..15};do
    if systemctl is-active --quiet "$O" && systemctl is-active --quiet "$G" &&
       curl --disable --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' -H 'X-Mail-Owner-Client-IP: 192.0.2.1' 'http://127.0.0.1:18084/owner/review?draftId=12345678-1234-4234-8234-123456789abc' >/dev/null 2>&1 &&
       test -S /run/mail-pdf-storage/owner/intake.sock;then return 0;fi
    sleep 1
  done
  return 1
}
edge_reload(){
  timeout 40 docker exec "$CADDY" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
  timeout 40 docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
}
edge_replace(){
  local from="$1" to="$2" temp
  test -f "$SITE" && test ! -L "$SITE"
  cmp "$SITE" "$from"
  temp="$(mktemp "$(dirname "$SITE")/.commercial-dispatch.XXXXXXXX")"
  cp -p "$to" "$temp";mv -T "$temp" "$SITE"
}
old_runtime(){
  for i in "${!FILES[@]}";do
    if [ "${OLD[$i]}" = ABSENT ];then absent "$R/${FILES[$i]}" || return 1
    else test "$(hash "$R/${FILES[$i]}")" = "${OLD[$i]}" || return 1;fi
  done
}
candidate_runtime(){
  for i in "${!FILES[@]}";do
    test "$(hash "$R/${FILES[$i]}")" = "${NEW[$i]}" || return 1
  done
}
disabled(){
  for p in "$DROP" "$SYS/$S" "$SYS/$U" /run/mail-owner-dispatch.sock;do absent "$p" || return 1;done
  if systemctl is-active --quiet "$S";then return 1;fi
  if systemctl show "$O" -p Environment --value | grep -Eq 'MAIL_OWNER_DISPATCH_(ENABLED|RECOVERY)=1';then return 1;fi
  cmp "$SITE" "$CFG/approval.caddy"
}
case "${1:-}" in
--stage)
  test "$#" = 2
  SRC="$(realpath "$2")"
  test "$(git -C "$SRC" rev-parse HEAD)" = ef097f6c83225c4394c214c61e9c35371627a2de
  absent "$D";absent "$KEY"
  old_runtime;disabled;idle;health
  # Only stage exact source blobs and public templates; no runtime changes.
  for i in "${!FILES[@]}";do test "$(hash "$SRC/${FILES[$i]}")" = "${NEW[$i]}";done
  test "$(hash "$SRC/ops/$S.example")" = 2321d695b43e051d8e00231baa7317b768c8eb77
  test "$(hash "$SRC/ops/$U.example")" = 5106ab848344b6469e64c7e305841d3328b97caf
  mkdir -m 0700 "$D"
  for i in "${!FILES[@]}";do
    f="${FILES[$i]}"
    install -D -m 0644 "$SRC/$f" "$D/candidate/$f"
    test "$(hash "$D/candidate/$f")" = "${NEW[$i]}"
    if [ "${OLD[$i]}" != ABSENT ];then
      install -D -m 0600 "$R/$f" "$D/original/$f"
      test "$(hash "$D/original/$f")" = "${OLD[$i]}"
    fi
  done
  install -m 0700 "$0" "$D/operator.sh"
  install -m 0600 "$SRC/ops/$S.example" "$D/socket.example"
  install -m 0600 "$SRC/ops/$U.example" "$D/service.example"
  printf '%s\n' STAGED > "$D/state"
  echo COMMERCIAL_OVERLAY_STAGED_DISABLED
  ;;
--activate)
  test "$#" = 2
  BRANDS="$2"
  test "$(readlink -f "$0")" = "$D/operator.sh"
  test "$(stat -c '%U:%G:%a' "$D")" = root:root:700
  test "$(cat "$D/state")" = STAGED
  old_runtime;disabled;idle;health
  absent "$KEY"
  # Validate actual mailbox configuration and password availability without network.
  cd "$R"
  systemd-run --quiet --wait --pipe --collect \
    --unit="mail-commercial-config-check-$(date +%s)" \
    --property=User=mail-manager --property=Group=mail-manager \
    --property="WorkingDirectory=$R" \
    --property=PrivateNetwork=yes --property=RestrictAddressFamilies=AF_UNIX \
    --property=ProtectSystem=strict --property=NoNewPrivileges=yes \
    --property=EnvironmentFile=/etc/mail-manager/staging.env \
    /usr/bin/node --input-type=module -e '
import {loadConfig,selectMailbox,dedicatedGroups} from "./src/config.ts";
const brands=process.argv[1].split(",");
if(!brands.length||brands.length>3||new Set(brands).size!==brands.length||brands.some(b=>!dedicatedGroups.includes(b)))throw Error("Invalid brand profile");
const c=loadConfig("/etc/mail-manager/mailboxes.json");
for(const b of brands){selectMailbox(c,b);console.log("CONFIGURED_BRAND",b);}
' "$BRANDS"
  printf 'Enable individually owner-reviewed first contacts for %s. No email will be sent now. Type ENABLE REVIEWED COMMERCIAL SEND: ' "$BRANDS"
  read -r answer </dev/tty
  test "$answer" = 'ENABLE REVIEWED COMMERCIAL SEND'
  # Recheck source and state before any write.
  old_runtime;disabled;idle
  for i in "${!FILES[@]}";do test "$(hash "$D/candidate/${FILES[$i]}")" = "${NEW[$i]}";done
  test "$(hash "$D/socket.example")" = 2321d695b43e051d8e00231baa7317b768c8eb77
  test "$(hash "$D/service.example")" = 5106ab848344b6469e64c7e305841d3328b97caf
  cp "$D/socket.example" "$D/$S"
  sed -e 's/^Environment=MAIL_OWNER_DISPATCH_ENABLED=0$/Environment=MAIL_OWNER_DISPATCH_ENABLED=1/' \
      -e 's@^LoadCredential=dispatch.key:.*$@LoadCredential=dispatch.key:/var/lib/mail-manager-pdf-provisioner/commercial-dispatch.key@' "$D/service.example" > "$D/$U"
  printf '\nEnvironment=MAIL_OWNER_DISPATCH_PROFILE=commercial-reviewed\nEnvironment=MAIL_OWNER_DISPATCH_COMMERCIAL_BRANDS=%s\n' "$BRANDS" >> "$D/$U"
  cat > "$D/owner.conf" <<UNIT
[Unit]
Requires=$S
After=$S
[Service]
Environment=MAIL_OWNER_DISPATCH_ENABLED=1
Environment=MAIL_OWNER_DISPATCH_RECOVERY=0
LoadCredential=dispatch.key:$KEY
UNIT
  # Disable first, preserve all ledger records. Never interrupt an in-flight SMTP job.
  printf '%s\n' ACTIVATING > "$D/state"
  failed(){
    local rc=$?
    trap - EXIT
    if [ "$rc" != 0 ];then
      printf '%s\n' ACTIVATION_RECONCILE_REQUIRED > "$D/state"
      echo ACTIVATION_NOT_CONFIRMED_DO_NOT_RETRY >&2
      echo "Use reviewed --disable procedure after checking active jobs." >&2
    fi
    exit "$rc"
  }
  trap failed EXIT
  systemctl stop "$O"
  idle
  for i in "${!FILES[@]}";do
    f="${FILES[$i]}"
    install -o root -g root -m 0644 "$D/candidate/$f" "$R/$f"
    test "$(hash "$R/$f")" = "${NEW[$i]}"
    case "$f" in *.ts) /usr/bin/node --check "$R/$f";; *.py) /usr/bin/python3 -I -B -c 'import ast,sys;ast.parse(open(sys.argv[1]).read())' "$R/$f";; esac
  done
  python3 -I -B - "$KEY" <<'PY'
import os,sys
fd=os.open(sys.argv[1],os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
try:
    assert os.write(fd,os.urandom(32))==32
    os.fsync(fd)
finally:os.close(fd)
PY
  install -m 0644 "$D/$S" "$SYS/$S"
  install -m 0644 "$D/$U" "$SYS/$U"
  install -m 0644 "$D/owner.conf" "$DROP"
  systemctl daemon-reload
  systemd-analyze verify "$S" "$O"
  systemctl start "$S" "$O"
  health
  test "$(stat -c '%F:%U:%G:%a' /run/mail-owner-dispatch.sock)" = socket:root:mail-manager-owner:660
  # Compare exact restricted mail-host routes before making the browser reachable.
  timeout 20 docker exec "$CADDY" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$D/before.json"
  timeout 10 docker exec "$CADDY" wget -qO- http://127.0.0.1:2019/config/ > "$D/live.json"
  python3 -I -B - "$D/before.json" "$D/live.json" <<'PY'
import json,sys
assert json.load(open(sys.argv[1]))==json.load(open(sys.argv[2]))
PY
  edge_replace "$CFG/approval.caddy" "$CFG/dispatch.caddy"
  timeout 20 docker exec "$CADDY" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$D/after.json"
  python3 -I -B "$R/ops/owner_edge_restricted.py" compare "$D/before.json" "$D/after.json"
  edge_reload
  health
  printf '%s\n' ACTIVE > "$D/state"
  trap - EXIT
  echo OWNER_REVIEWED_COMMERCIAL_DISPATCH_ACTIVE
  ;;
--disable)
  test "$#" = 1
  test "$(readlink -f "$0")" = "$D/operator.sh"
  test "$(stat -c '%U:%G:%a' "$D")" = root:root:700
  case "$(cat "$D/state")" in ACTIVE|ACTIVATING|ACTIVATION_RECONCILE_REQUIRED) ;; *) exit 1;; esac
  # Remove ingress before stopping service. Never reset data or reuse a reservation.
  idle
  if ! cmp -s "$SITE" "$CFG/approval.caddy";then
    edge_replace "$CFG/dispatch.caddy" "$CFG/approval.caddy"
  fi
  edge_reload
  systemctl stop "$O"
  idle
  if systemctl is-active --quiet "$S";then systemctl stop "$S";fi
  for pair in "$DROP:$D/owner.conf" "$SYS/$S:$D/$S" "$SYS/$U:$D/$U";do
    dest="${pair%%:*}";src="${pair#*:}"
    if ! absent "$dest";then test -f "$dest" && test ! -L "$dest";cmp "$dest" "$src";rm -- "$dest";fi
  done
  for i in "${!FILES[@]}";do
    f="${FILES[$i]}"
    if [ "${OLD[$i]}" = ABSENT ];then
      if ! absent "$R/$f";then test "$(hash "$R/$f")" = "${NEW[$i]}";rm -- "$R/$f";fi
    else
      current="$(hash "$R/$f")"
      test "$current" = "${OLD[$i]}" || test "$current" = "${NEW[$i]}"
      test "$(hash "$D/original/$f")" = "${OLD[$i]}"
      install -o root -g root -m 0644 "$D/original/$f" "$R/$f"
    fi
  done
  # Retain the distinct key and all audit data in the protected locations.
  systemctl daemon-reload
  systemctl start "$O"
  health;disabled;old_runtime
  printf '%s\n' DISABLED > "$D/state"
  echo COMMERCIAL_DISPATCH_DISABLED_DATA_PRESERVED
  ;;
*) exit 2;;
esac
echo NO_EMAIL_SENT_BY_OPERATOR
