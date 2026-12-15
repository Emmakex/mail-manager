# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import importlib.util
import os
import socket
import struct
import threading
import unittest
import json
from pathlib import Path
spec=importlib.util.spec_from_file_location("owner_broker",Path(__file__).with_name("owner-approval-broker.py"))
broker=importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)
class BrokerTests(unittest.TestCase):
    def run_frame(self,frame,uid,denied=False):
        calls=[]
        a,b=socket.socketpair()
        def publish(raw):
            calls.append(raw)
            return {"approved":True,"sent":False}
        def serve():
            with b:broker.handle(b,uid,publish)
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
        t.join(5)
        self.assertFalse(t.is_alive())
        if denied and len(output)<4:return {"ok":False},calls
        if denied and struct.unpack("!I",output[:4])[0]!=len(output)-4:return {"ok":False},calls
        self.assertEqual(struct.unpack("!I",output[:4])[0],len(output)-4)
        return json.loads(output[4:]),calls
    @unittest.skipIf(os.getuid()==0,"root peer is deliberately rejected")
    def test_exact_peer_and_frame(self):
        data=b'{"fixture":true}'
        result,calls=self.run_frame(struct.pack("!I",len(data))+data,os.getuid())
        self.assertTrue(result["ok"]);self.assertEqual(calls,[data])
    def test_wrong_peer_denied(self):
        result,calls=self.run_frame(struct.pack("!I",2)+b"{}",os.getuid()+1,denied=True)
        self.assertFalse(result["ok"]);self.assertEqual(calls,[])
    @unittest.skipIf(os.getuid()==0,"root peer is deliberately rejected")
    def test_invalid_frames_denied(self):
        for frame in (struct.pack("!I",4097),struct.pack("!I",3)+b"{}",struct.pack("!I",2)+b"{}x"):
            with self.subTest(frame=frame):
                result,calls=self.run_frame(frame,os.getuid(),denied=True)
                self.assertFalse(result["ok"]);self.assertEqual(calls,[])
class ReplyDispatchFlagTests(unittest.TestCase):
    def test_operator_flag_defaults_off_and_rejects_noncommercial(self):
        spec=importlib.util.spec_from_file_location("dispatch_broker",Path(__file__).with_name("owner-reviewed-dispatch-broker.py"))
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        flag=module.reply_dispatch_flag
        self.assertEqual(flag({}),"0")
        self.assertEqual(flag({"MAIL_OWNER_REPLY_DISPATCH_ENABLED":"0"}),"0")
        self.assertEqual(flag({"MAIL_OWNER_REPLY_DISPATCH_ENABLED":"1","MAIL_OWNER_DISPATCH_PROFILE":"commercial-reviewed"}),"1")
        for env in ({"MAIL_OWNER_REPLY_DISPATCH_ENABLED":"1"},
                    {"MAIL_OWNER_REPLY_DISPATCH_ENABLED":"1","MAIL_OWNER_DISPATCH_PROFILE":"internal-pilot"},
                    {"MAIL_OWNER_REPLY_DISPATCH_ENABLED":"true","MAIL_OWNER_DISPATCH_PROFILE":"commercial-reviewed"}):
            with self.assertRaises(ValueError):flag(env)
if __name__=="__main__":unittest.main()

