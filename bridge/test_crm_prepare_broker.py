# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import json
import os
import socket
import struct
import tempfile
import threading
import unittest
from contextlib import nullcontext
from pathlib import Path
from crm_execution_lock import execution_lock
from crm_prepare_broker import handle

class ExecutionLockTest(unittest.TestCase):
    def test_shared_nonblocking_lock_and_release(self):
        with tempfile.TemporaryDirectory() as d:
            p=str(Path(d)/"queue.lock")
            with execution_lock(p):
                with self.assertRaises(BlockingIOError):
                    with execution_lock(p):self.fail("Concurrent lock")
            with execution_lock(p):pass
            self.assertTrue(Path(p).is_file())
    def test_symlink_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/"queue.lock";p.symlink_to("/dev/null")
            with self.assertRaises(OSError):
                with execution_lock(str(p)):pass

class PrepareSocketTest(unittest.TestCase):
    def call(self,raw,uid=None,extra=b""):
        a,b=socket.socketpair()
        calls=[]
        def prepare(value):
            calls.append(value);return {"fixture":True}
        def serve():
            with b:handle(b,prepare,os.getuid() if uid is None else uid,lock=nullcontext)
        th=threading.Thread(target=serve);th.start()
        with a:
            try:a.sendall(struct.pack("!I",len(raw))+raw+extra);a.shutdown(socket.SHUT_WR)
            except BrokenPipeError:pass
            result=bytearray()
            try:
                while True:
                    p=a.recv(4096)
                    if not p:break
                    result.extend(p)
            except ConnectionResetError:pass
        th.join(5);self.assertFalse(th.is_alive())
        return (json.loads(result[4:]) if result else None),calls
    def test_exact_input_and_denials(self):
        good={"brand":"kairoseth","outreach":"OUT-0099","snapshot":"a"*64}
        raw=json.dumps(good).encode()
        response,calls=self.call(raw);self.assertTrue(response["ok"]);self.assertEqual(calls,[good])
        for bad,uid,extra in [(raw,os.getuid()+1,b""),(raw,None,b"x"),
            (json.dumps(dict(good,body="unsafe")).encode(),None,b""),
            (raw.replace(b'"brand":',b'"brand":"fliparas","brand":'),None,b""),
            (b"x"*4097,None,b"")]:
            result,calls=self.call(bad,uid,extra)
            self.assertEqual(calls,[])
            if result:self.assertFalse(result["ok"])
