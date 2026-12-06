#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Temporary lab derived from candidate unit; no permanent accounts or services.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
REF="$1"
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
BASE=c02576688ecc9fb4a7f0c7624c5a02d32eb87685
SYSTEM=/run/systemd/system
SOCKET=mail-pdf-digest-lab.socket
TEMPLATE=mail-pdf-digest-lab@.service
SOCK=/run/mail-pdf-digest-lab.sock
WORK="$(mktemp -d)"
LAB=""
CREATED=0
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$CREATED" = 1 ];then
    sudo systemctl stop "$SOCKET" 'mail-pdf-digest-lab@*.service' >/dev/null 2>&1 || true
    if systemctl is-active --quiet "$SOCKET" || sudo test -e "$SOCK";then
      echo PDF_LAB_CLEANUP_REQUIRED
      rc=1
    else
      sudo rm -f "$SYSTEM/$SOCKET" "$SYSTEM/$TEMPLATE" || rc=1
      sudo systemctl daemon-reload || rc=1
    fi
  fi
  if [[ "$LAB" =~ ^/run/mail-pdf-lab\.[A-Za-z0-9]+$ ]];then sudo rm -rf -- "$LAB";fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "PDF_SANDBOX_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
sudo -v
services=(mail-owner-web.service mail-owner-approval.socket mail-owner-draft.socket mail-owner-caddy-bridge.socket mail-manager-oauth-gateway.service mail-manager-caddy-bridge.socket mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket)
for s in "${services[@]}";do systemctl is-active --quiet "$s";done
test "$(systemctl show mail-owner-web.service -p Environment --value)" = 'NODE_ENV=production MAIL_OWNER_APPROVAL_ENABLED=1 MAIL_OWNER_EDGE_SOURCE_REQUIRED=1'
test "$(systemctl show "$SOCKET" -p LoadState --value)" = not-found
test "$(systemctl show mail-pdf-digest.socket -p LoadState --value)" = not-found
systemctl list-unit-files --no-legend --no-pager > "$WORK/units"
test -z "$(awk '$1 ~ /^mail-pdf-digest(-lab)?@.*\.service$/ {print $1}' "$WORK/units")"
for p in "$SYSTEM/$SOCKET" "$SYSTEM/$TEMPLATE" "$SOCK" /run/mail-pdf-digest.sock;do sudo test ! -e "$p";sudo test ! -L "$p";done
if getent passwd mail-pdf-digest-lab >/dev/null || getent group mail-pdf-digest-lab >/dev/null;then exit 1;fi
for f in mail-pdf-digest.socket.example mail-pdf-digest@.service.example pdf-digest-broker.py;do git show "$BASE:ops/$f" > "$WORK/$f";done
git show "$REF:ops/pdf-digest-sandbox-probe.py" > "$WORK/probe.py"
LAB="$(sudo mktemp -d /run/mail-pdf-lab.XXXXXXXX)"
sudo chmod 0755 "$LAB"
sudo install -o root -g root -m 0644 "$WORK/pdf-digest-broker.py" "$LAB/pdf-digest-broker.py"
sudo install -o root -g root -m 0644 "$WORK/probe.py" "$LAB/probe.py"
printf '{"host":"files.example.invalid","expiresAt":0}' > "$WORK/permit.json"
sudo install -o root -g root -m 0600 "$WORK/permit.json" "$LAB/permit.json"
sed "s@/run/mail-pdf-digest.sock@$SOCK@" "$WORK/mail-pdf-digest.socket.example" > "$WORK/$SOCKET"
python3 - "$WORK/mail-pdf-digest@.service.example" "$WORK/$TEMPLATE" "$LAB" <<'PY'
import sys
s=open(sys.argv[1]).read()
lab=sys.argv[3]
def replace(old,new):
    global s
    assert s.count(old)==1
    s=s.replace(old,new)
replace("User=mail-pdf-digest\nGroup=mail-pdf-digest","DynamicUser=yes\nUser=mail-pdf-digest-lab")
replace("WorkingDirectory=/opt/mail-pdf-digest/current","WorkingDirectory="+lab)
# ProtectSystem=strict alone did not certify the temporary /run tree on OVH.
# Explicitly mount both paths read-only; do not change credential or IP policy.
replace("ProtectSystem=strict","ProtectSystem=strict\nReadOnlyPaths=/usr "+lab)
replace("LoadCredential=permit.json:/etc/mail-pdf-digest/permit.json","LoadCredential=permit.json:"+lab+"/permit.json")
replace("ExecStart=/usr/bin/python3 -I -B /opt/mail-pdf-digest/current/ops/pdf-digest-broker.py","ExecStart=/usr/bin/python3 -I -B "+lab+"/probe.py")
assert "IPAddressDeny=any\n" in s and "Environment=MAIL_PDF_DIGEST_ENABLED=0\n" in s
with open(sys.argv[2],"x") as f:f.write(s)
PY
CREATED=1
sudo install -o root -g root -m 0644 "$WORK/$SOCKET" "$SYSTEM/$SOCKET"
sudo install -o root -g root -m 0644 "$WORK/$TEMPLATE" "$SYSTEM/$TEMPLATE"
sudo systemctl daemon-reload
sudo systemd-analyze verify "$SYSTEM/$SOCKET" "$SYSTEM/$TEMPLATE"
sudo systemctl start "$SOCKET"
test "$(sudo stat -c '%F:%a:%U:%G' "$SOCK")" = socket:660:root:mail-manager-oauth
sudo -u mail-manager-owner python3 - "$SOCK" <<'PY'
import socket,errno,sys
with socket.socket(socket.AF_UNIX) as s:
    try:s.connect(sys.argv[1])
    except PermissionError as e:assert e.errno==errno.EACCES
    else:raise SystemExit("OWNER_SOCKET_ACCESS_UNEXPECTED")
print("PDF_LAB_OWNER_DAC_DENIED")
PY
SINCE="$(date --iso-8601=seconds)"
if sudo -u mail-manager-oauth python3 - "$SOCK" <<'PY'
import socket,struct,json,sys
raw=b'{"download_url":"https://files.example.invalid/fixture"}'
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(15)
    s.connect(sys.argv[1])
    s.sendall(struct.pack("!I",len(raw))+raw)
    s.shutdown(socket.SHUT_WR)
    data=b""
    while len(data)<4101:
        part=s.recv(4101-len(data))
        if not part:break
        data+=part
    assert len(data)>=5 and struct.unpack("!I",data[:4])[0]==len(data)-4
    assert json.loads(data[4:])=={"ok":False,"error":"PDF digest unavailable"}
print("PDF_LAB_DISABLED_REQUEST_DENIED")
PY
then :
else
  # Only synthetic probe logs; report exact stage before cleanup.
  sudo journalctl -u 'mail-pdf-digest-lab@*.service' --since "$SINCE" --no-pager -o cat -n 40 >&2 || true
  exit 1
fi
sudo journalctl -u 'mail-pdf-digest-lab@*.service' --since "$SINCE" --no-pager -o cat > "$WORK/journal"
grep -Fxq PDF_LAB_READONLY_SYSTEM_OK "$WORK/journal"
grep -Fxq PDF_LAB_READONLY_LAB_RELEASE_OK "$WORK/journal"
grep -Fxq PDF_LAB_MOUNTS_CREDENTIAL_AND_IP_DENIAL_OK "$WORK/journal"
grep -Fxq PDF_LAB_DISABLED_GATE_OK "$WORK/journal"
echo PDF_LAB_READONLY_SYSTEM_OK
echo PDF_LAB_READONLY_LAB_RELEASE_OK
echo PDF_LAB_MOUNTS_CREDENTIAL_AND_IP_DENIAL_OK
echo PDF_LAB_DISABLED_GATE_OK
sudo systemctl stop "$SOCKET" 'mail-pdf-digest-lab@*.service'
sudo test ! -e "$SOCK"
sudo test ! -e /run/mail-pdf-digest.sock
for s in "${services[@]}";do systemctl is-active --quiet "$s";done
echo EXISTING_SERVICES_PRESERVED
echo NO_PDF_DOWNLOADED
echo NO_APPROVAL_CREATED
echo NO_EMAIL_SENT
