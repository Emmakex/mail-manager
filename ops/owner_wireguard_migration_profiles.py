#!/usr/bin/env python3
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Generate migration artifacts offline; no service, key, DB or live config writes."""
import hashlib
import re
import sys
from pathlib import Path
from importlib.util import spec_from_file_location, module_from_spec

def sibling(name):
    spec=spec_from_file_location(name,Path(__file__).with_name(name+".py"))
    mod=module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

private=sibling("owner_wireguard_private_tls")
edge=sibling("owner_edge_candidate")
ORIGINAL_OPERATOR="ab9420140b5d6d829925c570c08c510db3757010"
RELEASE="/opt/mail-manager-wireguard-release"
SERVICE="mail-wg-owner-private.service"
PRIVATE_SITE="/srv/kairoseth/edge/sites/zz-mail-wireguard-owner.caddy"

def git_blob(data):
    return hashlib.sha1(("blob "+str(len(data))+"\0").encode()+data).hexdigest()

def public_closed(live):
    # First enforce the already certified exact owner matcher and fallback shape.
    private.candidate(live)
    # Derive only the previously reviewed public gateway and deny namespace.
    # Require the old fallback token stream and exact existing log policy.
    closed=(
        edge.HOST+" {\n"
        "    log {\n        output discard\n    }\n"
        "    @owner_namespace path /owner /owner/*\n"
        "    route {\n"
        "        handle @owner_namespace {\n            respond 404\n        }\n"
        "        handle {\n"+
        "\n".join("            "+line for line in edge.GATEWAY.splitlines())+
        "\n        }\n    }\n}\n"
    )
    assert edge.tokens(edge.GATEWAY)==edge.tokens(closed.split("handle {",1)[1])[:-3],"PUBLIC_GATEWAY_MISMATCH"
    assert ".mail-owner-web.sock" not in closed and "remote_ip" not in closed
    return closed

def patched_operator(data):
    if git_blob(data)!=ORIGINAL_OPERATOR:
        raise ValueError("INSTALLED_OPERATOR_HASH_MISMATCH")
    src=data.decode("utf-8")
    anchor='  # Remove ingress before stopping service. Never reset data or reuse a reservation.\n  idle\n'
    if src.count(anchor)!=1:
        raise ValueError("COMMERCIAL_DISABLE_ANCHOR_MISMATCH")
    # Block boot/restart before stopping the unit. Do not remove any
    # credentials, review/approval records, reservations or audit logs.
    block=f'''  # WireGuard migration: revoke the private ingress before disabling dispatch.
  WG_RELEASE={RELEASE}
  test "$(stat -c '%U:%G:%a' "$WG_RELEASE")" = root:root:700
  test -f "$WG_RELEASE/access-state" && test ! -L "$WG_RELEASE/access-state"
  case "$(cat "$WG_RELEASE/access-state")" in ACTIVE|BLOCKED) ;; *) exit 1;; esac
  wg_tmp="$(mktemp "$WG_RELEASE/.access-state.XXXXXXXX")"
  printf '%s\\n' BLOCKED > "$wg_tmp"
  mv -T "$wg_tmp" "$WG_RELEASE/access-state"
  systemctl disable --now {SERVICE}
  if systemctl is-active --quiet {SERVICE}; then exit 1; fi
  if ip link show wg-mail-owner >/dev/null 2>&1; then exit 1; fi
  absent {PRIVATE_SITE}
  if nft list table inet mail_wg_owner_private >/dev/null 2>&1; then exit 1; fi
  test -z "$(iptables-save | grep mail-wg-owner-private || true)"
  test -z "$(ss -H -lun 'sport = :51820')"
  idle
'''
    return src.replace(anchor,anchor+block)

def build(dispatch,approval,operator,out):
    d,a=dispatch.read_text(),approval.read_text()
    public_d,public_a=public_closed(d),public_closed(a)
    if public_d!=public_a:
        raise ValueError("CLOSED_PROFILE_MISMATCH")
    private_d=private.candidate(d)
    private_a=private.candidate(a)
    if not re.search(r"(?:^|\s)/owner/dispatch-review(?:\s|$)",private_d) or not re.search(r"(?:^|\s)/owner/dispatch(?:\s|$)",private_d):
        raise ValueError("DISPATCH_PROFILE_MISSING")
    if re.search(r"(?:^|\s)/owner/dispatch(?:-review)?(?:\s|$)",private_a):
        raise ValueError("APPROVAL_PROFILE_CONTAINS_DISPATCH")
    files={"public.closed.caddy":public_d,"private.dispatch.caddy":private_d,
           "private.approval.caddy":private_a,"operator.private.sh":patched_operator(operator.read_bytes())}
    for name,value in files.items():
        with (out/name).open("x") as f:f.write(value)
    print("PUBLIC_OWNER_NAMESPACE_DENY_CANDIDATE")
    print("PRIVATE_APPROVAL_AND_DISPATCH_PROFILES_SEPARATED")
    print("EXACT_COMMERCIAL_DISABLE_HOOK_CANDIDATE")

if __name__=="__main__":
    if len(sys.argv)!=5:raise SystemExit("USAGE: dispatch approval operator output-dir")
    build(*map(Path,sys.argv[1:]))
