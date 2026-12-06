// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {DurablePdfReviewLab,initializeDurablePdfLab} from '../src/pdf-durable-review-lab.ts';
import {inspectSyntheticPdfReply} from '../src/pdf-synthetic-integration-lab.ts';

const fixture=Buffer.from('%PDF-1.7\nSynthetic fixture only\n%%EOF\n');
const digest=createHash('sha256').update(fixture).digest('hex');
const ref={download_url:'https://fixture.example.test/a?sig=synthetic-secret',file_id:'fixture-id',file_name:'fixture.pdf',mime_type:'application/pdf'};
const binding={subject:'synthetic-owner',session:'session-1'};
const review={reviewed:true as const,host:'fixture.example.test',expectedSha256:digest,expiresAt:2000};
const deny=/^Error: PDF synthetic integration rejected\.$/;
function setup(){
  const dir=mkdtempSync(join(tmpdir(),'mail-pdf-integration-')),path=join(dir,'ledger.sqlite'),key=randomBytes(32);
  initializeDurablePdfLab(path,key);
  const ledger=new DurablePdfReviewLab(path,key,()=>1000);
  return {ledger,nonce:ledger.issueSynthetic(ref,binding,review),cleanup:()=>{ledger.close();rmSync(dir,{recursive:true,force:true});}};
}
function reply(bytes=fixture,status=200,headers:Record<string,string|string[]|undefined>={'content-type':'application/pdf'},onRead=()=>{}){
  return {status,headers,body:(async function*(){onRead();yield bytes.subarray(0,6);yield bytes.subarray(6);})()};
}
test('synthetic integration returns digest only after one authorized local read',async()=>{
  const f=setup();try{
    let reads=0;
    const result=await inspectSyntheticPdfReply(f.ledger,f.nonce,ref,binding,review,reply(fixture,200,{'content-type':'application/pdf'},()=>reads++),()=>1000);
    assert.deepEqual(result,{syntheticIntegrityVerified:true,size:fixture.length,sha256:digest,mime:'application/pdf',destinationApproved:false,provenanceVerified:false,bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false});
    assert.equal(reads,1);
    assert.ok(!JSON.stringify(result).includes('synthetic-secret'));
    assert.ok(!JSON.stringify(result).includes(f.nonce));
    assert.ok(!JSON.stringify(result).includes('fixture-id'));
    await assert.rejects(inspectSyntheticPdfReply(f.ledger,f.nonce,ref,binding,review,reply(fixture,200,{'content-type':'application/pdf'},()=>reads++),()=>1000),deny);
    assert.equal(reads,1);
  }finally{f.cleanup();}
});
test('wrong reference rejected before accessing response body',async()=>{
  const f=setup();try{
    let reads=0;const r=reply(fixture,200,{'content-type':'application/pdf'},()=>reads++);
    await assert.rejects(inspectSyntheticPdfReply(f.ledger,f.nonce,{...ref,file_id:'other'},binding,review,r,()=>1000),deny);
    await assert.rejects(inspectSyntheticPdfReply(f.ledger,f.nonce,ref,binding,review,r,()=>1000),deny);
    assert.equal(reads,0);
  }finally{f.cleanup();}
});
test('synthetic integrity mismatch burns authorization without digest disclosure',async()=>{
  const f=setup();try{
    const altered=Buffer.from('%PDF-1.7\nAltered fixture\n%%EOF\n');
    await assert.rejects(inspectSyntheticPdfReply(f.ledger,f.nonce,ref,binding,review,reply(altered),()=>1000),deny);
    await assert.rejects(inspectSyntheticPdfReply(f.ledger,f.nonce,ref,binding,review,reply(),()=>1000),deny);
  }finally{f.cleanup();}
});
test('redirect, wrong MIME, truncated response and invalid signature fail closed',async()=>{
  for(const r of [reply(fixture,302),reply(fixture,200,{'content-type':'text/html'}),reply(fixture,200,{'content-type':'application/pdf','content-length':'999'}),reply(Buffer.from('not pdf %%EOF'))]){
    const f=setup();try{
      await assert.rejects(inspectSyntheticPdfReply(f.ledger,f.nonce,ref,binding,review,r,()=>1000),deny);
      await assert.rejects(inspectSyntheticPdfReply(f.ledger,f.nonce,ref,binding,review,reply(),()=>1000),deny);
    }finally{f.cleanup();}
  }
});
test('expiry before body, expiry after body and clock regression deny result',async()=>{
  for(const [before,after] of [[2000,2000],[1000,2000],[1000,999]] as const){
    const f=setup();try{
      let calls=0,reads=0;
      const r=reply(fixture,200,{'content-type':'application/pdf'},()=>reads++);
      await assert.rejects(inspectSyntheticPdfReply(f.ledger,f.nonce,ref,binding,review,r,()=>calls++===0?before:after),deny);
      assert.equal(reads,before>=2000?0:1);
      await assert.rejects(inspectSyntheticPdfReply(f.ledger,f.nonce,ref,binding,review,reply(),()=>1000),deny);
    }finally{f.cleanup();}
  }
});
test('response stream failure never retries and returns generic rejection',async()=>{
  const f=setup();try{
    const r={status:200,headers:{'content-type':'application/pdf'},body:(async function*(){yield fixture.subarray(0,6);throw Error('synthetic-secret');})()};
    await assert.rejects(inspectSyntheticPdfReply(f.ledger,f.nonce,ref,binding,review,r,()=>1000),deny);
    await assert.rejects(inspectSyntheticPdfReply(f.ledger,f.nonce,ref,binding,review,reply(),()=>1000),deny);
  }finally{f.cleanup();}
});
