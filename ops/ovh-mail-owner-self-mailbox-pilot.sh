#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Exact self-mailbox pilot on the already activated phase16 approval release.
# No SMTP operation is executed by this installer. Only the owner browser
# may authorize the single pinned draft. Preserve every ledger record.
set -Eeuo pipefail
umask 077
export LC_ALL=C SYSTEMD_PAGER=cat
C=/opt/mail-manager-owner-dispatch-candidate
R=/opt/mail-manager-pdf-storage/current
P=$C/self-mailbox-pilot
KEY=/var/lib/mail-manager-pdf-provisioner/dispatch.key
CFG=$C/config
SYS=/etc/systemd/system
O=mail-owner-web.service
G=mail-manager-oauth-gateway.service
A=mail-owner-attachment-approval.socket
S=mail-owner-dispatch.socket
U=mail-owner-dispatch@.service
DROP=$SYS/$O.d/99-owner-phase16-dispatch-pilot.conf
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
CADDY=kairoseth-edge-caddy
BASE=ce72dc89eb32dc617dd420b917f3d262c79812a2
test "$#" = 1
MODE="$1"
[[ "$MODE" = --activate || "$MODE" = --close ]]
test "$(id -u)" = 0
test "$(hostname -s)" = kairoseth-devops-01
test "$(stat -c '%U:%G:%a' "$C")" = root:root:700
test "$(cat "$C/commit")" = "$BASE"
test "$(cat "$C/activation-state")" = APPROVAL_ACTIVE
absent(){ test ! -e "$1" && test ! -L "$1"; }
exec 9>/run/lock/mail-commercial-pdf-pilot.lock
flock -n 9
idle(){
  for p in /run/mail-pdf-storage/worker.sock /run/mail-pdf-storage/jobs/active.json /run/mail-pdf-storage/draft-binding.json;do absent "$p" || return 1;done
  test -z "$(systemctl list-units --state=active,activating,deactivating --plain --no-legend --no-pager 'mail-owner-dispatch@*.service' 'mail-owner-attachment-approval@*.service' 'mail-commercial-pdf-storage@*.service' 'mail-commercial-pdf-provision@*.service' | awk 'NF{print $1}')"
  python3 -I -B - <<'PY'
import sqlite3,time
with sqlite3.connect("file:/var/lib/mail-manager-owner/review.sqlite?mode=ro",uri=True,timeout=1) as db:
    db.execute("PRAGMA query_only=ON")
    assert not db.execute("SELECT 1 FROM commercial_pdf_reusable_capture WHERE finished=0 AND expires_at>?",(int(time.time()*1000),)).fetchone(),"Active PDF capture"
    assert not db.execute("SELECT 1 FROM owner_attachment_approvals WHERE state='pending' AND expires_at>?",(int(time.time()*1000),)).fetchone(),"Active PDF approval"
    assert not db.execute("SELECT 1 FROM owner_review_plans WHERE state='pending' AND expires_at>?",(int(time.time()*1000),)).fetchone(),"Active text approval"
PY
}
health(){
  for i in {1..20};do
    if systemctl is-active --quiet "$O" && systemctl is-active --quiet "$G" &&
       curl --disable --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' -H 'X-Mail-Owner-Client-IP: 192.0.2.1' 'http://127.0.0.1:18084/owner/review?draftId=12345678-1234-4234-8234-123456789abc' >/dev/null 2>&1;then return 0;fi
    sleep 1
  done
  return 1
}
edge_reload(){
  timeout 40 docker exec "$CADDY" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
  timeout 40 docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
}
edge_replace(){
  local from="$1" to="$2" tmp
  test -f "$SITE" && test ! -L "$SITE"
  cmp "$SITE" "$from"
  tmp="$(mktemp "$(dirname "$SITE")/.owner-self-pilot.XXXXXXXX")"
  cp -p "$to" "$tmp";mv -T "$tmp" "$SITE"
}
remove_exact(){ if ! absent "$1";then test -f "$1" && test ! -L "$1";cmp "$1" "$2";rm -- "$1";fi; }
close_pilot(){
  test "$(stat -c '%U:%G:%a' "$P")" = root:root:700
  # Never interrupt an in-flight SMTP submission or discard any receipt.
  test -z "$(systemctl list-units --state=active,activating,deactivating --plain --no-legend --no-pager 'mail-owner-dispatch@*.service' | awk 'NF{print $1}')"
  if ! cmp -s "$SITE" "$CFG/approval.caddy";then
    edge_replace "$CFG/dispatch.caddy" "$CFG/approval.caddy"
  fi
  edge_reload
  systemctl stop "$O"
  if [ "$(systemctl show "$S" -p LoadState --value)" != not-found ];then systemctl stop "$S";fi
  remove_exact "$DROP" "$P/owner.conf"
  remove_exact "$SYS/$S" "$P/$S"
  remove_exact "$SYS/$U" "$P/$U"
  systemctl daemon-reload
  systemctl start "$O"
  health
  absent /run/mail-owner-dispatch.sock
  echo PILOT_CLOSED > "$P/activation-state"
  echo OWNER_DISPATCH_DISABLED_DATA_PRESERVED
}
if [ "$MODE" = --close ];then
  test "$(cat "$P/activation-state")" = PILOT_ACTIVE
  idle
  close_pilot
  exit
fi
for p in "$P" "$KEY" "$DROP" "$SYS/$S" "$SYS/$U" /run/mail-owner-dispatch.sock;do absent "$p";done
for u in "$G" "$O" "$A";do systemctl is-active --quiet "$u";done
test "$(systemctl show "$O" -p WorkingDirectory --value)" = "$R"
cmp "$SITE" "$CFG/approval.caddy"
for p in ops/owner-reviewed-dispatch-worker.ts ops/owner-reviewed-dispatch-broker.py ops/owner-approval-broker.py src/owner-reviewed-dispatch.ts src/owner-dispatch-plans.ts src/owner-review-worker.ts src/owner-review-http.ts ops/owner_edge_restricted.py;do cmp "$C/release/$p" "$R/$p";done
test "$(stat -c '%U:%G:%a' /var/lib/mail-manager-pdf-provisioner)" = root:root:700
runuser -u mail-manager -- test -x /etc/mail-manager/reviewed
health;idle
printf 'Reserve one internal Kairoseth self-mail draft and enable only its browser dispatch. No email will be sent now.\nType PREPARE ONE INTERNAL MAIL: '
read -r answer </dev/tty
test "$answer" = 'PREPARE ONE INTERNAL MAIL'
mkdir -m 0700 "$P"
install -m 0700 "$0" "$P/operator.sh"
cd "$R"
runuser -u mail-manager -- /usr/bin/node --input-type=module - > "$P/draft.json" <<'JS'
import {loadConfig} from './src/config.ts';
import {Outbox} from './src/outbox.ts';
const address='clientes@kairoseth.com', leadId='LEAD-999999991604';
const cfg=loadConfig('/etc/mail-manager/mailboxes.json');
if(cfg.mailboxes.kairoseth?.address!==address)throw Error('Unexpected self-mailbox');
const box=new Outbox('/var/lib/mail-manager/outbox.sqlite');
try{
  if(box.isSuppressed(address)||box.db.prepare('SELECT 1 FROM drafts WHERE lead_id=? OR recipient_key=?').get(leadId,address))throw Error('Pilot already reserved or blocked; reconcile');
  const r=box.prepare({brand:'kairoseth',leadId,to:address,subject:'Mail Manager - prueba interna 16.4B',body:'Prueba interna autorizada de envio con PDF sintetico. Sin clientes externos ni contenido comercial.',basis:'Owner-authorized internal delivery test; no commercial outreach.',evidenceUrl:'https://kairoseth.com/'},address);
  const draft=box.draft(r.id);
  if(r.status!=='prepared'||draft.from!==address||draft.to!==address||draft.digest!==r.digest)throw Error('Pilot mismatch');
  process.stdout.write(JSON.stringify(r)+'\n');
}finally{box.close();}
JS
python3 -I -B - "$P" <<'PY'
import json,re,sys
from pathlib import Path
p=Path(sys.argv[1]);r=json.loads((p/"draft.json").read_text())
assert r["brand"]=="kairoseth" and r["leadId"]=="LEAD-999999991604" and r["status"]=="prepared"
assert re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}",r["id"]) and re.fullmatch(r"[a-f0-9]{64}",r["digest"])
with (p/"pilot.env").open("x") as f:
    f.write("MAIL_OWNER_DISPATCH_PILOT_ID="+r["id"]+"\nMAIL_OWNER_DISPATCH_PILOT_DIGEST="+r["digest"]+"\n")
print("INTERNAL_DRAFT_RESERVED")
print(json.dumps({"draftId":r["id"],"draftDigest":r["digest"]},separators=(",",":")))
PY
cp "$CFG/$S" "$P/$S"
sed 's/^Environment=MAIL_OWNER_DISPATCH_ENABLED=0$/Environment=MAIL_OWNER_DISPATCH_ENABLED=1/' "$CFG/$U" > "$P/$U"
grep -Fx 'Environment=MAIL_OWNER_DISPATCH_ENABLED=1' "$P/$U"
printf '\nEnvironmentFile=%s/pilot.env\n' "$P" >> "$P/$U"
cat > "$P/owner.conf" <<'UNIT'
[Unit]
Requires=mail-owner-dispatch.socket
After=mail-owner-dispatch.socket
[Service]
Environment=MAIL_OWNER_DISPATCH_ENABLED=1
LoadCredential=dispatch.key:/var/lib/mail-manager-pdf-provisioner/dispatch.key
UNIT
# Generate one distinct credential, no secret output.
python3 -I -B - "$KEY" <<'PY'
import os,sys
fd=os.open(sys.argv[1],os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
try:
    key=os.urandom(32)
    assert os.write(fd,key)==32
    os.fsync(fd)
finally:os.close(fd)
PY
test "$(stat -c '%U:%G:%a:%s' "$KEY")" = root:root:600:32
timeout 20 docker exec "$CADDY" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$P/before.json"
timeout 10 docker exec "$CADDY" wget -qO- http://127.0.0.1:2019/config/ > "$P/live.json"
python3 -I -B - "$P/before.json" "$P/live.json" <<'PY'
import json,sys
assert json.load(open(sys.argv[1]))==json.load(open(sys.argv[2]))
PY
echo PILOT_STARTING > "$P/activation-state"
failure(){
  local rc=$?
  trap - EXIT INT TERM
  if [ "$rc" != 0 ];then
    set +e
    (set -Eeuo pipefail;close_pilot)
    local restored=$?
    if [ "$restored" != 0 ];then echo OWNER_DISPATCH_REQUIRES_OPERATOR >&2;fi
  fi
  exit "$rc"
}
trap failure EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
idle
install -m 0644 "$P/$S" "$SYS/$S"
install -m 0644 "$P/$U" "$SYS/$U"
install -m 0644 "$P/owner.conf" "$DROP"
systemctl daemon-reload
systemd-analyze verify "$S" "$O"
systemctl start "$S"
systemctl restart "$O"
health
test "$(stat -c '%F:%U:%G:%a' /run/mail-owner-dispatch.sock)" = socket:root:mail-manager-owner:660
edge_replace "$CFG/approval.caddy" "$CFG/dispatch.caddy"
timeout 20 docker exec "$CADDY" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$P/after.json"
python3 -I -B "$R/ops/owner_edge_restricted.py" compare "$P/before.json" "$P/after.json"
edge_reload
health
echo PILOT_ACTIVE > "$P/activation-state"
trap - EXIT INT TERM
echo OWNER_SELF_MAILBOX_PILOT_ACTIVE
cat "$P/draft.json"
echo NO_EMAIL_SENT
