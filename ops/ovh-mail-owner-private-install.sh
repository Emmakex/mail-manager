#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Initial PRIVATE review deployment. No approval socket, public edge or send.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
case "$1" in --check-only|--preflight-only|--install-private) MODE="$1";; *) exit 2;; esac
REF=ae8a4baddf72a96559a9b4c6c9ddf124f5abc0e9
REPO="$(git rev-parse --show-toplevel)"
DEST=/opt/mail-manager-owner
CONF=/etc/mail-manager-owner
STATE=/var/lib/mail-manager-owner
SYSTEM=/etc/systemd/system
UNIT=mail-owner-web.service
SOCKET=mail-owner-draft.socket
READER=mail-owner-draft.service
WORK="$(mktemp -d)"
MUTATING=0
COMMITTED=0
INSTALLED_UNITS=()
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$MUTATING" = 1 ] && [ "$COMMITTED" = 0 ]; then
    sudo systemctl stop "$UNIT" "$SOCKET" "$READER" >/dev/null 2>&1
    for u in "${INSTALLED_UNITS[@]}"; do sudo rm -f -- "$SYSTEM/$u"; done
    sudo systemctl daemon-reload
    echo PRIVATE_OWNER_SERVICES_STOPPED
    echo PRIVATE_OWNER_STATE_RETAINED_FOR_REVIEW
    echo DO_NOT_RERUN_UNTIL_PRIVATE_STATE_RECONCILED
    rc=1
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "OWNER_INSTALL_STOPPED_AT_LINE=%s\\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$WORK/release"
SRC=(owner-review-worker.ts owner-review-session.ts owner-login-budget.ts owner-review-plans.ts owner-review-http.ts owner-review-ui.ts owner-draft-reader.ts owner-draft-worker.ts owner-approval-client.ts owner-approval-publisher.ts outbox.ts reviewed-send.ts)
FILES=(package.json package-lock.json)
for f in "${SRC[@]}"; do FILES+=("src/$f"); done
for u in "$UNIT" "$SOCKET" "$READER"; do FILES+=("ops/$u.example"); done
git -C "$REPO" archive "$REF" -- "${FILES[@]}" | tar -xf - -C "$WORK/release"
NODE="$(command -v node)"
if [ "$MODE" != --check-only ]; then NODE=/usr/bin/node; fi
"$NODE" -e 'if(Number(process.versions.node.split(".")[0])!==24)process.exit(1)'
for f in "${SRC[@]}"; do
  "$NODE" --input-type=module -e 'import {readFileSync} from "node:fs";import {stripTypeScriptTypes} from "node:module";process.stdout.write(stripTypeScriptTypes(readFileSync(process.argv[1],"utf8"),{mode:"strip"}));' "$WORK/release/src/$f" | "$NODE" --input-type=module --check
done
grep -qx 'Environment=MAIL_OWNER_APPROVAL_ENABLED=0' "$WORK/release/ops/$UNIT.example"
echo PINNED_OWNER_SOURCE_SYNTAX_OK
if [ "$MODE" = --check-only ]; then echo NO_SERVICE_CHANGE; exit 0; fi
sudo -v
for s in mail-manager-oauth-gateway.service mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket; do systemctl is-active --quiet "$s"; done
for p in "$DEST" "$CONF" "$STATE" /run/mail-owner-draft.sock /run/mail-owner-approval.sock; do sudo test ! -e "$p"; sudo test ! -L "$p"; done
# Templates cannot be queried with systemctl show without an instance.
# Inspect the unit-file inventory and every loaded instance instead.
for u in "$UNIT" "$SOCKET" "$READER" mail-owner-approval.socket; do
  test "$(systemctl show "$u" -p LoadState --value)" = not-found
done
APPROVAL_FILES="$(systemctl list-unit-files --no-legend --no-pager | awk '$1 ~ /^mail-owner-approval@.*\\.service$/ {print $1}')"
APPROVAL_LOADED="$(systemctl list-units --all --plain --no-legend --no-pager | awk '$1 ~ /^mail-owner-approval@.*\\.service$/ {print $1}')"
test -z "$APPROVAL_FILES"
test -z "$APPROVAL_LOADED"
for u in "$UNIT" "$SOCKET" "$READER" mail-owner-approval.socket mail-owner-approval@.service; do
  sudo test ! -e "$SYSTEM/$u"; sudo test ! -L "$SYSTEM/$u"
  sudo test ! -e "$SYSTEM/$u.d"; sudo test ! -L "$SYSTEM/$u.d"
done
echo OWNER_UNIT_PREFLIGHT_OK
! getent passwd mail-manager-owner >/dev/null
! getent group mail-manager-owner >/dev/null
test -z "$(sudo ss -H -ltn 'sport = :18084')"
# Use lstat mode bits rather than stat %F's human-readable type:
# an empty WAL is reported as "regular empty file" by GNU stat.
sudo python3 - <<'PY'
import os,pwd,stat
uid=pwd.getpwnam("mail-manager").pw_uid
base="/var/lib/mail-manager"
for label,path,kind,mode in (
    ("DIRECTORY",base,stat.S_ISDIR,0o700),
    ("DATABASE",base+"/outbox.sqlite",stat.S_ISREG,0o600),
    ("WAL",base+"/outbox.sqlite-wal",stat.S_ISREG,0o600),
    ("SHM",base+"/outbox.sqlite-shm",stat.S_ISREG,0o600),
):
    try:s=os.lstat(path)
    except OSError:
        print("LEDGER_"+label+"_MISSING_OR_UNREADABLE",flush=True)
        raise SystemExit(1)
    type_ok=kind(s.st_mode)
    owner_ok=s.st_uid==uid
    mode_ok=stat.S_IMODE(s.st_mode)==mode
    links_ok=label=="DIRECTORY" or s.st_nlink==1
    print(f"LEDGER_{label}: type_ok={int(type_ok)} owner_ok={int(owner_ok)} mode={stat.S_IMODE(s.st_mode):04o} links_ok={int(links_ok)} empty={int(s.st_size==0)}",flush=True)
    if not (type_ok and owner_ok and mode_ok and links_ok):
        raise SystemExit(1)
print("PRIVATE_LEDGER_METADATA_OK")
PY
# The exact deployed public metadata must be unchanged throughout.
URL=https://mail-mcp.kairoseth.com
META=/.well-known/oauth-protected-resource/mcp/mail-manager
curl --noproxy '*' --proto '=https' -fsS --max-time 10 "$URL$META" > "$WORK/before.json"
check_no_public_owner(){
  local code
  code="$(curl --noproxy '*' --proto '=https' -sS --max-time 10 -o /dev/null -w '%{http_code}' "$URL/owner/review?draftId=12345678-1234-4234-8234-123456789abc")"
  case "$code" in 403|404) ;; *) echo UNEXPECTED_PUBLIC_OWNER_ROUTE; return 1;; esac
}
check_no_public_owner
# Reuse the locked existing dependency without npm or network as root.
# Verify the entire lock matches and zod is already in the immutable release.
BASE=/opt/mail-manager-oauth/current
sudo cmp "$WORK/release/package-lock.json" "$BASE/package-lock.json"
sudo test ! -L "$BASE/node_modules/zod"
test -z "$(sudo find "$BASE/node_modules/zod" \( -type l -o ! -user root -o -perm /022 -o \( ! -type f ! -type d \) \) -print -quit)"
echo EXISTING_SERVICES_AND_PRIVATE_LEDGER_OK
echo PORT_AND_PUBLIC_ROUTE_OK
echo LOCKED_ROOT_OWNED_DEPENDENCY_OK
if [ "$MODE" = --preflight-only ]; then
  echo PRIVATE_OWNER_PREFLIGHT_COMPLETE
  echo NO_SERVICE_CHANGE
  exit 0
fi
printf 'Type INSTALL PRIVATE MAIL REVIEW to install local review only: '
read -r CONFIRM
test "$CONFIRM" = 'INSTALL PRIVATE MAIL REVIEW'
# Provision an independent password; never store the plaintext or print it.
python3 - "$WORK/owner-verifier.json" <<'PY'
import getpass,hashlib,hmac,json,os,re,secrets,sys
if not os.isatty(0):
    # The script uses a heredoc; getpass obtains the controlling terminal.
    fd=os.open("/dev/tty",os.O_RDWR);os.close(fd)
first=getpass.getpass("Independent owner key (64 lowercase hexadecimal characters): ")
second=getpass.getpass("Repeat independent owner key: ")
if not re.fullmatch(r"[a-f0-9]{64}",first) or not hmac.compare_digest(first,second):
    raise SystemExit("Key mismatch or invalid format; nothing installed")
salt=secrets.token_bytes(32)
digest=hashlib.scrypt(first.encode(),salt=salt,n=32768,r=8,p=1,maxmem=64*1024*1024,dklen=64)
with open(sys.argv[1],"x") as f:json.dump({"salt":salt.hex(),"digest":digest.hex()},f)
print("INDEPENDENT_VERIFIER_READY")
PY
MUTATING=1
sudo groupadd --system mail-manager-owner
sudo useradd --system --gid mail-manager-owner --home-dir /nonexistent --shell /usr/sbin/nologin --no-create-home mail-manager-owner
test "$(id -Gn mail-manager-owner)" = mail-manager-owner
sudo install -d -o root -g root -m 0755 "$DEST" "$DEST/current" "$DEST/current/src" "$DEST/current/node_modules"
sudo install -d -o root -g root -m 0700 "$CONF"
sudo install -d -o mail-manager-owner -g mail-manager-owner -m 0700 "$STATE"
sudo install -o root -g root -m 0600 "$WORK/owner-verifier.json" "$CONF/owner-verifier.json"
for f in package.json package-lock.json; do sudo install -o root -g root -m 0644 "$WORK/release/$f" "$DEST/current/$f"; done
for f in "${SRC[@]}"; do sudo install -o root -g root -m 0644 "$WORK/release/src/$f" "$DEST/current/src/$f"; done
sudo cp -a -- "$BASE/node_modules/zod" "$DEST/current/node_modules/zod"
test -z "$(sudo find "$DEST/current" \( -type l -o ! -user root -o -perm /022 \) -print -quit)"
for u in "$UNIT" "$SOCKET" "$READER"; do
  INSTALLED_UNITS+=("$u")
  sudo install -o root -g root -m 0644 "$WORK/release/ops/$u.example" "$SYSTEM/$u"
done
sudo systemctl daemon-reload
sudo systemd-analyze verify "$SYSTEM/$UNIT" "$SYSTEM/$SOCKET" "$SYSTEM/$READER"
sudo systemctl start "$SOCKET"
test "$(sudo stat -c '%F:%a:%U:%G' /run/mail-owner-draft.sock)" = 'socket:660:root:mail-manager-owner'
sudo systemctl start "$UNIT"
FIXTURE=12345678-1234-4234-8234-123456789abc
for n in $(seq 1 20); do
  if curl --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' -D "$WORK/headers" "http://127.0.0.1:18084/owner/review?draftId=$FIXTURE" > "$WORK/login.html"; then break; fi
  sleep 1
done
grep -q 'Acceder a la revisión' "$WORK/login.html"
grep -qi '^cache-control: no-store' "$WORK/headers"
grep -qi '^content-security-policy:' "$WORK/headers"
grep -qi '^set-cookie: __Host-mail-prelogin=.*Secure; HttpOnly; SameSite=Strict' "$WORK/headers"
systemctl is-active --quiet "$UNIT"
test "$(sudo ss -H -ltn 'sport = :18084' | awk '{print $4}')" = 127.0.0.1:18084
# Verify no direct ledger access as the new UID; no permission change.
sudo -u mail-manager-owner test ! -r /var/lib/mail-manager/outbox.sqlite
sudo -u mail-manager-owner test ! -r /etc/mail-manager
# Reject a known terminal receipt through the private read-only channel.
# This is a read, not a reservation. The known receipt must remain terminal.
code="$(sudo -u mail-manager-owner curl --noproxy '*' --unix-socket /run/mail-owner-draft.sock -sS --max-time 8 -o /dev/null -w '%{http_code}' -H 'Host: owner-draft.local' -H 'Content-Type: application/json' --data '{"id":"af98cbee-bdaa-459a-9e0c-ea7cf73e2c11"}' http://owner-draft.local/draft)"
test "$code" = 404
systemctl is-active --quiet "$READER"
sudo -u mail-manager-oauth python3 - <<'PY'
import socket,errno
with socket.socket(socket.AF_UNIX) as s:
    try:s.connect("/run/mail-owner-draft.sock")
    except PermissionError as e:
        assert e.errno==errno.EACCES
    else:raise SystemExit("Unexpected OAuth access")
print("OAUTH_OWNER_SOCKET_DENIED")
PY
sudo test ! -e /run/mail-owner-approval.sock
test "$(systemctl show mail-owner-approval.socket -p LoadState --value)" = not-found
check_no_public_owner
curl --noproxy '*' --proto '=https' -fsS --max-time 10 "$URL$META" > "$WORK/after.json"
cmp "$WORK/before.json" "$WORK/after.json"
for s in mail-manager-oauth-gateway.service mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket; do systemctl is-active --quiet "$s"; done
COMMITTED=1
echo PRIVATE_OWNER_WEB_READY
echo OWNER_READ_ONLY_SOCKET_OK
echo EXISTING_SERVICES_PRESERVED
echo APPROVAL_DISABLED
echo NO_PUBLIC_ROUTE
echo NO_TEST_DRAFT_CREATED
echo NO_EMAIL_SENT
