# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import importlib.util
import json
import os
import socket
import struct
import threading
import unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("permanent_broker",Path(__file__).with_name("commercial-pdf-permanent-broker.py"))
broker=importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)
class BrokerTests(unittest.TestCase):
    def exchange(self,frame,uid,bad_receipt=False,denied=False):
        calls=[]
        a,b=socket.socketpair()
        def provision(raw):
            calls.append(raw)
            return {"reviewId":"a"*64,"expiresAt":100000,"workerReady":True,
                    "attachmentStored":False,"approvalCreated":False,"sent":bad_receipt}
        def serve():
            with b:broker.handle(b,uid,provision)
        t=threading.Thread(target=serve)
        with a:
            a.settimeout(5)
            a.sendall(frame);a.shutdown(socket.SHUT_WR)
            t.start()
            output=b""
            while True:
                try:data=a.recv(4096)
                except ConnectionResetError:
                    if not denied:raise
                    break
                if not data:break
                output+=data
        t.join(5);self.assertFalse(t.is_alive())
        if denied and len(output)<4:return {"ok":False},calls
        if denied and struct.unpack("!I",output[:4])[0]!=len(output)-4:return {"ok":False},calls
        self.assertEqual(struct.unpack("!I",output[:4])[0],len(output)-4)
        return json.loads(output[4:]),calls
    @unittest.skipIf(os.getuid()==0,"root peer deliberately rejected")
    def test_exact_owner_frame_and_receipt(self):
        raw=b'{"fixture":true}'
        result,calls=self.exchange(struct.pack("!I",len(raw))+raw,os.getuid())
        self.assertTrue(result["ok"]);self.assertEqual(calls,[raw])
        self.assertFalse(result["result"]["sent"])
    def test_wrong_and_root_peers_denied(self):
        for uid in (0,os.getuid()+1):
            result,calls=self.exchange(struct.pack("!I",2)+b"{}",uid,denied=True)
            self.assertFalse(result["ok"]);self.assertEqual(calls,[])
    @unittest.skipIf(os.getuid()==0,"root peer deliberately rejected")
    def test_invalid_frames_never_dispatch(self):
        for raw in (struct.pack("!I",4097),struct.pack("!I",3)+b"{}",struct.pack("!I",2)+b"{}x"):
            with self.subTest(raw=raw):
                result,calls=self.exchange(raw,os.getuid(),denied=True)
                self.assertFalse(result["ok"]);self.assertEqual(calls,[])
    @unittest.skipIf(os.getuid()==0,"root peer deliberately rejected")
    def test_receipt_claiming_send_rejected(self):
        result,calls=self.exchange(struct.pack("!I",2)+b"{}",os.getuid(),bad_receipt=True)
        self.assertFalse(result["ok"]);self.assertEqual(calls,[b"{}"])
if __name__=="__main__":unittest.main()
