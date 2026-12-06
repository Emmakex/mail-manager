// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,chmodSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {DurablePdfReviewLab,initializeDurablePdfLab} from '../src/pdf-durable-review-lab.ts';

const pdf={download_url:'https://fixture.example.test/a?sig=synthetic-secret',file_id:'fixture-id',file_name:'fixture.pdf',mime_type:'application/pdf'};
const binding={subject:'synthetic-owner',session:'session-1'};
const review={reviewed:true as const,host:'fixture.example.test',expectedSha256:'a'.repeat(64),expiresAt:2000};
const deny=/^Error: PDF durable laboratory review rejected\.$/;
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'mail-pdf-lab-')),path=join(dir,'ledger.sqlite'),key=randomBytes(32);
  initializeDurablePdfLab(path,key);
  return {path,key,dir,open:(clock:()=>number=()=>1000)=>new DurablePdfReviewLab(path,key,clock),cleanup:()=>rmSync(dir,{recursive:true,force:true})};
}
test('durable review survives reopen; consumed nonce cannot replay',()=>{
  const f=fixture();try{
    let lab=f.open();const id=lab.issueSynthetic(pdf,binding,review);lab.close();
    lab=f.open();assert.deepEqual(lab.consumeSynthetic(id,pdf,binding,review),{labMatch:true,destinationApproved:false,provenanceVerified:false,bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false});lab.close();
    lab=f.open();assert.throws(()=>lab.consumeSynthetic(id,pdf,binding,review),deny);lab.close();
    const disk=readFileSync(f.path).toString('latin1');
    for(const secret of ['synthetic-secret','fixture-id','fixture.pdf','synthetic-owner','session-1',id,pdf.download_url,review.expectedSha256])assert.ok(!disk.includes(secret));
  }finally{f.cleanup();}
});
test('bad reference, identity, digest or expiry attempt burns nonce durably',()=>{
  const f=fixture();try{
    for(const [p,b,r] of [[{...pdf,download_url:'https://fixture.example.test/b'},binding,review],[pdf,{...binding,session:'other'},review],[pdf,{...binding,subject:'other'},review],[pdf,binding,{...review,expectedSha256:'b'.repeat(64)}],[pdf,binding,{...review,expiresAt:3000}]] as const){
      let lab=f.open();const id=lab.issueSynthetic(pdf,binding,review);
      assert.throws(()=>lab.consumeSynthetic(id,p,b,r),deny);lab.close();
      lab=f.open();assert.throws(()=>lab.consumeSynthetic(id,pdf,binding,review),deny);lab.close();
    }
  }finally{f.cleanup();}
});
test('live hosts, suffix lookalikes, non-PDF and excessive TTL denied',()=>{
  const f=fixture();try{const lab=f.open();
    assert.throws(()=>lab.issueSynthetic({...pdf,download_url:'https://files.example.com/a'},binding,{...review,host:'files.example.com'}),deny);
    assert.throws(()=>lab.issueSynthetic({...pdf,download_url:'https://fixture.example.test.evil.test/a'},binding,review),deny);
    assert.throws(()=>lab.issueSynthetic({...pdf,mime_type:undefined},binding,review),deny);
    assert.throws(()=>lab.issueSynthetic(pdf,binding,{...review,expiresAt:901001}),deny);
    lab.close();
  }finally{f.cleanup();}
});
test('expiry and persisted clock high water mark survive restart',()=>{
  const f=fixture();try{
    let lab=f.open();const id=lab.issueSynthetic(pdf,binding,review);lab.close();
    lab=f.open(()=>1500);const second=lab.issueSynthetic(pdf,binding,review);lab.close();
    lab=f.open(()=>1400);assert.throws(()=>lab.consumeSynthetic(id,pdf,binding,review),deny);lab.close();
    lab=f.open(()=>2000);assert.throws(()=>lab.consumeSynthetic(second,pdf,binding,review),deny);lab.close();
    lab=f.open(()=>2001);assert.throws(()=>lab.consumeSynthetic(id,pdf,binding,review),deny);lab.close();
  }finally{f.cleanup();}
});
test('wrong key, missing ledger, repeated initialization, symlink and unsafe permissions denied',()=>{
  const f=fixture();try{
    assert.throws(()=>new DurablePdfReviewLab(f.path,randomBytes(32)),deny);
    assert.throws(()=>new DurablePdfReviewLab(join(f.dir,'missing.sqlite'),f.key),deny);
    assert.throws(()=>initializeDurablePdfLab(f.path,f.key),deny);
    const link=join(f.dir,'link.sqlite');symlinkSync(f.path,link);assert.throws(()=>new DurablePdfReviewLab(link,f.key),deny);
    chmodSync(f.path,0o644);assert.throws(()=>new DurablePdfReviewLab(f.path,f.key),deny);
  }finally{f.cleanup();}
});
test('capacity bounded across reopen and expired entries reclaimed',()=>{
  const f=fixture();try{
    let lab=f.open();for(let i=0;i<128;i++)lab.issueSynthetic(pdf,binding,review);lab.close();
    lab=f.open();assert.throws(()=>lab.issueSynthetic(pdf,binding,review),deny);lab.close();
    lab=f.open(()=>2000);assert.match(lab.issueSynthetic(pdf,binding,{...review,expiresAt:3000}),/^[a-f0-9]{64}$/);lab.close();
  }finally{f.cleanup();}
});
test('independent processes consume one nonce at most once',async()=>{
  const f=fixture();try{
    const lab=f.open(),id=lab.issueSynthetic(pdf,binding,review);lab.close();
    const url=new URL('../src/pdf-durable-review-lab.ts',import.meta.url).href;
    // All process inputs are synthetic; never use argv for real keys or references.
    const script=`import {DurablePdfReviewLab} from ${JSON.stringify(url)};
      const [path,key,id]=process.argv.slice(1);
      const lab=new DurablePdfReviewLab(path,Buffer.from(key,'hex'),()=>1000);
      try{lab.consumeSynthetic(id,${JSON.stringify(pdf)},${JSON.stringify(binding)},${JSON.stringify(review)});process.stdout.write('MATCH');}
      catch{process.stdout.write('DENIED');}finally{lab.close();}`;
    const run=promisify(execFile);
    const results=await Promise.all(Array.from({length:6},()=>run(process.execPath,['--input-type=module','-e',script,f.path,f.key.toString('hex'),id],{timeout:15000})));
    assert.equal(results.filter(x=>x.stdout==='MATCH').length,1);
    assert.equal(results.filter(x=>x.stdout==='DENIED').length,5);
    const after=f.open();assert.throws(()=>after.consumeSynthetic(id,pdf,binding,review),deny);after.close();
  }finally{f.cleanup();}
});
