// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {EpochFencedPdfLab,initializePdfEpochAnchor,rotatePdfEpochAfterRestore} from '../src/pdf-epoch-fenced-lab.ts';

const fixture=Buffer.from('%PDF-1.7\nSynthetic subprocess fixture only\n%%EOF\n');
const digest=createHash('sha256').update(fixture).digest('hex');
const reference={download_url:'https://fixture.example.test/a?sig=synthetic-secret',file_id:'fixture-id',mime_type:'application/pdf'};
const binding={subject:'synthetic-owner',session:'session-1'};
const review={reviewed:true as const,host:'fixture.example.test',expectedSha256:digest,expiresAt:2000};
const worker=fileURLToPath(new URL('./fixtures/pdf-epoch-worker.ts',import.meta.url));
function setup(){
  const root=mkdtempSync(join(tmpdir(),'mail-pdf-worker-'));
  const a=join(root,'anchor'),l=join(root,'ledger');
  mkdirSync(a,{mode:0o700});mkdirSync(l,{mode:0o700});
  const anchor=join(a,'anchor.sqlite'),ledger=join(l,'ledger.sqlite'),master=randomBytes(32);
  initializePdfEpochAnchor(anchor,master);
  const lab=new EpochFencedPdfLab(anchor,ledger,master,()=>1000);lab.initializeFreshLedger();
  const payload=(r=review)=>({anchor,ledger,master:master.toString('hex'),nonce:lab.issueSynthetic(reference,binding,r),reference,binding,review:r});
  return {root,anchor,ledger,master,lab,payload,cleanup:()=>{lab.close();rmSync(root,{recursive:true,force:true});}};
}
function run(payload:unknown):Promise<{code:number|null;out:string}>{
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['--input-type=module','-e',"import {pathToFileURL} from 'node:url';await import(pathToFileURL(process.argv[1]).href);",worker],{stdio:['pipe','pipe','ignore'],env:{PATH:process.env.PATH??'/usr/bin:/bin',LANG:'C.UTF-8'}});
    let out='',overflow=false;
    const timer=setTimeout(()=>child.kill('SIGKILL'),15000);
    child.stdout.on('data',b=>{out+=String(b);if(out.length>4096){overflow=true;child.kill('SIGKILL');}});
    child.on('error',e=>{clearTimeout(timer);reject(e);});
    child.stdin.on('error',()=>{});
    child.on('close',code=>{clearTimeout(timer);if(overflow)reject(Error('response limit'));else resolve({code,out});});
    child.stdin.end(JSON.stringify(payload));
  });
}
function denied(r:{code:number|null;out:string}){
  assert.equal(r.code,1);assert.deepEqual(JSON.parse(r.out),{error:'PDF synthetic worker rejected.'});
}
test('epoch subprocess returns redacted synthetic digest and rejects replay',async()=>{
  const f=setup();try{
    const p=f.payload(),r=await run(p);
    assert.equal(r.code,0);
    assert.deepEqual(JSON.parse(r.out),{syntheticIntegrityVerified:true,size:fixture.length,sha256:digest,mime:'application/pdf',destinationApproved:false,provenanceVerified:false,bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false});
    for(const secret of [p.master,p.nonce,'synthetic-secret','fixture-id'])assert.ok(!r.out.includes(secret));
    denied(await run(p));
  }finally{f.cleanup();}
});
test('four independent worker processes cannot consume the same authorization twice',async()=>{
  const f=setup();try{
    const p=f.payload(),rs=await Promise.all(Array.from({length:4},()=>run(p)));
    assert.equal(rs.filter(r=>r.code===0).length,1);
    for(const r of rs.filter(r=>r.code!==0))denied(r);
  }finally{f.cleanup();}
});
test('worker rejects restored pre-consumption snapshot after epoch rotation',async()=>{
  const f=setup();try{
    const p=f.payload(),snapshot=join(f.root,'snapshot.sqlite');copyFileSync(f.ledger,snapshot);
    assert.equal((await run(p)).code,0);
    rotatePdfEpochAfterRestore(f.anchor,f.master);copyFileSync(snapshot,f.ledger);
    denied(await run(p));
  }finally{f.cleanup();}
});
test('worker rejects mismatch in bound reference and consumes nonce',async()=>{
  const f=setup();try{
    const p=f.payload();denied(await run({...p,reference:{...reference,file_id:'other'}}));denied(await run(p));
  }finally{f.cleanup();}
});
test('worker rejects expected digest mismatch without reporting actual digest or retrying',async()=>{
  const f=setup();try{
    const p=f.payload({...review,expectedSha256:'b'.repeat(64)});
    denied(await run(p));denied(await run(p));
  }finally{f.cleanup();}
});
test('invalid input or wrong master returns generic denial',async()=>{
  const f=setup();try{
    const p=f.payload();denied(await run({...p,master:randomBytes(32).toString('hex')}));denied(await run({...p,extra:true}));
  }finally{f.cleanup();}
});
