#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Exact hostname-only maintenance. No mail/ledger/Keycloak writes.
set -Eeuo pipefail
umask 077
export LC_ALL=C
ROOT="$(cd "$(dirname "$0")" && pwd)"
R=/opt/mail-manager-wireguard-release
P=/run/mail-wg-owner-private
S=/srv/kairoseth/edge/sites
PUB=$S/mail-mcp.kairoseth.com.caddy
DENY=$S/mail-private.kairoseth.com.caddy
SITE=$S/zz-mail-wireguard-owner.caddy
EDGE=kairoseth-edge-caddy
WG=mail-wg-owner-private.service
WEB=mail-owner-web.service
RUN=/opt/mail-manager-pdf-storage/current
DROP=/etc/systemd/system/mail-owner-web.service.d/98-private-hostname.conf
D=/opt/mail-manager-private-hostname-release
test "$(id -u)" = 0
test "$(hostname -s)" = kairoseth-devops-01
test "$#" = 1
exec 8>/run/lock/mail-commercial-pdf-pilot.lock
flock -n 8
absent(){ test ! -e "$1" && test ! -L "$1"; }
regular(){ test -f "$1" && test ! -L "$1"; }
atomic(){
  local src="$1" dst="$2" mode="$3" tmp
  tmp="$(mktemp "$(dirname "$dst")/.mail-hostname.XXXXXXXX")"
  install -o root -g root -m "$mode" "$src" "$tmp"
  mv -T "$tmp" "$dst"
}
state(){ printf '%s\n' "$1" > "$D/state"; }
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
public_ok(){
  cmp -s "$PUB" "$R/public.closed.caddy"
  regular "$DENY"
  printf '%s\n' 'mail-private.kairoseth.com {' '    log {' '        output discard' '    }' '    respond 404' '}' | cmp -s - "$DENY"
  local path code
  for path in / /owner/review /owner/login /owner/dispatch; do
    code="$(curl --noproxy '*' -sS --max-time 12 -o /dev/null -w '%{http_code}' "https://mail-private.kairoseth.com$path")"
    test "$code" = 404
  done
  systemctl is-active --quiet mail-manager-oauth-gateway.service
  echo PUBLIC_DENY_AND_OAUTH_SERVICE_OK
}
runtime_ok(){
  test "$(systemctl show "$WEB" -p WorkingDirectory --value)" = "$RUN"
  test "$(systemctl show "$WEB" -p ActiveState --value)" = active
  regular "$RUN/src/owner-review-session.ts"
  test "$(stat -c '%U:%G:%a' "$RUN/src/owner-review-session.ts")" = root:root:644
  test "$(stat -c '%U:%G:%a' "$R")" = root:root:700
  test "$(cat "$R/access-state")" = ACTIVE
  test "$(cat /opt/mail-manager-commercial-dispatch-release/state)" = ACTIVE
}
transport_ok(){
  systemctl is-active --quiet "$WG"
  systemctl is-enabled --quiet "$WG"
  regular "$P/ready"
  cmp -s "$SITE" "$R/private.dispatch.caddy"
  (cd "$R"; sha256sum --check --status manifest.sha256; sha256sum --check --status service.sha256)
}
closed(){
  if systemctl is-active --quiet "$WG"; then return 1; fi
  if ip link show wg-mail-owner >/dev/null 2>&1; then return 1; fi
  if nft list table inet mail_wg_owner_private >/dev/null 2>&1; then return 1; fi
  absent "$SITE"
  test -z "$(iptables-save | grep mail-wg-owner-private || true)"
  test -z "$(ss -H -lun 'sport = :51820')"
}
# Full adapted configuration must be unchanged except for the exact hostname
# within the private :18443 listener. No public route or TLS policy rewrite.
mirror(){
  local candidate="$1" w="$2"
  timeout 20 docker exec "$EDGE" caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$w/before.json" 2>"$w/adapt.err"
  timeout 10 docker exec "$EDGE" wget -qO- http://127.0.0.1:2019/config/ > "$w/live.json"
  timeout 60 docker exec -i "$EDGE" sh -eu -c '
    umask 077
    tmp="$(mktemp -d /tmp/mail-hostname.XXXXXXXX)"
    trap '"'"'rm -rf -- "$tmp"'"'"' EXIT
    mkdir "$tmp/sites"
    test "$(grep -Ec "^[[:space:]]*import[[:space:]]+/etc/caddy/sites/\*\.caddy[[:space:]]*$" /etc/caddy/Caddyfile)" = 1
    sed "s@/etc/caddy/sites/\*\.caddy@$tmp/sites/*.caddy@" /etc/caddy/Caddyfile > "$tmp/Caddyfile"
    for f in /etc/caddy/sites/*.caddy; do test -f "$f"; cp "$f" "$tmp/sites/"; done
    cat > "$tmp/sites/zz-mail-wireguard-owner.caddy"
    caddy adapt --config "$tmp/Caddyfile" --adapter caddyfile
  ' < "$candidate" > "$w/after.json" 2>"$w/mirror.err"
  python3 -I -B - "$w" <<'PY'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1])
before,live,after=[json.loads((p/n).read_text()) for n in ("before.json","live.json","after.json")]
assert before==live,"RUNTIME_DISK_MISMATCH"
servers=before["apps"]["http"]["servers"]
keys=[k for k,v in servers.items() if v.get("listen")==[":18443"]]
assert len(keys)==1,"EXACT_PRIVATE_LISTENER_REQUIRED"
old,new="mail-mcp.kairoseth.com","mail-private.kairoseth.com"
def replace(v):
    if isinstance(v,dict):return {new if k==old else k:replace(x) for k,x in v.items()}
    if isinstance(v,list):return [replace(x) for x in v]
    if v==old:return new
    return v
s=servers[keys[0]]
assert len(s.get("routes",[]))==1 and s["routes"][0].get("match")==[{"host":[old]}],"PRIVATE_ROUTE_MISMATCH"
servers[keys[0]]=replace(s)
assert before==after,"UNRELATED_CADDY_CONFIG_CHANGE"
print("EXACT_PRIVATE_HOSTNAME_CONFIG_DELTA_OK")
PY
}
verify_stage(){
  test "$(stat -c '%U:%G:%a' "$D")" = root:root:700
  (cd "$D"; sha256sum --check --status manifest.sha256)
  test "$(readlink -f "$RUN")" = "$(cat "$D/runtime-path")"
}
match_files(){
  local prefix="$1"
  cmp -s "$RUN/src/owner-review-session.ts" "$D/$prefix.session.ts"
  cmp -s "$R/private.dispatch.caddy" "$D/$prefix.dispatch.caddy"
  cmp -s "$R/private.approval.caddy" "$D/$prefix.approval.caddy"
  cmp -s "$R/manifest.sha256" "$D/$prefix.manifest"
}
set_files(){
  local prefix="$1"
  atomic "$D/$prefix.session.ts" "$RUN/src/owner-review-session.ts" 0644
  atomic "$D/$prefix.dispatch.caddy" "$R/private.dispatch.caddy" 0600
  atomic "$D/$prefix.approval.caddy" "$R/private.approval.caddy" 0600
  atomic "$D/$prefix.manifest" "$R/manifest.sha256" 0600
  if [ "$prefix" = new ]; then
    install -d -o root -g root -m 0755 "$(dirname "$DROP")"
    atomic "$D/origin.conf" "$DROP" 0644
  elif ! absent "$DROP"; then
    cmp -s "$DROP" "$D/origin.conf"
    rm -- "$DROP"
  fi
  (cd "$R"; sha256sum --check --status manifest.sha256)
}
start_services(){
  systemctl daemon-reload
  systemctl restart "$WEB"
  systemctl is-active --quiet "$WEB"
  systemctl start "$WG"
  transport_ok
  public_ok
}
known_files(){
  local file stem
  for stem in session.ts dispatch.caddy approval.caddy manifest; do
    case "$stem" in
      session.ts) file="$RUN/src/owner-review-session.ts";;
      manifest) file="$R/manifest.sha256";;
      *) file="$R/private.$stem";;
    esac
    cmp -s "$file" "$D/old.$stem" || cmp -s "$file" "$D/new.$stem" || return 1
  done
  absent "$DROP" || cmp -s "$DROP" "$D/origin.conf"
}
rollback_after_failure(){
  local rc=$?
  trap - EXIT
  if [ "$rc" != 0 ]; then
    echo PRIVATE_HOSTNAME_APPLY_FAILED >&2
    state RECONCILE || true
    # Do not put an errexit-dependent function or subshell in an if condition:
    # Bash disables errexit throughout that context. Capture the standalone
    # subshell's result instead, with fail-closed checks enabled inside it.
    local recovery_rc=0
    set +e
    (
      set -Eeuo pipefail
      systemctl stop "$WG"
      closed
      known_files
      set_files old
      start_services
      state ROLLED_BACK
    )
    recovery_rc=$?
    set -e
    if [ "$recovery_rc" = 0 ]; then
      echo PRIVATE_HOSTNAME_ROLLED_BACK
    else
      systemctl stop "$WG" || true
      echo PRIVATE_ACCESS_STOPPED_RECONCILE_REQUIRED >&2
    fi
  fi
  exit "$rc"
}
case "$1" in
--stage)
  absent "$D"
  runtime_ok
  transport_ok
  public_ok
  idle
  absent "$DROP"
  test "$(git hash-object "$RUN/src/owner-review-session.ts")" = de8217aa99e72c77db6b3bba025d3913f2ff43eb
  test "$(git hash-object "$ROOT/../src/owner-review-session.ts")" = be90920c1ed44d93a6e04d004519ba8a4eaa3e7b
  W="$(mktemp -d)"
  trap 'rm -rf -- "$W"' EXIT
  cp "$RUN/src/owner-review-session.ts" "$W/old.session.ts"
  cp "$ROOT/../src/owner-review-session.ts" "$W/new.session.ts"
  for profile in dispatch approval; do
    cp "$R/private.$profile.caddy" "$W/old.$profile.caddy"
    python3 -I -B -c 'import sys;sys.path.insert(0,sys.argv.pop(1));import runpy;runpy.run_module("owner_private_hostname",run_name="__main__")' "$ROOT" "$R/original.$profile.caddy" "$R/private.$profile.caddy" "$W/new.$profile.caddy"
  done
  cp "$R/manifest.sha256" "$W/old.manifest"
  python3 -I -B - "$W" <<'PY'
import hashlib,pathlib,sys
p=pathlib.Path(sys.argv[1])
lines=(p/"old.manifest").read_text().splitlines()
seen=set()
out=[]
for line in lines:
    digest,name=line.split("  ",1)
    if name in {"private.dispatch.caddy","private.approval.caddy"}:
        assert name not in seen
        seen.add(name)
        digest=hashlib.sha256((p/("new."+name.removeprefix("private."))).read_bytes()).hexdigest()
    out.append(digest+"  "+name)
assert seen=={"private.dispatch.caddy","private.approval.caddy"}
(p/"new.manifest").write_text("\n".join(out)+"\n")
PY
  printf '%s\n' '[Service]' 'Environment=MAIL_OWNER_ORIGIN=https://mail-private.kairoseth.com' > "$W/origin.conf"
  readlink -f "$RUN" > "$W/runtime-path"
  mirror "$W/new.dispatch.caddy" "$W"
  mkdir -m 0700 "$D"
  for f in old.session.ts new.session.ts old.dispatch.caddy new.dispatch.caddy old.approval.caddy new.approval.caddy old.manifest new.manifest origin.conf runtime-path; do
    install -m 0600 "$W/$f" "$D/$f"
  done
  (cd "$D"; sha256sum old.* new.* origin.conf runtime-path > manifest.sha256)
  state STAGED
  echo PRIVATE_HOSTNAME_STAGED
  echo NO_SERVICE_RESTART
  ;;
--apply)
  verify_stage
  test "$(cat "$D/state")" = STAGED
  runtime_ok
  transport_ok
  public_ok
  idle
  match_files old
  absent "$DROP"
  printf 'Private portal will restart and require fresh login. Type MIGRATE PRIVATE MAIL HOST: '
  read -r answer </dev/tty
  test "$answer" = 'MIGRATE PRIVATE MAIL HOST'
  W="$(mktemp -d)"
  mirror "$D/new.dispatch.caddy" "$W"
  rm -rf -- "$W"
  state APPLYING
  trap rollback_after_failure EXIT
  systemctl stop "$WG"
  closed
  idle
  match_files old
  set_files new
  start_services
  match_files new
  cmp -s "$DROP" "$D/origin.conf"
  state ACTIVE
  trap - EXIT
  echo PRIVATE_HOSTNAME_ACTIVE
  echo FRESH_BROWSER_LOGIN_REQUIRED
  ;;
--rollback)
  verify_stage
  test "$(cat "$D/state")" = ACTIVE
  runtime_ok
  transport_ok
  public_ok
  idle
  match_files new
  cmp -s "$DROP" "$D/origin.conf"
  printf 'Restore old private hostname only? Type RESTORE PRIVATE MAIL HOST: '
  read -r answer </dev/tty
  test "$answer" = 'RESTORE PRIVATE MAIL HOST'
  state RECONCILE
  systemctl stop "$WG"
  closed
  idle
  set_files old
  start_services
  match_files old
  state ROLLED_BACK
  echo PRIVATE_HOSTNAME_ROLLED_BACK
  ;;
*) exit 2;;
esac
echo NO_KEYCLOAK_CHANGE
echo NO_EMAIL_SENT
