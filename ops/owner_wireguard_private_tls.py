#!/usr/bin/env python3
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Offline candidate for a dedicated owner-only Caddy TLS listener.
Never install or reload this candidate. No secrets or live addresses in output.
"""
import ipaddress
import re
import sys
from pathlib import Path

HOST = "mail-mcp.kairoseth.com"
PEER = "10.77.18.2/32"
PORT = 18443

def candidate(live):
    lines = live.splitlines(keepends=True)
    if not lines or lines[0].strip() != HOST + " {" or lines[-1].strip() != "}":
        raise ValueError("UNEXPECTED_VHOST_ENVELOPE")
    # Require exactly two existing identical single public /32s, one inside
    # each of the already deployed owner GET/POST matchers.
    ips = re.findall(r"(?m)^[ \t]*remote_ip ([0-9.]+)/32[ \t]*$", live)
    if len(ips) != 2 or ips[0] != ips[1] or not ipaddress.IPv4Address(ips[0]).is_global:
        raise ValueError("UNEXPECTED_PUBLIC_PEER_PROFILE")
    for matcher, method in (("owner_review_get", "GET"), ("owner_review_post", "POST")):
        pattern = r"(?m)^([ \t]*)@" + matcher + r" \{\n((?:[ \t]+[^\n]+\n){3})\1\}$"
        matches = list(re.finditer(pattern, live))
        if len(matches) != 1:
            raise ValueError("MATCHER_SHAPE_CHANGED")
        parts = [s.strip() for s in matches[0].group(2).splitlines()]
        paths = [s for s in parts if s.startswith("path ")]
        if len(paths) != 1 or any(not p.startswith("/owner/") or "*" in p for p in paths[0].split()[1:]):
            raise ValueError("OWNER_PATHS_REQUIRED")
        if set(parts) != {"method " + method, "remote_ip " + ips[0] + "/32", paths[0]}:
            raise ValueError("MATCHER_SHAPE_CHANGED")
    # The previously reviewed public fallback must be removed in the private
    # listener only, leaving the public site byte-for-byte unchanged.
    pattern = (r"(?m)^([ \t]*)handle \{\n"
               r"[ \t]+reverse_proxy unix//etc/caddy/sites/\.mail-manager-gateway\.sock \{\n"
               r"[ \t]+header_up Host mail-mcp\.kairoseth\.com\n"
               r"[ \t]+header_up -Forwarded\n"
               r"[ \t]+header_up -X-Forwarded-For\n"
               r"[ \t]+header_up -X-Forwarded-Host\n"
               r"[ \t]+header_up -X-Forwarded-Proto\n"
               r"[ \t]+\}\n\1\}")
    if len(list(re.finditer(pattern, live))) != 1:
        raise ValueError("GATEWAY_FALLBACK_SHAPE_CHANGED")
    out = re.sub(pattern, lambda m: m[1]+"handle {\n"+m[1]+"    respond 404\n"+m[1]+"}", live)
    out = out.replace("remote_ip "+ips[0]+"/32", "remote_ip "+PEER)
    out = out.replace(HOST+" {", "https://"+HOST+":"+str(PORT)+" {", 1)
    if out.count("remote_ip "+PEER) != 2:
        raise ValueError("PEER_REWRITE_MISMATCH")
    if ".mail-manager-gateway.sock" in out or out.count("reverse_proxy unix//etc/caddy/sites/.mail-owner-web.sock") != 2:
        raise ValueError("UNEXPECTED_UPSTREAM")
    if not re.search(r"log\s*\{\s*output discard\s*\}", out):
        raise ValueError("DISCARD_LOG_REQUIRED")
    return out

if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("USAGE: live output")
    try:
        out = candidate(Path(sys.argv[1]).read_text())
        with open(sys.argv[2], "x") as f:
            f.write(out)
    except ValueError as e:
        raise SystemExit(str(e)) from None
    print("PRIVATE_OWNER_TLS_CANDIDATE_ONLY")
