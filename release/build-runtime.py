#!/usr/bin/env python3
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Offline source parity and deterministic runtime archive. Never deploys."""
import argparse
import hashlib
import io
import json
import os
import re
import stat
import tarfile
from pathlib import Path, PurePosixPath

MANIFEST = Path(__file__).with_name("runtime-manifest.json")

def inventory():
    raw = json.loads(MANIFEST.read_text())
    if raw["schema"] != 1 or raw["profile"] != "post-pilot-approval-only":
        raise ValueError("unexpected release profile")
    entries = raw["files"]
    names = [e["path"] for e in entries]
    if names != sorted(set(names)) or set(names) & set(raw["excluded"]):
        raise ValueError("invalid inventory")
    for e in entries:
        name = e["path"]
        p = PurePosixPath(name)
        if (p.is_absolute() or str(p) != name or ".." in p.parts or
            not (name.startswith(("src/", "ops/")) or name in ("package.json", "package-lock.json")) or
            not re.fullmatch(r"[a-f0-9]{40}", e["gitBlob"]) or e["mode"] not in ("100644", "100755")):
            raise ValueError("invalid entry")
    return entries

def read_exact(root, entry):
    p = root
    for part in PurePosixPath(entry["path"]).parts[:-1]:
        p = p / part
        if not stat.S_ISDIR(p.lstat().st_mode):
            raise ValueError("nonregular directory: " + entry["path"])
    p = root / entry["path"]
    fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        s = os.fstat(f.fileno())
        if not stat.S_ISREG(s.st_mode) or s.st_size > 16 * 1024 * 1024:
            raise ValueError("nonregular or oversized: " + entry["path"])
        data = f.read(s.st_size + 1)
        if len(data) != s.st_size:
            raise ValueError("size changed: " + entry["path"])
    digest = hashlib.sha1(("blob %d\0" % len(data)).encode() + data).hexdigest()
    if digest != entry["gitBlob"]:
        raise ValueError("source mismatch: " + entry["path"])
    return data

def verify(root):
    if not stat.S_ISDIR(root.lstat().st_mode):
        raise ValueError("root must be a real directory")
    entries = inventory()
    for entry in entries:
        read_exact(root, entry)
    print("RUNTIME_SOURCE_PARITY_OK", len(entries))
    return entries

def build(root, output):
    entries = verify(root)
    # Exclusive creation; no replacement of existing archives, no network,
    # no private configuration, no node_modules, no install or activation.
    with output.open("xb") as f:
        with tarfile.open(fileobj=f, mode="w", format=tarfile.USTAR_FORMAT) as tar:
            for entry in entries:
                data = read_exact(root, entry)
                item = tarfile.TarInfo(entry["path"])
                item.size = len(data)
                item.mode = int(entry["mode"], 8) & 0o777
                item.mtime = 0
                item.uid = item.gid = 0
                item.uname = item.gname = "root"
                tar.addfile(item, io.BytesIO(data))
    with output.open("rb") as f:
        print("ARCHIVE_SHA256", hashlib.file_digest(f, "sha256").hexdigest())

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--archive", type=Path)
    args = parser.parse_args()
    if args.archive is None:
        verify(args.root)
    else:
        build(args.root, args.archive)

if __name__ == "__main__":
    main()
