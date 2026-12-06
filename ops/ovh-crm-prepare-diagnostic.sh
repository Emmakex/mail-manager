#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Operator-only diagnostic. No production service/credential writes or reservations.
set -Eeuo pipefail
umask 077
test "$(id -u)" != 0
REPO="$(git rev-parse --show-toplevel)"
REF="${1:?exact certified broker commit required}"
[[ "$REF" =~ ^[0-9a-f]{40}$ ]]
git -C "$REPO" cat-file -e "$REF^{commit}"
systemctl is-active --quiet mail-crm-status.timer
systemctl is-active --quiet mail-manager-oauth-gateway.service
systemctl is-active --quiet mail-manager-remote.service
WORK="$(sudo mktemp -d /opt/mail-crm/readonly-probe.XXXXXXXX)"
[[ "$WORK" == /opt/mail-crm/readonly-probe.* ]]
cleanup() {
  local rc=$?
  sudo rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
sudo chmod 0755 "$WORK"
sudo install -d -o root -g root -m 0700 "$WORK/private"
git -C "$REPO" archive "$REF" bridge | sudo tar -xf - -C "$WORK"
sudo chown -R root:root "$WORK/bridge"
sudo chmod -R a+rX,go-w "$WORK/bridge"
# Copy only the exact existing remote token into a private disposable credential source.
sudo python3 - "$WORK/private" <<'PY'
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
put("remote-token",token)
put("broker.env","MAIL_CRM_SPREADSHEET_ID="+crm)
print("TEMPORARY_CREDENTIAL_SOURCE_OK")
PY
# Each LoadCredential property is separate. Never pass a combined credential string.
sudo systemd-run --quiet --wait --pipe --collect \
  -p User=mail-crm -p Group=mail-crm \
  -p ProtectSystem=strict -p ProtectHome=true -p PrivateTmp=true \
  -p NoNewPrivileges=true \
  -p 'InaccessiblePaths=/etc/mail-manager /etc/mail-manager-oauth /var/lib/mail-manager' \
  -p 'UnsetEnvironment=MAIL_MANAGER_LOCAL_TOKEN MAIL_MANAGER_REMOTE_TOKEN MAIL_CRM_REVIEWED_SEND_ENABLED MAIL_CRM_DRIVE_PDF_ENABLED MAIL_CRM_DRIVE_FOLDER_ID MAIL_MANAGER_CONFIG MAIL_MANAGER_OUTBOX MAIL_MANAGER_SEND_ENABLED MAIL_MANAGER_REVIEWED_SEND_ENABLED MAIL_MANAGER_STAGING_TOKEN PYTHONPATH PYTHONHOME HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy' \
  -p "EnvironmentFile=$WORK/private/broker.env" \
  -p 'LoadCredential=google.json:/etc/mail-crm/google.json' \
  -p "LoadCredential=remote-token:$WORK/private/remote-token" \
  -p RuntimeMaxSec=100s \
  /usr/bin/python3 -B - "$WORK/bridge" <<'PY'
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
systemctl is-active --quiet mail-crm-status.timer
systemctl is-active --quiet mail-manager-oauth-gateway.service
echo "EXISTING_SERVICES_HEALTH_OK"
echo "NO_PRODUCTION_CONFIGURATION_CHANGE"
echo "NO_TEST_DRAFT_CREATED"
echo "NO_MANUAL_SEND_EXECUTED"
