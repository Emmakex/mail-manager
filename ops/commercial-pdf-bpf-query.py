# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Read-only Linux BPF_PROG_QUERY for one fixed job or isolated diagnostic slice.
No BPF loading, attaching, removal, network traffic or arbitrary syscall arguments.
"""
import ctypes
import os
import platform
import re
import sys

# Linux UAPI: BPF_PROG_QUERY=16; BPF_CGROUP_INET_{INGRESS,EGRESS}=0,1;
# BPF_F_QUERY_EFFECTIVE=1. Use the backwards-compatible first 32 bytes
# of union bpf_attr.query, with the pointer naturally aligned at offset 16.
class Query(ctypes.Structure):
    _fields_ = [
        ("target_fd", ctypes.c_uint32),
        ("attach_type", ctypes.c_uint32),
        ("query_flags", ctypes.c_uint32),
        ("attach_flags", ctypes.c_uint32),
        ("prog_ids", ctypes.c_uint64),
        ("prog_cnt", ctypes.c_uint32),
        ("padding", ctypes.c_uint32),
    ]


def syscall_number():
    if ctypes.sizeof(ctypes.c_void_p) != 8 or sys.byteorder != "little":
        raise RuntimeError("unsupported ABI")
    nr = {"x86_64": 321, "aarch64": 280}.get(platform.machine())
    if nr is None or ctypes.sizeof(Query) != 32 or Query.prog_ids.offset != 16 or Query.prog_cnt.offset != 24:
        raise RuntimeError("unsupported ABI")
    return nr


def query(fd, attach_type, effective):
    ids = (ctypes.c_uint32 * 256)()
    attr = Query(fd, attach_type, int(effective), 0, ctypes.addressof(ids), len(ids), 0)
    libc = ctypes.CDLL(None, use_errno=True)
    libc.syscall.restype = ctypes.c_long
    result = libc.syscall(ctypes.c_long(syscall_number()), ctypes.c_int(16),
                          ctypes.byref(attr), ctypes.c_uint(ctypes.sizeof(attr)))
    if result != 0:
        raise OSError(ctypes.get_errno(), "BPF_PROG_QUERY")
    if not 0 <= attr.prog_cnt <= len(ids):
        raise RuntimeError("invalid count")
    values = tuple(ids[:attr.prog_cnt])
    if any(v <= 0 for v in values) or len(set(values)) != len(values):
        raise RuntimeError("invalid IDs")
    return set(values)


def verify(fd, inspect=query):
    for direction in (0, 1):
        direct = inspect(fd, direction, False)
        effective = inspect(fd, direction, True)
        if not direct or not direct.issubset(effective):
            raise RuntimeError("missing effective direct program")


def main():
    if os.getuid() != 0:
        raise RuntimeError("root required")
    if sys.argv[1:] == ["--job"]:
        slice_name = "mailpdfjob.slice"
    elif len(sys.argv) == 3 and sys.argv[1] == "--diagnostic" and re.fullmatch(r"mailpdfdiag[0-9]{10}\.slice", sys.argv[2]):
        slice_name = sys.argv[2]
    else:
        raise RuntimeError("invalid target")
    # Open only the fixed cgroup directory or the narrowly named synthetic one.
    fd = os.open("/sys/fs/cgroup/" + slice_name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        verify(fd)
    finally:
        os.close(fd)
    print("COMMERCIAL_BPF_DIRECT_AND_EFFECTIVE_OK")


if __name__ == "__main__":
    try:
        main()
    except OSError as exc:
        # Fixed stage and numeric errno only. No path, IDs or secret material.
        sys.exit("COMMERCIAL_BPF_KERNEL_QUERY_FAILED errno=" + str(exc.errno))
    except Exception:
        sys.exit("COMMERCIAL_BPF_KERNEL_QUERY_DENIED")
