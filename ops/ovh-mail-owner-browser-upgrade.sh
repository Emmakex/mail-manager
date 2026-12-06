#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Exact three-module upgrade; only restart the private owner web.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 0
OLD=11192bf4b2e3671acad21e559abefe73bf15f111
NEW=16946c7e38bb626992313db65ce46a57221712b3
REPO="$(git rev-parse --show-toplevel)"
DEST=/opt/mail-manager-owner
UNIT=mail-owner-web.service
WORK="$(mktemp -d)"
BACKUP=""
MUTATING=0
COMMITTED=0
FILES=(owner-review-session.ts owner-review-http.ts owner-review-ui.ts)
URL=https://mail-mcp.kairoseth.com
META=/.well-known/oauth-protected-resource/mcp/mail-manager
FIXTURE=12345678-1234-4234-8234-123456789abc
wait_private(){
  local n
  for n in $(seq 1 20); do
    if curl --noproxy '*' -fsS --max-time 2 -H 'Host: mail-mcp.kairoseth.com' -D "$WORK/headers" "http://127.0.0.1:18084/owner/review?draftId=$FIXTURE" > "$WORK/login.html" 2>/dev/null; then
      grep -q 'Acceder a la revisión' "$WORK/login.html" && systemctl is-active --quiet "$UNIT" && return 0
    fi
    sleep 1
  done
  return 1
}
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$MUTATING" = 1 ] && [ "$COMMITTED" = 0 ]; then
    sudo systemctl stop "$UNIT"
    if systemctl is-active --quiet "$UNIT"; then
      echo PRIVATE_OWNER_ROLLBACK_REQUIRES_OPERATOR
    else
      local ok=1
      for f in "${FILES[@]}"; do sudo install -o root -g root -m 0644 "$BACKUP/$f" "$DEST/current/src/$f" || ok=0; done
      if [ "$ok" = 1 ] && sudo systemctl start "$UNIT" && wait_private; then
        echo PRIVATE_OWNER_PREVIOUS_VERSION_RESTORED
      else
        echo PRIVATE_OWNER_ROLLBACK_REQUIRES_OPERATOR
      fi
    fi
    rc=1
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'printf "OWNER_BROWSER_UPGRADE_STOPPED_AT_LINE=%s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
sudo -v
services=(mail-owner-web.service mail-owner-draft.socket mail-manager-oauth-gateway.service mail-manager-remote.service mail-manager-ledger-wal.service mail-crm-status.timer mail-crm-prepare.socket)
for s in "${services[@]}"; do systemctl is-active --quiet "$s"; done
sudo test ! -e /run/mail-owner-approval.sock
test "$(systemctl show mail-owner-approval.socket -p LoadState --value)" = not-found
test "$(systemctl show "$UNIT" -p Environment --value)" = 'NODE_ENV=production MAIL_OWNER_APPROVAL_ENABLED=0'
test -z "$(systemctl show "$UNIT" -p DropInPaths --value)"
git show "$OLD:ops/mail-owner-web.service.example" > "$WORK/unit"
sudo cmp "$WORK/unit" /etc/systemd/system/"$UNIT"
test -z "$(sudo find "$DEST/current" \( -type l -o ! -user root -o -perm /022 \) -print -quit)"
test "$(sudo stat -c '%F:%a:%U:%G' /etc/mail-manager-owner/owner-verifier.json)" = 'regular file:600:root:root'
sudo test ! -L /etc/mail-manager-owner/owner-verifier.json
KEY_HASH="$(sudo sha256sum /etc/mail-manager-owner/owner-verifier.json)"
for f in owner-review-worker.ts owner-credential.ts owner-review-session.ts owner-review-http.ts owner-review-ui.ts owner-review-plans.ts owner-draft-reader.ts owner-draft-worker.ts owner-login-budget.ts owner-approval-client.ts owner-approval-publisher.ts outbox.ts reviewed-send.ts; do
  git show "$OLD:src/$f" > "$WORK/old"
  sudo cmp "$WORK/old" "$DEST/current/src/$f"
done
for f in package.json package-lock.json; do git show "$OLD:$f" > "$WORK/old"; sudo cmp "$WORK/old" "$DEST/current/$f"; done
for f in "${FILES[@]}"; do
  git show "$NEW:src/$f" > "$WORK/$f"
  /usr/bin/node --input-type=module -e 'import {readFileSync} from "node:fs";import {stripTypeScriptTypes} from "node:module";process.stdout.write(stripTypeScriptTypes(readFileSync(process.argv[1],"utf8"),{mode:"strip"}));' "$WORK/$f" | /usr/bin/node --input-type=module --check
done
check_public_denial(){
  local code
  code="$(curl --noproxy '*' --proto '=https' -sS --max-time 10 -o /dev/null -w '%{http_code}' "$URL/owner/review?draftId=$FIXTURE")"
  case "$code" in 403|404) ;; *) return 1;; esac
}
check_public_denial
curl --noproxy '*' --proto '=https' -fsS --max-time 10 "$URL$META" > "$WORK/before"
wait_private
grep -qi '^referrer-policy: no-referrer' "$WORK/headers"
echo EXACT_EXISTING_PRIVATE_WEB_OK
BACKUP="$(sudo mktemp -d "$DEST/rollback-browser.XXXXXXXX")"
for f in "${FILES[@]}"; do sudo cp -a "$DEST/current/src/$f" "$BACKUP/"; done
printf 'PRIVATE_BROWSER_BACKUP=%s\n' "$BACKUP"
MUTATING=1
sudo systemctl stop "$UNIT"
for f in "${FILES[@]}"; do sudo install -o root -g root -m 0644 "$WORK/$f" "$DEST/current/src/$f"; done
sudo systemctl start "$UNIT"
wait_private
grep -qi '^referrer-policy: same-origin' "$WORK/headers"
grep -qi '^cache-control: no-store' "$WORK/headers"
grep -qi '^content-security-policy:' "$WORK/headers"
grep -qi '^set-cookie: __Host-mail-prelogin=.*Secure; HttpOnly; SameSite=Strict' "$WORK/headers"
test "$(sudo ss -H -ltn 'sport = :18084' | awk '{print $4}')" = 127.0.0.1:18084
# Wrong origin and unauthenticated approval requests must be refused.
for origin in null https://foreign.invalid https://mail-mcp.kairoseth.com; do
  code="$(curl --noproxy '*' -sS --max-time 3 -o /dev/null -w '%{http_code}' -H 'Host: mail-mcp.kairoseth.com' -H "Origin: $origin" -H 'Content-Type: application/x-www-form-urlencoded' --data 'csrf=invalid' http://127.0.0.1:18084/owner/approve)"
  if [ "$origin" = https://mail-mcp.kairoseth.com ]; then test "$code" = 401; else test "$code" = 403; fi
done
echo PRIVATE_WEB_ORIGIN_AND_UNAUTHENTICATED_APPROVAL_DENIED
sudo test ! -e /run/mail-owner-approval.sock
test "$(systemctl show mail-owner-approval.socket -p LoadState --value)" = not-found
test "$(sudo sha256sum /etc/mail-manager-owner/owner-verifier.json)" = "$KEY_HASH"
check_public_denial
curl --noproxy '*' --proto '=https' -fsS --max-time 10 "$URL$META" > "$WORK/after"
cmp "$WORK/before" "$WORK/after"
for s in "${services[@]}"; do systemctl is-active --quiet "$s"; done
COMMITTED=1
echo PRIVATE_BROWSER_HARDENING_DEPLOYED
echo EXISTING_OWNER_KEY_PRESERVED
echo EXISTING_SERVICES_PRESERVED
echo APPROVAL_DISABLED
echo NO_PUBLIC_ROUTE
echo NO_EMAIL_SENT
