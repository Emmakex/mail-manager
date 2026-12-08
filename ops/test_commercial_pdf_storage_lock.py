# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import importlib.util,os,tempfile,unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("lock",Path(__file__).with_name("commercial-pdf-storage-lock.py"))
lock=importlib.util.module_from_spec(spec);spec.loader.exec_module(lock)
@unittest.skipIf(os.getuid()==0,"non-root CI required")
class LockTest(unittest.TestCase):
    def test_exclusive_and_released(self):
        with tempfile.TemporaryDirectory() as d:
            with lock.storage_lock(d):
                with self.assertRaises(BlockingIOError):
                    with lock.storage_lock(d):self.fail("overlap")
            with lock.storage_lock(d):pass
    def test_unsafe_lock_denied(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/"storage.lock"
            p.symlink_to("/dev/null")
            with self.assertRaises(OSError):
                with lock.storage_lock(d):self.fail("symlink accepted")
if __name__=="__main__":unittest.main()
