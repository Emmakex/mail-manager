# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Shared nonblocking local CRM process lock. Never unlink the lock inode."""
import fcntl
import os
import stat
from contextlib import contextmanager

LOCK="/run/mail-crm-execution/queue.lock"

class ExecutionBusy(BlockingIOError):
    pass

@contextmanager
def execution_lock(path=LOCK):
    parent=os.lstat(os.path.dirname(path))
    if (not stat.S_ISDIR(parent.st_mode) or parent.st_uid!=os.getuid()
            or parent.st_mode & 0o077):
        raise ValueError("Unsafe CRM lock directory")
    fd=os.open(path,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW|os.O_CLOEXEC|os.O_NONBLOCK,0o600)
    try:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.getuid() or s.st_mode & 0o077 or s.st_nlink!=1:
            raise ValueError("Unsafe CRM lock")
        try:
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise ExecutionBusy("CRM execution busy") from exc
        yield
    finally:
        os.close(fd)
