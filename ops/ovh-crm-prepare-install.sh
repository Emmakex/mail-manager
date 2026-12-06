#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Exact previously certified broker, private installation only.
set -Eeuo pipefail
umask 077
test "$(id -u)" != 0
REPO="$(git rev-parse --show-toplevel)"
OLD=9cdf38646c16c6f933f92cde4c2996e16c51356d
NEW=8541a525fd001a42bdf3a4382b42494a6e0438f7
DEST=/opt/mail-crm/bridge
TIMER=mail-crm-status.timer
SERVICE=mail-crm-status.service
SOCKET=mail-crm-prepare.socket
DROP="/etc/systemd/system/$SERVICE.d"
FEATURE="$DROP/92-execution-lock.conf"
TMPFILES=/etc/tmpfiles.d/mail-crm-execution.conf
LOCKDIR=/run/mail-crm-execution
FILES=(crm_prepare_request.py crm_prepare_broker.py crm_execution_lock.py)
TARGETS=("$FEATURE" "$TMPFILES" /etc/systemd/system/mail-crm-prepare.socket /etc/systemd/system/mail-crm-prepare@.service /etc/mail-crm/prepare-broker.env /etc/mail-crm/prepare-remote-token /run/mail-crm-prepare.sock)
WORK="$(mktemp -d)"
STOPPED=0
ROLLBACK=0
BACKUP=""
idle(){
  for i in $(seq 1 190); do
    local state
    state="$(systemctl show "$SERVICE" -p ActiveState --value)"
    if [ "$state" = inactive ]; then return 0; fi
    if [ "$state" = failed ]; then return 1; fi
    sleep 1
  done
  return 1
}
cleanup(){
  local rc=$?
  trap - EXIT
  set +e
  if [ "$ROLLBACK" = 1 ]; then
    sudo systemctl disable --now "$SOCKET" >/dev/null 2>&1
    sudo systemctl stop 'mail-crm-prepare@*.service' >/dev/null 2>&1
    sudo systemctl stop "$TIMER"
    if idle; then
      sudo cp -a "$BACKUP/crm_status.py" "$DEST/crm_status.py" || rc=1
      for f in "${FILES[@]}"; do sudo rm -f "$DEST/$f" "$DEST/$f.next"; done
      sudo rm -f "$DEST/crm_status.py.next" "${TARGETS[@]}"
      sudo systemctl daemon-reload || rc=1
      echo CRM_ROLLBACK_COMPLETED
    else
      echo CRM_ROLLBACK_REQUIRES_MANUAL_REVIEW
      rm -rf -- "$WORK"
      exit 1
    fi
  fi
  if [ "$STOPPED" = 1 ]; then sudo systemctl start "$TIMER" || rc=1; fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
echo "=== PREFLIGHT ==="
for unit in "$TIMER" mail-manager-oauth-gateway.service mail-manager-remote.service mail-manager-staging.service mail-manager-ledger-wal.service; do
  systemctl is-active --quiet "$unit"
done
test "$(systemctl show "$SOCKET" -p LoadState --value)" = not-found
git -C "$REPO" show "$OLD:bridge/crm_status.py" > "$WORK/old.py"
sudo cmp "$WORK/old.py" "$DEST/crm_status.py"
for f in "${FILES[@]}"; do
  sudo test ! -e "$DEST/$f"
  sudo test ! -L "$DEST/$f"
done
for f in "${TARGETS[@]}"; do
  sudo test ! -e "$f"
  sudo test ! -L "$f"
done
# Previous rollback intentionally preserved the lock directory and inode.
# Reject unsafe remnants; do not remove or recreate an existing lock.
if sudo test -e "$LOCKDIR"; then
  sudo test ! -L "$LOCKDIR"
  test "$(sudo stat -c '%F:%a:%U:%G' "$LOCKDIR")" = "directory:700:mail-crm:mail-crm"
  if sudo test -e "$LOCKDIR/queue.lock"; then
    sudo test ! -L "$LOCKDIR/queue.lock"
    test "$(sudo stat -c '%F:%a:%U:%G:%h' "$LOCKDIR/queue.lock")" = "regular empty file:600:mail-crm:mail-crm:1" || test "$(sudo stat -c '%F:%a:%U:%G:%h' "$LOCKDIR/queue.lock")" = "regular file:600:mail-crm:mail-crm:1"
  fi
  echo EXISTING_LOCK_DIRECTORY_PRESERVED
else
  sudo test ! -L "$LOCKDIR"
fi
git -C "$REPO" archive "$NEW" bridge ops | tar -xf - -C "$WORK"
python3 -m unittest discover -s "$WORK/bridge" -p 'test_*.py'
echo CRM_OFFLINE_TESTS_OK
BACKUP="$(sudo mktemp -d /opt/mail-crm/rollback-9cdf386.XXXXXXXX)"
sudo systemctl stop "$TIMER"
STOPPED=1
idle
sudo cp -a "$DEST/crm_status.py" "$BACKUP/"
ROLLBACK=1
for f in crm_status.py "${FILES[@]}"; do
  sudo install -o root -g root -m 0644 "$WORK/bridge/$f" "$DEST/$f.next"
  sudo mv -T "$DEST/$f.next" "$DEST/$f"
  sudo cmp "$WORK/bridge/$f" "$DEST/$f"
done
sudo install -o root -g root -m 0644 "$WORK/ops/mail-crm-execution.tmpfiles.example" "$TMPFILES"
sudo systemd-tmpfiles --create "$TMPFILES"
sudo install -d -m 0755 "$DROP"
sudo install -o root -g root -m 0644 "$WORK/ops/mail-crm-execution.dropin.example" "$FEATURE"
for unit in mail-crm-prepare.socket mail-crm-prepare@.service; do
  sudo install -o root -g root -m 0644 "$WORK/ops/$unit.example" "/etc/systemd/system/$unit"
done
sudo systemctl daemon-reload
sudo systemd-analyze verify mail-crm-prepare.socket mail-crm-prepare@.service
sudo -u mail-crm /usr/bin/python3 -B -c 'import sys;sys.path.insert(0,"/opt/mail-crm/bridge");from crm_execution_lock import execution_lock
with execution_lock(): print("CRM_SHARED_LOCK_OK")'
echo "=== PROVISION EXISTING REMOTE CREDENTIAL ==="
sudo python3 - "/etc/mail-crm" <<'PY'
import os,pathlib,re,stat,sys
def get(path,key):
    p=pathlib.Path(path)
    s=p.lstat()
    assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode & 0o022
    vals=[line.split("=",1)[1].strip() for line in p.read_text().splitlines() if line.startswith(key+"=")]
    assert len(vals)==1
    v=vals[0]
    return v[1:-1] if len(v)>1 and v[0]==v[-1] and v[0] in ("'",'"') else v
def put(name,value):
    p=pathlib.Path(sys.argv[1])/name
    fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,"w") as f:f.write(value+"\n")
token=get("/etc/mail-manager/remote.env","MAIL_MANAGER_REMOTE_TOKEN")
assert re.fullmatch(r"[a-f0-9]{64}",token)
crm=get("/etc/mail-crm/bridge.env","MAIL_CRM_SPREADSHEET_ID")
assert crm=="1tXgbg3rotbYc4CmLkjFwdZaMhyWjITVFoLj3uMTVRzw"
put("prepare-remote-token",token)
put("prepare-broker.env","MAIL_CRM_SPREADSHEET_ID="+crm)
print("EXISTING_CRM_BINDING_OK")
PY

echo "=== LIVE READ-ONLY CRM CREDENTIAL PROBE ==="
# Each LoadCredential property is separate. Never pass a combined credential string.
sudo systemd-run --quiet --wait --pipe --collect \
  -p User=mail-crm -p Group=mail-crm \
  -p ProtectSystem=strict -p ProtectHome=true -p PrivateTmp=true \
  -p NoNewPrivileges=true \
  -p 'InaccessiblePaths=/etc/mail-manager /etc/mail-manager-oauth /var/lib/mail-manager' \
  -p 'UnsetEnvironment=MAIL_MANAGER_LOCAL_TOKEN MAIL_MANAGER_REMOTE_TOKEN MAIL_CRM_REVIEWED_SEND_ENABLED MAIL_CRM_DRIVE_PDF_ENABLED MAIL_CRM_DRIVE_FOLDER_ID MAIL_MANAGER_CONFIG MAIL_MANAGER_OUTBOX MAIL_MANAGER_SEND_ENABLED MAIL_MANAGER_REVIEWED_SEND_ENABLED MAIL_MANAGER_STAGING_TOKEN PYTHONPATH PYTHONHOME HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy' \
  -p "EnvironmentFile=/etc/mail-crm/prepare-broker.env" \
  -p 'LoadCredential=google.json:/etc/mail-crm/google.json' \
  -p "LoadCredential=remote-token:/etc/mail-crm/prepare-remote-token" \
  -p RuntimeMaxSec=100s \
  /usr/bin/python3 -B - "/opt/mail-crm/bridge" <<'PY'
import sys,os,json,re,pathlib
stage="IMPORTS"
try:
    sys.path.insert(0,sys.argv[1])
    import crm_prepare_broker as broker
    from crm_status import HEADERS, GOOGLE_TOKEN_URI, MCP_URL
    from crm_outbox import OUT_HEADERS, LEAD_HEADERS
    from google.auth.transport.requests import AuthorizedSession
    import requests
    print("IMPORTS_OK",flush=True)
    stage="CREDENTIAL_FILES"
    root=pathlib.Path(os.environ["CREDENTIALS_DIRECTORY"])
    info=json.loads((root/"google.json").read_text())
    assert info.get("type")=="service_account" and info.get("token_uri")==GOOGLE_TOKEN_URI
    assert re.fullmatch(r"[a-f0-9]{64}",(root/"remote-token").read_text().strip())
    assert os.environ["MAIL_CRM_SPREADSHEET_ID"]=="1tXgbg3rotbYc4CmLkjFwdZaMhyWjITVFoLj3uMTVRzw"
    assert not any(os.environ.get(k) for k in ("MAIL_MANAGER_LOCAL_TOKEN","MAIL_CRM_REVIEWED_SEND_ENABLED","MAIL_CRM_DRIVE_PDF_ENABLED"))
    print("CREDENTIAL_FILES_OK",flush=True)
    stage="BROKER_SETUP"
    original=AuthorizedSession.request
    def sheets_get(self,method,url,*args,**kwargs):
        assert method=="GET" and url.startswith("https://sheets.googleapis.com/v4/spreadsheets/")
        response=original(self,method,url,*args,**kwargs)
        print("SHEETS_HTTP_"+str(response.status_code),flush=True)
        return response
    AuthorizedSession.request=sheets_get
    # Guard the remote transport itself against any prepare/send call.
    import crm_status
    transport=crm_status._call_transport
    def readonly_transport(url,token,operation,args):
        assert url==MCP_URL and operation=="mail_check_contact"
        return transport(url,token,operation,args)
    crm_status._call_transport=readonly_transport
    def probe(value,read,write,commercial_read,prepare_check,contact_check,receipt_check):
        global stage
        stage="QUEUE_SCHEMA"
        rows=read("A1:F200")
        assert rows and rows[0]==HEADERS
        assert not any(len(r)>3 and r[3]=="Pendiente" for r in rows[1:]),"queue not idle"
        print("QUEUE_SCHEMA_OK",flush=True)
        stage="COMMERCIAL_SCHEMA"
        outreach,leads=commercial_read()
        assert outreach and outreach[0]==OUT_HEADERS
        assert leads and leads[0]==LEAD_HEADERS
        print("COMMERCIAL_SCHEMA_OK",flush=True)
        stage="REMOTE_CONTACT"
        result=contact_check({"to":"fixture@example.invalid","leadId":"LEAD-999999999999"})
        assert isinstance(result,dict) and set(result)=={"blocked","reserved"}
        assert all(type(v) is bool for v in result.values())
        print("REMOTE_CONTACT_READ_OK",flush=True)
        return True
    broker.prepare_reference=probe
    assert broker.prepare_live({}) is True
    print("CRM_READONLY_PROBE_OK",flush=True)
except Exception as exc:
    # Exception type/stage only, never raw messages, URLs, credentials or rows.
    print("CRM_READONLY_PROBE_FAILED",stage,type(exc).__name__,flush=True)
    sys.exit(1)
PY

echo "=== PRIVATE SOCKET AND LOCK TEST ==="
sudo systemctl start "$SOCKET"
systemctl is-active --quiet "$SOCKET"
test "$(sudo stat -c '%a:%U:%G' /run/mail-crm-prepare.sock)" = "660:root:mail-manager-oauth"
sudo python3 - <<'PY'
import subprocess,select
holder=subprocess.Popen(["runuser","-u","mail-crm","--","/usr/bin/python3","-B","-c",
    'import sys;sys.path.insert(0,"/opt/mail-crm/bridge");from crm_execution_lock import execution_lock\nwith execution_lock():\n print("LOCKED",flush=True)\n sys.stdin.read(1)'],
    stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
try:
    assert select.select([holder.stdout],[],[],10)[0]
    assert holder.stdout.readline().strip()=="LOCKED"
    probe="""
import socket,json,struct
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(10)
    s.connect("/run/mail-crm-prepare.sock")
    p=json.dumps({"brand":"kairoseth","outreach":"OUT-999999999999","snapshot":"a"*64}).encode()
    s.sendall(struct.pack("!I",len(p))+p)
    s.shutdown(socket.SHUT_WR)
    data=b""
    while True:
        chunk=s.recv(4096)
        if not chunk:break
        data+=chunk
        assert len(data)<=4100
assert len(data)>=5 and struct.unpack("!I",data[:4])[0]==len(data)-4
result=json.loads(data[4:])
assert result["ok"] is False and result["no_reintentar"] is True
print("CRM_CONCURRENT_REQUEST_DENIED")
"""
    subprocess.run(["runuser","-u","mail-manager-oauth","--","/usr/bin/python3","-B","-c",probe],check=True,timeout=20)
    subprocess.run(["runuser","-u","nobody","--","/usr/bin/python3","-B","-c",
        'import socket\ns=socket.socket(socket.AF_UNIX)\ns.settimeout(3)\ntry: s.connect("/run/mail-crm-prepare.sock")\nexcept PermissionError: raise SystemExit(0)\nraise SystemExit(1)'],check=True,timeout=10)
    print("FOREIGN_SOCKET_ACCESS_DENIED")
finally:
    if holder.poll() is None:
        holder.stdin.write("x")
        holder.stdin.flush()
        holder.stdin.close()
        holder.wait(timeout=10)
assert holder.returncode==0
print("CRM_SHARED_LOCK_RELEASED")
PY
echo "CRM_PRIVATE_SOCKET_OK"
for unit in mail-manager-oauth-gateway.service mail-manager-remote.service mail-manager-staging.service mail-manager-ledger-wal.service; do
  systemctl is-active --quiet "$unit"
done
sudo systemctl enable "$SOCKET"
sudo systemctl start "$TIMER"
systemctl is-active --quiet "$TIMER"
ROLLBACK=0
STOPPED=0
echo MAIL_CRM_PREPARE_PRIVATE_OK
echo CRM_TIMER_ACTIVE
echo EXISTING_SERVICES_HEALTH_OK
echo NO_OAUTH_SCOPE_CHANGE
echo NO_TEST_DRAFT_CREATED
echo NO_MANUAL_SEND_EXECUTED
