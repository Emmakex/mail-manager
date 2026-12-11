# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""No external network; real Unix peer/frame and separate Node synthetic worker."""
import os,json,struct,socket,threading,unittest,subprocess,tempfile,hashlib,re
from pathlib import Path
import importlib.util
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("epoch_broker",ROOT/"ops/pdf-epoch-synthetic-broker.py")
broker=importlib.util.module_from_spec(spec);spec.loader.exec_module(broker)
FIXTURE=b"%PDF-1.7\nSynthetic subprocess fixture only\n%%EOF\n"
EXPECTED=hashlib.sha256(FIXTURE).hexdigest()
BOOT="""
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {EpochFencedPdfLab,initializePdfEpochAnchor} from './src/pdf-epoch-fenced-lab.ts';
const root=process.argv[1],a=join(root,'anchor'),l=join(root,'ledger');
mkdirSync(a,{mode:0o700});mkdirSync(l,{mode:0o700});
const anchor=join(a,'anchor.sqlite'),ledger=join(l,'ledger.sqlite'),master=randomBytes(32);
initializePdfEpochAnchor(anchor,master);
const lab=new EpochFencedPdfLab(anchor,ledger,master,()=>1000);
try{
lab.initializeFreshLedger();
const reference={download_url:'https://fixture.example.test/a?sig=synthetic-secret',file_id:'fixture-id',mime_type:'application/pdf'};
const binding={subject:'synthetic-owner',session:'session-1'};
const review={reviewed:true,host:'fixture.example.test',expectedSha256:process.argv[2],expiresAt:2000};
const nonce=lab.issueSynthetic(reference,binding,review);
console.log(JSON.stringify({anchor,ledger,master:master.toString('hex'),nonce,reference,binding,review}));
}finally{lab.close();master.fill(0);}
"""
class EpochBrokerTest(unittest.TestCase):
    def setUp(self):
        if os.getuid()==0:self.skipTest("nonroot Unix peer required")
        self.tmp=tempfile.TemporaryDirectory(prefix="pdf-epoch-broker-")
        self.addCleanup(self.tmp.cleanup)
        self.calls=0
        self.last_worker_failure=None
        self.payload=json.loads(subprocess.run(["node","--input-type=module","-e",BOOT,self.tmp.name,EXPECTED],cwd=ROOT,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,check=True,timeout=15).stdout)
    def worker(self,raw):
        self.calls+=1
        p=subprocess.run(["node","--input-type=module","-e","import {pathToFileURL} from 'node:url';await import(pathToFileURL(process.argv[1]).href);",str(ROOT/"test/fixtures/pdf-epoch-worker.ts")],input=raw,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=15,check=False,cwd=ROOT)
        if p.returncode:
            # Synthetic tests only: fixed classifications, never print raw stderr/input.
            if b"ERR_MODULE_NOT_FOUND" in p.stderr:kind="MODULE_NOT_FOUND"
            elif b"MODULE_NOT_FOUND" in p.stderr:kind="MODULE_NOT_FOUND"
            elif b"ERR_UNSUPPORTED" in p.stderr:kind="UNSUPPORTED_RUNTIME"
            elif b"uv_" in p.stderr or b"c-ares" in p.stderr:kind="RUNTIME_INIT"
            elif p.stdout==b'{"error":"PDF synthetic worker rejected."}':kind="EXPECTED_GENERIC_DENIAL"
            else:kind="OTHER"
            # Only fixed runtime error tokens; never copy stderr or input.
            codes=tuple(sorted(set(x.decode("ascii") for x in re.findall(rb"\b(?:ERR_[A-Z0-9_]{2,64}|EACCES|EPERM|EINVAL|EAFNOSUPPORT|EBADF|ENOENT|EPIPE|EAGAIN)\b",p.stderr[:8192]))))
            self.last_worker_failure=(p.returncode,kind,codes)
            raise ValueError("worker failed")
        if not 0<len(p.stdout)<=4096:raise ValueError("size")
        return json.loads(p.stdout)
    def invoke(self,wire,uid=None,run=None):
        a,b=socket.socketpair()
        def server():
            with a:broker.handle_synthetic(a,os.getuid() if uid is None else uid,run or self.worker)
        t=threading.Thread(target=server);t.start()
        with b:
            b.settimeout(20)
            try:b.sendall(wire);b.shutdown(socket.SHUT_WR)
            except (BrokenPipeError,ConnectionResetError):pass
            data=b""
            try:
                while True:
                    part=b.recv(4096)
                    if not part:break
                    data+=part
                    if len(data)>4100:raise ValueError("limit")
            except ConnectionResetError:pass
        t.join(20);self.assertFalse(t.is_alive())
        if not data:return {"ok":False}
        self.assertEqual(struct.unpack("!I",data[:4])[0],len(data)-4)
        return json.loads(data[4:])
    def wire(self,p=None):
        raw=json.dumps(self.payload if p is None else p,separators=(",",":")).encode()
        return struct.pack("!I",len(raw))+raw
    def test_real_worker_redacted_digest_and_replay(self):
        result=self.invoke(self.wire())
        self.assertEqual(result,{"ok":True,"result":{"syntheticIntegrityVerified":True,"size":len(FIXTURE),"sha256":EXPECTED,"mime":"application/pdf",**{k:False for k in broker._FALSE}}},str(self.last_worker_failure))
        for secret in (self.payload["nonce"],self.payload["master"],"synthetic-secret","fixture-id"):
            self.assertNotIn(secret,json.dumps(result))
        self.assertFalse(self.invoke(self.wire())["ok"])
        self.assertEqual(self.last_worker_failure[:2],(1,"EXPECTED_GENERIC_DENIAL"))
        self.assertEqual(self.calls,2)
    def test_invalid_peer_and_frame_never_call_worker(self):
        for wire,uid in ((self.wire(),os.getuid()+1),(self.wire()+b"x",os.getuid()),(struct.pack("!I",16385),os.getuid()),(struct.pack("!I",100)+b"x",os.getuid())):
            self.assertFalse(self.invoke(wire,uid)["ok"])
        self.assertEqual(self.calls,0)
        self.assertTrue(self.invoke(self.wire())["ok"],str(self.last_worker_failure))
    def test_bound_reference_mismatch_burns_nonce(self):
        p={**self.payload,"reference":{**self.payload["reference"],"file_id":"different"}}
        self.assertFalse(self.invoke(self.wire(p))["ok"])
        self.assertEqual(self.last_worker_failure[:2],(1,"EXPECTED_GENERIC_DENIAL"))
        self.assertFalse(self.invoke(self.wire())["ok"])
        self.assertEqual(self.last_worker_failure[:2],(1,"EXPECTED_GENERIC_DENIAL"))
    def test_invalid_worker_receipts_are_rejected(self):
        good={"syntheticIntegrityVerified":True,"size":len(FIXTURE),"sha256":EXPECTED,"mime":"application/pdf",**{k:False for k in broker._FALSE}}
        for result in ({**good,"bytesRetrieved":True},{**good,"sent":True},{**good,"sha256":"bad"},{**good,"secret":"synthetic-secret"},{**good,"size":True}):
            self.assertFalse(self.invoke(self.wire(),run=lambda raw:result)["ok"])
        self.assertEqual(self.calls,0)
if __name__=="__main__":unittest.main()
