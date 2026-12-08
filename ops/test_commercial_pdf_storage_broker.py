# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import importlib.util,json,os,socket,struct,sys,threading,unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("broker",Path(__file__).with_name("commercial-pdf-storage-broker.py"))
broker=importlib.util.module_from_spec(spec);spec.loader.exec_module(broker)
class BrokerTest(unittest.TestCase):
    def exchange(self,owner_uid,argv):
        a,b=socket.socketpair()
        with a,b:
            def work():
                try:broker.handle(a,owner_uid,argv,os.getcwd())
                finally:a.close()
            t=threading.Thread(target=work);t.start()
            try:
                b.settimeout(5)
                # Unauthorized peers must be rejected before reading any request.
                # Sending after the broker closes races with the intended denial.
                if owner_uid==os.getuid():b.sendall(struct.pack("!I",2)+b"{}")
                data=b""
                while True:
                    part=b.recv(4096)
                    if not part:break
                    data+=part
                self.assertGreaterEqual(len(data),5)
                self.assertEqual(struct.unpack("!I",data[:4])[0],len(data)-4)
                return json.loads(data[4:])
            finally:b.close();t.join(15)
    @unittest.skipIf(os.getuid()==0,"non-root CI required")
    def test_exact_peer_and_storage_only_receipt(self):
        result={"reviewId":"a"*64,"draftId":"synthetic","draftDigest":"b"*64,"attachment":{},"expiresAt":1,"attachmentStored":True,"approvalCreated":False,"sent":False}
        argv=[sys.executable,"-c","import sys;sys.stdin.buffer.read();print(sys.argv[1])",json.dumps(result)]
        self.assertEqual(self.exchange(os.getuid(),argv),{"ok":True,"result":result})
        self.assertFalse(self.exchange(os.getuid()+1,argv)["ok"])
        self.assertFalse(self.exchange(os.getuid(),argv[:-1]+[json.dumps(dict(result,sent=True))])["ok"])
if __name__=="__main__":unittest.main()
