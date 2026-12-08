# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Shared exclusive lock for commercial storage and expiry cleanup."""
import contextlib,fcntl,os,stat
from pathlib import Path
@contextlib.contextmanager
def storage_lock(state):
    uid=os.getuid()
    state=Path(state)
    info=state.lstat()
    if uid<=0 or not stat.S_ISDIR(info.st_mode) or info.st_uid!=uid or stat.S_IMODE(info.st_mode)!=0o700:
        raise ValueError("state")
    fd=os.open(state/"storage.lock",os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_NONBLOCK,0o600)
    try:
        info=os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid!=uid or info.st_nlink!=1 or stat.S_IMODE(info.st_mode)!=0o600:
            raise ValueError("lock")
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)
