# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import importlib.util,os,socket,struct,threading,unittest,json
from pathlib import Path
spec=importlib.util.spec_from_file_location("pdf_broker",Path(__file__).with_name("pdf-digest-broker.py"))
broker=importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)
class BrokerTests(unittest.TestCase):
    def invoke(self,wire,uid,result):
        a,b=socket.socketpair()
        calls=[]
        def run(raw):
            calls.append(raw)
            return result
        def serve():
            with a:broker.handle(a,uid,run)
        t=threading.Thread(target=serve)
        t.start()
        with b:
            b.settimeout(4)
            try:b.sendall(wire);b.shutdown(socket.SHUT_WR)
            except (BrokenPipeError,ConnectionResetError):pass
            data=b""
            try:
                while True:
                    part=b.recv(4096)
                    if not part:break
                    data+=part
            except ConnectionResetError:pass
        t.join(5)
        self.assertFalse(t.is_alive())
        if not data:return None,calls
        self.assertEqual(struct.unpack("!I",data[:4])[0],len(data)-4)
        return json.loads(data[4:]),calls
    def test_exact_peer_frame_and_metadata(self):
        if os.getuid()==0:self.skipTest("nonroot fixture required")
        raw=b'{"download_url":"https://files.example.invalid/a?sig=fixture"}'
        wire=struct.pack("!I",len(raw))+raw
        good=dict(size=42,sha256="a"*64,mime="application/pdf",bytesRetrieved=True,attachmentStored=False,approvalCreated=False,sent=False)
        reply,calls=self.invoke(wire,os.getuid(),good)
        self.assertEqual(reply,dict(ok=True,result=good))
        self.assertEqual(calls,[raw])
        for bad in [wire+b"x",struct.pack("!I",16385),struct.pack("!I",100)+raw]:
            reply,calls=self.invoke(bad,os.getuid(),good)
            self.assertFalse(calls)
            self.assertFalse((reply or {}).get("ok",False))
        reply,calls=self.invoke(wire,os.getuid()+1,good)
        self.assertFalse(calls)
        self.assertFalse((reply or {}).get("ok",False))
        reply,calls=self.invoke(wire,os.getuid(),dict(good,attachmentStored=True))
        self.assertFalse(reply["ok"])
        self.assertEqual(calls,[raw])
    def test_disabled_gate_without_subprocess(self):
        from unittest.mock import patch
        with patch.dict(os.environ,{"MAIL_PDF_DIGEST_ENABLED":"0"}),patch.object(broker.subprocess,"run") as run:
            with self.assertRaises(ValueError):broker.run_live(b"fixture")
            run.assert_not_called()
if __name__=="__main__":unittest.main()
