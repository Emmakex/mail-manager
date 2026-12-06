#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Offline fixture variant of certified temporary lab; no permanent accounts or services.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 2
REF="$1"
PACKAGE="$2"
test -f "$PACKAGE"
test ! -L "$PACKAGE"
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
BASE=c02576688ecc9fb4a7f0c7624c5a02d32eb87685
SYSTEM=/run/systemd/system
SOCKET=mail-pdf-digest-lab.socket
TEMPLATE=mail-pdf-digest-lab@.service
SOCK=/run/mail-pdf-digest-lab.sock
WORK="$(mktemp -d)"
LAB=""
CREATED=0
LISTENER_PID=""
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
  if [ -n "$LISTENER_PID" ];then kill "$LISTENER_PID" 2>/dev/null || true;wait "$LISTENER_PID" 2>/dev/null || true;fi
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
git show "$REF:ops/pdf-digest-sandbox-fixture-probe.py" > "$WORK/probe.py"
# Prepare exact source files and one integrity-pinned dependency, outside the unit.
# The operator supplies a separately prepared archive; this script never fetches it.
# No install scripts, no network retrieval, no production node_modules.
mkdir -p "$WORK/stage/ops" "$WORK/stage/src" "$WORK/stage/node_modules/zod"
for f in package.json package-lock.json ops/pdf-digest-lab.ts src/chatgpt-pdf-download.ts src/pdf-digest-protocol.ts src/reviewed-send.ts src/outbox.ts;do
  git show "$REF:$f" > "$WORK/stage/$f"
done
# Newer candidates split the collector; preserve old pinned fixture compatibility.
if git cat-file -e "$REF:src/pdf-reply-collector.ts" 2>/dev/null;then
  git show "$REF:src/pdf-reply-collector.ts" > "$WORK/stage/src/pdf-reply-collector.ts"
fi
test "$(/usr/bin/node -p 'Number(process.versions.node.split(".")[0])>=24')" = true
VERSION="$(python3 - "$WORK/stage/package-lock.json" <<'PY'
import json,sys,re
p=json.load(open(sys.argv[1]))["packages"]["node_modules/zod"]
assert re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+",p["version"])
assert p["resolved"]=="https://registry.npmjs.org/zod/-/zod-"+p["version"]+".tgz"
print(p["version"])
PY
)"
test "$(stat -c %s -- "$PACKAGE")" -le 10485760
cp -- "$PACKAGE" "$WORK/zod-$VERSION.tgz"
test "$(stat -c %s -- "$WORK/zod-$VERSION.tgz")" -le 10485760
python3 - "$WORK/stage/package-lock.json" "$WORK/zod-$VERSION.tgz" <<'PY'
import base64,hashlib,json,sys
expected=json.load(open(sys.argv[1]))["packages"]["node_modules/zod"]["integrity"]
actual="sha512-"+base64.b64encode(hashlib.sha512(open(sys.argv[2],"rb").read()).digest()).decode()
assert actual==expected
print("PDF_LAB_DEPENDENCY_INTEGRITY_OK")
PY
python3 - "$WORK/zod-$VERSION.tgz" "$WORK/stage/node_modules/zod" <<'PY'
import sys,tarfile
from pathlib import PurePosixPath
with tarfile.open(sys.argv[1],"r:gz") as archive:
    members=archive.getmembers()
    if len(members)>20000 or sum(m.size for m in members)>100*1024*1024:
        raise SystemExit("PDF_LAB_ARCHIVE_LIMIT")
    for m in members:
        path=PurePosixPath(m.name)
        if path.is_absolute() or not path.parts or path.parts[0]!="package" or ".." in path.parts or not (m.isfile() or m.isdir()):
            raise SystemExit("PDF_LAB_ARCHIVE_MEMBER_REJECTED")
    for m in members:
        parts=PurePosixPath(m.name).parts[1:]
        if not parts:
            if not m.isdir():raise SystemExit("PDF_LAB_ARCHIVE_MEMBER_REJECTED")
            continue
        m.name="/".join(parts)
        archive.extract(m,sys.argv[2],filter="data")
print("PDF_LAB_DEPENDENCY_EXTRACTED")
PY
chmod -R a+rX "$WORK/stage"
LAB="$(sudo mktemp -d /run/mail-pdf-lab.XXXXXXXX)"
sudo chmod 0755 "$LAB"
sudo cp -a "$WORK/stage/." "$LAB/"
sudo chown -R root:root "$LAB"
sudo chmod -R go-w "$LAB"
sudo install -o root -g root -m 0644 "$WORK/pdf-digest-broker.py" "$LAB/pdf-digest-broker.py"
sudo install -o root -g root -m 0644 "$WORK/probe.py" "$LAB/probe.py"
printf '{"host":"files.example.invalid","expiresAt":0}' > "$WORK/permit.json"
sudo install -o root -g root -m 0600 "$WORK/permit.json" "$LAB/permit.json"
sed "s@/run/mail-pdf-digest.sock@$SOCK@" "$WORK/mail-pdf-digest.socket.example" > "$WORK/$SOCKET"
# Local synthetic listener only; no production endpoint is used.
python3 -u - > "$WORK/network.log" <<'PY' &
import select,socket
with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as tcp, socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as udp:
    tcp.bind(("127.0.0.1",0))
    port=tcp.getsockname()[1]
    udp.bind(("127.0.0.1",port))
    tcp.listen(4)
    print(f"PORT={port}",flush=True)
    while True:
        ready,_,_=select.select([tcp,udp],[],[],30)
        if not ready:raise SystemExit("LISTENER_TIMEOUT")
        for sock in ready:
            if sock is tcp:
                conn,_=tcp.accept()
                with conn:print("TCP_ACCEPT",flush=True)
            else:
                data,peer=udp.recvfrom(128)
                if data in (b"pdf-lab-before",b"pdf-lab-after"):
                    print(data.decode("ascii"),flush=True)
                    udp.sendto(data,peer)
                else:print("UNEXPECTED_UDP_PACKET",flush=True)
PY
LISTENER_PID=$!
for i in {1..50};do
  kill -0 "$LISTENER_PID"
  if grep -Eq '^PORT=[0-9]+$' "$WORK/network.log";then break;fi
  sleep 0.1
done
PORT="$(sed -n 's/^PORT=//p' "$WORK/network.log")"
[[ "$PORT" =~ ^[0-9]+$ ]]
test "$PORT" -ge 1024
test "$PORT" -le 65535
network_control(){
  sudo -u mail-manager-oauth python3 - "$PORT" "$1" <<'PY'
import socket,sys
target=("127.0.0.1",int(sys.argv[1]))
marker=("pdf-lab-"+sys.argv[2]).encode("ascii")
with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as s:
    s.settimeout(2)
    s.connect(target)
    assert s.recv(1)==b""
with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as s:
    s.settimeout(2)
    s.connect(target)
    s.send(marker)
    assert s.recv(128)==marker
print("PDF_LAB_HOST_CONTROL_"+sys.argv[2].upper()+"_OK")
PY
}
network_control before
python3 - "$WORK/mail-pdf-digest@.service.example" "$WORK/$TEMPLATE" "$LAB" "$PORT" <<'PY'
import sys
s=open(sys.argv[1]).read()
lab=sys.argv[3]
port=int(sys.argv[4])
assert 1024<=port<=65535
def replace(old,new):
    global s
    assert s.count(old)==1
    s=s.replace(old,new)
replace("User=mail-pdf-digest\nGroup=mail-pdf-digest","DynamicUser=yes\nUser=mail-pdf-digest-lab")
replace("WorkingDirectory=/opt/mail-pdf-digest/current","WorkingDirectory="+lab+"\nReadOnlyPaths="+lab)
assert "ProtectSystem=strict\n" in s and ("ReadOnlyPaths="+lab+"\n") in s
replace("LoadCredential=permit.json:/etc/mail-pdf-digest/permit.json","LoadCredential=permit.json:"+lab+"/permit.json")
replace("ExecStart=/usr/bin/python3 -I -B /opt/mail-pdf-digest/current/ops/pdf-digest-broker.py","ExecStart=/usr/bin/python3 -I -B "+lab+"/probe.py")
assert "IPAddressDeny=any\n" in s and "Environment=MAIL_PDF_DIGEST_ENABLED=0\n" in s
replace("Environment=MAIL_PDF_DIGEST_ENABLED=0","Environment=MAIL_PDF_DIGEST_ENABLED=0\nEnvironment=MAIL_PDF_LAB_TEST_PORT="+str(port))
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
sudo -u mail-manager-oauth python3 - "$SOCK" <<'PY'
import socket,struct,json,sys,hashlib
raw=b'{"download_url":"https://files.example.invalid/fixture?sig=synthetic","mime_type":"application/pdf"}'
pdf=b"%PDF-1.7\nsynthetic transport fixture\n%%EOF\n"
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
    assert json.loads(data[4:])=={"ok":True,"result":{"size":len(pdf),"sha256":hashlib.sha256(pdf).hexdigest(),"mime":"application/pdf","bytesRetrieved":True,"attachmentStored":False,"approvalCreated":False,"sent":False}}
print("PDF_LAB_OFFLINE_DIGEST_MATCH")
print("PDF_LAB_FIXTURE_SHA256="+hashlib.sha256(pdf).hexdigest())
PY
sudo journalctl -u 'mail-pdf-digest-lab@*.service' --since "$SINCE" --no-pager -o cat > "$WORK/journal"
grep -Fxq PDF_LAB_MOUNTS_CREDENTIAL_AND_IP_PROBE_OK "$WORK/journal"
network_control after
sleep 0.3
kill -0 "$LISTENER_PID"
test "$(grep -Fxc TCP_ACCEPT "$WORK/network.log")" = 2
test "$(grep -Fxc pdf-lab-before "$WORK/network.log")" = 1
test "$(grep -Fxc pdf-lab-after "$WORK/network.log")" = 1
test "$(wc -l < "$WORK/network.log")" = 5
echo PDF_LAB_SYNTHETIC_LISTENER_NO_SANDBOX_TRAFFIC
grep -Fxq PDF_LAB_DISABLED_GATE_OK "$WORK/journal"
grep -Fxq PDF_LAB_OFFLINE_COLLECTOR_OK "$WORK/journal"
echo PDF_LAB_OFFLINE_COLLECTOR_OK
echo PDF_LAB_MOUNTS_CREDENTIAL_AND_IP_DENIAL_OK
echo PDF_LAB_DISABLED_GATE_OK
sudo systemctl stop "$SOCKET" 'mail-pdf-digest-lab@*.service'
sudo test ! -e "$SOCK"
sudo test ! -e /run/mail-pdf-digest.sock
for s in "${services[@]}";do systemctl is-active --quiet "$s";done
echo EXISTING_SERVICES_PRESERVED
echo NO_EXTERNAL_PDF_DOWNLOADED
echo NO_APPROVAL_CREATED
echo NO_EMAIL_SENT
