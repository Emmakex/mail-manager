#!/usr/bin/env python3
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Offline hostname-only migration from the certified WireGuard profiles."""
import pathlib
import sys
import owner_wireguard_private_tls as private

OLD=private.HOST
NEW="mail-private.kairoseth.com"

def migrate(original,installed):
    expected=private.candidate(original)
    if installed!=expected:
        raise ValueError("PRIVATE_PROFILE_DRIFT")
    # Change only the TLS hostname and the exact two backend Host headers.
    old_site="https://"+OLD+":"+str(private.PORT)+" {"
    new_site="https://"+NEW+":"+str(private.PORT)+" {"
    if not installed.startswith(old_site+"\n") or installed.count(OLD)!=3:
        raise ValueError("PRIVATE_HOST_INVENTORY_CHANGED")
    if installed.count("header_up Host "+OLD+"\n")!=2:
        raise ValueError("PRIVATE_UPSTREAM_HOST_CHANGED")
    result=installed.replace(old_site,new_site,1).replace("header_up Host "+OLD+"\n","header_up Host "+NEW+"\n")
    if result.count(NEW)!=3 or OLD in result:
        raise ValueError("PRIVATE_HOST_MIGRATION_MISMATCH")
    if result.replace(NEW,OLD)!=installed:
        raise ValueError("NON_HOST_PROFILE_CHANGE")
    return result

def public_deny():
    return NEW+" {\n    log {\n        output discard\n    }\n    respond 404\n}\n"

if __name__=="__main__":
    if len(sys.argv)!=4:
        raise SystemExit("USAGE: original installed output")
    original,installed,out=map(pathlib.Path,sys.argv[1:])
    try:
        candidate=migrate(original.read_text(),installed.read_text())
        with out.open("x") as f:f.write(candidate)
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    print("PRIVATE_HOSTNAME_CANDIDATE_ONLY")
