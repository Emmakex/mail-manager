#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Inert phase-16 upgrade preparation for the existing permanent runtime.
# Never creates approvals, modifies live units, starts sockets or sends mail.
set -Eeuo pipefail
umask 077
export LC_ALL=C SYSTEMD_PAGER=cat
test "$#" = 1
REF="$1"
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
BASE=7e298cb19c7529e32701a12ebe64fbbc04545fef
C=/opt/mail-manager-pdf-install-candidate
ROOT=/opt/mail-manager-pdf-storage
REL=$ROOT/current
DEST=/opt/mail-manager-owner-dispatch-candidate
SITE=/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy
G=mail-manager-oauth-gateway.service
O=mail-owner-web.service
SYS=/etc/systemd/system
DROP=99-commercial-pdf-permanent.conf
test "$(id -u)" = 0
test "${SUDO_USER:-}" = ubuntu
test "$(hostname -s)" = kairoseth-devops-01
test "$(cat "$C/commit")" = "$BASE"
test "$(cat "$C/activation-state")" = ACTIVE
test "$(stat -c '%U:%G:%a' "$C")" = root:root:700
test ! -e "$DEST" && test ! -L "$DEST"
test "$(systemctl show "$G" -p WorkingDirectory --value)" = "$REL"
test "$(systemctl show "$O" -p WorkingDirectory --value)" = "$REL"
cmp "$C/config/candidate.caddy" "$SITE"
cmp "$C/config/gateway.conf" "$SYS/$G.d/$DROP"
cmp "$C/owner.conf" "$SYS/$O.d/$DROP"
for u in "$G" "$O" mail-commercial-pdf-intake.socket mail-commercial-pdf-provision.socket mail-commercial-pdf-draft.socket mail-commercial-pdf-provision-recover.timer mail-commercial-pdf-cleanup.timer mail-owner-approval.socket;do
  systemctl is-active --quiet "$u"
done
test -z "$(find "$REL/src" "$REL/ops" \( ! -user root -o -type l -o -perm /022 \) -print -quit)"
REPO="$(pwd -P)"
GIT=(runuser -u ubuntu -- git -C "$REPO")
test "$("${GIT[@]}" rev-parse HEAD)" = "$REF"
"${GIT[@]}" diff --quiet
"${GIT[@]}" diff --cached --quiet
"${GIT[@]}" merge-base --is-ancestor "$BASE" "$REF"
WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT
mkdir "$WORK/release" "$WORK/base" "$WORK/config"
"${GIT[@]}" archive "$REF" src ops package.json package-lock.json | tar --no-same-owner --no-same-permissions -xf - -C "$WORK/release"
"${GIT[@]}" archive "$BASE" src ops package.json package-lock.json | tar --no-same-owner --no-same-permissions -xf - -C "$WORK/base"
test -z "$(find "$WORK/release" -type l -print -quit)"
for name in src ops;do diff -qr "$REL/$name" "$WORK/base/$name";done
for name in package.json package-lock.json;do
  cmp "$REL/$name" "$WORK/base/$name"
  cmp "$REL/$name" "$WORK/release/$name"
done
test "$(readlink "$REL/node_modules")" = /opt/mail-manager-oauth/current/node_modules
for u in mail-owner-attachment-approval.socket mail-owner-attachment-approval@.service mail-owner-dispatch.socket mail-owner-dispatch@.service;do
  while IFS= read -r dir;do
    [ -n "$dir" ] || continue
    test ! -e "$dir/$u" && test ! -L "$dir/$u"
    test ! -e "$dir/$u.d" && test ! -L "$dir/$u.d"
  done < <(systemd-analyze unit-paths)
  cp "$WORK/release/ops/$u.example" "$WORK/config/$u"
done
# Only the approval candidate can be enabled in phase 16.4A. Keep the
# dispatch socket and service disabled until exact self-mailbox pilot setup.
sed -i 's/^Environment=MAIL_OWNER_ATTACHMENT_BROKER_ENABLED=0$/Environment=MAIL_OWNER_ATTACHMENT_BROKER_ENABLED=1/' "$WORK/config/mail-owner-attachment-approval@.service"
grep -Fx 'Environment=MAIL_OWNER_ATTACHMENT_BROKER_ENABLED=1' "$WORK/config/mail-owner-attachment-approval@.service"
grep -Fx 'Environment=MAIL_OWNER_DISPATCH_ENABLED=0' "$WORK/config/mail-owner-dispatch@.service"
cat > "$WORK/config/owner-approval.conf" <<'UNIT'
[Unit]
Requires=mail-owner-attachment-approval.socket
After=mail-owner-attachment-approval.socket
[Service]
Environment=MAIL_OWNER_PDF_MAIL_APPROVAL=1
Environment=MAIL_OWNER_DISPATCH_ENABLED=0
UNIT
HASH="$(sha256sum "$C/config/original.caddy" | cut -d' ' -f1)"
test "$HASH" = 0a8c05fa132e0d203e5eaf61d10bb6d46728b481248dc9f26db0f9e252e6f2e9
python3 -I -B "$WORK/release/ops/owner_edge_commercial_storage.py" "$C/config/original.caddy" "$HASH" "$WORK/config/approval.caddy" --permanent-mail-approval
python3 -I -B "$WORK/release/ops/owner_edge_commercial_storage.py" "$C/config/original.caddy" "$HASH" "$WORK/config/dispatch.caddy" --permanent-mail-dispatch
cp -p "$SITE" "$WORK/config/baseline.caddy"
for p in src/owner-review-worker.ts src/oauth-gateway.ts ops/publish-owner-attachment-approval.ts ops/owner-reviewed-dispatch-worker.ts;do
  /usr/bin/node --check "$WORK/release/$p"
done
printf '%s\n' "$REF" > "$WORK/commit"
printf '%s\n' "$BASE" > "$WORK/base-commit"
STAGED="$(mktemp -d /opt/.mail-owner-dispatch-candidate.XXXXXXXX)"
trap 'rm -rf -- "$WORK" "$STAGED"' EXIT
cp -a "$WORK/release" "$WORK/config" "$WORK/commit" "$WORK/base-commit" "$STAGED/"
chown -R root:root "$STAGED"
chmod 0700 "$STAGED"
mv -T --no-clobber "$STAGED" "$DEST"
test ! -e "$STAGED"
echo OWNER_PHASE16_UPGRADE_STAGED
echo NO_SERVICE_OR_CADDY_CHANGE
echo DISPATCH_DISABLED
echo NO_EMAIL_SENT
